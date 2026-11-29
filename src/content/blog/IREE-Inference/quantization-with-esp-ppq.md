---
title: "@IREE Inference: 用 ESP-PPQ 产出 IREE 能用的 QDQ ONNX"
description: 按 esp-dl 的 2 的幂量化规则跑通 ESP-PPQ，导出和官方模型对齐且能在 host 上逐位比对的 QDQ ONNX。
pubDate: 2026-11-21
updatedDate: 2026-11-28
order: 2
tags:
  - IREE
  - ESP32-P4
  - ESP-PPQ
  - Quantization
  - ONNX
status: inked
draft: false
---

要把算子交给 `esp-dl` 的手写 kernel，第一步得先让模型满足它的量化算术。如果量化规则对不上，后面的 IR 替换和上板全都会偏移。

`esp-dl` 在 ESP32-P4 上要求一套固定方案：int8 对称量化（zero point 为 0），每个 scale 都必须是 2 的幂，舍入方式用 round half to even。顺着这套规则用 ESP-PPQ 做完量化，再换回它保留的 ONNX Runtime 导出器写成 QDQ ONNX，IREE 编译出的结果在 host 上就能和 ESP-PPQ 仿真、ONNX Runtime 保持逐位一致。

## 先看一个具体卷积的量化参数

以 `rec` 的第一个卷积为例，它是 3×3、stride 2，输入 3 通道、输出 24 通道。按 P4 规则量化后，参数长这样：

- 输入 exponent `x_exp = -7`，也就是实际值等于 `int8 * 2^-7`，覆盖范围约 `±1`，正好对应 `rec` 预处理 `x / 127.5 - 1`
- 第 0 个输出通道的权重 exponent `w_exp[0] = -6`（卷积权重按通道量化，每个输出通道各自一个 exponent）
- 输出 exponent `y_exp = -1`

计算时，int8 输入乘以 int8 权重累加到 int32，累加器的 scale 是 `2^(x_exp + w_exp) = 2^-13`，bias 也提前按这个 scale 存成 int32。要把结果还原成输出的 `2^-1`，只需要把累加值右移 `y_exp - x_exp - w_exp = -1 + 7 + 6 = 12` 位，按 round half to even 舍入后再饱和到 `[-128, 127]`。

整个 requantize 过程就是一次整数移位，不需要浮点乘法，也不需要 TFLite 那种定点 multiplier。这也是 `esp-dl` 强制要求 scale 必须为 2 的幂的原因。

## 量化方案和量化算法是两件事

很多人刚开始会以为用 `esp-dl` 就必须绑定 ESP-PPQ。其实 kernel 只约束量化方案（位宽、对称性、粒度、2 的幂 scale、舍入方式），并不限制用什么校准算法去选出这组 scale，MinMax、Percentile、KL 散度、MSE 都可以。

按照 `esp-dl` 的规则，P4 和 S3 导出的模型不能混用。P4 上 Conv 和 Gemm 的权重按通道量化、其余按张量，舍入用 `ROUND_HALF_EVEN`。ESP32-S3 则是全张量量化，舍入用 `ROUND_HALF_UP`。

理论上用任何支持 2 的幂约束的量化工具（或者把 scale 取整到 2 的幂）都能喂给 `esp-dl`。这里依然选用 ESP-PPQ，主要是因为它的仿真器完全照着 `esp-dl` 的硬件算术实现，包括每颗芯片的舍入细节、激活查表和算子融合后的 requantize 位置。而且 ESP-PPQ 只跑在离线 Python 环境里，不会进到运行时。

## 为什么 host 上能和板子逐位一致

ONNX 规范定义 `QuantizeLinear` 采用 round half to even。当所有 scale 都是 2 的幂时，QDQ 模型在 host 上执行的“反量化成 float -> 浮点计算 -> 再量化”和板子上“整数累加 -> 移位 -> half even 舍入”在数值上是等价的。因为 `2^k` 在 float32 里是精确表示，乘除 2 的幂不会带入额外舍入误差。

只要累加位宽和饱和行为对齐，同一个 QDQ ONNX 在 host 上用 ONNX Runtime 或 IREE 跑出来的输出，就应该和 P4 上 `esp-dl` kernel 算出的整数结果逐位相同。ESP32-S3 因为使用 half up，这条等价关系不成立，host 结果只能作近似参考。

## 用 ESP-PPQ 导出 QDQ ONNX

ESP-PPQ 基于 OpenPPL PPQ，除了自家的 `.espdl` 导出器外，还保留了上游的 `ONNXRUNTIMExporter`。因为量化和导出两步是分开的，可以先按 `esp32p4` 的规则完成量化，再换 `ONNXRUNTIMExporter` 导出标准 QDQ 模型。

导出的模型固定为 opset 13（per-channel QDQ 需要 13 及以上），每处量化写成一对 `QuantizeLinear` 和 `DequantizeLinear`。2 的幂 scale 直接存成 float32，后面 IREE 重写器再用 `log2` 还原成指数。

在工具链脚本里，`quant_export.py` 每次会同时写出 `.espdl`、QDQ ONNX 以及 ESP-PPQ 的仿真输出，方便 `compare_iree_ort.py` 直接做三方比对。

