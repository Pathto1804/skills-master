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

---

## [Fork-011] 2026-12-15 — 解耦技能库、Preset 与显式部署模型，退场 GUI 隐式 `active_scenario` 同步

- **状态**：`accepted`（**Phase 1、Phase 2 已合入 `main`；Phase 3 已于 `feat/workspace-consistency-batch-ops` 落地**，详见 [codewiki/specs/skills-management-decoupling-refactor.md](./specs/skills-management-decoupling-refactor.md)）
- **背景**：应用从早期单激活场景（`active_scenario`）向多 Preset 叠加模型演进后处于半迁移状态，导致 9 类隐性体验撕裂：
  1. 「技能库」（`/my-skills`）与侧边栏 Preset 列表共用同一路由并强制绑定 `viewedPreset`，列表重排、开关含义、拖拽与侧边栏双高亮全部受限于隐形 Preset；
  2. 技能卡片右上角大开关改 Preset 成员（不写盘）、右下角 `SyncDots` 改真实部署（立刻写盘），而详情页右侧 Agent 开关仅当 `viewedPreset === activePreset` 时才写盘，形成“意图 vs 事实”双重分裂；
  3. 后台隐式 `active_scenario` 会在每次启动（`ensure_default_startup_scenario`）或设置页开启 Agent / 改路径时静默写盘，甚至强造 `Default` Preset，直接违背产品「显式部署、绝不自动同步」承诺；
  4. `PresetBar` 卸载会误伤其他已完全激活 Preset 共享的技能；项目页 `PresetBar` 与 `AddSkillsSheet` 目标 Agent 不一致；侧边栏数字与工作区磁盘数口径打架、Agent 排序双源（`localStorage` vs SQLite `tool_order`）；工作区已纳管技能详情残缺且批量操作缺少批量卸载与批量归入指定 Preset。
- **决策**：
  1. **三层路由与心智彻底解耦（Phase 1）**：
     - `/my-skills` 成为纯粹的全量「技能库」，彻底脱离 `viewedPreset`：状态分段器改为「全部 / 已部署 / 未部署」，新增 `PresetPicker`（含“未归入任何 Preset”）与显式排序（按名称 / 最近更新 / 已部署优先），移除卡片 Preset 开关与库内拖拽；卡片左上圆点表达真实全局部署状态，底部左侧显示所属 Preset 徽章，右侧保留 `SyncDots`；
     - 新增专属路由 `/presets/:presetId`：默认纯成员视图（支持拖拽排序与右上角移出成员），提供「+ 添加技能」侧边抽屉与顶部轻量全局 Agents 部署/卸载动作栏；侧边栏实现路由互斥高亮。
  2. **统一详情面板与退场 GUI 隐式 `active_scenario`（Phase 2）**：
     - `SkillDetailPanel` 固定为「全局 Agents 真实部署开关（立刻写盘）→ 所属 Presets 多选（纯编组）→ 项目工作区 → 来源与路径」四段式；在「全局工作区」点开已纳管技能时直接复用同一面板并按需叠加当前 Agent 本地差异横幅与本地/中央库 Diff；
     - 停止 GUI 启动自动同步（`app_state.rs` 启动阶段仅保留 `resync_targets_to_sync_mode` 与路径修复，不再调用 `ensure_default_startup_scenario` 写盘或强造 `Default` Preset）；设置页修改 Agent 路径改为迁移该 Agent 原先已部署的 `skill_targets`，重新启用 Agent 零静默写盘；新机从 Git 备份恢复后仅入库并显式引导部署；
     - **零协议破坏边界**：保留 SQLite `LATEST_VERSION = 9`、`active_scenario` 表、`scenario_skill_tools` 表及 `.skills-manager/scenarios/*.json` 的 `tool_toggles` 序列化字段原样不动，保证 Git Backup 与旧版迁移 100% 兼容；`skills-master-cli` 保留既有 `presets use` / `skills sync` 显式命令向后兼容（但不强行自动新建 `Default` Preset），后端 `sync_skill_to_tool` / `unsync_skill_from_tool` / `apply_skills_to_tools` 不再回写 `active_scenario` 的 `scenario_skill_tools`。
  3. **工作区一致性与批量操作闭环（Phase 3）**：
     - **重叠 Preset 卸载保护**：在 `PresetBar` 与系统托盘卸载 Preset A 时，自动跳过仍被其他已完全激活（`active`）Preset 持有的共享技能，并在 Toast 明示保留项；
     - **项目页目标一致**：`ProjectDetail` 的 `PresetBar` 与 `AddSkillsSheet` 共享 `lastUsedExportAgents`（首次回退默认导出 Agents）并在 `PresetBar` 前置展示当前目标 Agent；
     - **单一数据源**：废除侧边栏 `localStorage` Agent 排序，统一收敛至 SQLite `tool_order`；由 `AppContext` 维护共享 `agentDiskCounts` 供侧边栏与 `WorkspaceView` 共用；
     - **批量对称补齐**：技能库多选与组头支持「批量归入/移出指定 Preset（含另存为新 Preset）」，`BatchSyncAgentDialog` 升级为显式「部署到 Agent / 从 Agent 卸载」双模式，并清理扫描导入页过期文案。
- **已权衡并放弃的备选方案**：
  - **在 `/my-skills` 内继续通过清空 `viewedPreset` 或增加 URL 参数止血**：放弃原因——无法消除幽灵 `active_scenario` 重启复活与详情页假开关的根因。
  - **全栈物理删除 `active_scenario` 与 `scenario_skill_tools` 表并破坏 CLI 兼容**：放弃原因——违背 `AGENTS.md §4.8` 共用 Schema `LATEST_VERSION = 9` 与 `.skills-manager/` 协议约束，且破坏既有 CLI 脚本与上游同步合并基线。
  - **保留“可选自动同步主 Preset”开关**：放弃原因——维持双重心理模型，用户明确选择全显式部署原则。
- **后果与边界**：
  - 用户从空白机恢复 Git 备份后不会自动往 Agent 目录写入文件，需通过引导去工作区或 Preset 页手动点一次部署；
  - 若旧用户曾依赖 `scenario_skill_tools` 做“单 Preset 内分 Agent 开关”，GUI 不再暴露该粒度，改以“按需拆 Preset + 技能详情真实 Agent 开关微调”替代。
- **落地进度与影响范围**：
  - **Phase 1（已落地并合入 `main`）**：`CONTEXT.md`、`codewiki/{architecture,modules,fork-decisions}.md`、`codewiki/specs/skills-management-decoupling-refactor.md`、`src/{App.tsx,context/AppContext.tsx,lib/skillPickerStatus.ts,views/{MySkills.tsx,PresetDetail.tsx},components/{Sidebar.tsx,CommandPalette.tsx,PresetPicker.tsx,SkillGroupHeader.tsx,SkillPickerRow.tsx,AddSkillsSheet.tsx,AddSkillsToPresetSheet.tsx,PresetDeployDialog.tsx,SortableSkillItem.tsx},i18n/{en,zh,zh-TW,es,ko}.json}` 及对应 Vitest 单测。
  - **Phase 2（已落地并合入 `main`）**：`src/{context/AppContext.tsx,hooks/useSkillDetailActions.tsx,lib/localSkillStatus.ts,components/{SkillDetailPanel.tsx,SkillDetailPanel.test.tsx,SkillProjectsSection.tsx},views/{MySkills.tsx,PresetDetail.tsx,WorkspaceView.tsx,WorkspaceView.test.tsx},i18n/{en,zh}.json}`、`src-tauri/src/{core/{app_state,scenario_service,sync_metadata}.rs,commands/{sync,tools,presets}.rs,bin/skills-master-cli.rs}`、`codewiki/{architecture,modules,data-and-sync-flows,fork-decisions}.md`。
  - **Phase 3（已落地，分支 `feat/workspace-consistency-batch-ops`）**：`src/{context/AppContext.tsx,lib/{presetOverlap.ts,presetOverlap.test.ts},components/{PresetBar.tsx,PresetBar.test.tsx,PresetDeployDialog.tsx,PresetDeployDialog.test.tsx,Sidebar.tsx,Sidebar.test.tsx,BatchPresetDialog.tsx,BatchPresetDialog.test.tsx,BatchSyncAgentDialog.tsx,BatchSyncAgentDialog.test.tsx,SkillGroupHeader.tsx},views/{MySkills.tsx,ProjectDetail.tsx,ProjectDetail.test.tsx,WorkspaceView.tsx,Settings.tsx},i18n/{en,zh,zh-TW,es,ko}.json}`、`src-tauri/src/lib.rs`、`codewiki/{architecture,modules,data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-012] 2026-12-16 — 网络代理升级为三态模式并支持「沿用系统代理」

- **状态**：`accepted`（于 `feat/system-proxy` 分支落地，依据 [codewiki/specs/system-proxy-support.md](./specs/system-proxy-support.md)）
- **背景**：旧版仅提供单一代理地址并标称“留空则直连”，但 `reqwest` 默认仍走系统代理/环境变量，而系统 `git` 既不读 OS 系统代理也不屏蔽 `~/.gitconfig`；留空语义割裂、桌面代理工具开启系统代理时需手工复制端口、旧版 `git clone -c` 可能把代理永久写入私有缓存仓库 `.git/config`，且 `reqwest` 未启用 `socks` feature 导致 `socks5://` 静默失效。
- **决策**：
  1. **持久化零 Schema 变更**：保持 SQLite `LATEST_VERSION = 9`、`sync_metadata` `SCHEMA_VERSION = 1` 与 `MERGE_PROTOCOL_VERSION = 2`；新增非敏感 `settings` 键 `proxy_mode`（`system`/`manual`/`direct`），保留加密键 `proxy_url`。`SkillStore::proxy_config()` 统一收口推导：`proxy_mode` 缺失或非法时，`proxy_url` 非空推导为 `manual`，否则为 `system`；切换模式保留已保存的手动地址。所有后端命令、后台更新器、托盘与 CLI 不再绕过该入口。
  2. **单一代理解析模块 `core/proxy.rs`**：每次网络操作前动态探测，优先级为进程环境变量（`HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`/`NO_PROXY`，大小写兼容）→ OS 系统代理（Windows 注册表 `ProxyEnable`/`ProxyServer`/`ProxyOverride`/`AutoConfigURL`；macOS `scutil --proxy`；Linux `gsettings` manual）→ 无命中。Windows 支持单地址补全 `http://`、带协议头地址与分号多协议映射（`socks=` 规范化为 `socks5://`），`<local>` 展开为 `localhost,127.0.0.1,::1`。
  3. **四条网络出口统一接入**：`reqwest` builder 适配（`direct`/`manual` 显式 `no_proxy()`，`manual` 支持 `socks5://`/`socks5h://`；`system` 优先原生 `system-proxy`，对 Linux gsettings 或仅 SOCKS 等未覆盖来源显式注入解析结果与 `NoProxy`）；系统 `git` 统一在子命令前注入 `-c` 并配合子进程局部环境（`direct` 空 `http.proxy=`/`https.proxy=` + 移除 6 个代理环境变量；`manual` 前置 URL；`system` 动态命中时按协议注入并设置 `NO_PROXY`，未命中不注入以保留用户 `~/.gitconfig`）；端内 updater 通过 `get_proxy_status` 获取 `updater_proxy` 建议；CLI 自动共享 `SkillStore::proxy_config()` 与 `sync_proxy_pref`。
  4. **绝对隔离与缓存清理守卫**：绝不修改 `~/.gitconfig`、系统 gitconfig、用户项目 `.git/config` 或宿主环境变量。`git_fetcher` 所有 `clone` 将 `-c` 置于子命令前；复用私有缓存前经 `central_repo::cache_dir()` 规范路径守卫，仅对 `cache/` 内目录执行 `git config --local --unset-all http.proxy/https.proxy`，越界路径明确拒绝。
  5. **设置页与多语言**：复用 `app-segmented` 三态控件；`system`/`direct` 点击即持久化，`manual` 无已保存地址时仅展开输入框、空地址拒绝保存并提示，有已保存地址时立即持久化；`system` 下展示实时探测地址与来源徽标、无代理状态、刷新按钮及仅在无固定代理时出现的 PAC 不支持提示（不执行 PAC 脚本）。同步更新五个 locale 与前端纯逻辑单测。
