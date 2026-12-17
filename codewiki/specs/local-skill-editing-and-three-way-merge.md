# Spec: 技能本地编辑微调与上游三方合并同步

> **状态**：`approved`（设计已全部收口，待创建 `feat/local-skill-editing-and-baselines` 短分支开始 Phase 1 实施）
>
> **关联文档**：领域词汇 `CONTEXT.md` · 架构总览 `codewiki/architecture.md` · 模块映射 `codewiki/modules.md` · 数据与同步流 `codewiki/data-and-sync-flows.md` · 决策日志 `codewiki/fork-decisions.md`（落地时追加 `[Fork-016]`） · 工程与远端规范 `AGENTS.md`
>
> **目标分支策略**：按两阶段独立可合入短分支推进：
> - **Phase 1（`feat/local-skill-editing-and-baselines`）**：本机基线快照（含首次编辑前自动锚定）+ CodeMirror 6 内置编辑器 + `@codemirror/merge` 可编辑交互式「我的改动」Diff/还原 + 辅助文件管理 + 自动更新/批量更新/CLI 防覆盖守卫；
> - **Phase 2（`feat/skill-three-way-merge`）**：`git`/`skillssh` 上游三方合并引擎 + 桌面端 Merge Review Hunk 级交互。
>
> **已授权依赖变更**：
> 1. 前端新增 **CodeMirror 6** 轻量按需组合（`@codemirror/state`、`@codemirror/view`、`@codemirror/commands`、`@codemirror/language`、`@codemirror/search`、`@codemirror/lang-markdown`、`@codemirror/merge`）；
> 2. Rust 后端**零新增外部 crate**，Phase 2 三方文本合并复用本地 `git2`（`default-features = false`）或已封装的系统 `git`（`git_command()` 的 `git merge-file --diff3 -p`）。
>
> **协议与 CodeWiki 硬约束**：严格遵守 `[Fork-009]`（不递增 SQLite `LATEST_VERSION = 9`、`SCHEMA_VERSION = 1`、`MERGE_PROTOCOL_VERSION = 2`，不改动 `.skills-manager/` 元数据字段）；合入前同步更新 `codewiki/modules.md`、`codewiki/data-and-sync-flows.md` 与 `codewiki/fork-decisions.md`（`CONTEXT.md` 已同步新增 `Baseline`、`Customized`、`Merge Review`）。

---

## Problem Statement

当前 **Skills Master** 对来自上游（Git、`skills.sh`、本地目录等）的技能仅支持只读浏览与整目录替换式更新，存在三个核心体验断层：

1. **无法在应用内直接微调技能**：上游热门技能往往需要结合个人工作流微调 Prompt 或补充个人参考文档；目前用户只能在外部手动找到文件修改，缺少应用内编辑、实时预览与辅助文件管理。
2. **上游更新会覆盖本地微调**：`update_git_skill_internal` 采用二方整目录替换（仅有 `Local` 与 `Upstream`，缺少共同祖先 `Base`），无法区分某处差异是“用户本地改动”还是“上游删除/改写”，导致本地定制容易在更新时丢失或被迫放弃上游更新。
3. **缺少直观可编辑的差异对比与安全更新机制**：现有 `SkillSourceDiffViewer` / `DocumentDiffViewer` 仅支持只读对比，不支持逐块（Hunk）还原、就地修改或三方合并；同时后台 `skill_auto_updater`、前端批量更新 `batch_update_skills` 与 CLI `skills update` 无法识别“已微调”技能，存在静默覆盖风险。

---

## Solution

以 **纯本机双版本快照（`Baseline` + `Local`）+ 交互式编辑/对比 + 文件级三方合并（`Base / Local / Upstream`）** 为核心，为桌面端与 CLI 提供完整的“编辑微调 → 差异追踪与一键还原 → 上游可控合并”闭环：

1. **纯本机基线快照（`Baseline`）与双版本一键还原**：
   - 安装或完成上游同步时，将干净上游快照写入 `<base_dir>/baselines/<skill_id>/` 并同步写出 `<base_dir>/baselines/<skill_id>.hash`（不进入 `skills/.git` 备份库，随 `central_repo` 搬迁自动跟随）。
   - **存量/无基线技能首次编辑自动锚定**：当 `baselines/<skill_id>/` 缺失且用户在应用内首次执行编辑/新建/删除文件时，先将编辑前当前目录原子快照为 `Baseline` 再写入改动，确保任何已有技能一经修改即可对比并一键还原。
   - **跨设备无基线降级**：跨设备从 Git 备份恢复后若本机尚无 `baselines/<skill_id>/` 且尚未编辑，自动降级为现有二方对比与 `held_back_removals` 保护逻辑；下一次更新/重装或首次编辑时自动建立基线。
   - **两份实体精确还原模型**：同时维护 `Baseline`（基础版本，只读基准）与 `Local`（改动版本，当前生效并同步给 Agent），支持单 Hunk 还原、单文件还原与二次确认后的「一键全量还原到基础版本」，不引入第三份暂存槽。
