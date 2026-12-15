# Fork 演进与决策日志（ADR）

本文件记录从上游 `xingkongliang/skills-manager`（`v1.45.0` 基线）分叉后，本 Fork 的维护约定、痛点分析与所有架构/行为改造决策。

---

## [Fork-001] 2026-12-03 — 纳入 `AGENTS.md` 与 `codewiki/` 版本控制

- **背景**：上游仓库通过 `.gitignore` 忽略 `AGENTS.md` 与 `CLAUDE.md`，导致克隆或 Fork 后仓库中缺少维护规范与项目上下文，而 `scripts/check-ui-spec.mjs`、`scripts/check-i18n.mjs` 仍引用 `AGENTS.md` 中的规则。
- **决策**：
  1. 从 `.gitignore` 移除 `AGENTS.md`，将其纳入 Fork 版本控制。
  2. 在仓库根目录建立受版本控制的 `codewiki/` 目录（避免与 `.gitignore` 中上游私有的 `docs` 忽略规则冲突），并在 `AGENTS.md` 中强制约定每次代码/行为变更必须同步更新 `codewiki/`。
- **影响文件**：`.gitignore`、`AGENTS.md`、`codewiki/*`。

---

## [Fork-002] 2026-12-06 — 移除 `git2` `vendored-openssl` 与联网传输引擎，收敛为统一系统 Git 引擎

- **背景**：上游在 `src-tauri/Cargo.toml` 为 `git2` 开启 `features = ["vendored-openssl"]`，导致 Windows 本地构建依赖 Strawberry Perl 与 NASM（`openssl-src` 编译）；同时存在系统 `git` 与 `git2_engine` / `git2` 联网回退两套网络路径，行为与凭据来源割裂。
- **决策**：
  1. **精简 `git2` 特性**：将 `src-tauri/Cargo.toml` 中 `git2` 改为 `default-features = false`，移除 libgit2 的 HTTPS/SSH/OpenSSL 传输栈，Windows 构建仅需 Rust + MSVC。注：`Cargo.lock` 中 `libssh2-sys` 与 `openssl-probe v0.1.6` 已移除，`openssl-src` 在全目标依赖树（`cargo tree --target all`）中已无任何调用方，但 `openssl-sys` / `openssl-probe v0.2.1` 因 Linux 目标下 `reqwest`（`native-tls`）与 `rustls-native-certs` 仍保留在 `Cargo.lock` 中（Windows 不构建）。
  2. **移除 `git2` 联网引擎与回调**：删除 `src-tauri/src/core/git2_engine.rs`、`git_credentials::install_git2_credentials` 及 `git_fetcher.rs` 中的 `git2` 远程克隆/tag 克隆/`ls-remote` 回退；保留 `git2` 纯本地能力（`core/merge/`、`commands/skills.rs::upstream_absence_is_certain`、`git_fetcher.rs` 本地树比较与缓存检出）。
  3. **统一走系统 `git` + OS 凭据注入**：
     - 备份网络操作（`git_backup.rs`、`commands/git_backup.rs`、`skills-manager-cli.rs`）全部收敛至系统 `git`，将原 `sync_engine_pref` 改为 `sync_proxy_pref`（通过 `-c http.proxy=... -c https.proxy=...` 注入 `proxy_url`），保持 `RepoLock`、300s 超时控制与 `AppError::classify_git_error`；旧 DB 中残留的 `git_backup_engine = "git2"` 设置项直接无害忽略，不做破坏性迁移。
     - `git_fetcher.rs` 系统 `git` 失败时直接透传原始 `stderr`，不吞掉错误或返回假 `Ok`。
  4. **强化 GUI 启动下的 `git` 路径发现**：`git_command.rs` 优先使用 `PATH` 中的 `git`，未命中时按平台检查常见安装位置（Windows: `ProgramFiles\Git\cmd\git.exe` / `ProgramFiles(x86)\Git\cmd\git.exe` / `LOCALAPPDATA\Programs\Git\cmd\git.exe`；macOS/Linux: `/opt/homebrew/bin/git`、`/usr/local/bin/git`、`/usr/bin/git`），同时保留 `CREATE_NO_WINDOW` 与 Linux AppImage `LD_LIBRARY_PATH` 清理。
  5. **清理设置页与多语言配置**：从 `src/views/Settings.tsx` 移除 `gitEngineGit2` 开关（保留 `gitMergeEngineObject` 对象级三方合并开关），并同步删除 5 个 `src/i18n/*.json` 中的 `settings.gitEngineGit2` / `settings.gitEngineGit2Desc`。
