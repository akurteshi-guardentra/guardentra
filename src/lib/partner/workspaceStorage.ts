/**
 * Where the per-tab client workspace choice is kept. In its own file, with no
 * imports, so sign-out can clear it without pulling in the screens.
 */
export const WORKSPACE_STORAGE_KEY = 'guardentra_active_workspace';

/** Removes the stored choice. Safe when storage is unavailable. */
export function clearStoredWorkspace(): void {
  try {
    window.sessionStorage.removeItem(WORKSPACE_STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}
