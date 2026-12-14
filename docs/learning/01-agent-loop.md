# 01：读懂 Long 当前的 Agent 循环

> 本文解释现有实现。代码只在 workspace 包中，根 src 和旧兼容入口已删除；使用方通过各包公开 API 导入。

## 1. 先分清三件事

- 模型调用：输入 messages，输出文本或 tool call。
- 工具执行：宿主 JS 调用一个真实函数，可能读文件、运行命令。
- Agent 循环：把工具结果加回 messages，再问模型，直到结束。

模型不会通过返回 `shell` 这个名字直接执行命令；真正的权限和执行发生在我们的 Node 进程里。

一次 run 可以有多轮模型请求。当前代码里的 step 基本对应一轮模型请求及其后续工具处理，不等于一次工具调用。

## 2. 阅读顺序

1. `packages/ai/src/types.ts`：Message / ToolCall / Usage。
2. `packages/ai/src/provider.ts`：ChatRequest / ProviderEvent / LLMProvider。
3. `packages/ai/src/turn-assembler.ts`：TurnAssembler 如何累积片段。
4. `packages/agent-core/src/tools.ts`：工具定义、schema 校验和注册表执行。
5. `packages/agent-core/src/agent.ts`：把以上组件连起来。
6. `examples/chat-server.ts` 的 handleChat：Web 怎样消费结果。

第一次不必深读整个 OpenAI provider，先理解接口，再查看 wire 格式。

## 3. 构造函数：保存依赖和运行配置

```ts
const agent = new Agent({ provider, model, tools, system });
```

provider 是对象，满足 LLMProvider 接口；工具可以是数组或 ToolRegistry。构造函数保存它们，初始化 conversation，若有 system 则追加系统消息。

JS/TS 要点：
- interface 是编译期契约，不会在运行时自动校验外部 JSON。
- class 的 private/readonly 主要约束 TypeScript 使用方式，不等于对象深冻结。
- `??` 只处理 null/undefined，不会把 0、false 或空字符串当成缺失。
- 当前 history 返回 readonly 数组视图，但底层仍是原数组，消息对象也没有深冻结。

## 4. run 为什么写成 async *

```ts
async *run(input, options) {
  yield { type: 'step-start', step: 1 };
  // ...
}
```

它返回异步生成器，不是最终答案的 Promise。调用 `agent.run()` 本身不会立即执行函数体，消费者开始 next/for-await 才推进。

```ts
for await (const event of agent.run('解释这个项目')) {
  if (event.type === 'text-delta') process.stdout.write(event.text);
}
```

- async：内部可以 await 网络/工具。
- `*`：可以逐次 yield 多个事件。
- yield：交出一个事件并暂停，直到消费者继续取下一个。
- for-await：不断等待 next，直到生成器结束。

重要：这不是一个天然独立后台任务。消费者不再取事件，执行会暂停在 yield；消费者 break 会请求关闭生成器。现有循环没有覆盖所有关闭位置的完整收尾，因此不能假定 break 后一定发出 done 或补齐工具结果。

未来 runtime 要自己驱动执行，Web 只订阅进度。

## 5. 输入归一化与历史

run 接收字符串、单条 Message 或 Message 数组，统一成数组再追加 conversation。

```ts
this.conversation.push(...incoming);
```

`...` 在这里把数组展开成多个函数参数；请求中的 `[...this.conversation]` 则是浅拷贝数组。浅拷贝不复制每个消息对象。

Agent 保留完整历史。Web 的 compactingProvider 在模型请求前按上下文压力自动压缩，与步数限制无关。

## 6. 一轮请求

每轮先检查 signal，再增加 step，创建 TurnAssembler，然后：

```ts
for await (const event of this.provider.stream(request)) {
  assembler.push(event);
  // 文本和 reasoning delta 同时交给消费者展示
}
const turn = assembler.finish();
```

provider 负责将上游协议转成统一事件。assembler 将多个 text/tool-arguments 片段组装成完整响应。

不能拿到一半工具参数就执行：例如 JSON 字符串尚未闭合，路径也可能没生成完。应等完整工具调用，并经过参数校验。

JS/TS 要点：`event.type` 是判别字段，检查它后 TypeScript 能推断当前分支的属性。流式显示和最终消息是两种数据，不能把每个 delta 都当成独立历史消息。

## 7. 响应加入历史，并判断下一步

正常组装后，代码先追加 assistant 消息，再判断：

1. 取消：不开始新工具，给未执行调用补错误结果。
2. 正常回答且没有工具或待处理的追加指令：本次 run 停止。
3. 达到显式设置的 maxSteps：不执行最后一轮工具，补未执行结果并停止。Web 会提前禁用最后一轮工具，要求模型给出阶段报告。
4. 否则执行工具，将结果加入历史，再请求模型。

注意一个具体差异：若 provider.stream 抛错，当前代码在 assembler.finish 之前退出，那条流中已展示的部分文本不一定进入 history。不能根据注释笼统认为所有中断都会保存部分响应。

