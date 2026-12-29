# Spec: macOS 每周定时兼容性巡检（防腐化保活，不恢复 macOS 发版）

> **状态**：`archived`（已落地于 `v0.1.3`；本文件仅作历史设计留档，当前实现以 `codewiki/` 核心文档与源码为准）

> **执行交接上下文（供新对话直接承接实现）**
> - **关联文档**：领域术语表 [CONTEXT.md](../../CONTEXT.md) · 架构总览 [codewiki/architecture.md](../architecture.md) · 决策日志 [codewiki/fork-decisions.md](../fork-decisions.md)（重点参考 `[Fork-007]`、`[Fork-010]`、`[Fork-016]`）· 工程与远端规范 [AGENTS.md](../../AGENTS.md) · 审查清单 [REVIEW.md](../../REVIEW.md)
> - **方案拍板（方案 1：仅在测试工作流增加每周定时 `macos-tests` 巡检，维持不发 macOS 安装包）**：
>   1. 维持 `.github/workflows/release.yml` 仅发布 `Windows-x64` 与 `Linux-x64` 的既定决策（`[Fork-007]`），不加回无 Apple Developer ID 公证的 macOS 发版产物，避免 Gatekeeper 拦截与 `macos-latest` 队列拖累正式发版；
>   2. 在 `.github/workflows/test.yml` 新增每周定时触发（非整点 cron，例如每周一 `17 3 * * 1` UTC），定时触发时**仅运行 `macos-tests`**（`windows-tests` 与 `linux-tests` 显式排除 `schedule` 事件，避免重复消耗）；
>   3. 保留 `macos-tests` 现有的 `workflow_dispatch` 手动触发与 PR `run-macos` 标签触发，并为 `macos-tests` 设置合理的超时上限（如 `45` 分钟），不阻塞任何日常 PR、不污染 `push: main` 提交状态；
>   4. 同步更新 `AGENTS.md`（§8.2 中 `macos-tests` 触发条件说明）与 `codewiki/fork-decisions.md`（追加 `[Fork-017]` 记录决策背景、macOS 兼容面现状、定时巡检策略与未来恢复发版边界，回链本 Spec）；
>   5. 合入 `main` 后，经用户授权手动触发一次 `workflow_dispatch` 运行 `Test` 工作流，验证当前 `main` 在 `macos-latest` 真机上全量编译与测试通过，并顺带预热 `main` 的 macOS Rust 缓存。
> - **开发分支与合入路径（`AGENTS.md §8.2`）**：新对话启动后先核对 `git status`（确认当前在 `main` 且工作区仅有本 Spec 文档），从 `main` 切出短分支 `chore/macos-weekly-compat-check` 实施，并将本 Spec 文档纳入同一分支原子提交；完成本地校验后暂停推送，待用户明确授权再推送至 `origin`、在 `Pathto1804/skills-master` 创建 PR（显式 `--repo Pathto1804/skills-master`）验证并合入 `main`，随后执行一次 `workflow_dispatch` 实测验收。**严禁在 `main` 上直接开发，严禁向 `upstream`（`xingkongliang/skills-manager`）推送或提 PR，未获用户明确授权不得执行 `git push`。**
> - **CodeWiki 与治理文档同步硬约束（`AGENTS.md §2.2`）**：必须在同一分支/提交内同步更新 `AGENTS.md` 与 `codewiki/fork-decisions.md`（追加 `[Fork-017]`，不篡改历史条目与历史 Spec 原文）。

---

## Problem Statement

本 Fork 自 `[Fork-007]` 起因缺少 Apple Developer ID 签名与公证凭据，已裁剪 Release 流水线中的 macOS 安装包构建；并在 `[Fork-010]` 与 `[Fork-016]` 中为解决 GitHub Actions 免费层 `macos-latest`（arm64）队列拥堵问题，将测试工作流中的 `macos-tests` 收口为仅支持 `workflow_dispatch` 或 PR 携带 `run-macos` 标签时手动触发。

由此带来一个新的长期维护隐忧：
1. **静默腐化风险**：如果数周甚至数月无人手动触发 `macos-tests`，后续在共享后端模块（窗口生命周期、系统代理探测、文件管理器集成、设置命令或第三方 Rust 依赖升级）中引入的 macOS 专属编译错误或测试回归将无法被及时发现。
2. **发版与保活耦合过重**：如果仅仅为了防止未来 macOS 兼容性腐化，就把未公证的 macOS 安装包重新塞回 Release 流水线，既会引入 Gatekeeper 拦截与 Keychain 反复弹窗体验问题，也会让 `macos-latest` 队列风险直接阻塞 Windows/Linux 的正式发版。

---

## Solution

