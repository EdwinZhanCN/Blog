---
title: "@IREE Inference: 在 esp-dl kernel 之间保持 NHWC"
description: IREE 自带的 transpose 传播会停在 QDQ 算子上，在重写器里只重排中间算子的 indexing map，把 NHWC 一路传下去。
pubDate: 2026-11-21
updatedDate: 2026-11-28
order: 4
tags:
  - IREE
  - MLIR
  - Linalg
  - ESP32-P4
  - Data Layout
status: inked
draft: false
---

`esp-dl` 的 kernel 读写 channels-last（NHWC）张量，而从 ONNX 导入的模型默认是 channels-first（NCHW）。如果在每个 kernel 前后硬插一对 transpose，特征图就会在内存里反复倒腾。更好的做法是让 kernel 输出的 NHWC 一路往下传，把中间的逐元素 op、归约、quantize/dequantize、Resize、Concat、Pad 和池化全都改写成直接读写 NHWC。

方法很直接，只重排这些中间算子的 `indexing_maps`，迭代空间和循环体保持不变，所以算出的结果和原来完全相同。

## 先看 SE 块里的多余搬运

`rec` 和 `det` 里有很多 squeeze-and-excitation（SE）块，数据流大概是这样：

```mermaid
flowchart LR
  X([x]) -->|conv| Y([y])
  Y -->|"ReduceMean(H, W)"| C1["conv + ReLU → conv"]
  C1 -->|HardSigmoid| G([g])
  Y --> M["Mul(y, g)"]
  G --> M
```

里面的卷积、HardSigmoid（走 LUT）和 Mul 都在[上一篇](./custom-dispatch-to-espdl.md)交给了 `esp-dl`，只有 `ReduceMean` 还留在 IREE。如果每个 kernel 对外仍然维持“NCHW 进、NCHW 出”，那么卷积内部转一遍、算完转回来，`ReduceMean` 和 `Mul` 中间又要插一堆 transpose。

只要让卷积直接吐出 NHWC 的 `y`，`ReduceMean` 直接从 NHWC 上归约，`Mul` 也直接拿 NHWC 的 `y` 和 `g` 去乘，整个 SE 块中间一次 transpose 都不会出现。

## 为什么 IREE 自带的传播停下来了

IREE 本身自带一个 `PropagateLinalgTranspose` pass，正常情况下能把 transpose 沿着 linalg 算子推着走，让相邻的一对互相抵消。

但在这个模型里它一个 transpose 都消不掉，因为它卡在 `iree_linalg_ext.quantize_affine` 和 `dequantize_affine` 上。这两个 op 它不认识，不会把 transpose 推过去。而 QDQ 模型几乎每层前后都夹着 Q 和 DQ，于是这些 transpose 全被融合进了逐元素 dispatch 里，从 `flow` 层看好像没见到独立 transpose，实际 GELU 和 HardSwish 一直都在 NCHW 下计算。哪怕先用 `iree-linalg-ext-decompose-aggregated-ops` 把 QDQ 拆成 `linalg.generic`，结果也只会更碎更差。

## 只重排 indexing map，不改循环本身

既然编译器自带 pass 过不去 QDQ，在 Python 重写器里接手其实非常简单。`linalg.generic` 是靠 `indexing_maps` 描述每个操作数在迭代点 `(d0, d1, d2, d3)` 读哪个下标的。在 NCHW 下，一个逐元素 op 的 map 是恒等映射：

```mlir
// 输入是 NCHW 的 tensor<1x24x24x160xi8>（C=24, H=24, W=160）
indexing_maps = [affine_map<(d0, d1, d2, d3) -> (d0, d1, d2, d3)>,
                 affine_map<(d0, d1, d2, d3) -> (d0, d1, d2, d3)>]
```

当输入换成 NHWC 排布后，只要按 `[0, 2, 3, 1]` 把 map 的结果重排一遍，输出类型也写成 NHWC 形状：

```mlir
// 迭代空间仍然是 (N, C, H, W)，只是读写映射到 NHWC 内存
indexing_maps = [affine_map<(d0, d1, d2, d3) -> (d0, d2, d3, d1)>,
                 affine_map<(d0, d1, d2, d3) -> (d0, d2, d3, d1)>]
```

注意这里有两点不会变。第一，模型的外部函数签名依然是 NCHW，调用方无感，改的只是中间张量的存储布局。第二，循环的迭代空间 `(N, C, H, W)` 和循环体一个字都没改，每个迭代点读写的还是同一个逻辑元素，只是换了物理偏移。`ReduceMean` 这类归约算子也一样，迭代空间里哪几维做 reduction 没变，重排 map 后数学结果逐位一致。

重写器里的 `Layout` 类就是顺着这个思路往下推：

1. 每个 `esp-dl` kernel 直接输出 NHWC，并在表里登记 `NCHW 值 -> NHWC 值` 的映射。
2. 下游算子一旦消费了表里的 NHWC 值，就克隆一份 NHWC 版本：`linalg.generic` 和 `quantize`/`dequantize` 走上面这套 map 重排（4 维用 `[0, 2, 3, 1]`，Conv1D 这类 3 维用 `[0, 2, 1]`），如果输出 rank 仍是 3 或 4，就把输出继续登记进表里往后传。
3. 碰到几个结构特殊的 op 单独处理：Resize 循环体里用 `tensor.extract` 取下标，需要同步置换坐标顺序，`tensor.concat` 把拼接维从第 1 维改到最后一维，`tensor.pad` 按同样置换重排 low/high padding，`linalg.pooling_nchw_sum/max` 则换成生成好的 `pooling_nhwc_*` 辅助函数。
4. 遇到实在不认识的算子，就在它输入前插一个 `to_nchw` 转回去，保证正确性。
5. 最后跑一轮 DCE 删掉废弃的 NCHW 节点。

## 顺带解决了 Add/Mul 的广播格式

把中间张量维持成 NHWC 后，还顺便帮 `espdl_binary_s8` 解掉了一个广播难题。`espdl_binary_s8` 要求第二个操作数沿末尾维度重复，也就是按 `b[i % B_LEN]` 访问。

在 SE 块的按通道 `Mul` 里，权重在 NCHW 下形状是 `[1, C, 1, 1]`，内存里元素并不按末尾周期重复。到了 NHWC 下它变成 `[1, 1, 1, C]`，恰好就是每 `C` 个元素重复一次。重写器在挑 binary op 的布局时，会直接选择让 `b` 变成后缀重复的那一侧。

## 布局传播后的效果

| 指标 | 传播前 | 传播后 |
| --- | --- | --- |
| `rec` 剩余 transpose | 每个 SE 块都带独立 transpose | 3（接入 LUT/binary 后保持 3 个） |
| `rec` P4 `.text` | 161 KiB | 100 KiB |
| `det` 剩余 transpose | 33 | 6（接入 LUT/binary 后为 7 个） |

两个模型在 host 上依然和 ORT、ESP-PPQ 逐位一致。最后剩下的几个 transpose 集中在两头：模型签名要求的输入输出边界，`rec` 末尾 float depthwise Conv1D 周围，以及 `det` 里被 `fix_qdq.py` 拆成 6 维 reshape 和 pad 的那两个 ConvTranspose。

编译期的 IR 改写到这里基本定型，下一篇把 `esp-dl` 的 adapter 真正放到 ESP32-P4 板子上跑单测：[esp-dl adapter 上板验证](./espdl-adapter-on-esp32p4.md)。
