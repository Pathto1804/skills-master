use std::fs;
use std::path::Path;

use anyhow::Context;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use super::{
    central_repo, crypto, error::AppError, git_credentials, migrations, repo_lock::RepoLock,
    skill_metadata, skill_store::SkillStore,
};

const LEGACY_DB_NAME: &str = "skills-manager.db";
const STAGED_DB_NAME: &str = "skills-master.db.migrated";
const STAGED_KEY_NAME: &str = ".secret.key.migrated";
const SECRET_KEY_NAME: &str = ".secret.key";
const WHATS_NEW_SEEN_KEY: &str = "whats_new_seen_version";

#[derive(Debug, Clone, Serialize)]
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

#[derive(Debug, Clone, Default, Deserialize)]
pub struct LegacyMigrationOptions {
    #[serde(default)]
    pub repoint_symlinks: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LegacyMigrationResult {
    pub legacy_base_dir: String,
    pub target_base_dir: String,
    pub copied_skills_count: usize,
    pub auto_backup_disabled: bool,
    pub keychain_credential_copied: bool,
    pub warnings: Vec<String>,
    pub restart_required: bool,
}

fn dir_has_skill_entries(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        !matches!(
            name.as_ref(),
            ".git" | ".skills-manager" | ".DS_Store" | "Thumbs.db" | "desktop.ini"
        )
    })
}

fn count_skill_dirs(skills_dir: &Path) -> usize {
    if !skills_dir.is_dir() {
        return 0;
    }
    let mut count = 0usize;
    let mut walk = WalkDir::new(skills_dir)
        .min_depth(1)
        .max_depth(6)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            name != ".git" && name != ".skills-manager"
        });
    while let Some(Ok(entry)) = walk.next() {
        if entry.file_type().is_dir() && skill_metadata::is_valid_skill_dir(entry.path()) {
            count += 1;
            walk.skip_current_dir();
        }
    }
    count
}

fn open_legacy_db_readonly(db_path: &Path) -> anyhow::Result<Connection> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .with_context(|| format!("Failed to open legacy database {}", db_path.display()))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(conn)
}

fn read_legacy_schema_version(conn: &Connection) -> anyhow::Result<u32> {
    let version: u32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    Ok(version)
}

fn clear_staged_whats_new_seen(staged_db: &Path) -> anyhow::Result<()> {
    let conn = Connection::open(staged_db)
        .with_context(|| format!("Failed to open staged database {}", staged_db.display()))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let has_settings: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings')",
        [],
        |row| row.get(0),
    )?;
    if has_settings {
        conn.execute("DELETE FROM settings WHERE key = ?1", [WHATS_NEW_SEEN_KEY])?;
    }
    Ok(())
}

fn read_legacy_counts_from_db(db_path: &Path) -> anyhow::Result<(usize, usize)> {
    let conn = open_legacy_db_readonly(db_path)?;
    let skill_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM skills", [], |row| row.get(0))
        .unwrap_or(0);
    let preset_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM scenarios", [], |row| row.get(0))
        .unwrap_or(0);
    Ok((
        usize::try_from(skill_count.max(0)).unwrap_or(0),
        usize::try_from(preset_count.max(0)).unwrap_or(0),
    ))
}

fn read_legacy_remote_url(db_path: &Path, legacy_base: &Path) -> anyhow::Result<Option<String>> {
    let conn = open_legacy_db_readonly(db_path)?;
    let raw: Option<String> = match conn.query_row(
        "SELECT value FROM settings WHERE key = 'git_backup_remote_url'",
        [],
        |row| row.get(0),
    ) {
        Ok(v) => Some(v),
        Err(rusqlite::Error::QueryReturnedNoRows) => None,
        Err(e) => return Err(e.into()),
    };
    let Some(raw) = raw.filter(|s| !s.trim().is_empty()) else {
        return Ok(None);
    };
    if !crypto::is_encrypted(&raw) {
        return Ok(Some(raw));
    }
    let key_path = legacy_base.join(SECRET_KEY_NAME);
    if !key_path.is_file() {
        anyhow::bail!("Legacy .secret.key missing; cannot decrypt git_backup_remote_url");
    }
    let key = crypto::load_or_create_key(&key_path)?;
    let decrypted = crypto::decrypt(&key, &raw)?;
    Ok(Some(decrypted))
}