## 让导出图和官方 `.espdl` 对齐

第一次导出的模型虽然能跑，但拿 ESP-PPQ 自带的 FlatBuffers 解析器把生成的 `.espdl` 和乐鑫官方的 `pp_ocr_v6_rec_s8.espdl` 逐层拆开对比后，发现差异很大：

| 检查项 | 官方 `rec_s8` | 初版导出 | 图改写后 |
| --- | --- | --- | --- |
| GELU | 10 个 `Gelu`，int8 LUT | 每个拆成 Div、`Erf`（F32）、Add、Mul | 10 个 `Gelu` |
| HardSwish | 2 个 `HardSwish` | 拆成 HardSigmoid × x | 2 个 `HardSwish` |
| 末尾层 | 输出 int8 logits | 多一个 float Softmax（6906 类 × 40 步） | 输出 logits |
| 量化覆盖 | 80 个 op 全部 S8 | 117 个 S8，20 个 F32 | 80 个全部 S8 |
| 输入 exponent | -7 | -6 | -7 |

跑了一圈排查，问题出在三个地方：

1. Hugging Face 上的 `rec` 是 opset 11，当时 ONNX 还没有 `Gelu` 算子，只能被拆成 `Div`、`Erf`、`Add` 和 `Mul`。`esp-dl` 不支持 `Erf`，一遇到它就退回 float 路径。
2. 官方模型把末尾的 Softmax 留在了后处理，只对每步 argmax 的那一类算置信度，导出图里多余的 float Softmax 不光没必要，还会引入浮点误差。
3. 校准预处理写错了。最开始给 `rec` 合成校准图时直接套用了 `det` 的 ImageNet mean/std，输入被拉到了约 `±2.6`，导致输入 exponent 成了 `-6` 而不是 PP-OCR 要求的 `x / 127.5 - 1`（`-7`）。

`quant_export.py` 在量化前顺手做了一轮图改写，把拆散的 GELU 和 HardSwish 各自合回单算子让 ESP-PPQ 量化成 int8 LUT，把 Paddle 的 `Unsqueeze + 1×k Conv + Squeeze` 整理成标准 1D Conv 好让后面的 BatchNormalization 折叠进去，再剥掉末尾 Softmax。改完以后，`rec` 和 `det` 的算子种类、数量以及量化类型都和官方 `.espdl` 对齐了，`det` 只因为校准数据差异差了 2 个 `RequantizeLinear`。

## 导出路上的四个坑

图对齐之后，把模型喂给 ONNX Runtime 和 IREE 时还会碰到几处导出器和编译器本身的兼容问题：

1. `det` 里的 `ConvTranspose` 会被 ESP-PPQ 拆成一个私有算子 `InsertZeros` 加 `Conv`，ORT 和 IREE 都不认识 `InsertZeros`。`fix_qdq.py` 会把它等价替换回标准的 `Unsqueeze`、`Pad`、`Reshape` 和 `Slice`。
2. `ONNXRUNTIMExporter` 导出固定为 opset 13，而改写后的图里有 `Gelu` 和 `HardSwish`，opset 13 并不支持这两个节点。所以量化完之后，`fix_qdq.py` 会再把它们拆回 `DQ -> 基本算子 -> Q` 的形式（同时量化阶段 ESP-PPQ 会打一条 `Bad node spec ... Gelu` 警告导致 onnxsim 跳过简化，这条警告不影响导出结果）。
3. `rec` 里有两个 BatchNorm 的输入是 3 维张量 `[1, 160, 40]`，ESP-PPQ 把它往 Conv2d 改写时会插错维度。在量化前先套一层 `Unsqueeze` 和 `Squeeze` 就能绕过去。
4. 在 Apple Silicon 上用 IREE 3.13 编译 host 版 `rec` 时会在 `i8mm` lowering 崩掉，编译命令加上 `--iree-llvmcpu-target-cpu=generic` 即可避开。

## 校准对比与三方验证

因为手头用的是合成文字行数据，跑量化前顺便在 200 行合成样本上对比了几种常见校准算法的整行识别率：

| 校准算法 | 整行准确率 |
| --- | --- |
| fp32（不量化） | 91% |
| percentile | 88.5% |
| kl（ESP-PPQ 默认） | 77.5% |
| mse | 73% |
| minmax | 21.5% |

这里选了 256 张图配合 `percentile` 校准。不过有意思的是，如果对照官方 `.espdl` 里 68 个激活 exponent，`kl` 命中了 44 个而 `percentile` 只命中 38 个，说明官方大概率还是用了真实裁切样本做校准。

最后通过下面的命令一键跑完量化、QDQ 导出、IREE host 编译和三方对比：

```sh
just esp-ppocr rec
just esp-ppocr det
```

去掉末尾多余的 float Softmax 之后（原本有约 4e-5 的差值），`rec` 和 `det` 在 ESP-PPQ 仿真、ONNX Runtime 和 IREE host 上的输出已经能做到逐位相同。

下一篇来看怎么把这些 QDQ 算子从 IREE 的图里拎出来，换成 `esp-dl` 的 custom dispatch：[用 custom dispatch 把量化 op 换成 esp-dl kernel](./custom-dispatch-to-espdl.md)。
