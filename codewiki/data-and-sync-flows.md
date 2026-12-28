# 核心数据模型与同步流程

## 1. SQLite 核心表结构（`migrations.rs` `LATEST_VERSION = 10`）

> **共用版本边界（`[Fork-009]`）**：SQLite `LATEST_VERSION`（`10`，随上游 `v1.46.0` 同步 `skill_notes` 表）、`sync_metadata.rs` 的 `SCHEMA_VERSION` / `APP_MIN_VERSION`（`"2.0.0"`）与 `merge/protocol.rs` 的 `MERGE_PROTOCOL_VERSION`（`2`）均与上游共享同一编号体系；Fork 不独立递增，亦不得将 `app_min_version` 与 Fork `0.x` 应用版本号直接比较。

- `skills`：中央仓库技能主表（`id`、`name`、`source_type`、`source_ref`、`source_revision`、`remote_revision`、`central_path`、`content_hash`、`update_status` 等）。
- `skill_targets`：全局 Agent 部署记录表（`(skill_id, tool)` 唯一，`target_path`、`mode`、`status`、`source_hash`）。
- `scenarios` / `scenario_skills` / `scenario_skill_tools` / `active_scenario`：Preset（内部仍称 Scenario）定义、成员关系及 per-skill per-tool 开关。
- `skill_tags`：技能标签多对多映射。
- `skill_notes`：技能本机单行备注表（`skill_id` 主键、无外键约束；换行转空格并 trim，空串删行；**仅存于本机 SQLite，不写入 `SKILL.md`、`.skills-manager/` 元数据或 Git 备份**，可跨越 reindex、上游更新与备份恢复保留，删除技能时显式清理）。
- `projects`：项目工作区（`project`）与独立链接工作区（`linked`）配置。
- `discovered_skills`、`settings`、`skillssh_cache`：本地扫描缓存、应用配置与市场缓存。`settings` 中 `proxy_mode`（非敏感，`system`/`manual`/`direct`）与加密键 `proxy_url` 共同描述代理配置；`proxy_mode` 缺失或非法时，由 `SkillStore::proxy_config()` 按 `proxy_url` 是否非空推导为 `manual` 或 `system`，`proxy_url` 在模式切换时保留。`git_backup_remote_url` 同样经 AES-256-GCM 加密存储。

## 2. 双写真理源：DB 与 `.skills-manager/` 元数据

```text
用户/CLI 修改技能、标签、预设或工具开关
   |
   +--> 更新 SQLite (skill_store.rs)
   +--> 同步写入 <skills_dir>/.skills-manager/ (sync_metadata.rs)
           - schema.json
           - skills/*.json
           - scenarios/*.json
```

- **启动重索引（`app_state.rs`）**：只要检测到 `.skills-manager/` 元数据，启动时就会执行 `sync_metadata::reindex_from_metadata` 用磁盘元数据校准 SQLite。
- **显式部署与 `active_scenario` 退场边界（`[Fork-011]`）**：
  - GUI 启动不再调用 `ensure_default_startup_scenario` 创建 `"Default"` Preset 或隐式同步；仅调用 `cleanup_dangling_active_scenario` 清理失效指针，并执行 `resync_targets_to_sync_mode` 对齐既有 `skill_targets` 的同步模式；
  - 设置页开启 Agent 仅更新 `disabled_tools`（零磁盘写操作）；修改 Agent `skills_dir` 时先记录该工具原有的 `skill_targets`、释放旧路径，再仅将原有已部署技能迁移到新路径；
  - 单技能或批量显式部署（`sync_skill_to_tool`、`unsync_skill_from_tool`、`apply_skills_to_tools`）不再回写 `active_scenario` 的 `scenario_skill_tools`，彻底消除"重启复活"；`active_scenario` 与 `scenario_skill_tools` 表/元数据字段在协议层（`LATEST_VERSION = 10`、`SCHEMA_VERSION = 1`）保持原样兼容，供 Git 备份与 CLI `presets use` / `skills sync` 使用（无 `active_scenario` 且未传 `--preset`/`--sync-preset` 时 CLI 返回明确引导错误）；
  - **重叠 Preset 卸载保护与单一数据源**：`PresetBar`、`PresetDeployDialog`（`src/lib/presetOverlap.ts`）与系统托盘（`src-tauri/src/lib.rs` `plan_tray_preset_removal_skills`）在卸载 Preset 时，均跳过仍被其他完全激活（`active`）Preset 持有的共享技能；前端 `AppContext` 统一管理 SQLite `tool_order`（`reorderTools`）与共享 `agentDiskCounts`。
