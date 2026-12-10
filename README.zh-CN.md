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

### 终端使用

```sh
npm run cli
# 或执行一次任务
npm run cli -- --workspace . "解释这个项目的目录结构"
```

CLI 与本地服务共享模型、工具和历史记录。工具执行没有逐次审批，只应打开可信项目。

### 通过 ACP 客户端使用 Long（ACP v1）

1. 在 Long 仓库执行 `npm run chat`，并保持服务运行。多个 ACP 会话共用此服务，模型和密钥在服务端配置。
2. 在支持自定义 stdio ACP Agent 的客户端中，将程序设为 `node`（或其绝对路径），参数依次设为本机 `examples/cli.ts` 的绝对路径和 `acp`，即 `node /absolute/path/to/long/examples/cli.ts acp`。不要通过 npm 启动协议进程，stdout 专供 JSON-RPC。
3. 若聊天服务不在默认端口 `3210`，给 ACP 子进程设置相同的 `PORT` 环境变量。新建线程并选择 Long，即可发送文本和资源链接、查看工具状态或取消当前任务。ACP 入口会按原顺序传递链接名称和 URI，不会自动读取文件或下载链接内容。

ACP 进程断开会取消它正在执行的任务，但不会回滚已完成的文件修改。客户端随会话传入的 MCP 配置不会转发；需要的工具应在 Long 聊天服务端配置。

不同线程使用不同会话；需要隔离文件修改时请使用不同工作目录。此入口不提供工具审批或沙箱，也不负责自动拆分任务。

### Git 工作区

在本机开启 shell 并打开 Git 仓库根目录后，使用侧栏项目菜单 **⋯ → Git 工作区…** 选择已有 checkout，或按分支新建工作区。新目录集中在 `<主仓库>-worktrees/` 下；选择只影响新会话，已有会话仍绑定原目录。移除 checkout 不删除分支或对话；强制移除会丢失本地文件。此界面不限制 shell 手工创建目录。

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
