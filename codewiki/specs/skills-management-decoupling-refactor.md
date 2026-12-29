# Spec: Skills 管理逻辑解耦重构（Central Library / Preset / Explicit Deployment）

> **状态**：`archived`（已落地于 `v0.1.0`；本文件仅作历史设计留档，当前实现以 `codewiki/` 核心文档与源码为准）

> **执行交接上下文（供新对话直接承接实现）**
> - **关联文档**：领域术语表 [CONTEXT.md](../../CONTEXT.md) · 架构决策 [codewiki/fork-decisions.md](../fork-decisions.md) `[Fork-011]` · 工程规范 [AGENTS.md](../../AGENTS.md)
> - **推进方式**：按 **3 个彼此独立可合入、可独立回滚的短分支阶段** 依次落地：
>   - **Phase 1**：`feat/decouple-library-presets`（纯前端：独立「技能库」+ 专属「Preset 页」+ 侧边栏互斥导航）
>   - **Phase 2**：`feat/unified-detail-explicit-deploy`（前后端：统一「技能详情抽屉」+ 后端退场 GUI 隐式 `active_scenario` 同步）
>   - **Phase 3**：`feat/workspace-consistency-batch-ops`（前后端：重叠 Preset 保护 + 项目目标对齐 + 排序/计数单一数据源 + 批量对称补齐）
> - **远端与协作红线（`AGENTS.md §8`）**：严禁向 `upstream`（`xingkongliang/skills-manager`）推送或提 PR；所有开发在短分支进行，涉及 `src-tauri/**` 的阶段（Phase 2 / Phase 3）须推送至 `origin` 并在 `Pathto1804/skills-master` 创建 PR，待 Linux + Windows Rust CI 与 Frontend CI 全绿后再合并；**注意隔离工作区可能存在的用户未提交修改（不得覆盖或混入无关改动）**。
> - **CodeWiki 同步硬约束（`AGENTS.md §2.2`）**：每个 Phase 合入前必须同步更新 `codewiki/{architecture,modules,data-and-sync-flows,fork-decisions}.md`，并在 `[Fork-011]` 中更新阶段落地状态。

---

## Problem Statement

从用户日常使用体验来看，当前 **Skills Master** 的 Skills 管理逻辑处于“旧单一激活场景模型（Active Scenario）”与“新多 Preset 叠加模型（Curation Preset + Explicit Deployment）”之间的半迁移状态，造成以下系统性心智撕裂与隐性缺陷：

