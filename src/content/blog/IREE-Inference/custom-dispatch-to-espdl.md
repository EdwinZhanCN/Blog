---
title: "@IREE Inference: 用 custom dispatch 把量化 op 换成 esp-dl kernel"
description: 用 Python MLIR 重写器把 IREE input IR 里的量化算子替换成调用 esp-dl 的 custom dispatch，把代码体积压进 ESP32-P4 的 flash。
pubDate: 2026-11-21
updatedDate: 2026-11-28
order: 3
tags:
  - IREE
  - MLIR
  - ESP32-P4
  - esp-dl
  - Custom Dispatch
status: inked
draft: false
---

模型导出成 QDQ ONNX 之后，就可以交给 IREE 编译了。但在正式考虑跑多快之前，第一件要解决的事是让生成的固件能放进 flash。

直接把 `rv32imafc` 的静态库编出来时，代码段尺寸大得夸张：

| 模型 | `.text` 体积 | conv / matmul 占比 | 权重体积（int8，在 vmfb 里） |
| --- | --- | --- | --- |
| det | 20,650 KiB | 97% | 约 0.5 MB |
| rec | 11,814 KiB | 98% | 约 1.2 MB |

权重并不在 `.text` 里，这十几二十 MiB 全是 LLVM 为标量循环展开出的机器码。ESP32-P4 没有 RVV，LLVM 也不认识 PIE 指令，单个卷积 dispatch 就能到 1 到 1.6 MiB。哪怕经历过[上一篇](./quantization-with-esp-ppq.md)的图改写，`rec` 编出来依然有 7,763 KiB，远远超出板子的 app 分区。

IREE 的 custom dispatch 允许把一段 IR 替换成一个只调外部符号（import）的 dispatch。只要把占比 97% 以上的卷积、矩阵乘、激活和逐元素算子全部挪出去，剩下的代码体积就会瞬间瘪下来。

## 替换后的 dispatch 长什么样

先看一个真实替换后的卷积。`rec` 第一个卷积（3×3、stride 2、3 到 24 通道）在 IREE 的 `input IR` 里会被改写成下面这个函数：

```mlir
util.func private @espdl_conv_0(%arg0: tensor<1x48x320x3xi8>) -> tensor<1x24x160x24xi8> {
  %w      = arith.constant dense<"0xF904F117..."> : tensor<648xi8>
  %bias   = arith.constant dense<[68, 32, -31333, ...]> : tensor<24xi32>
  %w_exp  = arith.constant dense<[-6, -3, -7, ...]> : tensor<24xi8>
  %params = arith.constant dense<[48, 320, 3, 24, 3, 3, 2, 2, 1, 1, 1, 1, 1, 1, 1,
                                  24, 160, 0, -7, -1]> : tensor<20xi32>
  %0 = flow.dispatch @espdl_executable::@conv2d_s8(%arg0, %w, %bias, %w_exp, %params, ...)
  util.return %0 : tensor<1x24x160x24xi8>
}
```

原本包裹在卷积外面的 `dequantize_affine`、float 卷积和 `quantize_affine` 全消失了，输入输出直接都是 int8。所有形状、步长、四边 padding、是否融合 ReLU 以及输入输出 exponent 都打包进了 `%params`，权重和 bias 则作为编译期常量直接进 `vmfb`。

`@espdl_executable` 是重写器附带生成的一个可执行体，里面的 export 只有 1×1×1 的 workgroup，因为分块和循环全权交给 `esp-dl` 内部处理：

```mlir
stream.executable.export public @conv2d_s8 workgroups() -> (index, index, index) {
  %c1 = arith.constant 1 : index
  hal.return %c1, %c1, %c1 : index, index, index
}
func.func private @espdl_conv2d_s8(memref<i8>, index, memref<i8>, index, memref<i32>, index,
    memref<i8>, index, memref<i32>, index, memref<i8>, index) attributes {llvm.bareptr}
```

