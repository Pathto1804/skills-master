# Spec: Preset 部署弹窗按入口精确预选与默认 Opt-in 收口

> **状态**：`archived`（已落地于 `v0.1.1`；本文件仅作历史设计留档，当前实现以 `codewiki/` 核心文档与源码为准）

> **执行交接上下文（供新对话直接承接实现）**
> - **关联文档**：领域术语表 [CONTEXT.md](../../CONTEXT.md) · 模块映射 [codewiki/modules.md](../modules.md) · 决策日志 [codewiki/fork-decisions.md](../fork-decisions.md)（参考 `[Fork-011]`）· 工程与远端规范 [AGENTS.md](../../AGENTS.md) · 审查清单 [REVIEW.md](../../REVIEW.md)
> - **方案与产品拍板（已获用户批准）**：采用**方案 A**——保留 `PresetDeployDialog` 的显式双按钮目标选择模型（`Deploy to Selected` / `Undeploy from Selected`），修复「Agent 覆盖」胶囊入口为仅预选被点击的单个 Agent，并将右上角「部署…」入口的初始勾选由“默认全选全部 Coding Agents”收口为“默认全不勾选（Opt-in）”。该默认行为变更已获产品确认（满足 `REVIEW.md` #5）。
> - **开发分支与合入路径（`AGENTS.md §8.2`）**：从最新 `main` 切出短分支 `fix/preset-deploy-initial-selection` 单阶段完成，并将本 Spec 文档纳入该分支一起提交；本次为纯前端与文档改动，本地 `npm run lint && npm test && npm run build` 完整覆盖，无需改动 `src-tauri/**`。**严禁在 `main` 上直接开发，严禁向 `upstream`（`xingkongliang/skills-manager`）推送或提 PR，未获用户明确授权不得执行 `git push`。**
> - **CodeWiki 同步硬约束（`AGENTS.md §2.2`）**：必须在同一分支/提交内同步更新 `codewiki/modules.md` 与 `codewiki/fork-decisions.md`（追加 `[Fork-013]` 记录本行为变更并回链本 Spec，不篡改既有历史 Spec）。

---

## Problem Statement

在 **Skills Master** 的 Preset 专属页顶部，页面展示了当前 Preset 在各已安装且启用的全局 Agent 上的覆盖度胶囊（`Agent coverage` /「Agent 覆盖」，如 `Codex 7/7`、`GitHub Copilot 0/7`、`Gemini CLI 0/7`、`Antigravity 7/7`）。用户自然期望点击某个具体的 Agent 胶囊后，能直接针对该 Agent 执行部署或卸载操作。

但在当前实现中存在两层叠加的体验缺陷：

1. **点击具体 Agent 胶囊丢失目标上下文**：无论用户点击「Agent 覆盖」栏中的哪一个 Agent 胶囊（包括已覆盖的 Coding Agent、未覆盖的 Coding Agent，或 Lobster Agent），打开「部署 Preset」弹窗时都会完全忽略用户点击的 Agent，并默认勾选**全部已启用的全局 Coding Agents**。
2. **默认全选带来高误触与繁琐反选成本**：
   - 当用户启用了多个 Coding Agents（例如 6 个）且仅在其中 2 个部署了当前 Preset 时，刚进入弹窗就全部勾选了 6 个 Agent，底部同时亮起「从所选卸载 (14)」和「部署到所选 (28)」。
   - 用户如果只想向单个新 Agent 部署，必须先手动取消勾选其余 5 个 Agent；如果一不留神直接点击底部主按钮或红色卸载按钮，就会把技能批量写入 4 个并不需要的 Agent，或从 2 个正在使用的 Agent 中整批卸载。
   - 若用户点击的是 Lobster Agent 覆盖胶囊，弹窗反而勾选了所有 Coding Agents，唯独没勾选用户点击的那个 Lobster Agent。
   - 这与中央技能库批量部署弹窗（`BatchSyncAgentDialog`）及批量导入弹窗（`BatchImportDialog`）所坚持的“显式 Opt-in、零默认写盘目标”原则不一致。

---

## Solution

保持 `PresetDeployDialog` 清晰无歧义的**显式目标选择 + 双操作按钮**模型（保留部分覆盖场景下清晰的部署/卸载计数与重叠 Preset 卸载保护），将初始勾选状态改为**由触发入口决定**：