1. **「技能库」被隐形 Preset 劫持，无法完整、客观地浏览全部 Skills**：点击侧边栏顶部的「技能库」与点击下方任意 Preset 进入的是同一个视图，且全局永远强行绑定一个非空 `viewedPreset`。页面标题既不标明当前绑定了哪个 Preset，列表却强制把该 Preset 成员置顶；若此前切过“当前 Preset 已启用”筛选，再点「技能库」看到的依然只是局部子集；侧边栏在任意页面下永远残留一个高亮的 Preset 项。
2. **同一张技能卡片存在两套语义相反的开关**：卡片左上角亮灯圆点、右上角最显眼的大开关（文案写着「启用 / 已启用」）和多选主按钮，操纵的竟然只是“加入/移出某个隐形 Preset（不写盘）”；而同一张卡片右下角的 Agent 小图标点击后却会立刻真实写盘。用户频繁看到“大开关关着但 Agent 全已部署”或“大开关开着但 Agent 里根本找不到技能”的反直觉状态。
3. **详情面板的 Agent 开关是“薛定谔的开关”**：当 Skill 不在当前 `viewedPreset` 中时，详情页甚至不提供 Agent 部署开关；当 Skill 在 `viewedPreset` 中时，拨动 Agent 开关是否真的写盘取决于该 Preset 是否恰好等于后端隐藏的 `active_scenario`——而整个界面没有任何地方告诉用户谁是 `active_scenario`；更糟的是，工作区 `PresetBar` 和系统托盘在部署 Preset 时根本不读取这套 per-agent 开关。
4. **后台幽灵 `active_scenario` 暗中写盘，违背“绝不自动同步”承诺**：帮助文档宣称应用 Preset 是一次性显式操作，但每次重启应用、在设置里重新启用 Agent 或修改 Agent 路径时，后端仍会自动按隐藏的 `active_scenario`（若被删甚至自动抓第一个 Preset 或凭空再生 `"Default"`）全量写盘，导致用户手动卸载的技能重启复活或新加进 Preset 的技能在重启时突然全部部署。
5. **重叠 Preset 卸载误伤其他已激活 Preset**：当 Preset A 与 Preset B 共享某个 Skill 且两者同时激活时，点击停用 A 会把共享 Skill 一并从 Agent 卸载，直接拆残仍在使用的 B。
6. **同一项目页内两种部署入口目标不一致**：「+ 添加 Skills」抽屉记住用户上次选择的项目目标 Agents，而同页的 `PresetBar` 仍按默认规则部署，造成部署落点分裂。
7. **全局工作区详情页残缺**：在全局工作区点开已纳管技能只能看到简陋的只读文档/Diff，无法编辑标签、查看上游更新、管理所属 Preset 或调整其他 Agent/项目部署。
8. **侧边栏计数与排序双源打架**：侧边栏 Agent 徽章只计受管技能、工作区却计磁盘全量（数字前后矛盾）；侧边栏 Agent 顺序存浏览器本地存储、设置页存 SQLite，两处拖拽互不同步。
9. **高频批量与编排路径不对称**：「技能库」缺少 Preset 多选筛选器、多选工具栏缺少「批量归入任意 Preset」与「批量从 Agent 卸载」，扫描导入页仍残留“导入并加入当前 Preset”的过期文案。

---

## Solution

将 Skills 管理重构为清晰、无隐式暗门的三层正交心智模型——**Central Library（资产总库）**、**Preset（纯策展套餐）**、**Workspace（真实磁盘落点）**，并以 **Deployment（显式部署）** 作为唯一写盘动作：

1. **彻底独立「技能库」与「Preset 专属页」（Phase 1）**：
   - 「技能库」成为完全脱离 Preset 上下文的全量资产库：按真实全局部署状态筛选（全部 / 已部署 / 未部署），支持 Source / Channel / Tag / Preset（含“未归入任何 Preset”）四维平等筛选与显式排序（名称 / 最近更新 / 已部署优先）；卡片移除 Preset 大开关，左上圆点与右下角 Agent 图标均表达客观真实部署，底部左侧清晰展示所属 Preset 徽章。
   - 侧边栏每个 Preset 拥有独立专属页：默认聚焦呈现该 Preset 的成员列表（支持拖拽排序与右上角一键移出成员），通过「+ 添加技能」抽屉批量策展（纯改分组不写盘），并在页面顶部提供轻量的全局 Agents 覆盖度概览与一键「部署到所选 / 从所选卸载」操作。
   - 侧边栏严格按当前路由互斥高亮。
2. **统一全应用技能详情抽屉，彻底退场 GUI 隐式同步（Phase 2）**：
   - 无论从技能库、Preset 页还是全局工作区点开任意已纳管技能，均打开同一扇真实的详情抽屉：右侧固定为「全局 Agents 真实部署开关（开即写盘、关即卸载）」「所属 Presets 多选（纯编组，支持快捷新建）」「项目工作区」「来源与路径」四段式；从全局工作区打开时额外叠加当前 Agent 的本地同步状态横幅与本地/中央库 Diff。
   - GUI 启动与设置页启停 Agent 彻底不再读写或触发 `active_scenario`：启动仅保留既有部署的 `sync_mode` 对齐修复，不再自动部署或强造 `"Default"` Preset；修改 Agent 路径仅迁移该 Agent 原先已部署的受管目标；重新启用 Agent 零静默写盘；新机从 Git 备份恢复后仅入库并显式引导部署。底层数据库 Schema 与 `.skills-manager/` 元数据格式保持 100% 向后兼容。