- **保护机制**：若元数据 `skills/` 为空但中央仓库实际存在 Skill 目录，且 SQLite 库完好（`db_library_is_intact`），则拒绝清空库并从 SQLite 重建元数据；任何持久化功能若遗漏写入 `sync_metadata`，将在下次启动时被覆盖还原。

## 3. 部署与清理安全机制（`sync_engine.rs` & `scenario_service.rs`）

1. **防重叠守卫**：`ensure_dst_not_inside_src` 阻止源与目标相同、相互包含导致的无限递归复制或误删源目录。
2. **目标状态分类（`TargetState`）**：通过 `symlink_metadata` 判定目标为 `Absent`、`LinkToSource`、`ForeignLink`、`RealDir` 或 `RealFile`（绝不直接用会穿透链接的 `is_dir()`）。
3. **替换策略（`ReplacePolicy`）**：
   - `NoClobber`：仅允许写入空位或已指向当前源的链接。
   - `Recorded { mode }`：仅允许覆盖与历史记录模式一致的对象（例如 `symlink` 记录不能删掉用户改成的真实目录）。
   - `UserConfirmed`：仅在用户显式确认（如 adopt、`--force`、覆盖更新）时替换既有目录。
4. **共享目录引用检查**：多个工具可能共享同一路径（如 `~/.config/agents/skills` 或项目下 `.agents/skills`）。移除或禁用某工具时，先通过 `ownership_key` 检查是否仍有其他活跃工具引用同一规范路径，存在引用时仅删 DB 记录而不删磁盘文件。

## 4. Git 传输、凭据与备份/合并流

- **统一系统 `git` 传输与路径发现（`git_command.rs`, `git_backup.rs`, `git_fetcher.rs`）**：
  - 所有联网 Git 操作（备份 `fetch`/`push`/`ls-remote`/`clone` 与技能仓库 `ls-remote`/`clone`/`fetch`）均统一通过系统 `git` CLI 执行，优先查找 `PATH` 中的可执行文件，GUI 进程未继承完整 `PATH` 时按平台回退常见安装目录（Windows: `ProgramFiles\Git\cmd\git.exe`、`ProgramFiles(x86)\Git\cmd\git.exe`、`LOCALAPPDATA\Programs\Git\cmd\git.exe`；macOS/Linux: `/opt/homebrew/bin/git`、`/usr/local/bin/git`、`/usr/bin/git`）。
  - 备份与拉取子进程均设置 `GIT_TERMINAL_PROMPT=0`，联网命令构造时统一经 `core/proxy` 在 git 子命令前注入动态代理参数（`direct` 注入空 `http.proxy=`/`https.proxy=` 并移除 6 个代理环境变量；`manual` 注入手动 URL；`system` 每次动态探测环境变量优先、OS 系统代理回退，命中时按协议注入并在有 bypass 时设置子进程 `NO_PROXY`，未命中则不注入以保留用户 `~/.gitconfig`）、遵循 `NETWORK_TIMEOUT` / `run_git_watched`（300s）超时控制，并保留系统 `git` 原文 `stderr` 供 `AppError::classify_git_error` 与前端错误映射使用。所有代理注入均使用子命令前 `-c` 与子进程局部环境，绝不修改 `~/.gitconfig`、系统 gitconfig 或用户项目配置。
  - 技能缓存仓库仅在中央库私有 `cache/` 目录内、经规范路径守卫后执行 `git config --local --unset-all http.proxy/https.proxy` 清理历史残留；新 clone 将代理 `-c` 置于 `clone` 子命令之前，避免写入缓存 `.git/config`。