- **依赖变更（用户预授权）**：`[target.'cfg(windows)'.dependencies]` 新增 `windows-registry = "0.6"`（复用 `Cargo.lock` 已锁定版本，零新增外部包）；`reqwest` 增加 `"socks"` feature。
- **边界与放弃项**：不执行 `AutoConfigURL` PAC 脚本；`@tauri-apps/plugin-updater` 2.10.0 前端无 `noProxy` 字段，`direct` 模式不强制插件离线直连（保持省略 `proxy`）；不接管 WebView 内嵌头像等系统原生网络请求；不新增连通性测试按钮；不调整任何数据库 Schema 或同步元数据格式。
- **影响文件**：`src-tauri/Cargo.toml`、`src-tauri/src/{core/{proxy.rs,mod.rs,skill_store.rs,git_backup.rs,git_fetcher.rs,skillssh_api.rs,well_known.rs,github_api.rs,skill_auto_updater.rs},commands/{settings.rs,skills.rs,git_backup.rs,browse.rs},bin/skills-master-cli.rs,lib.rs}`、`src/{lib/{tauri.ts,proxyConfig.ts,proxyConfig.test.ts},views/Settings.tsx,i18n/{en,zh,zh-TW,es,ko}.json}`、`codewiki/{modules,data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-013] 2026-12-16 — Preset 部署弹窗按入口精确预选并收口为默认空选 Opt-in

- **状态**：`accepted`（于 `fix/preset-deploy-initial-selection` 分支落地，依据 [codewiki/specs/preset-deploy-dialog-initial-selection.md](./specs/preset-deploy-dialog-initial-selection.md)）
- **背景**：Preset 专属页点击「Agent 覆盖」中的任意 Agent 胶囊时，`PresetDeployDialog` 忽略点击目标并默认全选全部已启用 Coding Agents（且不选任何 Lobster Agent），导致多 Agent 场景下用户需繁琐反选、误触批量写盘/卸载风险高，且与中央技能库 `BatchSyncAgentDialog` / `BatchImportDialog` 的显式 Opt-in 原则不一致。
- **决策**（方案 A，保留 `PresetDeployDialog` 显式双按钮模型）：
  1. **按入口精确预选**：`PresetDetail` 记录本次打开弹窗的 `deployInitialToolKey`，点击 Agent 覆盖胶囊时传入对应 `tool.key`，点击头部「部署…」时显式置为 `null`，关闭弹窗时重置为 `null` 以隔离跨次打开状态。
  2. **默认空选 Opt-in**：`PresetDeployDialog` 接收可选 `initialToolKey?: string | null`，内部挂载键包含 `preset.id` 与 `initialToolKey ?? ""`；仅当 `initialToolKey` 命中当前已安装且启用的 `enabledTools` 时初始选中该单个 Agent（Coding / Lobster 一视同仁），否则初始选中集合为空，底部部署/卸载按钮保持禁用直到用户显式勾选。
  3. **保持不变**：显式部署/卸载执行、重叠 Preset 卸载保护、全部受保护 Toast、加载锁与 Escape 关闭等既有行为零改动；不改动 Rust 后端、SQLite Schema、`.skills-manager/` 元数据、i18n 键或 `BatchSyncAgentDialog` / `BatchImportDialog` / `PresetBar` / `ProjectDetail`。
- **影响文件**：`src/components/{PresetDeployDialog.tsx,PresetDeployDialog.test.tsx}`、`src/views/{PresetDetail.tsx,PresetDetail.test.tsx}`、`codewiki/{modules.md,fork-decisions.md}`、`codewiki/specs/preset-deploy-dialog-initial-selection.md`。

---

## [Fork-014] 2026-12-16 — 应用更新检查双源防限流、错误提示解耦与端内更新器系统代理透传

- **状态**：`accepted`（于 `fix/app-update-check-and-updater-proxy` 分支落地，依据 [codewiki/specs/app-update-check-and-updater-proxy.md](./specs/app-update-check-and-updater-proxy.md)）
- **背景**：设置页「检查更新」在共享代理出口 IP 下频繁报 `自动更新失败，正在跳转下载页…`，实测归因为三处叠加缺陷：① 检查更新仅匿名请求 `api.github.com/repos/Pathto1804/skills-master/releases/latest`（GitHub 按出口 IP 限 60 次/小时），共享代理节点极易在数分钟内耗尽配额并返回 `HTTP 403`，后端不校验 HTTP 状态码、无限流分类与回退源，直接抛出失真的 `No tag_name in response`（而 Release CI 产出的 `releases/latest/download/latest.json` 在同一节点仍稳定返回 `200`）；② 前端「检查更新」失败路径复用了端内安装更新的 `settings.updateError` 文案，检查更新既未执行自动更新也不会跳转下载页，且直接吞掉后端返回的错误对象（无日志、无详情展示）；③ `tauri-plugin-updater v2.10.0` 编译的 `reqwest v0.13.2` 仅启用 `json`/`rustls-no-provider`/`stream`、未启用 `system-proxy`，`[Fork-012]` 三态代理仅在 Linux 或纯 SOCKS 场景显式传 `updater_proxy`，导致 Windows/macOS「沿用系统代理」用户的端内下载实际无法走系统代理。
- **决策**：
  1. **检查更新升级为双源（`commands/settings.rs`）**：`check_app_update` 的命令名、入参与 `AppUpdateInfo` 返回结构保持字节兼容，复用 `SkillStore::proxy_config()` 与 `skillssh_api::build_http_client(&proxy_config, 15)`；主源为 `https://github.com/Pathto1804/skills-master/releases/latest/download/latest.json`（与 Tauri Updater 端点、Release CI 门禁同源，零 `api.github.com` 匿名限流），仅接受 `2xx`、解析 `version`（去空白与可选 `v`/`V` 前缀）并拼出 `https://github.com/Pathto1804/skills-master/releases/tag/v{version}`；仅当主源请求失败、非 `2xx` 或缺少有效版本号时先 `log::warn!` 记录原因，再回退 `api.github.com/repos/Pathto1804/skills-master/releases/latest`（带 `Accept: application/vnd.github+json` 与 `X-GitHub-Api-Version: 2022-11-28`），且解析前显式校验状态码：`403`/`429` 且 `x-ratelimit-remaining` 为 `0` 或正文含 `rate limit` 归类为限流错误，其他非 `2xx` 返回带状态码的网络错误；**错误归并优先级**为主源传输层失败（断网、DNS、超时、代理不可达）而回退仅限流失败时上报主源网络错误，主源 `404`/无有效版本而回退也失败时上报回退错误，避免把断网误诊为 GitHub 限流。
  2. **检查更新错误提示与端内安装解耦（`src/views/Settings.tsx`、`src/i18n/{en,zh}.json`）**：新增 `settings.checkUpdateError`（中文 `检查更新失败。` / 英文 `Failed to check for updates.`），`settings.updateError`（`自动更新失败，正在跳转下载页…`）保留专供 `handleAutoUpdate`；检查更新失败时 `console.error` 输出原始错误、经 `getErrorMessage` 提取可读详情并以 Sonner `toast.error(t("settings.checkUpdateError"), { description: detail || undefined })` 展示，绝不调用 `openUrl` 打开浏览器下载页，错误不再被静默吞掉。
  3. **端内更新器系统代理透传（`core/proxy.rs`）**：`ProxyMode::System` 下 `updater_proxy_for_system` 不再依赖插件自身读取代理，只要动态探测的 `SystemProxySnapshot` 命中任意固定代理（`ProxySource::Env` 或 `ProxySource::Os`，HTTP/HTTPS/SOCKS，Windows/macOS/Linux 全平台）即按 `https → http → socks` 优先级返回代理 URL，未命中固定代理（含仅 `pac_url`）返回 `None`；主应用 `reqwest 0.12.28` 已启用 `system-proxy` 与 `socks`，`should_inject_http_proxy_explicitly` 与 `configure_blocking_client_builder` 维持 `[Fork-012]` 既有逻辑不变。
  4. **SOCKS-only 端内安装边界**：插件内置 `reqwest v0.13.2` 同样未启用 `socks`，系统仅配置纯 SOCKS 代理时端内下载安装仍可能失败，继续由前端既有失败回退打开浏览器下载页兜底；不新增 Cargo 依赖、不覆写上游 crate feature、不修改 `tauri.conf.json` 的 `endpoints` / `pubkey`。
- **零 Schema / 零协议破坏**：SQLite `LATEST_VERSION = 9`、`.skills-manager/` 元数据、`sync_metadata` `SCHEMA_VERSION = 1` 与 `MERGE_PROTOCOL_VERSION = 2` 均不变；不引入 GitHub OAuth/PAT 认证头或用户 Token 配置，不改应用版本号与 `CHANGELOG`。
- **影响文件**：`src-tauri/src/{commands/settings.rs,core/proxy.rs}`、`src/views/Settings.tsx`、`src/i18n/{en,zh}.json`、`codewiki/{data-and-sync-flows,fork-decisions}.md`、`codewiki/specs/app-update-check-and-updater-proxy.md`。

---

## [Fork-015] 2026-12-16 — Windows NSIS 安装程序支持单用户/全用户切换、提权与中英文向导