3. **收口工作区一致性、重叠保护与批量闭环（Phase 3）**：
   - 页面 `PresetBar`、Preset 页部署弹层与系统托盘共享同一条重叠 Preset 卸载保护规则：卸载某 Preset 时自动保留仍被其他已完全激活 Preset 持有的共享技能，并在 Toast 明示。
   - 项目页 `PresetBar` 与「+ 添加 Skills」共享同一份持久化项目目标 Agents 选择，并在 `PresetBar` 前置可视化展示与切换目标。
   - Agent 排序统一收敛至 SQLite 单一数据源，侧边栏与工作区总览共享同一份磁盘技能总数缓存。
   - 补齐「批量归入/移出指定 Preset（含另存为新 Preset）」与「批量部署 / 批量从 Agent 卸载」双模式，并清理全部过期文案。

---

## User Stories

### Central Library（技能库）
1. As a user, I want clicking「技能库」in the sidebar to always show all Skills in my Central Library without being filtered, reordered, or bound by any previously viewed Preset, so that I have a reliable single overview of every Skill I own.
2. As a user, I want the sidebar to highlight only the active route (either「技能库」, one specific Preset, a Workspace, a Project, or Settings), so that I never see two unrelated navigation items highlighted simultaneously.
3. As a user, I want each Skill card in the Central Library to show its real global Deployment status via the leading status dot (deployed to at least one enabled global Agent vs. undeployed) and interactive Agent icons, so that every indicator on a card reflects ground-truth disk state rather than hidden Preset membership.
4. As a user, I want the confusing Preset toggle switch removed from Central Library cards, so that I never mistake Preset curation for deploying or disabling a Skill.
5. As a user, I want each Skill card in the Central Library to show compact badges of the Presets it belongs to (up to 2 names with a `+N` overflow indicator), so that I can see curation memberships at a glance without switching contexts.
6. As a user, I want to filter the Central Library by real global Deployment status (`All` / `Deployed` / `Undeployed`), so that I can quickly audit which Skills are active on disk and which are sitting unused.
7. As a user, I want to filter the Central Library by one or more Presets—including an `Unassigned` (not in any Preset) option—alongside Channel, Source, and Tag filters, so that Preset is a peer filtering dimension rather than a hidden global mode.
8. As a user, I want explicit sorting controls in the Central Library (`Name A–Z`, `Recently Updated`, `Deployed First`), so that the list order is predictable instead of silently hijacked by a Preset.

### Dedicated Preset View（专属 Preset 页）
9. As a user, I want clicking a Preset in the sidebar or Command Palette (`⌘K`) to open a dedicated Preset view showing its icon, name, description, and member count, so that Preset editing feels distinct from browsing the Central Library.
10. As a user, I want the Preset view to show only that Preset's member Skills by default, so that I can inspect and curate a Preset without sifting through dozens of unrelated Skills.
11. As a user, I want to reorder member Skills via drag-and-drop inside a Preset view and have that order persist, so that Preset-specific ordering lives only where it has clear meaning.
12. As a user, I want to click `+ Add Skills` inside a Preset view to open a side drawer with Search, Channel, Source, and Tag filters, Source-grouped selection, and Shift-range selection, so that I can assemble a Preset in batches without touching any Agent directory on disk.
13. As a user, I want a clear `Remove from Preset` action on each member card in the Preset view that only removes Preset membership without deleting the Skill from the Central Library or undeploying it from Agents, so that curating a Preset is always non-destructive.
14. As a user, I want to see how well the current Preset is deployed across my installed global Agents (e.g., `Claude Code 5/5 · Codex 2/5`) and open a lightweight Deploy dialog right from the Preset header to deploy to or undeploy from selected Coding/Lobster Agents, so that I can go from curating to deploying in one flow.
15. As a user, I want creating a new Preset from the sidebar to navigate directly to the new Preset's dedicated view (with a clear empty-state CTA to add Skills), and deleting the Preset I am currently viewing to return me safely to the Central Library.

