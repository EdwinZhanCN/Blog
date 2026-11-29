---
title: "@IREE Inference: esp-dl adapter 上板验证"
description: 用 C 参考实现作为基准契约，把 3 个 kernel import 接到 ESP32-P4 的 esp-dl 3.3.15 上，逐字节验证全部 76 组算子配置。
pubDate: 2026-11-21
updatedDate: 2026-11-28
order: 5
tags:
  - ESP32-P4
  - esp-dl
  - ESP-IDF
  - IREE
  - Testing
status: inked
draft: false
---

在 host 上整模型用 C 参考实现 `espdl_ref.c` 跑通之后，输出已经和 ONNX Runtime 逐位一致。接下来要把整条链路搬上 ESP32-P4，在这之前最好先把底层的 `esp-dl` adapter 单独拎到板子上测一遍。只要板上每个 kernel 的输出都和 `espdl_ref.c` 逐字节相同，后面接 IREE runtime 时就不用在板子上猜数值问题。

## 先用 C 参考实现定下基准

`espdl_ref.h` 定义了两边共同遵守的接口：每个 import 的张量排布、参数数组的字段顺序、round half to even 舍入规则以及错误码。参考实现直接用朴素 C 循环写，比如 requantize：

```c title="espdl_ref.c"
// v * 2^-shift rounded half to even (shift > 0), or v * 2^-shift (shift <= 0).
static int64_t requantize(int64_t v, int shift) {
  if (shift <= 0) return v * ((int64_t)1 << -shift);
  int64_t q = v >> shift;  // floor
  int64_t rem = v - q * ((int64_t)1 << shift);
  int64_t half = (int64_t)1 << (shift - 1);
  if (rem > half || (rem == half && (q & 1))) q += 1;
  return q;
}
```

错误码分成两类：`ESPDL_ERR_SHAPE` 表示传入的参数本身非法，`ESPDL_ERR_UNSUPPORTED` 表示参数合法但后端没有对应的 kernel。两种情况都直接让 dispatch 失败返回，绝不凑合算一个近似值。

## 编译期打包权重和 `TensorBase` 零拷贝封装

`esp-dl` 在 P4 上跑 int8 卷积时，要求权重按 ESP-PPQ 的 `ResetParamLayoutPattern` 规则打包存放。输出通道按 16 个一组存成 `[KH][KW][C/G][16]`，最后剩下的 `O % 16` 个通道单独放在末尾（普通卷积是 `[O % 16][KH][KW][C/G]`，depthwise 是 `[KH][KW][O % 16]`）。

Python 重写器在编译期就已经把常量权重按这个布局重排好，`espdl_ref.c` 也按同一布局读取。这样到了 P4 的运行时 adapter，完全不需要二次重排，也不用额外开临时缓冲区。

ESP-IDF 组件 `espdl_p4` 依赖 `espressif/esp-dl` 3.3.15，开启单核模式（`RUNTIME_MODE_SINGLE_CORE`）。由于 `esp-dl` 的 `TensorBase` 支持传入 `deep = false` 直接包住外部内存，不拷贝也不接管释放，我们可以直接把 IREE 传进来的 buffer 指针塞给 `dl::base`：

```cpp title="espdl_p4.cpp（节选）"
TensorBase input = view({1, H, W, C}, x, p[ESPDL_CONV_X_EXP], dl::DATA_TYPE_INT8);
TensorBase output = view({1, OH, OW, O}, y, p[ESPDL_CONV_Y_EXP], dl::DATA_TYPE_INT8);
std::vector<int> exponents(w_exp, w_exp + O);
TensorBase filter(depthwise ? std::vector<int>{KH, KW, O, 1} : std::vector<int>{KH, KW, C, O},
                  w, exponents, dl::DATA_TYPE_INT8, /*deep=*/false);

dl::base::ConvOpArgs args(&output, &input, pads, &filter, strides, dilations, G, &bias_t,
                          relu ? ReLU : Linear, nullptr, kMode, kQuant);
dl_kernel_erased_t fn[3] = {};
if (!dl::base::dl_conv_ensure_kernels(fn, args.get_args(0), depthwise, kQuant, "espdl_iree"))
  return ESPDL_ERR_UNSUPPORTED;
depthwise ? dl::base::depthwise_conv2d(&args.get_args(0), kQuant, fn[0], fn[1], fn[2])
          : dl::base::conv2d(&args.get_args(0), kQuant, fn[0], fn[1], fn[2]);
```

<details>
<summary>完整的 espdl_p4.cpp（含 conv、LUT 和 Add/Mul 实现）</summary>

