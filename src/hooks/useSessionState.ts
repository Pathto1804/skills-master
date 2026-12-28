import { useCallback, useState, useSyncExternalStore, type SetStateAction } from "react";

const kept = new Map<string, unknown>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Under which the skill page keeps its search and filters. A notice that sends
 *  the user to the library forgets those, or they could hide the very skills it
 *  is about. */
export const filtersOf = (presetId = "") => `filters:${presetId}:`;
export const LIBRARY_FILTERS = filtersOf("library");

/** `useState` whose value outlives the page, until the app quits. */
export function useSessionState<T>(key: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  // One object for as long as the page is open, as `initial` is new each time.
  const [first] = useState(initial);
  const read = useCallback(() => (kept.has(key) ? (kept.get(key) as T) : first), [key, first]);
  const value = useSyncExternalStore(subscribe, read);
  const setValue = useCallback((next: SetStateAction<T>) => {
    const resolved = typeof next === "function" ? (next as (current: T) => T)(read()) : next;
    if (Object.is(resolved, read())) return;
    kept.set(key, resolved);
    changed();
  }, [key, read]);
  return [value, setValue];
}

/** Forget every value whose key starts with `prefix`, also on an open page. */
export function forgetSessionState(prefix: string) {
  for (const key of [...kept.keys()]) if (key.startsWith(prefix)) kept.delete(key);
  changed();
}