将「**持续保活 macOS 编译与测试兼容性**」与「**对外发布 macOS 安装包**」解耦：
- 保持 Release 流水线专注于 `Windows-x64` 与 `Linux-x64`，不恢复 macOS 发版，不增加任何外部服务或 Apple 凭据依赖；
- 在现有 Rust 测试工作流中增加**每周一次的定时巡检触发器**，在 `schedule` 事件下仅执行 `macos-tests`，自动在 `macos-latest` 真机上拉取 `main` 最新代码、编译并运行全部 Rust 单元测试；
- 保持日常 PR 与 `push: main` 的零额外开销与绿灯稳定性，同时将 macOS 兼容性回归的发现窗口收敛至最多 7 天；
- 在本方案合入 `main` 后立即执行一次手动触发验收，确认当前基线的 macOS 兼容性为绿灯并预热缓存。

---

## User Stories

1. As a maintainer of this fork, I want the Rust test workflow to run `macos-tests` automatically once a week on `main`, so that any macOS-only compilation error or test regression is surfaced within 7 days instead of accumulating silently for months.
2. As a maintainer opening a routine PR without macOS-specific changes, I want `macos-tests` to remain skipped by default on pull requests, so that PR feedback speed is completely unaffected by macOS runner queue times.
3. As a maintainer merging PRs to `main`, I want `macos-tests` to remain excluded from automatic `push: main` triggers, so that `main` commit statuses do not turn red due to transient macOS runner queue timeouts.
4. As a maintainer modifying Apple-specific backend paths (window/Dock behavior, Finder integration, `scutil --proxy` parsing, or macOS settings), I want to still be able to opt in to immediate macOS verification by adding the `run-macos` label to a PR, so that macOS changes can be verified before merge.
5. As a maintainer preparing a major change or checking current macOS health on demand, I want `workflow_dispatch` on the test workflow to continue running `macos-tests`, so that I can verify macOS compatibility at any time.
6. As a maintainer watching GitHub Actions runner usage, I want the weekly scheduled run to execute only `macos-tests` and skip `windows-tests` and `linux-tests`, so that Windows and Linux runners (already covered on every PR and `push: main`) are not wasted redundantly.
7. As a maintainer avoiding hung CI jobs, I want `macos-tests` to have an explicit timeout cap, so that a stalled runner or queue anomaly cannot burn the default 6-hour job limit.
8. As a maintainer cutting Windows and Linux releases, I want the release workflow to remain untouched without macOS legs, so that releases stay fast and free of unnotarized Gatekeeper issues or macOS queue bottlenecks.
9. As a maintainer revisiting macOS support in the future, I want the fork decision log to document why macOS release remains omitted, which backend areas hold macOS-specific code, and how weekly compatibility checks preserve a clean path to re-enabling macOS releases later.
10. As a maintainer verifying this change end to end, I want a manual `workflow_dispatch` test run on `main` after merge to confirm that `macos-tests` currently passes on `macos-latest` and warms the macOS Rust dependency cache.

---

## Implementation Decisions

### 1. 测试工作流定时巡检与事件隔离
- 在 Rust 测试工作流的触发条件中新增每周定时任务（`schedule`），选用非整点、低峰时段的 cron 表达式（如每周一 UTC `17 3 * * 1`，避开整点 GitHub Actions 调度高峰）。
- 调整三个测试作业的运行条件，确保事件职责清晰无冗余：
  - `macos-tests`：在 `schedule`、`workflow_dispatch` 或 PR 带有 `run-macos` 标签时运行；并显式配置作业超时上限（45 分钟）。
  - `windows-tests` 与 `linux-tests`：显式排除 `schedule` 事件（仅在非定时事件运行，即保持原有的 `pull_request`、`push: main` 与 `workflow_dispatch` 行为不变）。
- 保持现有的工作流并发分组策略不变：`cancel-in-progress` 仅对 `pull_request` 生效，定时任务在 `main` 分支运行不会中断或被中断其他 `main` 构建。
- 继续沿用已修复的 `swatinem/rust-cache@v2.9.2`（全长度 SHA 锁定），使每周定时巡检在 `refs/heads/main` 作用域内持续复用并刷新 macOS Rust 依赖缓存。

### 2. 明确不触碰范围
- 不修改发布工作流（继续仅构建并发布 Windows x64 与 Linux x64 产物与更新元数据）。
- 不修改前端工作流、应用配置、Cargo 依赖、数据库 Schema、同步元数据协议或任何 Rust/前端业务源码。
- 不新增任何 GitHub Secrets、Apple 开发者凭据或外部监控服务。