### Unified Skill Detail Panel（统一详情抽屉）
16. As a user, I want opening any managed Skill from the Central Library, a Preset view, a Global Workspace, or `⌘K` to open the same unified Skill Detail Panel, so that I never have to jump back to the Central Library to edit Tags, check upstream updates, or manage Deployments.
17. As a user, I want the `Global Agents` section of the Skill Detail Panel to directly reflect real on-disk Deployments and immediately deploy or undeploy on toggle, so that there is no hidden "intent vs. deployed" split or "pending sync" confusion.
18. As a user, I want a `Presets` multi-select section inside the Skill Detail Panel (including a quick `+ New Preset` action) where toggling membership never writes to disk, so that I can assign one Skill to multiple Presets in one place.
19. As a user, I want opening a managed Skill from a Global Agent Workspace to overlay that Agent's local sync banner and `Local vs. Central` Diff/Upload/Pull actions onto the unified Skill Detail Panel when local content differs, while keeping unmanaged `local_only` Skills on a lightweight local inspector with one-click import to the Central Library.

### Explicit Deployment & Elimination of Implicit `active_scenario`（显式部署）
20. As a user, I want restarting Skills Master to never implicitly deploy Skills from a hidden `active_scenario` or recreate a `"Default"` Preset if I deleted all Presets, so that Skills I explicitly undeployed stay undeployed across restarts.
21. As a user, I want startup to still repair existing tracked Deployments whose `sync_mode` changed (e.g., switching from Symlink to Copy), so that explicit mode conversions remain reliable without deploying unrequested Skills.
22. As a user, I want enabling a previously disabled Agent in Settings to simply make that Agent visible and deployable again without silently pouring Skills into its directory, so that I stay in full control of disk writes.
23. As a user, I want changing an Agent's skills directory path in Settings to migrate only the managed Skills that were already deployed to that Agent to the new path, so that my existing setup moves cleanly without pulling in unrelated Skills from a hidden Preset.
24. As a user restoring from a Git Backup on a new machine, I want restore to populate my Central Library (Skills, Tags, Presets) without silently writing into Agent directories, and then guide me to deploy desired Presets explicitly.
25. As a CLI or automation user, I want existing explicit `skills-master-cli` commands (`presets deploy/undeploy`, `skills deploy/undeploy`, and legacy `presets use` / `skills sync`) to remain backward-compatible without breaking existing scripts or forcing creation of a `"Default"` Preset on empty libraries.
26. As a multi-device user with existing Git Backups, I want zero SQLite schema version bumps and zero breaking changes to `.skills-manager/` metadata files, so that backup history and cross-device object-level merges remain 100% compatible.

### Workspace Consistency, Overlap Protection & Batch Symmetry（工作区与批量闭环）
27. As a user with two overlapping active Presets (e.g., Preset A `{git-commit, tdd}` and Preset B `{tdd, ui}`), I want undeploying Preset A from `PresetBar`, the Preset Deploy dialog, or the system tray to automatically keep `tdd` deployed because Preset B is still fully active, and tell me via Toast which shared Skills were preserved.
28. As a Project Workspace user, I want `PresetBar` and `+ Add Skills` on the same Project page to target the same persisted set of Project Agents, with compact clickable Agent pills shown alongside `PresetBar`, so that deploying via Preset or picker always lands in the exact Agents I chose.
29. As a user, I want each Agent's badge count in the sidebar to match the actual on-disk Skill count shown in the Global Workspace overview and detail header, so that the same Agent never shows conflicting numbers across screens.
30. As a user, I want dragging to reorder Agents in either the sidebar or Settings to persist to the same SQLite-backed order and stay in sync immediately across the entire app.
31. As a user managing dozens of Skills in the Central Library, I want multi-select and group headers to support batch assigning/removing Skills across arbitrary Presets (and saving a selection as a new Preset), as well as an explicit two-mode Agent batch dialog (`Deploy to Agents` and `Undeploy from Agents`), so that curation and deployment are symmetrically controllable at scale.
32. As a user scanning local Skills to import, I want the UI copy to accurately state that Skills are imported into the Central Library without falsely promising automatic addition to a current Preset.

