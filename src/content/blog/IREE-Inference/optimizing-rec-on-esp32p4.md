---
title: "@IREE Inference: rec 在 ESP32-P4 上从 456 ms 到 123.7 ms"
description: 从 456 ms 一步步压到 123.7 ms：vmfb 放进 PSRAM、去掉 HAL 清零、缓存 conv setup、原地 dispatch 让激活进内部 SRAM。
pubDate: 2026-11-22
updatedDate: 2026-11-28
order: 7
tags:
  - IREE
  - ESP32-P4
  - esp-dl
  - Performance
status: inked
draft: false
---

[上一篇](./iree-runtime-on-esp32p4.md)把 `rec` 在 ESP32-P4 上跑通时单次要 456 ms。这一篇把这段耗时一步步压到 123.7 ms，并且每改完一步都在同一块 rev 1.3 板子上（360 MHz、单核、ESP-IDF 6.0.3、`esp-dl` 3.3.15）实测 warm run（第 2、3 次推理），保证输出和 host 逐字节一致。

## 第 0 步：先把 455 ms 拆开

455 ms 只是一个总数，没法直接下手改。在 `bench_rec` 里给每类 kernel 的 setup 和执行分别计时，再把 IREE 的 dispatch 查询包一层统计每个节点的时间后，第一次拆出来的分布很清楚：

- conv kernel 本身占了 292.5 ms
- adapter 的 setup（每次调用构造 `TensorBase`、`ConvOpArgs` 并选 kernel）占了约 32 ms
- IREE 自己生成的标量代码和 runtime 调度占了约 98 ms

conv kernel 占了绝对大头，但在[上板单测](./espdl-adapter-on-esp32p4.md)里同样的卷积算得快得多。两边唯一的区别是权重放的位置：单测时数据在 RAM 里，整机运行时 `vmfb` 还躺在 flash 里，权重每次都得经由 MSPI 和 cache 按需拖过来。

## 1. 把 `vmfb` 从 flash 挪到 PSRAM

在固件启动时加了一条分支，把 1.16 MB 的 `vmfb` 拷贝到一块 64 字节对齐的 PSRAM 再加载。因为 `iree_runtime_session_append_bytecode_module_from_memory` 直接按传入地址访问常量区，不用改任何 IREE 代码就能切换存储介质。

只改这一步，conv kernel 的耗时直接从 292.5 ms 掉到了 104.6 ms，总推理时间从 458.8 ms 降到 267.8 ms。

> [!note] 为什么 flash 慢那么多
> 卷积权重是顺序扫一遍的大块只读数据，cache 基本命中不了，每次 miss 都要经过 MSPI 从 flash 拉。PSRAM 虽然走同一个 cache，但带宽高得多，所以权重量最大的卷积收益最明显。

板子上有 32 MB PSRAM，拿 1.16 MB 来放常驻副本完全吃得消，后面的优化也都以 PSRAM 副本为基准（同一次启动里仍保留先跑一遍 flash 版做对照）。

## 2. 别让 HAL 把 2 MB 临时内存清零

给固件打开 `-O2` 优化（`COMPILER_OPTIMIZATION_PERF`）几乎没有变化（267.8 -> 265.9 ms），说明瓶颈不在代码编译优化。继续往下查 allocator 时，发现每次推理竟然有 19.64 ms 花在内存分配上。

问题出在 `iree_hal_allocator_create_heap` 的默认行为：它给每次推理大约 1.88 MiB 的临时和输出 buffer 分配内存时全部用了 `CALLOC`。这些全放在 PSRAM 里的张量马上就会被 kernel 写满，清零完全没有意义，还会把 cache 里刚留下的热数据顺手冲掉。

IREE 的 heap buffer 把“对齐后的元数据头”和“tensor 数据”塞在同一块内存里，真正需要清零的只有前面那一点头部。所以给 allocator 挂了一个自定义 `ctl`，把大于 256 字节的 `CALLOC` 改成 `malloc` 后只清前 256 字节：

```c title="bench_rec/src/main.c（节选）"
if (command == IREE_ALLOCATOR_COMMAND_CALLOC && n > 256) {
  void* p = heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (p) memset(p, 0, 256);  // 只清元数据头，不清 tensor 数据
  ...
}
```

这里要注意把这个 `ctl` 同时传给 `data_allocator` 和 `host_allocator`。如果两者不是同一个分配器，`buffer_heap.c` 会切进 `SPLIT` 模式把元数据和数据拆开分配，而那条路径上 aligned alloc 和非 aligned free 存在不配对的问题。用同一个分配器走 `SLAB` 模式就能避开。改完之后 alloc/free 从 19.64 ms 降到 0.17 ms。

## 3. 缓存 adapter 每次调用的 setup

