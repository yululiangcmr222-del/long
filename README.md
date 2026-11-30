# Long

使用 TypeScript 构建的个人编码 Agent Harness。目标是学习 JS/TS 与 Agent 机制，并逐步成为可日用的编码助手。Node >=22.18，ESM，零第三方运行时依赖（使用内部 npm workspaces）。

**当前：第一阶段“最小可靠执行”进行中，第二阶段“日用编码助手”尚未正式实施。不是已完成的长任务或多 Agent 平台。**

## 文档入口

- [当前状态与阶段计划](docs/agent-harness-todo.md)：唯一进度来源，已做、未做和验收。
- [实际架构](docs/architecture.md)：packages/src 的职责及现有执行路径。
- [Agent 循环导读](docs/learning/01-agent-loop.md)：学习入口。

## 启动与验证

```bash
npm ci
npm run demo:ai      # 离线模型层示例
npm run demo:agent   # 离线 Agent 两轮工具调用示例
npm run demo         # 离线编码工具示例
npm run chat         # Web：http://127.0.0.1:3210
npm run check        # 类型检查、构建和完整测试
```

脚本自动构建依赖包。直接执行 `node examples/*.ts` 或 `node --test ...` 前先 `npm run build`。仅在可信、可检查恢复的测试仓库内试用工具。

离线 Web 演示可在 `.env` 中设置 `HARNESS_MODE=demo`。不要仅凭页面可用判断真实模型接入成功。

## 桌面客户端（用户无需安装 Node.js）

在 Windows 或 Mac 开发机上，从仓库根目录依次运行 `npm ci`、`npm --prefix desktop ci`、`npm --prefix desktop run package`。`dist/desktop/` 下会生成当前平台的 Windows `.exe` 安装包或 macOS `.dmg`。安装后用 Long 独立窗口访问聊天界面，不需要浏览器或终端。默认新工作区在应用用户数据目录，可在界面中选择可信项目。

一次生成 Windows 和 macOS 两个安装包：先将桌面代码和 `.github/workflows/desktop.yml` 推送到 GitHub 默认分支，启用 Actions，安装 GitHub CLI 并用有仓库 Actions 写权限的账号执行 `gh auth login`。之后在仓库根目录运行 `npm run package:desktop` 即可触发 **Build Long desktop**；它在 Windows 和 macOS 两台 runner 上分别构建。完成后在该次 Actions 运行的 Artifacts 中下载 `Long-windows-latest` 和 `Long-macos-latest`。默认构建远端默认分支，不含未提交改动。未配置发布证书时系统可能提示开发者未经验证。

## 便携 ZIP（用户需安装 Node.js）

在已执行 `npm ci` 的开发机上运行 `npm run build`，再运行 `python scripts/package.py`（需要 Python 3；macOS 通常使用 `python3`）。将生成的 `dist/Long.zip` 发给用户。

用户先安装 Node.js 22.18 或更新版本，然后完整解压 ZIP。Windows 双击 `Start.cmd`；macOS 双击 `Start.command`，或在解压后的 `Long` 目录中运行 `sh Start.command`。保持终端开启，在浏览器访问 http://127.0.0.1:3210 。无需 Python、npm 安装或编译；第一次使用请配置自己的模型。按 Ctrl+C 停止服务。

## 模型配置

启动后打开网页“模型设置”，添加 provider、Base URL、密钥或密钥环境变量名称及模型 ID，再选择默认模型。多个 provider 用 `provider/modelId` 区分模型。

也可复制 `.env.example` 到 `.env`，填写自己的配置。已有模型设置文件优先于环境初始化配置；修改 `.env` 后需重启。不要提交 `.env`。

- 仅实现 OpenAI Chat Completions 兼容协议，不支持原生 Anthropic、Responses 或 OAuth。
- `/models` 发现成功不代表聊天和工具调用可用；不同上游需实际验证。
- 聊天服务每次请求模型前检查上下文预算。窗口未知时按 128K 估算；默认预留 16K、保留最近约 20K 原文（小窗口按比例缩小）。旧消息由同一模型摘要，原始记录保留。摘要另耗一次调用；摘要不完整或无法安全切分时停止，不删除历史。
- 设置保存到 `HARNESS_DATA_DIR/models.json`，默认 `~/.harness-chat/models.json`。
- 凭据可明文保存在本机配置中；设置响应不回传密钥，但这不是对同用户 shell/run_js 的隔离。
- 保存密钥优先于命名环境变量；更换 Base URL 不自动沿用旧密钥。
- 模型设置变更要求当前没有运行任务；强制 demo 或注入固定 provider 时配置只读。

