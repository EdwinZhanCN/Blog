# Style Guide & Anti-Patterns

这份对照文档从仓库里两套真实样本中抽取出具体的写作指纹，并用 `IREE-Inference` 现有稿件作为反面教材，给出可落地的改写标准。

---

## 一、从两套样本学什么

### 1. `Lumilio-Photos/react-context-provider.md`（以及 `wal-wait-ahead-logging.md`）

这篇展现了 Edwin 写中文技术文章最核心的骨架与语感：

1. **先搭阶梯，不空降方案**
   开篇用一行 `参考项目 [流明集](...)` 锚定上下文，然后从 `useState` -> `useReducer` 一路讲下来，在引入 `useContext` 之前先写了一个可运行的 `ComponentA -> ComponentB -> ComponentC` 例子，让读者亲眼看到“组件 A 和 B 成了管道工”，最后才点名：**我们称这种结构为 Prop Drilling**。
2. **带着读者看代码，而不是给代码做摘要**
   常用过渡语很自然，像在旁边边敲边讲：
   - `从见到它的第一刻起，你就能窥探到整个 React 框架是如何设计 hooks 的。即，暴露一个变量、一个方法，并传入一些起始参数。`
   - `想象一下下面这种组件情景：`
   - `现在，让我们结合 Lumilio-Photos 项目中的 UploadContext.tsx 示例，一步步剖析如何构建一个功能完善的 React Context。`
   - `显而易见，……` / `这样子，我们就能……`
3. **自然的中英混排，不硬翻**
   - 遇到英文术语直接放进中文句子里：`hooks`、`Prop Drilling`、`reducer`、`dispatch`、`time-consuming 的`。
   - 偶尔带一句顺手的英文过渡连接词：`Simply put，当你写了很多 useState 时，那么你就该考虑将它们封装成 useReducer。`（同一句式在 `Lumen/pragmatic-inference-like-triton.md` 也自然出现过）。
   - 不强迫把每个专业词都写成“反量化（Dequantize）”。只有第一次出现、确实需要中文解释时才点一下。
4. **讲选型时落到自己的真实环境**
   比如 `wal-wait-ahead-logging.md` 解释为什么不用 Redis：
   `这里也是因为我已经有 4 个容器了，我希望克制容器的使用，这有利于保证程序的轻量化设计。`
   这种“因为我自己的条件是这样，所以我克制了复杂度”的表达非常有真人感，比空泛的“降低运维复杂度”强得多。
5. **克制而好用的结尾**
   `## 总结` 不重复罗列前面说过的话，而是给出一个只有 10 行的类型与函数骨架，让读者合上文章时脑子里留下清晰的结构图。

### 2. `Jetson-Yolo` 系列（7 篇连载）

这套系列展现了 Edwin 组织多篇实战教程的节奏与取舍：

1. **目录按“读者真正在机器上动手的顺序”排**
   `Introduction` -> `Basic Commands` -> `Ubuntu Desktop and JetPack` -> `Downloads Applications` -> `Setup the Environment Using Anaconda` -> `Code and Run YOLOv8` -> `YOLOv8 Segmentation With CSI Camera`。
   不假定读者已经配好一切，也不把核心跑通前必须踩的坑藏起来。
2. **总览篇（`introduction.md`）负责定预期，不写成“项目架构说明书”**
   `Jetson-Yolo/introduction.md` 全篇 65 行，固定由 6 个清爽板块组成：`引子 -> What You Need -> Why [平台] -> Why [方案] -> Reading Order -> Practical Scope`。
   注意它里面**没有**架构框图、**没有**跑分表、**没有**“为什么没选另一个框架”的选型辩护、目录也只是干净的编号链接。它站在“带读者开始这套实践”的角度说话，而不是在给仓库写 README。
