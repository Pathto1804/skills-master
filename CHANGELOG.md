# Changelog

All notable changes to **Skills Master** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> Releases prior to `0.1.0` belong to the upstream [Skills Manager](https://github.com/xingkongliang/skills-manager) project (forked at [`v1.45.0`](https://github.com/xingkongliang/skills-manager/blob/v1.45.0/CHANGELOG.md)).

## [0.1.3] - 2026-12-28

### Release Overview
- Major feature and upstream-alignment release introducing local skill baseline snapshots, in-app CodeMirror 6 editing with a unified diff & three-way Merge Review workbench, plus selective P0/P1/P2 follow-ups from upstream Skills Manager `v1.46.0`–`v1.51.0` (SQLite `v10` `skill_notes`, 3 new agents, shared folders, known git repos, one-click add-to-agents, command palette agent/backup search, `AgentDots`, consolidated `FilterMenu`, `HeldBackDialog`, and `PresetBar`/`PresetMenu` refinements).

### User-facing
- **Local editing, baselines & three-way merge workbench** — Edit skill files directly in-app with CodeMirror 6 (keeping cursor/undo across source and split preview), inspect baseline diffs and source diffs with a single-scroll unified/split viewer and one-click Edit, and resolve upstream conflicts via the seamless three-way Merge Review workbench while local customizations are protected from silent overwrites.
- **New agents & frontmatter compatibility** — Added Freebuff CLI, CodeArts Doer, and Rovo CLI adapters (with no-default-project-dir safety); renamed Cursor / `grok` display names to Grok Build / Grok Build CLI; added CLI-only Antigravity detection; fixed `SKILL.md` frontmatter parsing for `---` inside values and UTF-8 BOM files; restored macOS title bar double-click maximize and Cyrillic font spacing.
- **Local skill notes** — Add one-line local notes on library skills from the card menu, list view, or detail panel (searchable, stored only in the local database, never written to `SKILL.md` or Git backup).
- **Shared folders & new skills in tracked repos** — Agent pages show extra shared folders read by each agent (including OpenCode reading `~/.agents/skills`) with read-only badges and source filtering, plus read-only `read_by` hints on Settings cards. Library surfaces newly added skills in tracked Git repositories (`new_in_repo`) and deduplicates startup update checks.
- **Faster install & add-to-agents flow** — The Git Install tab lists previously installed repositories for quick re-preview without exposing embedded credentials in inputs or titles; `BatchImportDialog` shows search from 4 items, sorts uninstalled first, and keeps Select All safe. Installing a skill now offers a one-click "Add to Agents" toast action (and `+ Agent` pill on installed marketplace cards) remembering your last selected agents.
- **Cleaner UI & safer presets** — `⌘K`/`Ctrl+K` Command Palette now searches enabled agents and the Backup page with a sidebar search button; Workspace and Project pages quiet normal `in_sync` badges and use `Unlink` for managed removal. Cards show deployed agents via `AgentDots` with a `+` popover toggle; Library consolidates Channel/Source into `FilterMenu` (keeping standalone `PresetPicker` and `customizedOnly`), remembers session filters, adds `updatesOnly` and `HeldBackDialog` for held-back batch updates, and shows two-line descriptions. `PresetBar` switches to logical counts with explicit popover menus, and the All-Agents overview uses `PresetMenu`. Manual backups now tag an already-pushed `HEAD` so they appear in history.

### Developer & Governance
- Selectively synced upstream Skills Manager `v1.46.0`–`v1.51.0` (`#14`–`#20`); deferred `@tauri-apps/cli ^2.13.1` (`#748`) and Linux AppImage `open = "5"` (`#750`).
- **SQLite Schema `v9 → v10`**: Added `skill_notes` table (no foreign key so notes survive reindex/restore) to match upstream `v1.46+` compatibility (`legacy_migration.rs` checks `user_version <= LATEST_VERSION`).
- **CLI changes (`skills-master-cli`)**: Exposed `children` on multi-skill bundles (`list`/`show`/`status`) and matched them in `--query`; added `skills note <skill> [text] [--dry-run]` and `note` in `skills show`; added `new_in_repo` to `skills check` and `also_reads`/`read_by` to `agents list`; clarified `deployed_to` contract in `--help`; upgraded `BatchUpdateSkillsResult.held_back` to `held_back_ids` while keeping `skipped_customized`.
- **CI & Governance**: Sped up PR CI and Release workflows (`#14`) and added a weekly scheduled macOS compatibility sweep (`#15`); recorded `[Fork-018]`–`[Fork-032]` in `codewiki/fork-decisions.md`.

## [0.1.2] - 2026-12-17

### Release Overview
- Patch release upgrading the Windows NSIS installer (`*-setup.exe`) to dual-scope (`both`) mode with UAC elevation and automatic English / Simplified Chinese wizard localization, enabling in-app updates for machine-wide (`Program Files`) installations.

### User-facing
- **Windows NSIS per-user / all-users install & elevation** — `*-setup.exe` now uses `installMode: "both"`, letting you choose between "Only for me" (`%LOCALAPPDATA%\skills-master`, `HKCU`) and "Anyone who uses this computer" (`C:\Program Files\skills-master`, `HKLM`), customize the install directory, and trigger UAC elevation for both fresh installs and in-app passive updates (fixing `Error opening file for writing` when updating a `Program Files` install).
- **Simplified Chinese & English installer wizard** — Bundles built-in `English` and `SimpChinese` NSIS wizard languages without adding a pre-launch language-picker popup; Simplified Chinese Windows displays the Chinese wizard automatically and other locales fall back to English.
- **Upgrade note for existing `currentUser` (`HKCU`) installs** — Users switching from `v0.1.0`/`v0.1.1` (`HKCU`) to an all-users (`HKLM`) installation should uninstall the previous version first to avoid duplicate entries in Windows Apps & Features.

### Developer & Governance
- Configured `bundle.windows.nsis` (`installMode: "both"`, `languages: ["English", "SimpChinese"]`) in `src-tauri/tauri.conf.json` while keeping `bundle.targets: "all"`, `latest.json` dual-format tracking (`windows-x86_64-nsis` / `windows-x86_64-msi`), and Windows updater `passive` mode unchanged (`[Fork-015]`).
- Recorded `[Fork-015]` and its specification (`codewiki/specs/windows-nsis-install-mode-both.md`) in `codewiki/fork-decisions.md`; SQLite `LATEST_VERSION = 9`, metadata `SCHEMA_VERSION = 1`, and `MERGE_PROTOCOL_VERSION = 2` remain unchanged.

## [0.1.1] - 2026-12-16

### Release Overview
- Patch release adding tri-state network proxy support (`system` / `manual` / `direct`) with system proxy passthrough for Git, HTTP requests and the in-app updater, rate-limit-resistant update checks with accurate error feedback, and explicit Preset deploy selection.

### User-facing
- **Tri-state network proxy with system proxy support** — Settings now offer `Use system proxy`, `Manual proxy`, and `Direct`. System mode probes process environment variables first, then OS proxy settings (Windows registry, macOS `scutil`, Linux `gsettings`) on every request, and applies the result consistently to skills.sh, GitHub, site skill downloads, system Git and the in-app updater; PAC-only configurations are reported as unsupported without executing scripts.
- **Reliable update checks behind shared proxies** — "Check for Updates" now queries `releases/latest/download/latest.json` first (not subject to GitHub's anonymous 60 requests/hour API limit) and falls back to the Releases API only when needed, surfacing explicit rate-limit and HTTP status errors instead of a misleading parse failure.
- **Accurate update check error feedback** — A failed "Check for Updates" now shows "Failed to check for updates." with the underlying reason as the toast description, logs the raw error to the console, and no longer claims an auto-update failed or opens the download page; "Install Update" failures keep their existing download-page fallback.
- **In-app updater uses the system proxy** — In system proxy mode the updater receives the resolved HTTP/HTTPS/SOCKS proxy on Windows, macOS, and Linux, so in-app update downloads work behind OS-level proxies.
- **Explicit Preset deploy selection** — Opening a Preset's deploy dialog from an Agent chip preselects that Agent; the header button starts with nothing selected so deployments remain an explicit choice.

### Developer & Governance
- Added the `core::proxy` tri-state proxy module and non-sensitive `settings.proxy_mode` key with zero schema change (`[Fork-012]`).
- Update checks, updater proxy passthrough, and Preset deploy selection are recorded in `codewiki/` as `[Fork-012]`, `[Fork-013]`, and `[Fork-014]`; SQLite `LATEST_VERSION = 9`, metadata `SCHEMA_VERSION = 1`, and `MERGE_PROTOCOL_VERSION = 2` remain unchanged.

## [0.1.0] - 2026-12-15

### Release Overview
- First independent release of **Skills Master** (forked from Skills Manager `v1.45.0`), introducing full coexistence isolation, non-destructive migration, unified system Git transport, self-hosted updater signing, opt-in batch orchestration, and a decoupled Central Library / Preset / Explicit Deployment model.

### User-facing
- **Coexistence isolation as Skills Master** — Uses an independent app identifier (`com.skillsmaster.desktop`), central library (`~/.skills-master`), database (`skills-master.db`), CLI binary (`skills-master-cli`), Keychain service, and single-instance lock so Skills Master runs side-by-side with upstream Skills Manager without overwriting data.
- **Non-destructive migration from Skills Manager** — Detects existing Skills Manager installations and migrates skills, presets, tags, projects, encrypted settings, and OS Keychain backup credentials via read-only `VACUUM INTO` snapshots with opt-in symlink cutover.
- **Unified system Git transport & Windows path fixes** — Runs all network Git operations through the system `git` binary (honoring proxy and timeout settings) and normalizes Windows subpath separators.
- **Decoupled Central Library & dedicated Preset pages** — Separates My Skills into an independent Central Library filtered by real deployment status, source, channel, tag, and preset (`Unassigned` included), alongside dedicated `/presets/:presetId` curation pages with member reordering, batch skill addition, and lightweight preset deployment.
- **Unified Skill Detail Panel & explicit deployment** — Opens the same detail panel from Library, Presets, and Global Workspaces with live global Agent deployment switches, Preset membership toggles, and workspace diff context; eliminates silent background `active_scenario` disk writes across GUI startup, Agent toggling, path migration, and backup restore.
- **Workspace consistency, overlap protection & batch operations** — Protects shared skills held by other active Presets when undeploying across Preset bars, deploy dialogs, and the system tray; unifies sidebar/settings agent ordering in SQLite and sidebar/workspace disk counts; adds batch Preset assignment and dual-mode (`deploy` / `undeploy`) Agent batch dialogs alongside CLI `--tag`, `--preset`, and `--create-preset` curation flags.

### Developer & Governance
- Forked from upstream `xingkongliang/skills-manager` `v1.45.0` and reset versioning to independent SemVer starting at `0.1.0` (`[Fork-009]`).
- Completed the three-phase Skills management decoupling refactor (`[Fork-011]`, PRs `#8` & `#9`) while preserving SQLite `LATEST_VERSION = 9`, metadata `SCHEMA_VERSION = 1`, and `MERGE_PROTOCOL_VERSION = 2`.
- Removed vendored OpenSSL and `git2` network transport in favor of unified system `git` (`[Fork-002]`).
- Switched Tauri updater signing keys and release pipeline (`Windows-x64` / `Linux-x64`) to `Pathto1804/skills-master` (`[Fork-006]`, `[Fork-007]`).
- Added `AGENTS.md`, `CONTEXT.md`, `codewiki/`, and `scripts/check-version.mjs`; removed the upstream `star-history` generator and `prepare-release.yml`.
