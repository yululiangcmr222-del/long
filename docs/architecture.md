# 当前代码结构

这里只描述已存在的代码及边界；进度和未实现能力统一看 [阶段计划](agent-harness-todo.md)。

## 实际目录

```text
packages/
  ai/                模型接口、OpenAI-compatible/Mock、SSE、响应组装
  agent-core/        Agent 循环、工具注册/校验/执行契约
  agent-runtime/     进程内运行管理、取消、订阅、保存屏障、失败阻塞
  coding-agent/      文件/shell/HTTP/run_js 工具实现、进程终止辅助
examples/
  env.ts             示例层环境配置辅助
  ai.ts / agent.ts / demo.ts / live.ts  示例入口
  chat-server.ts     Web API、Agent 组装、SSE、运行保存回调
  chat-store.ts      工作区与会话文件存储
  model-settings.ts  模型配置、凭据解析与模型发现
  project-instructions.ts 根 AGENTS.md 加载
  web/               浏览器页面
test/                自动化测试
```

## 单一实现与公开边界

根 src 与兼容入口已删除。示例、Web 和测试直接导入 @long/ai、@long/agent-core、@long/agent-runtime、@long/coding-agent 的公开 API，不跨包导入内部 src。

根包 long-workspace 为私有工程编排，不导出运行时 API、不生成根 dist。每个能力包独立产出 dist。环境加载属于示例宿主，放在 examples/env.ts。

coding-agent 当前只承载工具，不代表信任、产品会话组装已完成。Web 仍在 examples，没有 apps/web 空壳目录。后续不为没有使用者的旧路径建立兼容层，不以拆目录替代功能验收。

## 依赖和执行路径

```text
Web / 示例
  → AgentRuntime（Web 使用）
    → Agent（agent-core）
      → 模型 provider（ai）
      → 注入的具体工具（coding-agent）
```

- ai 不依赖 Agent 或 Web。
- agent-core 只依赖 ai，不直接拥有工作区和持久化格式。
- runtime 消费同一个 Agent generator，不另建执行循环。
- Web 的 persist 回调负责会话格式与保存；runtime 等待保存成功后才发 done。
- 断开观察不会取消执行；取消通过独立操作请求。

## 已有可靠性边界

- 工具结果整批进入历史后再逐条通知；提前关闭补齐未配对调用。
- 同 Agent 并发及运行中 push/reset 被拒绝。
- 工具超时不能证明实际副作用停止；当前保守阻止后续模型调用和同会话新运行。
- runtime 记录 outcome-unknown/save-failed，Web 查询返回 blockedRun。
- 阻塞记录只在内存，重启不保留；结果不确定有人工核查后二次确认入口，不自动重跑。保存失败没有解除入口。
- 文件保存是临时文件 + rename，不是 journal 或掉电耐久保证。
- 目前不是单一持久历史所有者，Web 仍负责 Agent 组装；完整 AgentSession 未实现。

## 构建

根 package.json 使用 npm workspaces。构建顺序为 ai → agent-core → agent-runtime → coding-agent。coding-agent 依赖 agent-core 的公开工具契约，不依赖根包或 Web。

`npm run chat/demo/test/typecheck` 的脚本会构建所需 workspace；测试命令自动发现 test/*.test.ts，避免漏注册；直接运行 Node 示例或测试前先执行 `npm run build`。包实现改动后必须重建，不能让旧 dist 掩盖问题。

Node >=22.18，ESM、TypeScript；零第三方运行时依赖，内部 workspace 依赖不在此限制之内。包名目前私有，不代表公共 npm scope 所有权。