---

## Implementation Decisions

### 跨阶段不变式与协议边界
- **零持久化协议破坏**：保持 SQLite Schema `LATEST_VERSION = 9`、`sync_metadata` `SCHEMA_VERSION = 1` 与三方合并 `MERGE_PROTOCOL_VERSION = 2` 不变。保留 `active_scenario`、`scenario_skill_tools` 表及 `.skills-manager/scenarios/*.json` 中 `tool_toggles` 序列化字段原样不动，确保历史 Git 备份、旧版 `Skills Manager` 迁移与上游同步基线 100% 兼容。
- **领域术语统一**：所有新增 UI 文案、组件命名、i18n 键与 CodeWiki 描述严格遵循 [CONTEXT.md](../../CONTEXT.md)（使用 `Central Library` / `Preset` / `Workspace` / `Deployment` / `Deploy`，避免用 `Enable` 混淆编组与部署）。
- **UI 与 i18n 规范**：所有新组件严格满足 `check-ui-spec.mjs`（语义色 token、圆角阶梯、字号阶梯、暗色配对）与 `check-i18n.mjs`（`en.json` 与 `zh.json` 全键对齐，其余语言不残留已删键）。

### Phase 1 决策：导航与心智解耦（纯前端）
- **全局状态清理**：从 `AppContext` 移除 `viewedPreset` / `viewedPresetId` / `setViewedPresetId` 及其 `localStorage` 持久化键与主动跟随逻辑；Preset 上下文改由路由参数 `/presets/:presetId` 驱动（URL 为唯一真相源）。
- **路由与侧边栏导航**：新增 `/presets/:presetId` 路由；侧边栏「技能库」与 Preset 列表项严格按当前路由互斥高亮。新建 Preset 后导航至新 Preset 页；删除正在浏览的 Preset 时导航回 `/my-skills`；命令面板（`⌘K`）选中 Preset 同步跳转到 `/presets/:presetId`。
- **Central Library 视图重塑**：
  - 顶部状态分段器切换为 `all | deployed | undeployed`（依据全局 `targets.length > 0`）；
  - 第二行筛选区复用 `PresetPicker` 并扩展“未归入任何 Preset”选项；
  - 新增显式排序状态（`name` 默认 A–Z、`updated` 最近更新、`deployed` 已部署优先），移除库内卡片拖拽排序与 Preset `ToggleSwitch`；
  - 卡片左上圆点改为真实部署指示灯，底部左侧显示所属 Preset 徽章（最多 2 个 + `+N`），右侧保留可点击部署/卸载的 `SyncDots`；
  - 分组组头移除 `viewedPreset` 耦合，保留面向组内可见技能的通用操作。
- **Preset 专属页与配套组件**：
  - `PresetDetail` 视图默认仅展示该 Preset 成员（支持 Grid/List、搜索、按 `presetSkillOrder` 拖拽排序、卡片右上角一键移出成员）；
  - `AddSkillsToPresetSheet` 右侧抽屉复用 `AddSkillsSheet` 的筛选/按 Source 分组/Shift 区间多选交互，但确认仅执行纯策展 `setPresetSkillsBatch(presetId, ids, true)`，绝不写盘；
  - `PresetDeployDialog` 按 Coding / Lobster 分组展示已安装启用的全局 Agents（默认预选全部已启用 Coding Agents）及每个 Agent 上该 Preset 的当前覆盖度 `synced/total`，底部提供显式「部署到所选」与「从所选卸载」操作（项目级部署保留在各项目页的 `PresetBar`，避免双层嵌套选择）。

