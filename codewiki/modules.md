# 模块职责映射

## 1. 前端模块（`src/`）

| 模块 / 路径 | 职责说明 |
|---|---|
| `src/App.tsx` | 路由定义（`/`、`/my-skills`、`/presets/:presetId`、`/global-workspace`、`/lobster-workspace`、`/install`、`/backup`、`/project/:id`、`/settings`）及全局对话框挂载 |
| `src/context/AppContext.tsx` | 全局应用状态（presets / tools / managedSkills / projects / agentDiskCounts / skillsToDeploy / appUpdate；提供统一 SQLite `reorderTools` 与基于 `ownOnly = true` 的共享磁盘计数刷新，启动技能更新检查以 `skillUpdateCheckedRef` 单次锁定并为自动更新 Toast 绑定固定 ID，已移除 `viewedPreset`、`activePreset` 与 `applyPresetToDefault`）、Tauri 事件监听与启动检查 |
| `src/context/ThemeContext.tsx` | 主题（light / dark / system）管理 |
| `src/views/Dashboard.tsx` | 仪表盘概览、覆盖率统计、项目同步异常聚合、Agent 自助管理（`manage-skills`）入口与空库旧版迁移引导横幅（`LegacyMigrationBanner`） |
| `src/views/MySkills.tsx` | 中央仓库技能列表（完全脱离 Preset 上下文）、顶部新增仓库技能提示条（`NewRepoSkillsNotice`）、部署状态分段筛选（`all \| deployed \| undeployed`）、单行紧凑筛选栏（`FilterMenu` 收拢 Channel+Source + 独立 `PresetPicker` + 条件 `updatesOnly` / `customizedOnly` 芯片 + 单行折叠 `TagFilterPills`）且全筛选/搜索通过 `useSessionState`（`LIBRARY_FILTERS`）在运行期记忆、显式排序（`name \| updated \| deployed`）、两行卡片描述、真实部署指示灯、`已微调` 徽章与所属 Preset 徽章、三态分组（`none \| source \| tag`）与组头编排栏（`SkillGroupHeader`）、本机备注搜索与行内编辑、批量管理 Preset（`BatchPresetDialog`）与双向批量 Agent 部署/卸载（`BatchSyncAgentDialog`）、多选主操作区直达批量更新、`HeldBackDialog` 列出批量更新留下的需确认技能并逐个走 `handleRefreshSkill`（保留跳过已微调汇总提示） |
| `src/views/PresetDetail.tsx` | Preset 专属视图（`/presets/:presetId`）：成员列表展示、搜索、Grid/List 切换、基于 `preset_skill_order` 的拖拽排序（`SortableSkillItem`）、一键移出成员、全局 Agents 覆盖度概览与显式部署弹层入口（`PresetDeployDialog`）；点击单个 Agent 覆盖胶囊仅预选该 Agent，点击头部「部署…」默认空选 Opt-in，关闭时清空预选状态 |
| `src/views/WorkspaceView.tsx`, `workspaceConfigs.ts` | 通用 Agent 工作区视图，通过 `CODING_WORKSPACE_CONFIG` / `LOBSTER_WORKSPACE_CONFIG` 驱动两类 Agent 页面；总览卡片消费 `AppContext.agentDiskCounts`（`ownOnly = true`，与侧边栏同源且不计入共享目录）；详情页拆分自身技能与 `shared_from` 外部共享只读技能（虚线卡片、不计入统计/多选/批量操作，点击跳转所属 Agent），头部展示 `also_reads` 目录胶囊并提供来源筛选；已纳管且 `in_sync` 的卡片省略状态胶囊并将操作浮于标题右侧 hover 显现，托管技能移除图标改用 `Unlink`（中性 hover）以区分本地删除；点击已纳管技能复用统一 `SkillDetailPanel`（含本地差异横幅与 Diff），点击未纳管技能打开轻量 `DetailSheet` 并支持一键导入中央库 |
| `src/views/InstallSkills.tsx` | 市场浏览（skills.sh）、Git URL / 本地目录 / 压缩包安装流程；Git 安装页展示已安装历史仓库胶囊（`installedRepos`）一键预览；支持接收 `location.state.gitPreview` 自动切换 Git 标签并拉起预览；Git 预览与本地文件夹批量导入统一通过 `BatchImportDialog`（单列、`FILTER_THRESHOLD = 4`、未安装置顶、Select All 默认跳过已安装项、支持 `initialSelectedPaths`）承接显式可选归组与部署；安装完成 Toast 提供一键「添加到 Agent」入口（批量导入仅在 `deployed_count === 0` 时弹出），市场卡片已安装项支持 `+ Agent` 快捷部署 |
| `src/views/ProjectDetail.tsx` | 项目级工作区与 Linked Workspace 管理（双向对比、导入/导出、启用/禁用）；`PresetBar` 与 `AddSkillsSheet` 共享 `lastUsedExportAgents` 并前置展示可点击目标 Agent 胶囊 |
| `src/views/Backup.tsx` | Git 备份、GitHub Device Flow 授权、快照版本恢复、冲突解决（keep mine / use remote / keep both） |
| `src/views/Settings.tsx` | 中央仓库路径、从旧版 `Skills Manager` 非破坏性迁移卡片、同步模式、Agent 启停/SQLite 统一排序/自定义工具（含 `also_reads` / `read_by` 共享目录只读提示）、网络代理三态模式（沿用系统代理 / 手动代理 / 直连，含实时探测状态、来源徽标、刷新与 PAC 提示）、按技能对象合并开关、自动更新与日志导出 |
| `src/components/Sidebar.tsx`, `src/components/CommandPalette.tsx`, `src/components/Layout.tsx`, `src/lib/platform.ts` | `Layout` 托管 `paletteOpen` 并为滚动容器提供 `data-page` 边界；`Sidebar` 应用名旁提供搜索图标按钮（带 `${MOD_KEY}K` 提示），保持路由导航、互斥 Preset 高亮、基于 SQLite `tool_order` 的 Agent 拖拽排序与共享 `agentDiskCounts` 徽章计数；`CommandPalette` 受控开关、监听 `document`（`Escape` 阻止冒泡以免误关底层弹窗）、支持搜索已装且启用的 Agent（按 `category` 路由至 `/global-workspace/:key` 或 `/lobster-workspace/:key`）、所有 Agent、备份页与按名称命中优先的技能搜索（兼容 `description` 与 Fork `note`），Preset 保持复数 `/presets/:id`；`platform.ts` 导出 `MOD_KEY` |
| `src/components/SkillDetailPanel.tsx`, `src/components/SkillEditorWorkbench.tsx`, `src/components/SkillCodeEditor.tsx`, `src/components/SkillLocalDiffEditor.tsx`, `src/components/DocumentDiffViewer.tsx`, `src/components/SkillSourceDiffViewer.tsx`, `src/components/SkillMergeReview.tsx`, `src/components/SkillNoteEditor.tsx`, `src/components/DetailSheet.tsx`, `src/hooks/useSkillDetailActions.tsx`, `src/lib/cmTheme.ts`, `src/lib/localSkillStatus.ts` | 统一技能详情四段式侧栏（全局 Agents 真实部署开关、Presets 纯编组多选含快捷新建、项目工作区、来源与路径）、工作区本地差异叠加与本机单行备注编辑器（`SkillNoteEditor`，通过 `useSkillDetailActions.handleSaveNote` 统一覆盖 `MySkills`、`PresetDetail`、`WorkspaceView`，紧随 `customizedBadge` 与标签下方并附本机保存提示）；`DetailSheet` 支持 `fullWidth`、`compactHeader`（48px 单行工作栏）与 `flushBody`（无缝画布）并在 Merge Review apply 期间锁定关闭入口；`SkillEditorWorkbench` 承接编辑态全部局部状态与 IDE 布局（紧凑工作栏、220px 可折叠文件栏与快捷新建、无缝源码/分屏画布、150ms 防抖 + `useDeferredValue` + `React.memo` 预览、极简状态栏、外部修改冲突条、切文件/退出/关闭未保存拦截与非可编辑提示），`SkillDetailPanel` 仅保留 `editingFilePath` 与 `editorDirty` 并通过 `React.lazy` + `Suspense` 按需加载工作台、本地 Diff 编辑器和 Merge Review；`SkillCodeEditor` 以 `lastEmittedValueRef` 避免按键回流 `toString`，支持 `seamless` 与去重 `onCursorChange`；`SkillLocalDiffEditor` 同样避免按键回流；`cmTheme.ts` 统一亮/暗双主题语法高亮与编辑主题（`--cm-syntax-*` / `--cm-diff-*`）；`DocumentDiffViewer` 为 `@codemirror/merge` 只读虚拟化 Unified/Split Diff（行号、Myers、词级 inline、未改动折叠与中文短语本地化、预算保护），单滚动容器 `.cm-doc-diff-surface` 统一承担垂直滚动以保证 Split 左右严格的同滚与行对齐，支持可选 `leftLabel`/`rightLabel` 28px 双列身份头，并支持受控 `layout`；`SkillSourceDiffViewer` 支持受控 `layout`（外部控制时不再渲染第二行工具栏）、透传列头标签，并在文本文件卡片头提供独立的「编辑」按钮直达 `SkillEditorWorkbench`（外层 `div` + 左侧折叠 `<button aria-expanded>` + 右侧编辑按钮，避免非法嵌套）；`SkillLocalDiffEditor` Split 模式同样渲染 28px 原始基线/当前本地双列头且仅由外层 `.cm-mergeView` 负责垂直滚动；Diff 标签自动全宽、默认收起右侧属性栏，顶栏与 `SegmentedTabs` 同行右侧提供合并/并排分段切换与带文字的显示/隐藏信息按钮；`SkillMergeReview` 支撑已微调 `git`/`skillssh` 技能的 Hunk 级三方合并审查与单文件手动编辑；Phase 3 将 Merge Review 与 Local Diff 统一为无缝 1px 分割工作台（Merge Review 复用 `DetailSheet` 紧凑工作栏与 `flushBody`、250px 文件树、手动编辑无缝，源码/分屏切换复用同一 `SkillCodeEditor` 实例不丢撤销历史与光标）；共享更新/重链/标签/备注/删除操作 hook 与本地同步状态徽章映射 |
| `src/components/BatchImportDialog.tsx`, `src/components/NewRepoSkillsNotice.tsx`, `src/components/DeployInstalledDialog.tsx`, `BatchPresetDialog.tsx`, `BatchSyncAgentDialog.tsx`, `SkillGroupHeader.tsx`, `PresetPicker.tsx`, `PresetBar.tsx`, `PresetMenu.tsx`, `src/hooks/usePresetMembership.ts`, `src/lib/presetStatus.ts`, `src/lib/presetOverlap.ts`, `src/lib/gitPreview.ts`, `src/lib/sharedFolders.ts`, `src/lib/lastAgents.ts`, `src/lib/deployMissing.ts`, `AddSkillsSheet.tsx`, `AddSkillsToPresetSheet.tsx`, `PresetDeployDialog.tsx`, `SortableSkillItem.tsx` | 统一成组导入预览/策展弹窗（支持 `initialSelectedPaths`、复用 `previewSelections`、单列与阈值 4 搜索）、仓库新增技能通知条、装完即添加到 Agent 弹窗（`DeployInstalledDialog`，封装 `deployOnly` `BatchSyncAgentDialog` 并以 `skills-master.lastAgents` 记住上次所选 Agent）、三态批量 Preset 归属管理、双模式（部署/卸载，可选 `deployOnly`）批量 Agent 弹窗、组头操作栏、`PresetBar` / `PresetMenu`（复用 `usePresetMembership` 与默认 `logical-skill` 逻辑计数，点击弹出显式「添加 / 添加剩余 / 移除」菜单防误触，完整保留 `planProtectedPresetUndeploy` 重叠保护与 `confirmRemove`）、重叠 Preset 卸载保护纯函数与 Toast 汇总、Git 预览勾选/历史仓库辅助、共享目录读者显示名聚合、按来源分组勾选抽屉与显式部署/卸载弹层；`PresetDeployDialog` 支持 `initialToolKey` 按入口只预选对应已启用 Agent（未传入/无效键为空选 Opt-in），内部挂载键绑定 `preset.id` + `initialToolKey` |
| `src/components/AgentDots.tsx`, `src/lib/agentDots.ts`, `src/hooks/usePopover.ts`, `src/hooks/useSessionState.ts`, `src/components/FilterMenu.tsx`, `src/components/HeldBackDialog.tsx`, `src/components/AgentToggleSection.tsx` | 卡片 Agent 点阵统一取代旧 `SyncDots` / `ProjectAgentDots`（辅助拆至 `src/lib/agentDots.ts`），弹窗依赖 `usePopover`（`[data-page]` 视口翻转、抽屉回退 `document.body`、`IS_MACOS` 28px 顶栏留空、`covered` 让权与 `Escape` 防冒泡）；`useSessionState` 提供运行期筛选记忆与 `forgetSessionState`；`FilterMenu` 统一收拢 Channel 与 Source 筛选项（取代旧 `ChannelPills` / `SourcePicker`）；`HeldBackDialog` 展示 `batch_update_skills` 返回的 `held_back_ids` 逐个确认更新 |
| `src/lib/tauri.ts`, `src/lib/proxyConfig.ts` | 前端到 Rust IPC 命令的类型化 `invoke` 包装与 DTO 定义；代理三态切换计划、URL 校验与状态展示纯函数 |
| `src/i18n/index.ts`, `*.json` | 多语言初始化与语言回退（`en.json` 为基准，`zh.json` 必须全键对齐） |

