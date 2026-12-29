# Spec: Skills Master 重命名、与旧版共存及非破坏性迁移

> **状态**：`archived`（已落地于 `v0.1.0`；本文件仅作历史设计留档，当前实现以 `codewiki/` 核心文档与源码为准）

> **执行上下文与分支纪律**
> - **后续仓库更名注记**：本历史 Spec 落地后，个人 Fork 仓库已进一步更名为 `Pathto1804/skills-master`（详见 `[Fork-006]` 与 [github-repo-rename-to-skills-master.md](./github-repo-rename-to-skills-master.md)）。
> - **目标仓库**：个人 Fork `Pathto1804/skills-manager`（**严禁**向 `upstream` 即 `xingkongliang/skills-manager` 执行 `git push` 或创建 PR）。
> - **分阶段交付**：按 `AGENTS.md §8.2` 拆分为两个可独立合入的短分支阶段依次落地：
>   1. **Phase 1（重命名与共存隔离）**：分支 `feat/skills-master-coexist` — 完成后 `Skills Master` 即可与 GitHub Release Setup 安装版 `Skills Manager` 同时安装、同时启动运行，零数据/进程/CLI 冲突。
>   2. **Phase 2（旧版非破坏性迁移）**：分支 `feat/legacy-skills-manager-migration` — 在 Phase 1 基础上增加旧版探测、在线安全快照迁移、凭据/路径改写与 UI 入口。
> - **CodeWiki 同步硬约束（`AGENTS.md §2.2`）**：每个阶段的提交中必须同步更新 `codewiki/`（追加 `[Fork-004]`/`[Fork-005]` ADR 到 `codewiki/fork-decisions.md`，并更新 `codewiki/architecture.md`、`codewiki/modules.md`、`codewiki/data-and-sync-flows.md`）以及 `AGENTS.md` 中的对应路径与包名规范说明。

---

## Problem Statement

