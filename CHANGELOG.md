# Changelog

All notable changes to **Skills Master** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> Releases prior to `0.1.0` belong to the upstream [Skills Manager](https://github.com/xingkongliang/skills-manager) project (forked at [`v1.45.0`](https://github.com/xingkongliang/skills-manager/blob/v1.45.0/CHANGELOG.md)).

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
