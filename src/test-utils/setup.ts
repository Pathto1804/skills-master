function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
}

function hasWorkingStorage(storage: Storage | undefined): storage is Storage {
  return (
    typeof storage !== "undefined" &&
    storage !== null &&
    typeof storage.getItem === "function" &&
    typeof storage.setItem === "function" &&
    typeof storage.clear === "function"
  );
}

// Node 25+ exposes an experimental global `localStorage` that resolves to
// `undefined` without `--localstorage-file`, breaking jsdom tests that access
// `localStorage` directly. Provide an in-memory fallback when missing.
const globalTarget = globalThis as typeof globalThis & { localStorage?: Storage };
const winTarget =
  typeof window !== "undefined" ? (window as Window & { localStorage?: Storage }) : null;

const workingGlobal = hasWorkingStorage(globalTarget.localStorage);
const workingWindow = winTarget ? hasWorkingStorage(winTarget.localStorage) : false;

if (!workingGlobal || (winTarget && !workingWindow)) {
  const storage =
    (workingWindow && winTarget ? winTarget.localStorage : undefined) ??
    (workingGlobal ? globalTarget.localStorage : undefined) ??
    createMemoryStorage();

  if (!workingGlobal) {
    Object.defineProperty(globalTarget, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
  }
  if (winTarget && !workingWindow) {
    Object.defineProperty(winTarget, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
  }
}
