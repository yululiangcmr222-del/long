# Long：项目与 Git worktree

以 [pi-web 的用户行为](https://github.com/agegr/pi-web/blob/main/docs/worktrees.md) 为准，在 Long 现有界面和会话模型上实现，不要求移植源码。

- 在仓库或 linked checkout 根目录显示工作区选择器。用 Git 登记识别同仓库的 checkout，同组展示其会话；子目录和非 Git 项目保持原样。旧目录不迁移，消失或 prunable 的 checkout 不可选。
- 选择器改变新会话和文件浏览使用的目录，不重绑现有会话。打开历史会话时使用它记录的 workspaceId。目录被移除后历史可读，不静默在主目录执行。
- 用户输入分支名后，在 `<主仓库>-worktrees/<规范化分支名>` 创建。已检出的分支提示所在路径，由用户选择；其他本地分支直接检出。新分支优先使用已存在的同名 origin 跟踪引用，否则从主 checkout 的 HEAD 创建，不自动 fetch。
- 用户从文件区域移除非主 checkout，不删分支或历史。普通移除遇到修改或未跟踪文件时拒绝，另行确认丢失风险后才允许强制移除。不自动 prune，不越过锁定或 Long 正在运行的任务。
- 不加模型建目录工具、按任务名复用、运行中交接、自动合并或定时清理；不改变 CLI/ACP 的执行目录。开放 shell 手工创建目录不受界面机制约束。
