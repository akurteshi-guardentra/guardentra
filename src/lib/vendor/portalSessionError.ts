/**
 * Portal session failures must not collapse a dead API into "invalid link",
 * and must not distinguish unknown ids from closed ones in the UI.
 */
export type PortalSessionFailure = 'unavailable' | 'unreachable';

export function classifyPortalSessionFailure(status: number | null): PortalSessionFailure {
  // 429 = too many openings from one address (an office, for example); the link itself may be fine.
  if (status == null || status === 429 || status >= 500) return 'unreachable';
  return 'unavailable';
}