/// Detect whether a legacy `Skills Manager` installation exists on this machine
/// without creating or modifying any files in the legacy directory.
pub fn detect_legacy_install(store: &SkillStore) -> Result<LegacyInstallInfo, AppError> {
    let current_library_empty = store
        .get_all_skills()
        .map_err(AppError::db)?
        .is_empty();

    let (legacy_base, mut detection_warning) = central_repo::resolve_legacy_base_dir();
    let legacy_db = legacy_base.join(LEGACY_DB_NAME);
    let legacy_skills = legacy_base.join("skills");
    let has_db = legacy_db.is_file();
    let has_skills_dir = legacy_skills.is_dir();

    if central_repo::paths_are_same_dir(&legacy_base, &central_repo::base_dir()) {
        let same_warn =
            "Legacy Skills Manager and Skills Master point to the same directory.".to_string();
        detection_warning = Some(match detection_warning {
            Some(prev) => format!("{prev}; {same_warn}"),
            None => same_warn,
        });
    }

    let detected = has_db || (has_skills_dir && dir_has_skill_entries(&legacy_skills));
    if !detected {
        return Ok(LegacyInstallInfo {
            detected: false,
            legacy_base_dir: None,
            has_db,
            has_skills_dir,
            skill_count: 0,
            preset_count: 0,
            current_library_empty,
            detection_warning,
        });
    }

    let (skill_count, preset_count) = if has_db {
        if let Ok(conn) = open_legacy_db_readonly(&legacy_db) {
            if let Ok(schema_ver) = read_legacy_schema_version(&conn) {
                if schema_ver > migrations::LATEST_VERSION {
                    let msg = format!(
                        "Legacy database schema version ({schema_ver}) is newer than this version of Skills Master supports ({}); upgrade Skills Master before migrating.",
                        migrations::LATEST_VERSION
                    );
                    detection_warning = Some(match detection_warning {
                        Some(prev) => format!("{prev}; {msg}"),
                        None => msg,
                    });
                }
            }
        }
        match read_legacy_counts_from_db(&legacy_db) {
            Ok(counts) => counts,
            Err(err) => {
                let msg = format!("Could not read legacy database counts: {err:#}");
                detection_warning = Some(match detection_warning {
                    Some(prev) => format!("{prev}; {msg}"),
                    None => msg,
                });
                (count_skill_dirs(&legacy_skills), 0)
            }
        }
    } else {
        (count_skill_dirs(&legacy_skills), 0)
    };

    Ok(LegacyInstallInfo {
        detected: true,
        legacy_base_dir: Some(legacy_base.to_string_lossy().to_string()),
        has_db,
        has_skills_dir,
        skill_count,
        preset_count,
        current_library_empty,
        detection_warning,
    })
}

fn stage_replace_dir(source: &Path, target: &Path, staging_name: &str) -> anyhow::Result<()> {
    if !source.is_dir() {
        return Ok(());
    }
    let parent = target
        .parent()
        .context("Target directory has no parent")?;
    let staging = parent.join(staging_name);
    if staging.exists() {
        fs::remove_dir_all(&staging).with_context(|| {
            format!("Failed to clean stale staging dir {}", staging.display())
        })?;
    }
    central_repo::copy_dir_recursive(source, &staging)?;

    if target.exists() {
        fs::remove_dir_all(target).with_context(|| {
            format!("Failed to replace empty target dir {}", target.display())
        })?;
    }
    fs::rename(&staging, target).with_context(|| {
        format!(
            "Failed to move staged directory {} to {}",
            staging.display(),
            target.display()
        )
    })?;
    Ok(())
}