## 2. Rust IPC 命令层（`src-tauri/src/commands/`）

| 文件 | 职责说明 |
|---|---|
| `skills.rs`, `new_repo_skills.rs` | 技能查询（`ManagedSkillDto` 附带 `note` 与派生 `customized` / `has_baseline`）、文档/文件/Source Diff 与 `get_skill_local_diff` / `reset_skill_to_baseline`、文件读写与外部打开、三方合并审查 IPC（`prepare_skill_update_merge` 带可取消 request id、`cancel_skill_update_merge` 同时取消准备/清理 plan token、`apply_skill_update_merge`）、本地/Git/skills.sh 安装与基线挂钩、`preview_local_batch_import` / `confirm_local_batch_import` / `confirm_git_install` 显式策展、`batch_update_skills` 跳过已微调技能（`skipped_customized`）、更新检查（`PrefetchedRemote` 携带 `SubtreeComparison`）、仓库新增技能通知与忽略（`get_new_repo_skills` / `dismiss_new_repo_skills`，`note_before_update` 网络比对在 `RepoLock` 外执行）、本机备注写入（`set_skill_note`，删除技能时同步清理）与标签 CRUD（含 `batch_edit_skill_tags`） |
| `sync.rs` | 单个技能显式同步/取消同步至工具（不再回写 `active_scenario` 的 `scenario_skill_tools`）；保留 legacy per-tool 开关查询/设置命令兼容 |
| `presets.rs` | Preset CRUD、排序、成员增删（含 `set_preset_skills_batch`）、应用预设至默认/Coding Agents |
| `projects.rs` | 项目与 Linked Workspace 注册、扫描、技能导出/导入、切换与删除 |
| `tools.rs` | 工具状态查询（含只读 `also_reads` 与 `read_by`）、启停（开启仅更新 `disabled_tools` 零写盘，停用释放已部署目标）、排序、自定义路径覆盖（仅迁移该工具原有 `skill_targets`）、自定义工具增删与图标设置 |
| `agent_workspace.rs` | 全局工作区本地未纳管技能的读取（支持 `own_only` 跳过共享目录扫描，`shared_from` 标记外部只读技能）、导入中央库、更新与删除 |
| `scan.rs` | 扫描本机各 Agent 目录发现技能并批量导入 |
| `browse.rs` | skills.sh 排行榜与搜索接口代理 |
| `git_backup.rs` | Git 备份初始化、远端配置、GitHub Device Flow、提交/拉取/推送/快照恢复/冲突解决 |
| `settings.rs` | 通用设置读写、`get_proxy_status` 代理模式/系统探测状态查询、中央库路径变更、旧版 `Skills Manager` 探测与快照迁移（`detect_legacy_skills_manager`、`migrate_from_legacy_skills_manager`）、应用更新检查、诊断信息与日志 ZIP 导出、退出/重启/隐藏托盘 |

