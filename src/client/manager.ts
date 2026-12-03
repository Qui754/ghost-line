import { handleKey } from '../shared/validation.js';

/** The slice of `fetch` the Manager lookup uses, so a test can inject one. */
export type ManagerFetch = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * Asks the server which Handle is the Manager (`GET /api/manager`).
 *
 * Returns the Manager_Handle, or `null` when no Manager is configured. A failed request,
 * a non-OK reply or an unexpected body also gives `null`, so the page then shows no
 * ASSIGN control (Requirements 26.2, 26.5).
 */
export async function fetchManager(fetchFn?: ManagerFetch): Promise<string | null> {
  try {
    const doFetch: ManagerFetch = fetchFn ?? ((url) => fetch(url));
    const response = await doFetch('/api/manager');
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null) return null;
    const manager = (body as { manager?: unknown }).manager;
    if (typeof manager !== 'string' || manager.trim() === '') return null;
    return manager;
  } catch {
    return null;
  }
}

/**
 * True when `currentHandle` is the Manager: a Manager is configured, the Handle is not empty
 * after trimming, and the two have the same Handle_Key (Requirements 26.5, 26.6).
 */
export function isManager(currentHandle: string, manager: string | null): boolean {
  if (manager === null) return false;
  if (currentHandle.trim() === '') return false;
  return handleKey(currentHandle) === handleKey(manager);
}
