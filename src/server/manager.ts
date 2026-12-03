import { handleKey, validateHandle } from '../shared/validation.js';

/** The Manager named in the server configuration. Created once at startup and never changed. */
export interface ManagerConfig {
  /** Manager_Handle: trimmed and whitespace-collapsed, with the configured letter case. */
  handle: string;
  /** handleKey(handle). A submitting Handle is the Manager when its Handle_Key equals this. */
  key: string;
}

export type ManagerConfigResult =
  | { ok: true; manager: ManagerConfig | null }
  | { ok: false; error: string };

/** Name of the environment variable that holds the Manager_Handle. */
export const MANAGER_ENV_VAR = 'GHOST_LINE_MANAGER';

/**
 * Reads the Manager from `GHOST_LINE_MANAGER` (Requirement 21).
 *
 * - Unset: no Manager, ASSIGN disabled (21.3).
 * - Set to a value that is empty after trimming (including the empty string),
 *   longer than 32 characters or holds a control character: an error that names
 *   the variable and states the Handle rules (21.4).
 * - Otherwise the Handle is stored trimmed and whitespace-collapsed with its
 *   letter case, together with its Handle_Key for comparisons (21.5, 21.6).
 */
export function loadManagerConfig(env: NodeJS.ProcessEnv): ManagerConfigResult {
  const raw = env[MANAGER_ENV_VAR];
  if (raw === undefined) {
    return { ok: true, manager: null };
  }
  const handle = validateHandle(raw, MANAGER_ENV_VAR);
  if (!handle.ok) {
    return { ok: false, error: handle.error };
  }
  return { ok: true, manager: { handle: handle.value, key: handleKey(handle.value) } };
}
