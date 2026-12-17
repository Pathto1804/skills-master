import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Binary,
  Check,
  CloudOff,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileQuestion,
  FileText,
  FileWarning,
  FileX,
  FolderOpen,
  Github,
  Globe,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SquareTerminal,
  Trash2,
  Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { openUrl } from "@tauri-apps/plugin-opener";
import { writeText as clipboardWriteText } from "@tauri-apps/plugin-clipboard-manager";
import { cn, compactHomePath } from "../utils";
import { getErrorMessage } from "../lib/error";
import { getLocalStatusMeta } from "../lib/localSkillStatus";
import {
  addSkillToPreset,
  createPreset,
  createSkillFile,
  deleteSkillFile,
  getGlobalLocalSkillDocument,
  getSkillDocument,
  getSourceSkillDocument,
  getSkillSourceDiff,
  listSkillFiles,
  openSkillFileExternally,
  readSkillFile,
  readSkillFileForEdit,
  removeSkillFromPreset,
  revealSkillFolder,
  syncSkillToTool,
  unsyncSkillFromTool,
  writeSkillFile,
  type EditableSkillFile,
  type ManagedSkill,
  type Preset,
  type Project,
  type ProjectSkill,
  type ProjectSkillDocument,
  type SkillDocument,
  type SkillFile,
  type SkillFileContent,
  type SourceSkillDocument,
  type SkillSourceDiff,
  type ToolInfo,
} from "../lib/tauri";
import { useOptionalApp } from "../context/AppContext";
import { SkillSourceDiffViewer } from "./SkillSourceDiffViewer";
import { DocumentDiffViewer } from "./DocumentDiffViewer";
import { SkillCodeEditor } from "./SkillCodeEditor";
import { SkillLocalDiffEditor } from "./SkillLocalDiffEditor";
import { SkillMergeReview } from "./SkillMergeReview";
import { ConfirmDialog } from "./ConfirmDialog";
import { DetailSheet } from "./DetailSheet";
import { SkillMarkdown } from "./SkillMarkdown";
import { AgentToggleSection, type AgentToggleItem } from "./AgentToggleSection";
import { SkillProjectsSection } from "./SkillProjectsSection";
import { SegmentedTabs, type SegmentedTab } from "./SegmentedTabs";
import { CardActionMenu, type CardAction } from "./CardActionMenu";
import { SkillTagEditor } from "./SkillTagEditor";
import { CreatePresetDialog } from "./CreatePresetDialog";
import { resolveRelativePath } from "../lib/relativeLink";
import { DetailEmptyPaper, DetailEmptyState, DetailPaper } from "./DetailPaper";

type ContentTab =
  | "local"
  | "local_diff"
  | "workspace_local"
  | "workspace_diff"
  | "diff"
  | "source"
  | "files";

interface EditingFileState {
  relativePath: string;
  savedContent: string;
  draft: string;
  diskHash: string;
  editable: boolean;
  reason: string | null;
}

function isRootSkillMarkerPath(relativePath: string): boolean {
  return !relativePath.includes("/") && relativePath.toLowerCase() === "skill.md";
}

function isMarkdownFile(relativePath: string): boolean {
  return /\.(md|markdown)$/i.test(relativePath);
}

export interface WorkspaceLocalContext {
  agentKey: string;
  agentDisplayName: string;
  localSkill: ProjectSkill;
  pulling?: boolean;
  uploading?: boolean;
  onPullFromLibrary?: () => void;
  onUploadToLibrary?: () => void;
}

interface Props {
  skill: ManagedSkill | null;
  onClose: () => void;
  tools?: ToolInfo[];
  presets?: Preset[];
  projects?: Project[];
  onProjectsChanged?: () => void;
  /** Optional override for Global Agent deployment switch; defaults to explicit syncSkillToTool / unsyncSkillFromTool. */
  onToggleAgent?: (agentKey: string, enabled: boolean) => Promise<void> | void;
  /** Called after an internal Global Agent deployment change finishes (success or failure). */
  onAgentTargetsChanged?: () => Promise<void> | void;
  /** Optional override for Preset membership toggle; defaults to pure-curation addSkillToPreset / removeSkillFromPreset. */
  onTogglePreset?: (presetId: string, inPreset: boolean) => Promise<void> | void;
  /** Optional override for creating a new preset and adding the skill to it. */
  onCreatePresetAndAdd?: (name: string, description?: string, icon?: string) => Promise<void>;
  /** Optional Global Workspace local copy overlay when opened from an agent's workspace. */
  workspaceLocalContext?: WorkspaceLocalContext | null;
  /** The card's "…" menu, so the two never drift apart. */
  menuActions?: CardAction[];
  /** Whether the skill has a source to update or reimport from. */
  canRefresh?: boolean;
  refreshLabel?: string;
  updating?: boolean;
  checking?: boolean;
  onRefresh?: () => void;
  onCheckUpdate?: () => void;
  onRelinkSource?: () => void;
  onDetachSource?: () => void;
  allTags?: string[];
  /** Resolves true once the tag is added. */
  onAddTag?: (tag: string) => Promise<boolean>;
  onRemoveTag?: (tag: string) => void;
  /** Opens the panel directly in three-way Merge Review mode when true. */
  initialMergeReview?: boolean;
  /** Called when leaving Merge Review back to normal detail view. */
  onMergeReviewClosed?: () => void;
}

export function SkillDetailPanel(props: Props) {
  if (!props.skill) return null;
  return <SkillDetailPanelContent {...props} skill={props.skill} />;
}