2. **CodeMirror 6 内置编辑 + `@codemirror/merge` 可编辑 Diff + 外部编辑共存**：
   - 扩展 `DetailSheet` 支持 `fullWidth?: boolean`（收起右侧 `aside` 并解除既有 `max-w-[760px]` 限制）。
   - 内置 CodeMirror 6 支持编辑技能目录下全部文本文件（二进制或 >1 MB 文件只读并引导外部打开）以及新建/删除辅助文本文件（保护 `SKILL.md` / `skill.md` 不可删），支持「纯源码 / 左编右预览」切换，并保真 Windows `CRLF` / `LF` 换行符。
   - **双源 Diff Tab 并存**：`is_customized === true` 时在 `SegmentedTabs` 出现独立的 **「我的改动（Base → Local）」** Tab，由官方 `@codemirror/merge` 驱动（Unified / Split 一键切换、词级行内高亮、单 Hunk 一键还原、就地直接编辑与 `Cmd/Ctrl+S` 保存、单文件/全量还原）；既有 **「上游差异（Local → Upstream）」** Tab 保持不变。
   - **零配置外部编辑协同**：新增 `open_skill_file_externally` 用系统默认程序打开当前文件，保留 `reveal_skill_folder`；监听 `app-files-changed` 在无未保存改动时静默刷新，有未保存改动且磁盘哈希变化时顶部提示「重新加载 / 以当前内容覆盖」。
3. **原子化 Merge Review（Phase 2，仅 `git` / `skillssh`）**：
   - 仅 `git` / `skillssh` 技能且存在 `Baseline` 时走三方合并；`local` / `import` 技能仅纳入 Phase 1 编辑与还原（其 `local_source_status` 在存在基线时改为拿 `Baseline` 对比源目录，避免本地编辑误报更新）。
   - 手动点击更新时，即使 0 冲突可自动合并也进入 Merge Review 预览确认（0 冲突时「应用更新」直接可用）；支持 Unified（默认）/ Split 切换、Hunk 级「保留本地 / 采用上游 / 两者保留」快捷操作、以及单文件内嵌 CodeMirror 手动微调。
   - 全部决议在内存态维护，临时上游目录带统一前缀 `skills-master-merge-`（取消即删 + 启动清扫），提交时校验 `plan_token`（绑定 `local_hash` + `upstream_revision`），冲突清零后一次性原子替换并推进 `Baseline`。
4. **全路径防覆盖守卫与 CLI 契约**：
   - 后台 `skill_auto_updater`、前端批量更新 `batch_update_skills` 与 CLI `skills update`（未传 `--force`）对已微调技能一律跳过覆写；
   - Phase 1 独立上线期间，详情页手动点「更新」已微调技能时弹出二次确认框（提示将覆盖并重置基线，提供快捷跳转「我的改动」）；Phase 2 上线后升级为直接进入 Merge Review。

---

## Implementation Decisions & Contracts

### 1. Rust 共享核心（`src-tauri/src/core/`）

#### 1.1 `core/baseline.rs`（Phase 1）
- 目录与缓存：`<base_dir>/baselines/<skill_id>/` 与 `<base_dir>/baselines/<skill_id>.hash`（存储精确字节哈希 + EOL 折叠哈希）。
- 核心函数：
  - `baseline_dir(skill_id)` / `baseline_hash_path(skill_id)` / `has_baseline(skill_id) -> bool`
  - `write_baseline_from_dir(skill_id, src_dir) -> Result<()>`（临时目录原子替换 + 写 `.hash`）
  - `ensure_baseline_before_edit(skill_id, central_dir) -> Result<bool>`（首次编辑前若缺失基线则原子快照当前目录）
  - `remove_baseline(skill_id) -> Result<()>`
  - `is_skill_customized(skill_id, central_dir) -> bool`（读取 `.hash` + 复用 `content_hash::hash_directory_reusing` 内存 stamp 缓存 + 字节不同时以 `hash_directory_eol_insensitive` 决胜）
  - `compute_local_diff(skill_id, central_dir) -> Result<LocalDiffSummary>`（对比 `Base` 与 `Local`，复用 `SkillSourceDiffEntryDto`）
  - `reset_skill_to_baseline(store, skill_id, relative_path: Option<&str>) -> Result<()>`（单文件或复用 `staged_path_for` / `swap_skill_directory` 整目录还原，更新 `content_hash`、调用 `file_watcher::mute_self_writes` 与 `resync_copy_targets`）
- 生命周期挂钩：
  - 安装成功写入基线：`confirm_git_install`、`install_git`、`install_from_skillssh`、`install_local`、`confirm_local_batch_import_internal`、`install_site_skill_dir`。
  - 常规更新/重装/本地重导入成功刷新基线：`apply_git_skill_update`、`reimport_local_skill_internal`。
  - 删除清理基线：`delete_managed_skills_by_ids`。
  - `local_source_status` 修正：存在基线时拿基线目录哈希/EOL 折叠哈希对比 `source_path`。

