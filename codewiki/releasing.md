# 版本管理与发版规范（Release & Versioning Guide）

本文档为 **Skills Master** 仓库的**发版与版本治理单一事实源（SSOT）**，采用适用于个人桌面端项目的轻量行业实践（单主干 `main` + 单稳定更新通道 + 分级发布模型）。`AGENTS.md`、`README.md` 与 `REVIEW.md` 均以本文档为准。

---

## 1. 版本号体系与边界（Version Registry）

| 版本面 | 当前状态 / 范围 | 归属 | 治理规则 |
|---|---|---|---|
| **App & CLI 版本** | `0.1.0+`（独立 Fork SemVer） | Fork 独立演进 | 5 文件同步：`package.json`、`package-lock.json`（root + `packages[""]`）、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`，同步维护 `CHANGELOG.md` / `CHANGELOG-zh.md` 与 `skills-master-cli --version`（`CARGO_PKG_VERSION`）。 |
| **SQLite Schema** | `LATEST_VERSION = 10` | 沿用上游 | `src-tauri/src/core/migrations.rs`。Fork **禁止独立递增**；`legacy_migration.rs` 校验 `user_version <= LATEST_VERSION`。 |
| **元数据与合并协议** | `SCHEMA_VERSION = 1`、`APP_MIN_VERSION = "2.0.0"`、`MERGE_PROTOCOL_VERSION = 2` | 沿用上游 | `src-tauri/src/core/sync_metadata.rs`、`src-tauri/src/core/merge/protocol.rs`。Fork **禁止修改**，也不要拿 `APP_MIN_VERSION` 与 Fork `0.x` 版本比较。 |
| **上游同步基线** | 原始分叉 `v1.45.0`；最近选择性同步 `v1.46.0–v1.51.0` | Fork 追踪 | 每次选择性/全量同步上游后，更新 `AGENTS.md` 头部说明，并在下个发版的 `Developer & Governance` 中注明同步范围。 |

### 1.1 SemVer 演进策略

- **版本号格式**：正式版严格为 `MAJOR.MINOR.PATCH`（受 Windows WiX MSI `255.255.65535` 上限约束）。
- **`0.x` 阶段（当前）**：
  - `PATCH`（`0.1.x`）：Bug 修复、配置/打包微调、小规模体验优化、上游补丁同步。
  - `MINOR`（`0.x.0`）：新功能、较大幅度 UI/架构改动、上游跨多版本特性同步、或破坏性 CLI / `--json` 输出变更。
  - 仅文档、CI、重构且无用户可感知行为变更的改动**不单独发版**，随下次功能/修复合并发布。
- **升级至 `1.0.0` 的门槛**：满足以下 3 项后再升 `1.0.0`，此后遵循标准 SemVer（破坏性变更升 `MAJOR`）：
  1. 完成至少一次端到端「Release 安装 → 端内自动更新」真机闭环验证；
  2. 宣布 `skills-master-cli --json` 输出契约进入稳定期；
  3. 连续两次 Release 流水线（Windows + Linux）零干预全绿。

---

## 2. 分级发布模型（含预览版 / Beta / RC 策略）

本仓库**不维护**多长期分支（无 `develop` / `release/*`），也**不维护**多条端内自动更新通道（stable / beta channel），而是采用轻量三层模型：

| 级别 | 触发 / 命名 | 适用场景 | CHANGELOG | 端内自动更新（`latest.json`） |
|---|---|---|---|---|
| **L1 · 构建验证（Dry-run）** | `release.yml` `workflow_dispatch`（`release_tag` 留空） | 日常验证 Windows/Linux 打包、调整 NSIS/CI 配置自测、预热 `main` 缓存 | 不写 | **否**（不建 tag、不建 Release） |
| **L2 · 预览版 / 候选版（Beta / RC，按需）** | `vX.Y.Z-beta.N` / `vX.Y.Z-rc.N`（GitHub Release 标记 `Pre-release`） | **仅用于**大版本里程碑（如 `v1.0.0-rc.1`）或涉及存储/迁移/打包方式的高风险改动；日常 `0.x` 迭代无需发 Beta | 简写（合入正式版条目，不单独堆积） | **否**（GitHub `/releases/latest` 自动跳过 Pre-release，仅支持手动下载验证） |
| **L3 · 正式版（Stable）** | `vX.Y.Z`（`main` 上 annotated tag） | 常规稳定发布，面向日常使用与端内自动更新 | **必写**（中英双语，发版时手写，不用 `[Unreleased]`） | **是**（验签通过后公开，自动更新 `releases/latest`） |

### 2.1 预览版（Beta / RC）的工具链边界与启用前置清单

> **当前状态**：为保持个人项目工具链极简，当前自动化脚本与前端代码**仅启用 L1（Dry-run）与 L3（Stable）**；日常验证请优先使用 L1 干跑构建或本地打包。

当后续确有必要发布可下载的公开 **L2（`-beta.N` / `-rc.N`）** 预览包时，只需按需完成以下 4 处最小改动即可启用（保持单稳定更新通道不变）：

1. **`scripts/check-version.mjs` 与 `scripts/prepare-release.mjs`**：放宽正则以允许 `-beta.<n>` / `-rc.<n>` 后缀（仍校验核心 3 段数字满足 MSI 边界）。
2. **`.github/workflows/release.yml`**：当 `effective_tag` 含 `-` 时自动设置 `prerelease: true`（确保不覆盖 `releases/latest`），并跳过对 `latest.json` 覆盖正式通道的假设。
3. **`src/lib/changelog.ts`**：升级 `compareVersions` 支持按 SemVer 2.0 比较预发布后缀（避免 `Number("0-beta")` 产生 `NaN`）。
4. **Windows MSI 兼容**：预发布构建仅面向 NSIS（`setup.exe`）或接受 Tauri 对 MSI `ProductVersion` 剥离预发布后缀的行为。

---

## 3. 正式发版标准操作流程（Release Checklist）

### 步骤 1：在短分支准备版本与双语 CHANGELOG
1. 确保本地 `main` 已同步最新且工作区干净，切出短分支：`git checkout -b chore/release-vX.Y.Z`。
2. 执行版本同步脚本（自动更新 5 个 manifest/lock 文件并在两份 CHANGELOG 插入模板）：
   ```bash
   npm run release:prepare -- <patch|minor|major|X.Y.Z>
   ```
3. 手写完善 `CHANGELOG.md`（英文）与 `CHANGELOG-zh.md`（中文），包含：
   - `Release Overview / 发布概览`
   - `User-facing / 用户可见更新`
   - `Developer & Governance / 开发者与治理更新`（若含上游同步，注明 `Synced upstream Skills Manager vA.B.C`）
   - 严禁在日常开发提交中维护 `[Unreleased]` 章节。
4. 运行本地发版前门禁校验：
   ```bash
   npm run lint
   npm run release:check -- --tag vX.Y.Z
   ```
5. 推送分支到个人远端 `origin` 并在 `Pathto1804/skills-master` 创建 PR（`--repo Pathto1804/skills-master`），待 CI 通过后 **Squash and Merge** 合入 `main`，并清理短分支。

### 步骤 2：触发 Release 流水线（经明确授权）
- **推荐路径（`workflow_dispatch` on `main`，复用并保存跨版本缓存）**：
  - 在 GitHub Actions 运行 `Build & Release`（`main` 分支），填写 `release_tag = vX.Y.Z`。
  - 流水线自动执行：`prepare` 校验门禁并创建/推送 annotated tag → Windows-x64 & Linux-x64 并行构建与签名 → 上传安装包、`latest.json`、`*.sig` 与 `skills-master-cli` 至 Draft Release → `verify-updater-assets` 校验完整性 → `publish-release` 公开正式版。
- **兼容路径（本地打 tag 定向推送）**：
  - 在最新 `main` 上执行 `git tag -a vX.Y.Z -m "Release vX.Y.Z"`，核对 `git remote -v` 后执行 `git push origin vX.Y.Z`（**严禁** `--tags`、`--follow-tags` 或推送至 `upstream`）。

---

## 4. 热修（Hotfix）、失败止损与回滚纪律

1. **热修（Hotfix）**：
   - 从最新 `main` 切出 `fix/<topic>`，修复并验证合入 `main` 后，直接按步骤 1–2 发布 `vX.Y.(Z+1)`。
2. **未公开的失败构建（Draft 阶段）**：
   - 若 `build` 或 `verify-updater-assets` 失败，`publish-release` 不会执行，Release 仍处于 **Draft** 状态且对用户不可见。
   - 此时可直接删除该 Draft Release 以及本地/远端（`origin`）对应的 `vX.Y.Z` tag，修复问题后重新触发。
3. **已公开的缺陷版本（Published 阶段）**：
   - **严禁**删除、重打或复用已公开的版本号和 tag（会破坏客户端缓存与签名校验）。
   - 立即在 GitHub 将该问题 Release 标记为 **`Pre-release`**（使其退出 `/releases/latest`，自动回退到上一个正常正式版），随后向前发布修复版本 `vX.Y.(Z+1)`。

---

## 5. 平台与产物约定

- **发布平台**：`Windows-x64`（NSIS `*-setup.exe` `installMode: "both"` + MSI + `skills-master-cli-Windows-x64.exe`）与 `Linux-x64`（AppImage / Deb / RPM + `skills-master-cli-Linux-x64`）。
- **macOS 策略**：因无 Apple Developer ID 公证，不随 Release 分发 macOS 安装包；由 `.github/workflows/test.yml` 每周一 UTC `17 3 * * 1` 定时运行 `macos-tests` 保活（PR 亦可加 `run-macos` 标签按需触发）。
- **上游同步冲突规则**：在 `sync/upstream-*` 分支（必须用普通 Merge Commit，禁 Squash/Rebase）解决冲突时，5 个版本文件中的 Fork 版本号与 `CHANGELOG*.md` 一律保留 Fork 侧（`--ours`）；`migrations.rs` 与协议常量沿用上游。