- **HTTP 客户端统一代理（`core/proxy.rs`）**：技能市场（`skills.sh`）、GitHub 备份 OAuth/API、站点型技能下载与应用更新检查均经 `SkillStore::proxy_config()` 与统一 `reqwest` builder 适配构建；`direct` 显式 `no_proxy()`，`manual` 显式 `no_proxy()` + `Proxy::all`（支持 `socks5://` / `socks5h://`），`system` 优先依赖 `reqwest` 原生 `system-proxy`（环境变量 / Windows / macOS HTTP(S)），对 Linux `gsettings` 或仅 SOCKS 等原生未覆盖来源显式注入解析结果与 `NoProxy`。系统代理探测实时执行、不持久化缓存，托盘常驻期间切换即时生效。
  - 应用更新检查以 `https://github.com/Pathto1804/skills-master/releases/latest/download/latest.json` 为主源（零 `api.github.com` 匿名限流），仅当主源非 `2xx`、网络异常或缺少有效版本号时回退 `https://api.github.com/repos/Pathto1804/skills-master/releases/latest`，并显式校验 HTTP 状态码、将 `403`/`429` 限流与一般 HTTP/网络错误分类报错；`system` 模式下 `updater_proxy` 只要探测到任意固定代理（`ProxySource::Env` 或 `ProxySource::Os`，HTTP/HTTPS/SOCKS，Windows/macOS/Linux）即按 `https → http → socks` 回填，因 `tauri-plugin-updater` 内置的 `reqwest 0.13.2` 未启用 `system-proxy`，而主应用 `reqwest 0.12` 的显式注入路径保持 `[Fork-012]` 不变。
- **凭据注入（`git_credentials.rs`）**：
  - 备份远端 HTTPS 凭据保存在 OS Keychain（`keyring` 服务名 `skills-master-git-backup`）中，运行系统 `git` 时通过 `GIT_ASKPASS`（`<base_dir>/git-askpass.sh`）与 `SKILLS_MASTER_ASKPASS_*` 环境变量动态注入，不写入 `.git/config` 或 SQLite；技能源安装与更新检查复用系统 `git` 自身的凭据助手（如 GCM、`osxkeychain`、`libsecret`、`gh auth setup-git`）及 SSH 配置。
- **纯本地 `git2` 能力边界（`git2` `default-features = false`）**：
  - `git2` 仅编译纯本地核心能力，不承担任何 HTTP/SSH 网络传输；仅用于对象级三方合并（`core/merge/`）、`unchanged_subtrees` / `get_head_revision` / `checkout_revision` / 本地缓存检出回退（`git_fetcher.rs`，其中 `relative_subpath` 统一输出跨平台 `/` 分隔符）与 `upstream_absence_is_certain`（`commands/skills.rs`）的本地树对象读写。
- **文件监听静音窗口（`file_watcher.rs`）**：应用自身执行同步/写操作时会激活 `SELF_WRITE_MUTE`（1200ms）并记录写入根路径，过滤自身回声事件；若窗口期内命中其他路径改动则延迟至窗口结束后触发 `app-files-changed`。
- **自动备份（`auto_backup.rs`）**：中央仓库非 `.git` 变更触发 120s 防抖，失败采用指数退避（最大 `2^5 * 2min`）；退出应用时调用 `commit_on_exit` 做快速本地提交。
- **对象级三方合并（`core/merge/`）**：默认启用（`merge_engine != "system"`），按 Skill 对象而非文本行做三方合并；遇到真正冲突时保留本地版本并记录到待处理冲突，等待用户在 Backup 页面选择处理策略。
- **仓库新增技能发现与只读提示（`git_fetcher::compare_subtrees` / `commands/new_repo_skills.rs`）**：更新检查（以及未先检查的 `update_git_skill_internal`）在 `RepoLock` 外通过 `compare_subtrees`（沿用 `ProxyConfig` 三态代理与 `skills-master-subtree-` 临时裸库前缀）比较头提交与已安装修订的技能目录集合；按目录 basename 去重以忽略移动目录，写入 `settings["new_repo_skills"]`（含 dismissed 状态，写盘及 `dismiss` 均持有 `RepoLock`）。仅当用户点击通知条「选择安装」跳转到 `/install?tab=git` 并传入 `gitPreview` 后，在保留右侧 Preset/Tag/Deploy 策展栏的 `BatchImportDialog` 中预勾并置顶新增项（`previewSelections` 仅剥离 `only` 的 `skills?/` 前缀并精确匹配 `skill.rel_path`）；CLI `skills check` 在 `new_in_repo` 中回报。
- **装完即添加到 Agent（`DeployInstalledDialog.tsx` / `lib/lastAgents.ts`）**：`install_from_skillssh` 返回新安装技能 ID；市场安装、单本地/压缩包安装与未自动部署的批量导入（`deployed_count === 0`）在成功 Toast 中提供「添加到 Agent」入口，打开锁定为部署模式的 `DeployInstalledDialog`（记住上次选用 Agent 于 `skills-master.lastAgents`，自动剔除已禁用/未安装或目标技能已部署的 Agent）。市场卡片已安装项亦提供 `+ Agent` 快捷触发。