最初写 `espdl_p4` 时，每次进入 dispatch 都要现场构造 `TensorBase`、`ConvOpArgs` 并调用 `dl_conv_ensure_kernels` 查算子。`rec` 的 39 个卷积每次推理都重复做一遍，加上 `std::vector` 堆分配，光 setup 就吃掉 27.77 ms。

- `binary_s8` 直接改在栈上填 `dl::base::elemwiseArgsType<int8_t>`，绕开 `TensorBase` 和 `std::vector`，setup 从 4.60 ms 降到 0.57 ms。
- `conv2d_s8` 的权重、bias、exponent 和参数数组指针在同一次模型加载期间全是固定不变的常量地址。用这四个指针加上参数内容作 key，开一张 128 槽的开放寻址表缓存算好的 `ConvArgsType` 和 kernel 函数指针，warm run 的 setup 从 23.17 ms 降到 0.50 ms。

缓存实现里有一个细节坑：`esp-dl` 的 border/grid 循环会原地修改 `ConvArgsType` 里的指针。所以命中缓存后不能直接把缓存条目传下去，必须先复制到栈上的临时结构里再填本次的 `input_element` 和 `output_element`。

配合上面两步跳过清零和缓存 setup，PSRAM 版总耗时从 265.9 ms 降到 199.95 ms。

## 4. 接管模型两端的 quant 和 dequant

压掉底层胶水开销后，还留在 IREE 里的最慢环节跑到了一头一尾：

- 输入端把 `1×3×48×320` 的 float 量化成 int8，顺便做 NCHW 到 NHWC 转置（IREE 标量代码耗时 10.84 ms）。
- 输出端把 `1×40×6906` 共 1.05 MiB 的 int8 反量化成 float（耗时 23.54 ms）。

在重写器里多加两个 import 就能把这两个大头一起接过来。输入端的 `espdl_quant_s8` 把量化和转置融进一个循环，利用 RV32F 的 `fcvt.w.s ..., rne` 指令一条完成和 MLIR `math.roundeven` 一致的 half even 舍入，输出按 4 个像素（12 字节）打包成 3 次对齐的 `uint32_t` 写回，耗时降到 4.26 ms。输出端的 `espdl_dequant_s8_f32` 先在栈上建一张 256 项的 float 表（1 KiB 刚好放进 L1 cache），再 4 路展开查表写出，降到 15.49 ms，剩下的时间基本耗在往 PSRAM 写回 1.05 MiB 数据的总线上。

总耗时随之降到 185.4 ms。

## 5. 原地 dispatch，把激活压进内部 SRAM

这一步是整轮优化里收益最大的一刀（185.4 -> 132.5 ms），而且是编译期和运行时配合改出来的。

IREE 的 Stream 层会把所有中间激活打包到一块 `transient` slab 里。`rec` 的这块 slab 原本有 596.9 KB，而 ESP32-P4 最大的一块连续内部 SRAM 只有 384 KiB（`0x4FF40000..0x4FFA0000`），所以 IREE 只能退而求其次放到 PSRAM 里。

slab 之所以这么胖，是因为最后几层（比如 `MatMul.1` 和它后面的 bias `Add.106` 各占 276,240 字节）各自输出了一个新 tensor，Stream 不得不同时给它们留空间。但 LUT 和 Add/Mul 全是逐元素操作，如果第一个操作数只被这一个节点消费，完全可以把结果直接写回输入缓冲区。

于是在 `espdl_rewrite.py` 里，只要满足单消费者条件，就发出一个 tied operand 版本的 `flow.dispatch ... -> %a0`（导出名 `lut_s8_ip` / `binary_s8_ip`），在调用 import 时把输入指针直接当作输出指针传进去：

```python title="compiler/targets/esp32p4/espdl_rewrite.py（节选）"
if inplace:
    args += [args[0], args[1]]      # y 和 x 指向同一块内存和偏移
    types += [types[0], types[1]]
```

改完后 `rec` 里 22 个 LUT 有 15 个、12 个 Add/Mul 有 9 个变成了原地版本。Stream 重新规划内存后，`transient` slab 直接从 596,736 B 瘦身到 314,048 B，也没有多出任何额外的 `stream.cmd.clone`。

运行时这边在自定义 allocator 里加一道判断：推理期间（`g_in_invoke`）只要内部堆分配完这块内存后还能剩至少 64 KiB（`SRAM_RESERVE_BYTES`），就优先从内部 SRAM 分配：

```c title="bench_rec/src/main.c（节选）"
if (g_in_invoke &&
    heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT) >= n + SRAM_RESERVE_BYTES) {
  p = heap_caps_malloc(n, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
}
```

最后整块 314 KB 的 `transient` slab 稳稳落进了内部 SRAM（分配后堆上还剩 178 KiB，最低水位 144 KiB），只把 1.1 MB 的最终输出留在 PSRAM。从此中间层激活再也不用经过慢得多的 PSRAM。

