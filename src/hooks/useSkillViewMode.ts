import { useCallback, useEffect, useState } from "react";

export type SkillViewMode = "grid" | "list";
export type SkillGroupBy = "none" | "source" | "tag";

/**
 * My Skills view preferences, kept under one key so adding a preference does
 * not add a second storage entry to keep in sync.
 *
 * Reads legacy bare strings (`"grid"` / `"list"`) and legacy `{ groupBySource: true }`
 * objects so an existing installation keeps its view mode and source grouping.
 */
interface ViewPreference {
  viewMode: SkillViewMode;
  groupBy: SkillGroupBy;
}

interface StoredPreference {
  viewMode?: SkillViewMode;
  groupBy?: SkillGroupBy;
  groupBySource?: boolean;
}

const STORAGE_KEY = "skills-master.skillViewMode";

const DEFAULT_PREFERENCE: ViewPreference = { viewMode: "grid", groupBy: "none" };

function normalizeGroupBy(parsed: StoredPreference): SkillGroupBy {
  if (parsed.groupBy === "none" || parsed.groupBy === "source" || parsed.groupBy === "tag") {
    return parsed.groupBy;
  }
  return parsed.groupBySource === true ? "source" : "none";
}

function readPreference(): ViewPreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "grid" || stored === "list") {
      return { viewMode: stored, groupBy: "none" };
    }
    if (stored) {
      const parsed = JSON.parse(stored) as StoredPreference;
      return {
        viewMode: parsed.viewMode === "list" ? "list" : "grid",
        groupBy: normalizeGroupBy(parsed),
      };
    }
  } catch {
    // Keep the view usable when browser storage is unavailable or holds junk.
  }
  return DEFAULT_PREFERENCE;
}

export function useSkillViewMode() {
  const [preference, setPreference] = useState<ViewPreference>(readPreference);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(preference));
    } catch {
      // The selection still works for the current page.
    }
  }, [preference]);

  const setViewMode = useCallback((next: SkillViewMode) => {
    setPreference((prev) => ({ ...prev, viewMode: next }));
  }, []);

  const setGroupBy = useCallback((next: SkillGroupBy) => {
    setPreference((prev) => ({ ...prev, groupBy: next }));
  }, []);

  return [preference.viewMode, setViewMode, preference.groupBy, setGroupBy] as const;
}
