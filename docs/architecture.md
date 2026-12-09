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
  system-prompt.ts   基础编码规则、当前工具指引与运行边界组装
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

## 指令组装边界

- `system-prompt.ts` 保留通用编码原则，不内置具体业务的生产排障流程；项目专属规则放在根目录 `AGENTS.md`（缺失时使用 `CLAUDE.md`）。
- 工具可通过 `ToolDefinition.promptGuidelines` 提供使用指引。宿主只组装当前启用工具的规则并去重；该字段不进入 provider 的工具 schema。
- 模型请求和上下文预算使用同一构建函数，避免预算与实际指令漂移。
- 自定义 `system` 仍替换默认角色及工具指引，但不会移除宿主运行边界或项目说明；指令不是权限控制，权限仍由运行时实现。
- 这不是技能加载器或完成验收器；模型行为改善需通过真实模型评测验证，见 [目标完整性评测](evals/goal-completeness.md)。

## 已有可靠性边界

- 工具结果整批进入历史后再逐条通知；提前关闭补齐未配对调用。
- 同 Agent 并发及运行中 push/reset 被拒绝。
- 工具超时不能证明实际副作用停止；当前保守阻止后续模型调用和同会话新运行。
- runtime 记录 outcome-unknown/save-failed，Web 查询返回 blockedRun。
- Web 按注册工作区限制一次一个聊天运行，直到运行及保存收尾；断开 SSE 不释放。不同工作区可并行，不限制外部编辑器或重叠目录。
- runtime 在执行前写运行安全记录。重启遇到未收尾运行时要求核查；有匹配的保存快照时可只重试保存，不重跑工具。工具副作用不确定时由人检查后确认。
- 运行安全记录附带最近一次已请求或已返回的工具批次（尽力写入、长度受限）。文件写入类工具可附目标路径；不记录命令正文、文件内容或输出。它是人工核查线索，不是副作用完成证明，也不是完整审计日志。
- 会话列表可展示健康会话并报告无法读取的记录；工作区移除仍要求完整清单。目录读取失败不当成空列表。
- 自动压缩保留原始历史，长工具输出送摘要时截取首尾。双轮回归见 `test/compaction-fidelity.test.ts`；配置 `HARNESS_MODEL`、`OPENAI_API_KEY` 和可选 `OPENAI_BASE_URL` 后，设置 `LONG_LIVE_COMPACTION_EVAL=1` 再运行 `node --test test/compaction-fidelity.test.ts` 可评测真实模型（会产生模型调用）。
- 文件保存是临时文件 + rename，不是 journal 或掉电耐久保证。
- 目前不是单一持久历史所有者，Web 仍负责 Agent 组装；完整 AgentSession 未实现。

## 构建

根 package.json 使用 npm workspaces。构建顺序为 ai → agent-core → agent-runtime → coding-agent。coding-agent 依赖 agent-core 的公开工具契约，不依赖根包或 Web。

`npm run chat/demo/test/typecheck` 的脚本会构建所需 workspace；测试命令自动发现 test/*.test.ts，避免漏注册；直接运行 Node 示例或测试前先执行 `npm run build`。包实现改动后必须重建，不能让旧 dist 掩盖问题。

Node >=22.18，ESM、TypeScript；零第三方运行时依赖，内部 workspace 依赖不在此限制之内。包名目前私有，不代表公共 npm scope 所有权。
