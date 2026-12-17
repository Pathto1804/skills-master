use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};

use crate::commands::skills::{
    build_dir_diff_entries, library_dir, resync_copy_targets, staged_path_for,
    swap_skill_directory, SkillSourceDiffEntryDto,
};
use crate::core::error::AppError;
use crate::core::repo_lock::RepoLock;
use crate::core::skill_store::SkillStore;
use crate::core::{
    central_repo, content_hash, file_watcher, path_guard, skill_metadata, sync_metadata,
};

/// Maximum editable/diffable file size for local diffs (1 MB).
pub const MAX_LOCAL_DIFF_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct BaselineHashFile {
    exact_hash: String,
    eol_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalDiffSummary {
    pub has_baseline: bool,
    pub is_customized: bool,
    pub entries: Vec<SkillSourceDiffEntryDto>,
    pub truncated: bool,
}

static LOCAL_HASH_CACHE: OnceLock<Mutex<HashMap<PathBuf, (String, String)>>> = OnceLock::new();

fn local_hash_cache() -> &'static Mutex<HashMap<PathBuf, (String, String)>> {
    LOCAL_HASH_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn invalidate_local_cache(central_dir: &Path) {
    if let Ok(mut cache) = local_hash_cache().lock() {
        cache.remove(central_dir);
    }
}

pub fn baselines_dir() -> PathBuf {
    central_repo::base_dir().join("baselines")
}

fn validate_skill_id(skill_id: &str) -> Result<()> {
    if skill_id.is_empty()
        || skill_id == "."
        || skill_id == ".."
        || skill_id.contains(['/', '\\', '\0'])
        || skill_id.contains("..")
    {
        return Err(anyhow!("Invalid skill id for baseline: '{skill_id}'"));
    }
    Ok(())
}

pub fn baseline_dir(skill_id: &str) -> PathBuf {
    baselines_dir().join(skill_id)
}

pub fn baseline_hash_path(skill_id: &str) -> PathBuf {
    baselines_dir().join(format!("{skill_id}.hash"))
}

pub fn has_baseline(skill_id: &str) -> bool {
    if validate_skill_id(skill_id).is_err() {
        return false;
    }
    let root = baselines_dir();
    let dir = baseline_dir(skill_id);
    dir.is_dir() && path_guard::is_path_safe(&root, &dir)
}

fn copy_content_tree(src_dir: &Path, dst_dir: &Path) -> Result<()> {
    let entries = content_hash::list_content_files_strict(src_dir)?;
    fs::create_dir_all(dst_dir)?;
    for entry in entries {
        let mut target = dst_dir.to_path_buf();
        for seg in entry.relative_path.split('/') {
            if !seg.is_empty() {
                target.push(seg);
            }
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(&entry.path, &target).with_context(|| {
            format!(
                "Failed to copy baseline file {} to {}",
                entry.path.display(),
                target.display()
            )
        })?;
        #[cfg(unix)]
        if let Ok(meta) = fs::metadata(&entry.path) {
            let _ = fs::set_permissions(&target, meta.permissions());
        }
    }
    Ok(())
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<()> {
    let parent = target
        .parent()
        .ok_or_else(|| anyhow!("Missing parent directory for {}", target.display()))?;
    fs::create_dir_all(parent)?;
    let file_name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let temp_path = parent.join(format!(".{file_name}.tmp-{}", uuid::Uuid::new_v4()));
    {
        let mut file = fs::File::create(&temp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    if let Err(err) = fs::rename(&temp_path, target) {
        let _ = fs::remove_file(&temp_path);
        return Err(err.into());
    }
    Ok(())
}

fn compute_dir_hashes(dir: &Path) -> Result<BaselineHashFile> {
    let exact_hash = content_hash::hash_directory(dir)?;
    let eol_hash = content_hash::hash_directory_eol_insensitive(dir).ok();
    Ok(BaselineHashFile {
        exact_hash,
        eol_hash,
    })
}

fn write_hash_file(skill_id: &str, hashes: &BaselineHashFile) -> Result<()> {
    let path = baseline_hash_path(skill_id);
    let json = serde_json::to_vec(hashes)?;
    atomic_write_bytes(&path, &json)
}

fn swap_baseline_directory(staged: &Path, target: &Path) -> Result<()> {
    let backup = target.with_file_name(format!(
        ".{}.backup-{}",
        target
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "baseline".to_string()),
        uuid::Uuid::new_v4()
    ));

    if target.exists() {
        fs::rename(target, &backup)?;
    }

    if let Err(err) = fs::rename(staged, target) {
        if backup.exists() {
            let _ = fs::rename(&backup, target);
        }
        let _ = fs::remove_dir_all(staged);
        return Err(err.into());
    }

    if backup.exists() {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(())
}

/// Snapshot `src_dir` into `<base_dir>/baselines/<skill_id>/` and write `<skill_id>.hash`.
pub fn write_baseline_from_dir(skill_id: &str, src_dir: &Path) -> Result<()> {
    validate_skill_id(skill_id)?;
    if !src_dir.is_dir() {
        return Err(anyhow!(
            "Baseline source directory does not exist: {}",
            src_dir.display()
        ));
    }

    let root = baselines_dir();
    fs::create_dir_all(&root)?;

    let target = baseline_dir(skill_id);
    let hash_path = baseline_hash_path(skill_id);
    if !path_guard::is_path_safe(&root, &target) || !path_guard::is_path_safe(&root, &hash_path) {
        return Err(anyhow!("Unsafe baseline path for skill '{skill_id}'"));
    }

    let staged = root.join(format!(".{skill_id}.staged-{}", uuid::Uuid::new_v4()));
    if let Err(err) = copy_content_tree(src_dir, &staged) {
        let _ = fs::remove_dir_all(&staged);
        return Err(err);
    }

    let hashes = compute_dir_hashes(&staged)?;
    swap_baseline_directory(&staged, &target)?;
    write_hash_file(skill_id, &hashes)?;
    Ok(())
}

/// Ensure a baseline exists before an in-app edit mutates `central_dir`.
/// Returns `Ok(true)` if a new baseline was created, `Ok(false)` if one already existed.
pub fn ensure_baseline_before_edit(skill_id: &str, central_dir: &Path) -> Result<bool> {
    if has_baseline(skill_id) {
        return Ok(false);
    }
    write_baseline_from_dir(skill_id, central_dir)?;
    Ok(true)
}

pub fn remove_baseline(skill_id: &str) -> Result<()> {
    validate_skill_id(skill_id)?;
    let root = baselines_dir();
    let dir = baseline_dir(skill_id);
    let hash_path = baseline_hash_path(skill_id);

    if dir.exists() && path_guard::is_path_safe(&root, &dir) {
        fs::remove_dir_all(&dir)?;
    }
    if hash_path.exists() && path_guard::is_path_safe(&root, &hash_path) {
        fs::remove_file(&hash_path)?;
    }
    Ok(())
}

fn read_or_compute_baseline_hashes(skill_id: &str) -> Result<BaselineHashFile> {
    let hash_path = baseline_hash_path(skill_id);
    if let Ok(raw) = fs::read(&hash_path) {
        if let Ok(parsed) = serde_json::from_slice::<BaselineHashFile>(&raw) {
            return Ok(parsed);
        }
    }
    let dir = baseline_dir(skill_id);
    if !dir.is_dir() {
        return Err(anyhow!("Baseline directory missing for '{skill_id}'"));
    }
    let hashes = compute_dir_hashes(&dir)?;
    let _ = write_hash_file(skill_id, &hashes);
    Ok(hashes)
}

/// Return true if `central_dir` differs from `<base_dir>/baselines/<skill_id>/`
/// beyond CRLF/LF-only line ending differences.
pub fn is_skill_customized(skill_id: &str, central_dir: &Path) -> bool {
    if !has_baseline(skill_id) || !central_dir.is_dir() {
        return false;
    }
    let Ok(base) = read_or_compute_baseline_hashes(skill_id) else {
        return false;
    };

    let stamped = {
        let mut cache = local_hash_cache().lock().unwrap_or_else(|e| e.into_inner());
        let cached = cache
            .get(central_dir)
            .map(|(stamp, hash)| (stamp.as_str(), hash.as_str()));
        let res = content_hash::hash_directory_reusing(central_dir, cached);
        if let Some(new_stamp) = res.stamp.clone() {
            cache.insert(central_dir.to_path_buf(), (new_stamp, res.hash.clone()));
        }
        res
    };

    if stamped.hash == base.exact_hash {
        return false;
    }

    if let Some(base_eol) = base.eol_hash {
        if let Ok(local_eol) = content_hash::hash_directory_eol_insensitive(central_dir) {
            if local_eol == base_eol {
                return false;
            }
        }
    }

    true
}

/// Compare a local/import skill's upstream `source` against its baseline when one exists.
/// Returns `None` if no baseline exists so callers can fall back to the central copy.
pub fn local_source_matches_baseline(
    skill_id: &str,
    source: &Path,
    live_source_hash: &str,
) -> Option<bool> {
    if !has_baseline(skill_id) {
        return None;
    }
    let base = read_or_compute_baseline_hashes(skill_id).ok()?;
    if base.exact_hash == live_source_hash {
        return Some(true);
    }
    if let (Some(base_eol), Ok(source_eol)) = (
        base.eol_hash,
        crate::core::installer::hash_local_source_eol_insensitive(source),
    ) {
        return Some(base_eol == source_eol);
    }
    Some(false)
}

pub fn compute_local_diff(skill_id: &str, central_dir: &Path) -> Result<LocalDiffSummary> {
    if !has_baseline(skill_id) {
        return Ok(LocalDiffSummary {
            has_baseline: false,
            is_customized: false,
            entries: Vec::new(),
            truncated: false,
        });
    }
    if !central_dir.is_dir() {
        return Err(anyhow!(
            "Skill directory does not exist: {}",
            central_dir.display()
        ));
    }

    let base_dir = baseline_dir(skill_id);
    let diff = build_dir_diff_entries(&base_dir, central_dir, MAX_LOCAL_DIFF_BYTES);
    let entries: Vec<SkillSourceDiffEntryDto> = diff
        .entries
        .into_iter()
        .filter(|entry| {
            if entry.status == "modified"
                && entry.content_kind == "text"
                && entry.executable_before == entry.executable_after
            {
                if let (Some(orig), Some(upd)) =
                    (entry.original_text.as_deref(), entry.updated_text.as_deref())
                {
                    return content_hash::fold_crlf(orig.as_bytes()).as_ref()
                        != content_hash::fold_crlf(upd.as_bytes()).as_ref();
                }
            }
            true
        })
        .collect();

    let customized = is_skill_customized(skill_id, central_dir) || !entries.is_empty();
    Ok(LocalDiffSummary {
        has_baseline: true,
        is_customized: customized,
        entries,
        truncated: diff.truncated,
    })
}

/// Validate a caller-supplied relative path using `/` separators and resolve it under `root`.
/// Rejects empty strings, `\`, NUL, `..`, `.`, absolute paths, and symlink escapes.
pub(crate) fn resolve_safe_relative_path(
    root: &Path,
    relative_path: &str,
) -> Result<PathBuf, AppError> {
    if relative_path.is_empty()
        || relative_path.contains(['\\', '\0'])
        || relative_path.starts_with('/')
    {
        return Err(AppError::invalid_input(format!(
            "Invalid relative path: '{relative_path}'"
        )));
    }

    let mut joined = root.to_path_buf();
    let mut has_segment = false;
    for seg in relative_path.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(AppError::invalid_input(format!(
                "Invalid relative path segment in '{relative_path}'"
            )));
        }
        let comp = Path::new(seg).components().collect::<Vec<_>>();
        if comp.len() != 1 || !matches!(comp[0], Component::Normal(_)) {
            return Err(AppError::invalid_input(format!(
                "Invalid relative path segment in '{relative_path}'"
            )));
        }
        joined.push(seg);
        has_segment = true;
        if let Ok(meta) = fs::symlink_metadata(&joined) {
            if meta.file_type().is_symlink() {
                return Err(AppError::invalid_input(format!(
                    "Refusing symlink path '{relative_path}'"
                )));
            }
        }
    }

    if !has_segment || !path_guard::is_path_safe(root, &joined) {
        return Err(AppError::invalid_input(format!(
            "Path escapes skill directory: '{relative_path}'"
        )));
    }

    Ok(joined)
}

fn cleanup_empty_parent_dirs(start_dir: Option<&Path>, root: &Path) {
    let mut cur = start_dir;
    while let Some(dir) = cur {
        if dir == root || !dir.starts_with(root) {
            break;
        }
        let Ok(mut iter) = fs::read_dir(dir) else {
            break;
        };
        if iter.next().is_some() {
            break;
        }
        if fs::remove_dir(dir).is_err() {
            break;
        }
        cur = dir.parent();
    }
}

pub fn reset_skill_to_baseline(
    store: &SkillStore,
    skill_id: &str,
    relative_path: Option<&str>,
) -> Result<(), AppError> {
    validate_skill_id(skill_id).map_err(|e| AppError::invalid_input(e.to_string()))?;
    let _lock =
        RepoLock::acquire_foreground("reset skill to baseline").map_err(AppError::db)?;

    let skill = store
        .get_skill_by_id(skill_id)
        .map_err(AppError::db)?
        .ok_or_else(|| AppError::not_found("Skill not found"))?;
    let central_dir = library_dir(&skill.central_path)?;

    if !has_baseline(skill_id) {
        return Err(AppError::not_found(
            "No local baseline found for this skill",
        ));
    }
    let base_dir = baseline_dir(skill_id);

    file_watcher::mute_self_writes(&central_dir);

    match relative_path {
        Some(rel) => {
            let local_target = resolve_safe_relative_path(&central_dir, rel)?;
            let base_target = resolve_safe_relative_path(&base_dir, rel)?;
            if base_target.is_file() {
                let bytes = fs::read(&base_target).map_err(AppError::io)?;
                atomic_write_bytes(&local_target, &bytes).map_err(AppError::io)?;
                #[cfg(unix)]
                if let Ok(meta) = fs::metadata(&base_target) {
                    let _ = fs::set_permissions(&local_target, meta.permissions());
                }
            } else {
                // Locally added file: remove from central_dir and clean empty parents.
                if rel.eq_ignore_ascii_case("SKILL.md") {
                    return Err(AppError::invalid_input(
                        "Cannot remove root SKILL.md during reset",
                    ));
                }
                if let Ok(meta) = fs::symlink_metadata(&local_target) {
                    if meta.is_file() || meta.file_type().is_symlink() {
                        fs::remove_file(&local_target).map_err(AppError::io)?;
                        cleanup_empty_parent_dirs(local_target.parent(), &central_dir);
                    }
                }
            }
        }
        None => {
            let staged_path = staged_path_for(&skill.central_path)?;
            if let Err(err) = copy_content_tree(&base_dir, &staged_path) {
                let _ = fs::remove_dir_all(&staged_path);
                return Err(AppError::io(err));
            }
            if let Err(err) = swap_skill_directory(&staged_path, &central_dir) {
                let _ = fs::remove_dir_all(&staged_path);
                return Err(err);
            }
        }
    }

    invalidate_local_cache(&central_dir);
    let new_hash = content_hash::hash_directory(&central_dir).map_err(AppError::io)?;
    let next_description = skill_metadata::parse_skill_md(&central_dir).description;
    store
        .update_skill_content_and_description(skill_id, next_description.as_deref(), &new_hash)
        .map_err(AppError::db)?;
    sync_metadata::write_all_from_db_unlocked(store).map_err(AppError::db)?;
    file_watcher::mute_self_writes(&central_dir);
    resync_copy_targets(store, skill_id)?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::skill_store::{SkillRecord, SkillTargetRecord};
    use tempfile::{tempdir, TempDir};

    struct TestEnv {
        _guard: std::sync::MutexGuard<'static, ()>,
        _tmp: TempDir,
        skills_dir: PathBuf,
        store: SkillStore,
    }

    impl TestEnv {
        fn new() -> Self {
            let guard = central_repo::test_base_dir_lock();
            let tmp = tempdir().unwrap();
            let base_dir = tmp.path().join("base");
            let skills_dir = base_dir.join("skills");
            fs::create_dir_all(&skills_dir).unwrap();
            central_repo::set_test_base_dir_override(Some(base_dir.clone()));
            let store = SkillStore::new(&base_dir.join("skills-master.db")).unwrap();
            Self {
                _guard: guard,
                _tmp: tmp,
                skills_dir,
                store,
            }
        }

        fn insert_skill(&self, id: &str, name: &str, dir_name: &str, files: &[(&str, &str)]) -> PathBuf {
            let dir = self.skills_dir.join(dir_name);
            fs::create_dir_all(&dir).unwrap();
            for (rel, content) in files {
                let target = dir.join(rel);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent).unwrap();
                }
                fs::write(target, content).unwrap();
            }
            let hash = content_hash::hash_directory(&dir).unwrap();
            self.store
                .insert_skill(&SkillRecord {
                    id: id.into(),
                    name: name.into(),
                    description: Some("Initial".into()),
                    source_type: "git".into(),
                    source_ref: Some("https://example.com/repo.git".into()),
                    source_ref_resolved: None,
                    source_subpath: None,
                    source_branch: None,
                    source_revision: Some("rev1".into()),
                    remote_revision: Some("rev1".into()),
                    central_path: dir.to_string_lossy().to_string(),
                    content_hash: Some(hash),
                    enabled: true,
                    created_at: 1,
                    updated_at: 1,
                    status: "ok".into(),
                    update_status: "up_to_date".into(),
                    last_checked_at: Some(1),
                    last_check_error: None,
                })
                .unwrap();
            dir
        }
    }

    impl Drop for TestEnv {
        fn drop(&mut self) {
            central_repo::set_test_base_dir_override(None);
        }
    }

    #[test]
    fn write_and_remove_baseline_snapshots_content_and_hash() {
        let env = TestEnv::new();
        let skill_dir = env.insert_skill(
            "s1",
            "demo",
            "demo",
            &[("SKILL.md", "---\nname: demo\ndescription: Initial\n---\n# Hi\n")],
        );
        fs::create_dir_all(skill_dir.join(".git")).unwrap();
        fs::write(skill_dir.join(".git/HEAD"), "ref").unwrap();

        assert!(!has_baseline("s1"));
        write_baseline_from_dir("s1", &skill_dir).unwrap();
        assert!(has_baseline("s1"));
        assert!(baseline_dir("s1").join("SKILL.md").is_file());
        assert!(!baseline_dir("s1").join(".git").exists());
        assert!(baseline_hash_path("s1").is_file());
        assert!(!is_skill_customized("s1", &skill_dir));

        remove_baseline("s1").unwrap();
        assert!(!has_baseline("s1"));
        assert!(!baseline_hash_path("s1").exists());
    }

    #[test]
    fn ensure_baseline_before_edit_anchors_only_once() {
        let env = TestEnv::new();
        let skill_dir = env.insert_skill("s1", "demo", "demo", &[("SKILL.md", "# v1\n")]);

        assert!(ensure_baseline_before_edit("s1", &skill_dir).unwrap());
        fs::write(skill_dir.join("SKILL.md"), "# v2\n").unwrap();
        invalidate_local_cache(&skill_dir);
        assert!(!ensure_baseline_before_edit("s1", &skill_dir).unwrap());

        assert_eq!(
            fs::read_to_string(baseline_dir("s1").join("SKILL.md")).unwrap(),
            "# v1\n"
        );
        assert!(is_skill_customized("s1", &skill_dir));
    }

    #[test]
    fn customized_ignores_crlf_lf_only_differences() {
        let env = TestEnv::new();
        let skill_dir = env.insert_skill("s1", "demo", "demo", &[("SKILL.md", "line1\nline2\n")]);
        write_baseline_from_dir("s1", &skill_dir).unwrap();

        fs::write(skill_dir.join("SKILL.md"), "line1\r\nline2\r\n").unwrap();
        invalidate_local_cache(&skill_dir);
        assert!(
            !is_skill_customized("s1", &skill_dir),
            "CRLF vs LF alone must not mark a skill customized"
        );
        let diff = compute_local_diff("s1", &skill_dir).unwrap();
        assert!(diff.has_baseline);
        assert!(!diff.is_customized);
        assert!(diff.entries.is_empty());

        fs::write(skill_dir.join("SKILL.md"), "line1\r\nline2-edited\r\n").unwrap();
        invalidate_local_cache(&skill_dir);
        assert!(is_skill_customized("s1", &skill_dir));
        let diff2 = compute_local_diff("s1", &skill_dir).unwrap();
        assert!(diff2.is_customized);
        assert_eq!(diff2.entries.len(), 1);
    }

    #[test]
    fn reset_single_file_and_full_skill_and_resync_copy_target() {
        let env = TestEnv::new();
        let skill_dir = env.insert_skill(
            "s1",
            "demo",
            "demo",
            &[
                ("SKILL.md", "---\nname: demo\ndescription: Initial\n---\n# Base\n"),
                ("notes.md", "base notes\n"),
            ],
        );
        let copy_target = env._tmp.path().join("agent-copy").join("demo");
        fs::create_dir_all(copy_target.parent().unwrap()).unwrap();
        crate::core::sync_engine::sync_skill(
            &skill_dir,
            &copy_target,
            crate::core::sync_engine::SyncMode::Copy,
            crate::core::sync_engine::ReplacePolicy::NoClobber,
        )
        .unwrap();
        env.store
            .insert_target(&SkillTargetRecord {
                id: "t1".into(),
                skill_id: "s1".into(),
                tool: "claude_code".into(),
                target_path: copy_target.to_string_lossy().to_string(),
                mode: "copy".into(),
                status: "ok".into(),
                synced_at: Some(1),
                last_error: None,
                source_hash: None,
            })
            .unwrap();

        write_baseline_from_dir("s1", &skill_dir).unwrap();

        // Modify SKILL.md, notes.md, and add extra.md
        fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: demo\ndescription: Changed\n---\n# Edited\n",
        )
        .unwrap();
        fs::write(skill_dir.join("notes.md"), "edited notes\n").unwrap();
        fs::create_dir_all(skill_dir.join("sub")).unwrap();
        fs::write(skill_dir.join("sub/extra.md"), "extra\n").unwrap();
        invalidate_local_cache(&skill_dir);
        assert!(is_skill_customized("s1", &skill_dir));

        // Reset single added file: removes file and empty sub/ dir
        reset_skill_to_baseline(&env.store, "s1", Some("sub/extra.md")).unwrap();
        assert!(!skill_dir.join("sub/extra.md").exists());
        assert!(!skill_dir.join("sub").exists());
        assert!(is_skill_customized("s1", &skill_dir));

        // Reset notes.md only
        reset_skill_to_baseline(&env.store, "s1", Some("notes.md")).unwrap();
        assert_eq!(fs::read_to_string(skill_dir.join("notes.md")).unwrap(), "base notes\n");
        assert!(is_skill_customized("s1", &skill_dir));

        // Full reset restores SKILL.md, updates description, and resyncs copy target
        reset_skill_to_baseline(&env.store, "s1", None).unwrap();
        assert!(!is_skill_customized("s1", &skill_dir));
        assert_eq!(
            fs::read_to_string(copy_target.join("SKILL.md")).unwrap(),
            "---\nname: demo\ndescription: Initial\n---\n# Base\n"
        );
        let stored = env.store.get_skill_by_id("s1").unwrap().unwrap();
        assert_eq!(stored.description.as_deref(), Some("Initial"));
    }

    #[test]
    fn local_source_matches_baseline_avoids_false_update_after_local_edit() {
        let env = TestEnv::new();
        let source = env._tmp.path().join("source");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("SKILL.md"), "# Upstream\n").unwrap();

        let skill_dir = env.insert_skill("s1", "demo", "demo", &[("SKILL.md", "# Upstream\n")]);
        write_baseline_from_dir("s1", &skill_dir).unwrap();

        // User customizes local library copy, source has not changed
        fs::write(skill_dir.join("SKILL.md"), "# Upstream + Local edit\n").unwrap();
        invalidate_local_cache(&skill_dir);
        let live_source_hash = content_hash::hash_directory(&source).unwrap();
        assert_eq!(
            local_source_matches_baseline("s1", &source, &live_source_hash),
            Some(true)
        );

        // Upstream source changes
        fs::write(source.join("SKILL.md"), "# Upstream v2\n").unwrap();
        let live_source_hash_v2 = content_hash::hash_directory(&source).unwrap();
        assert_eq!(
            local_source_matches_baseline("s1", &source, &live_source_hash_v2),
            Some(false)
        );
    }

    #[test]
    fn reset_clears_description_when_baseline_has_none() {
        let env = TestEnv::new();
        let skill_dir = env.insert_skill(
            "s1",
            "demo",
            "demo",
            &[("SKILL.md", "---\nname: demo\n---\n# Base without description\n")],
        );
        write_baseline_from_dir("s1", &skill_dir).unwrap();

        fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: demo\ndescription: Added locally\n---\n# Edited\n",
        )
        .unwrap();
        env.store
            .update_skill_content_and_description(
                "s1",
                Some("Added locally"),
                &content_hash::hash_directory(&skill_dir).unwrap(),
            )
            .unwrap();
        invalidate_local_cache(&skill_dir);

        reset_skill_to_baseline(&env.store, "s1", None).unwrap();
        let stored = env.store.get_skill_by_id("s1").unwrap().unwrap();
        assert_eq!(stored.description, None);
    }
}