用户当前通过官方 GitHub Release Setup 安装并使用原版 **Skills Manager**（`productName: skills-manager`，`identifier: com.agentskills.desktop`，配置目录 `%APPDATA%\skills-manager\`，中央技能库 `~/.skills-manager\`，数据库 `skills-manager.db`）。

本 Fork 当前仍沿用上游完全相同的应用标识、产品名、配置目录、中央库路径、数据库文件名、CLI 桥接路径及自动更新端点，导致以下直接问题：

1. **安装与进程互斥**：Windows Setup 安装器与开始菜单/卸载项会直接覆盖原版 `Skills Manager`；同时由于启用了 `tauri-plugin-single-instance`，当原版在后台托盘运行时，新程序启动会被单实例锁拦截并直接退出，无法同时打开对比或使用。
2. **运行时与数据耦合风险**：若新旧两个程序共用同一个 `~/.skills-manager` 目录，各自独立的 `file_watcher`、`auto_backup`、`skill_auto_updater` 与 `cli_bridge` 会产生互相覆盖、锁竞争或重复推送；且一旦本 Fork 未来演进数据库 Schema（当前 `LATEST_VERSION = 9`），原版程序将直接无法兼容。
3. **缺少从老程序平滑迁移的路径**：用户希望将本 Fork 正式更名为 **Skills Master**，在保证已安装的 **Skills Manager** 原封不动、可随时共存并行运行的前提下，提供安全可靠的一键迁移能力，把现有的技能库、预设（Presets）、标签、项目管理记录、本地配置与 Git 备份凭据导入到 **Skills Master**。

---

## Solution

采用**「进程与数据彻底隔离 + 非破坏性受控迁移」**两阶段方案：

1. **Phase 1 — 全面更名为 `Skills Master` 并实现完整共存隔离**
   - 将本 Fork 的应用显示名、包名、Tauri `identifier`、系统托盘 ID 与文案、配置目录、默认中央库路径、SQLite 数据库文件名、仓库锁文件名、CLI 二进制与桥接目录、OS Keychain 服务名、前端 `localStorage` 键前缀、构建脚本、CI 发布产物以及用户可见文案全部切换为 **`Skills Master` / `skills-master`**。
   - 将应用更新检查与仓库链接从上游 `xingkongliang/skills-manager` 切换至个人 Fork `Pathto1804/skills-manager`，防止自动更新把 `Skills Master` 覆盖回原版 `Skills Manager`。
   - **刻意保留的协议级兼容命名**：继续沿用中央库内部同步元数据目录名 `skills/.skills-manager/`、Git 备份隐藏引用前缀 `refs/skills-manager/*`、`.gitignore` 标记注释以及 SQLite 既有表名（`scenarios`、`scenario_skills`、`scenario_skill_tools`），确保迁移后及历史远端 Git 备份仓库 100% 向后兼容。

2. **Phase 2 — 新增面向旧版 `Skills Manager` 的非破坏性一键迁移功能**
   - 提供旧版探测与只读迁移能力：自动读取旧版配置目录的 `repo-config.json`（若配置了自定义 `repo_path` 则追踪过去，否则使用默认 `~/.skills-manager`），展示检测到的路径、技能数与预设数。
   - 使用 SQLite 在线快照命令 `VACUUM INTO` 复制 `skills-manager.db`，确保**即使旧版 `Skills Manager` 正在运行（WAL 模式开启中）也能生成完整一致的数据库副本**，同时复制 `.secret.key` 与 OS Keychain 中的 Git 备份凭据。
   - 采用**「预 staged 快照 + 受控重启原子切换」**机制：迁移先复制文件树与 `skills-master.db.migrated` 暂存库并写入迁移标记，随后触发受控重启；重启初始化阶段在打开 `SkillStore` 之前原子替换 `skills-master.db`，再完成数据库内路径重写（将旧库路径改写为新库路径）与安全初始化，彻底规避 Windows 下替换已打开 SQLite 文件句柄的锁冲突。
   - **共存双防线**：迁移后的新库默认强制关闭 `auto_backup_enabled`（防止新旧双开时并发向同一 Git 远端推送），并默认不改动任何 Agent/项目目录中的现有符号链接（提供显式未勾选的「同时将 Agent 符号链接切换至 Skills Master」选项供正式切流时开启）。

---

## User Stories

1. As a Windows user who already installed `Skills Manager` from GitHub Releases, I want `Skills Master` to use its own application identifier and product name, so that installing `Skills Master` does not overwrite or break my existing `Skills Manager` installation.
2. As a user migrating gradually, I want to launch `Skills Master` and `Skills Manager` at the same time on the same machine, so that neither app blocks the other via `single-instance` lock and both keep independent window state and tray icons.
3. As a user running both apps side-by-side, I want `Skills Master` to store its configuration in its own config directory (`skills-master/repo-config.json`) and its own central library (`~/.skills-master`), so that changes in `Skills Master` never corrupt `Skills Manager` state.
4. As a user running both apps side-by-side, I want `Skills Master` to use its own database file (`skills-master.db`) and repository lock file (`.skills-master.lock`), so that schema evolutions or background scans in `Skills Master` stay isolated from `Skills Manager`.
5. As an AI agent or CLI user, I want `Skills Master` to ship and publish `skills-master-cli` under `~/.skills-master/bin/`, so that launching `Skills Master` never overwrites `~/.skills-manager/bin/skills-manager-cli` used by the legacy app.
6. As a user with Git backup credentials saved in the OS keychain, I want `Skills Master` to use its own keychain service namespace (`skills-master-git-backup`), so that managing or revoking credentials in one app does not unexpectedly alter the other.
7. As a user reading the UI, tray tooltip, window title, and diagnostics, I want all visible product names and documentation references updated to `Skills Master` across all supported locales (`en`, `zh`, `zh-TW`, `es`, `ko`), so that the brand experience is consistent and unambiguous.
8. As a `Skills Master` user, I want the in-app update checker and updater endpoint disconnected from `xingkongliang/skills-manager` and pointed to `Pathto1804/skills-manager`, so that an auto-update never downgrades or replaces `Skills Master` with upstream `Skills Manager`.
9. As a user with existing Git backup repositories created by `Skills Manager`, I want `Skills Master` to preserve the `.skills-manager/` sync-metadata format and `refs/skills-manager/*` git refs, so that all existing remote backup histories and 3-way merges remain 100% compatible.
10. As a user opening `Skills Master` for the first time with an empty library, I want the app to detect whether a legacy `Skills Manager` installation exists and display a dismissible migration prompt, so that I know I can import my existing setup without any silent automatic writes.
11. As a user who relocated my legacy `Skills Manager` library to a custom folder, I want `Skills Master` to resolve the legacy location from `skills-manager/repo-config.json` (falling back to `~/.skills-manager`), so that my custom library is still discovered automatically.
12. As a user considering migration, I want to preview the detected legacy path, skill count, and preset count before confirming, so that I can verify the right source library is being imported.
13. As a user who has `Skills Manager` currently open in the background, I want migration to succeed safely using an online SQLite snapshot (`VACUUM INTO`), so that I do not risk database corruption or missing WAL transactions.
14. As a user who configured an HTTP proxy or remote backup URL in `Skills Manager`, I want `.secret.key` and encrypted settings preserved and readable in `Skills Master`, so that I do not have to re-enter encrypted configuration after migrating.
15. As a user who uses Git backup with stored credentials, I want `Skills Master` to copy the legacy remote host credential from `skills-manager-git-backup` into `skills-master-git-backup`, so that manual backup pulls/pushes work immediately without modifying legacy keychain entries.
16. As a user running both apps during a transition period, I want migration to automatically disable `auto_backup_enabled` in `Skills Master` and notify me, so that both apps do not concurrently push conflicting commits to the same remote backup repository.
17. As a user who wants safe coexistence first, I want the "Also switch Agent & Project symlinks to Skills Master" option unchecked by default during migration, so that `Skills Manager` keeps controlling active agent folders until I am ready to cut over.
18. As a user ready to switch completely to `Skills Master`, I want to check the optional symlink-cutover toggle during migration, so that all existing agent and project symlinks pointing into the legacy library are automatically repointed to `~/.skills-master`.
19. As a user who skipped the initial banner or wants to revisit migration later, I want a dedicated "Migrate from Skills Manager" card in Settings, so that I can inspect status or trigger migration into an empty library whenever needed.
20. As a user who wants a zero-risk safety net, I want migration to never modify, delete, or lock out any files in the legacy `Skills Manager` directory, so that rolling back is as simple as closing `Skills Master` and continuing with `Skills Manager`.

---

## Implementation Decisions

### 1. 共存与品牌映射矩阵（Identity & Isolation Matrix）

| 维度 | 旧版 `Skills Manager`（保持不变） | 新版 `Skills Master`（目标状态） |
|---|---|---|
| 应用显示名（Window / Tray / UI / i18n） | `Skills Manager` | `Skills Master` |
| 产品名 / 包名（`productName` / `package.json` / `Cargo.toml`） | `skills-manager` | `skills-master` |
| Tauri `identifier`（决定 Windows 安装标识、单实例互斥体、WebView2/WindowState 存储隔离） | `com.agentskills.desktop` | `com.skillsmaster.desktop` |
| 系统托盘 ID | `skills-manager-tray` | `skills-master-tray` |
| CLI 二进制与发布桥接路径 | `skills-manager-cli`（`~/.skills-manager/bin/skills-manager-cli[.exe]`） | `skills-master-cli`（`~/.skills-master/bin/skills-master-cli[.exe]`） |
| 应用配置目录（`repo-config.json`、`library.lock`） | `<config_dir>/skills-manager/` | `<config_dir>/skills-master/` |
| 默认中央库目录 | `~/.skills-manager` | `~/.skills-master` |
| SQLite 数据库文件名 | `<base_dir>/skills-manager.db` | `<base_dir>/skills-master.db` |
| 中央库互斥锁文件名 | `<base_dir>/.skills-manager.lock` | `<base_dir>/.skills-master.lock` |
| OS Keychain 服务名与 Askpass 环境变量 | `skills-manager-git-backup` / `SKILLS_MANAGER_ASKPASS_*` | `skills-master-git-backup` / `SKILLS_MASTER_ASKPASS_*` |
| 前端 `localStorage` 键前缀 | `skills-manager.*` / `skills-manager:*` | `skills-master.*` / `skills-master:*` |
| 默认 GitHub 备份仓库建议名 | `skills-manager-backup` | `skills-master-backup` |
| GitHub 更新检查与发布仓库指向 | `xingkongliang/skills-manager` | `Pathto1804/skills-manager` |

### 2. 刻意保留的跨版本协议命名（禁止修改）

以下内部存储与 Git 协议命名已固化在用户既有数据与远端备份历史中，**Phase 1 与 Phase 2 均不得改名**：

- 中央库内可移植元数据目录：`skills/.skills-manager/`（含 `schema.json`、`skills/`、`scenarios/`、`protocol.json`、`created_by` 等兼容结构）。
- Git 备份与对象级三方合并使用的隐藏引用前缀：`refs/skills-manager/*`。
- 备份 `.gitignore` 中的超大技能排除区段标记（`# skills-manager: oversized skills excluded from backup` 等）。
- SQLite 既有表名（`scenarios`、`scenario_skills`、`scenario_skill_tools`）与 `Schema` 迁移版本号逻辑。
- 在备份排除列表及中央库迁移可清理残留列表（`is_regenerable`）中同时识别 `.skills-master.lock` 与 `.skills-manager.lock`，确保旧库迁移过来的 `.gitignore` 或残留锁文件不会阻塞任何清理或备份操作。

### 3. Phase 1：重命名与共存隔离改造范围

1. **应用配置与构建元数据**：
   - 更新 Tauri 主配置中的 `productName`、`identifier`、主窗口标题及 `plugins.updater.endpoints`（改指 `Pathto1804/skills-manager`；在 ADR 中显式记录：在维护者生成并替换自有的 minisign `pubkey` 与签名私钥前，自动更新包签名校验不会生效，但不影响本地运行与手动检查更新）。
   - 更新 Cargo crate `name`、`default-run`、`description`，同步更新 Rust CLI 源文件与二进制目标名为 `skills-master-cli`，并保持 `Cargo.lock` 与 `package-lock.json` 版本及包名同步。
   - 更新构建/发布辅助脚本（Rust CLI 启动脚本、发版版本递增脚本、GitHub Actions Release 工作流中的构建产物名称与包验证路径）。
2. **Rust 后端隔离点**：
   - **中央库定位与配置**：将配置子目录名改为 `skills-master`，默认家目录子目录改为 `.skills-master`，数据库文件名改为 `skills-master.db`，`library.lock` 留在新配置目录下，`RepoLock` 锁文件名改为 `.skills-master.lock`。移除或禁用对最早期 `.agent-skills` 的自动重命名兜底仅在确认安全时保留原逻辑（注意：`ensure_central_repo` 中原有的 `.agent-skills` 迁移逻辑不得误触 `~/.skills-manager`）。
   - **CLI 桥接**：将发布到 `~/.skills-master/bin/` 的二进制名与版本号验证标识切换为 `skills-master-cli`，并同步更新 Agent 指导技能文档中的 CLI 调用路径与命令名。
   - **凭据与托盘**：切换 Keychain 服务名与 Askpass 环境变量名；更新系统托盘 ID、菜单应用标题与 Tooltip 文案为 `Skills Master`；更新诊断包/临时目录前缀与更新检查 API URL。
3. **前端与多语言文案**：
   - 更新页面标题、前端 `localStorage` 存储键为 `skills-master.*` / `skills-master:*`（同时不再读取旧 `skills-manager.*` 键，确保与老版 WebView2 视图状态完全独立，仅需注意对应测试同步更新断言）。
   - 更新 Settings、WhatsNewDialog、AgentControlSetupCard、Backup 默认仓库名以及全部 5 个 locale 文件（`en`、`zh`、`zh-TW`、`es`、`ko`）中的产品品牌名与提示文案（如警告文案中的默认路径描述 `~/.skills-master`），确保通过 `npm run lint` 的 UI 规范与 i18n 键一致性检查。
4. **文档与治理同步**：
   - 更新 `AGENTS.md §4.8`（说明本 Fork 有意脱离上游 `skills-manager` 命名体系以实现共存，改用 `skills-master`）。
   - 更新 `README.md`、Agent 技能文档与 `codewiki/` 全套文档，记录 `[Fork-004]` ADR。

### 4. Phase 2：旧版 `Skills Manager` 非破坏性迁移引擎与 UI

#### 4.1 核心设计：两步原子切换（Staged Snapshot + Controlled Restart）

因为运行中的后端持有打开的 `SkillStore`（SQLite 连接句柄），在 Windows 上直接覆盖正在使用的 `skills-master.db` 或 WAL 文件极易触发句柄锁定或连接状态不一致。因此迁移流程采用仓库内已验证的**「运行时暂存 + 重启首阶段原子交换」**模式：

```
[IPC: migrate_from_legacy_skills_manager]
  1. 校验目标库为空（0 skills）且源/目标非同一规范目录
  2. 获取 Skills Master RepoLock；复制 skills/、scenarios/、.secret.key 到新库目录
  3. 只读打开 legacy/skills-manager.db (busy_timeout=5000)，执行 VACUUM INTO '<new_base>/skills-master.db.migrated'
  4. 按远程 URL 提取 host，将 Keychain 凭据从 skills-manager-git-backup 复制到 skills-master-git-backup
  5. 在 skills-master/repo-config.json 写入 pending_legacy_import 标记（记录 legacy_base、repoint_symlinks）
  6. 返回成功报告，前端提示并调用 restart_app
        │
        ▼
[重启启动阶段：ensure_central_repo -> initialize_store_inner]
  7. 打开 SkillStore 之前：检测到 skills-master.db.migrated 存在，原子替换 skills-master.db（并清理旧 -wal/-shm）
  8. 正常打开 SkillStore 并执行既有 schema migration
  9. 检测到 pending_legacy_import：
     - 改写 skills.central_path / source_ref / source_ref_resolved 为新库路径
     - 同步更新 sync_metadata（或确认元数据内无硬编码绝对路径异常）
     - 强制写入 settings: auto_backup_enabled = "false"
     - 若 repoint_symlinks == true，调用共享的 symlink 重指逻辑把指向 legacy_base 的 Agent/项目链接改指新库
     - 清除 pending_legacy_import 标记
```

#### 4.2 接口与数据契约（决策精确形态）

> 注：以下类型结构用于明确后端 Rust 与前端 TypeScript 之间的 IPC 契约与持久化标记形态。

```rust
pub struct LegacyInstallInfo {
    pub detected: bool,
    pub legacy_base_dir: Option<String>,
    pub has_db: bool,
    pub has_skills_dir: bool,
    pub skill_count: usize,
    pub preset_count: usize,
    pub current_library_empty: bool,
    pub detection_warning: Option<String>,
}

pub struct LegacyMigrationOptions {
    pub repoint_symlinks: bool, // 默认 false（安全共存模式）
}

pub struct LegacyMigrationResult {
    pub legacy_base_dir: String,
    pub target_base_dir: String,
    pub copied_skills_count: usize,
    pub auto_backup_disabled: bool,
    pub keychain_credential_copied: bool,
    pub warnings: Vec<String>,
    pub restart_required: bool,
}
```

- **`repo-config.json` 新增可选字段**（保持向后兼容，`serde(default, skip_serializing_if = "Option::is_none")`）：
  - `pending_legacy_import`: `{ legacy_base_dir: String, repoint_symlinks: bool }`
- **新增 Tauri IPC Commands**（注册到 `lib.rs` 并在前端 `tauri.ts` 包装）：
  - `detect_legacy_skills_manager() -> Result<LegacyInstallInfo, AppError>`
  - `migrate_from_legacy_skills_manager(options: LegacyMigrationOptions) -> Result<LegacyMigrationResult, AppError>`
- **共享逻辑复用**：
  - 将 `app_state` 中 `repoint_after_move` 拆分为可复用的公共能力：DB 路径改写（`rebase_db_paths(store, from, to)`）与链接重指（`repoint_symlinks(store, from, to)`），避免在 `legacy_migration` 中重复实现路径规范化与目录遍历逻辑。
- **前端界面入口**：
  - **Settings 迁移卡片**：位于设置页，展示探测到的旧版库路径、技能数与预设数；提供默认不勾选的「同时将 Agent 与项目符号链接切换至 Skills Master」复选框；明确告知「迁移将只读复制旧库，并在新库中自动暂停 Auto Backup 以避免双开推送冲突」；仅在当前 `Skills Master` 库为空（0 skills）时启用一键迁移按钮（非空时给出明确禁用提示，防止误覆盖已有新数据）；点击确认后执行迁移并自动调用 `restartApp` 完成切换。
  - **首次空库引导横幅**：当首页/我的技能页检测到当前库为 0 skills 且存在包含技能的旧版 `Skills Manager` 库时，顶部展示可关闭的提示条（关闭状态记录在 `localStorage["skills-master.legacyMigrationBannerDismissed"]`），提供「前往迁移」按钮直接跳转 Settings 迁移卡片（也可直接在弹窗确认）。**绝不执行静默自动迁移**。
  - **样式与国际化约束**：所有新增 UI 组件严格遵守 `AGENTS.md §5`（圆角层级、字号尺度、暗色模式配对）与 `§6`（`en.json` 与 `zh.json` 键完全对齐）。

---

## Testing Decisions

### 1. 测试原则

- 仅针对**外部可观测行为**进行验证：文件目录状态、SQLite 数据库查询结果、加解密往返、符号链接真实目标、IPC 返回结构、前端构建与 lint 校验门禁，不针对私有内部辅助函数做脆弱的白盒断言。
- 复用既有全局测试锁与路径覆盖桩（`test_base_dir_lock`、`set_test_home_dir_override`、`set_test_config_path_override`），并扩展配置目录测试桩（避免读写真实用户 `%APPDATA%`）。

### 2. 分阶段测试接缝（Seams）与既有先例

- **Phase 1 测试接缝**：
  - **配置与路径解析接缝**：参考 `central_repo::tests`，验证默认 `base_dir()`、`db_path()`、配置文件路径分别解析到 `.skills-master`、`skills-master.db`、`skills-master/repo-config.json`，并验证 `.skills-manager.lock` 与 `.skills-master.lock` 均被正确识别为可清理/忽略项。
  - **CLI 桥接接缝**：参考 `cli_bridge::tests`，验证 `skills-master-cli` 拷贝、版本校验与 `.version` 戳原子发布流程。
  - **互斥锁接缝**：参考 `repo_lock::tests`，验证 `.skills-master.lock` 位于 `base_dir` 而非 `skills_dir` 内。
  - **Git 备份协议兼容性回归**：直接运行现有 `git_backup`、`sync_metadata` 与 `merge` 测试集，确认保留 `.skills-manager/` 与 `refs/skills-manager/*` 后全量通过。
  - **全仓质量门禁**：`npm run lint`（ESLint + UI 规范 + i18n 校对）、`npm test`、`npm run build`、`cargo test --manifest-path src-tauri/Cargo.toml`。

- **Phase 2 测试接缝**：
  - **探测与并发快照接缝**（新建 `legacy_migration` 单元测试模块，使用 `tempfile::tempdir()` 构造隔离的假 home 与假 config 目录）：
    1. 探测场景：默认 `~/.skills-manager` 探测、通过旧版 `repo-config.json` 自定义 `repo_path` 探测、旧版不存在时返回 `detected: false`。
    2. **并发 WAL 快照场景（核心回归）**：在测试中保持一个对旧库 `skills-manager.db` 的活跃读写连接（开启 `WAL` 并写入未 checkpoint 事务），执行迁移准备与重启阶段切换，验证新库 `skills-master.db` 完整包含所有技能/预设/设置记录且通过 `PRAGMA integrity_check`。
    3. 加密设置兼容场景：旧库存在 `.secret.key` 与加密的 `proxy_url` / `git_backup_remote_url`，迁移后新库 `SkillStore` 可无损解密读出原明文。
    4. 路径改写与非破坏性场景：验证迁移后新库 `skills.central_path`、`source_ref`、`source_ref_resolved` 均指向 `~/.skills-master`，`auto_backup_enabled` 被强制设为 `"false"`，且旧库所有文件内容与 DB 记录字节级未发生变化。
    5. 符号链接切换边界场景（参考 `app_state::tests::repoint_after_move_rewrites_db_paths_and_only_links_into_the_old_library`）：`repoint_symlinks = false` 时 Agent 目录符号链接仍指向旧库；`repoint_symlinks = true` 时仅重指指向旧库的链接，不动指向外部无关路径的链接。
    6. 安全拒绝场景：当 `Skills Master` 当前库已有技能（非空）或源/目标指向同一规范路径时，迁移接口返回明确错误且不改动任何文件。

### 3. 人工共存端到端验收清单

1. **双开共存验收**：同时启动通过 GitHub Release Setup 安装的 `Skills Manager` 与本地构建/安装的 `Skills Master`，确认两个窗口均能正常打开、托盘区出现两个独立图标，互不触发单实例拦截。
2. **在线安全迁移验收**：保持旧版 `Skills Manager` 开启，在 `Skills Master` 设置页触发迁移（保持「切换 Agent 符号链接」未勾选），确认自动重启后：
   - `Skills Master` 展示完整技能列表、Presets、Tags 与项目列表；
   - `Skills Master` 的自动备份开关处于关闭状态并可见提示；
   - 旧版 `Skills Manager` 数据与界面工作完全正常，Agent 目录原符号链接未被改动。
3. **切流与回滚验收**：在干净新库中勾选「切换 Agent 符号链接」再次验证迁移，确认 Agent 符号链接指向 `~/.skills-master`；随后验证删除 `~/.skills-master` 与 `%APPDATA%\skills-master` 后旧版仍完好无损。

---

## Out of Scope

- **新旧程序双向实时同步**：迁移是一次性单向初始化复制，不支持在 `Skills Manager` 和 `Skills Master` 之间实时双向同步新增或修改的技能。
- **修改非空目标库的复杂合并**：Phase 2 仅支持向空库（0 skills）迁移；若用户已在 `Skills Master` 安装了新技能，需手动清理或由后续迭代单独设计冲突合并策略。
- **重命名可移植协议标识**：不修改 `skills/.skills-manager/` 目录名、`refs/skills-manager/*` git refs 或 SQLite `scenarios` 相关表名。
- **更换 GitHub OAuth App 与签名公钥**：保持现有 Device Flow Client ID；维护者自建发版所需的新 minisign 公私钥对配置及 GitHub Release 签名密钥另行在发版准备时处理，不在本需求范围内阻塞。
- **自动卸载或删除旧版 `Skills Manager`**：绝不修改、清理或卸载旧版程序及其任何文件。

---

## Further Notes

- **规范变更提示**：`AGENTS.md §4.8` 原约定保持 `productName` 为 `"skills-manager"` 以兼容上游 Homebrew/Scoop/updater；因本项目明确目标为作为独立品牌 `Skills Master` 与旧版共存，Phase 1 需在 `AGENTS.md §4.8` 与 `codewiki/fork-decisions.md` 中明确修订并记录该架构决策。
- **工作区启动前提示（给新执行窗口）**：开始实施前请先运行 `git status` 确认当前工作区状态，保留或妥善处理已有的 `AGENTS.md` / `codewiki/fork-decisions.md` 本地改动，并从最新 `main` 切出短生命周期分支 `feat/skills-master-coexist` 执行 Phase 1，涉及 `src-tauri/**` 改动后按 `AGENTS.md §8.2` 走个人 Fork PR 验证 macOS + Windows 双平台 CI。