#### 1.2 `core/skill_editor.rs`（Phase 1）
- 安全硬边界：
  - 经 `path_guard::is_path_safe` 校验相对路径在技能根目录内，禁止 `..`、绝对路径与符号链接穿越；
  - 复用现有二进制嗅探（含 NUL 或非合法 UTF-8 拒绝编辑），单文件体积上限 **1 MB**（`MAX_EDITABLE_BYTES = 1024 * 1024`）；
  - 禁止删除技能根目录下生效的 `SKILL.md` / `skill.md`（大小写不敏感校验）；
  - 新建文件路径校验符合 `skill_metadata::is_portable_dir_name` 同级跨平台文件名规范（含 Windows 保留字符与设备名）。
- 换行符保真：`read_skill_file_for_edit` 返回 `{ content, file_hash, line_ending: "lf" | "crlf", editable, reason }`；`write_skill_file` 按原文件 `line_ending` 写回（新建文件默认 `lf`）。
- 并发修改检测：`write_skill_file` 校验当前磁盘哈希与 `expected_hash`，不一致且 `!force` 时返回结构化 `ConflictExternalModified` 错误。
- 写盘闭环：先调 `ensure_baseline_before_edit` → 同目录 `.tmp` 原子写入并 `rename` → 若为 `SKILL.md` / `skill.md` 做轻量 YAML Frontmatter 校验（语法异常返回 `frontmatter_warning`，合法且 `description` 变化时更新 SQLite 与 `.skills-manager/`，严格锁定目录名与 `id` 不变）→ 激活 `file_watcher::mute_self_writes` → 更新 `content_hash` → 调用 `resync_copy_targets`。
- 外部打开：`open_skill_file_externally(store, skill_id, relative_path)` 经 `path_guard` 校验后交由系统默认关联程序打开。

#### 1.3 更新守卫（Phase 1）
- `skill_auto_updater.rs::run_round_blocking`：`apply == true` 且 `is_skill_customized == true` 时跳过自动应用，保留 `update_status = "update_available"` 并触发托盘/事件提示。
- `commands/skills.rs::batch_update_skills`：对 `is_skill_customized == true` 的技能跳过覆写，在 `BatchUpdateSkillsResult` 中新增 `skipped_customized: Vec<String>`（前端在汇总 Toast 中明示）。

#### 1.4 `core/skill_merge.rs`（Phase 2，仅 `git` / `skillssh`）
- 8 类文件状态矩阵：`upstream_only`、`local_only`、`local_added`、`upstream_deleted`、`auto_merged`、`text_conflict`、`modify_delete_conflict`、`binary_conflict`。
- diff3 合并引擎：Phase 2 开始前核实 `git2 0.19`（`default-features = false`）独立 `merge_file` 签名；若未暴露独立自由函数，则直接复用已封装的 `git_command()` 执行 `git merge-file --diff3 -p`（零新增 crate）。
- 临时目录与令牌：临时上游目录统一落于 `std::env::temp_dir()` 下带 `skills-master-merge-` 前缀；提供 `prepare_skill_update_merge`、`cancel_skill_update_merge`、`apply_skill_update_merge`，并在 `lib.rs` 启动后台任务中清扫残留的过期 `skills-master-merge-*` 目录。
- `apply_skill_update_merge`：校验 `plan_token`（绑定 `local_hash` + `upstream_revision`）未过期且所有冲突项均有明确决议 → 同级临时目录构建完整目录 → `RepoLock` 内调用 `swap_skill_directory` 原子替换 → 更新 `baselines/<skill_id>/` 为最新 `Upstream` → 更新 SQLite 与 `.skills-manager/` → 触发 `resync_copy_targets`。

### 2. Tauri IPC 命令增量清单

**Phase 1**：
- `ManagedSkillDto` 新增派生字段：`customized: bool`、`has_baseline: bool`
- `BatchUpdateSkillsResult` 新增字段：`skipped_customized: Vec<String>`
- `read_skill_file_for_edit(skill_id, relative_path) -> EditableSkillFileDto`
- `write_skill_file(skill_id, relative_path, content, expected_hash, force) -> WriteSkillFileResultDto`
- `create_skill_file(skill_id, relative_path, initial_content) -> WriteSkillFileResultDto`
- `delete_skill_file(skill_id, relative_path) -> ()`
- `open_skill_file_externally(skill_id, relative_path) -> ()`
- `get_skill_local_diff(skill_id) -> LocalDiffDto`
- `reset_skill_to_baseline(skill_id, relative_path?) -> ManagedSkillDto`

**Phase 2**：
- `prepare_skill_update_merge(skill_id) -> MergePlanDto`
- `cancel_skill_update_merge(plan_token) -> ()`
- `apply_skill_update_merge(skill_id, plan_token, resolutions) -> ApplyMergeResultDto`

### 3. 前端组件与交互契约（`src/`）

