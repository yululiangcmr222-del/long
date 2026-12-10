# 工作树删除与历史会话 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans. Track steps below.

**Goal:** 删工作树只删工作目录；旧会话保留，没有原工作区时只能查看。继续工作须在有效目录新建会话。

**Architecture:** 复用注册表的 workspaceId 与 unavailable 状态。一次弹窗只绑定一个 ID，不寻找替代工作区；后端仍是目录和运行保护的最终裁决者。

**Tech Stack:** 现有原生 JS、Node/TypeScript、node:test。

**Spec:** `docs/superpowers/specs/2026-12-10-worktree-management-design.md`，删除后的行为以本轮确认的规则为准。

## Global Constraints
当前目录实施；不提交、不加依赖，不改创建或切换的用户流程。保留分支、会话、草稿以及已有任务和脏目录保护。

## Review Focus
删除弹窗自身目标；删除别的目标；仅一个可用项但有多条历史；目录在应用外消失；相同路径重新注册后旧会话不改绑。

### 1. 管理弹窗和侧栏
- [ ] 在 `test/worktree-dialog-ui.test.ts` 验证删自身后关闭且不向旧 ID 再发请求；删除其他项仅刷新原目标，失败时保留弹窗。在 `test/session-navigation-ui.test.ts` 验证有效项加历史项不开放最后一个有效项的侧栏移除。
- [ ] 跑上述两组测试，确认失败原因，再修改 `examples/web/app.js` 的 `manageWorktrees`、`removeWorkspace` 和项目菜单：删除自动换入口逻辑，菜单和处理器共用有效项计数。
- [ ] 重跑上述测试。

### 2. 旧会话只读
- [ ] 在 `test/chat-server.test.ts` 验证读历史成功、提交任务被拒绝，覆盖应用内删除后同名重建和应用外删目录；在 `test/session-navigation-ui.test.ts` 验证不可用目录的提示、所有发送入口以及切换回有效会话。
- [ ] 确认哪些场景已有覆盖，跑新增用例看失败。检查 `examples/chat-server.ts` 的会话详情与运行入口：详情提供当前目录可用性，运行端保留独立检查；`examples/web/app.js` 打开会话、删除完成及发送失败时同步输入区，不改归档状态。
- [ ] 验证提示“原工作目录已不存在。对话记录已保留，请在可用工作区新建会话。”，旧会话不迁移，不阻止打开正常会话。
- [ ] 跑 `npm test` 和 `git diff --check`；记录通过、跳过、未验证项。
