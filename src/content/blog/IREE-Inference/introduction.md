---
title: "@IREE Inference: 用 IREE 在 ESP32-P4 上调用 esp-dl kernel（总览）"
description: 用 IREE 当跨平台运行时，在 ESP32-P4 上通过 custom dispatch 接管 esp-dl 的手写 kernel，把 PP-OCRv6 tiny 跑起来。
pubDate: 2026-11-21
updatedDate: 2026-11-28
order: 1
tags:
  - IREE
  - ESP32-P4
  - esp-dl
  - Quantization
  - MLIR
status: sketch
draft: false
---

用 IREE 在 ESP32-P4 上跑通 PP-OCRv6，是一条从编译器一直摸到 MCU 运行时的完整路径，比单纯调库更能看清边缘推理到底卡在哪里。

这组文章按操作阶段拆开来写，而不是堆成一篇长文。目标是从最开始的量化导出讲起，一步步走过 IR 重写、布局传播、kernel 适配和裸机 runtime 移植，最后把整张识别模型放上 ESP32-P4，跑到和原生方案接近的速度。

## 开始之前

- 一块 ESP32-P4 开发板（带 flash 和 PSRAM）
- 配好的 ESP-IDF、Python 和 IREE 工具链
- 对 int8 量化有基本概念，大致知道 MLIR 和 IREE 在干什么
- 一点调编译器和裸机环境的耐心，因为量化对齐和内存布局很磨人

## 为什么是 IREE + ESP32-P4

IREE 的吸引力在于同一份模型可以从桌面、GPU 一路编译到嵌入式端。而 ESP32-P4 是块很有意思的平台：双核 `rv32imafc` 算力不算弱，但它没有标准的 RISC-V 向量扩展（RVV），SIMD 加速靠的是乐鑫自定义的 PIE 指令。

问题就出在这里。上游 LLVM 并不认识 PIE 指令，如果直接用 IREE 给 P4 生成代码，卷积和矩阵乘法都会被展开成庞大的标量循环，光代码段就能把 flash 撑爆。

这种“算力够、但通用编译器吃不到硬件指令”的约束，正好适合用来走一遍几个系统的硬问题：

- 怎么在不换掉 IREE 调度的前提下接入厂商手写 kernel
- 量化方案和推理引擎之间的数值对齐怎么保证
- NCHW 和 NHWC 布局在编译期怎么传才不产生多余搬运
- 裸机 MCU 上跑推理时，内存位置和调度开销到底花在哪里

## 为什么接 `esp-dl`

乐鑫在 `esp-dl` 里已经把 PIE 算子写得很扎实，也顺带发布了 PP-OCRv6 的官方 `.espdl` 模型，正好用来当对照基线。更关键的是，它的底层接口可以直接零拷贝接管外部传进去的内存指针，适合通过 IREE 的 custom dispatch 把计算最重的算子交出去。

所以这个系列会把重点放在下面几件事上：

- 用 ESP-PPQ 按 2 的幂量化规则导出 IREE 能吃的 QDQ ONNX
- 用 Python MLIR 重写器把量化算子替换成 `esp-dl` 的 custom dispatch
- 在 host 上先用 C 参考实现把整模型对齐到逐位一致，再上板验证 adapter 和 runtime
- 通过权重位置、原地 dispatch 和内部 SRAM 分配把端到端延迟压下来

## 阅读顺序

1. [用 ESP-PPQ 产出 IREE 能用的 QDQ ONNX](./quantization-with-esp-ppq.md)
2. [用 custom dispatch 把量化 op 换成 esp-dl kernel](./custom-dispatch-to-espdl.md)
3. [在 esp-dl kernel 之间保持 NHWC](./keep-nhwc-between-kernels.md)
4. [esp-dl adapter 上板验证](./espdl-adapter-on-esp32p4.md)
5. [把 IREE runtime 带上 ESP32-P4](./iree-runtime-on-esp32p4.md)
6. [rec 在 ESP32-P4 上从 456 ms 到 123.7 ms](./optimizing-rec-on-esp32p4.md)

## 系列范围

这组文章来自官方文档和实际把模型跑通时的记录，重点不只放在最后跑出来的数字，更放在前面几轮最容易卡住人的细节：

- 理解 `esp-dl` 的 2 的幂 scale 和 round half to even 舍入，让 host 仿真能作为板上基准
- 用 Python MLIR 绑定替代受限的 transform spec，处理权重重排和算子变体
- 在没有 RVV 的裸机环境下交叉编译 IREE runtime，并补齐单线程 proactor
- 通过编译期原地执行和自定义 allocator 把中间激活压进内部 SRAM

系列里 `rec` 走完了从量化导出到板上优化的整条链路，`det` 则覆盖了 host 端编译和逐位验证。如果你是第一次看这套做法，按顺序一篇篇往下读会最顺，如果只关心某一段，也可以直接跳到对应的章节。