**Phase 1**：
- `DetailSheet.tsx`：新增 `fullWidth?: boolean`（解除 `max-w-[760px]` 并支持内部独立滚动）。
- `SkillCodeEditor.tsx`：封装 CodeMirror 6（亮暗主题适配 `ThemeContext` + `text_size`、行号、当前行高亮、撤销/重做、`Cmd/Ctrl+F` 搜索、Markdown 高亮、`Mod-s` 保存）；样式通过 `src/index.css` 语义 CSS 变量定义，满足 `scripts/check-ui-spec.mjs`。
- `SkillLocalDiffEditor.tsx`：封装 `@codemirror/merge`（`unifiedMergeView` / `MergeView`），支持 Unified / Split 切换、词级高亮、单 Hunk 还原、就地编辑保存、单文件与全量还原。
- `SkillDetailPanel.tsx`：
  - Header `meta` 区展示 `已微调` 徽章；主区工具栏新增「编辑」与「用外部编辑器打开」；
  - 编辑态传 `aside={undefined}` + `fullWidth={true}`，支持「纯源码 / 左编右预览」（右侧复用 `SkillMarkdown`，150ms 防抖）、未保存离开拦截（`ConfirmDialog`）、Frontmatter 告警徽标与外部修改冲突条；
  - `SegmentedTabs`：`is_customized === true` 时显示独立 **「我的改动」** Tab（加载 `SkillLocalDiffEditor`），保留既有 **「上游差异」** Tab；
  - `Files` Tab：顶部新增「+ 新建文件」，辅助文件行支持「编辑」与「删除」（`SKILL.md` / `skill.md` 不显示删除按钮）；
  - Phase 1 手动点「更新」已微调技能时弹二次确认框（附跳转「我的改动」入口）。
- `MySkills.tsx` & `useSkillDetailActions.tsx`：卡片元信息区显示 `已微调` 徽章；库中存在至少 1 个已微调技能时在筛选栏条件显现「已微调」过滤芯片；批量更新 Toast 展示 `skipped_customized`。
- `src/i18n/{en,zh}.json`（及其他 locale 占位校验通过）：补齐全部新增文案键。

**Phase 2**：
- `SkillMergeReview.tsx`：铺满 `DetailSheet`（`aside={undefined}` + `fullWidth={true}`），左侧按状态分组文件树（`存在冲突` / `可自动合并` / `仅上游更新` / `本地新增`），右侧支持 Unified（默认）/ Split 切换、Hunk 级「保留本地 / 采用上游 / 两者保留」快捷操作、单文件内嵌 CodeMirror 手动微调、以及底部冲突清零提交栏（0 冲突时直接亮起「应用更新」）。

### 4. `skills-master-cli` 契约（Phase 1）

- `skills list` / `skills status`：表格与 `--json` 增量追加 `customized: bool` 与 `has_baseline: bool`。
- `skills diff <ref>`：输出 `Base → Local` 标准 unified diff。
- `skills reset <ref> [--file <path>] [--yes]`：还原上游基准。
- `skills update [ref] [--all] [--force]`：未传 `--force` 遇已微调技能时安全跳过并提示；单技能跳过返回非零退出码，`--all` 跳过并汇总于 `skipped_customized`（不阻断其他技能）。

---

## Complete Implementation Plan（完整实施方案）

### 数据与状态流总览

```mermaid
flowchart LR
  subgraph Disk["本机存储 (~/.skills-master)"]
    BASE["baselines/<skill_id>/\n+ <skill_id>.hash\n(纯本机只读基准)"]
    LOCAL["skills/<dir>/\n(当前生效版本, 入 Git 备份)"]
    META["skills/.skills-manager/\n(元数据, 零协议变更)"]
  end

  subgraph Core["Rust Shared Core (app_lib)"]
    BL["core/baseline.rs\n(快照/哈希缓存/差异/还原)"]
    ED["core/skill_editor.rs\n(路径守卫/CRLF保真/并发校验)"]
    MG["core/skill_merge.rs\n(Phase 2: diff3 三方合并)"]
    AU["skill_auto_updater.rs\n& batch_update_skills\n(已微调跳过守卫)"]
  end

  subgraph Surface["双端入口"]
    GUI["Desktop GUI\nCodeMirror 6 + @codemirror/merge\n+ SkillMergeReview"]
    CLI["skills-master-cli\nlist/status/diff/reset/update"]
  end

  GUI --> ED & BL & MG
  CLI --> BL
  ED -->|首次编辑前自动锚定| BASE
  ED -->|原子写入 + mute_self_writes + resync_copy_targets| LOCAL
  ED -->|合法 description 变更| META
  BL <-->|Base vs Local| BASE & LOCAL
  MG -->|只读三方计算| BASE & LOCAL
  MG -->|冲突清零原子替换| LOCAL & BASE
  AU -->|is_skill_customized == true 跳过| BL
```

---

### Phase 1 详细实施步骤（分支：`feat/local-skill-editing-and-baselines`）

#### Step 1.1 — 新建 `src-tauri/src/core/baseline.rs` 并接入 `core/mod.rs`
- **路径与缓存函数**：
  - `baselines_dir() -> PathBuf`（`central_repo::base_dir().join("baselines")`）
  - `baseline_dir(skill_id: &str) -> PathBuf`（`baselines_dir().join(skill_id)`）
  - `baseline_hash_path(skill_id: &str) -> PathBuf`（`baselines_dir().join(format!("{skill_id}.hash"))`）
  - `has_baseline(skill_id: &str) -> bool`（检查 `baseline_dir(skill_id).is_dir()`）