### Phase 2 决策：统一技能详情面板 & 后端退场隐式 `active_scenario`
- **Rust 启动阶段（`app_state` / `scenario_service`）**：
  - GUI 启动不再调用 `ensure_default_startup_scenario` 自动写盘或强行创建 `"Default"` Preset；仍保留 `resync_targets_to_sync_mode` 对既有受管部署执行同步模式对齐转换；
  - CLI 启动初始化（`ensure_cli_scenario_state`）同样不再在空库自动插入 `"Default"` Preset，仅清理指向不存在 Preset 的悬空 `active_scenario` 记录。
- **Agent 启停与路径变更（`commands/tools`）**：
  - 启用单个或全部 Agent 时仅更新 `disabled_tools`，零静默部署；禁用 Agent 保持清理该 Agent 既有受管目标；
  - 修改 Agent 全局路径（`reconcile_tool_sync_after_path_change`）改为先采集该 Agent 旧路径上实际已部署的受管 `skill_id` 集合，释放旧路径后仅将这批既有受管技能重新部署到新路径（遵守既有 `ReplacePolicy` 与共享目录引用保护），彻底不再同步 `active_scenario`。
- **切断 `sync` 命令对 `active_scenario` 的隐式回写**：
  - `sync_skill_to_tool`、`unsync_skill_from_tool` 与 `apply_skills_to_tools` 不再调用 `set_active_preset_tool_toggles` 修改 `scenario_skill_tools`；
  - `get_skill_tool_toggles`、`set_skill_tool_toggle` 与 `apply_preset_to_default` 命令在后端保留兼容性（供 CLI 或旧调用方不报错），前端全面停止调用并从 `AppContext` 移除 `activePreset` 与 `applyPresetToDefault`。
- **CLI 与备份恢复边界**：
  - `skills-master-cli` 保留既有 `presets use` 与 `skills sync` 显式命令兼容；当不存在 `active_scenario` 且未传 `--preset` 时给出清晰错误提示引导改用 `--preset` 或 `presets deploy`；
  - Git 备份首次恢复（`FirstRunRestoreDialog` / `Backup`）完成后仅入库不写盘，在成功提示中明确引导用户前往全局工作区或 Preset 页按需部署。
- **统一 `SkillDetailPanel` 与 `WorkspaceView` 集成**：
  - 右侧边栏固定为 4 个确定性区块：① 全局 Agents 真实部署开关（直接调用 `sync_skill_to_tool` / `unsync_skill_from_tool`，无“待同步”概念）、② 所属 Presets 多选（直接调用 `add_skill_to_preset` / `remove_skill_from_preset`，支持快捷新建 Preset 并自动加入当前技能）、③ 项目工作区、④ 来源与路径；
  - `WorkspaceView` 中点击已纳管技能直接打开同一 `SkillDetailPanel`，通过可选的 `workspaceLocalContext` 在文档区叠加当前 Agent 的本地同步状态横幅（存在 `local_newer / center_newer / diverged` 时展示拉取/上传操作）与本地/中央库 Diff Tab；未纳管 `local_only` 技能维持轻量本地面板与一键导入。

### Phase 3 决策：工作区一致性、重叠保护与批量操作闭环
- **重叠 Preset 卸载保护领域规则（页面 + 托盘一致）**：
  - 抽取纯领域计算逻辑（前端纯函数 + Rust 托盘同构规则）：当对目标 Agent 集合卸载 Preset A 时，检查除 A 以外的其他 Preset；若某个其他 Preset B 在对应 Agent 上处于完全激活（`active`）状态且包含技能 S，则 `(S, agent)` 视为受保护项自动跳过卸载；
  - 前端 `PresetBar` 与 `PresetDeployDialog` 在 Toast 中汇总已移除数与被保护保留的技能及所属 Preset 名称；系统托盘的 Coding Agents Preset 移除分支执行相同保护逻辑。