## 3. Rust 共享核心层（`src-tauri/src/core/`）

| 模块 | 职责说明 |
|---|---|
| `app_state.rs` | 启动初始化入口（GUI / CLI）、`rebase_db_paths` / `repoint_symlinks`、`repoint_after_move`、旧版导入收尾、元数据为空时的库完整性保护；GUI 启动仅清理悬空 `active_scenario` 并对齐 `sync_mode`，不隐式部署 |
| `central_repo.rs` | `repo-config.json` 读写、中央库与旧版库路径解析、跨启动迁移/旧版导入暂存标记、测试 override 隔离 |
| `legacy_migration.rs` | 旧版 `Skills Manager` 探测、基于 `VACUUM INTO` 的只读在线快照、文件树与 `.secret.key` 复制、OS Keychain 凭据迁移与受控重启准备 |
| `skill_store.rs`, `migrations.rs` | SQLite 持久化封装（5s `busy_timeout`、WAL、外键）与 Schema 迁移（`LATEST_VERSION = 10`），含 `skill_notes` 本机备注读写（`get_notes_map` / `get_note_for_skill` / `normalize_note` / `set_note_for_skill`）、`SENSITIVE_KEYS` AES-256-GCM 加密，`proxy_config()` 统一推导 `system`/`manual`/`direct` 与兼容旧版缺省值 |
| `proxy.rs` | 网络代理单一事实源：`ProxyMode`/`ProxyConfig`/`SystemProxySnapshot`/`ProxySource`/`ProxyStatus`，动态探测（环境变量 → Windows 注册表 / macOS `scutil` / Linux `gsettings`）及 `reqwest` / 系统 `git` 注入适配 |
| `sync_metadata.rs` | `.skills-manager/` 文件元数据读写（`schema.json`、`skills/`、`scenarios/`）及启动 `reindex_from_metadata` |
| `sync_engine.rs` | 文件系统级部署（Symlink/Junction/Copy）、`ensure_dst_not_inside_src`、`TargetState` 识别与 `ReplacePolicy` 保护 |
| `scenario_service.rs` | Preset/Scenario 级显式部署编排、共享目录引用计数保护、`cleanup_dangling_active_scenario` 与启动 `sync_mode` 对齐转换（GUI 启动与工具变更路径已解除对 `active_scenario` 隐式写盘依赖） |
| `tool_adapters.rs`, `tool_service.rs` | 50+ 内置 Agent 适配器定义（含 OpenCode `additional_scan_dirs: [".agents/skills"]` 与 `also_reads()` 去重解析）、`ToolCategory`（`Coding`/`Lobster`）、只读 `compute_read_by`、自定义工具与历史 key 迁移 |
| `installer.rs`, `skill_metadata.rs`, `content_hash.rs` | 本地与压缩包提取、安全解压、`SKILL.md`/`skill.md` Frontmatter 解析与校验（`validate_frontmatter`）、目录内容哈希与行尾折叠比对 |
| `baseline.rs`, `skill_editor.rs`, `skill_merge.rs` | 纯本机基线快照、安全内置编辑与 `git`/`skillssh` 三方合并引擎；合并流包含 Unix `0700` 临时目录、request id 准备取消、`merge-file` 超时/取消、完整本地树及 symlink/junction 保留、全树指纹和来源身份 stale 校验、apply/cancel 状态守卫、文件/目录冲突拒绝，以及目录/基线/SQLite/copy targets/`.skills-manager/` 的提交后回滚 |
| `git_backup.rs`, `auto_backup.rs`, `core/merge/` | 统一系统 `git` 备份（保存 `ProxyConfig` 并在每次联网命令动态注入 `-c`/子进程环境、设备身份、300s 联网超时控制）、防抖自动备份（120s quiet）、基于本地 `git2` 的对象级三方技能合并引擎（已移除 `git2_engine.rs`）；保留 `.skills-manager/` 与 `refs/skills-manager/*` 兼容协议 |
| `repo_lock.rs`, `git_command.rs`, `git_credentials.rs`, `git_fetcher.rs` | 中央库并发锁（`.skills-master.lock`）、`git` 路径发现（`PATH` 优先 + 平台常见安装目录兜底）与隐藏 Windows 控制台 / AppImage `LD_LIBRARY_PATH` 清理的启动器、OS Keychain（`skills-master-git-backup`）+ `git-askpass.sh` 凭据注入、系统 `git` 缓存拉取（联网命令前置 `-c` 动态代理注入、中央库私有 `cache/` 路径守卫下的 `--local` 历史代理清理）与纯本地 `git2` 树读取 |
| `file_watcher.rs`, `skill_auto_updater.rs`, `cli_bridge.rs` | 带有自写静音窗口（1200ms）的文件监听器、后台自动更新检查器（`apply` 阶段自动跳过 `is_skill_customized` 技能）、CLI 桥接二进制发布器（`skills-master-cli`） |