1. **点击「Agent 覆盖」中的单个 Agent 胶囊**：打开「部署 Preset」弹窗，且**仅预选被点击的那 1 个 Agent**（Coding 与 Lobster Agent 一视同仁）。
   - 若该 Agent 已完全覆盖（如 `7/7`），底部立即呈现可执行的单 Agent 卸载计数（且「部署到所选 (0)」禁用）。
   - 若该 Agent 未覆盖（如 `0/7`），底部立即呈现可执行的单 Agent 部署计数（且「从所选卸载 (0)」禁用）。
   - 若该 Agent 部分覆盖（如 `3/7`），底部同时准确呈现剩余待部署数（`4`）与当前可卸载数（计入重叠 Preset 保护后）。
2. **点击页面右上角「部署…」按钮**：打开「部署 Preset」弹窗，初始**不预选任何 Agent**（全部未勾选，底部两个执行按钮均处于禁用状态），由用户显式勾选目标 Agent 后再执行部署或卸载。
3. **打开后仍完全自由可调**：无论从哪个入口进入，用户在弹窗内都可自由勾选或取消任意 Coding / Lobster Agent，底部操作计数与按钮可用态实时更新；关闭弹窗后清空入口预选状态，确保再次打开互不污染。

---

## User Stories

### 从「Agent 覆盖」胶囊进入弹窗
1. As a user viewing a Preset, I want clicking an uncovered Coding Agent coverage pill (e.g., `Gemini CLI 0/7`) to open the Preset Deploy dialog with only that Agent pre-selected, so that I can deploy the Preset to that single Agent in one click without unchecking other Agents.
2. As a user viewing a Preset, I want clicking a fully covered Coding Agent coverage pill (e.g., `Codex 7/7`) to open the Preset Deploy dialog with only that Agent pre-selected, so that `Undeploy from Selected` reflects only that Agent's removable targets and `Deploy to Selected (0)` is disabled.
3. As a user viewing a Preset, I want clicking a partially covered Agent coverage pill (e.g., `Claude Code 3/7`) to open the Preset Deploy dialog with only that Agent pre-selected, so that I can clearly choose between deploying the remaining missing Skills (`4`) or undeploying the existing Skills (`3`, subject to overlap protection).
4. As a user who has enabled Lobster Agents, I want clicking a Lobster Agent coverage pill in the Preset header to open the Preset Deploy dialog with only that Lobster Agent pre-selected (and zero Coding Agents selected), so that Lobster Agents behave identically to Coding Agents when accessed from the coverage bar.
5. As a user who opened the Preset Deploy dialog from a specific Agent coverage pill, I want to be able to toggle additional Agents on or uncheck the pre-selected Agent inside the dialog, so that I can still expand or adjust my selection before executing.

### 从页面头部「部署…」按钮进入弹窗
6. As a user viewing a Preset, I want clicking the header `Deploy…` button to open the Preset Deploy dialog with zero Agents pre-selected, so that I never accidentally deploy Skills to unintended Agents or undeploy Skills from active Agents with a single misclick.
7. As a user who opened the Preset Deploy dialog from the header `Deploy…` button, I want both `Deploy to Selected (0)` and `Undeploy from Selected (0)` to start disabled until I explicitly select at least one Agent, so that the dialog follows the same strict opt-in discipline as the Central Library batch deployment and batch import dialogs.

### 跨次打开、状态隔离与防御性边界
8. As a user who clicks `Codex 7/7`, closes the dialog (via Cancel, close icon, backdrop click, Escape key, or after completion), and then clicks the header `Deploy…` button, I want the dialog to open with zero Agents selected rather than retaining `Codex` from the previous open.
9. As a user who clicks `Codex 7/7`, closes the dialog, and then clicks `Gemini CLI 0/7`, I want the dialog to open with only `Gemini CLI` pre-selected rather than retaining `Codex`.
10. As a user whose Agent list changes (e.g., an Agent becomes disabled or uninstalled), I want the Preset Deploy dialog to ignore any initial Agent key that is not among currently installed and enabled Agents and fall back to an empty selection, so that hidden or disabled Agents never silently inflate deployment or undeployment counts.

