# UI consistency Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 在 100% 缩放下提供接近原来 90% 的紧凑、协调界面。
**Architecture:** 修改现有 CSS 的共同规则和冲突覆盖，保持 DOM 标识和事件接口。以现有线性 SVG 替换主要操作的字体符号，不新增依赖或配置功能。
**Tech Stack:** CSS、HTML、Node test、浏览器自检页面。
**Spec:** docs/superpowers/specs/2026-12-10-ui-consistency-design.md

## Global Constraints
保留现有未提交修改、业务行为、深色模式、窄屏适配、焦点和危险操作语义。不使用全局 zoom。不提交。

## Review Focus
- 弹窗局部覆盖使按钮与普通区域尺寸不同。
- 更紧凑后窄屏出现横向溢出。
- 禁用/隐藏状态被共享 display 规则覆盖。
- 小字号与代码可读性。
- 深色模式、键盘焦点和触控目标。

### Task 1: 统一紧凑样式与图标
**Files:** examples/web/styles.css、examples/web/index.html、examples/web/conversation-outline.css；scripts/check-ui-consistency.html。
**Interfaces:** 保持现有 class/id 和 JS 事件接口；CSS 共享字号、圆角、控件高度与阴影变量。
- [x] 浏览器自检页面先验证弹窗与普通按钮一致、正文密度、隐藏状态、窄屏和触控尺寸，运行确认现有样式不满足。
- [x] 修改现有规则：正文 13px、控件 12px、按钮 32px；统一面板/输入/导航/菜单状态和线性操作图标。
- [x] 运行浏览器自检与现有 UI 回归。
- [x] 执行 npm test，复查本次 diff，记录验证范围。

## Progress / decisions
- 用户允许直接在 main 当前目录修改，保留未提交工作，不建 worktree、不提交。
- 当前无 subagent 工具，当前会话实施及自查。
- 基线 node --test test/*ui.test.ts：61/61 通过。
- 配置选项延期，仅集中现有视觉变量，避免预建设置机制。
- 浏览器 RED：正文密度、弹窗/普通按钮一致性两项失败；修改后 Chrome 自检全部通过。默认窗口 758px，窄窗口受 headless 最小宽度限制实际为 512px，后者启用 dark mode；未声称验证 390px 或真实触屏。
- UI 回归 61/61；npm test：438 项，435 通过，3 跳过，0 失败；git diff --check 无空白错误。
- Final review: self-review (no subagent tool)。检查隐藏优先级、深色变量、焦点、局部覆盖和既有功能修改。静态服务器下检查 1280px 首页截图；API 404 属于静态预览限制，不作为业务端到端验收。
- 已有侧栏宽度持久化由 JS 管理，本次不重置用户宽度，也不改尺寸持久化逻辑。
- 本次未修改 package.json / process-cleanup 等其他并行变化文件，保持原状。