- **取舍与前置假设**：目标机器需安装系统 `git`（绝大多数开发环境已具备，GUI 未继承终端 `PATH` 时由 `git_command.rs` 兜底发现）；`git_credentials.rs` 的 OS Keychain + `git-askpass.sh` 负责备份远端凭据，私有技能源依赖用户系统 git 凭据助手或 SSH。
- **影响文件**：`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/src/core/mod.rs`、`src-tauri/src/core/git2_engine.rs`（删除）、`src-tauri/src/core/git_credentials.rs`、`src-tauri/src/core/git_backup.rs`、`src-tauri/src/core/git_fetcher.rs`、`src-tauri/src/core/git_command.rs`、`src-tauri/src/core/auto_backup.rs`、`src-tauri/src/commands/git_backup.rs`、`src-tauri/src/bin/skills-manager-cli.rs`、`src/views/Settings.tsx`、`src/i18n/{en,zh,zh-TW,es,ko}.json`、`AGENTS.md`、`codewiki/{modules,data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-003] 2026-12-06 — 确立个人 Fork 轻量 GitHub Flow 与单向上游同步约定

- **背景**：本仓库作为个人自用 Fork 长期迭代并偶发同步上游更新，需在保留跨平台 CI（macOS + Windows）安全护栏的同时，降低单人 + AI Agent 协作的分支管理开销，并防止将本地改动误推或误提 PR 至上游仓库。
- **决策**：
  1. **明确单向上游策略与本地防误触加固**：本 Fork 通常仅单向拉取并同步上游（`upstream`）更新，不向上游提 PR；通过 `AGENTS.md` §8.1 约束推送前远端核对与 Fork 内 PR 显式 `--repo Pathto1804/skills-master`，并已在本机仓库 `.git/config` 落地 `git remote set-url --push upstream no_push`（`remote.upstream.pushurl = no_push`）与 `gh repo set-default Pathto1804/skills-master`（`remote.origin.gh-resolved = base`）两项底层保护（新克隆或换机后需重新执行）。
  2. **采用按风险分流的轻量 GitHub Flow（`AGENTS.md` §8.2）**：以 `main` 为唯一长期可构建主干；所有开发在短分支（`feat/*`、`fix/*`、`chore/*`、`docs/*`、`sync/upstream-*`）完成并在合入后清理；涉及 `src-tauri/**` 或中大型重构走 Fork 内 PR 验证双平台 CI，纯前端/文档小改本地全量验证通过后可直接合入 `main`。
  3. **区分合并策略**：Fork 自研分支优先 `Squash and Merge`（或少量语义化原子提交）以保持线性历史；上游同步分支（`sync/upstream-*`）必须保留普通 Merge Commit，维护与 `upstream/main` 的共同祖先（merge-base）。
- **影响文件**：`AGENTS.md`、`codewiki/fork-decisions.md`。

---

## [Fork-004] 2026-12-06 — 重命名为 `Skills Master` 并实现与原版 `Skills Manager` 的完整共存隔离

- **背景**：用户通过 GitHub Release Setup 安装了原版 `Skills Manager`（`productName: skills-manager`，`identifier: com.agentskills.desktop`，配置目录 `<config_dir>/skills-manager/`，默认库 `~/.skills-manager`，数据库 `skills-manager.db`）。Fork 若沿用相同应用标识与运行时路径，会导致安装覆盖、单实例锁（`single-instance`）互斥、背景 Watcher/AutoBackup/CLI 桥接互相干扰，以及自动更新把 Fork 覆盖回上游版本。
- **决策**：
  1. **品牌与运行时彻底隔离**：
     - 应用/构建标识：`productName: "skills-master"`、`identifier: "com.skillsmaster.desktop"`、窗口/托盘显示名 `Skills Master`、托盘 ID `skills-master-tray`、npm/Cargo 包名 `skills-master`、CLI 二进制与源码 `skills-master-cli`（发布至 `~/.skills-master/bin/`）。
     - 持久化与锁隔离：配置目录 `<config_dir>/skills-master/`、默认中央库 `~/.skills-master`、数据库 `skills-master.db`、互斥锁 `.skills-master.lock`、OS Keychain 服务名 `skills-master-git-backup`、Askpass 变量 `SKILLS_MASTER_ASKPASS_*`、前端 `localStorage` 前缀 `skills-master.*` / `skills-master:*`（不再读取旧 `skills-manager.*` 键，确保与老版 WebView2 视图状态完全独立）、默认 GitHub 备份仓库建议名 `skills-master-backup`。
     - 更新与仓库指向：Tauri updater `endpoints`、应用内更新检查 API、`AgentControlSetupCard` 的 `manage-skills` 源、Settings/WhatsNew/Issue 模板均切换至 `Pathto1804/skills-master`（最初为 `Pathto1804/skills-manager`，后于 `[Fork-006]` 随仓库更名同步切换）。同时移除 `ensure_central_repo` 中对 `.agent-skills` 的自动重命名兜底，避免启动时误触遗留目录。
  2. **刻意保留的协议级兼容命名**：
     - 保留中央库内 `skills/.skills-manager/` 元数据目录、`refs/skills-manager/*` 隐藏引用前缀、`# skills-manager: oversized skills...` `.gitignore` 标记、`created_by: "skills-manager"`、SQLite `scenarios*` 表名以及 GitHub OAuth Device Flow Client ID（对应授权页仍提示移除 `skills-manager`），保证历史远端 Git 备份 100% 兼容。
     - `is_regenerable`（`central_repo.rs`）与 `ensure_gitignore`（`git_backup.rs`）同时识别 `.skills-master.lock` 与 `.skills-manager.lock`，避免旧库迁移后残留锁文件阻塞清理或备份。
  3. **Updater 签名公钥说明**：
     - `src-tauri/tauri.conf.json` 在 `[Fork-004]` 阶段曾暂时沿用上游占位 `plugins.updater.pubkey`，已于 `[Fork-007]` 替换为本 Fork 独立的 minisign 公私钥对。
- **影响文件**：`package.json`、`package-lock.json`、`index.html`、`README.md`、`AGENTS.md`、`skills/manage-skills/SKILL.md`、`scripts/{prepare-release,run-rust-cli}.mjs`、`.github/workflows/release.yml`、`.github/ISSUE_TEMPLATE/{bug_report.md,config.yml}`、`src-tauri/{tauri.conf.json,Cargo.toml,Cargo.lock}`、`src-tauri/src/bin/skills-master-cli.rs`（原 `skills-manager-cli.rs`）、`src-tauri/src/{lib.rs,commands/{settings,skills}.rs,core/{central_repo,repo_lock,cli_bridge,git_credentials,git_backup,git_fetcher,github_api,skillssh_api,well_known,sync_engine,merge/apply}.rs}`、`src/{components/{AgentControlSetupCard,Sidebar,WhatsNewDialog}.tsx,context/AppContext.tsx,hooks/useSkillViewMode.ts,views/{Backup,MySkills.test,ProjectDetail,Settings}.tsx,i18n/{en,zh,zh-TW,es,ko}.json}`、`codewiki/{README,architecture,modules,data-and-sync-flows,fork-decisions}.md`。
---

## [Fork-005] 2026-12-06 — 新增面向旧版 `Skills Manager` 的非破坏性在线快照迁移功能

- **背景**：用户在共存隔离基础上需要将既有 `Skills Manager` 中的技能库、预设、标签、项目、加密配置及 OS Keychain Git 备份凭据平滑导入 `Skills Master`，同时要求不修改旧版任何文件、支持旧版后台运行中（WAL 模式）直接迁移，并在过渡期防止双开冲突。
- **决策**：
  1. **只读探测与两步原子切换**：新增 `core/legacy_migration.rs` 与 IPC 命令 `detect_legacy_skills_manager`、`migrate_from_legacy_skills_manager`。迁移阶段只读打开旧版 `skills-manager.db` 并执行 `VACUUM INTO '<new_base>/skills-master.db.migrated'`、复制 `skills/`、`scenarios/`、`.secret.key.migrated` 与 Keychain 凭据，写入 `pending_legacy_import` 后重启；重启时在打开 `SkillStore` 前原子替换 DB 与 `.secret.key`，彻底规避 Windows 下替换已打开 SQLite 句柄冲突。
  2. **共享路径改写与共存安全防线**：将 `app_state::repoint_after_move` 拆分为可复用的 `rebase_db_paths` 与 `repoint_symlinks`（通过 `dunce::simplified` + 规范路径兼容 Windows junction 与 Unix symlink）。导入后强制写入 `auto_backup_enabled = "false"`；默认 `repoint_symlinks = false` 时清空 `skill_targets` 并不触碰任何现有 Agent/项目符号链接（依托 `ReplacePolicy::NoClobber` 防止启动同步误覆写旧版链接），勾选后才执行切流重指。
  3. **显式引导、禁止静默迁移**：新增 `LegacyMigrationBanner`（空库且旧版存在技能时在 Dashboard / MySkills 展示，关闭状态存 `localStorage["skills-master.legacyMigrationBannerDismissed"]`）与 Settings 迁移卡片（仅在当前库为 0 skills 时启用迁移按钮）。
- **影响文件**：`src-tauri/src/core/{legacy_migration.rs,mod.rs,central_repo.rs,app_state.rs,skill_store.rs,git_credentials.rs}`、`src-tauri/src/{commands/settings.rs,lib.rs}`、`src/{lib/tauri.ts,components/LegacyMigrationBanner.tsx,views/{Dashboard,MySkills,Settings}.tsx,i18n/{en,zh}.json}`、`codewiki/{architecture,modules,data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-006] 2026-12-06 — 将个人 Fork GitHub 仓库更名为 `Pathto1804/skills-master` 并同步全量引用

- **背景**：应用品牌、运行时目录与 CLI 已在 `[Fork-004]` 完成向 `Skills Master` 的隔离重命名，但个人 Fork 仓库仍名为 `Pathto1804/skills-manager`，导致更新端点、仓库链接与上游 `xingkongliang/skills-manager` 同名混淆，且依赖 GitHub 改名后的隐式重定向不够稳固。
- **决策**：
  1. **远端仓库更名与本地切换**：将 GitHub 仓库由 `Pathto1804/skills-manager` 重命名为 `Pathto1804/skills-master`（保留 Fork 血缘 `parent = xingkongliang/skills-manager`），同步清空继承自上游的 `homepageUrl`，并更新本地 `origin` URL 与 `gh repo set-default Pathto1804/skills-master`（同时保持 `upstream` 与 `remote.upstream.pushurl = no_push` 不变）。
  2. **同步代码、配置与治理文档引用**：将 Tauri updater `endpoints`、`settings::check_app_update` API 与回退页、`AgentControlSetupCard` 的 `manage-skills` URL、`WhatsNewDialog`、`Settings` GitHub 链接、`.github/ISSUE_TEMPLATE/config.yml`、`AGENTS.md` 以及本文件当前指引全部切换为 `Pathto1804/skills-master`。
  3. **兼容性与前提约束**：不改动协议级内部命名（`skills/.skills-manager/`、`refs/skills-manager/*`、`scenarios*` 表等）、旧版迁移夹具及 `upstream` 指向；后续不在 `Pathto1804` 账号下新建同名 `skills-manager` 仓库，以维持 GitHub 自动重定向有效。
- **影响文件**：`src-tauri/tauri.conf.json`、`src-tauri/src/commands/settings.rs`、`src/components/{AgentControlSetupCard,WhatsNewDialog}.tsx`、`src/views/Settings.tsx`、`.github/ISSUE_TEMPLATE/config.yml`、`AGENTS.md`、`codewiki/fork-decisions.md`、`codewiki/specs/skills-master-rename-and-migration.md`、`codewiki/specs/github-repo-rename-to-skills-master.md`。

---

## [Fork-007] 2026-12-07 — 切换为自有 Tauri Updater 签名体系并裁减 Release 流水线脱离原仓库依赖

- **背景**：完成 `[Fork-006]` 仓库地址切换后，应用检查更新和端内升级的 URL 已指向 `Pathto1804/skills-master`，但仍存在三项原仓库残留依赖：`src-tauri/tauri.conf.json` 仍使用原仓库作者的 `plugins.updater.pubkey`（且本仓库缺少 `TAURI_SIGNING_PRIVATE_KEY` Secret）、`.github/workflows/release.yml` 强制要求 Apple 开发者签名/公证凭据且保留原官网 `skillsmanager.dev` 重建钩子、`Settings.tsx` 与 Issue 模板仍将下载/官网指向 `https://skillsmanager.dev`。
- **决策**：
  1. **启用独立 Updater 签名密钥**：生成 Fork 专属 minisign 公私钥对，将新公钥写入 `src-tauri/tauri.conf.json`（`plugins.updater.pubkey`），并将私钥及口令（`TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）配置到 `Pathto1804/skills-master` GitHub Secrets，本地临时密钥文件用后即清。首次切流时，已安装旧版公钥二进制的客户端需手动覆盖安装一次含新公钥的版本，此后即可使用端内自动更新。
  2. **按实际平台裁剪 `.github/workflows/release.yml`**：保留 `Windows-x64` 与 `Linux-x64` 构建目标及对应的 `verify-updater-assets` 校验（`skills-master-cli-Windows-x64.exe`、`skills-master-cli-Linux-x64` 与 `windows-x86_64` / `linux-x86_64` updater 元数据），移除无 Apple Developer ID 凭据时必败的 macOS 签名/公证步骤及上游官网 `Rebuild skillsmanager.dev`（`VERCEL_DEPLOY_HOOK_URL`）步骤。
  3. **清理官网下载跳转**：将 `src/views/Settings.tsx` 的 `WEBSITE_URL` 与 `.github/ISSUE_TEMPLATE/config.yml` 跳转指向 `https://github.com/Pathto1804/skills-master/releases`，并更新 `README.md` 明确本 Fork 的发布包与更新来源于本仓库 Releases（同时保留上游仓库归属说明）。
- **影响文件**：`src-tauri/tauri.conf.json`、`.github/workflows/release.yml`、`src/views/Settings.tsx`、`.github/ISSUE_TEMPLATE/config.yml`、`README.md`、`codewiki/fork-decisions.md`。

---

## [Fork-008] 2026-12-14 — 收口四层正交编排模型（Source / Tag / Preset / Deploy），不新增独立 `Pack` 实体

- **状态**：`accepted`（已于 `feat/skill-group-orchestration` 分支完成前后端、CLI 与测试落地）
- **背景**：现实中大量技能以仓库套件形式发布（如 `mattpocock/skills`），导入后散落中央库、缺少成组归类与整组启用路径；同时现有架构已存在 `Source`、`Tag`、`Preset` 三个半连通概念，需要决定是引入第 4 个一等持久化实体（`Pack`/`Collection`），还是打通既有模型闭环。
- **决策**：
  1. **坚持四层正交领域模型（见根目录 [CONTEXT.md](../CONTEXT.md)），不新增 `packs` 表**：
     - `Source`（只读物理上游出处）、`Tag`（轻量多对多分类）、`Preset`（纯策展技能集合，在工作区/项目通过 `PresetBar` 多组叠加部署/卸载）、`Deploy`（显式写入 Agent/Project 目录）。
     - 保持 SQLite `LATEST_VERSION = 9` 与 `.skills-manager/` 元数据结构不变，确保历史 Git Backup 与对象级三方合并（`core/merge/`）100% 兼容。
  2. **成组导入采用显式可选（Opt-in）归组，禁止静默全自动归组**：
     - 在 Git 仓库预览弹窗与本地文件夹批量导入确认弹窗中，统一提供默认关闭/留空的“打标签 / 归入新建或已有 Preset / 可选部署到 Agents”选项，并辅以仓库名/目录名快捷建议芯片；已存在技能默认取消勾选（全量已存在时默认全选以适配重装），标签采用并集合并；部署遇 `NoClobber` 冲突时部分成功容错、不回滚已导入技能。
  3. **本地批量导入统一采用 `source_ref`（父目录）+ `source_subpath`（相对子路径）**：
     - 与 Git 多技能仓库存储结构对齐，使同批本地导入技能可自动聚类于同一父目录 `Source` 组；`reimport`、更新检查与 diff 通过统一辅助函数拼接 `source_ref.join(source_subpath)` 解析，对既有 `source_subpath = None` 记录 100% 向后兼容。
  4. **CLI 与前端语义对齐**：
     - 保留 `skills install --sync` / `--sync-preset` 向后兼容；新增纯策展参数 `--tag`（可重复）、`--preset`（仅入组不写盘）与 `--create-preset`（防拼错自动建组）。
- **已权衡并放弃的备选方案**：
  - 引入独立 `Pack / Collection` 表并支持 `Preset` 嵌套引用 `Pack`（`scenario_packs`）。放弃原因：需 SQLite `v9 → v10` 迁移、扩展 `.skills-manager/` 协议与对象级三方合并引擎（破坏旧备份互通），且显著扩大后续同步上游 `skills-manager` 的合并冲突面；对当前“成组导入 + 整组归类 + 一键叠加启用”的核心痛点属于过度设计。
- **后果与边界**：
  - `Preset` 不支持嵌套联动；若外部仓库上游后续新增了之前未安装的技能，需用户再次预览该仓库（新增项默认勾选、已有项默认跳过）或后续按需扩展“按 Source 扫描新增技能”。
- **影响文件**：`CONTEXT.md`、`skills/manage-skills/SKILL.md`、`src-tauri/src/{lib.rs,bin/skills-master-cli.rs,core/skill_store.rs,commands/{skills,presets}.rs}`、`src/{lib/{batchImport,skillGroups,skillRows,tauri}.ts,hooks/{useMultiSelect,useSkillViewMode}.ts,components/{AddSkillsSheet,BatchImportDialog,CreatePresetDialog,PresetPicker,SkillGroupHeader}.tsx,views/{InstallSkills,MySkills}.tsx,i18n/{en,zh}.json}`、`codewiki/{modules,data-and-sync-flows,fork-decisions}.md`及对应 Rust/Vitest 单测文件。

---

## [Fork-009] 2026-12-15 — 重建独立 SemVer 版本管理（`0.1.0` 起步）、清理上游 tag 与移除 `star-history`

- **背景**：Fork 基线虽自上游 `v1.45.0` 分叉，但 `Pathto1804/skills-master` 尚无任何独立 Release，而 `origin` 上继承了上游 94 个 `v1.*` tag，且仍残留 `prepare-release.yml`（会生成空 CHANGELOG 模板并直推 `main`）与上游 `assets/star-history.svg` 生成脚本。若继续沿用 `1.45.0`，版本号既不能反映 Fork 自身演进阶段，又会在发版比较区间（`PREV_TAG`）与 tag 命名上与上游冲突。
- **决策**：
  1. **独立 SemVer 从 `0.1.0` 起步（无预发布后缀）**：将 5 处版本声明（`package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`）重置为 `0.1.0`；仅使用 `MAJOR.MINOR.PATCH`（兼容前端 `compareVersions` 纯数字解析并满足 Windows MSI `255.255.65535` 上限），测试预发布使用 GitHub Draft Release；满足"端内自动更新闭环验证 + CLI `--json` 稳定 + 连续两次发版绿灯"三条后晋升 `1.0.0`。
  2. **区分应用版本与共享协议版本**：数据库 `LATEST_VERSION = 9`、`sync_metadata.rs`（`SCHEMA_VERSION = 1`、`APP_MIN_VERSION = "2.0.0"`）与 `merge/protocol.rs`（`MERGE_PROTOCOL_VERSION = 2`）继续与上游共用，Fork 不独立递增，也不得将 `app_min_version` 与 Fork `0.x` 应用版本比较。
  3. **单一手工发版链路与强校验门禁**：删除 `assets/star-history.svg`、`scripts/gen-star-history.py`、`scripts/fonts/*` 及 `.github/workflows/prepare-release.yml`（历史文档 `codewiki/specs/github-repo-rename-to-skills-master.md` 原样保留）；修复 `scripts/prepare-release.mjs` 在 Windows CRLF 下的 `Cargo.toml`/`Cargo.lock` 匹配；新增 `scripts/check-version.mjs` 接入 `npm run lint` 与 `release.yml`（`--tag` 模式校验包名、5 文件一致、tag 匹配及两份 CHANGELOG 非空），并改用 `sort -V` 在已合入 tag 中严格取前一个版本。
  4. **重写 CHANGELOG 并单测对齐**：清空上游历史，保留 `v1.45.0` 上游基线回链，从 `[0.1.0]` 起记录 Fork 变更；同步放宽 `src/lib/changelog.test.ts` 的最小条目数断言（`> 0`）。
  5. **清理上游 tag 与隔离上游 fetch**：删除 `origin` 与本地继承的 94 个上游 `v1.*` tag，配置 `remote.upstream.tagopt --no-tags` 与 `+refs/tags/*:refs/tags/upstream/*`（新克隆需重新配置），彻底消除与 Fork `v*` tag 的碰撞。
  6. **旧版迁移版本兼容护栏**：在 `legacy_migration.rs` 探测与迁移阶段校验旧库 `PRAGMA user_version <= migrations::LATEST_VERSION`（超版本拒绝迁移并提示先升级 Skills Master），并在 `VACUUM INTO` 生成的暂存库中删除上游 `whats_new_seen_version` 键。
- **影响文件**：`package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`CHANGELOG.md`、`CHANGELOG-zh.md`、`src/lib/changelog.test.ts`、`scripts/{check-version.mjs,prepare-release.mjs}`、`.github/workflows/release.yml`、`src-tauri/src/core/{migrations.rs,legacy_migration.rs}`、`README.md`、`AGENTS.md`、`REVIEW.md`、`codewiki/{README,modules,data-and-sync-flows,fork-decisions}.md`（并删除 `assets/star-history.svg`、`scripts/gen-star-history.py`、`scripts/fonts/*`、`.github/workflows/prepare-release.yml`）。

---

## [Fork-010] 2026-12-15 — 优化 PR 阶段 CI 矩阵：分流 macOS 排队并补充并发与路径门禁

- **背景**：GitHub Actions 免费层 `macos-latest`（arm64）Runner 长期存在容量排队阻塞（如 PR #7 中 Linux `3m48s`、Windows `8m34s` 已通过而 macOS 持续 `queued` 超过 12 分钟），且本 Fork 自 `[Fork-007]` 起仅发布 `Windows-x64` 与 `Linux-x64` 安装包；同时 `frontend.yml` 路径过滤遗漏了 `CHANGELOG*.md` 与 `scripts/check-{i18n,version}.mjs`。
- **决策**：
  1. **PR 分流 `macOS`**：将 `.github/workflows/test.yml` 的 `rust-tests` 拆分为 `windows-tests` 与 `macos-tests`（保留与 `linux-tests` 一致的作业显示名）；PR 默认仅阻断 `Linux` 与 `Windows`，`macOS` 仅在合入 `main` 后、`workflow_dispatch` 或 PR 带有 `run-macos` 标签时运行。
  2. **PR 级并发取消**：在 `test.yml` 与 `frontend.yml` 均配置 `concurrency`（按 PR 编号或分支分组），仅在 `pull_request` 事件自动取消旧提交的在途运行，避免连续合入 `main` 时互相中断。
  3. **补齐前端 CI 触发路径**：将 `CHANGELOG.md`、`CHANGELOG-zh.md`、`scripts/check-i18n.mjs`、`scripts/check-version.mjs` 纳入 `frontend.yml` 触发路径，确保版本或日志改动必走前端测试与版本校验。
- **影响文件**：`.github/workflows/{test,frontend}.yml`、`AGENTS.md`、`codewiki/fork-decisions.md`。