- **状态**：`accepted`（于 `feat/nsis-install-mode-both` 分支落地，依据 [codewiki/specs/windows-nsis-install-mode-both.md](./specs/windows-nsis-install-mode-both.md)）
- **背景**：此前 `src-tauri/tauri.conf.json` 未显式配置 `bundle.windows.nsis`，导致 Windows `*-setup.exe`（NSIS）沿用默认 `currentUser` 模式与纯英文向导：安装作用域锁定在当前用户目录（`%LOCALAPPDATA%\skills-master`、`HKCU`），无法在 `setup.exe` 向导中选择「为此电脑所有用户安装」并提权安装至 `C:\Program Files\skills-master`（`HKLM`），同时中文 Windows 用户也缺少简体中文安装向导体验。
- **决策**：
  1. **启用 NSIS 双模式安装与自动提权**：在 `src-tauri/tauri.conf.json` 的 `bundle.windows.nsis` 中设置 `"installMode": "both"`，使单份 `*-setup.exe` 在安装向导中提供「仅为当前用户安装」（默认 `%LOCALAPPDATA%\skills-master`、`HKCU`）与「为此电脑所有用户安装」（默认 `C:\Program Files\skills-master`、`HKLM`）二选一，并保留自定义安装目录/盘符能力；零自定义 `.nsi` 模板，零 Rust/前端运行时改动。
  2. **内置中英文向导且无多余语言弹窗**：设置 `"languages": ["English", "SimpChinese"]`，复用 Tauri Bundler 内置语言包，保持 `displayLanguageSelector` 默认关闭（`false`）；简体中文 Windows 自动显示简体中文向导，英文及其他系统语言自动兜底英文。
  3. **保持多格式隔离、更新器模式与运行时边界**：保持 `bundle.targets: "all"`（NSIS `*-setup.exe` 与 WiX `*.msi` 并行构建）与 `createUpdaterArtifacts: true` 不变，线上 `latest.json` 继续通过 `windows-x86_64-nsis` 与 `windows-x86_64-msi` 隔离更新来源；保持 Tauri Updater 在 Windows 下的默认 `passive` 执行模式（绝不改为 `quiet`）；所有运行时可写数据（SQLite、配置、中央技能库、CLI 桥接副本）仍位于用户目录，安装目录保持只读访问，普通用户权限运行 `Program Files` 下的应用零权限冲突。不改动版本号、CHANGELOG、SQLite Schema 或 `.skills-manager/` 元数据。
- **UAC 权衡与旧版切换提醒**：
  - **UAC 行为权衡**：NSIS `installMode: "both"` 在安装包启动时统一请求管理员权限，因此即使安装时选择「仅为当前用户」，首次安装与后续端内自动更新（`passive` 模式）均会触发一次 UAC 确认；若用户取消 UAC 或缺少管理员权限，端内更新将沿用既有失败提示并回退打开 Release 下载页。
  - **旧版 `HKCU` → `HKLM` 切换提醒**：已通过 `v0.1.0`/`v0.1.1`（`currentUser` / `HKCU`）安装的用户，若希望改为「所有用户（`HKLM`）」安装，应先卸载旧版再运行新版 `*-setup.exe`，避免 Windows 应用列表与开始菜单中出现两份并存条目；若继续选择「仅为当前用户」或通过端内自动更新，则会直接覆盖原 `HKCU` 安装。
- **回滚方式**：如需恢复零 UAC 无感自动更新，仅需移除 `src-tauri/tauri.conf.json` 中的 `bundle.windows.nsis.installMode`（回归默认 `currentUser`），零数据迁移、零破坏性影响。
- **影响文件**：`src-tauri/tauri.conf.json`、`codewiki/fork-decisions.md`、`codewiki/specs/windows-nsis-install-mode-both.md`。

---

## [Fork-016] 2026-12-16 — PR CI 与 Release 流水线提速优化（缓存修复、编译去重与 `main`-scoped 发版缓存）

- **状态**：`accepted`（于 `chore/ci-and-release-speedup` 分支落地 Phase 1 + Phase 2，依据 [codewiki/specs/ci-and-release-speedup.md](./specs/ci-and-release-speedup.md)）
- **背景与实测基线**：
  - **PR `Test` Rust 缓存 0% 命中**：原工作流锁定 `swatinem/rust-cache@v2.9.1`，早于 Cargo V2 build-dir 布局变更（`rustc 1.100.1`），导致每次下载解压 651MB（Windows）/ 731MB（Linux）后仍全量重编 **272/272（Windows）** 与 **365/366（Linux）** 个 crate，Windows PR 耗时 `6m15s – 7m06s`（编译 `3m17s – 4m12s` + 测试 `2m09s`），Linux PR 耗时 `2m58s – 4m11s`（编译 `1m45s – 2m43s` + 测试 `25s`）。
  - **PR `Frontend` 开销**：`1m53s`（其中 `npm ci` `57s`）。
  - **Release 三重编译与零缓存**：`v0.1.1` 发布耗时 `17m37s（Windows）/ 9m04s（Linux）`（含 Windows `dev`-profile `cargo check` `3m39s` + 独立 CLI release `8m14s` + Tauri 重编与打包 `3m50s`），`v0.1.2` 耗时 `13m10s（Windows）/ 12m53s（Linux）`；且 `save-if: false` 叠加 `refs/tags/*` 缓存作用域隔离导致每次发版从零编译 ~500 个 release crate。
  - **非目标平台与次要开销**：本 Fork 仅发布 Windows/Linux（`[Fork-007]`），但 `macos-tests` 随每次 `push: main` 自动触发，频繁因 macOS arm64 免费队列拥堵超时标红并与发版抢占并发；`app_lib` 仍声明移动端 `staticlib`/`cdylib`；Windows Runner 缺少 Defender 目录排除。
- **决策（Phase 1 + Phase 2，零外部服务/零新增密钥/零破坏现有链路）**：
  1. **统一升级并锁定 `swatinem/rust-cache@v2.9.2`**：`test.yml` 与 `release.yml` 全部锁定至 `v2.9.2`（提交 SHA `6323deb102c322ba6fcbdcafc7e3dddab59af2b6`），修复 Cargo V2 build-dir 缓存失效；**刻意避开 `v2.9.3`** 以规避其超过 7 天局部匹配缓存被整批误清的上游回归（`Swatinem/rust-cache#408`）。
  2. **消除 Release 三重编译并补齐 CLI 强校验**：从 `release.yml` 移除历史遗留的 `Windows smoke check` 与前置独立 `Build CLI binary` 步骤，依托 Tauri 构建自动注入 `--features tauri/custom-protocol --bins` 在单次 Cargo release 编译中同步产出桌面端与 `skills-master-cli[.exe]`；构建后无论干跑或正式发版均执行显式 `Verify CLI binary and version` 守卫（校验存在性、可执行权限及 `--version` 包含 `package.json` 版本号），失败即阻断上传与发布。
  3. **桌面库瘦身与 Runner 系统开销优化**：将 `src-tauri/Cargo.toml` 中 `[lib].crate-type` 从 `["staticlib", "cdylib", "rlib"]` 精简为 `["rlib"]`；Windows CI/Release Job 增加容错（`continue-on-error: true`）Windows Defender 目录排除（工作区、临时目录与 Cargo 目录）；Linux `apt-get install` 启用 `--no-install-recommends`；前端与发布工作流 `npm ci` 启用 `--prefer-offline --no-audit --no-fund`。
  4. **收口 `macos-tests` 触发策略**：将 `test.yml` 中 `macos-tests` 调整为仅在 `workflow_dispatch` 或 PR 携带 `run-macos` 标签时运行，不再随 `push: main` 自动触发；`windows-tests` 与 `linux-tests` 继续在 `push: main` 上刷新双平台依赖缓存。
  5. **打通 `main`-scoped 跨版本 Release 缓存（Phase 2，双入口向后兼容）**：
     - 在 `release.yml` 新增轻量前置门禁 Job `prepare` 与可选输入 `inputs.release_tag`：
       - **无 tag 干跑（`workflow_dispatch`, `release_tag=""`）**：执行 `npm run release:check`、双平台 `Build with Tauri (dry-run)`（不传 `GITHUB_TOKEN`/`tagName`/`releaseName`）与 CLI 版本校验，不创建 tag/Release，在 `refs/heads/main` 上保存 `shared-key: release-${{ matrix.label }}` 热缓存。
       - **正式发版（`workflow_dispatch` on `main`, `release_tag="vX.Y.Z"`）**：`prepare` 强制校验 `github.ref == 'refs/heads/main'`、`npm run release:check -- --tag` 及 tag 尚未存在，随后以 `GITHUB_TOKEN` 在已验证 `GITHUB_SHA` 上创建并推送 annotated tag（默认 `GITHUB_TOKEN` 推送不递归触发 `on: push: tags`）；`build` 检出 `needs.prepare.outputs.sha`（`fetch-depth: 0`）并基于 `effective_tag` 提取 changelog 与计算 `PREV_TAG...CUR_TAG`、执行 `Build with Tauri (release)`、CLI 校验与上传，末尾执行 `vctip.exe` 清理并在 `refs/heads/main` 保存缓存；随后经 `verify-updater-assets` 与 `publish-release` 原子公开。
       - **向后兼容（`push: tags: ['v*']`）**：原有本地打 tag 推送链路 100% 保持可用，`save-if: ${{ github.ref == 'refs/heads/main' }}` 为 `false`，以只读方式命中 `main` 预热缓存。
- **风险边界与回滚方案**：
  - 全量改动仅限于工作流 YAML、1 行 `Cargo.toml` 与文档，零 Schema/元数据/业务代码变更，任一项异常可直接 `git revert` 精确回退。
  - 若未来 `@tauri-apps/cli` 不再默认传递 `--bins`，新增的 `Verify CLI binary and version` 守卫会在上传与公开前立即失败阻断残缺版本。
  - 若 `workflow_dispatch` 正式发版在 `prepare` 打 tag 后的构建/验签阶段失败，`publish-release` 不会执行；需手动删除未公开 Draft 与对应未发布 tag，或修复后按 `AGENTS.md §4.8` 递增补丁号。
- **影响文件**：`src-tauri/Cargo.toml`、`.github/workflows/{test,frontend,release}.yml`、`AGENTS.md`、`codewiki/fork-decisions.md`、`codewiki/specs/ci-and-release-speedup.md`。

---

## [Fork-017] 2026-12-17 — macOS 兼容性改为每周定时巡检，维持不恢复 macOS 发版

