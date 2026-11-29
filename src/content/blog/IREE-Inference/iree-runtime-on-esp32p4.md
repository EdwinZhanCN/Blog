---
title: "@IREE Inference: 把 IREE runtime 带上 ESP32-P4"
description: 把 IREE 3.13 的 C runtime 交叉编译进 ESP-IDF 固件，补齐单线程 proactor 并接上 import provider，让整张 rec 在 ESP32-P4 上跑通。
pubDate: 2026-11-22
updatedDate: 2026-11-28
order: 6
tags:
  - IREE
  - ESP32-P4
  - ESP-IDF
  - Runtime
status: inked
draft: false
---

前几篇分别把编译器端和单个 `esp-dl` kernel 校验通了，这一步把 IREE 3.13 的 C runtime 交叉编译进 ESP-IDF 固件，让整张 `rec` 模型真正在 ESP32-P4 上跑起来。

最终烧进板子跑合成图 `"total"` 的串口输出长这样：

```text
module loaded in 14 ms (1163721 bytes at 0x40194b40)
run 0: 455 ms
output: 0 of 276240 values differ from the host, argmax same at 40/40 steps
...
3/3 runs bit-exact with the host (input text "total")
```

固件从 flash 直接加载 `vmfb`，跑 3 次 `1×40×6906` 的推理，每一次输出都和 host 上用参考实现算出的结果逐字节一致（PSRAM 峰值约 3 MB）。从零接通的过程中主要卡过四个点，下面按碰到的顺序一个个解掉。

## 运行时是怎么串起来的

固件侧沿着 IREE 官方的 `samples/static_library` 搭：

```mermaid
flowchart TD
  A["app_main"] --> B["iree_runtime_session · bytecode VM (vmfb)"]
  B --> C["local-sync HAL device"]
  C --> D["static library loader (rec.espdl.p4.o)"]
  D --> E["import provider · espdl_p4_lookup"]
  E --> F["esp-dl adapter"]
```

compile 期产出的静态库 `.o` 直接链接进固件，而 `local-sync` HAL device 只是一个纯单线程同步执行器。初始化 device 时通过 `iree_hal_static_library_loader_create` 注册一个 `resolve_imports` 回调，运行期 VM 遇到外部符号就按名字去查 `espdl_p4_lookup`：

```c title="bench_rec/src/main.c（节选）"
static iree_status_t resolve_imports(void* self, iree_host_size_t count,
                                     const char* const* symbol_names,
                                     void** out_fn_ptrs, void** out_fn_contexts,
                                     iree_hal_executable_import_resolution_t* out_resolution) {
  iree_hal_executable_import_resolution_t resolution = 0;
  for (iree_host_size_t i = 0; i < count; ++i) {
    if (out_fn_ptrs[i]) continue;
    const char* name = symbol_names[i];
    const bool optional = iree_hal_executable_import_is_optional(name);
    if (optional) ++name;
    espdl_import_fn_t fn = espdl_p4_lookup(name);
    if (fn) {
      out_fn_ptrs[i] = (void*)fn;
      out_fn_contexts[i] = NULL;
    } else if (optional) {
      resolution |= IREE_HAL_EXECUTABLE_IMPORT_RESOLUTION_MISSING_OPTIONAL;
    } else {
      return iree_make_status(IREE_STATUS_NOT_FOUND, "import %s not provided", name);
    }
  }
  if (out_resolution) *out_resolution = resolution;
  return iree_ok_status();
}
```

## 坑 1：runtime 和固件必须用同一个 libc

交叉编译遵循 IREE 的 bare-metal 选项：`CMAKE_SYSTEM_NAME Generic`、`IREE_PLATFORM_GENERIC=1`，关掉线程和文件 I/O，只开 `local-sync` driver，编译器使用 ESP-IDF 自带的 `riscv32-esp-elf-gcc`（ABI `ilp32f`）。

第一轮链接直接报了一串 `undefined reference to '__getreent'`。原因是 ESP-IDF 6 默认启用了 picolibc（`CONFIG_LIBC_PICOLIBC=y`），而单独编 IREE runtime 时没加 specs 参数，工具链默认拉了 newlib 的头文件，`__getreent` 正是 newlib 特有的重入符号。在 toolchain 文件里补上 `-specs=picolibc.specs`，再把 `-march` 对齐到固件使用的标准指令集就解掉了：

```cmake title="backends/esp32p4/cmake/p4_toolchain.cmake（节选）"
set(_flags
  "-march=rv32imafc_zicsr_zifencei_zaamo_zalrsc -mabi=ilp32f -specs=picolibc.specs"
  "-ffunction-sections -fdata-sections"
  "-DIREE_PLATFORM_GENERIC=1 -DIREE_FILE_IO_ENABLE=0"
  "-DIREE_DEVICE_SIZE_T=uint32_t -DPRIdsz=PRIu32"
  "-include ${CMAKE_CURRENT_LIST_DIR}/iree_p4_config.h")
```