- **基线快照写入与清理**：
  - `write_baseline_from_dir(skill_id: &str, src_dir: &Path) -> Result<()>`：在 `baselines_dir()` 下建临时目录拷贝 `src_dir` 内容（跳过 `.git`/ignored 文件），原子替换至 `baseline_dir(skill_id)`；同步计算精确字节哈希与 `hash_directory_eol_insensitive` 写入 `<skill_id>.hash`（JSON 格式：`{ exact_hash, eol_hash }`）。
  - `ensure_baseline_before_edit(skill_id: &str, central_dir: &Path) -> Result<bool>`：若 `has_baseline(skill_id)` 为 `false`，先调用 `write_baseline_from_dir(skill_id, central_dir)` 并返回 `Ok(true)`；已存在直接返回 `Ok(false)`。
  - `remove_baseline(skill_id: &str) -> Result<()>`：删除 `baseline_dir(skill_id)` 与 `baseline_hash_path(skill_id)`（不存在则无错返回）。
- **高性能 `Customized` 判定**：
  - 维护进程内轻量 `Mutex<HashMap<PathBuf, (String, String)>>` 缓存 `(stamp, hash)`，调用 `content_hash::hash_directory_reusing(central_dir, cached)` 获取 `Local` 精确哈希；
  - 读取 `baseline_hash_path(skill_id)`（缺失时回退实时计算并补写 `.hash`）；
  - 若 `local_exact == base.exact_hash` 返回 `false`；若不等，再用 `content_hash::hash_directory_eol_insensitive(central_dir)` 与 `base.eol_hash` 决胜，消除纯 CRLF/LF 差异误报。
- **本地差异与还原**：
  - `compute_local_diff(skill_id: &str, central_dir: &Path) -> Result<LocalDiffSummary>`：对比 `Base` 与 `Local`，输出 `has_baseline`、`is_customized`、`entries: Vec<SkillSourceDiffEntryDto>`、`truncated: bool`（复用现有 `build_source_diff_entries` 逻辑，提取为共享辅助函数）。
  - `reset_skill_to_baseline(store: &SkillStore, skill_id: &str, relative_path: Option<&str>) -> Result<()>`：
    - `Some(rel)`：经 `path_guard::is_path_safe` 校验，若 `Base` 存在该文件则原子拷回 `Local`，若 `Base` 无该文件（本地新增）则删除 `Local` 对应文件并清理空父目录；
    - `None`：用 `staged_path_for` 从 `Base` 复制构建暂存目录，经 `swap_skill_directory` 原子替换 `Local`；
    - 两者完成后统一重算 `content_hash`、更新 SQLite（及 `description` 若 `SKILL.md` 变化）与 `.skills-manager/`、调用 `file_watcher::mute_self_writes`、调用 `resync_copy_targets`。

#### Step 1.2 — 新建 `src-tauri/src/core/skill_editor.rs`
- **常量与 DTO**：
  - `MAX_EDITABLE_BYTES: u64 = 1024 * 1024`（1 MB）；
  - `LineEnding { Lf, Crlf }`；
  - `EditableSkillFileDto { relative_path, content, file_hash, line_ending, editable, reason }`；
  - `WriteSkillFileResultDto { relative_path, file_hash, frontmatter_warning, skill: ManagedSkillDto }`。
- **核心操作**：
  - `read_skill_file_for_edit(store, skill_id, relative_path)`：路径安全校验 → 体积与二进制检查（复用 NUL/UTF-8 嗅探）→ 计算 SHA-256 `file_hash` → 检测原文件换行符（存在 `\r\n` 记 `crlf` 否则 `lf`）→ 返回 LF 规范化文本供 CodeMirror 6 编辑。
  - `write_skill_file(store, skill_id, relative_path, content, expected_hash, force)`：
    - `path_guard::is_path_safe` 校验；
    - 读取当前磁盘文件计算哈希，若与 `expected_hash` 不等且 `!force`，返回 `AppError` 携带稳定错误码 `CONFLICT_EXTERNAL_MODIFIED`；
    - 调用 `baseline::ensure_baseline_before_edit`；
    - 按原 `line_ending` 转换换行符，同目录 `.tmp-<uuid>` 原子写入并 `rename`；
    - 若目标为根级 `SKILL.md` / `skill.md`，调用 `skill_metadata::parse_frontmatter` 校验：YAML 语法错误收集到 `frontmatter_warning`（不阻断保存）；合法且 `description` 变化时更新 SQLite 与 `.skills-manager/`（严禁改目录名与 `id`）；
    - 调用 `file_watcher::mute_self_writes(&central_dir)`、更新 `content_hash`、调用 `resync_copy_targets`。
  - `create_skill_file(store, skill_id, relative_path, initial_content)`：校验每段路径满足 `skill_metadata::is_portable_dir_name`、不越界、不覆盖已有文件 → `ensure_baseline_before_edit` → 创建父目录并原子写入 LF 文本 → `mute_self_writes` + 更新 `content_hash` + `resync_copy_targets`。
  - `delete_skill_file(store, skill_id, relative_path)`：校验路径安全，显式拒绝删除根级 `SKILL.md` / `skill.md`（大小写不敏感匹配）→ `ensure_baseline_before_edit` → 删除文件 → `mute_self_writes` + 更新 `content_hash` + `resync_copy_targets`。
  - `open_skill_file_externally(store, skill_id, relative_path)`：校验路径安全且文件存在后，调用系统默认打开方式（Windows `cmd /C start` / `opener`、macOS `open`、Linux `xdg-open`，遵守 `CREATE_NO_WINDOW`）。