加上 `llvm.bareptr` 属性后，每个 `memref` 会按“基地址指针 + 元素偏移”传到 C 侧，接口就是一组简洁的指针结构体：

```c title="espdl_imports.h"
typedef struct {
  const int8_t* x;       size_t x_offset;
  const int8_t* w;       size_t w_offset;
  const int32_t* bias;   size_t bias_offset;
  const int8_t* w_exp;   size_t w_exp_offset;
  const int32_t* params; size_t params_offset;
  int8_t* y;             size_t y_offset;
} espdl_conv2d_s8_args_t;
```

## host 和 P4 共用同一份编译产物

dispatch 里只放了 `espdl_conv2d_s8` 这类符号名，具体实现留到运行期按名字解析。在 host 上，通过 `--executable_plugin=` 加载 `host_plugin.c`，把 import 接到一份纯 C 参考实现 `espdl_ref.c`。在 P4 上，固件里的 `espdl_p4_lookup(name)` 则把它们解析到 `esp-dl` adapter。

两边跑同一份编译产物的好处是，host 上只要跟 ONNX Runtime 跑通逐位比对，就等于同时验证了重写器、参数打包、dispatch 调度和参考语义。等代码上板时，唯一要确认的就只有 `esp-dl` adapter 和 `espdl_ref.c` 一不一致。

确认真的走了外部 import 也很简单：不加载插件时，executable 加载会直接报错失败。

## 为什么不用 transform spec

IREE 官方的 `samples/custom_dispatch/cpu/mlp_plugin` 用 `--iree-preprocessing-transform-spec-filename` 写 transform dialect 脚本来匹配子图。第一版也照着这个办法跑通了 `rec` 里 21 个 stride 1、无 padding、无 ReLU 的 1×1 conv，`.text` 从 7,763 KiB 降到了 1,180 KiB。

继续往下扩的时候很快就遇到了两个限制。首先是 matcher 要求属性完全一致，stride、padding、dilation、kernel 大小多一种组合就得加一套 pattern。更致命的是它读不到常量内容，既没法检查 scale 是不是 2 的幂，也算不出 exponent，更没法按 `esp-dl` 的要求重排权重布局。

改用 Python MLIR 绑定（`iree.compiler.ir`）加 numpy 直接处理 `input IR` 之后，流程变成三步：

```sh
iree-compile model.mlir --compile-to=input -o model.input.mlir
python espdl_rewrite.py model.input.mlir model.espdl.mlir
iree-compile model.espdl.mlir --compile-from=input ...
```

第一版 Python 重写器接上之后，`rec` 一次替换掉了 35 个 op（21 个 1×1、2 个 3×3 stride 2、9 个 depthwise、1 个 Conv1D 和 2 个 MatMul），`.text` 直接掉到 161 KiB。因为匹配逻辑直接依赖 `iree_linalg_ext.quantize_affine` 这些 `input IR` 形态，升级 IREE 版本时同步检查一遍即可。

## 匹配校验和踩过的两个坑

QDQ ONNX 导入后，IR 里每个量化节点都呈现 `dequantize_affine -> float linalg op -> quantize_affine` 的结构。`espdl_rewrite.py` 从每个 `quantize_affine` 往上回溯，认出带可选 zero pad 和 ReLU 的卷积、batch 为 1 且权重为常量的 `batch_matmul`、纯一元 int8 链以及带末尾广播的 `addf`/`mulf`。

拿到算子后，脚本直接读取 `arith.constant` 检查 zero point 为 0、scale 为 2 的幂、bias scale 等于输入乘权重、输入输出均为 per-tensor 量化。只要有一项不满足就抛 `Skip`，把算子原样留给 IREE 自己编译，保证不会悄悄算出错误数值。

用 Python MLIR 绑定改 IR 时很容易碰到 C++ 对象生命周期问题，因为绑定里的 `Value` 和 `Operation` 只是底层指针句柄，erase 之后再读就会直接段错误：

