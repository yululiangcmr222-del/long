# Long — 本地优先的 AI 编程助手

**使用 TypeScript 构建的开源 AI Coding Agent，提供终端 CLI、Web 界面和桌面客户端，可连接兼容 OpenAI 的模型服务。**

[项目官网](https://yululiangcmr222-del.github.io/long/) · [English](README.md) · 简体中文 · [反馈问题](https://github.com/yululiangcmr222-del/long/issues)

## 能做什么？

- **读代码、改文件、运行命令**：通过 `read`、`write`、`edit`、`bash` 工具处理项目任务，实时查看执行过程。
- **自选模型**：支持 OpenAI Chat Completions 协议，需要模型支持工具调用；暂不支持原生 Anthropic、OpenAI Responses 或 OAuth。
- **三种使用方式**：终端、浏览器，以及 Windows / macOS Electron 桌面客户端。
- **本地会话记录**：按项目继续会话，支持上下文压缩和运行中追加指令。
- **可扩展的 TypeScript 核心**：模型适配、Agent 循环、运行时和编码工具分包实现。

“本地优先”指程序和会话存储在本机，并不意味着模型离线运行。对话、工具结果和附件可能发送到你配置的模型服务。

## 快速开始

准备 Git、Node.js **22.18 或更高版本**、npm 和 Bash（Windows 可安装 Git for Windows）。

```sh
git clone https://github.com/yululiangcmr222-del/long.git
cd long
npm ci
npm run chat
```

1. 打开 **http://127.0.0.1:3210**。
2. 在「模型设置」填写 API 地址、模型 ID、API Key 或密钥环境变量，并选择默认模型。
3. 打开一个可信项目，先尝试只读任务，例如：“这个项目的测试入口在哪里？”

仅体验界面、不调用模型：启动前在 `.env` 中设置 `HARNESS_MODE=demo`。

Long 对每个数据目录只运行一个常驻本地 daemon（由 `apps/server` 启动），桌面端、CLI 和 ACP 都连接它；列表、会话、工具运行和上下文都保存在这个进程中。

- 桌面端或 CLI 在服务不存在时会自动启动后台 daemon；关闭桌面窗口不会停止正在运行的任务，再次打开会重新连接到同一个 daemon。
- `npm run chat` 在前台运行 daemon，适合查看日志或用 Ctrl+C 停止；若已有 daemon，它会打印当前地址并退出。
- `npm run daemon:stop` 请求常驻 daemon 保存并优雅退出。
- daemon 将实际端口和每次启动的临时 token 写入 `<数据目录>/daemon.json`；数据目录默认 `~/.harness-chat`，也可用 `HARNESS_DATA_DIR` 指定。

### 终端使用

```sh
npm run cli
# 或执行一次任务
npm run cli -- --workspace . "解释这个项目的目录结构"
```

CLI 与本地服务共享模型、工具和历史记录。工具执行没有逐次审批，只应打开可信项目。

### 通过 ACP 客户端使用 Long（ACP v1）

1. 在 Long 仓库执行 `npm run chat`，并保持服务运行。多个 ACP 会话共用此服务，模型和密钥在服务端配置。
2. 在支持自定义 stdio ACP Agent 的客户端中，将程序设为 `node`（或其绝对路径），参数依次设为本机 `apps/cli/src/cli.ts` 的绝对路径和 `acp`，即 `node /absolute/path/to/long/apps/cli/src/cli.ts acp`。不要通过 npm 启动协议进程，stdout 专供 JSON-RPC。
3. 若聊天服务不在默认端口 `3210`，给 ACP 子进程设置相同的 `PORT` 环境变量。新建线程并选择 Long，即可发送文本和资源链接、查看工具状态或取消当前任务。ACP 入口会按原顺序传递链接名称和 URI，不会自动读取文件或下载链接内容。

Long 会在新建或恢复会话时提供模型选项，支持在当前会话中切换并保存模型（`session/set_config_option`，也兼容旧版 `session/set_model`）。Long 支持 `session/resume` 重新接到已有 Long 会话（不重放历史）；客户端和 Long 服务重启后可以继续同一会话。完整能力仍限于 ACP v1 的基础会话与提示，不含权限询问、slash commands、历史导入或用量上报。

ACP 客户端可在 `session/new`、`session/resume` 中为会话传入 MCP 服务器；Long 会在该会话首次提示时连接其中的 stdio 或 Streamable HTTP 服务器，工具只加入这个会话。配置只在 Long 服务进程内保留，不写入磁盘，也不会出现在 `/api/info`；恢复会话时客户端应重新传入。SSE 不支持，值按字面使用，不做 `${VAR}` 展开。仍可在 Long 聊天服务端通过 `mcp.json` 配置全局工具。

ACP 进程断开会取消它正在执行的任务，但不会回滚已完成的文件修改。模型和密钥仍在 Long 服务端配置。

不同线程使用不同会话；需要隔离文件修改时请使用不同工作目录。此入口不提供工具审批或沙箱，也不负责自动拆分任务。

### Git 工作区

在本机开启 shell 并打开 Git 仓库根目录后，使用侧栏项目菜单 **⋯ → Git 工作区…** 选择已有 checkout，或按分支新建工作区。新目录集中在 `<主仓库>-worktrees/` 下；选择只影响新会话，已有会话仍绑定原目录。移除 checkout 不删除分支或对话；强制移除会丢失本地文件。此界面不限制 shell 手工创建目录。

## Web 对话界面

安装依赖后运行 `npm run chat` 构建并启动服务。访问 `http://localhost:3210/` 即可使用，自定义端口请相应替换。旧版界面及入口已移除。只修改前端时，运行 `npm run build:web` 后刷新即可。

界面使用同一份会话。请重启至支持 `historyPage` 的新版后端。历史每次传输最多 20 轮，前端最多同时显示三页（60 轮），单轮大小不限。界面使用 `deferMedia=1`，历史页只带用户图片的位置，图片由浏览器在接近视口时单独请求，并校验会话、页码和历史版本。若阅读期间历史已更新，点击“回到最新消息”刷新。首次读取仍需解析完整 JSON。未变化的小于等于 12 MB 的普通会话可复用最多三个只读快照。超过 12 MB、按当前格式写入且有 21～200,000 条消息的普通会话，侧栏扫描或首次分页读取可建立内存字节索引（最多八个会话）。命中后普通翻页按页读取，文件变化、索引不可用、运行中、全文搜索和概览仍使用完整读取；首次建索引也需要完整解析。可复用的分页位置、计数、文件标识和修订摘要写入同目录的 `.ranges` 缓存，不复制标题、消息或图片。重启后验证缓存和源文件标识，并从 JSON 重新读取头尾元数据；缓存缺失、损坏或失效时回退完整读取。侧栏首次扫描大文件时优先在工作线程中生成索引，失败后回退到普通读取。上下滚动到边缘继续翻页，点击“回到最新消息”返回末尾。右侧对话导航轨按已加载轮次显示脱敏首行摘要，点击即可定位；需要跨页查找时使用会话内搜索，结果最多分三行显示并标出当前命中/总数。

在非归档会话中按 Enter 发送、Shift+Enter 换行。发送会调用当前配置的模型及工具，切换会话不会取消运行；使用“停止”请求取消。上翻暂停跟随。连接中断后请先核实运行结果，页面不会重发。草稿和最近阅读位置只在本页内存中保留。支持新建、重命名、归档、恢复和删除会话，可选择图片、上传文件或输入 `@` 引用文件。上传普通文件会立即写入工作区。设置使用统一的模型及 Skills 表单。遇到结果未知的运行，请先检查实际执行结果再确认。新版界面是唯一维护的 Web 客户端。

`Ctrl/Cmd+K` 聚焦会话搜索，`Alt+N` 在当前可用工作区新建会话。点击顶栏的上下文概览按需读取历史统计：默认显示当前上下文占用和最近 3 次压缩；点「详细统计」可展开累计 Token、消息数、会话信息与最近 10 次压缩记录。顶栏的文件图标可打开右侧工作台，查看会话产物、代码差异和链接预览。`/?scrollDebug=1` 可标记和导出滚动诊断，不包含消息正文。超长助手回复（历史超过 32,768 个 UTF-16 单元、流式达到 24,000）按代码围栏外的空行分段，保留 Markdown；超长代码围栏、常规竖线表格和列表支持分段展示，续段可重复语言标记或表头；仍不可拆分且超过 16,384 个 UTF-16 单元的单块按纯文本分页，支持复制全文，不改变存档。常用语言的历史代码块和流式输出中已闭合并换行的代码块，在视口附近由 Worker 高亮。优先恢复本标签页所选会话；新窗口从同源 localStorage（桌面端从应用配置目录的 session.txt）读取最后选择的会话 ID，检查列表再恢复；草稿和图片不写入浏览器存储。工作区可分别折叠，搜索时临时展开。刷新当前标签页时恢复折叠状态；未选中会话时，Alt+N 优先使用本标签页最近使用且仍可用的工作区。新建会话状态对象时仅保留最近 12 个空闲对象，运行、上传、订阅、草稿及未发送图片等受保护状态不计入此限制。同源窗口可对同一运行追加指令；窗口间只广播会话 ID 或模型配置变更通知，具体状态从服务端重新读取。运行 `node scripts/check-web.mjs` 测试合成数据，可用 `LONG_STRESS_CYCLES` 调整往返次数。

构建后可执行 `node scripts/check-web-settings.mjs` 验证模型设置、跨窗口刷新和离线 Skills 生命周期，或执行 `node scripts/check-web-projects.mjs` 验证标题生成与工作树管理。两者使用临时数据目录和临时 Git 仓库。

执行 `npm run build && node scripts/check-web.mjs`，用本机 Chrome/Edge（可设置 `CHROME_PATH`）验证当前 Web 界面。脚本在临时目录使用模拟提供商和合成会话。`cold` 是列表就绪后首次选择到消息显示的毫秒数，`hot` 是三次切回的样本；`nodes` 只统计消息区。90 帧程序化滚动只用于对比，不代表真实滚轮、触控或流式输出性能。

## 配置、打包与开发

- [环境变量与模型配置](README.md#configuration)
- [桌面安装包与便携版构建](README.md#desktop-and-portable-builds)
- [架构说明](docs/architecture.md)
- [开发与测试](README.md#development)：提交前运行 `npm run check`。

## 安全提示

Long 面向单用户、可信项目使用，不是操作系统级沙箱。Bash 命令以当前用户权限执行，不要将服务暴露到公网。模型设置可能保存明文 API Key；建议使用环境变量，反馈问题时先清理日志和会话中的敏感信息。取消任务不能撤销已经完成的文件修改或远程请求。

## 参与项目

欢迎通过 [Issues](https://github.com/yululiangcmr222-del/long/issues) 提交可复现的问题、模型兼容性反馈或功能建议，也欢迎提交 Pull Request。反馈时请注明操作系统、Node.js 版本和模型服务，不要提交密钥。

近期成果见[阶段进展与真实项目实践](docs/progress-and-practice.md)：整理 Long 自身迭代与三个经提交记录、会话交叉核对的匿名案例，并注明验证范围。

参与开发请阅读[贡献指南](CONTRIBUTING.md)。仓库维护者可参考[项目发布与曝光清单](docs/publishing.md)，配置 GitHub Topics、项目介绍页和演示内容。

## 许可证

[MIT](LICENSE)