#### Step 1.3 — 接入 `commands/skills.rs`、`skill_auto_updater.rs` 与 `lib.rs`
- **基线生命周期挂钩**：
  - 安装：`confirm_git_install`、`install_git`、`install_from_skillssh`、`install_local`、`confirm_local_batch_import_internal`、`install_site_skill_dir` 入库后调用 `baseline::write_baseline_from_dir`。
  - 更新/重导入：`apply_git_skill_update`、`reimport_local_skill_internal` 成功后刷新基线。
  - 删除：`delete_managed_skills_by_ids` 清理基线。
  - 本地源检查：`local_source_status` 存在基线时改为拿 `baseline_dir(&skill.id)` 的哈希及 `differs_only_by_line_endings(source, &baseline_dir)` 与 `source` 对比。
- **DTO 与防覆盖守卫**：
  - `ManagedSkillDto` 增加 `customized: bool` 与 `has_baseline: bool`（在 `managed_skill_to_dto` 中通过 `baseline` 缓存快速填充）。
  - `BatchUpdateSkillsResult` 增加 `skipped_customized: Vec<String>`；`batch_update_skills` 循环内先判断 `baseline::is_skill_customized`，命中则推入 `skipped_customized` 并 `continue`。
  - `skill_auto_updater.rs::run_round_blocking`：`if apply` 分支前检查 `baseline::is_skill_customized`，命中则跳过 `update_git_skill_internal` 并记入 `held_back` 日志。
- **注册 7 个 Tauri IPC 命令**（`commands/skills.rs` + `lib.rs` `generate_handler!`）：
  `read_skill_file_for_edit`、`write_skill_file`、`create_skill_file`、`delete_skill_file`、`open_skill_file_externally`、`get_skill_local_diff`、`reset_skill_to_baseline`。

#### Step 1.4 — 升级 `src-tauri/src/bin/skills-master-cli.rs`
- `skills list` / `skills status`：表格展示 `customized` 标签，`--json` 增量输出 `customized` 与 `has_baseline`。
- 新增 `skills diff <ref>`：调用 `baseline::compute_local_diff`，以标准 unified diff 格式输出 `Base → Local` 文本改动（支持 `--json`）。
- 新增 `skills reset <ref> [--file <path>] [--yes]`：调用 `baseline::reset_skill_to_baseline` 还原上游基准。
- 扩展 `skills update [ref] [--all] [--force]`：
  - 未传 `--force` 且 `is_skill_customized == true`：单技能模式打印引导提示并返回非零退出码；`--all` 模式跳过该技能并汇总在 `skipped_customized`（`--json` 同步输出），不阻断其他未微调技能；
  - 传入 `--force` 时执行更新并自动刷新基线。
- 同步更新 `skills/manage-skills/SKILL.md` 记录新子命令与 `--force` 用法。

#### Step 1.5 — 前端依赖安装与组件实现（`package.json`、`src/`）
- 安装依赖：
  ```bash
  npm install @codemirror/state @codemirror/view @codemirror/commands @codemirror/language @codemirror/search @codemirror/lang-markdown @codemirror/merge
  ```
- **`src/lib/tauri.ts`**：更新 `ManagedSkill`（`customized`、`has_baseline`）、`BatchUpdateSkillsResult`（`skipped_customized`），封装 7 个新 invoke 方法与对应 TypeScript 类型。
- **`src/components/DetailSheet.tsx`**：新增 `fullWidth?: boolean`；`fullWidth` 为 `true` 时移除 `max-w-[760px]` 并允许子容器占满全高独立滚动。
- **`src/index.css`**：定义 CodeMirror 6 与 `@codemirror/merge` 亮/暗模式语义 CSS 变量（插入/删除/词级高亮背景色与边框色），确保完全通过 `scripts/check-ui-spec.mjs`。
- **新建 `src/components/SkillCodeEditor.tsx`**：封装 CodeMirror 6，支持受控内容、亮暗主题跟随 `ThemeContext`、`text_size` 同步、行号、当前行高亮、撤销/重做、`Cmd/Ctrl+F` 搜索、Markdown 高亮、`Mod-s` 保存回调。
- **新建 `src/components/SkillLocalDiffEditor.tsx`**：封装 `@codemirror/merge`，实现：
  - 左侧或顶部文件列表（标注 `modified`/`added`/`removed`，二进制或 >1 MB 文件显示只读提示与「还原此文件」）；
  - Unified（`unifiedMergeView`）/ Split（`MergeView`）一键切换 + 词级差异高亮；
  - 单 Hunk 一键还原 + 就地编辑与 `Cmd/Ctrl+S` 保存；
  - 「还原此文件」与「一键还原整个技能到基础版本」（经 `ConfirmDialog` 二次确认）。