/// Stage a non-destructive snapshot of the legacy `Skills Manager` library
/// (`skills/`, `scenarios/`, `.secret.key`, online `VACUUM INTO` snapshot of
/// `skills-manager.db`, and OS keychain credential copy) so the subsequent
/// controlled restart atomically promotes the database and rebases paths.
pub fn prepare_legacy_migration(
    store: &SkillStore,
    options: LegacyMigrationOptions,
) -> Result<LegacyMigrationResult, AppError> {
    let existing_skills = store.get_all_skills().map_err(AppError::db)?;
    if !existing_skills.is_empty() {
        return Err(AppError::invalid_input(
            "Current Skills Master library is not empty; clear existing skills before migrating from Skills Manager",
        ));
    }

    let (legacy_base, mut warnings) = {
        let (base, warn) = central_repo::resolve_legacy_base_dir();
        (base, warn.into_iter().collect::<Vec<_>>())
    };
    let target_base = central_repo::base_dir();
    if central_repo::paths_are_same_dir(&legacy_base, &target_base) {
        return Err(AppError::invalid_input(format!(
            "Legacy library and target Skills Master library point to the same directory ({})",
            legacy_base.display()
        )));
    }

    let legacy_db = legacy_base.join(LEGACY_DB_NAME);
    let legacy_skills = legacy_base.join("skills");
    let legacy_scenarios = legacy_base.join("scenarios");
    let has_db = legacy_db.is_file();
    let has_skills = legacy_skills.is_dir() && dir_has_skill_entries(&legacy_skills);
    if !has_db && !has_skills {
        return Err(AppError::not_found(format!(
            "No legacy Skills Manager library found at {}",
            legacy_base.display()
        )));
    }

    if has_db {
        let legacy_conn =
            open_legacy_db_readonly(&legacy_db).map_err(|e| AppError::db(format!("{e:#}")))?;
        let legacy_schema_version = read_legacy_schema_version(&legacy_conn)
            .map_err(|e| AppError::db(format!("{e:#}")))?;
        if legacy_schema_version > migrations::LATEST_VERSION {
            return Err(AppError::invalid_input(format!(
                "Legacy database schema version ({legacy_schema_version}) is newer than this version of Skills Master supports ({}); upgrade Skills Master before migrating.",
                migrations::LATEST_VERSION
            )));
        }
    }

    let _lock = RepoLock::acquire_foreground("legacy-migration")
        .map_err(|e| AppError::io(format!("{e:#}")))?;

    fs::create_dir_all(&target_base).map_err(|e| AppError::io(e.to_string()))?;

    stage_replace_dir(&legacy_skills, &target_base.join("skills"), ".skills.migrating")
        .map_err(|e| AppError::io(format!("Failed to copy legacy skills directory: {e:#}")))?;
    stage_replace_dir(
        &legacy_scenarios,
        &target_base.join("scenarios"),
        ".scenarios.migrating",
    )
    .map_err(|e| AppError::io(format!("Failed to copy legacy scenarios directory: {e:#}")))?;

    let legacy_key = legacy_base.join(SECRET_KEY_NAME);
    if legacy_key.is_file() {
        let staged_key = target_base.join(STAGED_KEY_NAME);
        fs::copy(&legacy_key, &staged_key).map_err(|e| {
            AppError::io(format!(
                "Failed to copy legacy secret key {}: {e}",
                legacy_key.display()
            ))
        })?;
    }

    let mut copied_skills_count = count_skill_dirs(&target_base.join("skills"));
    let mut keychain_credential_copied = false;

    if has_db {
        let staged_db = target_base.join(STAGED_DB_NAME);
        if staged_db.exists() {
            fs::remove_file(&staged_db).map_err(|e| {
                AppError::io(format!(
                    "Failed to clean stale staged DB {}: {e}",
                    staged_db.display()
                ))
            })?;
        }
        let legacy_conn = open_legacy_db_readonly(&legacy_db)
            .map_err(|e| AppError::db(format!("{e:#}")))?;
        let staged_db_str = staged_db.to_string_lossy().to_string();
        legacy_conn
            .execute("VACUUM INTO ?1", [&staged_db_str])
            .map_err(|e| {
                AppError::db(format!(
                    "Failed to snapshot legacy database via VACUUM INTO: {e}"
                ))
            })?;

        clear_staged_whats_new_seen(&staged_db).map_err(|e| AppError::db(format!("{e:#}")))?;

        if let Ok((db_skill_count, _)) = read_legacy_counts_from_db(&staged_db) {
            copied_skills_count = db_skill_count;
        }

        match read_legacy_remote_url(&legacy_db, &legacy_base) {
            Ok(Some(remote_url)) => {
                if let Some(host) = git_credentials::https_host(&remote_url) {
                    match git_credentials::copy_legacy_credential(&host) {
                        Ok(copied) => keychain_credential_copied = copied,
                        Err(err) => warnings.push(format!(
                            "Could not copy keychain credential for {host}: {err:#}"
                        )),
                    }
                }
            }
            Ok(None) => {}
            Err(err) => warnings.push(format!(
                "Could not inspect legacy backup remote URL for keychain migration: {err:#}"
            )),
        }
    }

    central_repo::set_pending_legacy_import(central_repo::PendingLegacyImport {
        legacy_base_dir: legacy_base.to_string_lossy().to_string(),
        repoint_symlinks: options.repoint_symlinks,
    })
    .map_err(|e| AppError::io(format!("Failed to record pending legacy import: {e:#}")))?;

    Ok(LegacyMigrationResult {
        legacy_base_dir: legacy_base.to_string_lossy().to_string(),
        target_base_dir: target_base.to_string_lossy().to_string(),
        copied_skills_count,
        auto_backup_disabled: true,
        keychain_credential_copied,
        warnings,
        restart_required: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use crate::core::app_state;
    use crate::core::git_credentials::RemoteCredential;
    use crate::core::skill_store::{ScenarioRecord, SkillRecord, SkillTargetRecord};
    use crate::core::tool_adapters::CustomToolDef;
    use crate::core::tool_adapters::ToolCategory;
    use crate::core::{sync_metadata, tool_service};
    use tempfile::TempDir;

    struct TestEnv {
        _lock: std::sync::MutexGuard<'static, ()>,
        _root: TempDir,
        home: PathBuf,
        legacy_cfg: PathBuf,
        master_cfg: PathBuf,
    }

    impl TestEnv {
        fn new() -> Self {
            git_credentials::use_mock_keyring();
            let lock = central_repo::test_base_dir_lock();
            let root = tempfile::tempdir().unwrap();
            let home = root.path().join("home");
            let cfg_root = root.path().join("config");
            let legacy_cfg = cfg_root.join("skills-manager").join("repo-config.json");
            let master_cfg = cfg_root.join("skills-master").join("repo-config.json");
            fs::create_dir_all(&home).unwrap();
            fs::create_dir_all(legacy_cfg.parent().unwrap()).unwrap();
            fs::create_dir_all(master_cfg.parent().unwrap()).unwrap();
            central_repo::set_test_home_dir_override(Some(home.clone()));
            central_repo::set_test_config_path_override(Some(master_cfg.clone()));
            central_repo::set_test_legacy_config_path_override(Some(legacy_cfg.clone()));
            Self {
                _lock: lock,
                _root: root,
                home,
                legacy_cfg,
                master_cfg,
            }
        }

        fn legacy_default_base(&self) -> PathBuf {
            self.home.join(".skills-manager")
        }

        fn master_default_base(&self) -> PathBuf {
            self.home.join(".skills-master")
        }
    }

    impl Drop for TestEnv {
        fn drop(&mut self) {
            central_repo::set_test_legacy_config_path_override(None);
            central_repo::set_test_config_path_override(None);
            central_repo::set_test_home_dir_override(None);
        }
    }

    fn write_skill_dir(dir: &Path, name: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(
            dir.join("SKILL.md"),
            format!("---\nname: {name}\ndescription: test {name}\n---\n# {name}\n"),
        )
        .unwrap();
    }

    fn sample_skill(id: &str, name: &str, central_path: &Path, source_ref: Option<&Path>) -> SkillRecord {
        SkillRecord {
            id: id.to_string(),
            name: name.to_string(),
            description: Some(format!("test {name}")),
            source_type: "local".to_string(),
            source_ref: source_ref.map(|p| p.to_string_lossy().to_string()),
            source_ref_resolved: source_ref.map(|p| p.to_string_lossy().to_string()),
            source_subpath: None,
            source_branch: None,
            source_revision: None,
            remote_revision: None,
            central_path: central_path.to_string_lossy().to_string(),
            content_hash: None,
            enabled: true,
            created_at: 100,
            updated_at: 200,
            status: "ok".to_string(),
            update_status: "local_only".to_string(),
            last_checked_at: None,
            last_check_error: None,
        }
    }

    fn create_dir_link(source: &Path, target: &Path) {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(source, target).unwrap();
        #[cfg(windows)]
        junction::create(source, target).unwrap();
    }

    #[test]
    fn detect_handles_missing_default_and_custom_legacy_paths() {
        let env = TestEnv::new();
        let (store, _) = app_state::initialize_store_for_test().unwrap();

        // 1. Neither default nor config exists -> detected: false
        let missing = detect_legacy_install(&store).unwrap();
        assert!(!missing.detected);
        assert_eq!(missing.legacy_base_dir, None);
        assert!(missing.current_library_empty);

        // 2. Default ~/.skills-manager populated -> detected: true
        let default_legacy = env.legacy_default_base();
        fs::create_dir_all(default_legacy.join("skills")).unwrap();
        let s1 = default_legacy.join("skills/alpha");
        write_skill_dir(&s1, "alpha");
        let legacy_store = SkillStore::new(&default_legacy.join(LEGACY_DB_NAME)).unwrap();
        legacy_store.insert_skill(&sample_skill("s1", "alpha", &s1, Some(&s1))).unwrap();
        legacy_store
            .insert_scenario(&ScenarioRecord {
                id: "sc-1".into(),
                name: "Work".into(),
                description: None,
                icon: None,
                sort_order: 0,
                created_at: 1,
                updated_at: 1,
            })
            .unwrap();
        drop(legacy_store);

        let found_default = detect_legacy_install(&store).unwrap();
        assert!(found_default.detected);
        assert_eq!(
            found_default.legacy_base_dir.as_deref(),
            Some(default_legacy.to_string_lossy().as_ref())
        );
        assert!(found_default.has_db);
        assert!(found_default.has_skills_dir);
        assert_eq!(found_default.skill_count, 1);
        assert_eq!(found_default.preset_count, 1);

        // 3. Relocated legacy path via legacy repo-config.json -> detected there
        let custom_legacy = env._root.path().join("custom-legacy-lib");
        fs::create_dir_all(custom_legacy.join("skills")).unwrap();
        let s2 = custom_legacy.join("skills/beta");
        write_skill_dir(&s2, "beta");
        let custom_store = SkillStore::new(&custom_legacy.join(LEGACY_DB_NAME)).unwrap();
        custom_store.insert_skill(&sample_skill("s2", "beta", &s2, None)).unwrap();
        drop(custom_store);
        fs::write(
            &env.legacy_cfg,
            serde_json::json!({ "repo_path": custom_legacy.to_string_lossy() }).to_string(),
        )
        .unwrap();

        let found_custom = detect_legacy_install(&store).unwrap();
        assert!(found_custom.detected);
        assert_eq!(
            found_custom.legacy_base_dir.as_deref(),
            Some(custom_legacy.to_string_lossy().as_ref())
        );
        assert_eq!(found_custom.skill_count, 1);
        assert_eq!(found_custom.preset_count, 0);
    }

    #[test]
    fn concurrent_wal_snapshot_and_restart_preserve_all_data_and_integrity() {
        let env = TestEnv::new();
        let legacy_base = env.legacy_default_base();
        fs::create_dir_all(legacy_base.join("skills")).unwrap();
        let s1 = legacy_base.join("skills/alpha");
        write_skill_dir(&s1, "alpha");

        // Initialize legacy DB with SkillStore (WAL enabled), then keep an active
        // uncheckpointed WAL write transaction/connection open while migrating.
        let legacy_db = legacy_base.join(LEGACY_DB_NAME);
        let legacy_store = SkillStore::new(&legacy_db).unwrap();
        legacy_store
            .insert_skill(&sample_skill("s1", "alpha", &s1, Some(&s1)))
            .unwrap();
        legacy_store
            .insert_scenario(&ScenarioRecord {
                id: "sc-main".into(),
                name: "Primary".into(),
                description: None,
                icon: None,
                sort_order: 0,
                created_at: 10,
                updated_at: 10,
            })
            .unwrap();
        legacy_store.add_skill_to_scenario("sc-main", "s1").unwrap();
        legacy_store.set_active_scenario("sc-main").unwrap();
        drop(legacy_store);

        // Keep an active WAL writer connection open with uncommitted-to-main-db WAL frames.
        let active_conn = Connection::open(&legacy_db).unwrap();
        active_conn
            .execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        active_conn
            .execute(
                "INSERT INTO scenarios (id, name, description, icon, sort_order, created_at, updated_at)
                 VALUES ('sc-wal', 'WalPreset', NULL, NULL, 1, 20, 20)",
                [],
            )
            .unwrap();

        let (master_store, _) = app_state::initialize_store_for_test().unwrap();
        let result = prepare_legacy_migration(
            &master_store,
            LegacyMigrationOptions {
                repoint_symlinks: false,
            },
        )
        .unwrap();
        assert_eq!(result.copied_skills_count, 1);
        assert!(result.restart_required);
        assert!(result.auto_backup_disabled);
        drop(master_store);

        // Simulate controlled restart while the legacy WAL writer is still open!
        let (restarted_store, _) = app_state::initialize_store_for_test().unwrap();
        let skills = restarted_store.get_all_skills().unwrap();
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].name, "alpha");
        let scenarios = restarted_store.get_all_scenarios().unwrap();
        assert!(scenarios.iter().any(|s| s.name == "Primary"));
        assert!(scenarios.iter().any(|s| s.name == "WalPreset"));
        drop(restarted_store);
        drop(active_conn);

        let check_conn = Connection::open_with_flags(
            central_repo::db_path(),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        let integrity: String = check_conn
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .unwrap();
        assert_eq!(integrity, "ok");
    }

    #[test]
    fn encrypted_settings_and_keychain_credentials_migrate_without_altering_legacy() {
        let env = TestEnv::new();
        let legacy_base = env.legacy_default_base();
        fs::create_dir_all(legacy_base.join("skills")).unwrap();
        let s1 = legacy_base.join("skills/alpha");
        write_skill_dir(&s1, "alpha");

        let legacy_store = SkillStore::new(&legacy_base.join(LEGACY_DB_NAME)).unwrap();
        legacy_store
            .insert_skill(&sample_skill("s1", "alpha", &s1, Some(&s1)))
            .unwrap();
        legacy_store
            .set_setting("proxy_url", "http://127.0.0.1:7890")
            .unwrap();
        legacy_store
            .set_setting(
                "git_backup_remote_url",
                "https://github.com/Pathto1804/my-skills-backup.git",
            )
            .unwrap();
        legacy_store
            .set_setting("auto_backup_enabled", "true")
            .unwrap();
        drop(legacy_store);

        // Store credential under legacy keychain namespace.
        let cred = RemoteCredential {
            username: "x-access-token".into(),
            password: "ghp_legacy_secret_token".into(),
        };
        git_credentials::store_legacy_credential_for_test("github.com", &cred).unwrap();

        let (master_store, _) = app_state::initialize_store_for_test().unwrap();
        let result = prepare_legacy_migration(
            &master_store,
            LegacyMigrationOptions {
                repoint_symlinks: false,
            },
        )
        .unwrap();
        assert!(result.keychain_credential_copied, "warnings: {:?}", result.warnings);
        drop(master_store);

        let (restarted_store, _) = app_state::initialize_store_for_test().unwrap();
        assert_eq!(
            restarted_store.get_setting("proxy_url").unwrap().as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            restarted_store
                .get_setting("git_backup_remote_url")
                .unwrap()
                .as_deref(),
            Some("https://github.com/Pathto1804/my-skills-backup.git")
        );
        assert_eq!(
            restarted_store
                .get_setting("auto_backup_enabled")
                .unwrap()
                .as_deref(),
            Some("false")
        );
        // Keychain copied into new service while legacy remains intact.
        assert_eq!(
            git_credentials::load_credential("github.com").unwrap(),
            Some(cred.clone())
        );
        assert_eq!(
            git_credentials::load_legacy_credential_for_test("github.com").unwrap(),
            Some(cred)
        );
    }

    #[test]
    fn path_rebase_non_destructive_and_symlink_cutover_boundaries() {
        let env = TestEnv::new();
        let legacy_base = env.legacy_default_base();
        let master_base = env.master_default_base();
        fs::create_dir_all(legacy_base.join("skills")).unwrap();
        let legacy_skill = legacy_base.join("skills/alpha");
        write_skill_dir(&legacy_skill, "alpha");

        // Agent dir holding a link to legacy library + a link to an external dir.
        let agent_dir = env._root.path().join("agent-skills");
        let external_dir = env._root.path().join("external-skill");
        write_skill_dir(&external_dir, "external");
        let agent_link = agent_dir.join("alpha");
        let foreign_link = agent_dir.join("external");
        create_dir_link(&legacy_skill, &agent_link);
        create_dir_link(&external_dir, &foreign_link);

        let legacy_store = SkillStore::new(&legacy_base.join(LEGACY_DB_NAME)).unwrap();
        tool_service::set_custom_tools(
            &legacy_store,
            &[CustomToolDef {
                key: "custom_agent".into(),
                display_name: "Custom Agent".into(),
                skills_dir: agent_dir.to_string_lossy().to_string(),
                project_relative_skills_dir: None,
                category: ToolCategory::Coding,
                icon: None,
            }],
        )
        .unwrap();
        legacy_store
            .insert_skill(&sample_skill("s1", "alpha", &legacy_skill, Some(&legacy_skill)))
            .unwrap();
        legacy_store
            .insert_target(&SkillTargetRecord {
                id: "t1".into(),
                skill_id: "s1".into(),
                tool: "custom_agent".into(),
                target_path: agent_link.to_string_lossy().to_string(),
                mode: "symlink".into(),
                status: "ok".into(),
                synced_at: Some(1),
                last_error: None,
                source_hash: None,
            })
            .unwrap();
        // Record metadata inside legacy `.skills-manager/` too.
        central_repo::set_test_base_dir_override(Some(legacy_base.clone()));
        sync_metadata::write_all_from_db(&legacy_store).unwrap();
        central_repo::set_test_base_dir_override(None);
        drop(legacy_store);

        let legacy_skill_bytes = fs::read(legacy_skill.join("SKILL.md")).unwrap();

        // Phase A: migrate with repoint_symlinks = false (coexistence mode)
        let (master_store, _) = app_state::initialize_store_for_test().unwrap();
        prepare_legacy_migration(
            &master_store,
            LegacyMigrationOptions {
                repoint_symlinks: false,
            },
        )
        .unwrap();
        drop(master_store);

        let (restarted_coexist, _) = app_state::initialize_store_for_test().unwrap();
        let migrated_skill = restarted_coexist.get_skill_by_id("s1").unwrap().unwrap();
        assert_eq!(
            PathBuf::from(&migrated_skill.central_path),
            master_base.join("skills/alpha")
        );
        assert_eq!(
            migrated_skill.source_ref.as_deref().map(PathBuf::from),
            Some(master_base.join("skills/alpha"))
        );
        assert_eq!(
            migrated_skill.source_ref_resolved.as_deref().map(PathBuf::from),
            Some(master_base.join("skills/alpha"))
        );
        assert_eq!(
            restarted_coexist
                .get_setting("auto_backup_enabled")
                .unwrap()
                .as_deref(),
            Some("false")
        );
        // Existing symlink must STILL point to legacy_skill, and master must not claim it!
        assert_eq!(
            dunce::simplified(&fs::read_link(&agent_link).unwrap()),
            dunce::simplified(&legacy_skill)
        );
        assert_eq!(
            dunce::simplified(&fs::read_link(&foreign_link).unwrap()),
            dunce::simplified(&external_dir)
        );
        assert!(restarted_coexist.get_all_targets().unwrap().is_empty());
        assert_eq!(fs::read(legacy_skill.join("SKILL.md")).unwrap(), legacy_skill_bytes);
        drop(restarted_coexist);

        // Phase B: reset master library to empty, migrate with repoint_symlinks = true
        fs::remove_dir_all(&master_base).unwrap();
        let _ = fs::remove_file(&env.master_cfg);
        let (clean_store, _) = app_state::initialize_store_for_test().unwrap();
        prepare_legacy_migration(
            &clean_store,
            LegacyMigrationOptions {
                repoint_symlinks: true,
            },
        )
        .unwrap();
        drop(clean_store);

        let (restarted_cutover, _) = app_state::initialize_store_for_test().unwrap();
        assert_eq!(
            dunce::simplified(&fs::read_link(&agent_link).unwrap()),
            dunce::simplified(&master_base.join("skills/alpha"))
        );
        assert_eq!(
            dunce::simplified(&fs::read_link(&foreign_link).unwrap()),
            dunce::simplified(&external_dir),
            "links pointing outside legacy library must remain untouched"
        );
        assert!(!restarted_cutover.get_all_targets().unwrap().is_empty());
        assert_eq!(fs::read(legacy_skill.join("SKILL.md")).unwrap(), legacy_skill_bytes);
    }

    #[test]
    fn refuses_non_empty_target_and_same_directory_without_modifying_files() {
        let env = TestEnv::new();
        let legacy_base = env.legacy_default_base();
        fs::create_dir_all(legacy_base.join("skills")).unwrap();
        let legacy_skill = legacy_base.join("skills/alpha");
        write_skill_dir(&legacy_skill, "alpha");
        let legacy_store = SkillStore::new(&legacy_base.join(LEGACY_DB_NAME)).unwrap();
        legacy_store
            .insert_skill(&sample_skill("s1", "alpha", &legacy_skill, None))
            .unwrap();
        drop(legacy_store);

        // 1. Target library already has a skill -> refused
        let (master_store, _) = app_state::initialize_store_for_test().unwrap();
        let existing = env.master_default_base().join("skills/mine");
        write_skill_dir(&existing, "mine");
        master_store
            .insert_skill(&sample_skill("mine", "mine", &existing, None))
            .unwrap();
        let err = prepare_legacy_migration(&master_store, LegacyMigrationOptions::default())
            .unwrap_err();
        assert!(err.to_string().contains("not empty"));
        assert!(!env.master_default_base().join(STAGED_DB_NAME).exists());
        drop(master_store);

        // 2. Empty master configured to the exact same path as legacy -> refused
        fs::remove_dir_all(env.master_default_base()).unwrap();
        fs::write(
            &env.master_cfg,
            serde_json::json!({ "repo_path": legacy_base.to_string_lossy() }).to_string(),
        )
        .unwrap();
        let (same_store, _) = app_state::initialize_store_for_test().unwrap();
        // Empty out skills table in this test view to hit the same-dir check first.
        same_store.delete_skill("s1").unwrap();
        let err = prepare_legacy_migration(&same_store, LegacyMigrationOptions::default())
            .unwrap_err();
        assert!(err.to_string().contains("same directory"));
    }

    #[test]
    fn refuses_legacy_db_with_newer_schema_version_without_touching_files() {
        let env = TestEnv::new();
        let legacy_base = env.legacy_default_base();
        fs::create_dir_all(legacy_base.join("skills")).unwrap();
        let legacy_skill = legacy_base.join("skills/alpha");
        write_skill_dir(&legacy_skill, "alpha");

        let legacy_db = legacy_base.join(LEGACY_DB_NAME);
        let legacy_store = SkillStore::new(&legacy_db).unwrap();
        legacy_store
            .insert_skill(&sample_skill("s1", "alpha", &legacy_skill, None))
            .unwrap();
        drop(legacy_store);

        let newer_version = migrations::LATEST_VERSION + 1;
        let conn = Connection::open(&legacy_db).unwrap();
        conn.pragma_update(None, "user_version", newer_version)
            .unwrap();
        drop(conn);

        let (master_store, _) = app_state::initialize_store_for_test().unwrap();
        let info = detect_legacy_install(&master_store).unwrap();
        assert!(info.detected);
        assert!(
            info.detection_warning
                .as_deref()
                .unwrap_or("")
                .contains("newer than this version"),
            "unexpected warning: {:?}",
            info.detection_warning
        );

        let err =
            prepare_legacy_migration(&master_store, LegacyMigrationOptions::default()).unwrap_err();
        assert!(
            err.to_string().contains("newer than this version"),
            "unexpected error: {err}"
        );
        assert!(!env.master_default_base().join("skills/alpha").exists());
        assert!(!env.master_default_base().join(STAGED_DB_NAME).exists());
    }

    #[test]
    fn clears_whats_new_seen_version_during_legacy_migration() {
        let env = TestEnv::new();
        let legacy_base = env.legacy_default_base();
        fs::create_dir_all(legacy_base.join("skills")).unwrap();
        let legacy_skill = legacy_base.join("skills/alpha");
        write_skill_dir(&legacy_skill, "alpha");

        let legacy_db = legacy_base.join(LEGACY_DB_NAME);
        let legacy_store = SkillStore::new(&legacy_db).unwrap();
        legacy_store
            .insert_skill(&sample_skill("s1", "alpha", &legacy_skill, None))
            .unwrap();
        legacy_store
            .set_setting(WHATS_NEW_SEEN_KEY, "1.45.0")
            .unwrap();
        drop(legacy_store);

        let (master_store, _) = app_state::initialize_store_for_test().unwrap();
        prepare_legacy_migration(&master_store, LegacyMigrationOptions::default()).unwrap();
        drop(master_store);

        let (restarted_store, _) = app_state::initialize_store_for_test().unwrap();
        assert_eq!(
            restarted_store.get_setting(WHATS_NEW_SEEN_KEY).unwrap(),
            None
        );

        let legacy_after = SkillStore::new(&legacy_db).unwrap();
        assert_eq!(
            legacy_after
                .get_setting(WHATS_NEW_SEEN_KEY)
                .unwrap()
                .as_deref(),
            Some("1.45.0")
        );
    }
}
