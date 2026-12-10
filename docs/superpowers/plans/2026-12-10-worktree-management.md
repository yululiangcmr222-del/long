# 项目与 worktree 实施计划

> 使用 superpowers:executing-plans；按项验证后勾选。

**目标：** 在 Long 现有界面实现 [设计](../specs/2026-12-10-worktree-management-design.md) 中的 pi-web 工作区选择机制。TypeScript、Git CLI、现有浏览器 JS，不增加依赖。项目只负责展示分组，workspaceId 继续决定执行位置。

## 1. Git 清单与操作
- [ ] 在 `test/worktrees.test.ts` 用临时仓库先写失败测试：主 checkout、池外旧 checkout 归组；非 Git/子目录保持独立；空缺登记不可选；已检出分支返回所在路径而非重复创建。
- [ ] 在 `examples/worktrees.ts` 实现仓库身份解析、列举、新建及移除。新路径为 `<主仓库>-worktrees/<规范化分支名>`。以参数数组调用 Git，拒绝路径碰撞和越界，不 fetch。测试已有本地分支、本地 origin 跟踪引用、主 checkout HEAD 三种起点。
- [ ] 验证普通删除拒绝脏目录，显式强删可移除脏 checkout 但保留分支。拒绝主目录、其他仓库及锁定目录。运行 `node --test test/worktrees.test.ts`。

## 2. 接入现有工作区和会话
- [ ] 在 `test/chat-server.test.ts` 先覆盖：从已注册根列举、选择、创建和删除 checkout；服务端复核成员关系；删除与同目录运行准入互斥；受限模式不扩大访问。不可把移除工作区登记等同于删除磁盘目录。
- [ ] `examples/chat-server.ts` 暴露界面所需操作；`examples/chat-store.ts` 保留现有 workspaceId 与历史归属，必要时保存缺失目录的展示信息。历史可读不代表目录可执行。保留 CLI/ACP 路由，不添加 agent 工具。
- [ ] 运行 `node --test test/chat-server.test.ts test/acp.test.ts`。确认打开另一 checkout 不改变进行中的 run 或取消目标。

## 3. 界面与验收
- [ ] 在现有浏览器逻辑测试中覆盖：仅在仓库根显示选择器，项目内会话同组，草稿选择影响新会话和文件浏览，旧会话恢复原目录；删除脏目录必须二次确认，不自动重试。
- [ ] 在 `examples/web/app.js`、`index.html` 和 `styles.css` 接入项目列表、新会话选择器和文件区域移除操作。显示分支和实际路径；分支已检出时展示已有位置，不从任务标题推测。更新 `README.zh-CN.md`。
- [ ] 在临时仓库验证两个 checkout 的实际客户端流程和删除后历史，不动真实 smart-ops。执行 `npm run check`、`git diff --check` 和整体复核；单列未实测项。

不实施模型建目录、自动任务交接、自动合并、定期清理或强制 shell 策略。没有迁移现有目录的步骤。