- **更新 `src/components/SkillDetailPanel.tsx`**：
  - Header `meta` 区展示 `已微调` 徽章；主区工具栏增加「编辑」与「用外部编辑器打开」按钮；
  - 编辑态传 `aside={undefined}` + `fullWidth={true}`，支持「纯源码 / 左编右预览」（右侧复用 `SkillMarkdown`，150ms 防抖）、未保存圆点与离开拦截（`ConfirmDialog`）、Frontmatter 告警徽标；
  - 监听 `app-files-changed`：编辑态 `isDirty === false` 静默刷新，`isDirty === true` 且后端哈希变化时顶部显示「磁盘文件已被外部修改 —— [重新加载] [以当前内容覆盖]」；
  - `SegmentedTabs`：`skill.customized` 为 `true` 时新增独立 **「我的改动」** Tab（加载 `SkillLocalDiffEditor`），保留原有 **「上游差异」** Tab；
  - `Files` Tab：顶部增加「+ 新建文件」弹窗（校验相对路径并进入编辑态），辅助文件行提供「编辑」与「删除」（根级 `SKILL.md` / `skill.md` 不显示删除按钮）；
  - Phase 1 手动点击「更新」已微调技能时弹 `ConfirmDialog`（提示覆盖并重置基线，提供快捷跳转到「我的改动」）。
- **更新 `src/views/MySkills.tsx` & `src/hooks/useSkillDetailActions.tsx`**：
  - 卡片展示轻量 `已微调` 徽章；库中存在至少 1 个已微调技能时条件显现「已微调」过滤芯片；
  - 批量更新完成 Toast 明示 `skipped_customized` 数量与技能名。
- **更新 `src/i18n/en.json` & `src/i18n/zh.json`**：补齐全部新增键并保证 `check-i18n.mjs` 全绿。

#### Step 1.6 — Phase 1 测试与 CodeWiki 同步
- **Rust 测试（`cargo test`）**：
  - `baseline`：快照写入/更新/删除、首次编辑前自动锚定、`is_skill_customized`（含 Windows CRLF/LF 决胜）、单文件与全量还原、`local_source_status` 对比基线不误报；
  - `skill_editor`：路径穿越拦截、`SKILL.md`/`skill.md` 删除保护、二进制及 >1 MB 拒绝编辑、并发外部修改返回 `CONFLICT_EXTERNAL_MODIFIED` 与 `force` 覆盖、CRLF/LF 读写保真、非法 Frontmatter 降级警告、合法 `description` 同步更新 DB 与 `.skills-manager/`、`copy` 模式重同步触发；
  - `skill_auto_updater` & `batch_update_skills` & CLI：已微调技能自动跳过、CLI `diff`/`reset`/`update`（单技能非零退出码、`--all` 跳过、`--force` 覆盖）。
- **前端测试（`npm test`）**：
  - `DetailSheet` `fullWidth` 布局、`SkillDetailPanel` 编辑态收起 `aside` + 离开拦截 + 外部修改冲突条 + 独立「我的改动」Tab + `Files` 新建/删除保护 + 手动更新二次确认、`MySkills` 条件显现「已微调」筛选芯片。
- **CodeWiki 同步**：更新 `codewiki/modules.md`、`codewiki/data-and-sync-flows.md`、在 `codewiki/fork-decisions.md` 追加 `[Fork-016]`。

---

### Phase 2 详细实施步骤（分支：`feat/skill-three-way-merge`）

#### Step 2.1 — 前置 API 核实与新建 `src-tauri/src/core/skill_merge.rs`
- **核实 diff3 引擎**：检查 `git2 0.19`（`default-features = false`）是否暴露独立内存 `merge_file` 自由函数；若否，直接使用 `git_command()` 调用 `git merge-file --diff3 -p <local> <base> <upstream>`（零新增 crate，跨平台行为与 Git 100% 一致）。
- **核心数据结构**：
  - `MergeFileKind`: `UpstreamOnly | LocalOnly | LocalAdded | UpstreamDeleted | AutoMerged | TextConflict | ModifyDeleteConflict | BinaryConflict`
  - `MergeHunkKind`: `Context | LocalOnly | UpstreamOnly | Conflict`
  - `MergeHunkDto { id, kind, base_lines, local_lines, upstream_lines, merged_lines }`
  - `MergeFileEntryDto { relative_path, kind, hunks, local_text, upstream_text, merged_text, default_resolution }`
  - `MergePlanDto { plan_token, skill_id, upstream_revision, conflict_count, files: Vec<MergeFileEntryDto> }`
  - `FileResolutionInput { relative_path, action: "keep_local" | "use_upstream" | "delete" | "custom_text", custom_text: Option<String> }`
