# Blog Repo Conventions

本仓库是一个静态 Astro 站点，同时将 `src/content/blog/` 直接作为 Obsidian vault 使用。写文章或重写现有系列时，所有内容必须同时满足 Astro 构建要求与 Obsidian 预览一致性。

## 1. 目录与系列分组

- 博客根目录：`src/content/blog/`
- 每个子文件夹自动成为一个系列（如 `Lumilio-Photos/`、`Jetson-Yolo/`、`IREE-Inference/`）。
- 以下划线 `_` 开头的文件夹或文件会被 content collection 忽略：
  - 模板：`src/content/blog/_templates/Blog-Template.md`
  - 图片资源：放在对应系列的 `_assets/` 目录（如 `src/content/blog/IREE-Inference/_assets/`）
- 系列显示名规则（见 `src/utils/blog.ts`）：
  - `groupLabelOverrides` 中定义了精确大小写映射（如 `iree-inference` -> `IREE Inference`、`jetson-yolo` -> `Jetson YOLO`、`lumen` -> `Lumen`、`lumnn` -> `LumNN`）。
  - 未配置 override 的目录按 `-` / `_` 切分并首字母大写（如 `Lumilio-Photos` -> `Lumilio Photos`）。

## 2. Frontmatter Schema（见 `src/content.config.ts`）

| 字段 | 要求 | 说明 |
| --- | --- | --- |
| `title` | 必填 | 系列文章按 `@Series: 文章标题` 命名（支持半角 `:` 或全角 `：`）。站点在系列页/面包屑会自动剥掉 `@Series:` 前缀，同时在 Obsidian 列表里保持清晰辨识。 |
| `pubDate` | 必填 | `YYYY-MM-DD` 格式日期。 |
| `description` | 建议填写 | 显示在标题下方及文章列表页（`PostRow.astro`）。写一句简洁清晰的话说明本文解决什么或构建什么（约 20–50 字）。 |
| `updatedDate` | 可选 | 仅当与 `pubDate` 不同时在页面渲染 `Revised` 日期。 |
| `order` | 建议填写 | 正整数（默认 `1`），决定文章在系列内的阅读顺序和上下篇导航。 |
| `status` | 建议填写 | `sketch`（有意未完稿）、`inked`（已完成）、`shelved`（项目停止但保留笔记）。 |
| `draft` | 建议填写 | 布尔值，默认 `false`。`true` 时仅在 `npm run dev` 可见，不进入 `npm run build` 产物。 |
| `tags` | 可选 | 字符串数组。 |
| `heroImage` | 可选 | 文章头图路径或留空。 |
| `lang` | 可选 | 缺省为 `zh-Hans`。写全英文正文时可设为 `en`。注意文章列表页的标题与 `description` 仍按 `zh-Hans` 排版。 |

## 3. 新建笔记命令

```sh
npm run new -- "A title"                      # -> src/content/blog/Notes/a-title.md
npm run new -- "A title" --in IREE-Inference  # -> 写入指定系列，自动填充 @Series 前缀与下一个 order
```

脚本默认设置 `status: sketch`、`draft: true`。

## 4. Markdown 扩展与排版细节

以下写法在 Obsidian 和 Astro 站点渲染一致（配置于 `astro.config.mjs` 和 `src/lib/markdown/`）：

1. **标题层级（`Post.astro` & `prose.css`）**：
   - 正文用 `##` 作为主小节、`###` 作为子小节；不要在正文里使用 `#`（文章主标题已是 `<h1>`）。
   - 左侧栏 `Contents` 目录（TOC）只收录最顶层标题及其下一级（即 `##` 和 `###`），且仅当收录项大于 1 个时显示。`####` 不会进入目录。
2. **站内互链（`remarkNoteLinks`）**：
   - 必须使用相对 `.md` 路径，兼容 Obsidian 跳转与 Astro 构建：
     - 同系列：`[Basic Commands](./basic-commands.md)`
     - 跨系列：`[React Context](../Lumilio-Photos/react-context-provider.md#总结)`
   - 构建时会自动转换为 `/blog/<series>/<slug>/`。不要在 Markdown 正文里硬编码 `/blog/...`。
3. **图片（`_assets/`）**：
   - 使用标准相对路径 Markdown：`![图片描述](./_assets/pic.png)`。Astro 会自动解析并优化，不要用 MDX `import`。
4. **代码块标题（`codeFrame`）**：
   - 支持 `title="..."` 元信息，例如：
     ````markdown
     ```c title="backends/esp32p4/components/espdl_adapter/espdl_p4.cpp"
     ...
     ```
     ````
5. **Callout 提示块（`remarkCallouts`）**：
   - 使用 Obsidian 语法：
     ```markdown
     > [!note] 可选标题
     > 补充说明内容。

     > [!warning]
     > `warning` / `caution` / `danger` / `important` 会在页面带朱红色标记点。
     ```
6. **Mermaid 图表（`remarkMermaid`）**：
   - 使用 ```` ```mermaid ````（可选 `title="..."`），构建期通过 `pele` 预渲染为 SVG，避免纯客户端闪屏；修改或新增 Mermaid 图后务必跑一次 `npm run build` 确认没有语法警告。

## 5. 本地预览与构建验证

```sh
npm run dev    # 本地预览，包含 draft: true 的草稿
npm run build  # 静态构建到 ./dist/，校验 schema、图片、相对链接与 Mermaid
```