## 主要配置（当前已支持）

| 变量 | 用途 |
|---|---|
| OPENAI_API_KEY / DEEPSEEK_API_KEY | 环境初始化密钥，优先前者 |
| OPENAI_BASE_URL | 兼容 API 地址，默认 https://api.openai.com/v1 |
| HARNESS_MODEL / HARNESS_MODELS | 初始化模型与模型列表 |
| HARNESS_MODE=demo | 强制离线示例 |
| PORT | Web 端口，默认 3210，启动入口绑定 127.0.0.1 |
| HARNESS_WORKSPACE | 默认工作区，默认启动目录 |
| HARNESS_WORKSPACES | 多工作区，用分号分隔 |
| HARNESS_DATA_DIR | 配置和会话存储目录 |
| HARNESS_MAX_STEPS | Web 单次模型轮数，默认 48，允许 1–200 |
| HARNESS_PROFILE | 工具档案 coding/full/code/read/files，默认 coding（read/write/edit/bash） |
| HARNESS_TOOLS | 逗号分隔工具名，优先于档案 |
| HARNESS_SHELL=off | 关闭 bash；显式启用的 run_js 或 HTTP 不受影响 |
| LONG_SANDBOX=on | 限制文件目录并关闭 shell/run_js/HTTP；不是 OS 沙箱，也不是只读模式 |

具体环境示例见 [.env.example](.env.example)。已有环境变量优先于 `.env` 文件。`read-only/coding-js` 档案和信任审批尚未实现，不要按规划名称配置当前程序。

## 工具与项目指令

默认工具为 `read/write/edit/bash`。`HARNESS_PROFILE=full` 可启用额外的 `list/search/stat/move/delete/run_js/http_request`；旧 `code/read/files` 档案保留。配置里的旧 `shell` 工具名映射为 `bash`，旧会话调用历史保留展示，但 CMD 命令不可直接重放。旧 fs_* 名称不再支持。

`http_request` 默认只返回前 16 KiB 原始正文，`truncated` 表示内容不完整；可通过 `maxBytes` 显式提高上限（受宿主限制，默认最多 256 KiB）。查阅网页优先用 `bash` 提取相关文字，避免整页 HTML 占据后续上下文。命令统一用 Bash：Windows 优先寻找 Git Bash，Linux/macOS 优先 `/bin/bash`，再搜索 PATH；可用 `LONG_BASH_PATH` 指定本机 Bash。找不到时明确报错，不回退 CMD/sh，也不自动使用旧 WSL 启动器。Windows 需安装 Git for Windows。

`read` / `bash` 为新工具结果保存结构化 UI 内容及精简模型视图：模型视图保留正文、读取范围、错误和截断提示，不重复命令、默认工作目录或成功时的空字段。旧结果没有精简视图时仍按原样发送；这减少模型输入，但不会减少本地历史文件大小。

Bash 默认保留最多 16 KiB 的 stdout/stderr 首尾内容（另附省略标记）；超长输出保存到系统临时目录的 `long-shell-*/output.log`，可按需读取（目录受限时用 bash）。保存文件最多 16 MiB，超过时明确标记不完整；超时、非零退出和截断会附带警告。临时输出可能包含敏感数据，按系统临时文件策略清理，不应主动输出凭证。

Web 会话保留最后一轮预算用于无工具阶段总结（60 秒超时、最多 8192 输出 tokens，包含模型推理开销，正文要求简短）。内部预算通知保存在上下文中但不展示为用户发言；总结完整时标记“达到步数上限”，截断或请求失败则保留真实结束状态，不代表任务完成。运行统计显示本次任务各轮累计 token，输入包含缓存读取，不能再次相加。

Web 每轮运行前加载工作区根目录 `AGENTS.md`，仅当它不存在时回退读取 `CLAUDE.md`，最大 32 KiB。两者都缺失允许继续；优先文件为空也不回退，两者不合并。选中的文件过大、不可读、符号链接失效或真实路径越出工作区会拒绝启动，不会静默回退。不查找父目录、不继承子目录；来源路径传给模型，但尚无专门的来源 UI。项目指令不授予权限，当前也没有完整信任审批。

**默认 coding 配置仍可通过 Bash 执行命令、脚本和访问网络，不是安全沙箱。** 文件工具的目录检查不能约束 shell/run_js；子进程以宿主权限运行，环境变量策略尚未完成。不要向不可信仓库或远程用户开放服务。