配置 CMake 时还有几个 32 位目标上的小问题：

- `IREE_TIME_NOW_FN` 是一段带分号的函数体，直接塞在 `-D` 里会被 CMake 列表语法吃掉分号，放到 `-include iree_p4_config.h` 里接 `esp_timer` 更稳。
- 32 位 picolibc 下 `uint32_t` 是 `long`，IREE 内部 printf 格式会报类型警告，编 runtime 时关掉 `IREE_ENABLE_WERROR_FLAG`，固件这边引入 IREE 头文件目录时也标成 `SYSTEM`。
- 交叉编译过程需要调用宿主机上的 `iree-flatcc-cli`，用 `-DIREE_HOST_BIN_DIR` 指到 host 构建产物目录。

## 坑 2：IREE 3.13 的 sync device 缺 generic proactor

链接能过之后运行仍然会失败，因为 IREE 3.13 的 `iree_hal_sync_device_create` 要求传入一个 proactor pool（IREE 新引入的 `iree/async` 层）。而打开 `IREE_PLATFORM_GENERIC` 后，官方自带的 `iree_async_proactor_create_platform` 只是个空壳，调用直接返回 `UNAVAILABLE`。

顺着 `sync_device` 的源码往下查，发现它实际用到 proactor 的地方只有 notification（给内存池和 semaphore 做唤醒通知）。在单线程、全同步内联执行的前提下，notification 根本不需要阻塞挂起：

- `signal` 时 IREE 自己已经把 epoch 加了一，proactor 什么都不用做。
- `wait` 时没有别的线程能改变状态，直接检查当前 epoch 有没有越过调用方的 token 就行。

于是可以在组件 `components/iree_hal_p4/iree_p4_proactor.c` 里实现一个只支持 notification 的单线程 proactor（其余 socket、文件、event、fence 全返回 `UNIMPLEMENTED`），通过定义同名符号 `iree_async_proactor_create_platform` 接入。因为 IREE 自己的平台实现单独放在一个 `.o` 里，只要组件库启用 `WHOLE_ARCHIVE` 先于 runtime 归档被链接，链接器就会直接采纳我们提供的版本（这一点可以在生成的 map 文件里核对）。

另外 proactor pool 默认还会为每个 proactor 起 poll 线程，创建 pool 时把 runner 清零即可跳过建线程，再顺手给被引用的 `iree_thread_create` 留一个返回 `UNAVAILABLE` 的空桩。

> [!warning] 同名符号替换需要注意升级
> 靠链接顺序替换 IREE 内部符号只在当前目标文件没有其他被引用符号时才干净。升级 IREE 版本时需要重新看一眼 map 文件，避免出现重复定义或者悄悄连回官方空壳实现。

## 坑 3：嵌入的 `vmfb` 要 64 字节对齐

代码跑起来以后，第一次加载模块就报错退出：

```text
iree/runtime/src/iree/vm/bytecode/verifier.c:27: INVALID_ARGUMENT; FlatBuffer verification failed: table field not aligned
```

原因很单纯：ESP-IDF 自带的 `EMBED_FILES` 不保证二进制数据的对齐，FlatBuffer 校验直接过不去。把嵌入方式改成一段带 `.balign 64` 的汇编模板即可：

```asm title="bench_rec/rec_model/model_data.S.in"
    .section .rodata.rec_model_vmfb, "a"
    .balign 64
    .global rec_model_vmfb_start
rec_model_vmfb_start:
    .incbin "@VMFB@"
    .global rec_model_vmfb_end
rec_model_vmfb_end:
```

顺便记住在 CMake 里给目标补上 `OBJECT_DEPENDS`，否则重新编完模型替换了 `vmfb` 文件，构建系统不会自动重编这层汇编，烧进去的还是旧权重。

## 坑 4：`out_resolution` 可能是 NULL

对齐修好后，板子终于加载完模块并执行到第一个 dispatch，然后触发了 Store access fault。用 `addr2line` 解开调用栈，停在 `resolve_imports` 刚开头的 `*out_resolution = 0;`：

```text
resolve_imports at bench_rec/src/main.c:37
iree_hal_executable_library_initialize_imports
iree_hal_static_library_loader_try_load
iree_hal_local_executable_cache_prepare_executable
```

原来 `iree_hal_executable_library_initialize_imports` 这条路径如果不关心解析详情，传进来的 `out_resolution` 就是 `NULL`（host 上走 executable plugin 是另一套接口，之前没暴露出来）。改成先用局部变量累计，最后判空写回就彻底通了。

跑通之后第一遍是 455 ms，和理想性能还差一大截。下一篇先用计时把这 455 ms 拆开，看看时间究竟花在了 flash、PSRAM 还是调度上：[rec 在 ESP32-P4 上从 456 ms 到 123.7 ms](./optimizing-rec-on-esp32p4.md)。