```cpp title="backends/esp32p4/components/espdl_adapter/espdl_p4.cpp"
extern "C" int espdl_p4_conv2d_s8(const int8_t* x, const int8_t* w, const int32_t* bias,
                                  const int8_t* w_exp, const int32_t* p, int8_t* y) {
  const int H = p[ESPDL_CONV_H], W = p[ESPDL_CONV_W], C = p[ESPDL_CONV_C];
  const int O = p[ESPDL_CONV_O], KH = p[ESPDL_CONV_KH], KW = p[ESPDL_CONV_KW];
  const int G = p[ESPDL_CONV_G], OH = p[ESPDL_CONV_OH], OW = p[ESPDL_CONV_OW];
  const bool depthwise = G != 1;
  if (depthwise && !(G == C && G == O)) {
    return ESPDL_ERR_UNSUPPORTED;  // esp-dl: grouped conv only as depthwise
  }

  TensorBase input = view({1, H, W, C}, x, p[ESPDL_CONV_X_EXP], dl::DATA_TYPE_INT8);
  TensorBase output = view({1, OH, OW, O}, y, p[ESPDL_CONV_Y_EXP], dl::DATA_TYPE_INT8);
  std::vector<int> exponents(w_exp, w_exp + O);
  TensorBase filter(depthwise ? std::vector<int>{KH, KW, O, 1} : std::vector<int>{KH, KW, C, O},
                    w, exponents, dl::DATA_TYPE_INT8, /*deep=*/false);
  if (!filter.data) {
    return ESPDL_ERR_UNSUPPORTED;  // exponent allocation failed
  }
  TensorBase bias_t = view({O}, bias, 0, dl::DATA_TYPE_INT32);

  // esp-dl padding order: top, bottom, left, right.
  std::vector<int> pads = {p[ESPDL_CONV_PT], p[ESPDL_CONV_PB], p[ESPDL_CONV_PL], p[ESPDL_CONV_PR]};
  dl::base::ConvOpArgs args(&output, &input, pads, &filter, {p[ESPDL_CONV_SH], p[ESPDL_CONV_SW]},
                            {p[ESPDL_CONV_DH], p[ESPDL_CONV_DW]}, G, &bias_t,
                            p[ESPDL_CONV_RELU] ? ReLU : Linear, nullptr, kMode, kQuant);
  if (args.size() != 1) {
    return ESPDL_ERR_UNSUPPORTED;
  }
  dl_kernel_erased_t fn[3] = {};
  if (!dl::base::dl_conv_ensure_kernels(fn, args.get_args(0), depthwise, kQuant, "espdl_iree")) {
    return ESPDL_ERR_UNSUPPORTED;
  }
  if (depthwise) {
    dl::base::depthwise_conv2d(&args.get_args(0), kQuant, fn[0], fn[1], fn[2]);
  } else {
    dl::base::conv2d(&args.get_args(0), kQuant, fn[0], fn[1], fn[2]);
  }
  return ESPDL_OK;
}

extern "C" int espdl_p4_lut_s8(const int8_t* x, const int8_t* table, const int32_t* p, int8_t* y) {
  if (p[0] < 0) return ESPDL_ERR_SHAPE;
  dl::base::lut_s8(y, x, p[0], table);
  return ESPDL_OK;
}

extern "C" int espdl_p4_binary_s8(const int8_t* a, const int8_t* b, const int32_t* p, int8_t* y) {
  const int n = p[ESPDL_BINARY_N], bl = p[ESPDL_BINARY_B_LEN], op = p[ESPDL_BINARY_OP];
  const int ea = p[ESPDL_BINARY_A_EXP], eb = p[ESPDL_BINARY_B_EXP], ey = p[ESPDL_BINARY_Y_EXP];
  if (n <= 0 || bl <= 0 || n % bl) return ESPDL_ERR_SHAPE;
  // esp-dl's int8 Add adds the integers: it needs one exponent for all three.
  if (op == ESPDL_BINARY_ADD && !(ea == eb && eb == ey)) return ESPDL_ERR_UNSUPPORTED;
  if (op != ESPDL_BINARY_ADD && op != ESPDL_BINARY_MUL) return ESPDL_ERR_SHAPE;

  // b repeats every bl elements: a is [n / bl, bl], b is [1, bl].
  TensorBase ta = view({n / bl, bl}, a, ea, dl::DATA_TYPE_INT8);
  TensorBase tb = view({1, bl}, b, eb, dl::DATA_TYPE_INT8);
  TensorBase ty = view({n / bl, bl}, y, ey, dl::DATA_TYPE_INT8);
  std::vector<dl::base::elemwiseArgsType<int8_t>> args =
      dl::base::get_elemwise_operation_args<int8_t>(&ty, &ta, &tb, kMode);
  if (args.size() != 1) return ESPDL_ERR_UNSUPPORTED;
  if (op == ESPDL_BINARY_ADD) {
    dl::base::elemwise_add(&args[0]);
  } else {
    dl::base::elemwise_mul(&args[0]);
  }
  return ESPDL_OK;
}
```

</details>

翻读 `esp-dl` 源码接这几个接口时，顺手确认了几条底层的约束细节：