## 运行、停止与失败

- 任务运行中可用「补充」发送文字 steer（每条最多 8000 字、最多排队 8 条），在当前模型请求/工具批次结束后的安全边界交给模型；不打断工具。未处理指令在正常取消或结束时保留到历史。队列仅在内存中，进程异常退出不保证恢复。
- 会话菜单可调用当前模型生成短标题，运行中也可用。输入框文字草稿按会话隔离，仅保留在当前页面。
- 附件按钮或拖入输入框可上传文件：单文件最多 20 MiB、图片最多 5 MiB、一次最多 4 个。普通文件存入工作区 `.long-upload-*` 目录，路径加入输入框；不会自动解析或执行。删除输入框路径不会删除磁盘文件，附件目录需自行清理。
- 左侧项目列表是唯一目录入口，支持折叠和跨目录搜索；顶部“新会话”在当前目录新建聊天，项目的 `⋯` 菜单可在指定目录新建聊天，工作区标题旁的文件夹按钮添加目录。`Alt+N` 在当前项目新建聊天，右侧标题显示项目归属。
- 会话操作收纳在 `⋯` 菜单中。归档会从默认列表隐藏会话，不会删除消息；点侧栏项目列表下方「已归档 · 数量」可查看历史和恢复，再点「返回会话」回到默认列表。运行中的会话不能归档，归档后需恢复才能继续聊天。
- 运行标记在页面可见且未操作侧栏时约每 4 秒刷新。运行中的项目不可移除，移出侧栏不会删除目录或会话文件。
- 执行时可切换会话、目录或新建会话；切走仅断开当前输出订阅，不取消后台任务。刷新页面或切回运行中的会话，会恢复本轮已生成的文字和工具过程，并约每秒同步一次；结束后加载保存结果。预览仅保存在服务进程内，每轮最多 4 MiB，超过后提示等待完整结果；不支持服务重启恢复。创建新会话记录的短暂阶段暂禁切换。
- 不同会话可以同时执行，但同一目录内的文件修改不隔离，避免并发修改同一文件。
- 页面断线不取消任务；服务进程存活时继续执行并保存。
- 停止按钮请求取消；刷新后通过进程内预览恢复当前输出，结束后读取保存结果。
- 工具取消是协作式的，不能保证所有子进程或外部副作用已停止。
- 工具超时后停止后续模型调用；保存失败或执行结果不确定时，同会话新运行被阻止。
- 页面显示 blockedRun：结果不确定时，人工核查相关进程及副作用后，可点击“已人工核查，允许继续”。需二次确认，不会自动重跑旧命令；保存失败不能通过此入口解锁。
- Web 工具外层超时为 130 秒，给最长 120 秒的 shell/run_js 留出清理时间；超时保护仍保留。
- 阻塞状态仅在内存；重启不会证明旧副作用安全，也不是恢复方案。
- 没有崩溃续跑、持久任务队列、journal、自动压缩或多 Agent。

设置和取消接口已有部分本地来源检查，但全 API 安全检查尚未完成；本地绑定不是完整认证系统。

## 开发入口

- `packages/ai/src/index.ts`：模型接口与 provider。
- `packages/agent-core/src/index.ts`：Agent 与工具契约。
- `packages/agent-runtime/src/index.ts`：运行管理。
- `packages/coding-agent/src/index.ts`：文件、shell、HTTP 和 run_js 工具。
- 根包只编排 workspace、构建和测试，不提供统一运行时出口；根 src/、dist/ 与兼容路径已移除。
- `examples/env.ts`：示例宿主的环境配置辅助。
- `examples/ai.ts`、`examples/agent.ts`：可执行 API 示例。

测试覆盖模型流、工具执行、会话、Web API 和部分取消故障路径。最新已记录结果及未验证项只在 [状态文档](docs/agent-harness-todo.md) 维护，避免多个数字互相冲突。

### 发送截图

聊天输入框支持粘贴截图，也可点击输入框工具栏的图片图标选择文件；发送前可预览、点击缩略图右上角 × 移除。支持纯图片消息以及文字配图，每条最多 4 张，每张最大 5 MiB，支持 PNG/JPEG/WebP/GIF。图片随会话历史保存在本地，并作为 image_url 内容发送给所选模型服务，请使用支持视觉输入的模型并注意截图中的敏感信息。