3. **版本取舍用人话讲清楚**
   > In the original setup behind this guide, JetPack 5.1.3 was chosen deliberately because:
   > - JetPack 6 was still rough for some dependencies
   > - many third-party setup notes and prebuilt wheels still targeted JetPack 5
   > - TensorRT and CUDA compatibility was easier to reason about

   简单、直接、没有形式主义的四栏表格。
4. **观点明确、照顾真实使用处境**
   - 给出个人建议：`On Jetson Orin Nano, I do not recommend starting with large IDEs like PyCharm if your goal is lightweight local inference work. They can consume memory that is better left to the actual model runtime.`
   - 照顾实际网络环境：在 `pip` 和 `git clone` 后面顺手附上清华源和国内镜像命令。
5. **每走完一段都有“怎么确认通了”**
   - 装完 `jtop` 重启后看仪表盘和版本页；
   - 建完 conda 环境后跑 `which python` 看路径是不是指向 `anaconda3/envs/yolov8/`；
   - 跑导出时开另一个终端盯 `jtop`，跑完去检查 `runs/` 目录。
6. **排错紧跟在实战之后**
   `libffi`、`libgomp.so.1` static TLS block、GStreamer cache 清理，全放在 CSI 摄像头分割那一篇的 `## Common Runtime Issues` 里，读者跑起来撞墙时顺手就能解。

---

## 二、七个典型“AI 味”反模式与改写对照

下面的反例全部取自重写前的 `src/content/blog/IREE-Inference/`。改写时逐条避开。

### 反模式 1：摘要和开头段做成“指标轰炸”

**AI 原文（`IREE-Inference/introduction.md`）：**
> `description`: 用 IREE 当跨平台运行时，在 ESP32-P4 上通过 custom dispatch 调用乐鑫 esp-dl 的手写 kernel。PP-OCRv6 tiny 在 host 上与 ONNX Runtime、ESP-PPQ 逐位一致；rec 在板上整模型和 host 逐字节一致，79 个 dispatch 全部走 esp-dl，123.7 ms，和 esp-dl 自己的 dl::Model 在同一量级。

紧接着正文第一段把 `123.7 ms`、`79 个 dispatch`、`det 还没上板` 再报一遍，第二段又来一个 `## 一段话总结` + 两张优化结果表。读者还没弄明白为什么要做这件事，整套故事已经剧透光了。

**改写方向：**
- **`description` 只留一句话说清主旨**，对齐 `Jetson-Yolo` 和 `React Context` 的写法：
  `用 IREE 当跨平台运行时，在 ESP32-P4 上通过 custom dispatch 接管 esp-dl 的手写 kernel，把 PP-OCRv6 tiny 跑起来。`
- **正文开篇先立问题与动机**：为什么想用 IREE 跨平台跑 OCR？但在 ESP32-P4 上直接编译会遇到什么墙（没有 RVV，LLVM 把卷积展成十几 MB 标量代码，flash 根本装不下）？所以整个系列要解决的是什么路线，最终把 `rec` 跑到了和 `dl::Model` 同量级的结果顺手带出即可，不要开场塞满表格。

---

### 反模式 2：硬套“决策四件套”模板

**AI 原文（`IREE-Inference/introduction.md`）：**
```markdown
### 决策：IREE 加 esp-dl kernel，而不是直接用 esp-dl 运行时
- **当时的情境**：...
- **考虑过的方案**：...
- **选择与理由**：...
- **事后看**：...
```
一连 4 个一模一样的四栏 bullet，读起来像内部评审 PPT 转成了 Markdown。

**改写方向：**
总览篇直接按 `Jetson-Yolo/introduction.md` 写导读，不留这种四格选型辩护；具体到正文章节里需要解释“为什么换方案”时，用平实段落顺着问题推出来就行：
> IREE 官方的 custom dispatch 示例靠 transform spec 做匹配，第一版也确实用它换掉了 `rec` 里 21 个 pointwise conv。但继续往普通卷积扩的时候很快撞了墙：stride、padding 和 kernel 大小每换一种组合就得加一条 pattern，更麻烦的是它读不到常量数值，没法校验 2 的幂 scale 或打包权重。换成 Python MLIR 绑定加上 numpy 来直接改写 `input IR` 之后，这些问题就都变成了普通代码。

