export type BatchImportMode = "git" | "local";

export function suggestSourceLabelAndTags(
  mode: BatchImportMode,
  sourceRef: string
): { suggestedName: string; suggestedTags: string[] } {
  const trimmed = sourceRef.trim().replace(/[?#].*$/, "");
  if (!trimmed) return { suggestedName: "", suggestedTags: [] };

  if (mode === "local") {
    const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
    const dirName = normalized.split("/").filter(Boolean).pop() || "";
    return {
      suggestedName: dirName,
      suggestedTags: dirName ? [dirName] : [],
    };
  }

  const cleaned = trimmed.replace(/\.git$/i, "");
  const treeSplit = cleaned.split(/\/tree\/|\/blob\//)[0];
  const scpMatch = treeSplit.match(/^[^@/\s]+@[^:/\s]+:(.+)$/);
  const pathPart = scpMatch
    ? scpMatch[1]
    : treeSplit.replace(/^(?:https?|ssh|git):\/\/[^/]+\//, "");
  const segments = pathPart.split("/").filter(Boolean);
  if (segments.length >= 2) {
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, "");
    const tags = Array.from(new Set([repo, owner].filter(Boolean)));
    return { suggestedName: repo, suggestedTags: tags };
  }
  const last = segments[segments.length - 1] || "";
  return {
    suggestedName: last,
    suggestedTags: last ? [last] : [],
  };
}
