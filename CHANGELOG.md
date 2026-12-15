# Changelog

All notable changes to **Skills Master** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> Releases prior to `0.1.0` belong to the upstream [Skills Manager](https://github.com/xingkongliang/skills-manager) project (forked at [`v1.45.0`](https://github.com/xingkongliang/skills-manager/blob/v1.45.0/CHANGELOG.md)).

## [0.1.0] - 2026-12-15

### Release Overview
- First independent release of **Skills Master** (forked from Skills Manager `v1.45.0`), introducing full coexistence isolation, non-destructive migration, unified system Git transport, self-hosted updater signing, and opt-in batch orchestration.

### User-facing
- **Coexistence isolation as Skills Master** — Uses an independent app identifier (`com.skillsmaster.desktop`), central library (`~/.skills-master`), database (`skills-master.db`), CLI binary (`skills-master-cli`), Keychain service, and single-instance lock so Skills Master runs side-by-side with upstream Skills Manager without overwriting data.
- **Non-destructive migration from Skills Manager** — Detects existing Skills Manager installations and migrates skills, presets, tags, projects, encrypted settings, and OS Keychain backup credentials via read-only `VACUUM INTO` snapshots with opt-in symlink cutover.
- **Unified system Git transport & Windows path fixes** — Runs all network Git operations through the system `git` binary (honoring proxy and timeout settings) and normalizes Windows subpath separators.
- **Opt-in batch import & three-state skill grouping** — Adds a unified batch import preview and curation dialog (tags, presets, optional agent deployment), `none | source | tag` grouping in My Skills, and CLI `--tag`, `--preset`, and `--create-preset` curation flags.

### Developer & Governance
- Forked from upstream `xingkongliang/skills-manager` `v1.45.0` and reset versioning to independent SemVer starting at `0.1.0` (`[Fork-009]`).
- Removed vendored OpenSSL and `git2` network transport in favor of unified system `git` (`[Fork-002]`).
- Switched Tauri updater signing keys and release pipeline (`Windows-x64` / `Linux-x64`) to `Pathto1804/skills-master` (`[Fork-006]`, `[Fork-007]`).
- Added `AGENTS.md`, `CONTEXT.md`, `codewiki/`, and `scripts/check-version.mjs`; removed the upstream `star-history` generator and `prepare-release.yml`.