---

### 反模式 3：通篇 `**加粗短语。** 一两句解释` 的压缩清单体

**AI 原文（`IREE-Inference/custom-dispatch-to-espdl.md` / `espdl-adapter-on-esp32p4.md`）：**
```markdown
- **权重布局。** esp-dl 在 P4 上的 conv kernel 要求权重按它的打包格式存放……
- **舍入。** 文档说 P4 是 round half to even，但没在板上确认过。
- **Add 的指数。** 不确定 esp-dl 的 int8 Add 对输入、输出的 exponent 有什么要求。
- **per-channel 指数。** P4 上 conv 权重按通道量化，不确定……
```
AI 极其喜欢用“加粗标签 + 句号 + 解释”来模拟“条理清晰”，结果整篇文章全是断断续续的卡片，没有段落推演。

**改写方向：**
- 如果这几件事在后面本来就要逐一展开，开头就用一两句平实的散文引出问题，不要先列四张卡片再逐个复述；
- 确实需要列举时，用普通有序/无序列表讲动作或要点，去掉句首那层机械的 `**加粗词。**`。

---

### 反模式 4：每篇固定套娃 `契约 / 边界 / 局限 / 复现 / 小结`

**AI 原文症状：**
第 2、3、4、5、6、7 篇几乎每篇都挂着 `## 边界` + `## 小结`，第 5 篇还单独起 `## 契约`、`## 实验设置`、`## 局限`、`## 复现`。章节名像是代码生成器批出来的。

**改写方向：**
标题必须**服务于当前这一步在解决什么具体问题**。例如：
- 第 2 篇（量化）：从“为什么 `2^k` scale 让 requantize 变成一次移位”讲起 -> 澄清量化方案 vs 算法 -> 用 ESP-PPQ 导出 QDQ 并对齐官方 `.espdl` 算子（顺便把 `Gelu`/`HardSwish`/预处理错位在这里展开）-> 最后导出并跑通三方逐位比对。
- 第 5 篇（adapter）：板子还没到时先用 `espdl_ref.c` 定下接口和舍入基准 -> 看清权重打包、per-channel exponent 和 `TensorBase(deep=false)` 怎么把 IREE buffer 包进去 -> 上板用 `gen_vectors.py` 跑 76 组配置逐字节验收，顺带看清大尺寸 MatMul 耗时落在哪里。
把 `复现` 命令放回真正跑这一步的地方（就像 `Jetson-Yolo` 把命令直接放在步骤里）。

---

### 反模式 5：高频“防御性免责声明”与“项目文档味”

**AI 原文高频句式：**
- `那份代码已经删掉，数字也没有再复核，只用来说明……`
- `这一点我没有从理论上推导，是靠下文的三方对比实测确认的。`
- `我推测瓶颈在 flash 读取带宽，但没有验证。`
- `可能是函数调用加冷 cache 的开销，原因我没查。`
- `不在范围内：ESP32-S3（因为……）` / 总览里堆满 Kconfig 宏、版本号清单和全系列每一步的详细数字表。

写博客不是交项目审计报告，也不是写内部 README。每件事都要补一句“我没查/代码不在了/不在范围内”，反而暴露出很重的 AI 防御感。

**改写方向：**
- 没复核的支线或无关对比直接略过，或者只用一句自然话带过量级（比如“早期跑纯标量版一次要二十多秒”），不要开一个 `[!note]` 解释代码已经删掉；
- 硬件 macro、版本矩阵和详细优化表放回真正用到它们的那一章，总览保持 `Jetson-Yolo/introduction.md` 那种 60 行左右的轻快篇幅；
- 不要写 `## 目前的进度`、`## 现状与下一步`、`## 已知局限` 这类项目文档/周报栏目。博客在讲“怎么做的、为什么有效”，不是在汇报工程排期；如果某个模型（比如 `det`）只写到 host 验证，在开篇交代文章范围时顺口带一句就行。