- **项目页 `PresetBar` 目标对齐**：
  - `ProjectDetail` 的 `PresetBar` 改为共享 `lastUsedExportAgents`（首次回退默认导出 Agents），与 `AddSkillsSheet` 读写同一份每项目持久化设置；
  - 在 `PresetBar` 前置位提供紧凑可点击的目标 Agent 图标组，用户可原地切换目标并即时同步。
- **单一数据源（Agent 排序 & 磁盘计数）**：
  - `AppContext` 启动时读取 SQLite `tool_order` 并统一排序对外暴露的 `tools`，提供 `reorderTools` 写回 SQLite；侧边栏移除 `localStorage` 的两份旧排序键，与设置页共用同一套排序状态与持久化接口；
  - `AppContext` 维护共享的 `agentDiskCounts` 扫描缓存（启动异步初始化，响应 `app-files-changed` 与受管/本地变更刷新），由侧边栏 Agent 徽章与 `WorkspaceView` 总览卡片共同消费（扫描完成前以受管数占位）。
- **批量操作对称补齐与文案清理**：
  - 新增 `BatchPresetDialog`，支持在技能库多选与分组组头中对选中技能批量勾选加入/移出任意已有 Preset，并支持直接新建 Preset 并加入；
  - 升级 `BatchSyncAgentDialog` 为显式双模式（「部署到 Agent」仅补齐缺失项 / 「从 Agent 卸载」仅操作已部署项并显示卸载计数确认）；
  - 修正本地扫描导入页过期文案（移除“并加入当前 Preset”表述），清理已无调用的旧 `applyToDefault` 等死 i18n 键。

---

## Testing Decisions

### 测试原则
- **只测外部可观测行为，不测内部实现细节**：前端测试从用户可见文案、角色（`role`）、点击/筛选/提交后触发的 IPC 参数和最终渲染结果断言；Rust 测试针对真实 SQLite（`SkillStore`）+ 临时目录文件系统（`TempDir`）+ 自定义工具适配器验证磁盘状态、DB 状态与元数据落盘一致性。
- **优先使用最高层既有测试接缝（Seam）**，尽量少引入额外 mock 接缝：

### 选定测试接缝与代码库先例（Prior Art）

1. **前端视图与组件测试接缝（Vitest + 受控 `AppContext` / mocked Tauri API 边界）**
   - **既有先例**：`MySkills.test.tsx`、`SkillDetailPanel.test.tsx`、`PresetBar.test.tsx`、`PresetPicker.test.tsx`、`SkillGroupHeader.test.tsx`、`AddSkillsSheet.test.tsx`、`BatchImportDialog.test.tsx`。
   - **覆盖模块与核心用例**：
     - **Central Library（Phase 1）**：全量展示不受 Preset 限制；`deployed/undeployed` 与 `PresetPicker`（含未归入）组合筛选；三种显式排序；卡片无 Preset Switch、展示真实部署状态与所属 Preset 徽章。
     - **Preset 专属页与添加/部署弹层（Phase 1）**：仅显示成员；空态 CTA；添加抽屉纯改成员不调用部署 IPC；移出成员不触发删库/卸载；拖拽排序调用 `reorderPresetSkills`；非法 `presetId` 回退 `/my-skills`；部署弹层覆盖度计算与部署/卸载调用。
     - **统一详情面板与工作区集成（Phase 2）**：全局 Agents 真实开关直接触发 `syncSkillToTool`/`unsyncSkillFromTool`；所属 Presets 勾选触发 `addSkillToPreset`/`removeSkillFromPreset` 且不写盘；`WorkspaceView` 点开已纳管技能渲染完整面板 + 本地差异横幅/Diff Tab，点开 `local_only` 技能保持轻量本地面板。
     - **重叠保护与批量弹窗（Phase 3）**：纯函数单测（参考 `skillGroups.test.ts`、`selectionVisibility.test.ts`）覆盖无重叠、单重叠、多 Preset 共享、部分激活 Preset 不触发保护、全受保护返回空移除集；`PresetBar` 卸载 Toast 明示保留项；`BatchPresetDialog` 批量增删与新建；`BatchSyncAgentDialog` 部署/卸载双模式；`ProjectDetail` 目标 Agent 持久化共享与侧边栏 SQLite 排序同步。

