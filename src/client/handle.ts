/**
 * Handle storage for the Browser_Client (Requirement 11).
 *
 * The Handle is remembered in browser local storage under `HANDLE_STORAGE_KEY`.
 * Storage is resolved lazily and injected, so this module can be imported from Node
 * (no browser global is read at import time) and so a test can supply a fake.
 *
 * Storage can be missing or throw (private mode, blocked cookies, quota). Every storage
 * call is guarded: the Handle then lives in memory for the page's lifetime and the app
 * keeps working.
 */

/** Key under which the Handle is stored. */
export const HANDLE_STORAGE_KEY = 'ghost-line.handle';

/** The slice of `Storage` the Handle store uses. */
export interface HandleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Returns the storage to use, or null when none is available. May throw; callers guard it. */
export type StorageResolver = () => HandleStorage | null;

/** Resolves `localStorage` when the runtime has one. Reading it can throw a SecurityError. */
export const browserStorage: StorageResolver = () => {
  const candidate = (globalThis as { localStorage?: HandleStorage }).localStorage;
  return candidate ?? null;
};

export interface HandleStore {
  /** The current Handle, trimmed. Empty string when none has been entered. */
  get(): string;
  /** Records a Handle typed by the person: keeps it in memory and stores it (Requirements 11.1, 11.4). */
  set(raw: string): void;
  /** True when the current Handle is empty after trimming (Requirement 11.3). */
  isEmpty(): boolean;
}

/**
 * Creates the Handle store and loads the stored Handle, if any (Requirement 11.2).
 * The Handle is kept trimmed. An empty Handle removes the stored value, so a person who
 * cleared the field does not get the old Handle back on the next load.
 */
export function createHandleStore(resolveStorage: StorageResolver = browserStorage): HandleStore {
  const withStorage = <T>(use: (storage: HandleStorage) => T): T | undefined => {
    try {
      const storage = resolveStorage();
      return storage === null ? undefined : use(storage);
    } catch {
      return undefined; // storage unavailable: keep the in-memory Handle
    }
  };

  const stored = withStorage((storage) => storage.getItem(HANDLE_STORAGE_KEY));
  let current = typeof stored === 'string' ? stored.trim() : '';

  return {
    get: () => current,
    set(raw: string): void {
      current = raw.trim();
      withStorage((storage) => {
        if (current === '') storage.removeItem(HANDLE_STORAGE_KEY);
        else storage.setItem(HANDLE_STORAGE_KEY, current);
      });
    },
    isEmpty: () => current === '',
  };
}

/** The slice of an `<input>` the Handle field binding uses. */
export interface HandleFieldLike {
  value: string;
  addEventListener(type: 'input' | 'change', listener: () => void): void;
}

/**
 * Fills the Handle field from the store and keeps the store in step with what is typed.
 * `onChange` runs after each change, once the store holds the new Handle, so the caller can
 * update its controls. Returns nothing; the store is the source of the current Handle.
 */
export function bindHandleField(field: HandleFieldLike, store: HandleStore, onChange: () => void): void {
  if (!store.isEmpty()) field.value = store.get();
  const changed = (): void => {
    store.set(field.value);
    onChange();
  };
  field.addEventListener('input', changed);
  field.addEventListener('change', changed);
}