maxSteps 省略或为 0 时不限轮数。正整数 maxSteps 是执行预算，不是任务是否完成的证明。当前 model stop 也没有额外触发测试验收。

## 8. 工具怎样执行

```text
ToolCall（name + arguments）
→ ToolRegistry 查找工具
→ 校验参数
→ execute(args, ToolContext)
→ 归一化 ToolResult
→ 转成 role: tool 的消息
```

ToolContext 包含 signal、toolCallId 和本批次执行前的 history 快照。

并发模式：
- false：逐个 await，串行执行。
- true：Promise.all 并发执行。
- read-only：按当前硬编码只读名字分组，每组最多 4 个并发，其他串行。

Promise.all 返回结果顺序与输入顺序一致，不是完成先后顺序。当前工具结果事件是在 executeToolCalls 整批返回后才逐个发出，所以工具先完成并不代表 UI 会立即收到它的结果。

并行不是免费优化：两个 edit 读写同一文件会发生竞态。以后工具元数据和 workspace 写锁应替代按名字猜测安全性。

## 9. AbortController 与 Promise.race

executeOneTool 创建自己的 controller，将上层取消信号转发给它。定时器到期时也 abort，并通过 Promise.race 返回超时结果。

```ts
await Promise.race([execution, timeout]);
```

race 只选择先结束的 Promise，**不会自动取消输掉的操作**。如果工具忽略 signal，调用者收到超时后它仍可能继续写文件。

因此真实取消需要：
- fetch 使用 signal；
- shell/run_js 将取消传给进程管理；
- 等待进程退出并清理资源；
- 无法确认结束时报告不确定状态。

finally 清理 timer 和 abort listener，避免已结束运行继续持有资源。外部 abort 与 timeout 是两个不同原因，也不保证所有工具都会立即返回。

当前超时会设置 outcomeUnknown：停止后续模型调用，并拒绝该 Agent 再次运行；runtime 另按会话阻止重建 Agent 绕过。这个保守标记不等于已杀死进程，也不会因为旧 Promise 后来返回就自动解除。运行的 finally 会补齐未配对调用，工具批次结果先全部提交再 yield 通知。

## 10. done 与 runToCompletion

正常消费结束前，run yield 一个 done，其中包含最终 messages、usage、steps、finishReason 等。

runToCompletion 只是完整消费 generator 并取 done，不是另一套执行引擎。

当前 RunResult.text 是最后一个非空 assistant 文本。它不保证就是一条经过验证的最终答案；如果后续错误或触发限制，需要一起检查 finishReason/error/aborted。

## 11. 一份两轮历史

```text
system: 编码助手指令
user: 读取配置并解释
assistant: toolCalls=[{ id: call-1, name: read, ... }]
tool: toolCallId=call-1, content=配置文件内容
assistant: 配置说明
```

assistant 中的 call-1 和 tool 中的 toolCallId 必须对应。只保存最后的说明会失去执行证据；只保存工具结果而丢掉调用则可能产生非法请求。

## 12. 现有代码归属哪个包

| 现有代码 | 目标归属 | 原因 |
|---|---|---|
| provider.ts、providers/*、sse.ts | ai | 模型通信 |
| turn.ts | ai | 组装模型响应，不需要 Agent 状态 |
| types.ts 的消息/usage/tool 声明 | ai | 模型调用也可单独使用 |
| agent.ts、tools.ts 的执行契约 | agent-core | 通用循环和工具执行 |
| chat-store 的会话部分 | agent-runtime | 持久会话 |
| packages/coding-agent/src/atomic-tools、code-tool | coding-agent（已迁入） | 具体宿主能力，只通过 @long/coding-agent 暴露 |
| chat-server 的运行控制 | agent-runtime（逐步提取） | 不应由 HTTP 拥有 |
| chat-server 的路由/SSE | apps/web | 传输与 UI 入口 |

迁移时 errors/types 需要按责任拆分或兼容导出，不能为了复用一个错误类让 ai 反向依赖 core。

## 13. 理解检查

读完尝试解释：

1. 为什么模型不能自己执行 shell？
2. 为什么工具调用后通常还需要一次模型请求？
3. `yield` 和 `return` 有什么区别？
4. 为什么复制 messages 数组不等于深拷贝历史？
5. 为什么 Promise.race 超时不能证明工具已经停止？
6. 为什么把 Web 断开事件直接连到 abort 不适合后台长任务？
7. 哪个包可以不知道“这是一个编码助手”？（ai、agent-core、通用 runtime 都应尽量如此。）

ai 与 agent-core 包已提取，旧根包入口已移除。运行 `npm run demo:ai` 观察单次模型响应，再运行 `npm run demo:agent` 观察两轮工具循环。示例使用脚本化 Mock，不代表真实模型推理验证。

断线持久化问题已修复，最小 runtime 已接入。当前剩余工作以 [状态与阶段计划](../agent-harness-todo.md) 为准；本导读不单独维护排期。