1. P4 上确实走 round half to even，和参考实现一致。
2. `elemwise_add` 在 int8 下会直接把整数相加，所以强制要求 `ea == eb == ey`（两个模型里的 `Add` 全满足，不满足时 adapter 返回 `ESPDL_ERR_UNSUPPORTED`）。而 `elemwise_mul` 走 float scale 加 half even 舍入，对 2 的幂 scale 完全精确。
3. per-channel 权重的指数走 `CONFIG_PIE_V2_BOOST` 分支，它在 `dl_define_private.hpp` 里对 ESP32-P4 直接写死为 1。
4. 分组卷积只支持 `G = 1` 和 depthwise（`G = C = O`），其他情况直接返回 `ESPDL_ERR_UNSUPPORTED`。

## 上板跑通全部 76 组配置

为了尽量覆盖整张模型，测试脚本 `gen_vectors.py` 直接从 `rec` 和 `det` 的 `input IR` 里按算子参数去重抽样，收集了全部 76 种不重复配置（55 个卷积、17 个 Add/Mul、4 个 LUT）：

- 卷积沿用了模型真实的通道数、kernel 大小、stride、padding、dilation、groups、ReLU 和真实权重 exponent，只把空间高宽裁小到 `H <= 7`、`W <= 12`（保证至少能完整放下一个滑动窗口）。
- Add/Mul 按运算类型、广播形状和三个 exponent 去重。
- LUT 测了长度 1、15、16、1000 四档，把不满 16 字节、恰好对齐 16 字节以及长循环全部覆盖掉。

输入、权重和查找表使用固定种子 7 生成随机 int8，bias 为 `±2^14` 内的随机 int32。期望输出由 host 上的 `espdl_ref.c` 通过 `ctypes` 算出后直接编进一个约 5.3 MB 的 `vectors.c`，上板不光检查输出逐字节相同，还会检查输出缓冲区紧邻的哨兵字节有没有被踩脏。

测试工程建在 `backends/esp32p4/apps/kernel_test`，使用 ESP-IDF 6.0.3 和 `idf-next` 构建：

```toml title="backends/esp32p4/apps/kernel_test/idf.toml"
[project]
name = "espdl_p4_test"
target = "esp32p4"
idf = "6.0"

[dependencies]
espdl_p4 = { path = "../espdl_p4" }

[config]
ESP32P4_SELECTS_REV_LESS_V3 = true      # 板子是 rev 1.3
ESP_MAIN_TASK_STACK_SIZE = 16384
ESPTOOLPY_FLASHSIZE_16MB = true
PARTITION_TABLE_CUSTOM = true
PARTITION_TABLE_CUSTOM_FILENAME = "../../../../partitions.csv"
```

> [!warning] 自定义分区表路径
> 5.3 MB 测试向量让固件 app 体积涨到约 2.8 MB，超过了默认 1 MB 的 app 分区，所以配置里切到了 8 MB 的自定义分区表。由于 `idf-next` 是在 `build/esp32p4/dev/project/` 下生成实际的 ESP-IDF 工程，相对路径需要从生成目录往回算，暂时写成了 `../../../../partitions.csv`。

接上板子跑测试命令：

```sh
just esp-p4-kernel-test
```

串口输出直接全绿：

```text
ok   conv C3 O24 3x3 s2x2 p1111 g1 7x12                 2692 us
ok   conv C80 O6906 1x1 s1x1 p0000 g1 1x12             70714 us
ok   add n400 b80 e-1,-1->-1                             172 us
ok   lut n1000                                           154 us
...
76/76 cases passed
```

| 类别 | 用例数 | 覆盖情况 | 结果 |
| --- | --- | --- | --- |
| conv | 55 | 1×1、2×2、3×3、5×5、stride 2、各类 padding、depthwise、ReLU、6906 类 MatMul、O 非 16 倍数 | 76/76 逐字节一致 |
| Add/Mul | 17 | 模型内所有 exponent 组合，同形状与末尾广播 | 全部一致 |
| LUT | 4 | `n = 1, 15, 16, 1000` | 全部一致 |

第一次上板就 76/76 一次性对齐，省掉了在板上硬调数值误差的麻烦。另外从单测日志里也能隐约嗅到两个性能信号：一个是 `C80 -> O6906` 的最后一层 MatMul 12 行就要 70.7 ms（光权重就有约 552 KB，冷 cache 直接从 flash 拖数据很慢），另一个是 5 个元素的 `add` 也要 120 us，小算子的函数调用和 cold cache 开销不低。不过具体热点的拆解要等把整张模型跑起来再看。

单个算子的 adapter 在板上验证通过后，下一步就是把 IREE 的 C runtime 也交叉编译进固件，让整张 `rec` 真正跑起来：[把 IREE runtime 带上 ESP32-P4](./iree-runtime-on-esp32p4.md)。