### 3. 治理文档与 CodeWiki 同步
- 更新仓库工程规范中的轻量 GitHub Flow 说明，将 `macos-tests` 的触发规则补充为「每周定时巡检、手动 `workflow_dispatch` 或 PR 携带 `run-macos` 标签」。
- 在 Fork 决策日志中追加新条目 `[Fork-017]`，记录：
  - 本次评估背景（PR #14 提速后对恢复 macOS 发版与保障未来 macOS 兼容性的评估结论）；
  - 为何保持不恢复 macOS 发版（缺少 Apple Developer ID 签名/公证凭据的 Gatekeeper 与 Keychain 代价，以及发版队列阻塞风险）；
  - 当前 macOS 专有代码面的薄耦合现状与采用每周定时巡检防腐化的决策；
  - 未来如确需恢复 macOS 发版时的两条可行路径（无公证 ad-hoc 版 vs 配置 6 个 Apple Secrets 恢复公证版）及已知边界（仓库连续 60 天无提交时 GitHub 会自动暂停定时任务）。

### 4. 严格执行流程（供新对话按序执行）
1. **环境核对与切分支**：检查当前位于 `main`、工作区仅含本 Spec 文档、`origin` 指向个人 Fork 且 `upstream` 禁止推送；从 `main` 切出短分支 `chore/macos-weekly-compat-check`。
2. **实施修改与文档同步**：更新测试工作流、工程规范文档与 Fork 决策日志（追加 `[Fork-017]`）。
3. **本地校验与原子提交**：运行前端与版本门禁检查（`npm run lint`）确认无误，审查完整 `git diff` 与 `git status`，在短分支执行本地原子提交（含本 Spec 文档）；随后暂停推送并向用户汇报 `commit hash` 与改动清单，等待明确授权。
4. **远端 PR 验证与 `macos-tests` 实测（获用户授权后）**：推送短分支至 `origin` 并在个人 Fork 内创建 PR，确认普通 PR 下 `macos-tests` 被跳过、`windows-tests` 与 `linux-tests` 正常通过；合入 `main` 后执行一次手动 `workflow_dispatch` 触发测试工作流，核对 `macos-tests` 在 `macos-latest` 全量编译并通过，向用户汇报实测结果。

---

## Testing Decisions

本次改动仅涉及 CI 工作流触发规则与治理文档，**不新增人造单元测试或业务代码 Mock**，全部通过最高层的真实门禁与真实 CI 运行结果验证：

1. **本地门禁校验（提交前必跑）**：执行仓库现有的 `npm run lint`（覆盖 ESLint、UI 规范、i18n 与版本一致性校验），并人工复核工作流 YAML 语法与条件表达式在 4 种事件（`pull_request` 普通/带 `run-macos` 标签、`push: main`、`workflow_dispatch`、`schedule`）下的作业矩阵真值表。
2. **PR 触发条件验证（推送 PR 后必查）**：确认未贴 `run-macos` 标签的 PR 仅运行 `windows-tests` 与 `linux-tests`，正确跳过 `macos-tests`，不引入 PR 回归耗时。
3. **macOS 真机基线验证（合入 `main` 后必查）**：通过手动 `workflow_dispatch` 在 `main` 触发测试工作流，确认 `macos-tests` 在 `macos-latest` 上完整编译并 100% 通过现有 700+ Rust 单元测试，同时验证 macOS Rust 缓存成功保存。

---

## Out of Scope

- 不恢复 Release 流水线中的 macOS 安装包（`.dmg` / `.app.tar.gz`）或独立 macOS CLI 资产构建与发布。
- 不引入 Apple Developer ID 证书签名、Apple 公证（notarization）或相关 GitHub Secrets。
- 不将 `macos-tests` 重新放回每次 PR 默认阻断项或每次 `push: main` 自动触发项。
- 不修改任何 Rust 业务代码、前端 UI、i18n 文案、版本号或 `CHANGELOG`。

---

## Further Notes

- **当前 macOS 兼容性实测锚点**：在 2026-12-16 `feat(proxy)` 合入 `main` 的运行中（`Test` run `49834373255`），`macos-tests` 已在 `macos-latest` 上编译并通过全部测试；全后端 `target_os = "macos"` 逻辑仅集中在窗口生命周期、Finder 集成、`scutil --proxy` 解析与设置命令 4 处，其余 Unix 路径持续受每次 PR 必跑的 `linux-tests` 保护。
- **已知平台边界**：GitHub Actions 对连续 60 天无任何提交的公开仓库会自动暂停 `schedule` 定时工作流，需在恢复活跃时重新启用；偶发 `macos-latest` 队列超时仅影响当次定时巡检记录，不会影响 `main` 分支提交状态或发版流程。
- **回滚方案**：本变更完全局限于单个工作流文件与文档，零数据或协议副作用；如需回退，直接 `git revert` 对应提交即可。