- **状态**：`accepted`（于 `chore/macos-weekly-compat-check` 分支落地，依据 [codewiki/specs/macos-weekly-compat-check.md](./specs/macos-weekly-compat-check.md)）
- **背景**：`[Fork-016]` 将 `macos-tests` 收口为仅 `workflow_dispatch` 或 PR `run-macos` 标签触发后，macOS 编译与测试兼容性失去周期性约束：若数周甚至数月无人手动触发，窗口/Dock 激活策略（`src-tauri/src/lib.rs`）、Finder 集成（`src-tauri/src/core/file_manager.rs`）、`scutil --proxy` 解析（`src-tauri/src/core/proxy.rs`）与 macOS 设置命令（`src-tauri/src/commands/settings.rs`）等 4 处 `target_os = "macos"` 专有路径的编译错误或测试回归会静默积累；反之，仅为防止腐化而把未公证的 macOS 安装包重新塞回 Release 流水线，既会重新引入 Gatekeeper 拦截与 Keychain 反复弹窗，也会让 `macos-latest` 队列拥堵直接阻塞 Windows/Linux 正式发版。
- **决策**：将「持续保活 macOS 编译与测试兼容性」与「对外发布 macOS 安装包」解耦：
  1. **Release 流水线保持不动**：继续仅发布 `Windows-x64` 与 `Linux-x64`（`[Fork-007]`），不恢复 `.dmg` / `.app.tar.gz`，不新增任何 Apple 凭据、Secrets 或外部监控服务。
  2. **`test.yml` 新增每周非整点定时巡检**：`schedule` 使用 UTC `17 3 * * 1`，定时事件下仅运行 `macos-tests`（`windows-tests` / `linux-tests` 显式排除 `schedule`），在 `refs/heads/main` 作用域内复用并刷新 macOS Rust 缓存，将回归发现窗口收敛至最多 7 天。
  3. **保留既有按需触发与事件隔离**：`macos-tests` 继续支持手动 `workflow_dispatch` 与 PR `run-macos` 标签，并新增 `timeout-minutes: 45`，避免卡死 Runner 烧满默认 6 小时上限；`cancel-in-progress` 仍仅对 `pull_request` 生效，定时巡检不与 `push: main` 互相取消；日常 PR 与 `push: main` 保持零额外 macOS 开销与绿灯稳定性。
- **现状锚点**：在 2026-12-16 `feat(proxy)` 合入 `main` 的 `Test` run `49834373255` 中，`macos-tests` 已在 `macos-latest` 完成编译并通过全部 Rust 测试；其余 Unix 路径持续受每次 PR 必跑的 `linux-tests` 保护。
- **验收方式**：合入 `main` 后经用户授权执行一次手动 `workflow_dispatch`，核对 `macos-tests` 在 `macos-latest` 全量编译并通过，同时预热 `main` 的 macOS Rust 缓存。
- **风险边界**：
  - GitHub Actions 对连续 60 天无任何提交的仓库会自动暂停 `schedule` 工作流，恢复活跃后需在 Actions 页面重新启用；偶发 `macos-latest` 队列超时仅影响当次巡检记录，不影响 `main` 提交状态或发版流程。
  - 未来如确需恢复 macOS 发版，有两条路径：① 无公证 ad-hoc 签名版（用户需手动绕过 Gatekeeper，体验差）；② 配置 6 个 Apple Secrets（`APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID`）恢复 Developer ID 签名与公证版。
- **回滚方案**：改动仅涉及单个工作流与文档，无数据/协议副作用，可直接 `git revert` 对应提交。
- **影响文件**：`.github/workflows/test.yml`、`AGENTS.md`、`codewiki/fork-decisions.md`、`codewiki/specs/macos-weekly-compat-check.md`。

---

## [Fork-018] 2026-12-17 — 技能本地基线快照、内置 CodeMirror 6 编辑与全路径防覆盖守卫（Phase 1 已落地）

- **状态**：`accepted`（Phase 1 已于 `feat/local-skill-editing-and-baselines` 分支合入 `main`，Phase 2 三方合并流已在 `[Fork-019]` 落地，依据 [codewiki/specs/local-skill-editing-and-three-way-merge.md](./specs/local-skill-editing-and-three-way-merge.md)）
- **背景**：此前应用对上游安装技能仅支持只读浏览与整目录替换式更新，用户无法在应用内编辑技能或管理辅助文件，且自动更新/批量更新/CLI 更新无法识别本地微调，存在静默覆盖风险；同时直接修改库内文件缺少相对上游版本的基线追踪与逐块（Hunk）还原能力。
- **决策**：
  1. **纯本机双版本快照（`core/baseline.rs`）与零协议破坏（`[Fork-009]`）**：
     - 基线快照落盘于 `<base_dir>/baselines/<skill_id>/` 与 `<skill_id>.hash`（`{ exact_hash, eol_hash }`），完全独立于 `skills/` 与 `skills/.git` 备份库，随 `central_repo` 搬迁自动跟随；SQLite `LATEST_VERSION = 9`、`SCHEMA_VERSION = 1` 与 `MERGE_PROTOCOL_VERSION = 2` 保持零变更；
     - 安装（含 CLI / GUI / 批量导入 / `install_site_skill_dir`）、常规更新/重导入/重链时自动写入/刷新基线，删除技能时清理；无基线存量技能在首次应用内编辑/新建/删除文件前自动锚定基线；
     - `is_skill_customized` 复用 `content_hash::hash_directory_reusing` 内存 stamp 缓存与 `hash_directory_eol_insensitive` 决胜消除 Windows CRLF/LF 误报；`local_source_status` 存在基线时对比源目录与基线而非当前库副本；支持单文件还原与 `staged_path_for`/`swap_skill_directory` 原子全量还原（同步更新 `content_hash`、`.skills-manager/`、`mute_self_writes` 与 `resync_copy_targets`）。
  2. **安全内置编辑与外部编辑协同（`core/skill_editor.rs`）**：
     - 经 `path_guard::is_path_safe` 与逐段便携名称校验禁止路径穿越与符号链接逃逸；二进制或 `>1 MB` 文件只读并引导 `open_skill_file_externally` 系统默认打开；禁止删除根级 `SKILL.md`/`skill.md`；
     - 读写严格保真原文件 `CRLF`/`LF` 换行符；`write_skill_file` 校验磁盘 `expected_hash`（冲突返回 `CONFLICT_EXTERNAL_MODIFIED` 支持重载或强制覆盖）；写入根级 `SKILL.md`/`skill.md` 校验 YAML Frontmatter（非法仅返回 `frontmatter_warning` 不阻断保存，合法则同步 `description` 到 SQLite 与 `.skills-manager/`）。
  3. **全路径防覆盖守卫与 CLI 契约**：
     - 后台 `skill_auto_updater`、前端/后端 `batch_update_skills`（新增 `skipped_customized: Vec<String>`）及 CLI `skills update`（未传 `--force`）对已微调技能自动跳过（单技能 CLI 返回非零退出码，`--all` 跳过并汇总）；Phase 1 桌面端手动点击「更新」已微调技能弹出二次确认框并附「查看我的改动」快捷入口；
     - `skills-master-cli` 升级 `skills list`/`status`（输出 `customized`、`has_baseline`），新增 `skills diff <ref>`（标准 unified diff 与 `--json`）、`skills reset <ref> [--file <path>] --yes` 与 `skills update --force`。
  4. **桌面端 CodeMirror 6 + `@codemirror/merge` 交互（`src/`）**：
     - 新增授权按需组合 `@codemirror/{state,view,commands,language,search,lang-markdown,merge}`（Rust 后端零新增 crate）；`src/index.css` 语义 CSS 变量适配亮/暗模式并通过 `check-ui-spec.mjs`；
     - `DetailSheet` 新增 `fullWidth` 支撑编辑器全宽及 `SkillCodeEditor`（源码 / 150ms 防抖左编右预览、未保存离开拦截、`app-files-changed` 自动刷新与外部修改冲突条）与 `SkillLocalDiffEditor`（Unified / Split 一键切换、词级高亮、单 Hunk 还原、就地保存、单文件及全量还原）；`MySkills` 增加卡片 `已微调` 徽章、条件筛选芯片及批量跳过提示。