## 6. 接管最后 6 个 dispatch 并开 `-O3`

走到这一步，模型里还剩最后 6 个 IREE 自己生成的 dispatch，合起来占了 9.93 ms：

- `Conv.35__1d`（3.09 ms）本身已经是 int8 卷积，只是降级时前后裹了几层单位维度的 `tensor.collapse_shape` 和 `expand_shape` 没被认出来。在重写器里剥掉这些无意义的单位 reshape 后，它直接归入 `espdl_conv2d_s8`，前后一对 transpose（0.08 ms）也跟着消掉了。
- 4 个平均池化（共 6.76 ms），包括一个 `AveragePool.0` 和三个 SE 模块里的全局平均。新增 `espdl_avg_pool2d_s8` 调用 `esp-dl` 的 PIE 指令 `dl_esp32p4_s8_avg_pool2d_hwc_sum` 算出精确 int32 和，再做 float 除法配合 `fcvt.w.s ..., rne` 舍入，和 ORT 逐位对齐，总耗时从 6.76 ms 降到 1.37 ms。

到这里，`rec` 的 79 个计算 dispatch 全部交给 `esp-dl`，没有残留任何 transpose，IREE 生成的 `.text` 只剩 2 KiB。最后把 IREE runtime 的编译选项从 `MinSizeRel`（`-Os`）切到 `Release`（`-O3`），VM/HAL 调度从 9.99 ms 微降到 9.74 ms，固件增大了 50 KB（3.94 -> 3.99 MiB），总推理时间定格在 123.7 ms。

## 全程变化与耗时拆解

把这一串优化放回一张表里，PSRAM 路线从 267.8 ms 压到了 123.7 ms（-53.8%）：

| 优化阶段 | Flash XIP | PSRAM 副本 | 关键改动 |
| --- | --- | --- | --- |
| 基线（`-Og`） | ~456 ms | 267.8 ms | 刚跑通 |
| 固件 `-O2` | ~456 ms | 265.9 ms | `COMPILER_OPTIMIZATION_PERF` |
| 跳过清零 + 缓存 setup | 390.2 ms | 199.95 ms | alloc `19.64 -> 0.16 ms`，setup `27.77 -> 1.56 ms` |
| 边界 quant/dequant | 376.3 ms | 185.4 ms | quant `10.84 -> 4.26 ms`，dequant `23.54 -> 15.49 ms` |
| 原地 dispatch + 内部 SRAM | 312.5 ms | 132.5 ms | `transient` slab `596.9 -> 314.2 KB` |
| 79/79 走 esp-dl + `-O3` | 303.9 ms | 123.7 ms | IREE codegen 0 ms，VM/HAL `9.99 -> 9.74 ms` |

同一块板子上，拿 `esp-dl` 3.3.15 的 `dl::Model`（`param_copy=true`，单核）直接跑官方 `rec.espdl` 做参照，两者的对比非常接近：

| 运行方式 | 时间 | 包含部分 |
| --- | --- | --- |
| esp-dl `dl::Model`，`sram=0` | 131.4 ms | 纯 int8 推理 |
| esp-dl `dl::Model`，`sram=200K` | 102.3 ms | 纯 int8 推理 |
| IREE + esp-dl kernel | 123.7 ms | int8 推理 + 两端 float 量化/反量化（约 17.3 ms） |

去掉两端量化和反量化的 17.3 ms，IREE 这条路线的纯 int8 部分大约是 106.4 ms，比 `dl::Model`（`sram=200K`）慢约 4 ms。因为两者跑的是同一批 `esp-dl` kernel，这几毫秒主要就是 IREE 的 VM/HAL 调度和内存排布差异。

把 123.7 ms 的 warm run 再按算子摊开看，其实集成层已经基本见底了：

| 组成部分 | 耗时 | 占比 |
| --- | --- | --- |
| `conv2d_s8`（39 次，含 0.19 ms setup） | 82.02 ms | 66% |
| `dequant_s8_f32` | 13.32 ms | 11% |
| `lut_s8_ip` + `lut_s8` | 7.45 + 2.93 ms | 8% |
| IREE VM + HAL 调度（含 alloc 0.21 ms） | 9.74 ms | 8% |
| `quant_s8` | 3.97 ms | 3% |
| `binary_s8_ip` + `binary_s8` | 2.30 + 0.56 ms | 2% |
| `avg_pool2d_s8` | 1.37 ms | 1% |

三分之二的时间全部落在 `esp-dl` 的卷积 kernel 内部，`dequant` 卡在往 PSRAM 写回 1 MB 数据的带宽上，而 IREE 79 次 dispatch 的调度开销加起来也只有 9.74 ms。再往下抠性能，要么直接动底层卷积 kernel，要么在板上顺手把 argmax 解码做了，省掉输出 1 MB float 的搬运。
