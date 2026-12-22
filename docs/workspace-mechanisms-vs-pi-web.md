# Long 与 Pi Web：项目、工作树与会话目录

## 对照依据

Long 以本仓库 `packages/host/src/chat-server.ts`、`packages/host/src/path-workspace-registry.ts`、`packages/host/src/workspace-path-store.ts`、`apps/web/src/App.tsx` 及回归测试为准。Pi Web 以本机安装的 `@agegr/pi-web 0.15.0`（Pi coding agent 1.5.0）、构建包中的 `.next/server/app/api/worktrees/route.js`、服务端 chunks `5582.js`、`6429.js`，以及[上游工作树文档](https://github.com/agegr/pi-web/blob/main/docs/worktrees.md)为依据。上游文档可能比安装版本更新；没有对 Pi Web 做运行时对等验收。

| 机制 | Long | Pi Web（所查证据） |
| --- | --- | --- |
| 项目归属 | 注册的项目根负责分组；新记录以项目 ID 为归属，旧记录通过别名保留历史 ID。 | 区分 `project.root` 与 `worktree.path`；安装版工作树 API 返回 `projectRoot`、`projectKey`、`currentWorktreePath`。 |
| 执行目录 | 普通新会话从项目根开始；显式选择工作树时保存实际 `cwd`。旧记录没有 `cwd` 时只使用原 ID 对应的路径。工具与项目上下文使用同一执行目录，分支名不参与身份判定。 | Pi SessionManager 的 JSONL 会话头包含 ID、cwd、时间戳；项目分组与 cwd 独立。文档将工作树选择用于新会话、Explorer 和文件提及，不用它覆盖既有会话的 cwd。 |
| 删除与缺失 | 移除工作树不改会话文件或别名；路径缺失时历史仍可查看，不能发送，也不回退到根目录。未知归属不猜路径。 | 文档说明移除工作树保留分支及历史；安装版工作树 API 接收 `cwd`、目标路径和 `force`，报告 dirty 冲突。没有核实缺失目录下每条历史入口的完整行为。 |
| 路径复用 | 既有路径恢复后可继续执行；若同一位置被重新创建或换成另一 checkout，也信任该路径。这是明确取舍，不是对旧 checkout 身份的证明。普通聊天不读写身份标记；显式删除仍使用 checkout token 和工作树状态保护。 | 在所查普通会话和工作树路径中没有验证到同等标记机制；这不证明其不存在，也不是安全性结论。 |
| 历史升级与运行保护 | v0/v1 索引升级到 v2 前备份原字节，原子提交索引，不批量重写会话。已知执行目录按真实路径互斥，未确定执行目录的待处理运行保守阻止冲突操作。 | 未验证与 Long 等价的索引迁移或中断运行恢复协议，不作等价判断。 |

共同点是**项目归项目、执行归 cwd**，并不是存储格式或运行保护相同。Long 的兼容边界是已有记录的路径和归属证据；只有散列、没有路径的历史不会自动绑定到当前项目。