- 被替换 op 的输入如果引用了前面已被 erase 的 quantize 会直接崩，所以必须先建完所有新 op，统一替换 uses 后再批量 erase。
- erase 之前就要把节点形状缓存下来，不能删完再去读 `shape(...)`。
- 自己跑 DCE 时传入一个 keep 集合，避免把待处理列表里的节点提前清掉。

比崩溃更难抓的是静默漏匹配。做 ReLU 融合匹配时，`arith.cmpf` 的 `ugt` 谓词编号其实是 9，代码里一开始写成了 8。这种错不会让结果出错，只会让所有带 ReLU 的卷积悄悄回退给 IREE，最终结果依然 bit-exact，只是 `rec` 少替换了 3 个卷积、`det` 少替换了 20 个，直到统计替换覆盖率时才揪出来。

## 3 个 import 覆盖 200 多个算子

把同构算子收拢之后，只靠 3 个 import 就接管了 `rec` 的 72 个 op 和 `det` 的 162 个 op：

| import | 覆盖算子 | rec 数量 | det 数量 |
| --- | --- | --- | --- |
| `espdl_conv2d_s8` | 1×1 与 k×k conv、depthwise、Conv1D、常量权重 MatMul、可选 ReLU | 38 | 85 |
| `espdl_lut_s8` | 一元逐元素链（GELU、HardSwish、HardSigmoid、Sigmoid、纯 requantize） | 22 | 42 |
| `espdl_binary_s8` | 残差 Add、SE 块按通道 Mul、MatMul 后 bias Add | 12 | 35 |

在 `espdl_conv2d_s8` 里，Conv1D 看成 `H = 1` 的 2D 卷积，MatMul 看成 `H = 1`、`W` 为行数的 1×1 卷积，depthwise 则是 `G = C = O` 的分组卷积。这几种形态全靠 `espdl_ref.h` 定义的 20 个 int32 参数区分，后续扩展字段也只能在数组末尾追加。

`espdl_lut_s8` 用来吃掉所有一元逐元素链，利用 int8 只有 256 种取值的特点，整条链直接塌缩成一张 256 项查找表。查找表的值不是自己用 Python 重算一遍 GELU 或 HardSwish，而是把匹配到的那条 IR 链克隆成独立函数 `func.func @lut_i(tensor<256xi8>)`，直接调 `iree.compiler.compile_str` 编成 host 代码，再用 `iree.runtime` 把 `-128..127` 跑一遍。这样表里的数字和 IREE 原本会算出的结果在构造上就完全一致。

`espdl_binary_s8` 则负责双目运算，在 `2^min(ea, eb)` 的精度下用整数做精确加法（或乘法后移位 `ey - ea - eb`）并 half even 舍入。第二个输入支持沿末尾维度重复广播，这一点会依赖下一篇把中间张量顺成 NHWC 布局。

## 验证结果

走到这一步后，`rec` 有 72 个 op 交给 `esp-dl`，`.text` 从 7,763 KiB 降到 18 KiB，`det` 接管 162 个 op 后压到 58 KiB。还留在 IREE 里的主要是 AvgPool、Resize、Concat、MaxPool、`det` 里的两个 ConvTranspose，以及 `rec` 末尾输入没被量化的 float depthwise Conv1D。

另外 firmware 这边仍然会依赖 `libgcc` 的软浮点函数（例如 `__adddf3` 以及 `det` 里 Resize 坐标计算引出的 `__fixsfdi`），因为 embedded ELF 模式解析不了 `__fixsfdi`，所以 P4 上采用静态库模式来链接。

用下面三条命令可以验证 host 端逐位对齐和 P4 静态库大小对比：

```sh
just esp-ppocr-espdl rec
just esp-ppocr-p4 rec
just esp-ppocr-p4 rec iree
```

到此所有计算大头已经接管完毕，接下来要解决的是卷积输出 NHWC 和 ONNX 默认 NCHW 之间的布局打架：[在 esp-dl kernel 之间保持 NHWC](./keep-nhwc-between-kernels.md)。
