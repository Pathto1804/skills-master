import type { ToolInfo } from "./tauri";

/** Display names of other installed agents that read any of `agentKeys`' folders. */
export function alsoReadBy(agentKeys: string[], tools: ToolInfo[]): string[] {
  const byKey = new Map(tools.map((tool) => [tool.key, tool]));
  const readers = new Set<string>();
  for (const key of agentKeys) {
    for (const readerKey of byKey.get(key)?.read_by ?? []) {
      if (!agentKeys.includes(readerKey)) {
        readers.add(byKey.get(readerKey)?.display_name ?? readerKey);
      }
    }
  }
  return Array.from(readers);
}
