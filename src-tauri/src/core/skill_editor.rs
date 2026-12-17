use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::commands::skills::{
    library_dir, managed_skill_by_id, resync_copy_targets, ManagedSkillDto,
};
use crate::core::error::AppError;
use crate::core::repo_lock::RepoLock;
use crate::core::skill_store::SkillStore;
use crate::core::{
    baseline, content_hash, file_watcher, skill_metadata, sync_metadata,
};

pub const MAX_EDITABLE_BYTES: usize = 1024 * 1024;
pub const CONFLICT_EXTERNAL_MODIFIED: &str = "CONFLICT_EXTERNAL_MODIFIED";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LineEnding {
    Lf,
    Crlf,
}

#[derive(Debug, Clone, Serialize)]
pub struct EditableSkillFileDto {
    pub relative_path: String,
    pub content: String,
    pub file_hash: String,
    pub line_ending: LineEnding,
    pub editable: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct WriteSkillFileResultDto {
    pub relative_path: String,
    pub file_hash: String,
    pub frontmatter_warning: Option<String>,
    pub skill: ManagedSkillDto,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub(crate) fn detect_line_ending(text: &str) -> LineEnding {
    if text.contains("\r\n") {
        LineEnding::Crlf
    } else {
        LineEnding::Lf
    }
}

pub(crate) fn normalize_to_lf(text: &str) -> String {
    text.replace("\r\n", "\n")
}

pub(crate) fn apply_line_ending(text: &str, ending: LineEnding) -> String {
    let lf = normalize_to_lf(text);
    match ending {
        LineEnding::Lf => lf,
        LineEnding::Crlf => lf.replace('\n', "\r\n"),
    }
}

pub(crate) fn is_root_skill_marker(relative_path: &str) -> bool {
    !relative_path.contains('/') && relative_path.eq_ignore_ascii_case("SKILL.md")
}

pub(crate) fn validate_create_relative_path(relative_path: &str) -> Result<(), AppError> {
    if relative_path.is_empty()
        || relative_path.contains(['\\', '\0'])
        || relative_path.starts_with('/')
    {
        return Err(AppError::invalid_input(format!(
            "Invalid relative file path: '{relative_path}'"
        )));
    }
    let segments: Vec<&str> = relative_path.split('/').collect();
    if segments.is_empty() {
        return Err(AppError::invalid_input("Relative file path cannot be empty"));
    }
    for seg in segments {
        if !skill_metadata::is_portable_dir_name(seg) {
            return Err(AppError::invalid_input(format!(
                "Invalid path segment '{seg}' in '{relative_path}'"
            )));
        }
    }
    Ok(())
}

pub(crate) fn atomic_write_file(
    target: &Path,
    bytes: &[u8],
    #[cfg(unix)] preserve_perms: Option<fs::Permissions>,
) -> Result<(), AppError> {
    let parent = target
        .parent()
        .ok_or_else(|| AppError::invalid_input("Invalid target path"))?;
    fs::create_dir_all(parent).map_err(AppError::io)?;

    let file_name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let temp_path = parent.join(format!(".{file_name}.tmp-{}", uuid::Uuid::new_v4()));

    let write_res = (|| -> std::io::Result<()> {
        {
            let mut file = fs::File::create(&temp_path)?;
            file.write_all(bytes)?;
            file.sync_all()?;
        }
        #[cfg(unix)]
        if let Some(perms) = preserve_perms {
            let _ = fs::set_permissions(&temp_path, perms);
        }
        fs::rename(&temp_path, target)?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&temp_path);
        return Err(AppError::io(err));
    }
    Ok(())
}

fn cleanup_empty_parents(start: Option<&Path>, root: &Path) {
    let mut cur = start;
    while let Some(dir) = cur {
        if dir == root || !dir.starts_with(root) {
            break;
        }
        let Ok(mut entries) = fs::read_dir(dir) else {
            break;
        };
        if entries.next().is_some() {
            break;
        }
        if fs::remove_dir(dir).is_err() {
            break;
        }
        cur = dir.parent();
    }
}

fn resolve_skill_dir(store: &SkillStore, skill_id: &str) -> Result<(crate::core::skill_store::SkillRecord, PathBuf), AppError> {
    let skill = store
        .get_skill_by_id(skill_id)
        .map_err(AppError::db)?
        .ok_or_else(|| AppError::not_found("Skill not found"))?;
    let central_dir = library_dir(&skill.central_path)?;
    Ok((skill, central_dir))
}

pub fn read_skill_file_for_edit(
    store: &SkillStore,
    skill_id: &str,
    relative_path: &str,
) -> Result<EditableSkillFileDto, AppError> {
    let (_skill, central_dir) = resolve_skill_dir(store, skill_id)?;
    let target = baseline::resolve_safe_relative_path(&central_dir, relative_path)?;

    let meta = fs::symlink_metadata(&target).map_err(|err| {
        if err.kind() == ErrorKind::NotFound {
            AppError::not_found(format!("File not found in skill: {relative_path}"))
        } else {
            AppError::io(err)
        }
    })?;
    if !meta.is_file() {
        return Err(AppError::invalid_input(format!(
            "Target is not a regular file: {relative_path}"
        )));
    }
    if meta.len() > MAX_EDITABLE_BYTES as u64 {
        return Ok(EditableSkillFileDto {
            relative_path: relative_path.to_string(),
            content: String::new(),
            file_hash: String::new(),
            line_ending: LineEnding::Lf,
            editable: false,
            reason: Some("too_large".to_string()),
        });
    }

    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(&target)
        .and_then(|f| f.take(MAX_EDITABLE_BYTES as u64 + 1).read_to_end(&mut bytes))
        .map_err(AppError::io)?;

    if bytes.len() > MAX_EDITABLE_BYTES {
        return Ok(EditableSkillFileDto {
            relative_path: relative_path.to_string(),
            content: String::new(),
            file_hash: String::new(),
            line_ending: LineEnding::Lf,
            editable: false,
            reason: Some("too_large".to_string()),
        });
    }

    if bytes.contains(&0) {
        return Ok(EditableSkillFileDto {
            relative_path: relative_path.to_string(),
            content: String::new(),
            file_hash: String::new(),
            line_ending: LineEnding::Lf,
            editable: false,
            reason: Some("binary".to_string()),
        });
    }

    let file_hash = sha256_hex(&bytes);
    let Ok(text) = String::from_utf8(bytes) else {
        return Ok(EditableSkillFileDto {
            relative_path: relative_path.to_string(),
            content: String::new(),
            file_hash: String::new(),
            line_ending: LineEnding::Lf,
            editable: false,
            reason: Some("binary".to_string()),
        });
    };

    let line_ending = detect_line_ending(&text);
    let content = normalize_to_lf(&text);
    Ok(EditableSkillFileDto {
        relative_path: relative_path.to_string(),
        content,
        file_hash,
        line_ending,
        editable: true,
        reason: None,
    })
}

fn inspect_target_before_write(
    target: &Path,
    relative_path: &str,
    expected_hash: &str,
    force: bool,
) -> Result<(LineEnding, Option<fs::Permissions>), AppError> {
    match fs::symlink_metadata(target) {
        Ok(meta) => {
            if !meta.is_file() {
                return Err(AppError::invalid_input(format!(
                    "Target is not a regular file: {relative_path}"
                )));
            }
            let disk_bytes = fs::read(target).map_err(AppError::io)?;
            let disk_hash = sha256_hex(&disk_bytes);
            if disk_hash != expected_hash && !force {
                return Err(AppError::invalid_input(format!(
                    "{CONFLICT_EXTERNAL_MODIFIED}: File '{relative_path}' was modified on disk"
                )));
            }
            let ending = if !disk_bytes.contains(&0) {
                std::str::from_utf8(&disk_bytes)
                    .map(detect_line_ending)
                    .unwrap_or(LineEnding::Lf)
            } else {
                LineEnding::Lf
            };
            Ok((ending, Some(meta.permissions())))
        }
        Err(err) if err.kind() == ErrorKind::NotFound => {
            if !force {
                return Err(AppError::invalid_input(format!(
                    "{CONFLICT_EXTERNAL_MODIFIED}: File '{relative_path}' no longer exists on disk"
                )));
            }
            Ok((LineEnding::Lf, None))
        }
        Err(err) => Err(AppError::io(err)),
    }
}

pub fn write_skill_file(
    store: &SkillStore,
    skill_id: &str,
    relative_path: &str,
    content: &str,
    expected_hash: &str,
    force: bool,
) -> Result<WriteSkillFileResultDto, AppError> {
    if content.len() > MAX_EDITABLE_BYTES {
        return Err(AppError::invalid_input(format!(
            "File content exceeds the {} byte editing limit",
            MAX_EDITABLE_BYTES
        )));
    }

    let _lock = RepoLock::acquire_foreground("write skill file").map_err(AppError::db)?;
    let (skill, central_dir) = resolve_skill_dir(store, skill_id)?;
    let target = baseline::resolve_safe_relative_path(&central_dir, relative_path)?;
    let (line_ending, _existing_perms) =
        inspect_target_before_write(&target, relative_path, expected_hash, force)?;

    baseline::ensure_baseline_before_edit(skill_id, &central_dir).map_err(AppError::io)?;
    file_watcher::mute_self_writes(&central_dir);

    let lf_content = normalize_to_lf(content);
    let bytes_to_write = apply_line_ending(&lf_content, line_ending).into_bytes();
    let new_file_hash = sha256_hex(&bytes_to_write);

    atomic_write_file(
        &target,
        &bytes_to_write,
        #[cfg(unix)]
        _existing_perms,
    )?;

    let (frontmatter_warning, next_description) = if is_root_skill_marker(relative_path) {
        match skill_metadata::validate_frontmatter(&lf_content) {
            Ok(meta) => (None, meta.description),
            Err(err) => (Some(err), skill.description.clone()),
        }
    } else {
        (None, skill.description.clone())
    };

    baseline::invalidate_local_cache(&central_dir);
    let new_dir_hash = content_hash::hash_directory(&central_dir).map_err(AppError::io)?;
    store
        .update_skill_content_and_description(skill_id, next_description.as_deref(), &new_dir_hash)
        .map_err(AppError::db)?;
    sync_metadata::ensure_skill_metadata_unlocked(store, skill_id).map_err(AppError::db)?;
    file_watcher::mute_self_writes(&central_dir);
    resync_copy_targets(store, skill_id)?;

    let updated_skill = managed_skill_by_id(store, skill_id)?;
    Ok(WriteSkillFileResultDto {
        relative_path: relative_path.to_string(),
        file_hash: new_file_hash,
        frontmatter_warning,
        skill: updated_skill,
    })
}

pub fn create_skill_file(
    store: &SkillStore,
    skill_id: &str,
    relative_path: &str,
    initial_content: &str,
) -> Result<WriteSkillFileResultDto, AppError> {
    validate_create_relative_path(relative_path)?;
    if initial_content.len() > MAX_EDITABLE_BYTES {
        return Err(AppError::invalid_input(format!(
            "File content exceeds the {} byte editing limit",
            MAX_EDITABLE_BYTES
        )));
    }

    let _lock = RepoLock::acquire_foreground("create skill file").map_err(AppError::db)?;
    let (skill, central_dir) = resolve_skill_dir(store, skill_id)?;
    let target = baseline::resolve_safe_relative_path(&central_dir, relative_path)?;

    if fs::symlink_metadata(&target).is_ok() {
        return Err(AppError::invalid_input(format!(
            "File already exists: {relative_path}"
        )));
    }

    baseline::ensure_baseline_before_edit(skill_id, &central_dir).map_err(AppError::io)?;
    file_watcher::mute_self_writes(&central_dir);

    let lf_content = normalize_to_lf(initial_content);
    let bytes = lf_content.as_bytes();
    let file_hash = sha256_hex(bytes);

    atomic_write_file(
        &target,
        bytes,
        #[cfg(unix)]
        None,
    )?;

    let (frontmatter_warning, next_description) = if is_root_skill_marker(relative_path) {
        match skill_metadata::validate_frontmatter(&lf_content) {
            Ok(meta) => (None, meta.description),
            Err(err) => (Some(err), skill.description.clone()),
        }
    } else {
        (None, skill.description.clone())
    };

    baseline::invalidate_local_cache(&central_dir);
    let new_dir_hash = content_hash::hash_directory(&central_dir).map_err(AppError::io)?;
    store
        .update_skill_content_and_description(skill_id, next_description.as_deref(), &new_dir_hash)
        .map_err(AppError::db)?;
    sync_metadata::ensure_skill_metadata_unlocked(store, skill_id).map_err(AppError::db)?;
    file_watcher::mute_self_writes(&central_dir);
    resync_copy_targets(store, skill_id)?;

    let updated_skill = managed_skill_by_id(store, skill_id)?;
    Ok(WriteSkillFileResultDto {
        relative_path: relative_path.to_string(),
        file_hash,
        frontmatter_warning,
        skill: updated_skill,
    })
}

pub fn delete_skill_file(
    store: &SkillStore,
    skill_id: &str,
    relative_path: &str,
) -> Result<(), AppError> {
    if is_root_skill_marker(relative_path) {
        return Err(AppError::invalid_input(
            "Cannot delete root SKILL.md / skill.md",
        ));
    }

    let _lock = RepoLock::acquire_foreground("delete skill file").map_err(AppError::db)?;
    let (skill, central_dir) = resolve_skill_dir(store, skill_id)?;
    let target = baseline::resolve_safe_relative_path(&central_dir, relative_path)?;

    let meta = fs::symlink_metadata(&target).map_err(|err| {
        if err.kind() == ErrorKind::NotFound {
            AppError::not_found(format!("File not found in skill: {relative_path}"))
        } else {
            AppError::io(err)
        }
    })?;
    if !meta.is_file() {
        return Err(AppError::invalid_input(format!(
            "Target is not a regular file: {relative_path}"
        )));
    }

    baseline::ensure_baseline_before_edit(skill_id, &central_dir).map_err(AppError::io)?;
    file_watcher::mute_self_writes(&central_dir);

    fs::remove_file(&target).map_err(AppError::io)?;
    cleanup_empty_parents(target.parent(), &central_dir);

    baseline::invalidate_local_cache(&central_dir);
    let new_dir_hash = content_hash::hash_directory(&central_dir).map_err(AppError::io)?;
    store
        .update_skill_content_and_description(skill_id, skill.description.as_deref(), &new_dir_hash)
        .map_err(AppError::db)?;
    sync_metadata::ensure_skill_metadata_unlocked(store, skill_id).map_err(AppError::db)?;
    file_watcher::mute_self_writes(&central_dir);
    resync_copy_targets(store, skill_id)?;

    Ok(())
}

pub fn open_skill_file_externally(
    store: &SkillStore,
    skill_id: &str,
    relative_path: &str,
) -> Result<(), AppError> {
    let (_skill, central_dir) = resolve_skill_dir(store, skill_id)?;
    let target = baseline::resolve_safe_relative_path(&central_dir, relative_path)?;
    let meta = fs::symlink_metadata(&target).map_err(|err| {
        if err.kind() == ErrorKind::NotFound {
            AppError::not_found(format!("File not found in skill: {relative_path}"))
        } else {
            AppError::io(err)
        }
    })?;
    if !meta.is_file() {
        return Err(AppError::invalid_input(format!(
            "Target is not a regular file: {relative_path}"
        )));
    }

    tauri_plugin_opener::open_path(&target, None::<&str>).map_err(AppError::io)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::central_repo;
    use crate::core::skill_store::{SkillRecord, SkillTargetRecord};
    use tempfile::{tempdir, TempDir};

    struct EditorTestEnv {
        _guard: std::sync::MutexGuard<'static, ()>,
        _tmp: TempDir,
        skills_dir: PathBuf,
        store: SkillStore,
    }

    impl EditorTestEnv {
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

        fn insert_skill(&self, id: &str, dir_name: &str, skill_md: &str) -> PathBuf {
            let dir = self.skills_dir.join(dir_name);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("SKILL.md"), skill_md).unwrap();
            let hash = content_hash::hash_directory(&dir).unwrap();
            self.store
                .insert_skill(&SkillRecord {
                    id: id.into(),
                    name: dir_name.into(),
                    description: Some("Old desc".into()),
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

    impl Drop for EditorTestEnv {
        fn drop(&mut self) {
            central_repo::set_test_base_dir_override(None);
        }
    }

    #[test]
    fn rejects_traversal_and_protects_root_skill_md_from_deletion() {
        let env = EditorTestEnv::new();
        env.insert_skill("s1", "demo", "---\nname: demo\ndescription: Old desc\n---\n");

        assert!(read_skill_file_for_edit(&env.store, "s1", "../secret.txt").is_err());
        assert!(read_skill_file_for_edit(&env.store, "s1", "/etc/passwd").is_err());
        assert!(create_skill_file(&env.store, "s1", "CON.md", "nope").is_err());
        assert!(create_skill_file(&env.store, "s1", "../escape.md", "nope").is_err());

        let del_upper = delete_skill_file(&env.store, "s1", "SKILL.md");
        assert!(del_upper.is_err());
        let del_lower = delete_skill_file(&env.store, "s1", "skill.md");
        assert!(del_lower.is_err());
    }

    #[test]
    fn rejects_binary_and_oversized_files_as_non_editable() {
        let env = EditorTestEnv::new();
        let dir = env.insert_skill("s1", "demo", "# Demo\n");
        fs::write(dir.join("blob.bin"), [0u8, 159, 146, 150]).unwrap();
        fs::write(dir.join("huge.md"), "a".repeat(MAX_EDITABLE_BYTES + 1)).unwrap();

        let bin = read_skill_file_for_edit(&env.store, "s1", "blob.bin").unwrap();
        assert!(!bin.editable);
        assert_eq!(bin.reason.as_deref(), Some("binary"));

        let big = read_skill_file_for_edit(&env.store, "s1", "huge.md").unwrap();
        assert!(!big.editable);
        assert_eq!(big.reason.as_deref(), Some("too_large"));
    }

    #[test]
    fn preserves_crlf_and_lf_and_detects_external_conflict() {
        let env = EditorTestEnv::new();
        let dir = env.insert_skill("s1", "demo", "line1\r\nline2\r\n");

        let read_dto = read_skill_file_for_edit(&env.store, "s1", "SKILL.md").unwrap();
        assert!(read_dto.editable);
        assert_eq!(read_dto.line_ending, LineEnding::Crlf);
        assert_eq!(read_dto.content, "line1\nline2\n");

        // Write normalized LF content back -> preserved on disk as CRLF, baseline anchored first
        let write_res = write_skill_file(
            &env.store,
            "s1",
            "SKILL.md",
            "line1\nline2-edited\n",
            &read_dto.file_hash,
            false,
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("SKILL.md")).unwrap(),
            "line1\r\nline2-edited\r\n"
        );
        assert!(baseline::has_baseline("s1"));
        assert_eq!(
            fs::read_to_string(baseline::baseline_dir("s1").join("SKILL.md")).unwrap(),
            "line1\r\nline2\r\n"
        );

        // External edit changes disk hash -> non-force write returns CONFLICT_EXTERNAL_MODIFIED
        fs::write(dir.join("SKILL.md"), "line1\r\nexternal\r\n").unwrap();
        let conflict = write_skill_file(
            &env.store,
            "s1",
            "SKILL.md",
            "line1\nours\n",
            &write_res.file_hash,
            false,
        );
        let err = conflict.unwrap_err();
        assert!(err.message.contains(CONFLICT_EXTERNAL_MODIFIED));

        // Force overwrite succeeds
        write_skill_file(
            &env.store,
            "s1",
            "SKILL.md",
            "line1\nours\n",
            &write_res.file_hash,
            true,
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("SKILL.md")).unwrap(),
            "line1\r\nours\r\n"
        );
    }

    #[test]
    fn frontmatter_warning_and_description_sync_and_copy_resync() {
        let env = EditorTestEnv::new();
        let dir = env.insert_skill(
            "s1",
            "demo",
            "---\nname: demo\ndescription: Old desc\n---\n# Body\n",
        );
        let copy_target = env._tmp.path().join("agent-copy").join("demo");
        fs::create_dir_all(copy_target.parent().unwrap()).unwrap();
        crate::core::sync_engine::sync_skill(
            &dir,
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

        let read_dto = read_skill_file_for_edit(&env.store, "s1", "SKILL.md").unwrap();

        // Invalid YAML frontmatter saves file with warning and preserves existing DB description
        let bad_res = write_skill_file(
            &env.store,
            "s1",
            "SKILL.md",
            "---\nname: [broken\n---\n# Body\n",
            &read_dto.file_hash,
            false,
        )
        .unwrap();
        assert!(bad_res.frontmatter_warning.is_some());
        assert_eq!(
            env.store.get_skill_by_id("s1").unwrap().unwrap().description.as_deref(),
            Some("Old desc")
        );

        // Valid YAML updates description in DB + sync_metadata + copy target
        let good_res = write_skill_file(
            &env.store,
            "s1",
            "SKILL.md",
            "---\nname: demo\ndescription: New desc\n---\n# Body\n",
            &bad_res.file_hash,
            false,
        )
        .unwrap();
        assert!(good_res.frontmatter_warning.is_none());
        assert_eq!(
            env.store.get_skill_by_id("s1").unwrap().unwrap().description.as_deref(),
            Some("New desc")
        );
        assert_eq!(
            fs::read_to_string(copy_target.join("SKILL.md")).unwrap(),
            "---\nname: demo\ndescription: New desc\n---\n# Body\n"
        );
        assert!(sync_metadata::metadata_dir()
            .join("skills")
            .join("s1.json")
            .is_file());

        // Create & delete auxiliary file
        create_skill_file(&env.store, "s1", "references/guide.md", "# Guide\n").unwrap();
        assert!(copy_target.join("references/guide.md").is_file());
        delete_skill_file(&env.store, "s1", "references/guide.md").unwrap();
        assert!(!dir.join("references/guide.md").exists());
        assert!(!copy_target.join("references/guide.md").exists());
    }
}