## 5. 更新保护（`held_back_removals`）

- **Git/本地更新目录保护**：Git/本地更新会整体替换技能目录；若检测到新版本缺少旧目录中已有的文件，则中止替换并上报受保护文件路径（GUI 弹窗确认，CLI 拒绝自动覆写），防止用户本地附加文件被静默删除。
- **纯本机基线快照与防覆盖守卫（`core/baseline.rs`、`core/skill_editor.rs`）**：
  - 安装、更新、本地重导入或重链成功时原子写入 `<base_dir>/baselines/<skill_id>/` 与 `<skill_id>.hash`（`{ exact_hash, eol_hash }`），删除技能时清理；存量/无基线技能首次在应用内编辑/新建/删除文件前自动将当前目录锚定为 `Baseline`；`baselines/` 独立于 `skills/` 与 `skills/.git`，随 `central_repo` 搬迁自动跟随，零 SQLite/元数据协议变更。
  - `Customized` 状态为纯派生计算（内存 stamp 哈希缓存 + `hash_directory_eol_insensitive` 决胜消除 CRLF/LF 误报）；`local_source_status` 存在基线时改为拿基线对比本地源目录，避免本地微调误报上游更新。
  - 后台 `skill_auto_updater`、批量更新 `batch_update_skills`（汇总于 `skipped_customized`）与 CLI `skills update`（未传 `--force`）对已微调技能自动跳过保护；应用内写盘、创建/删除辅助文件及还原基线均在 `RepoLock` 内完成，校验 `SKILL.md` Frontmatter 合法性、激活 `file_watcher::mute_self_writes`、更新 `content_hash` / `.skills-manager/` 并触发 `resync_copy_targets`。
- **上游三方合并流（`core/skill_merge.rs`）**：
  - 对存在 `Baseline` 的已微调 `git` / `skillssh` 技能，手动更新进入 **Merge Review**：`prepare_skill_update_merge` 在 Unix 上以 `0700` 权限创建隔离临时根目录 `<temp_dir>/skills-master-merge-<uuid>`，支持按 request id 取消远端查询、克隆与文件分类（启动后台清扫过期残留目录）。`git2::Patch` 与带 30 秒超时/取消控制的 `git merge-file --diff3 -p` 对 `Base / Local / Upstream` 按 8 类矩阵分类，并将 `local_hash`、全树指纹、来源身份元组与 `upstream_revision` 绑定至 `plan_token`。
  - 全部冲突决议在内存态维护，绝不向工作区写入 `<<<<<<<` 冲突标记。暂存树从本地完整目录构建，保留哈希范围外文件、空目录及 symlink/junction，拒绝与本地忽略条目发生目标路径冲突；计划阶段校验文件与目录前缀冲突。`apply_skill_update_merge` 在 `RepoLock` 内复核来源身份与本地完整树状态，暂存完成后、目录交换前再次比较内容哈希与全树指纹，变化时返回 `MERGE_PLAN_STALE`。后端应用守卫串行化 apply/cancel，前端 `SkillDetailPanel` / `DetailSheet` 在应用期间锁定关闭入口；目录交换保留旧备份，Baseline、SQLite、copy 目标重同步或 `.skills-manager/` 任一步失败都会显式回滚，所有阶段成功后才清理备份，单独的旧目录清理失败只记警告。