- **影响文件**：`package.json`、`package-lock.json`、`src/{index.css,lib/tauri.ts,context/{ThemeContext,AppContext}.tsx,hooks/useSkillDetailActions.tsx,components/{DetailSheet,ConfirmDialog,SkillCodeEditor,SkillLocalDiffEditor,SkillDetailPanel}.tsx,views/{MySkills,PresetDetail,WorkspaceView}.tsx,i18n/{en,zh}.json}`、`src-tauri/src/{core/{mod,baseline,skill_editor,skill_metadata,skill_store,skill_auto_updater}.rs,commands/skills.rs,bin/skills-master-cli.rs,lib.rs}`、`skills/manage-skills/SKILL.md`、`codewiki/{modules,data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-019] 2026-12-17 — `git`/`skillssh` 技能上游三方合并引擎与 Merge Review 交互（Phase 2 已落地）

- **状态**：`accepted`（Phase 2 已于 `feat/three-way-skill-merge` 分支落地，完整关闭 [codewiki/specs/local-skill-editing-and-three-way-merge.md](./specs/local-skill-editing-and-three-way-merge.md)）
- **背景**：Phase 1 建立本机 `Baseline` 与编辑防覆盖守卫后，已微调的 `git`/`skillssh` 技能在收到上游更新时仍只能整体覆盖，缺少对照共同祖先 `Baseline` 自动合并无冲突修改以及按块处理真正冲突的能力。
- **决策**：
  1. **零新增 Rust crate 的文件级三方合并引擎（`src-tauri/src/core/skill_merge.rs`）**：
     - 核实 `git2 0.19` 未暴露独立 `merge_file` 自由函数后，组合纯内存 `git2::Patch::from_buffers` 与系统 `git_command()`（`git merge-file --diff3 -p`）实现跨平台 EOL 归一 diff3 合并；
     - 支持 8 类文件状态矩阵（`upstream_only`、`local_only`、`local_added`、`upstream_deleted`、`auto_merged`、`text_conflict`、`modify_delete_conflict`、`binary_conflict`），在内存会话 `MERGE_SESSIONS` 中维护 `plan_token`、`local_hash` 与隔离临时目录 `std::env::temp_dir()/skills-master-merge-*`（附 `cancel_skill_update_merge` 清理与 `lib.rs` 启动后台清扫 `cleanup_stale_merge_temp_dirs`）；
     - 提交时在 `RepoLock` 内校验 `MERGE_PLAN_STALE`、`MERGE_CONFLICTS_UNRESOLVED` 与冲突标记守卫，绝不向工作区写入 `<<<<<<<`；保真原文件 `CRLF`/`LF` 换行符并在 `staged_path_for` 构建后调用 `swap_skill_directory` 原子替换，随后将 `baselines/<skill_id>/` 推进至最新 `Upstream`，同步更新 SQLite、`.skills-manager/` 与 `copy` 模式部署目标。
  2. **Merge Review 交互与入口整合（`SkillMergeReview.tsx` & `SkillDetailPanel.tsx`）**：
     - `SkillDetailPanel.tsx` 与 `useSkillDetailActions.tsx`（含 `MySkills`、`PresetDetail`、`WorkspaceView` 卡片菜单）在触发存在 `Baseline` 的已微调 `git`/`skillssh` 技能更新时直接切入全宽 `SkillMergeReview`；`local`/`import` 或无基线技能保留二次确认覆盖守卫；
     - `SkillMergeReview` 提供分组文件树（冲突 / 可自动合并 / 本地新增改动 / 默认折叠的上游更新）、`0 冲突可直接应用`提示、Unified（默认）/ Split 视图切换、Hunk 级「保留本地 / 采用上游 / 两者保留」、Modify/Delete 与 Binary 二选一决策卡，以及单文件内嵌 `SkillCodeEditor` 手动编辑与关闭/取消即删清理。
- **影响文件**：`src/{lib/tauri.ts,i18n/{en,zh}.json},hooks/useSkillDetailActions.tsx,components/{SkillMergeReview,SkillMergeReview.test,SkillDetailPanel,SkillDetailPanel.test}.tsx,views/{MySkills,PresetDetail,WorkspaceView}.tsx}`、`src-tauri/src/{core/{mod,skill_editor,skill_merge}.rs,commands/skills.rs,lib.rs}`、`codewiki/{modules,data-and-sync-flows,fork-decisions}.md`。

## [Fork-020] 2026-12-17 — 强化 Merge Review 的本地树保真、取消与事务恢复

- **背景**：Phase 2 Deep 审查发现合并暂存树只复制内容哈希范围内文件，加载中取消无效，应用期间取消可能删除正在读取的上游目录，目录替换后的元数据失败无法恢复，以及计划未绑定完整本地树和来源身份。
- **决策**：
  1. **分离内容合并与完整树保留**：内容哈希/三方分类仍沿用既有忽略规则；暂存时另外安全枚举本地完整树，复制忽略文件、空目录与本地链接，不跟随 symlink/junction。计划和应用阶段均检测文件/目录前缀冲突及忽略条目覆盖冲突。
  2. **收窄临时资源风险**：Unix 合并临时根目录首次创建即设为 0700；准备请求以 request id 登记取消信号，取消会中断远端查询、拉取和本地分类；系统 git merge-file 使用 30 秒超时与取消控制，结束时 kill/wait 回收。
  3. **绑定计划并串行化应用**：plan 保存内容哈希、完整本地树指纹及来源身份；apply 在 RepoLock 下验证来源与本地状态，并在暂存完成、目录交换前再次核验。MergeSession 的 applying 守卫令并发 cancel 只标记待清理，不会删除 apply 正在读取的上游目录；Merge Review 应用期间也锁定详情面板关闭路径。
  4. **跨目录、数据库和元数据回滚**：目录交换保留旧技能树，直到 Baseline、SQLite、copy 目标重同步、.skills-manager/ 全部成功。后续失败显式恢复旧技能树与 Baseline、SQLite、部署目标和元数据；任何回滚错误追加到返回错误。仅成功提交后的旧备份清理失败记 log::warn!。
  5. **保持兼容边界**：不增加第三方依赖，不修改 LATEST_VERSION、SCHEMA_VERSION、MERGE_PROTOCOL_VERSION 或 .skills-manager/ 协议格式。
- **影响文件**：`src-tauri/src/{core/{skill_merge,git_fetcher,skill_store}.rs,commands/skills.rs}`、`src/{lib/tauri.ts,components/{DetailSheet,SkillMergeReview,SkillMergeReview.test,SkillDetailPanel,SkillDetailPanel.test}.tsx}`、`codewiki/{modules,data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-021] 2026-12-17 — 统一高性能 Diff 引擎、双主题 CodeMirror 配色与 Diff 宽屏布局（UI 重构 Phase 1）