### 既有核心能力无回归
11. As a user with two overlapping fully deployed Presets, I want undeploying a Preset from a pre-selected Agent inside the Preset Deploy dialog to continue preserving shared Skills held by another fully deployed Preset and reporting preserved Skills via Toast, so that overlap protection remains intact.
12. As a user clicking `Undeploy from Selected` on a pre-selected Agent where every Skill in the Preset is protected by another active Preset, I want the button to remain clickable and display the all-protected Toast explanation, so that I understand why nothing was removed.
13. As a user switching between different Presets, I want opening the Preset Deploy dialog on another Preset to compute coverage counts and initial selection strictly for the active Preset, with no stale selection carried over.

---

## Implementation Decisions

### 1. 模块职责与接口约定
- **Preset 详情视图（`PresetDetail`）**：
  - 将原先仅用布尔值控制弹窗开关的状态，升级为同时记录本次打开所对应的可选初始目标 Agent 键（`null` 表示无预选，非空字符串表示从对应「Agent 覆盖」胶囊触发）。
  - 页面右上角「部署…」按钮触发打开时显式置初始目标 Agent 键为 `null`。
  - 「Agent 覆盖」栏中每个 Agent 胶囊按钮点击时传入对应 `tool.key` 作为初始目标 Agent 键。
  - 关闭弹窗回调中同时关闭弹窗并重置初始目标 Agent 键为 `null`，避免状态残留。
- **Preset 部署弹窗（`PresetDeployDialog` 与内部受控体 `PresetDeployDialogBody`）**：
  - 扩展 `PresetDeployDialog` 的可选入参，接收 `initialToolKey?: string | null`（默认未传视为 `null`）。
  - 内部挂载键（React `key`）同时包含 `preset.id` 与 `initialToolKey ?? ""`，保证即使在特殊场景下不卸载弹窗而切换入口或 Preset，内部勾选状态也会确定性重置。
  - `PresetDeployDialogBody` 的初始勾选集合不再预选全部 `codingTools`：
    - 当 `initialToolKey` 非空且命中当前 `enabledTools`（即 `installed && enabled`）列表时，初始选中集合为仅包含该 `initialToolKey` 的单元素集合；
    - 否则（未传入、`null`、或未命中有效 `enabledTools`），初始选中集合为空集合。
  - 保持现有部署执行（逐项 `syncSkillToTool`）、重叠保护卸载计算（`planProtectedPresetUndeploy` + `unsyncSkillFromTool`）、禁用态判断（`pendingDeployCount === 0` / `deployedSelectedCount === 0`）、加载锁、Escape 关闭与 Toast 提示完全不变。

### 2. 领域语义与治理一致性
- 严格遵循领域术语表（`Central Library` / `Preset` / `Workspace` / `Deployment` / `Deploy`）及显式 Opt-in 部署原则，与 `BatchSyncAgentDialog`、`BatchImportDialog` 语义完全统一。
- 零新增依赖、零新增 IPC 命令、零 SQLite Schema 或 `.skills-manager/` 元数据变更、零 i18n 键增删、零 UI 规范（圆角/字号/颜色 token）新增规则或样式破坏。
- **CodeWiki 同步**：
  - 更新模块职责映射文档中关于 Preset 专属页与 `PresetDeployDialog` 的交互描述；
  - 在 Fork 决策日志中追加 `[Fork-013]`，记录本次将 `PresetDeployDialog` 由“默认全选 Coding Agents”收口为“按入口预选（覆盖胶囊仅选对应 Agent；「部署…」按钮默认空选 Opt-in）”的产品决策与影响文件，并回链本 Spec（保留既有 `[Fork-011]` 与历史 Spec 原文不回改）。

---

## Testing Decisions

### 测试原则
- **仅测外部可观测行为，不测内部实现细节**：通过组件渲染后的可见按钮文本、`aria-pressed` 选中态、`disabled` 状态、触发的 Tauri `invoke` 参数及关闭再打开后的状态表现进行断言。
- **优先使用最高层既有测试接缝（Seam）**：不引入任何新的 mock 层或测试工具，完全复用现有 Vitest + jsdom + `mount`/`cleanup` + mocked `@tauri-apps/api/core` 接缝。