2. **Rust 后端核心与命令测试接缝（`cargo test` + 真实 `SkillStore` + `TempDir` + `central_repo::test_base_dir_lock`）**
   - **既有先例**：`core/app_state.rs`、`core/scenario_service.rs`、`commands/sync.rs`（`ActivePresetRepo` 重启循环夹具）、`commands/tools.rs`（路径迁移与工具启停夹具）、`lib.rs`（托盘菜单构建与动作夹具）、`bin/skills-master-cli.rs`。
   - **覆盖模块与核心用例**：
     - **启动生命周期（Phase 2）**：空库启动不创建 `"Default"` Preset；含 `active_scenario` 的库启动不隐式部署技能；已卸载技能跨重启保持未部署；`sync_mode` 变更后启动仍能正确转换既有部署。
     - **Agent 启停与路径变更（Phase 2）**：开启被禁用 Agent 零磁盘写入；修改 Agent 路径仅迁移该 Agent 原先已部署的受管 `skill_targets`，不引入其他技能，且遵守共享目录引用计数保护与 Windows junction/copy 行为。
     - **Sync 与 CLI 兼容（Phase 2）**：单点及批量 deploy/undeploy 不再回写 `scenario_skill_tools`；CLI 空库不强造 `Default`，显式 `presets deploy/undeploy` 与 `presets use` + `skills sync` 均通过。
     - **系统托盘重叠保护（Phase 3）**：两个重叠 Coding Preset 同为 `Active` 时，托盘点击移除其一仅卸载独有技能，保留共享技能并保持另一 Preset 为 `Active`。

### 强制验证命令
- **Phase 1**：`npm run lint && npm test && npm run build`
- **Phase 2 & Phase 3**：`npm run lint && npm test && npm run build && cargo test --manifest-path src-tauri/Cargo.toml`（推送后须在 Fork PR 中通过 `.github/workflows/frontend.yml` 与 `.github/workflows/test.yml` 的 Linux + Windows 双平台校验）

---

## Out of Scope

- 不新增独立 `Pack / Collection` 实体，不支持 Preset 嵌套引用 Preset（延续 `[Fork-008]`）。
- 不修改 SQLite Schema 版本（保持 `LATEST_VERSION = 9`）、不改动 `.skills-manager/` 目录结构或三方对象级合并协议。
- 不在 Preset 页的「部署到…」弹层内嵌套项目级 Agent 选择（项目部署继续由各项目页的 `PresetBar` 承接）。
- 不重构市场安装（`InstallSkills`）、Git 备份合并引擎（`core/merge/`）或旧版 `Skills Manager` 迁移引擎（`legacy_migration.rs`）。
- 不在本次重构中自动发版或打 `v*` tag。

---

## Further Notes

- **阶段独立性**：Phase 1 → Phase 2 → Phase 3 严格保持后向独立——完成并合入 Phase 1 后，技能库与 Preset 已完成核心解耦且产品可独立发布使用；Phase 2、Phase 3 各自独立成 PR 合入，任何单期均可独立 `git revert` 且不造成数据迁移回退风险。
- **脏工作区注意**：制定本 Spec 时，本地 `main` 分支存在用户原有的未提交修改（`src-tauri/Cargo.toml`）以及本轮讨论产出的 3 份设计文档（`CONTEXT.md`、`codewiki/fork-decisions.md`、`codewiki/specs/skills-management-decoupling-refactor.md`）。新对话开始实现前，应先核对 `git status`，**严禁覆盖或混入用户的 `src-tauri/Cargo.toml` 修改**，并在 Phase 1 短分支中纳入本轮设计文档。
- **交付验收**：每个 Phase 完成后运行 `/check`（代码审查与门禁核对），并确保在同一次变更中同步更新 `codewiki/{architecture,modules,data-and-sync-flows,fork-decisions}.md`。