function SkillDetailPanelContent({
  skill,
  onClose,
  tools: toolsProp,
  presets: presetsProp,
  projects: projectsProp,
  onProjectsChanged,
  onToggleAgent,
  onAgentTargetsChanged,
  onTogglePreset,
  onCreatePresetAndAdd,
  workspaceLocalContext,
  menuActions,
  canRefresh,
  refreshLabel,
  updating,
  checking,
  onRefresh,
  onCheckUpdate,
  onRelinkSource,
  onDetachSource,
  allTags,
  onAddTag,
  onRemoveTag,
  initialMergeReview,
  onMergeReviewClosed,
}: Props & { skill: ManagedSkill }) {
  const { t, i18n } = useTranslation();
  const app = useOptionalApp();
  const tools = toolsProp ?? app?.tools;
  const presets = presetsProp ?? app?.presets;
  const projects = projectsProp ?? app?.projects ?? [];

  const [requestedTab, setContentTab] = useState<ContentTab>("local");
  const [openFilePath, setOpenFilePath] = useState<string | null>(null);
  const [doc, setDoc] = useState<SkillDocument | null>(null);
  // Each result remembers the version it was fetched for. An update, or a
  // check that finds a new revision, changes the version: stale results stop
  // showing and the open tab fetches again, without remounting the sheet
  // (which would throw both columns back to the top). `null` = failed.
  const [sourceResult, setSourceResult] = useState<{ version: string; doc: SourceSkillDocument | null } | null>(null);
  const [diffResult, setDiffResult] = useState<{ version: string; diff: SkillSourceDiff | null } | null>(null);
  const [workspaceLocalResult, setWorkspaceLocalResult] = useState<{
    version: string;
    doc: ProjectSkillDocument | null;
  } | null>(null);
  const [filesResult, setFilesResult] = useState<{ version: string; files: SkillFile[] | null } | null>(null);
  const [fileResult, setFileResult] = useState<{
    path: string;
    content: SkillFileContent | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [togglingAgent, setTogglingAgent] = useState<string | null>(null);
  const [togglingPresetId, setTogglingPresetId] = useState<string | null>(null);
  const [createPresetOpen, setCreatePresetOpen] = useState(false);
  const [tagEditing, setTagEditing] = useState(false);
  const [tagValue, setTagValue] = useState("");
  const [editingFile, setEditingFile] = useState<EditingFileState | null>(null);
  const [editViewMode, setEditViewMode] = useState<"source" | "split">("source");
  const [debouncedPreview, setDebouncedPreview] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [frontmatterWarning, setFrontmatterWarning] = useState<string | null>(null);
  const [externalConflict, setExternalConflict] = useState<EditableSkillFile | null>(null);
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState("");
  const [creatingFile, setCreatingFile] = useState(false);
  const [fileToDelete, setFileToDelete] = useState<string | null>(null);
  const [updateCustomizedOpen, setUpdateCustomizedOpen] = useState(false);
  const [mergeReviewActive, setMergeReviewActive] = useState(Boolean(initialMergeReview));
  const [mergeReviewApplying, setMergeReviewApplying] = useState(false);

  useEffect(() => {
    if (initialMergeReview) {
      setMergeReviewActive(true);
    }
  }, [initialMergeReview]);
  const localRequestIdRef = useRef(0);
  const sourceRequestedRef = useRef<string | null>(null);
  const diffRequestedRef = useRef<string | null>(null);
  const workspaceLocalRequestedRef = useRef<string | null>(null);
  const filesRequestedRef = useRef<string | null>(null);
  const fileRequestIdRef = useRef(0);
  const skillId = skill.id;
  const hasWorkspaceDiff = Boolean(
    workspaceLocalContext && workspaceLocalContext.localSkill.sync_status !== "in_sync"
  );
  const workspaceLocalVersion = workspaceLocalContext
    ? [
        workspaceLocalContext.agentKey,
        workspaceLocalContext.localSkill.relative_path,
        workspaceLocalContext.localSkill.sync_status,
        skill.updated_at,
      ].join(":")
    : "";
  const supportsSourceDiff =
    skill.source_type === "git"
    || skill.source_type === "skillssh"
    || ((skill.source_type === "local" || skill.source_type === "import") && !!skill.source_ref);
  const contentTab: ContentTab =
    !supportsSourceDiff && (requestedTab === "diff" || requestedTab === "source")
      ? "local"
      : !skill.customized && requestedTab === "local_diff"
        ? "local"
        : !hasWorkspaceDiff && (requestedTab === "workspace_local" || requestedTab === "workspace_diff")
          ? "local"
          : requestedTab;
  const localDocVersion = `${skill.id}:${skill.updated_at}`;
  const sourceVersion = [
    skill.id,
    skill.updated_at,
    skill.source_type,
    skill.source_ref ?? "",
    skill.source_ref_resolved ?? "",
    skill.source_revision ?? "",
    skill.remote_revision ?? "",
  ].join(":");

  useEffect(() => {
    localRequestIdRef.current += 1;
    const requestId = localRequestIdRef.current;

    getSkillDocument(skillId)
      .then((nextDoc) => {
        if (requestId === localRequestIdRef.current) {
          setDoc(nextDoc);
        }
      })
      .catch(() => {
        if (requestId === localRequestIdRef.current) {
          setDoc(null);
        }
      })
      .finally(() => {
        if (requestId === localRequestIdRef.current) {
          setLoading(false);
        }
      });
  }, [skillId, localDocVersion]);

  // The source document and the whole-directory diff load only when their tab
  // is opened. For git/skills.sh skills each one resolves the remote and
  // clones, so opening the sheet must not pay for either. A response is kept
  // only while its version is still the latest one requested: a slow clone
  // for an older revision must not land after the newer one and replace it.
  useEffect(() => {
    if (contentTab !== "source" || !supportsSourceDiff) return;
    if (sourceRequestedRef.current === sourceVersion) return;
    sourceRequestedRef.current = sourceVersion;

    getSourceSkillDocument(skillId)
      .then((nextDoc) => {
        if (sourceRequestedRef.current === sourceVersion) setSourceResult({ version: sourceVersion, doc: nextDoc });
      })
      .catch(() => {
        if (sourceRequestedRef.current === sourceVersion) setSourceResult({ version: sourceVersion, doc: null });
      });
  }, [contentTab, supportsSourceDiff, skillId, sourceVersion]);

  useEffect(() => {
    if (contentTab !== "diff" || !supportsSourceDiff) return;
    if (diffRequestedRef.current === sourceVersion) return;
    diffRequestedRef.current = sourceVersion;

    getSkillSourceDiff(skillId)
      .then((diff) => {
        if (diffRequestedRef.current === sourceVersion) setDiffResult({ version: sourceVersion, diff });
      })
      .catch(() => {
        if (diffRequestedRef.current === sourceVersion) setDiffResult({ version: sourceVersion, diff: null });
      });
  }, [contentTab, supportsSourceDiff, skillId, sourceVersion]);

  useEffect(() => {
    if (!hasWorkspaceDiff || !workspaceLocalContext) return;
    if (contentTab !== "workspace_local" && contentTab !== "workspace_diff") return;
    if (workspaceLocalRequestedRef.current === workspaceLocalVersion) return;
    workspaceLocalRequestedRef.current = workspaceLocalVersion;
    const requestedVersion = workspaceLocalVersion;

    getGlobalLocalSkillDocument(
      workspaceLocalContext.agentKey,
      workspaceLocalContext.localSkill.relative_path
    )
      .then((nextDoc) => {
        if (workspaceLocalRequestedRef.current === requestedVersion) {
          setWorkspaceLocalResult({ version: requestedVersion, doc: nextDoc });
        }
      })
      .catch(() => {
        if (workspaceLocalRequestedRef.current === requestedVersion) {
          setWorkspaceLocalResult({ version: requestedVersion, doc: null });
        }
      });
  }, [contentTab, hasWorkspaceDiff, workspaceLocalContext, workspaceLocalVersion]);

  useEffect(() => {
    if (contentTab !== "files") return;
    if (filesRequestedRef.current === localDocVersion) return;
    filesRequestedRef.current = localDocVersion;

    listSkillFiles(skillId)
      .then((list) => {
        if (filesRequestedRef.current === localDocVersion) setFilesResult({ version: localDocVersion, files: list });
      })
      .catch(() => {
        if (filesRequestedRef.current === localDocVersion) setFilesResult({ version: localDocVersion, files: null });
      });
  }, [contentTab, skillId, localDocVersion]);

  // A stale list keeps showing until the fresh one arrives, so the column
  // does not collapse to a loading line and lose its scroll position.
  const files = filesResult?.files ?? null;
  const filesFailed = filesResult !== null && filesResult.files === null;
  const openFileListed = openFilePath !== null && !!files?.some((f) => f.relative_path === openFilePath);

  useEffect(() => {
    fileRequestIdRef.current += 1;
    const requestId = fileRequestIdRef.current;
    if (contentTab !== "files" || !openFilePath || !openFileListed) return;

    // `content: null` records a failed read.
    readSkillFile(skillId, openFilePath)
      .then((content) => {
        if (requestId === fileRequestIdRef.current) setFileResult({ path: openFilePath, content });
      })
      .catch(() => {
        if (requestId === fileRequestIdRef.current) setFileResult({ path: openFilePath, content: null });
      });
  }, [contentTab, openFilePath, openFileListed, skillId, localDocVersion]);

  // Links resolve against the folder of the document they appear in. One
  // that climbs out of the skill keeps its written form, which no listed
  // file can match, so the Files tab reports it as not found.
  const openRelativeLink = (fromFile: string) => (path: string) => {
    setOpenFilePath(resolveRelativePath(fromFile, path) ?? path);
    setContentTab("files");
  };

  const activeDoc = doc?.skill_id === skill.id ? doc : null;
  const currentSource = sourceResult?.version === sourceVersion ? sourceResult : null;
  const currentDiff = diffResult?.version === sourceVersion ? diffResult : null;
  const currentWorkspaceLocal =
    workspaceLocalResult?.version === workspaceLocalVersion ? workspaceLocalResult : null;
  const activeSourceDoc = currentSource?.doc ?? null;
  const activeSourceDiff = currentDiff?.diff ?? null;
  const activeWorkspaceLocalDoc = currentWorkspaceLocal?.doc ?? null;
  const sourceFailed = currentSource !== null && currentSource.doc === null;
  const sourceDiffFailed = currentDiff !== null && currentDiff.diff === null;
  const workspaceLocalFailed = currentWorkspaceLocal !== null && currentWorkspaceLocal.doc === null;

  const isEditDirty = Boolean(editingFile && editingFile.editable && editingFile.draft !== editingFile.savedContent);

  useEffect(() => {
    if (!editingFile || !isMarkdownFile(editingFile.relativePath) || editViewMode !== "split") {
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedPreview(editingFile.draft);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [editingFile, editViewMode]);

  const editingRef = useRef(editingFile);
  const isDirtyRef = useRef(isEditDirty);
  const isEditing = editingFile !== null;

  useEffect(() => {
    editingRef.current = editingFile;
    isDirtyRef.current = isEditDirty;
  }, [editingFile, isEditDirty]);

  useEffect(() => {
    if (!isEditing) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    try {
      void Promise.resolve(
        listen("app-files-changed", () => {
          const current = editingRef.current;
          if (!current || !active) return;
          void readSkillFileForEdit(skillId, current.relativePath)
            .then((latest) => {
              if (!active || !editingRef.current || editingRef.current.relativePath !== current.relativePath) {
                return;
              }
              if (latest.file_hash === editingRef.current.diskHash) return;
              if (!isDirtyRef.current) {
                setEditingFile({
                  relativePath: latest.relative_path,
                  savedContent: latest.content,
                  draft: latest.content,
                  diskHash: latest.file_hash,
                  editable: latest.editable,
                  reason: latest.reason,
                });
                setDebouncedPreview(latest.content);
                setExternalConflict(null);
              } else {
                setExternalConflict(latest);
              }
            })
            .catch(() => {});
        })
      )
        .then((fn) => {
          if (active) unlisten = fn;
          else fn();
        })
        .catch(() => {});
    } catch {
      // Ignore in test environments without Tauri event internals.
    }
    return () => {
      active = false;
      unlisten?.();
    };
  }, [skillId, isEditing]);

  const openEditorForPath = useCallback(
    async (relativePath: string) => {
      try {
        const file = await readSkillFileForEdit(skillId, relativePath);
        setEditingFile({
          relativePath: file.relative_path,
          savedContent: file.content,
          draft: file.content,
          diskHash: file.file_hash,
          editable: file.editable,
          reason: file.reason,
        });
        setDebouncedPreview(file.content);
        setEditViewMode("source");
        setFrontmatterWarning(null);
        setExternalConflict(null);
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
      }
    },
    [skillId, t]
  );

  const runWithDirtyGuard = useCallback(
    (action: () => void) => {
      if (isEditDirty) {
        setDiscardAction(() => action);
      } else {
        action();
      }
    },
    [isEditDirty]
  );

  const handleCloseSheet = useCallback(() => {
    if (mergeReviewApplying) return;
    runWithDirtyGuard(onClose);
  }, [mergeReviewApplying, onClose, runWithDirtyGuard]);

  const handleSaveEdit = useCallback(
    async (force = false) => {
      const current = editingFile;
      if (!current || !current.editable || savingEdit) return;
      setSavingEdit(true);
      try {
        const res = await writeSkillFile(
          skillId,
          current.relativePath,
          current.draft,
          current.diskHash,
          force
        );
        setEditingFile((prev) =>
          prev && prev.relativePath === current.relativePath
            ? {
                ...prev,
                savedContent: current.draft,
                diskHash: res.file_hash,
              }
            : prev
        );
        setFrontmatterWarning(res.frontmatter_warning);
        setExternalConflict(null);
        toast.success(t("mySkills.editor.saved"));
        filesRequestedRef.current = null;
        await app?.refreshManagedSkills();
      } catch (error: unknown) {
        const msg = getErrorMessage(error, t("common.error"));
        if (msg.includes("CONFLICT_EXTERNAL_MODIFIED")) {
          const latest = await readSkillFileForEdit(skillId, current.relativePath).catch(() => null);
          if (latest) {
            setExternalConflict(latest);
          } else {
            toast.error(msg);
          }
        } else {
          toast.error(msg);
        }
      } finally {
        setSavingEdit(false);
      }
    },
    [app, editingFile, savingEdit, skillId, t]
  );

  const handleReloadFromDisk = () => {
    if (!externalConflict) return;
    setEditingFile({
      relativePath: externalConflict.relative_path,
      savedContent: externalConflict.content,
      draft: externalConflict.content,
      diskHash: externalConflict.file_hash,
      editable: externalConflict.editable,
      reason: externalConflict.reason,
    });
    setDebouncedPreview(externalConflict.content);
    setExternalConflict(null);
  };

  const handleOpenExternally = useCallback(
    async (relativePath: string) => {
      try {
        await openSkillFileExternally(skillId, relativePath);
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
      }
    },
    [skillId, t]
  );

  const handleCreateFile = async () => {
    const trimmed = newFilePath.trim();
    if (!trimmed || creatingFile) return;
    setCreatingFile(true);
    try {
      const res = await createSkillFile(skillId, trimmed, "");
      setNewFileOpen(false);
      setNewFilePath("");
      filesRequestedRef.current = null;
      await app?.refreshManagedSkills();
      const list = await listSkillFiles(skillId).catch(() => null);
      if (list) setFilesResult({ version: `${skillId}:${res.skill.updated_at}`, files: list });
      setOpenFilePath(res.relative_path);
      await openEditorForPath(res.relative_path);
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      setCreatingFile(false);
    }
  };

  const handleDeleteFile = async () => {
    if (!fileToDelete) return;
    const target = fileToDelete;
    await deleteSkillFile(skillId, target);
    toast.success(t("mySkills.detail.fileDeleted", { path: target }));
    if (openFilePath === target) {
      setOpenFilePath(null);
    }
    if (editingFile?.relativePath === target) {
      setEditingFile(null);
    }
    filesRequestedRef.current = null;
    await app?.refreshManagedSkills();
    const list = await listSkillFiles(skillId).catch(() => null);
    if (list) setFilesResult({ version: localDocVersion, files: list });
  };

  const deployedToolsSet = new Set(skill.targets.map((target) => target.tool));
  const toolList = tools ?? [];
  const knownToolKeys = new Set(toolList.map((tool) => tool.key));
  const toggleItems: AgentToggleItem[] = [
    ...toolList.map((tool) => {
      const deployed = deployedToolsSet.has(tool.key);
      const isAvailable = tool.installed && tool.enabled;
      return {
        key: tool.key,
        displayName: tool.display_name,
        enabled: deployed,
        deployed,
        isAvailable,
        disabled: !isAvailable && !deployed,
        badgeLabel: !tool.installed
          ? t("mySkills.agentToggleNotInstalled")
          : !tool.enabled
            ? t("mySkills.agentToggleDisabledGlobally")
            : null,
      };
    }),
    ...skill.targets
      .filter((target) => !knownToolKeys.has(target.tool))
      .map((target) => ({
        key: target.tool,
        displayName: target.tool,
        enabled: true,
        deployed: true,
        isAvailable: false,
        disabled: false,
        badgeLabel: t("mySkills.agentToggleNotInstalled"),
      })),
  ];

  const handleToggleAgent = async (agentKey: string, nextEnabled: boolean) => {
    if (togglingAgent) return;
    setTogglingAgent(agentKey);
    try {
      if (onToggleAgent) {
        await onToggleAgent(agentKey, nextEnabled);
      } else {
        const displayName =
          toolList.find((tool) => tool.key === agentKey)?.display_name ?? agentKey;
        if (nextEnabled) {
          await syncSkillToTool(skill.id, agentKey);
          toast.success(t("mySkills.targetInstalled", { name: skill.name, agent: displayName }));
        } else {
          await unsyncSkillFromTool(skill.id, agentKey);
          toast.success(t("mySkills.targetUninstalled", { name: skill.name, agent: displayName }));
        }
        await Promise.all([
          app?.refreshManagedSkills(),
          app?.refreshTools(),
          onAgentTargetsChanged?.(),
        ]);
      }
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
      await Promise.all([app?.refreshManagedSkills(), onAgentTargetsChanged?.()]);
    } finally {
      setTogglingAgent(null);
    }
  };

  const handleTogglePreset = async (preset: Preset, nextInPreset: boolean) => {
    if (togglingPresetId) return;
    setTogglingPresetId(preset.id);
    try {
      if (onTogglePreset) {
        await onTogglePreset(preset.id, nextInPreset);
      } else {
        if (nextInPreset) {
          await addSkillToPreset(skill.id, preset.id);
          toast.success(
            t("presetDetail.addedToPreset", { name: skill.name, preset: preset.name })
          );
        } else {
          await removeSkillFromPreset(skill.id, preset.id);
          toast.success(
            t("presetDetail.removedFromPreset", { name: skill.name, preset: preset.name })
          );
        }
        await Promise.all([app?.refreshManagedSkills(), app?.refreshPresets()]);
      }
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
      await Promise.all([app?.refreshManagedSkills(), app?.refreshPresets()]);
    } finally {
      setTogglingPresetId(null);
    }
  };

  const handleCreatePreset = async (name: string, description?: string, icon?: string) => {
    try {
      if (onCreatePresetAndAdd) {
        await onCreatePresetAndAdd(name, description, icon);
      } else {
        const created = await createPreset(name, description, icon);
        await addSkillToPreset(skill.id, created.id);
        toast.success(
          t("mySkills.detail.createdAndAddedToPreset", {
            name: skill.name,
            preset: created.name,
          })
        );
        await Promise.all([app?.refreshManagedSkills(), app?.refreshPresets()]);
      }
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
      throw error;
    }
  };

  const statusBadge =
    skill.update_status === "source_gone"
      ? t("mySkills.updateStatus.sourceGone")
      : skill.update_status === "source_missing"
        ? t("mySkills.updateStatus.sourceMissing")
        : skill.update_status === "error"
          ? t("mySkills.updateStatus.error")
          : null;
  const canThreeWayMerge =
    skill.customized &&
    skill.has_baseline &&
    (skill.source_type === "git" || skill.source_type === "skillssh");
  const showUpdatePill = skill.update_status === "update_available" && !!canRefresh && !!onRefresh;
  const handleTriggerUpdate = () => {
    if (!onRefresh) return;
    if (canThreeWayMerge) {
      setEditingFile(null);
      setMergeReviewActive(true);
      return;
    }
    if (skill.customized) {
      setUpdateCustomizedOpen(true);
    } else {
      onRefresh();
    }
  };

  const actions = (
    <>
      {statusBadge && (
        <span className={cn(
          "rounded-full px-2 py-0.5 text-[11px] font-medium",
          skill.update_status === "source_gone" ? "bg-surface-active text-muted" : "bg-danger-bg text-danger",
        )}>
          {statusBadge}
        </span>
      )}
      {showUpdatePill && (
        <button
          type="button"
          onClick={handleTriggerUpdate}
          disabled={updating}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-amber-500/12 px-2.5 text-[12px] font-medium text-amber-600 outline-none transition-colors hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-400"
          title={refreshLabel}
        >
          <RotateCcw className={cn("h-3 w-3", updating && "animate-spin")} />
          {t("mySkills.updateActions.update")}
        </button>
      )}
      {menuActions && menuActions.length > 0 && (
        <CardActionMenu label={t("mySkills.moreActions")} actions={menuActions} size="md" />
      )}
    </>
  );

  const handleAddTag = async (raw?: string) => {
    if (!onAddTag) return;
    const value = (raw ?? tagValue).trim();
    if (!value || skill.tags.includes(value)) {
      setTagValue("");
      return;
    }
    if (await onAddTag(value)) {
      setTagEditing(false);
      setTagValue("");
    }
  };

  const customizedBadge = skill.customized ? (
    <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
      {t("mySkills.customizedBadge")}
    </span>
  ) : null;

  const tagsMeta = onAddTag && onRemoveTag ? (
    <SkillTagEditor
      tags={skill.tags}
      allTags={allTags ?? skill.tags}
      editing={tagEditing}
      value={tagValue}
      onValueChange={setTagValue}
      onStartEditing={() => { setTagEditing(true); setTagValue(""); }}
      onStopEditing={() => { setTagEditing(false); setTagValue(""); }}
      onAdd={(tag) => { void handleAddTag(tag); }}
      onRemove={onRemoveTag}
      emptyAddLabel={t("mySkills.tags.addTagShort")}
    />
  ) : skill.tags.length > 0 ? (
    <div className="flex flex-wrap items-center gap-1">
      {skill.tags.map((tag) => (
        <span
          key={tag}
          className="inline-flex items-center rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-secondary"
        >
          {tag}
        </span>
      ))}
    </div>
  ) : null;

  const meta =
    customizedBadge || tagsMeta ? (
      <div className="flex flex-wrap items-center gap-1.5">
        {customizedBadge}
        {tagsMeta}
      </div>
    ) : null;

  const presetList = presets ?? [];

  const aside = (
    <div className="divide-y divide-border-faint">
      <section className="px-5 py-4">
        <h3 className="app-section-title truncate">{t("mySkills.detail.agents")}</h3>
        {toggleItems.length > 0 ? (
          <AgentToggleSection
            className="mt-2"
            items={toggleItems}
            togglingKey={togglingAgent}
            onToggle={(agentKey, enabled) => {
              void handleToggleAgent(agentKey, enabled);
            }}
            showPendingSync={false}
          />
        ) : (
          <p className="mt-1.5 text-[12px] text-muted">{t("mySkills.detail.noAgents")}</p>
        )}
      </section>

      <section className="px-5 py-4">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <h3 className="app-section-title truncate">{t("mySkills.detail.presets")}</h3>
          <button
            type="button"
            onClick={() => setCreatePresetOpen(true)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] font-medium text-accent-light transition-colors hover:bg-surface-hover"
          >
            <Plus className="h-3 w-3" />
            {t("mySkills.detail.newPreset")}
          </button>
        </div>
        {presetList.length > 0 ? (
          <div className="mt-2 space-y-0.5">
            {presetList.map((preset) => {
              const inPreset = skill.preset_ids.includes(preset.id);
              const busy = togglingPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="checkbox"
                  aria-checked={inPreset}
                  disabled={busy}
                  onClick={() => {
                    void handleTogglePreset(preset, !inPreset);
                  }}
                  className="-mx-2 flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-surface-hover disabled:opacity-50"
                >
                  <span
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded-md border transition-colors",
                      inPreset
                        ? "border-accent bg-accent text-white"
                        : "border-border bg-background"
                    )}
                  >
                    {inPreset && <Check className="h-3 w-3" />}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13px] text-secondary" title={preset.name}>
                    {preset.name}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="mt-1.5 text-[12px] text-muted">{t("mySkills.detail.noPresets")}</p>
        )}
      </section>

      <section className="px-5 py-4">
        <SkillProjectsSection
          skill={skill}
          projects={projects}
          onChanged={onProjectsChanged ?? app?.refreshProjects}
        />
      </section>

      <section className="px-5 py-4">
        <h3 className="app-section-title">{t("mySkills.detail.source")}</h3>
        <SourceDetails
          skill={skill}
          locale={i18n.language}
          checking={!!checking}
          updating={!!updating}
          onCheckUpdate={onCheckUpdate}
          onRelinkSource={onRelinkSource}
          onDetachSource={onDetachSource}
        />
      </section>
    </div>
  );

  const tabs: SegmentedTab<ContentTab>[] = [
    { key: "local", label: t("mySkills.docTabs.local") },
    ...(skill.customized
      ? [{ key: "local_diff" as const, label: t("mySkills.docTabs.myChanges") }]
      : []),
    ...(hasWorkspaceDiff
      ? [
          { key: "workspace_local" as const, label: t("mySkills.docTabs.agentCopy") },
          { key: "workspace_diff" as const, label: t("mySkills.docTabs.localDiff") },
        ]
      : []),
    ...(supportsSourceDiff
      ? [
          { key: "diff" as const, label: t("mySkills.docTabs.diff") },
          { key: "source" as const, label: t("mySkills.docTabs.source") },
        ]
      : []),
    { key: "files", label: t("mySkills.docTabs.files") },
  ];

  const activeToolbarFilePath =
    contentTab === "local" && activeDoc
      ? activeDoc.filename
      : contentTab === "files" && openFilePath && openFileListed
        ? openFilePath
        : null;

  const loadingPaper = <DetailEmptyPaper loading text={t("common.loading")} />;
  const unavailablePaper = <DetailEmptyPaper icon={CloudOff} text={t("mySkills.sourceDiffUnavailable")} />;

  // Documents sit on a white paper; the diff and the file list are panels of
  // their own and stay on the grey background.
  let body: ReactNode;
  if (contentTab === "local_diff") {
    body = (
      <SkillLocalDiffEditor
        skill={skill}
        onSkillUpdated={() => app?.refreshManagedSkills()}
      />
    );
  } else if (contentTab === "workspace_local") {
    body = activeWorkspaceLocalDoc ? (
      <DetailPaper>
        <SkillMarkdown content={activeWorkspaceLocalDoc.content} />
      </DetailPaper>
    ) : workspaceLocalFailed ? (
      <DetailEmptyPaper icon={FileQuestion} text={t("common.documentMissing")} />
    ) : (
      loadingPaper
    );
  } else if (contentTab === "workspace_diff") {
    body =
      activeWorkspaceLocalDoc && activeDoc ? (
        <DocumentDiffViewer
          original={activeWorkspaceLocalDoc.content}
          updated={activeDoc.content}
        />
      ) : workspaceLocalFailed || (!loading && !activeDoc) ? (
        unavailablePaper
      ) : (
        loadingPaper
      );
  } else if (contentTab === "diff") {
    body = activeSourceDiff
      ? <SkillSourceDiffViewer entries={activeSourceDiff.entries} truncated={activeSourceDiff.truncated} />
      : sourceDiffFailed ? unavailablePaper : loadingPaper;
  } else if (contentTab === "source") {
    body = activeSourceDoc
      ? <DetailPaper><SkillMarkdown content={activeSourceDoc.content} /></DetailPaper>
      : sourceFailed ? unavailablePaper : loadingPaper;
  } else if (contentTab === "files") {
    body = (
      <SkillFilesView
        files={files}
        filesFailed={filesFailed}
        openFilePath={openFilePath}
        openFileListed={openFileListed}
        fileContent={fileResult?.path === openFilePath ? fileResult.content : null}
        fileFailed={fileResult?.path === openFilePath && fileResult.content === null}
        newFileOpen={newFileOpen}
        newFilePath={newFilePath}
        creatingFile={creatingFile}
        onNewFileOpenChange={(open) => {
          setNewFileOpen(open);
          if (!open) setNewFilePath("");
        }}
        onNewFilePathChange={setNewFilePath}
        onCreateFile={() => { void handleCreateFile(); }}
        onOpen={setOpenFilePath}
        onEditFile={(path) => { void openEditorForPath(path); }}
        onRequestDeleteFile={(path) => setFileToDelete(path)}
        onRelativeLink={openRelativeLink}
      />
    );
  } else if (loading) {
    body = loadingPaper;
  } else {
    body = activeDoc ? (
      <DetailPaper>
        <SkillMarkdown content={activeDoc.content} onRelativeLink={openRelativeLink(activeDoc.filename)} />
      </DetailPaper>
    ) : (
      <DetailEmptyPaper icon={FileQuestion} text={t("common.documentMissing")} />
    );
  }

  const sourceType = sourceTypeLabel(skill.source_type);
  const sourceShort = shortSourceRef(skill.source_ref);

  const workspaceStatusMeta = hasWorkspaceDiff && workspaceLocalContext
    ? getLocalStatusMeta(t, workspaceLocalContext.localSkill.sync_status)
    : null;
  const canPullWorkspace = Boolean(
    hasWorkspaceDiff &&
      workspaceLocalContext &&
      (workspaceLocalContext.localSkill.sync_status === "center_newer" ||
        workspaceLocalContext.localSkill.sync_status === "diverged") &&
      workspaceLocalContext.onPullFromLibrary
  );
  const canUploadWorkspace = Boolean(
    hasWorkspaceDiff && workspaceLocalContext && workspaceLocalContext.onUploadToLibrary
  );

  return (
    <>
      <DetailSheet
        open={true}
        title={skill.name}
        icon={sourceIcon(skill.source_type, "h-[18px] w-[18px]")}
        subtitle={sourceShort ? `${sourceType} · ${sourceShort}` : sourceType}
        description={skill.description}
        meta={meta}
        actions={actions}
        aside={editingFile || mergeReviewActive ? undefined : aside}
        fullWidth={Boolean(editingFile) || mergeReviewActive || contentTab === "local_diff"}
        closeDisabled={mergeReviewApplying}
        onClose={handleCloseSheet}
      >
        {mergeReviewActive ? (
          <SkillMergeReview
            skill={skill}
            onClose={() => {
              setMergeReviewApplying(false);
              setMergeReviewActive(false);
              onMergeReviewClosed?.();
            }}
            onApplyingChange={setMergeReviewApplying}
            onApplied={async () => {
              setMergeReviewApplying(false);
              setMergeReviewActive(false);
              onMergeReviewClosed?.();
              await app?.refreshManagedSkills();
            }}
          />
        ) : editingFile ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <FilePath path={editingFile.relativePath} />
                {isEditDirty && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                    {t("mySkills.editor.unsaved")}
                  </span>
                )}
                {frontmatterWarning && (
                  <span
                    title={frontmatterWarning}
                    className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    {t("mySkills.editor.frontmatterWarning")}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {editingFile.editable && isMarkdownFile(editingFile.relativePath) && (
                  <div className="app-segmented">
                    <button
                      type="button"
                      onClick={() => setEditViewMode("source")}
                      className={cn(
                        "app-segmented-button inline-flex items-center gap-1.5 py-1 text-[12px]",
                        editViewMode === "source" && "app-segmented-button-active"
                      )}
                    >
                      <FileCode2 className="h-3.5 w-3.5" />
                      {t("mySkills.editor.sourceOnly")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDebouncedPreview(editingFile.draft);
                        setEditViewMode("split");
                      }}
                      className={cn(
                        "app-segmented-button inline-flex items-center gap-1.5 py-1 text-[12px]",
                        editViewMode === "split" && "app-segmented-button-active"
                      )}
                    >
                      <Columns2 className="h-3.5 w-3.5" />
                      {t("mySkills.editor.splitPreview")}
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => { void handleOpenExternally(editingFile.relativePath); }}
                  className="app-button-secondary h-7 gap-1.5 px-2.5 py-0 text-[12px]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {t("mySkills.editor.openExternally")}
                </button>
                {editingFile.editable && (
                  <button
                    type="button"
                    onClick={() => { void handleSaveEdit(false); }}
                    disabled={!isEditDirty || savingEdit}
                    className="app-button-primary h-7 gap-1.5 px-2.5 py-0 text-[12px]"
                  >
                    {savingEdit ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    {t("mySkills.editor.save")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => runWithDirtyGuard(() => setEditingFile(null))}
                  className="app-button-secondary h-7 gap-1.5 px-2.5 py-0 text-[12px]"
                >
                  {t("mySkills.editor.exitEdit")}
                </button>
              </div>
            </div>

            {externalConflict && (
              <div
                data-testid="external-conflict-banner"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[12px] text-amber-700 dark:text-amber-300"
              >
                <span className="flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {t("mySkills.editor.externalModified")}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleReloadFromDisk}
                    className="app-button-secondary h-7 px-2.5 py-0 text-[12px]"
                  >
                    {t("mySkills.editor.reloadFromDisk")}
                  </button>
                  <button
                    type="button"
                    onClick={() => { void handleSaveEdit(true); }}
                    className="app-button-primary h-7 px-2.5 py-0 text-[12px]"
                  >
                    {t("mySkills.editor.overwriteDisk")}
                  </button>
                </div>
              </div>
            )}

            {frontmatterWarning && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[12px] text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{frontmatterWarning}</span>
              </div>
            )}

            {!editingFile.editable ? (
              <DetailPaper>
                <DetailEmptyState
                  icon={editingFile.reason === "too_large" ? FileWarning : Binary}
                  text={
                    editingFile.reason === "too_large"
                      ? t("mySkills.editor.fileTooLarge")
                      : t("mySkills.detail.fileBinary")
                  }
                />
                <div className="flex justify-center pb-6">
                  <button
                    type="button"
                    onClick={() => { void handleOpenExternally(editingFile.relativePath); }}
                    className="app-button-secondary h-8 gap-1.5 px-3 py-0 text-[12px]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {t("mySkills.editor.openExternally")}
                  </button>
                </div>
              </DetailPaper>
            ) : editViewMode === "split" && isMarkdownFile(editingFile.relativePath) ? (
              <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-2">
                <SkillCodeEditor
                  value={editingFile.draft}
                  filePath={editingFile.relativePath}
                  onChange={(next) =>
                    setEditingFile((prev) => (prev ? { ...prev, draft: next } : null))
                  }
                  onSave={() => { void handleSaveEdit(false); }}
                />
                <div className="min-h-[320px] overflow-y-auto rounded-xl border border-border-subtle bg-surface px-6 py-5">
                  <SkillMarkdown content={debouncedPreview} />
                </div>
              </div>
            ) : (
              <SkillCodeEditor
                value={editingFile.draft}
                filePath={editingFile.relativePath}
                onChange={(next) =>
                  setEditingFile((prev) => (prev ? { ...prev, draft: next } : null))
                }
                onSave={() => { void handleSaveEdit(false); }}
              />
            )}
          </div>
        ) : (
          <>
            {hasWorkspaceDiff && workspaceLocalContext && workspaceStatusMeta && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      "inline-flex shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                      workspaceStatusMeta.className
                    )}
                  >
                    {workspaceStatusMeta.label}
                  </span>
                  <span className="truncate text-[12px] text-muted">
                    {workspaceLocalContext.agentDisplayName} ·{" "}
                    <span className="font-mono text-secondary">
                      {workspaceLocalContext.localSkill.relative_path}
                    </span>
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {canPullWorkspace && (
                    <button
                      type="button"
                      onClick={workspaceLocalContext.onPullFromLibrary}
                      disabled={workspaceLocalContext.pulling || workspaceLocalContext.uploading}
                      className="app-button-secondary h-7 gap-1.5 px-2.5 py-0 text-[12px]"
                    >
                      {workspaceLocalContext.pulling ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Download className="h-3 w-3" />
                      )}
                      {t("globalWorkspace.localSkills.pull")}
                    </button>
                  )}
                  {canUploadWorkspace && (
                    <button
                      type="button"
                      onClick={workspaceLocalContext.onUploadToLibrary}
                      disabled={workspaceLocalContext.pulling || workspaceLocalContext.uploading}
                      className="app-button-secondary h-7 gap-1.5 px-2.5 py-0 text-[12px]"
                    >
                      {workspaceLocalContext.uploading ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Upload className="h-3 w-3" />
                      )}
                      {t("globalWorkspace.localSkills.upload")}
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <SegmentedTabs tabs={tabs} value={contentTab} onChange={setContentTab} />
              {activeToolbarFilePath && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => { void openEditorForPath(activeToolbarFilePath); }}
                    className="app-button-secondary h-8 gap-1.5 px-2.5 py-0 text-[12px]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {t("mySkills.editor.edit")}
                  </button>
                  <button
                    type="button"
                    onClick={() => { void handleOpenExternally(activeToolbarFilePath); }}
                    className="app-button-secondary h-8 gap-1.5 px-2.5 py-0 text-[12px]"
                    title={t("mySkills.editor.openExternally")}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {t("mySkills.editor.openExternally")}
                  </button>
                </div>
              )}
            </div>
            {body}
          </>
        )}
      </DetailSheet>
      <CreatePresetDialog
        open={createPresetOpen}
        subtitle={t("mySkills.detail.createPresetSubtitle", { name: skill.name })}
        onClose={() => setCreatePresetOpen(false)}
        onCreate={handleCreatePreset}
      />
      <ConfirmDialog
        open={discardAction !== null}
        tone="warning"
        title={t("mySkills.editor.discardTitle")}
        message={t("mySkills.editor.discardMessage")}
        confirmLabel={t("mySkills.editor.discardConfirm")}
        onClose={() => setDiscardAction(null)}
        onConfirm={async () => {
          const action = discardAction;
          setDiscardAction(null);
          setEditingFile(null);
          action?.();
        }}
      />
      <ConfirmDialog
        open={fileToDelete !== null}
        title={t("mySkills.detail.deleteFileTitle")}
        message={t("mySkills.detail.deleteFileConfirm", { path: fileToDelete ?? "" })}
        onClose={() => setFileToDelete(null)}
        onConfirm={handleDeleteFile}
      />
      <ConfirmDialog
        open={updateCustomizedOpen}
        tone="warning"
        title={t("mySkills.updateActions.customizedUpdateTitle")}
        message={t("mySkills.updateActions.customizedUpdateMessage", { name: skill.name })}
        confirmLabel={t("mySkills.updateActions.customizedUpdateConfirm")}
        secondaryAction={{
          label: t("mySkills.updateActions.viewMyChanges"),
          onClick: () => {
            setUpdateCustomizedOpen(false);
            setContentTab("local_diff");
          },
        }}
        onClose={() => setUpdateCustomizedOpen(false)}
        onConfirm={async () => {
          onRefresh?.();
        }}
      />
    </>
  );
}

function sourceIcon(type: string, className = "h-3.5 w-3.5") {
  const Icon = type === "git" || type === "skillssh"
    ? Github
    : type === "local" || type === "import"
      ? HardDrive
      : Globe;
  return <Icon className={cn("shrink-0", className)} />;
}

function sourceTypeLabel(type: string) {
  return type === "skillssh" ? "skills.sh" : type;
}

/** `owner/repo` for a web address, a `~`-shortened path otherwise. */
function shortSourceRef(ref: string | null): string | null {
  if (!ref) return null;
  if (/^https?:\/\//i.test(ref)) {
    try {
      const parts = new URL(ref).pathname.split("/").filter(Boolean);
      if (parts.length >= 2) return `${parts[0]}/${parts[1].replace(/\.git$/, "")}`;
      return new URL(ref).host;
    } catch {
      return ref;
    }
  }
  return compactHomePath(ref);
}

function formatRelativeTime(ms: number, locale: string): string {
  const seconds = Math.round((ms - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (abs < 60) return rtf.format(seconds, "second");
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(seconds / 86400), "day");
  if (abs < 86400 * 365) return rtf.format(Math.round(seconds / (86400 * 30)), "month");
  return rtf.format(Math.round(seconds / (86400 * 365)), "year");
}

function SourceDetails({
  skill,
  locale,
  checking,
  updating,
  onCheckUpdate,
  onRelinkSource,
  onDetachSource,
}: {
  skill: ManagedSkill;
  locale: string;
  checking: boolean;
  updating: boolean;
  onCheckUpdate?: () => void;
  onRelinkSource?: () => void;
  onDetachSource?: () => void;
}) {
  const { t } = useTranslation();
  const ref = skill.source_ref;
  const isUrl = !!ref && /^https?:\/\//i.test(ref);
  const revision = skill.source_revision;
  const newRevision =
    skill.update_status === "update_available"
    && skill.remote_revision
    && skill.remote_revision !== revision
      ? skill.remote_revision
      : null;
  const missingLocalSource =
    skill.update_status === "source_missing"
    && (skill.source_type === "local" || skill.source_type === "import");

  const openSource = (url: string) => {
    openUrl(url).catch((error: unknown) => {
      toast.error(getErrorMessage(error, t("common.error")));
    });
  };

  // Label left, value right-aligned and truncated with the full value in its
  // title. Only branch, subpath and revision are code, so only they are mono.
  // The source type is in the header's summary line, so it is not repeated here.
  const rows: { label: string; value: ReactNode; title?: string; mono?: boolean }[] = [];
  if (ref) {
    rows.push({
      label: t("mySkills.detail.location"),
      title: ref,
      value: isUrl ? (
        <button
          type="button"
          onClick={() => openSource(ref)}
          className="inline-flex max-w-full items-center gap-0.5 text-accent-light hover:underline"
        >
          <span className="truncate">{shortSourceRef(ref)}</span>
          <ArrowUpRight className="h-3 w-3 shrink-0" />
        </button>
      ) : (
        compactHomePath(ref)
      ),
    });
  }
  if (skill.source_branch) {
    rows.push({ label: t("mySkills.sourceBranch"), value: skill.source_branch, title: skill.source_branch, mono: true });
  }
  if (skill.source_subpath) {
    rows.push({ label: t("mySkills.sourceSubpath"), value: skill.source_subpath, title: skill.source_subpath, mono: true });
  }
  if (revision) {
    rows.push({
      label: t("mySkills.sourceRevision"),
      title: newRevision ? `${revision} → ${newRevision}` : revision,
      mono: true,
      value: newRevision ? (
        <>
          {revision.slice(0, 7)} →{" "}
          <span className="text-amber-600 dark:text-amber-400">{newRevision.slice(0, 7)}</span>
        </>
      ) : (
        revision.slice(0, 7)
      ),
    });
  }
  const checkedText = skill.last_checked_at
    ? formatRelativeTime(skill.last_checked_at, locale)
    : t("mySkills.detail.neverChecked");
  rows.push({ label: t("mySkills.detail.lastCheckedLabel"), value: checkedText, title: checkedText });

  const copyPath = async () => {
    try {
      await clipboardWriteText(skill.central_path);
      toast.success(t("mySkills.detail.pathCopied"));
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    }
  };

  const revealPath = () => {
    revealSkillFolder(skill.id).catch((error: unknown) => {
      toast.error(getErrorMessage(error, t("common.error")));
    });
  };

  const iconButton =
    "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors outline-none hover:bg-surface-active hover:text-secondary";

  return (
    <div className="mt-2.5 space-y-3 text-[12px]">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <dt className="whitespace-nowrap text-muted">{row.label}</dt>
            <dd
              className={cn("min-w-0 truncate text-right text-secondary", row.mono && "font-mono tabular-nums")}
              title={row.title}
            >
              {row.value}
            </dd>
          </div>
        ))}
      </dl>

      {skill.last_check_error && (
        <p className="line-clamp-3 break-words text-danger" title={skill.last_check_error}>
          {skill.last_check_error}
        </p>
      )}

      {onCheckUpdate && (
        <button
          type="button"
          onClick={onCheckUpdate}
          disabled={checking}
          className="app-button-secondary h-7 w-full gap-1.5 px-2.5 py-0 text-[12px]"
        >
          <RefreshCw className={cn("h-3 w-3", checking && "animate-spin")} />
          {t("mySkills.updateActions.check")}
        </button>
      )}

      {missingLocalSource && (onRelinkSource || onDetachSource) && (
        <div className="flex gap-2">
          {onRelinkSource && (
            <button
              type="button"
              onClick={onRelinkSource}
              disabled={updating}
              className="app-button-secondary h-7 flex-1 px-2.5 py-0 text-[12px]"
            >
              {t("mySkills.updateActions.relink")}
            </button>
          )}
          {onDetachSource && (
            <button
              type="button"
              onClick={onDetachSource}
              disabled={updating}
              className="app-button-secondary h-7 flex-1 px-2.5 py-0 text-[12px]"
            >
              {t("mySkills.updateActions.detachSource")}
            </button>
          )}
        </div>
      )}

      <div className="flex min-w-0 items-center gap-1 rounded-lg bg-bg-secondary py-1.5 pr-1.5 pl-2.5">
        <span className="min-w-0 flex-1 truncate font-mono text-muted" title={skill.central_path}>
          {compactHomePath(skill.central_path)}
        </span>
        <button
          type="button"
          onClick={() => void copyPath()}
          className={iconButton}
          title={t("mySkills.detail.copyPath")}
          aria-label={t("mySkills.detail.copyPath")}
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={revealPath}
          className={iconButton}
          title={t("mySkills.detail.revealFolder")}
          aria-label={t("mySkills.detail.revealFolder")}
        >
          <FolderOpen className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function SkillFilesView({
  files,
  filesFailed,
  openFilePath,
  openFileListed,
  fileContent,
  fileFailed,
  newFileOpen,
  newFilePath,
  creatingFile,
  onNewFileOpenChange,
  onNewFilePathChange,
  onCreateFile,
  onOpen,
  onEditFile,
  onRequestDeleteFile,
  onRelativeLink,
}: {
  files: SkillFile[] | null;
  filesFailed: boolean;
  openFilePath: string | null;
  openFileListed: boolean;
  fileContent: SkillFileContent | null;
  fileFailed: boolean;
  newFileOpen: boolean;
  newFilePath: string;
  creatingFile: boolean;
  onNewFileOpenChange: (open: boolean) => void;
  onNewFilePathChange: (value: string) => void;
  onCreateFile: () => void;
  onOpen: (path: string | null) => void;
  onEditFile: (path: string) => void;
  onRequestDeleteFile: (path: string) => void;
  /** Builds the link handler for a document at the given skill-relative path. */
  onRelativeLink: (fromFile: string) => (path: string) => void;
}) {
  const { t } = useTranslation();

  if (filesFailed) return <DetailEmptyPaper icon={CloudOff} text={t("mySkills.detail.filesUnavailable")} />;
  if (!files) return <DetailEmptyPaper loading text={t("common.loading")} />;

  if (openFilePath !== null) {
    let content: ReactNode;
    if (!openFileListed) {
      content = <DetailEmptyState icon={FileX} text={t("mySkills.detail.fileNotFound")} />;
    } else if (fileFailed) {
      content = <DetailEmptyState icon={CloudOff} text={t("mySkills.detail.filesUnavailable")} />;
    } else if (!fileContent) {
      content = <DetailEmptyState loading text={t("common.loading")} />;
    } else if (fileContent.content_kind === "binary") {
      content = <DetailEmptyState icon={Binary} text={t("mySkills.detail.fileBinary")} />;
    } else if (fileContent.content_kind === "too_large") {
      content = <DetailEmptyState icon={FileWarning} text={t("mySkills.detail.fileTooLarge")} />;
    } else if (/\.(md|markdown)$/i.test(openFilePath)) {
      content = <SkillMarkdown content={fileContent.text ?? ""} onRelativeLink={onRelativeLink(openFilePath)} />;
    } else {
      content = (
        <pre className="overflow-x-auto font-mono text-[12px] leading-5 text-secondary">{fileContent.text}</pre>
      );
    }
    return (
      <DetailPaper className="p-0">
        <div className="flex min-w-0 items-center gap-2 border-b border-border-faint px-3 py-2">
          <button
            type="button"
            onClick={() => onOpen(null)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors outline-none hover:bg-surface-hover hover:text-secondary"
            title={t("mySkills.detail.backToFiles")}
            aria-label={t("mySkills.detail.backToFiles")}
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <FilePath path={openFilePath} />
        </div>
        <div className="px-8 py-7">{content}</div>
      </DetailPaper>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!newFileOpen ? (
          <button
            type="button"
            onClick={() => onNewFileOpenChange(true)}
            className="app-button-secondary h-8 gap-1.5 px-3 py-0 text-[12px]"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("mySkills.detail.newFile")}
          </button>
        ) : (
          <form
            className="flex w-full items-center gap-2 rounded-xl border border-border-subtle bg-surface p-2"
            onSubmit={(e) => {
              e.preventDefault();
              onCreateFile();
            }}
          >
            <input
              type="text"
              value={newFilePath}
              onChange={(e) => onNewFilePathChange(e.target.value)}
              placeholder={t("mySkills.detail.newFilePlaceholder")}
              className="app-input h-8 flex-1 font-mono text-[12px]"
              autoFocus
            />
            <button
              type="submit"
              disabled={!newFilePath.trim() || creatingFile}
              className="app-button-primary h-8 px-3 py-0 text-[12px]"
            >
              {creatingFile ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("common.create")}
            </button>
            <button
              type="button"
              onClick={() => onNewFileOpenChange(false)}
              className="app-button-secondary h-8 px-2.5 py-0 text-[12px]"
            >
              {t("common.cancel")}
            </button>
          </form>
        )}
      </div>

      {files.length === 0 ? (
        <DetailEmptyPaper icon={FileQuestion} text={t("mySkills.detail.noFiles")} />
      ) : (
        <div className="app-panel divide-y divide-border-faint shadow-card">
          {files.map((file) => {
            const protectedRootMarker = isRootSkillMarkerPath(file.relative_path);
            return (
              <div
                key={file.relative_path}
                className="group flex w-full min-w-0 items-center gap-2.5 px-3.5 py-2 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-surface-hover"
              >
                <button
                  type="button"
                  onClick={() => onOpen(file.relative_path)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none"
                >
                  {file.executable ? (
                    <SquareTerminal className="h-3.5 w-3.5 shrink-0 text-muted" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
                  )}
                  <FilePath path={file.relative_path} />
                </button>
                {file.executable && (
                  <span
                    className="shrink-0 rounded-full bg-surface-hover px-1.5 py-0.5 text-[11px] font-medium text-muted"
                    title={t("mySkills.detail.executableHint")}
                  >
                    {t("mySkills.detail.executable")}
                  </span>
                )}
                <span className="shrink-0 text-[12px] text-muted tabular-nums">{formatSize(file.size)}</span>
                <button
                  type="button"
                  onClick={() => onEditFile(file.relative_path)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-active hover:text-secondary"
                  title={t("mySkills.editor.edit")}
                  aria-label={`${t("mySkills.editor.edit")} ${file.relative_path}`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                {!protectedRootMarker && (
                  <button
                    type="button"
                    onClick={() => onRequestDeleteFile(file.relative_path)}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-bg hover:text-danger"
                    title={t("common.delete")}
                    aria-label={`${t("common.delete")} ${file.relative_path}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A skill-relative path as one truncating mono string: folder muted, file name brighter. */
function FilePath({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  return (
    <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={path}>
      {slash >= 0 && <span className="text-muted">{path.slice(0, slash + 1)}</span>}
      <span className="text-secondary">{path.slice(slash + 1)}</span>
    </span>
  );
}