### 测试覆盖模块与先例（Prior Art）
1. **组件级接缝 — `PresetDeployDialog` 单测套件**（先例：既有 `PresetDeployDialog` 与 `BatchSyncAgentDialog` 测试）：
   - 默认无 `initialToolKey` 打开：所有 Coding 与 Lobster Agent 按钮 `aria-pressed="false"`，底部部署与卸载按钮均处于 `disabled`；手动勾选后计数准确且能正确调用 `sync_skill_to_tool` / `unsync_skill_from_tool`。
   - 传入 Coding Agent 的 `initialToolKey`：仅该 Agent 为 `aria-pressed="true"`，其余 Agent（含其他 Coding Agent 与 Lobster Agent）为 `"false"`；对应部署/卸载计数与 IPC 调用准确。
   - 传入 Lobster Agent 的 `initialToolKey`：仅该 Lobster Agent 为 `aria-pressed="true"`，所有 Coding Agents 为 `"false"`。
   - 传入无效或已禁用/未安装的 `initialToolKey`：降级为空勾选，不产生幽灵计数，执行按钮保持禁用。
   - 重叠 Preset 卸载保护既有测试：保持验证受保护共享技能跳过卸载（适配空默认：测试中通过传入 `initialToolKey` 或显式点击选择目标 Agent 后执行卸载）。
2. **视图级集成接缝 — `PresetDetail` 单测套件**（先例：既有 `PresetDetail` 视图测试，**未修复前必红的回归测试**）：
   - 准备至少 2 个已启用 Coding Agents（及可选 1 个 Lobster Agent），其中覆盖度各不相同（如满覆盖与零覆盖）：
     - 点击「Agent 覆盖」栏中的具体 Agent 胶囊 → 弹窗打开，断言**仅该 Agent** 处于 `aria-pressed="true"`，其余 Agent 为 `"false"`；
     - 关闭弹窗后再点击页面头部「部署…」按钮 → 弹窗打开，断言**全部 Agent** 均为 `aria-pressed="false"`（验证关闭后无预选状态残留）；
     - 关闭弹窗后再点击另一个 Agent 胶囊 → 弹窗打开，断言仅新点击的 Agent 为 `aria-pressed="true"`。

### 强制验证命令
- `npm run lint`（覆盖 ESLint、UI 规范、i18n 全键校验、版本一致性校验）
- `npm test`（全量 Vitest 单测与组件/视图测试）
- `npm run build`（`tsc -b && vite build`，替代裸 `tsc --noEmit`）

---

## Out of Scope

- 不将 `PresetDeployDialog` 改造为“期望终态镜像 + 单按钮差异应用（三态复选框）”模式（方案 B）。
- 不在 `PresetDeployDialog` 内新增“全选 / 反选 / 清空”辅助按钮或额外配置项（保持最小界面增量）。
- 不修改任何 Rust 后端代码（`src-tauri/**`）、SQLite Schema、`.skills-manager/` 元数据、`skills-master-cli` 命令或系统托盘逻辑。
- 不改动 `BatchSyncAgentDialog`、`BatchImportDialog`、`PresetBar` 或 `ProjectDetail` 的交互行为。
- 不修改 `CHANGELOG.md` / `CHANGELOG-zh.md` 或执行发版/打 tag。

---

## Further Notes

- **当前工作区状态说明**：生成本 Spec 时，本文件位于本地 `main` 分支工作区（未提交）。新对话启动实施前，请先核对 `git status`，从 `main` 切出短分支 `fix/preset-deploy-initial-selection`（保留并纳入本 Spec 文件一起提交），避免直接提交到 `main`。
- **端内/浏览器人工核对清单**：
  1. 在含多个已启用 Agent（部分满覆盖 `N/N`、部分 `0/N`）的 Preset 页，点击 `N/N` 胶囊 → 仅勾该 Agent，底部「从所选卸载 (N)」可用、「部署到所选 (0)」禁用；
  2. 点击 `0/N` 胶囊 → 仅勾该 Agent，底部「部署到所选 (N)」可用、「从所选卸载 (0)」禁用；
  3. 若已启用 Lobster Agent，点击其覆盖胶囊 → 仅勾该 Lobster Agent；
  4. 点击右上角「部署…」→ 全部未勾，底部两按钮均禁用，手动勾选后计数实时更新且可执行。
- **回滚成本**：单一短分支前端原子提交，无数据迁移与持久化格式变化，可单次 `git revert` 无损回滚。