- **状态**：`accepted`（`feat/skill-editor-ui-redesign` 分支落地中）
- **背景**：旧 `DocumentDiffViewer` 使用 O(N×M) 二维 DP 与全量 `<table>` 渲染，大文件卡顿且逐行硬格线/刺眼蓝色块头与整体设计语言不一致；CodeMirror 编辑器仍使用 `defaultHighlightStyle`，缺少亮/暗双主题语义配色；Diff 标签与 300px 右侧属性栏挤占对比宽度。
- **决策**：
  1. **共享 CM6 主题（`src/lib/cmTheme.ts` + `src/index.css`）**：`:root`/`.dark` 扩展 `--cm-syntax-*` 语法色与低饱和 `--cm-diff-*` 行底色/词级高亮/2px 语义边条/折叠条配色；导出 `skillSyntaxHighlighting` 与 `createSkillEditorTheme(isDark)`，由 `SkillCodeEditor` 与 `SkillLocalDiffEditor` 统一复用（无新增 npm 依赖，`@lezer/highlight` 使用既有传递依赖）。
  2. **虚拟化只读 Diff（`DocumentDiffViewer.tsx`）**：移除 DP 与 `<table>`，改用 `@codemirror/merge` 的 `unifiedMergeView` / `MergeView`（只读、`collapseUnchanged: { margin: 3, minSize: 4 }`、词级 inline diff、视口虚拟滚动），支持 `filePath` 触发 Markdown 高亮与可控 `layout`；未传 `layout` 时内置紧凑 Unified/Split 切换；保留 `diffExceedsBudget` 与空态；渲染容器标记 `data-testid="document-diff-viewer"`，消除全部十六进制颜色字面量并移除 `check-ui-spec.mjs` 中对应豁免。
  3. **来源 Diff 与宽屏布局（`SkillSourceDiffViewer.tsx` / `SkillDetailPanel.tsx`）**：顶部新增变更文件计数与 Unified/Split 切换（默认 Split），透传 `layout` 与 `entry.relative_path`；保留 `EXPAND_ALL_MAX = 3` 与单文件展开策略 (#658)；`diff`/`workspace_diff`/`local_diff` 标签下 `DetailSheet` 自动 `fullWidth` 并默认隐藏右侧 `aside`，工具栏提供属性栏显隐切换，切回阅读标签自动恢复。
  4. **i18n 与测试**：`en.json`/`zh.json` 同步新增 `sourceDiff.changedFiles`、`detail.showAside`、`detail.hideAside`；更新 `SkillSourceDiffViewer.test.tsx` 与 `SkillDetailPanel.test.tsx` 覆盖新容器、布局切换、宽屏/属性栏切换与折叠/超预算/截断场景。
- **影响文件**：`src/index.css`、`src/lib/cmTheme.ts`、`src/components/{DocumentDiffViewer,SkillSourceDiffViewer,SkillCodeEditor,SkillLocalDiffEditor,SkillDetailPanel}.tsx`、`src/components/{SkillSourceDiffViewer,SkillDetailPanel}.test.tsx`、`src/i18n/{en,zh}.json`、`scripts/check-ui-spec.mjs`、`codewiki/{modules,fork-decisions}.md`。

---

## [Fork-022] 2026-12-17 — 沉浸式编辑器工作台、按需懒加载与 Phase 1 审核微调（UI 重构 Phase 2）

- **状态**：`accepted`（`feat/skill-editor-ui-redesign` 分支落地中）
- **背景**：编辑态表单状态与 `draft` 字符串全部挂在 1800+ 行 `SkillDetailPanel` 中，每次按键触发整棵详情树重渲染；默认 ~140px 大头与带内边距的套娃卡片不适配沉浸式编辑；Diff 只读视图缺少行号且固定高度使短 Diff 留白。
- **决策**：
  1. **紧凑头部与无缝画布（`DetailSheet.tsx`）**：新增可选 `compactHeader`（渲染 `h-12` 单行工作栏，保留 `data-testid="detail-sheet-close"` 与 `closeDisabled`）与 `flushBody`（`fullWidth && flushBody` 时移除 `px-6 pt-4 pb-6`）；不传时保持原有结构与测试。
  2. **高性能编辑器（`SkillCodeEditor.tsx` / `SkillLocalDiffEditor.tsx`）**：用 `lastEmittedValueRef` 记录用户编辑 emit 值，外部 `value`/`localText` 同步时相等即跳过，避免每次按键 `doc.toString()`；`SkillCodeEditor` 新增 `seamless` 与仅在行列/总行数变化时触发的 `onCursorChange`。
  3. **独立工作台（`SkillEditorWorkbench.tsx`）**：迁移编辑态局部状态（draft/savedContent/diskHash/editable/reason/viewMode/防抖预览/`useDeferredValue`/`React.memo` 预览/cursorInfo/fileRailOpen/externalConflict/frontmatterWarning/saving/新建文件表单）与全部安全机制（`app-files-changed` 冲突条、`CONFLICT_EXTERNAL_MODIFIED`、切文件/退出/关闭未保存拦截、binary/too_large 提示与外部打开）；`SkillDetailPanel` 仅保留 `editingFilePath` 与 `editorDirty`，通过回调 ref + portal 将工作栏放入 `DetailSheet.compactHeader`，`flushBody` 实现无套娃圆角的 IDE 布局。
  4. **按需懒加载与 Diff 微调**：`SkillDetailPanel` 以 `React.lazy` + `Suspense` 加载 `SkillEditorWorkbench`、`SkillLocalDiffEditor`、`SkillMergeReview`；`DocumentDiffViewer` 只读扩展补 `lineNumbers()`；`.cm-doc-diff-surface` 改为 `min-height: 120px` 自适应高度并对 `.cm-scroller`/`.cm-mergeView` 设 `max-height: min(68vh, 680px); overflow: auto;` 保持长 Diff 虚拟滚动。
  5. **i18n 与测试**：`en.json`/`zh.json` 同步新增编辑器文件栏、光标位置与保存快捷键文案；更新 `DetailSheet.test.tsx`（紧凑头部/flushBody/禁用关闭）与 `SkillDetailPanel.test.tsx`（工作台文件栏切换、未保存拦截与冲突条），保留全部既有断言。
- **影响文件**：`src/components/{DetailSheet,SkillCodeEditor,SkillLocalDiffEditor,DocumentDiffViewer,SkillEditorWorkbench,SkillDetailPanel}.tsx`、`src/components/{DetailSheet,SkillDetailPanel}.test.tsx`、`src/index.css`、`src/i18n/{en,zh}.json`、`codewiki/{modules,fork-decisions}.md`。

---

## [Fork-023] 2026-12-17 — 源码/分屏不重建编辑器、Merge Review 与 Local Diff 无缝工作台对齐（UI 重构 Phase 3）

- **状态**：`accepted`（`feat/skill-editor-ui-redesign` 分支落地中）
- **背景**：Phase 2 的 `SkillEditorWorkbench` 在源码与分屏模式间使用两套 JSX 分支，切换会卸载并重建 `SkillCodeEditor`，丢失光标与撤销历史；`SkillMergeReview` 与 `SkillLocalDiffEditor` 仍使用多层分离的 `rounded-xl` 卡片与 `gap-3`，与无缝工作台视觉不统一。
- **决策**：
  1. **编辑器实例保持（`SkillEditorWorkbench.tsx`）**：合并源码/分屏为同一 `flex min-h-0 flex-1` 结构，左侧始终渲染同一个 `SkillCodeEditor key={active.relativePath}`（`min-w-0 flex-1`），右侧仅在 `viewMode === "split" && isMarkdown` 时挂载 `w-1/2` 预览区，切换不再卸载 CodeMirror 实例。
  2. **Merge Review 无缝布局（`SkillDetailPanel.tsx` / `SkillMergeReview.tsx`）**：`mergeReviewActive` 时启用 `DetailSheet` 的 `compactHeader`（返回/取消 + 合并审查标题 + 技能名，关闭按钮继续受 `mergeReviewApplying` 锁定）与 `flushBody`；`SkillMergeReview` 去掉外层三层圆角卡片与缝隙，改为顶部状态条（`border-b`）、250px 固定文件树（`border-r`）+ 右侧审查画布、底部提交栏（`border-t`）的 1px 分割工作台；手动编辑传入 `seamless`；保留 `skill-merge-review` / `apply-merge-btn`、决议逻辑、冲突标记检查与 apply 锁定行为。
  3. **Local Diff 统一面板（`SkillLocalDiffEditor.tsx`）**：顶部操作栏、外部冲突/Frontmatter 提示、文件切换栏与 `MergeCodeMirrorSurface` 收敛进同一个 `rounded-xl border border-border-subtle bg-surface overflow-hidden` 面板，内部以 `border-b` 分隔，移除编辑器外层边框与圆角。
  4. **测试与文档**：补充 `SkillDetailPanel.test.tsx` 验证源码/分屏切换复用同一编辑器 DOM、Merge Review 紧凑工作栏与取消按钮锁定；同步 `codewiki/modules.md` 与 `fork-decisions.md`。
- **影响文件**：`src/components/{SkillEditorWorkbench,SkillDetailPanel,SkillMergeReview,SkillLocalDiffEditor}.tsx`、`src/components/SkillDetailPanel.test.tsx`、`codewiki/{modules,fork-decisions}.md`。

---

## [Fork-024] 2026-12-17 — 单滚动 Diff 画布、Split 身份列头、收敛工具栏与来源差异一键编辑（UI 重构 Phase 4）

- **状态**：`accepted`（`feat/skill-editor-ui-redesign` 分支落地中）
- **背景**：`DocumentDiffViewer` 在 `.cm-scroller` 与 `.cm-mergeView` 上同时设置 `max-height`/`overflow`，Split 模式出现中间双滚动条与左右错位；旧 `.cm-diff-*` 底色偏重，整段 Markdown 新增呈刺眼绿色块；来源差异工具条堆叠成多行且 `Unified/Split` 在 zh 仍为英文；Diff 页属性栏按钮为孤立图标；来源差异文件头无法直接进入编辑器。
- **决策**：
  1. **单一滚动容器与柔和 Diff 配色（`src/index.css`）**：彻底移除 `.cm-doc-diff-surface .cm-scroller` 的 `max-height`/`overflow`，改由 `.cm-doc-diff-surface` 外层（`max-height: min(72vh, 720px); min-height: 120px; overflow-y: auto; overflow-x: hidden`）唯一负责垂直滚动；`.cm-mergeView` 设为 `height: auto; overflow: visible`、`.cm-editor` 设为 `height: auto`、`.cm-scroller` 仅 `overflow-x: auto; overflow-y: visible`，保证 Split 左右同滚且行级对齐；`.cm-skill-merge .cm-mergeView` 仅外层 `height: 100%; overflow-y: auto`，内部 `.cm-scroller` 不独立纵向滚动；亮/暗主题 `--cm-diff-added-bg`/`--cm-diff-removed-bg` 调淡为 6%–10% 低饱和 rgba，词级 `--cm-diff-added-text-bg`/`--cm-diff-removed-text-bg` 柔和化并去除下划线，保留 2px 左侧语义边条。
  2. **Split 28px 身份列头与 CM6 折叠短语本地化（`DocumentDiffViewer.tsx` / `SkillLocalDiffEditor.tsx`）**：核实 `@codemirror/merge` 折叠提示原串为 `"$ unchanged lines"`，通过 `EditorState.phrases.of` 注入 `mySkills.localDiff.collapsedUnchanged`（en 保持一致、zh 为「展开 $ 行未变更内容」）并同时应用于只读 Diff 与本地 Diff 编辑器；`DocumentDiffViewer` 新增 `leftLabel`/`rightLabel` 可选 props，Split 且存在标签时渲染 `h-7` 双列头（红/绿身份点与中缝边框）；`SkillLocalDiffEditor` Split 模式在 `MergeCodeMirrorSurface` 上方渲染 `原始基线`/`当前本地` 双列头。
  3. **顶栏收敛为单行并全中文化（`SkillDetailPanel.tsx` / `SkillSourceDiffViewer.tsx` / i18n）**：`zh.json` 将 `localDiff`/`mergeReview` 的 `Unified`/`Split` 统一为「合并」/「并排」，`detail.showAside`/`hideAside` 改为「显示信息」/「隐藏信息」；`SkillDetailPanel` 维护默认 `split` 的 `diffLayout`，在 `diff`/`workspace_diff` 时把合并/并排分段切换与带文字属性栏按钮放到 `SegmentedTabs` 同行右侧；`SkillSourceDiffViewer` 接收可选受控 `layout` 与 `onEditFile`，受控时不再渲染独立第二行工具栏（仅保留截断/折叠提示），并透传当前本地/上游来源列头；`workspace_diff` 透传 `layout` 与 Agent 副本/中央库列头。
  4. **来源差异一键编辑直达（`SkillSourceDiffViewer.tsx` / `SkillDetailPanel.tsx`）**：文本且未删除的文件卡片头右侧提供 `Pencil` + 文字「编辑」按钮，点击经 `onEditFile` 打开 `SkillEditorWorkbench`；非全展开文件头改为外层 `div`，左侧折叠触发区为 `<button aria-expanded>`、右侧编辑按钮独立，避免非法按钮嵌套。
  5. **测试与文档**：更新 `SkillSourceDiffViewer.test.tsx`（受控布局隐藏本地工具条、Split 列头、独立编辑按钮与无嵌套）与 `SkillDetailPanel.test.tsx`（顶栏合并/并排切换、带文字属性栏按钮、workspace_diff 列头透传、来源 Diff 编辑直达工作台）；同步 `codewiki/modules.md`。
- **影响文件**：`src/index.css`、`src/components/{DocumentDiffViewer,SkillLocalDiffEditor,SkillSourceDiffViewer,SkillDetailPanel}.tsx`、`src/components/{SkillSourceDiffViewer,SkillDetailPanel}.test.tsx`、`src/i18n/{en,zh}.json`、`codewiki/{modules,fork-decisions}.md`。

---

## [Fork-025] 2026-12-28 — 选择性跟进上游 v1.46.0–v1.50.0 P0 兼容性与基础修复

- **状态**：`accepted`（`feat/upstream-p0-compat` 分支）
- **背景**：上游 `xingkongliang/skills-manager` 已演进至 `v1.51.0`（60 commits，与 Fork 存在 64 个双向修改文件），直接全量 merge 冲突面大且与 Fork 已有的 Phase 1/2 合并引擎（`[Fork-020]`–`[Fork-022]`）及 CM6 编辑工作台（`[Fork-023]`–`[Fork-024]`）重叠。
- **决策**：优先以低冲突 cherry-pick/patch 方式吸收 P0 兼容性与正确性修复，跳过与 Fork 定位冲突的 `README*` 改动：
  1. **Frontmatter 行边界与 UTF-8 BOM（上游 `#791`）**：`skill_metadata.rs` 保留 Fork `validate_frontmatter` 语义，剥离 `\u{feff}` 并以独立 `---` 行结束；同步 `SkillMarkdown.tsx` 预览剥离规则。
  2. **新 Agent 与检测修复（上游 `#726`/`#747`/`#753`/`#796`/`#789`）**：`ToolAdapter` 新增 `additional_detect_dirs` 支持仅 CLI 安装的 Antigravity 检测；Cursor/grok 显示名更新为 `Grok Build` / `Grok Build CLI`；新增 `Freebuff CLI`、`CodeArts Doer`、`Rovo CLI` 适配器（含 `freebuff.png` 图标与无默认项目目录的 `projects.rs` 护栏）。
  3. **SQLite Schema 同步至 `v10`（上游 `#736`）**：`migrations.rs` 沿用上游 `LATEST_VERSION = 10` 并新增 `skill_notes` 表（无外键以跨越 reindex/restore 保留本地备注），避免与上游 `v1.46+` 共存时触发 `legacy_migration.rs` 版本超限拒绝；UI/CLI 备注读写留作后续增量批次。
  4. **macOS 标题栏与字体间距（上游 `#800`/`#739`）**：`Layout.tsx` 改用 `data-tauri-drag-region` 并移除 `useDragWindow.ts`；`tailwind.config.js` 优化 macOS 西里尔字母字体回退顺序。
  5. **未纳入本批项**：`@tauri-apps/cli 2.13.1`（`#748`）与 Linux `open = "5"`（`#750`）因涉及 lockfile / 17 文件跨平台改动，留待单独分支处理；`skills/manage-skills/SKILL.md` 保留 Fork `skills-master-cli` 命名。
- **影响文件**：`src-tauri/src/core/{skill_metadata,tool_adapters,scanner,migrations}.rs`、`src-tauri/src/commands/projects.rs`、`src/components/{SkillMarkdown,Layout}.tsx`、`src/components/SkillMarkdown.test.tsx`、`src/hooks/useDragWindow.ts`（删除）、`src/lib/agentIcons.ts`、`public/agent-icons/freebuff.png`、`tailwind.config.js`、`skills/manage-skills/SKILL.md`、`AGENTS.md`、`codewiki/{data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-026] 2026-12-28 — 跟进上游 P1：多 Skill bundle `children` 暴露与本机备注 UI/CLI

- **状态**：`accepted`（`feat/upstream-followup-1.51` 分支，分两笔原子提交落地）
- **背景**：在 `[Fork-025]` 完成 P0 兼容修复与 Schema v10 `skill_notes` 建表后，需跟进两项低冲突、高价值的日常体验能力：多 Skill bundle 子技能检索（上游 `#795`）与本机单行备注读写（上游 `#736` 及 `#782` / `#813` 中仅与备注展示相关的 UI 精选）。
- **决策**：
  1. **Batch 1 — 多 Skill bundle `children` 暴露与搜索（上游 `47e86f1`, `#795`）**：
     - `scanner::RECURSIVE_SCAN_SKIP_DIRS` 提升为 `pub const`，供 CLI 复用跳过规则（`.hub` / `.git` / `node_modules`）。
     - `skills-master-cli` 新增 `bundle_children(root)`（`WalkDir::min_depth(1)`，不跟随 symlink），结果排序去重写入 `SkillSummary.children`（空列表省略）；`list_skills_filtered` 的 `--query` 同步匹配 `children`，并更新 `--help` 文档与单元测试。
  2. **Batch 2 — Skill 本地备注 UI + CLI `skills note`（上游 `4ee29a7` `#736` + 精选 `#782`/`#813`）**：
     - 保持 `LATEST_VERSION = 10` 不变；`SkillStore` 新增 `get_notes_map` / `get_note_for_skill` / `normalize_note`（换行转空格并 trim）/ `set_note_for_skill`（空串删行）。备注严格为本机数据，**不写入 `SKILL.md`、`.skills-manager/` 元数据或 Git 备份**，可在 reindex / 更新 / restore 中保留，仅在 `delete_managed_skills_by_ids` 中随技能删除而清理。
     - `ManagedSkillDto` 与 `SkillDetail` 新增 `note: String`，新增 IPC `set_skill_note` 并在 `lib.rs` 注册；`skills-master-cli` 新增 `skills note <skill> [text] [--dry-run]`（输出 `NoteReport`）及 `skills/manage-skills/SKILL.md` 文档章节。
     - 前端新增 `SkillNoteEditor`（支持 Enter/blur 提交、Escape 取消、IME 组合键保护）与 `useSkillDetailActions.handleSaveNote`，使 `MySkills`、`PresetDetail`、`WorkspaceView` 的 `SkillDetailPanel` 统一支持备注编辑（保留 Fork 的 `customizedBadge` 与 CM6 工作台，并展示 `mySkills.noteLocalOnly` 提示）。
     - `MySkills.tsx` 仅吸收 `#782`/`#813` 的备注交互精选：搜索匹配 `skill.note`、列表视图优先展示备注并悬停显示原描述、网格/列表 `CardActionMenu` 增加「编辑备注…」入口、网格仅在存在备注或正在编辑时渲染 `SkillNoteEditor` 避免悬停跳动、列表编辑时行内替换描述区域。**未引入** `#782` 的 `heldOrder` 预设拖拽锁定与 `#813` 的 `FilterMenu` / `useSessionState` / 移除 `ChannelPills` & `SourcePicker`。
- **影响文件**：`src-tauri/src/core/{scanner,skill_store,sync_metadata}.rs`、`src-tauri/src/commands/skills.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/bin/skills-master-cli.rs`、`src/lib/tauri.ts`、`src/hooks/useSkillDetailActions.tsx`、`src/components/{SkillNoteEditor,SkillDetailPanel}.tsx`、`src/components/SkillNoteEditor.test.tsx`、`src/views/{MySkills,PresetDetail,WorkspaceView}.tsx`、`src/i18n/{en,zh}.json`、`skills/manage-skills/SKILL.md`、相关 `ManagedSkill` 测试夹具与 `codewiki/{modules,data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-027] 2026-12-28 — 跟进上游 P1：共享目录只读展示、`new_in_repo` 与启动更新去重

- **状态**：`accepted`（`feat/upstream-followup-1.51` 分支，分批原子提交落地）
- **背景**：继续吸收上游 `v1.46.0–v1.51.0` 中与 Fork 架构正交的高价值修复与只读提示能力，同时严格保留 Fork 的 `ProxyConfig` 三态代理、`BatchImportDialog` 策展侧栏及 `AppContext.agentDiskCounts` 共享计数设计。
- **决策**：
  1. **Batch 3 — 共享目录只读展示 + 轻量 `compute_read_by` + OpenCode 扫描（上游 `dfe7c7f` `#785` + `e846f3d` `#698`）**：
     - `opencode.additional_scan_dirs` 新增 `".agents/skills"`；`ToolAdapter::also_reads()` 通过 `dunce::canonicalize` 排除自身 `skills_dir` 并去重。
     - `ToolInfo` / `ToolInfoDto` 新增 `also_reads` 与轻量只读 `compute_read_by`（仅在 `Settings` 卡片与 CLI `agents list` 展示；**暂缓**上游 `#772` 的卸载拒绝与 `--shared` 参数）。
     - `ProjectSkillInfo.shared_from` 标记来自其他可读目录的技能；`get_global_local_skills` 新增 `own_only: Option<bool>`，`AppContext.refreshAgentDiskCounts` 固定传 `ownOnly = true` 以避免总览/侧栏重复扫描并排除共享目录计数。
     - `WorkspaceView` 拆分 `localSkills` 与 `sharedSkills`：头部展示 `also_reads` 目录胶囊并支持来源筛选（联动 `useMultiSelect` `filterSignal`），外部技能渲染为虚线只读卡片且不进入统计/多选/批量操作，点击跳转所属 Agent。
  2. **Batch 4 — 仓库新增 `new_in_repo`（上游 `d8357ea` `#771`）+ 启动更新去重（上游 `c907d45`）**：
     - 跳过 `#655`（`source_gone` 已存在于 Fork）。
     - `skill_metadata::SKILL_DIR_MARKERS` 改为 `pub(crate) const`；`git_fetcher::unchanged_subtrees` 升级为 `compare_subtrees` 并**保留 `proxy: &ProxyConfig` 与 `skills-master-subtree-` 临时目录前缀**；`note_before_update` 在 `RepoLock` 外执行网络比对，仅在写入 `new_repo_skills` 设置时加锁。
     - 新增 `commands/new_repo_skills.rs`（`get_new_repo_skills`、`dismiss_new_repo_skills`）并接入 `check_skill_update_internal_with_remote`、`update_git_skill_internal` 与 CLI `skills check`（`new_in_repo`）。
     - 前端新增 `NewRepoSkillsNotice`、`gitPreview.ts` 与 `gitRepoLabel`；`InstallSkills` 接收 `location.state.gitPreview` 并在保留右侧策展栏的 `BatchImportDialog` 中通过 `initialSelectedPaths` 预勾并置顶新增项。
     - `AppContext.tsx` 应用 `c907d45`：将启动技能更新轮次的 `autoCheckInFlightRef` 替换为单次闩锁 `skillUpdateCheckedRef`，并为自动更新 Toast（含 Fork 的 `skipped_customized`）绑定固定 ID 防止重复堆叠。
- **影响文件**：`src-tauri/src/core/{tool_adapters,tool_service,project_scanner,skill_metadata,git_fetcher}.rs`、`src-tauri/src/commands/{mod,tools,agent_workspace,projects,new_repo_skills,skills}.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/bin/skills-master-cli.rs`、`src/lib/{tauri,sharedFolders,gitPreview,skillSource}.ts`、`src/lib/gitPreview.test.ts`、`src/utils.ts`、`src/context/AppContext.tsx`、`src/components/{NewRepoSkillsNotice,BatchImportDialog}.tsx`、`src/components/{NewRepoSkillsNotice,BatchImportDialog}.test.tsx`、`src/views/{Settings,WorkspaceView,MySkills,InstallSkills}.tsx`、`src/views/MySkills.sourceGone.test.tsx`、相关 `ToolInfo` 测试夹具、`src/i18n/{en,zh}.json`、`skills/manage-skills/SKILL.md`、`codewiki/{modules,data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-028] 2026-12-28 — 跟进上游 P1：历史 Git 仓库列表、批量导入细节优化与装完即添加到 Agent

- **状态**：`accepted`（`feat/upstream-followup-1.51` 分支）
- **背景**：继续吸收上游 `v1.50.0–v1.51.0` 中改善安装闭环的两项功能（`#786` 历史 Git 仓库列表、`#814` 装完即添加到 Agent），并落实 Batch 3–4 审查修复（`ownerOf` 大小写与可用性守卫、`previewSelections` 精确 `rel_path` 匹配）。
- **决策**：
  1. **Batch 3–4 审查修复（`03d9360`）**：`WorkspaceView.normalizeDir` 增加 `.toLowerCase()`、`ownerOf` 仅匹配 `installed && enabled` 且优先 `is_custom`；`previewSelections` 仅剥离 `only` 侧的 `^skills?/` 前缀并与 `skill.rel_path` 精确比对，`BatchImportDialog` 直接复用该纯函数。
  2. **Batch 5 — Git 安装页历史仓库（上游 `6b57580`, `#786`）+ `BatchImportDialog` 增强**：
     - `gitPreview.ts` 新增 `installedRepos(managedSkills)`（复用 `buildSourceGroups`，仅含不含凭据的 `label`、可用 URL 及已安装数量）；`InstallSkills` 在 Git 卡片下渲染历史仓库胶囊，点击直接拉起预览。
     - `BatchImportDialog` 保持单列布局与右侧策展侧栏不变：`FILTER_THRESHOLD` 由 `6` 降至 `4`；默认排序未安装项在 `already_installed` 之前；筛选列表存在未安装项时，「全选」仅勾选未安装项（全部已安装时保留全选重装行为）。
  3. **Batch 6 — 装完即添加到 Agent（上游 `1df3a23`, `#814`）**：
     - `install_from_skillssh` 返回 `Result<String, AppError>`（已安装技能 ID）；`confirm_git_install` / `confirm_local_batch_import` 维持返回 `BatchInstallSummary`（已含 `installed_skill_ids` 与 `deployed_count`）。
     - 新增 `src/lib/lastAgents.ts`（独立键名 `skills-master.lastAgents` 满足 `[Fork-004]` 共存隔离）与 `src/lib/deployMissing.ts`；`AppContext` 新增 `skillsToDeploy` 状态。
     - `BatchSyncAgentDialog` 保留默认双模式，新增可选 `initialAgents`、`deployOnly`、`title`、`description`、`applyLabel`；新增 `DeployInstalledDialog` 并挂载于 `App.tsx`。
     - `InstallSkills` 在市场安装、单本地/压缩包安装及 `deployed_count === 0` 的批量导入成功 Toast 中提供「添加到 Agent」主按钮；市场卡片已安装项改为可点击 `+ Agent` 按钮。文案统一归入 `install.addToAgents.*`。
- **影响文件**：`src-tauri/src/commands/skills.rs`、`src/lib/{tauri,gitPreview,lastAgents,deployMissing}.ts`、`src/lib/gitPreview.test.ts`、`src/context/AppContext.tsx`、`src/App.tsx`、`src/components/{BatchImportDialog,BatchSyncAgentDialog,DeployInstalledDialog}.tsx`、`src/components/{BatchImportDialog,DeployInstalledDialog}.test.tsx`、`src/views/{InstallSkills,InstallSkills.test}.tsx`、`src/i18n/{en,zh}.json`、`codewiki/{modules,data-and-sync-flows,fork-decisions}.md`。

---

## [Fork-029] 2026-12-28 — 跟进上游 P2（Batch 1–3）：手动备份补打标签、命令面板与工作区降噪、卡片 Agent 点阵弹窗切换

- **状态**：`accepted`（`feat/upstream-followup-1.51` 分支）
- **背景**：继续吸收上游 `v1.50.0–v1.51.0` 中修复备份历史缺失与提升日常导航/部署操作效率的三批改动。
- **决策**：
  1. **Batch 1 — 手动备份强制补打快照 tag（上游 `ae9670b`, `#758`）**：
     - 保留 Fork 统一系统 git 引擎、`ProxyConfig` 与 `RepoLock`。
     - `core/git_backup.rs` 新增 `delete_snapshot_tag_unlocked(skills_dir, tag)`；`commands/git_backup.rs` 在 `run_sync_blocking` 中引入 `only_tag = !needs_push && status.upstream_health == "healthy" && status.current_snapshot_tag.is_none()`，推送成功后再写入 `snapshot_tag = Some(tag)`，失败且 `only_tag` 时删除本地未推送 tag 防止下次同步误跳过。
     - 同步移植上游 3 个单测（并发竞态重试测试以 `#[cfg(unix)]` 保护）。
  2. **Batch 2 — 命令面板搜 Agent/备份、侧栏搜索图标与工作区降噪（上游 `a59b4c6`, `#815`）**：
     - `platform.ts` 新增 `MOD_KEY`；`Layout.tsx` 托管 `paletteOpen` 并为滚动区域补充 `data-page`；`Sidebar.tsx` 标题旁新增搜索图标按钮（`${MOD_KEY}K` 提示），保留 `agentDiskCounts` 与 `tool_order`。
     - `CommandPalette.tsx` 改为受控 `open`/`onOpenChange`，监听 `document` 且 `Escape` 调用 `e.stopPropagation()`；新增 `agent` 分组（仅 `installed && enabled`）与 `all-agents`/`backup` 动作；**Agent 路由按 `category` 分流至 `/lobster-workspace/:key` 或 `/global-workspace/:key`，Preset 保持复数 `/presets/:id`**；技能搜索保持名称优先排序并继续匹配 `description` 与 Fork 的 `note`。
     - `WorkspaceView.tsx` 与 `ProjectDetail.tsx` 对正常状态（已托管且 `in_sync` / 项目 `in_sync`）省略状态胶囊，网格卡片动作浮于标题右侧 hover 显示；`WorkspaceView` 托管技能移除图标改用 `Unlink`（中性 hover）以区分本地删除 `Trash2`。
  3. **Batch 3 — 卡片仅显示已装 Agent + 点 `+` 弹窗切换（上游 `0a0d004`, `#806` 前半）**：
     - 新增 `src/hooks/usePopover.ts`（依赖 `Layout` 的 `[data-page]` 计算视口翻转、`IS_MACOS` 28px 顶栏留空、`covered` 让权与 `Escape` 防冒泡）。
     - `AgentToggleSection.tsx` 导出 `AgentToggleRow`（保持原 `enabled` + `showPendingSync` 签名，未同步 #761）。
     - 新增 `src/components/AgentDots.tsx` 与 `src/lib/agentDots.ts`（含 `skillAgentDots` 与 `projectAgentDots` 辅助，保留不可用/孤儿目标琥珀色边框标记）并删除旧 `SyncDots.tsx` / `ProjectAgentDots.tsx`；迁移 `MySkills`、`PresetDetail`、`ProjectDetail`，弹窗打开时抬升卡片 `z-30` 并移除 `ProjectDetail` 网格卡片的 `overflow-hidden` 防裁剪。
     - `scripts/check-ui-spec.mjs` 的 `AGENT_ICON_CELLS` 替换为 `src/components/AgentDots.tsx`；清理 5 份 locale 中已废弃的 `targetClick*` / `agentClick*` 键。
  4. **Batch 4 — 筛选栏收拢、运行期记忆、`HeldBackDialog` 与两行描述（上游 `fd41577` `#802` + `5c017e8` `#813` 裁剪）**：
     - `commands/skills.rs` 与 `lib/tauri.ts` 将 `BatchUpdateSkillsResult.held_back` 升级为 `held_back_ids: Vec<String>`（完整保留 `skipped_customized`）。
     - 新增 `useSessionState.ts`、`FilterMenu.tsx`（收拢 Channel + Source，**保留独立 `PresetPicker`**）、`HeldBackDialog.tsx`、`utils.ts:keepAvailable`；`skillChannels.ts` 改为 `channelCandidates`；`useRowOverflow.ts` 与 `TagFilterPills.tsx` 改为单行 `[data-foldable]` 折叠；`usePopover.ts` 在无 `[data-page]` 时回退 `document.body`；删除旧 `ChannelPills`、`SourcePicker`、`useRowOverflow.test.ts`。
     - `AppContext.tsx` 新增 `heldBackIds` / `setHeldBackIds` 与 `openLibrary`（清空 `LIBRARY_FILTERS`），`tray-open-updates` 与自动更新 `held_back_ids` 通知跳转时重置筛选并弹出 `HeldBackDialog`；完整保留 `AUTO_UPDATE_SKIPPED_CUSTOMIZED_TOAST_ID`。
     - `MySkills.tsx` 筛选迁至 `useSessionState`（`filters:library:`），单行紧凑布局：`FilterMenu` + 独立 `PresetPicker` + 条件 `updatesOnly` + 保留条件 `customizedOnly` + 单行 `TagFilterPills`；多选工具栏将「批量更新」提至主操作区；网格描述改为 `line-clamp-2`；`HeldBackDialog` 以 `covered={pendingRemoval !== null || customizedUpdateConfirm !== null}` 防止底层误关并复用 `handleRefreshSkill`。
     - `AddSkillsSheet.tsx` 将 `ChannelPills` + `SourcePicker` 收拢为 `FilterMenu`，保留 `PresetPicker` 与 `TagFilterPills`。
     - 清理 `es`/`ko`/`zh-TW` 中已废弃的 `batchHeldBack` / `showAll` / `foldedSelected` 键。
  5. **Batch 5 — `PresetBar` / `PresetMenu` 逻辑计数统一与点击菜单防误触（上游 `0a0d004` `#806` 后半强裁剪）**：
     - 严禁照搬上游 `usePresetActions.tsx` / `usePresetAdd.tsx`（与 `[Fork-011]` 重叠保护冲突），严禁改动 `ProjectDetail.tsx` 目标 Agent 胶囊栏。
     - `src/lib/presetStatus.ts` 将 `computePresetStatus` 默认粒度切至 `"logical-skill"` 并新增 `presetStatusText`；抽离 `src/hooks/usePresetMembership.ts` 统一托管 add/remove、`planProtectedPresetUndeploy` 重叠保护与 `confirmRemove`。
     - `PresetBar.tsx` 改为点击胶囊打开 `usePopover` 菜单（显示逻辑计数状态 + 显式「添加 / 添加剩余 / 移除」菜单项），消除误触即卸载。
     - 新增轻量 `src/components/PresetMenu.tsx` 用于 `WorkspaceView`「所有 Agent」总览页标题右侧；单 Agent 页与项目页保留升级后的 `PresetBar`。
- **影响文件**：`src-tauri/src/commands/skills.rs`、`src/lib/{tauri,platform,agentDots,skillChannels,skillChannels.test,presetStatus}.ts`、`src/utils.ts`、`src/hooks/{usePopover,useSessionState,useRowOverflow,usePresetMembership}.ts`、`src/context/AppContext.tsx`、`src/components/{CommandPalette,CommandPalette.test,Layout,Sidebar,Sidebar.test,AgentDots,AgentDots.test,AgentToggleSection,FilterMenu,FilterMenu.test,HeldBackDialog,HeldBackDialog.test,AddSkillsSheet,TagFilterPills,TagFilterPills.test,PresetBar,PresetBar.test,PresetMenu}.tsx`（删除 `SyncDots`、`ProjectAgentDots`、`ChannelPills`、`SourcePicker` 及其测试）、`src/views/{WorkspaceView,WorkspaceView.test,MySkills,MySkills.test,PresetDetail,ProjectDetail}.tsx`、`scripts/check-ui-spec.mjs`、`src/i18n/{en,zh,es,ko,zh-TW}.json`、`codewiki/{modules,fork-decisions}.md`。

---

## [Fork-030] 2026-12-29 — 文档体系收口、轻量发版与预发布规范（SSOT）及上游残留清理

- **背景**：发版与版本规则此前分散在 `AGENTS.md`、`README.md`、`REVIEW.md` 与 `codewiki/fork-decisions.md` 多处导致基线描述漂移（仍停留在 `v1.45.0`），缺少面向个人项目的预览版（Beta/RC）/热修/失败止损闭环；同时仓库残留上游 `.github/FUNDING.yml` 与 `.github/workflows/claude.yml`，且 `codewiki/specs/` 中 10 份已落地设计稿未标注归档状态。
- **决策**：
  1. **建立发版规范 SSOT（`codewiki/releasing.md`）**：统一收口版本边界、单更新通道下的三级发布模型（L1 Dry-run 构建验证 / L2 按需 GitHub Pre-release 预览版及启用前置清单 / L3 Stable 正式版）、正式发版 Checklist、Hotfix 与 Draft/Published 失败止损规则；`AGENTS.md`、`README.md`、`REVIEW.md` 精简为摘要并链接指向 `codewiki/releasing.md`。
  2. **同步上游基线与升级 `README.md`**：明确区分原始分叉基线 `v1.45.0` 与最近选择性同步基线 `v1.46.0–v1.51.0`；在保留个人自用/AI 辅助声明的前提下，为 `README.md` 补齐项目简介、与上游核心差异、本地开发校验命令与文档导航表。
  3. **清理上游残留与归档 Specs**：删除 `.github/FUNDING.yml` 与 `.github/workflows/claude.yml`；收敛 `.github/ISSUE_TEMPLATE/config.yml` 为个人 Fork 定位；在 `codewiki/README.md` 补齐 `releasing.md` 与 `specs/` 索引，并为 `codewiki/specs/*.md`（10 份）统一补加“已归档（已落地）”状态头。
- **影响文件**：`codewiki/releasing.md`（新增）、`codewiki/{README,fork-decisions}.md`、`codewiki/specs/*.md`、`AGENTS.md`、`README.md`、`REVIEW.md`、`.github/ISSUE_TEMPLATE/config.yml`、`.github/FUNDING.yml`（删除）、`.github/workflows/claude.yml`（删除）。