## 6. 从旧版 `Skills Manager` 非破坏性迁移流（`legacy_migration.rs`）

1. **只读探测（`detect_legacy_skills_manager`）**：读取 `<config_dir>/skills-manager/repo-config.json`（缺失或损坏时回退 `~/.skills-manager`），以 `SQLITE_OPEN_READ_ONLY`（`busy_timeout=5000`）校验旧库 `PRAGMA user_version <= migrations::LATEST_VERSION` 并查询 `skills` / `scenarios` 数量，不写入旧版目录。
2. **预暂存快照（`migrate_from_legacy_skills_manager`）**：
   - 校验目标库为空（0 skills）、源/目标非同一规范路径且旧库 `user_version <= LATEST_VERSION` 后获取 `RepoLock`；
   - 只读复制 `skills/`（含 `.skills-manager/` 与 `.git/`）、`scenarios/` 与 `.secret.key.migrated` 到新库目录；
   - 在只读连接上执行 `VACUUM INTO '<new_base>/skills-master.db.migrated'`（支持旧版 WAL 运行中在线一致性快照），随后从暂存库清理 `whats_new_seen_version`（避免沿用上游版本号导致迁移后不展示 Fork 更新说明）；
   - 解密旧 `git_backup_remote_url` 并通过 `git_credentials::copy_legacy_credential` 将凭据从 `skills-manager-git-backup` 复制到 `skills-master-git-backup`；
   - 在 `skills-master/repo-config.json` 写入 `pending_legacy_import` 标记后触发受控重启。
3. **重启首阶段原子切换与共存防线（`app_state.rs`）**：
   - 在 `SkillStore::new` 打开之前原子替换 `skills-master.db`（清理旧 `-wal`/`-shm`）与 `.secret.key`；
   - 打开并自动迁移 DB Schema 后，执行 `rebase_db_paths` 将 `central_path` / `source_ref` / `source_ref_resolved` 改写为新库路径，并强制设置 `auto_backup_enabled = "false"`；
   - `repoint_symlinks == false` 时清空 `skill_targets` 并保持旧版 Agent/项目符号链接原封不动（`NoClobber` 防误覆写）；`repoint_symlinks == true` 时调用 `repoint_symlinks` 仅重指指向旧库的链接，不动外部链接。

## 7. 成组编排闭环与批量导入策展流（`[Fork-008]`）

1. **四层正交模型（零新增持久化表）**：`Source`（只读物理上游，本地批量导入写入 `source_ref = 父目录` + `source_subpath = 相对子路径`，由 `resolve_local_source_path` 校验防 `..`/绝对路径穿越并向后兼容 `source_subpath = None`）→ `Tag`（轻量多对多分类）→ `Preset`（纯策展集合，支持多组叠加部署）→ `Deploy`（显式写入 Agent/Project）。
2. **显式 Opt-in 批量导入流（`confirm_git_install` / `confirm_local_batch_import` / `skills install --tag --preset --create-preset`）**：
   - 预览阶段标记 `already_installed`；部分已存在时默认仅勾选新技能，全量已存在时默认全选；
   - 单次 `RepoLock` 内完成安装入库，并由 `apply_post_install_curation_unlocked` 完成标签**并集合并**、新建/加入 Preset 与单次 `sync_metadata::write_all_from_db_unlocked` 落盘；
   - 若用户显式勾选了 `deploy_tools`，则在**释放 `RepoLock` 后**逐目标按 `DeployIntent::Managed`（`ReplacePolicy::NoClobber`）部署，遇冲突或未安装/禁用工具仅计入 `deploy_skipped` 并在汇总 Toast 明示，绝不回滚已入库的技能、标签与 Preset。