- **内存会话管理与临时目录清扫**：
  - 进程内 `MERGE_SESSIONS: Mutex<HashMap<String, MergeSession>>` 保存 `{ skill_id, local_hash, upstream_revision, upstream_temp_dir, created_at }`；
  - `upstream_temp_dir` 统一使用前缀 `skills-master-merge-` 落于 `std::env::temp_dir()`；
  - `cancel_skill_update_merge(plan_token)` 移出会话并删除 `upstream_temp_dir`；
  - `cleanup_stale_merge_temp_dirs()` 在 `lib.rs` `setup()` 后台任务中清扫上次进程异常残留的过期 `skills-master-merge-*` 目录。
- **准备与原子提交**：
  - `prepare_skill_update_merge(store, skill_id, proxy_config)`：校验 `source_type` 为 `"git" | "skillssh"` 且 `has_baseline(skill_id)` → 拉取最新上游至 `skills-master-merge-<uuid>` → 枚举 `Base ∪ Local ∪ Upstream` 按 8 类矩阵分类并解析 diff3 Hunks → 生成 `plan_token` 返回 `MergePlanDto`。
  - `apply_skill_update_merge(store, skill_id, plan_token, resolutions)`：
    - 校验 `plan_token` 存在且当前 `Local` 哈希仍等于 `session.local_hash`（不匹配返回 `MERGE_PLAN_STALE` 提示重新计算）；
    - 校验所有冲突文件均已提供明确决议；
    - 在同级 `staged_path_for` 目录构建最终合并文件树（保持原换行符、绝不写入 `<<<<<<<` 冲突标记）；
    - 在 `RepoLock` 内调用 `swap_skill_directory` 原子替换 `Local` → 更新 `baselines/<skill_id>/` 为最新 `Upstream` → 更新 SQLite `source_revision` / `content_hash` / `update_status = "up_to_date"` 与 `.skills-manager/` → 激活 `mute_self_writes` 并触发 `resync_copy_targets` → 清理 `upstream_temp_dir` 与会话。

#### Step 2.2 — 注册 Phase 2 IPC 命令与前端 `SkillMergeReview.tsx`
- 在 `commands/skills.rs` 与 `lib.rs` 注册 `prepare_skill_update_merge`、`cancel_skill_update_merge`、`apply_skill_update_merge`。
- **新建 `src/components/SkillMergeReview.tsx`**：
  - 铺满 `DetailSheet`（`aside={undefined}` + `fullWidth={true}`）；
  - 左侧按状态分组文件树：`存在冲突（红）` → `可自动合并（蓝）` → `仅上游更新（灰，默认折叠）` → `本地新增（绿，自动保留）`；
  - 右侧顶部支持 **Unified（默认）/ Split** 切换与「手动编辑此文件」按钮（切换为单文件内嵌 `SkillCodeEditor`，点「完成编辑」即标为已解决）；
  - 每个非上下文 Hunk 提供「保留本地 / 采用上游 / 两者保留」三态快捷按钮；修改/删除冲突与二进制双改冲突渲染二选一卡片；
  - 底部提交栏实时显示待解决冲突数（0 冲突时顶部提示「0 个冲突，所有变更已自动合并」且「应用更新」直接可用）；中途关闭或取消时调用 `cancel_skill_update_merge`。
- **升级 `SkillDetailPanel.tsx`**：将 Phase 1 手动点「更新」已微调 `git`/`skillssh` 技能时的覆盖确认框，平滑替换为进入 `SkillMergeReview`。

#### Step 2.3 — Phase 2 测试与 CodeWiki 同步
- **Rust 测试（`cargo test`）**：覆盖 8 类矩阵全部场景、0 冲突合并、`plan_token` 过期拦截、取消/崩溃不污染磁盘与临时目录清扫、原子提交后 `Base` 与 `source_revision` 推进。
- **前端测试（`npm test`）**：Merge Review 文件分组、冲突计数与提交按钮禁用/启用态、Unified/Split 切换、单文件手动微调切换、关闭取消清理。
- **CodeWiki 同步**：更新 `codewiki/modules.md`、`codewiki/data-and-sync-flows.md`、`codewiki/fork-decisions.md`（标记 `[Fork-016]` Phase 2 完成）。

---

### 交付与 CI / PR 规范（遵循 `AGENTS.md` §8）

- 两个 Phase 均涉及 `src-tauri/**`，按轻量 GitHub Flow 分别走 Fork 内 PR（`gh pr create --repo Pathto1804/skills-master`，严禁推向 `upstream`）；
- 每次 PR 合入前必须全量通过：
  ```bash
  cargo test --manifest-path src-tauri/Cargo.toml
  npm run lint
  npm test
  npm run build
  ```
- 待 `.github/workflows/test.yml`（Linux + Windows）与 `.github/workflows/frontend.yml` 全绿后 `Squash and Merge` 合入 `main` 并清理短分支。

### 回滚边界
- `baselines/` 与 `skills-master-merge-*` 临时目录均完全独立于 `skills/`、SQLite Schema 与远端 Git 备份；任何阶段如需回退，只需 `git revert` 对应合入提交并清理 `<base_dir>/baselines/`，对既有技能文件、数据库与远端备份零数据破坏。