---

### 反模式 6：把本该带读的代码折叠或概括掉

**AI 原文症状：**
正文只用抽象句子概括流程，真正的代码塞在 `<details>` 里，或者只贴 4 行断章取义的片段。

**改写方向：**
学习 `React Context` 的做法：
- 读者跟着读时最想看到“改造前后究竟长什么样”、“import provider 到底怎么把名字映成函数指针”、“原位 dispatch 在 Python 重写器里改了哪几行”。
- 给够理解所需上下文的代码块，加上 `title="..."` 标明路径，代码下面用几句人话点出设计要点（比如为什么 `espdl_p4` 的 `TensorBase` 要传 `deep=false`，为什么缓存 hit 之后必须把 `base_args` 拷到栈上改）。
- 只有真正超过 60–80 行、属于重复胶水的全量文件，才考虑放进 `<details>`。

---

### 反模式 7：把有价值的真实踩坑孤立到篇末复盘

**AI 原文症状：**
总览把 `预处理写错`、`ReLU 谓词写错` 塞进 `## 不顺的`，好像只是给项目做年终总结。

**改写方向：**
真实踩坑是技术博客最鲜活、最区别于官方文档的部分，把它们放回发生的那一章：
- 写预处理与导出对齐时，直接写出“一开始 `rec` 的校准误用了 `det` 的 ImageNet mean/std，结果输入 exponent 成了 `-6` 而不是官方的 `-7`，直到把官方 `.espdl` 拆开对照才抓出来”。
- 写重写器匹配时，直接讲“匹配逻辑里最隐蔽的 bug 不是报错，而是静默漏配，`arith.cmpf` 的 `ugt` 编码是 `9`，写成 `8` 以后整个模型依然能过校验，只是几十个带 ReLU 的 conv 会悄悄留给 IREE”。

---

## 三、句式与表达快速自查表

写完之后扫一遍，看到左边这些味道重的写法，直接往右边替换：

| 尽量少写 / 避开 | 更像 Edwin 的表达 |
| --- | --- |
| 本节旨在介绍… / 本文将从以下几个方面… | 这篇要解决的问题很简单：… / 先看一个具体场景：… |
| 暖场垫话（“动手前先对齐…”、“在深入之前先看…”、“要解开这个死结…”） | 直接删掉，下一句往往就是正题，保持 `Jetson-Yolo/introduction.md` 的紧致篇幅 |
| “我写了 `espdl_ref.c` / 我加了个 proactor / 我写了个脚本” | 很多代码由 Claude 协作完成，不要把写代码都挂在“我”头上；改用模块做主语（`espdl_ref.c 定义了…`、`这一步引入了…`）或用“我们”，只在硬件条件、实验动机和选型判断时用“我” |
| 分号 `；` | 正文基本不用分号，直接断成短句用句号 `。`，或用逗号 `，` |
| `**优点一：** …` / `**问题在于：** …` | 直接写成连贯段落，用“这样一来”、“问题在于”、“Simply put，”衔接 |
| 经过上述步骤，我们实现了端到端闭环 | 到这里，从量化导出到板上跑通整条链路就接上了 |
| 诚然 / 综上所述 / 值得注意的是 / 毋庸置疑 | 删掉过渡废话，直接进下一句判断 |
| 每篇固定 `## 边界` + `## 小结` | 结尾给结构骨架、给下一步问题，或者做完验证自然结束 |
| 一句塞进三个逗号 + 两个括号补充 | 拆成两三句短句，一次只讲一个意思 |
| 破折号 `——` 与高频 `**加粗**` 重点词 | 实测 `Lumilio-Photos`、`Lumen`、`Jetson-Yolo` 全文 `——` 出现 0 次，`**加粗**` 也极少使用；改用逗号、冒号或短句，术语和数字直接写或用反引号即可 |
