# AGENTS.md

Repository guidance for developing and maintaining **Skills Master** (Fork SemVer `0.1.0+`, forked from **Skills Manager** `v1.45.0`).

> **Fork Remote Safety**: This repo is a personal fork (`origin` = `Pathto1804/skills-master`). **NEVER push or open PRs to `upstream` (`xingkongliang/skills-manager`)** — see [§8 Fork Git & 远端安全红线](#8-fork-git--远端安全红线严禁推向上游) before any `git push` or `gh` remote action.

> Also read [REVIEW.md](./REVIEW.md) (defect-driven review checklist), [docs/skill-format-detection-spec.md](./docs/skill-format-detection-spec.md), and the [CodeWiki](./codewiki/README.md) before modifying core sync, git, scanning, or UI logic.

---

## 1. Project Overview

**Skills Master** is a cross-platform desktop app and shared-core CLI for managing AI coding/assistant agent skills from a central library (`~/.skills-master` by default, relocatable via `repo-config.json`).

- **Frontend**: React 19, TypeScript, Vite 7, Tailwind CSS 3, React Router 7, `react-i18next`, `@dnd-kit`, `@hello-pangea/dnd`, `sonner`
- **Desktop Shell & Backend**: Tauri 2 + Rust (`edition = "2021"`, `rust-version = "1.77.2"`), SQLite (`rusqlite` bundled), `git2` (`default-features = false`, local tree/merge only) + system `git` CLI, `notify`, `keyring`, `clap`
- **Shared Core CLI**: `skills-master-cli` (`src-tauri/src/bin/skills-master-cli.rs`), sharing the same `app_lib` crate, SQLite DB, central library, and sync engine as the GUI.

---

## 2. CodeWiki 维护规范（强制）

为保障本 Fork 长期迭代、痛点改造与多人/多 Agent 协作时的上下文准确性，仓库在 [`codewiki/`](./codewiki/README.md) 维护结构化的项目知识库。

### 2.1 CodeWiki 目录与路径清单

| 路径 | 职责与内容范围 |
|---|---|
| `codewiki/README.md` | CodeWiki 总索引、文档约定、同步检查清单 |
| `codewiki/architecture.md` | 整体分层架构、GUI 与 CLI 共享内核、启动生命周期、后台任务调度 |
| `codewiki/modules.md` | 前端视图/上下文与 Rust `commands/`、`core/` 核心模块职责映射 |
| `codewiki/data-and-sync-flows.md` | SQLite Schema、`.skills-manager/` 元数据双写与重索引、部署安全策略、Git 备份与对象级合并流 |
| `codewiki/fork-decisions.md` | 本 Fork 的痛点分析、改造记录、行为变更与架构决策日志（ADR） |

### 2.2 强制同步规则

1. **改前必读**：在修改核心模块、调整业务流程或修复复杂问题前，先查阅对应的 `codewiki/` 文档与源码，避免基于过时认知修改。
2. **改后必同步（Hard Requirement）**：**每次代码或配置变更**（包括但不限于新增/修改功能、调整模块职责、修改 IPC 命令或 CLI 子命令、变更 DB Schema / 元数据格式、调整同步/备份逻辑、修复关键行为 Bug、记录 Fork 痛点优化决策），**必须在同一次变更中严格同步更新对应的 `codewiki/` 文件**。
3. **无例外交付标准**：
   - 若本次改动影响了架构、模块边界、数据流或用户可感知行为，未同步更新 `codewiki/` 视为任务未完成。
   - 若新增了功能模块或重构了文件路径，必须同时更新 `codewiki/modules.md`（及本文件相关路径说明）。
   - 所有在本 Fork 中做出的痛点优化与不同于上游的设计取舍，必须追加记录到 `codewiki/fork-decisions.md`。
   - 仅限局部纯样式微调或文案错别字修复且不涉及结构/行为变化时，可不改文档，但应在提交说明或汇报中确认无需同步 CodeWiki。

---

## 3. Repository Structure & Core Modules

| Path | Purpose |
|---|---|
| `src/App.tsx`, `src/context/AppContext.tsx`, `src/context/ThemeContext.tsx` | Router, global app state, Tauri event listeners (`app-files-changed`, `skills-auto-updated`, `tray-open-updates`), startup update checks, theme/text scale |
| `src/views/` | Pages: `Dashboard.tsx`, `MySkills.tsx` (central library), `WorkspaceView.tsx` + `workspaceConfigs.ts` (Coding & Lobster global workspaces), `InstallSkills.tsx`, `ProjectDetail.tsx`, `Backup.tsx`, `Settings.tsx` |
| `src/components/` | UI components, detail sheets (`SkillDetailPanel.tsx`, `DetailSheet.tsx`), diff/markdown viewers, dialogs, preset/tag/agent controls |
| `src/lib/tauri.ts` | Typed wrappers around Tauri `invoke(...)` commands |
| `src/i18n/` | Locale JSON files (`en.json`, `zh.json`, `zh-TW.json`, `es.json`, `ko.json`) |
| `src-tauri/src/lib.rs` | Tauri builder setup, startup background tasks, tray menu, window close/quit/restart lifecycle, IPC command handler registration |
| `src-tauri/src/bin/skills-master-cli.rs` | `skills-master-cli` (`repo`, `agents`/`tools`, `skills`, `presets`/`scenarios`, `git`, `projects`, `--json`, `--skills-root`) |
| `src-tauri/src/commands/` | Tauri IPC command layer (`skills.rs`, `sync.rs`, `presets.rs`, `projects.rs`, `tools.rs`, `agent_workspace.rs`, `scan.rs`, `browse.rs`, `git_backup.rs`, `settings.rs`) |
| `src-tauri/src/core/app_state.rs` | Startup initialization (`initialize_store` / `initialize_cli_store`): repo check, DB open/migration, legacy tool-key migration, repo-move repointing, metadata reindex, startup sync |
| `src-tauri/src/core/skill_store.rs` & `migrations.rs` | SQLite access (`WAL`, foreign keys, `5s` busy timeout) and schema migrations (`LATEST_VERSION = 10`), AES-256-GCM encryption for sensitive settings |
| `src-tauri/src/core/central_repo.rs` | Central repo resolution (`repo-config.json`), pending repo moves, startup warnings/error stash |
| `src-tauri/src/core/sync_metadata.rs` | `.skills-manager/` file-based metadata (`schema.json`, `skills/`, `scenarios/`) used as the portable source of truth across Git backup and startup reindex |
| `src-tauri/src/core/sync_engine.rs` | Filesystem deployment (`symlink`/Windows junction or `copy`), overlap guard (`ensure_dst_not_inside_src`), ownership/conflict checks (`ReplacePolicy`) |
| `src-tauri/src/core/scenario_service.rs` | Preset/scenario sync orchestration, per-agent toggles, startup sync-mode conversion, target cleanup |
| `src-tauri/src/core/tool_adapters.rs` & `tool_service.rs` | Built-in agent adapters (`ToolCategory::Coding` / `Lobster`), custom tools, path overrides, legacy key migration |
| `src-tauri/src/core/installer.rs`, `skill_metadata.rs`, `content_hash.rs` | Local/archive/git skill installation, `SKILL.md`/`skill.md` frontmatter parsing, directory content hashing |
| `src-tauri/src/core/git_backup.rs`, `auto_backup.rs`, `core/merge/` | Unified system `git` backup (`proxy_url` sync, device identity, 300s network timeout), debounced auto-backup, and local `git2` object-level 3-way skill merge (`merge_engine`) |
| `src-tauri/src/core/git_command.rs`, `git_credentials.rs`, `git_fetcher.rs` | System `git` discovery (`PATH` + platform install fallbacks, `CREATE_NO_WINDOW`), OS keychain + `git-askpass.sh` credential injection, system `git` skill cache fetching, and local `git2` tree checks |
| `src-tauri/src/core/file_watcher.rs`, `skill_auto_updater.rs`, `cli_bridge.rs` | Filesystem watcher with self-write mute, periodic update checker, and `~/.skills-master/bin/skills-master-cli` publishing |
| `skills/manage-skills/SKILL.md` | Agent-facing skill documentation for driving `skills-master-cli` |
| `scripts/` | `check-ui-spec.mjs`, `check-i18n.mjs`, `check-version.mjs`, `prepare-release.mjs`, `run-rust-cli.mjs` |
| `codewiki/` | Versioned architecture, module, flow, and fork decision wiki (must stay in sync with code changes) |

---

## 4. Core Architecture & Critical Maintenance Invariants

1. **DB vs. Sync Metadata (`sync_metadata.rs`)**:
   - At startup (`app_state.rs`), if `.skills-manager/` metadata exists, `reindex_from_metadata` reconciles SQLite from disk metadata.
   - Any persistent change to skills, tags, presets/scenarios, or per-preset tool toggles must update both SQLite and `sync_metadata` (otherwise it vanishes on next launch).
2. **Terminology (Presets vs. Scenarios)**:
   - UI and CLI present **Presets**. Database tables (`scenarios`, `scenario_skills`, `scenario_skill_tools`) and Rust core/metadata modules retain **scenario** naming for Git Backup backward compatibility.
3. **Deployment Safety & Shared Agent Directories**:
   - Deployment targets are governed by `ReplacePolicy` (`NoClobber`, `Recorded { mode }`, `UserConfirmed`) in `sync_engine.rs`. Never delete or overwrite unmanaged user directories.
   - Copy-mode targets cannot prove unedited state by `content_hash` alone (hashing skips `.gitignore` and caches). Always preserve safety checks before deletion (`remove_recorded_target*`).
   - Multiple tools can share one directory (e.g., `~/.config/agents/skills` or `.agents/skills`). Removing or disabling one tool must check whether another active target still references the same canonical path before removing files on disk.
   - Project-level deployments (`<repo>/.<agent>/skills`) are managed independently from global `skill_targets`.
4. **Concurrency & Network Locking (`repo_lock.rs`)**:
   - Central repo and git cache operations synchronize via `RepoLock` (and cache slot locks). Never hold `RepoLock` across network round-trips; prefetch remote state first, then lock for state writes.
   - Network git commands must run with timeout/cancellation support (`NETWORK_TIMEOUT` / `run_git_watched`), and full vs. `-sparse` cache slots are not interchangeable.
5. **Windows Platform Rules**:
   - Never construct paths with string `/` joins; always use `Path` / `PathBuf` (`join`).
   - Windows process spawns must avoid flashing console windows (use `git_command()` for git spawns, `CREATE_NO_WINDOW` for other subprocesses).
   - Account for Windows symlink/junction behavior and copy-mode fallbacks (e.g., adapters requiring copy mode on Windows). Validate `cfg(windows)` changes explicitly.
6. **Skill Detection Rules**:
   - Canonical marker is `SKILL.md`; `skill.md` is supported for legacy compatibility. Never treat `README.md` or `CLAUDE.md` as skill markers (see `docs/skill-format-detection-spec.md`).
7. **CLI Bridge Contract (`cli_bridge.rs`)**:
   - The app publishes the bundled `skills-master-cli` binary to `~/.skills-master/bin/` and writes `.version` last after verifying `--version` matches `CARGO_PKG_VERSION`. Never break this stamp ordering.
8. **Release, Versioning & Packaging Contract**:
   - **Version Registry (Authoritative Boundaries)**:
     | Version Surface | Current / Range | Owner | Files & Governance Rule |
     |---|---|---|---|
     | App & CLI Version | `0.1.0+` | Fork | Synchronized across `package.json`, `package-lock.json` (root + `packages[""]`), `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `CHANGELOG.md`, `CHANGELOG-zh.md`, and `skills-master-cli --version` (`CARGO_PKG_VERSION`). |
     | SQLite Schema | `LATEST_VERSION = 10` | Upstream-shared | `src-tauri/src/core/migrations.rs` (synced from upstream `v1.46.0` adding `skill_notes`). Fork must NOT increment independently; `legacy_migration.rs` rejects legacy DBs with `user_version > LATEST_VERSION` and strips `whats_new_seen_version`. |
     | Metadata & Merge Protocol | `SCHEMA_VERSION = 1`, `APP_MIN_VERSION = "2.0.0"`, `MERGE_PROTOCOL_VERSION = 2` | Upstream-shared | `src-tauri/src/core/sync_metadata.rs`, `src-tauri/src/core/merge/protocol.rs`. Fork must NOT alter; never compare `APP_MIN_VERSION` against Fork `0.x` app versions. |
     | Upstream Sync Baseline | `v1.45.0` | Fork-tracked | Recorded in `AGENTS.md` header and recorded as `Synced upstream Skills Manager vA.B.C` in the next Fork release's `Developer & Governance` section. |
   - **Independent Fork SemVer (`0.1.0+`)**: Fork versioning is decoupled from upstream and starts at `0.1.0` (`MAJOR.MINOR.PATCH` only; no `-beta`/`-rc` pre-release suffixes because frontend `compareVersions` expects numeric segments; respect Windows MSI limits `255.255.65535`).
     - In `0.x`: bump `PATCH` for bug fixes / upstream patch syncs; bump `MINOR` for new features, upstream minor/major syncs, or breaking CLI/`--json` changes; docs/CI-only changes do not cut a release.
     - Promote to `1.0.0` only after: (1) verifying an end-to-end Release install → in-app auto-update, (2) declaring CLI `--json` stable, and (3) two consecutive green release pipeline runs. After `1.0.0`, follow standard SemVer.
   - **5-File Sync & Gate**: Version bumps must stay synchronized across the 5 manifest/lock files plus `CHANGELOG.md` and `CHANGELOG-zh.md` (via `npm run release:prepare -- <patch|minor|major|x.y.z>` on `chore/release-vX.Y.Z`, checked by `npm run lint` and `npm run release:check -- --tag vX.Y.Z` in `.github/workflows/release.yml`).
   - **Tag & Rollback Discipline**: Push annotated tags (`vX.Y.Z`) on `main` individually (`git push origin vX.Y.Z`, never `--tags`/`--follow-tags`). Never delete/retag or reuse a published version; if a faulty release ships, mark it pre-release and patch forward (`X.Y.(Z+1)`).
   - This fork intentionally diverges from upstream `skills-manager` naming (`productName: "skills-master"`, `identifier: "com.skillsmaster.desktop"`, binary `skills-master-cli`, `~/.skills-master`, `<config_dir>/skills-master/`, `skills-master.db`) so it installs and runs side-by-side with upstream `Skills Manager` without overwriting configs, libraries, or single-instance locks (see `[Fork-004]`). Internal protocol markers (`skills/.skills-manager/`, `refs/skills-manager/*`, `scenarios*` SQLite tables) remain unchanged for Git Backup compatibility.
   - Do not modify `CHANGELOG.md` / `CHANGELOG-zh.md` with an `[Unreleased]` section for ordinary dev commits unless preparing a release.

---

## 5. UI 风格规范 (Enforced by `scripts/check-ui-spec.mjs`)

`npm run lint` runs `node scripts/check-ui-spec.mjs` against `src/**/*.{ts,tsx,css}`:

- **Border Radius Scale**:
  - `rounded-xl`: cards, panels, dialogs
  - `rounded-lg`: buttons, inputs
  - `rounded-md`: icon buttons, segments, menu items
  - `rounded-full`: pills, tags, badges
  - `rounded-[4px]`: restricted to agent icon cells and small square sidebar/picker checkboxes listed in `FOUR_PX_CELLS`. Avoid bare `rounded`, `rounded-sm`, `rounded-2xl`, `rounded-3xl`, or arbitrary radii.
- **Typography Scale**:
  - `text-[17px]` (page title), `text-[14px]` (card title), `text-[13px]` (body), `text-[12px]` (secondary), `text-[11px]` (pill).
  - Avoid `text-xs`, `text-sm`, `text-base`, `text-lg`, etc., or off-scale pixel sizes outside documented exceptions.
- **Colours & Dark Mode**:
  - Prefer semantic theme tokens from `tailwind.config.js` / `src/index.css` (`bg-surface`, `bg-background`, `text-primary`, `text-secondary`, `text-muted`, `border-border-subtle`, `text-accent`, etc.).
  - Do not use hex/rgb/hsl colour literals in Tailwind arbitrary classes (outside documented exceptions).
  - Any Tailwind palette `text-<color>-{50..400,700..950}` shade must be paired with a `dark:` variant in the same class string (or use `500`/`600`).

---

## 6. i18n 规范 (Enforced by `scripts/check-i18n.mjs`)

`npm run lint` runs `node scripts/check-i18n.mjs`:

- `src/i18n/en.json` is the source of truth.
- `src/i18n/zh.json` must match `en.json` key-for-key (no missing keys).
- Other locales (`zh-TW.json`, `es.json`, `ko.json`) may lag on new keys, but must not retain keys removed from `en.json` and must preserve `{{placeholder}}` variable names.

---

## 7. Verification & Development Commands

Run the checks matching what changed (mirrors `.github/workflows/frontend.yml` and `.github/workflows/test.yml`):

```bash
# Frontend lint (ESLint + UI spec + i18n + version consistency)
npm run lint

# Strict release version & tag gate
npm run release:check -- --tag v0.1.0

# Frontend unit/component tests (Vitest)
npm test

# Frontend typecheck & production bundle (use `npm run build`, NOT bare `tsc --noEmit`)
npm run build

# Rust backend & CLI tests
cargo test --manifest-path src-tauri/Cargo.toml

# Run desktop app in dev mode
npm run tauri:dev

# Run CLI from source
npm run cli -- --help
```

> Note: Bare `tsc --noEmit` checks no files because the root `tsconfig.json` only defines project references (`tsconfig.app.json`, `tsconfig.node.json`). Always use `npm run build` (which runs `tsc -b && vite build`).

---

## 8. Fork Git & 远端安全红线（严禁推向上游）

### 8.1 远端安全红线（仅同步上游，不向上游提 PR）

本仓库为个人自用 Fork（`origin` = `Pathto1804/skills-master`），**通常仅单向拉取并同步上游（`upstream` = `xingkongliang/skills-manager`）更新，不会向上游提交 PR**（除非用户明确且单独要求向上游开源项目贡献）。所有 AI Agent 在执行任何 Git 推送或 GitHub CLI 远端操作前，**必须遵守以下硬性限制**：

1. **推送前必核对远端（Mandatory Pre-Push Check）**：
   - 执行任何 `git push` 或 `gh pr` 命令前，先运行 `git remote -v` 与 `git branch -vv` 确认目标远端 URL。
   - `origin` 必须指向个人 Fork 仓库（`https://github.com/Pathto1804/skills-master.git`），`upstream` 指向原仓库（`https://github.com/xingkongliang/skills-manager.git`）。
2. **严禁向 `upstream` 推送或提 PR**：
   - **绝对禁止**执行 `git push upstream ...`，或任何将本地修改推送到 `xingkongliang/skills-manager` 的操作。
   - `upstream` 仅用于只读拉取与同步上游代码（如 `git fetch upstream`、`git merge upstream/main`）。为防止上游 `v1.*` 标签污染本地 `refs/tags/v*` 与 `origin`，维护者本机克隆已配置 `git config remote.upstream.tagopt --no-tags` 与 `git config --add remote.upstream.fetch '+refs/tags/*:refs/tags/upstream/*'`（新克隆或换机后需重新执行）。
   - 使用 `gh pr create` 等命令时，GitHub CLI 可能默认将 `upstream`（原仓库）设为 PR 目标仓库；**严禁向原仓库创建 PR**，在个人 Fork 内创建 PR 必须显式指定 `--repo Pathto1804/skills-master`（维护者本机克隆已执行 `gh repo set-default Pathto1804/skills-master` 锁定默认仓库，对应 `.git/config` 中 `remote.origin.gh-resolved = base`；新克隆或换机后需重新执行）。
3. **禁止裸 `git push`**：
   - 推送时必须显式写出个人远端和分支名（如 `git push origin main` 或 `git push -u origin <branch>`），并先确认当前分支的 tracking remote 并非 `upstream`。
   - 维护者本机克隆已配置 `git remote set-url --push upstream no_push`（对应 `.git/config` 中 `remote.upstream.pushurl = no_push`）作为底层防误触保护；因 `.git/config` 不受 Git 跟踪，新克隆或换机后需重新执行。

### 8.2 轻量 GitHub Flow 工作流

本仓库采用适合单人 Fork + AI Agent 协作的**轻量 GitHub Flow**，避免多长期分支的维护成本，同时保留跨平台 CI 护栏：

1. **单一长期主干 `main`**：
   - `main` 为唯一长期分支，始终保持可构建、可测试状态；**不在 `main` 上直接开发**，确保个人发布基线干净，也使 AI Agent 能在功能分支上安全执行原子提交。
2. **短生命周期分支**：
   - 每个独立任务从最新 `main` 切出短分支，任务完成后合入 `main` 并**立即删除本地及远端分支**：
     - `feat/<topic>`：新功能或 Fork 痛点改造
     - `fix/<topic>`：缺陷修复
     - `chore/<topic>` / `docs/<topic>`：依赖、工具链、CodeWiki 或文档更新
     - `sync/upstream-<tag-or-date>`：同步上游版本专用分支（与自研改动隔离）
3. **按风险分流的合入路径**：
   - **涉及 `src-tauri/**`（跨平台 Rust / Windows-macOS 差异）或中大型重构**：推送分支到 `origin` → 在个人 Fork 内创建 PR（`gh pr create --repo Pathto1804/skills-master`）→ 待 `.github/workflows/test.yml`（Linux + Windows；macOS 仅在每周一定时巡检（UTC `17 3 * * 1`）、手动 `workflow_dispatch` 或 PR 携带 `run-macos` 标签时运行，不随每次 `push: main` 自动触发）与 `.github/workflows/frontend.yml` 通过后合并。
   - **纯文档、纯前端小改或配置微调**（本地 `npm run lint && npm test && npm run build` 已完整覆盖）：本地验证通过后可直接合并回 `main` 并 `git push origin main`，无需走 Web PR 流程。
4. **合并策略**：
   - **Fork 自研分支**：优先使用 `Squash and Merge`（或整理为少量语义化原子提交后合并），保持线性清晰历史，便于日后排查上游同步冲突与单次 `revert`。
   - **上游同步分支（`sync/upstream-*`）**：**必须使用普通 Merge Commit（严禁 Squash / Rebase）**，以保留与 `upstream/main` 的共同祖先（merge-base），防止后续同步反复冲突。
5. **上游同步冲突与发版规则**：
   - 在 `sync/upstream-*` 分支解决合并冲突时：5 个版本文件中的 Fork 版本号字段与 `CHANGELOG.md` / `CHANGELOG-zh.md` 一律保留 Fork 侧（`--ours`）；依赖变更正常合并；`migrations.rs` 与协议常量沿用上游；合并后同步更新本文顶部上游基线，并在下一个 Fork 版本的 `Developer & Governance` 中记录 `Synced upstream Skills Manager vA.B.C`。
   - 改动须在同一分支同步更新 `codewiki/`（见 §2.2）。
   - 发版准备统一在 `chore/release-vX.Y.Z` 分支执行 `npm run release:prepare`，手写两份 CHANGELOG 后通过 Fork 内 PR 合入 `main`，再经用户授权通过以下任一方式触发 `.github/workflows/release.yml`：
     - **推荐路径（`workflow_dispatch` on `main`，命中并保存跨版本 Release 缓存）**：在 `main` 分支触发 `workflow_dispatch` 并传入 `release_tag=vX.Y.Z`（前置门禁校验通过后自动在已验证 `GITHUB_SHA` 上创建并推送 annotated tag `vX.Y.Z`、执行双平台构建与验签并公开 Release）；若 `release_tag` 留空则执行不建 tag、不建 Release 的双平台干跑并预热 `main` 缓存。
     - **兼容路径（`push: tags`）**：在 `main` 本地打 annotated tag `vX.Y.Z` 并定向推送（`git push origin vX.Y.Z`），以只读方式复用 `main` 上已预热的 Release 缓存。
