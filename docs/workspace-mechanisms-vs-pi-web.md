# Long 与 Pi Web：工作区、会话与恢复机制对比

## 范围与证据

本说明比较 Long 本轮 workspace closure 实现与本机安装的 `@agegr/pi-web 0.15.0`，不是对 Pi Web 全部版本的安全审计。

Long 源码：`examples/chat-store.ts`、`examples/chat-server.ts`、`examples/worktrees.ts`、`examples/web/app.js`。
Pi Web 证据：安装包 `package.json`；官方 `docs/worktrees.md`（https://github.com/agegr/pi-web/blob/main/docs/worktrees.md ，本机此前取得的副本）；安装包 `.next/server/app/api/worktrees/route.js`、`.next/server/chunks/5582.js`、`6429.js`。文档可能随 upstream 更新；已用本机编译产物交叉核对关键字段，未宣称审查所有 Pi Web 路由。

## 四个不同概念

- 项目根目录：主仓库，多个 linked worktree 可以归属于同一项目。
- 工作树根目录：某个 checkout 的根，拥有自己的 HEAD、索引和文件。
- 实际执行目录：会话工具的 cwd，可以是工作树根，也可以是 src 等子目录。
- 分支：checkout 当前状态，不是会话或工作区身份。detached HEAD 同样是有效状态。

例如项目 `D:/louis/smart-ops`，linked checkout `D:/louis/smart-ops-worktrees/topic`，会话执行目录可以是后者的 `src`。项目名相同不表示执行目录相同；分支相同也不证明是原来的 checkout。

## 身份与持久化

| 方面 | Long | Pi Web 0.15.0（本次核对范围） |
|---|---|---|
| 会话标识 | 独立 session ID | 独立 session ID |
| 保存格式 | sessions 下 JSON，含 workspaceId、messages、runs | Pi SessionManager 的 JSONL；header 含 id、cwd、timestamp，支持事件/分支结构 |
| 目录关联 | session.workspaceId → registry → path | session header 的 cwd；读取/重开使用 SessionManager |
| Git 身份 | Git admin 目录 long-checkout-id；已知标记必须匹配 | 已核对路径/worktree 列表和 session cwd 流程；未发现可据以断言等价 marker 机制的证据 |
| 分支变化 | 不改变 workspaceId；查询实际 Git 状态更新展示 | worktree 与 branch 分别展示；session 保留 cwd |
| 注册记录缺失 | 合成只读历史条目，不猜路径 | 按 JSONL session 信息恢复索引/查找；具体损坏修复不在本次核对范围 |

Long 的路径哈希只是初代 ID 生成方式，不等于持久身份的完整定义。同路径退役后重登记可产生新一代 ID，旧会话不得被新目录自动接管。缺失 ID 且有明确 projectRoot 的历史会话由注册表解析根项目 owner；没有可靠归属就不能安全执行。

## 选择工作树与继续会话

两者都将“为新工作选择 checkout”与“打开已有会话”分开。

Pi Web 文档明确：选择工作树影响新会话、Explorer、文件 mentions；打开旧会话会把有效目录带回会话原 checkout。空白会话切换可保留草稿、图片、模型和推理选项；已有会话并不是任意切换 cwd 的容器。

Long 的选择动作调用工作树 select API，再为所选 workspace 新建空白会话视图；已有会话不显示这一切换入口，不执行隐式 git checkout。创建工作树是另一项显式动作。草稿和附件复用原来的 newSession 保护逻辑。Git 子目录显示当前分支，但不提供会失败的根目录 worktree 管理按钮。

## 恢复与安全取舍

Long 将可阅读历史与可执行工作区分开：
1. 查得到消息，不代表能确认执行目录。
2. 缺失目录：只读。
3. 缺失注册记录：展示 owner ID 与“执行目录未知”，只读。
4. 旧记录未验证：只有后端检查无冲突且 Git 归属有效时才提供确认恢复。
5. 已知 identity 不匹配、多代身份或另一 owner 占用：不允许确认覆盖。
6. 恢复在序列化 registry mutation 中再次检查，持久化原 ID；失败回滚内存状态。

确认按钮不能从技术上证明一个没有历史 marker 的目录从未被替换，因此用户确认仍是信任边界，不是密码学身份认证。

Pi Web 官方文档明确删除 worktree 不删除分支和会话历史；旧会话仍可在项目组下找到。不能仅凭这一点推断它对同路径重建的 checkout 与 Long 具有相同的防误绑定策略，也不能据此声称 Pi Web 不安全。

## 界面一致性

Long 顶部展示项目、当前分支、实际执行路径；branch 查询支持子目录与 detached HEAD。后台刷新只更新展示与输入可用状态，不调用会清空 activeRun 状态的 setBusy。恢复期间抑制工作区轮询，恢复前后使旧版本响应失效；导航后不把恢复成功提示误加到另一会话。

Pi Web 的项目标签与 checkout 标签表达不同层次。官方文档还明确 Explorer 跟随选中 worktree，聊天跟随打开的 session；两者出现不同分支时应重新选择 session 对齐。因此不能仅看项目标签判断工具 cwd，也不能将此设计差异直接判成文件浏览器 bug。

## 权衡与已知边界

- Long 更保守：身份无法证明时拒绝执行，代价是迁移、旧 marker 缺失时需要确认或人工处理。
- Pi Web 以 session cwd 和项目/worktree 组织为核心，历史浏览和项目内工作树切换体验更完整；本次不评价其所有安全控制。
- Long 未自动恢复真实业务目录，也未把孤立会话绑定到猜测项目。
- 无 metadata 的损坏/不完整会话仍会报告 unreadable；本轮孤立展示覆盖的是有效 workspaceId 但 registry 缺失。
- marker 曾经为何消失仍未查明；本轮修复恢复和防误绑定机制，不声称根因已找到。
- 全量工作区查询会执行 Git 查询并扫描会话，较大历史库仍需性能基准；当前没有加入可能带来陈旧身份的缓存。
- 浏览器完整点击与真实服务重启验收尚未执行。自动化 API/VM 测试不等同于浏览器 E2E。