## 4. CLI 入口（`src-tauri/src/bin/skills-master-cli.rs`）

- 顶层子命令：`repo`、`agents`（别名 `tools`，`list` 含只读 `also_reads` / `read_by` 字段）、`skills`（含 `diff <ref>`、`reset <ref> [--file <path>] --yes`、`update --force`、`note <ref> [text] [--dry-run]`、`check` 的 `new_in_repo`、`list`/`show` 的 `children`（多 Skill bundle 嵌套子技能，参与 `--query` 匹配）与 `customized` / `has_baseline` 字段，以及 `show` 的 `note` 字段）、`presets`（别名 `scenarios`）、`git`、`projects`。
- 全局选项：`--json`（机器可读输出与结构化错误码如 `TARGET_CONFLICT`）、`--skills-root <path>`（隔离操作外部仓库，状态存于 `~/.skills-master/external/<name>-<hash>/`）。

## 5. 发布与治理脚本（`scripts/`）

- `check-ui-spec.mjs`、`check-i18n.mjs`、`check-version.mjs`：由 `npm run lint` 执行；`check-version.mjs` 同时作为 `npm run release:check -- --tag vX.Y.Z` 在 `.github/workflows/release.yml` 中阻断包名、5 文件版本、tag 或双语 CHANGELOG 不一致的发布。
- `prepare-release.mjs`：同步更新 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 与双语 `CHANGELOG*.md` 占位条目。
- `run-rust-cli.mjs`：本地编译并执行/安装 `skills-master-cli`。
