import React, { useEffect, useState } from 'react';
import { ActivityHistoryCard } from './ActivityHistoryCard';
import { AuditSpineCard, type AuditTrailState } from './AuditSpineCard';

/**
 * Settings, "Audit trail": the check/export card and the activity history.
 * The history's first request already tells whether the trail is switched on, so
 * the check/export buttons are offered only when it is (or when that could not be told).
 */
/** How long the buttons wait for the first activity answer. */
export const CHECK_WAIT_MS = 6000;

export function AuditTrailSection() {
  const [trail, setTrail] = useState<AuditTrailState>('checking');
  // A request that never answers must not hide the buttons for good: after a few
  // seconds they are offered again and report their own result.
  useEffect(() => {
    const timer = setTimeout(() => {
      setTrail((current) => (current === 'checking' ? 'unknown' : current));
    }, CHECK_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="space-y-6">
      <AuditSpineCard trail={trail} />
      <ActivityHistoryCard onTrailState={setTrail} />
    </div>
  );
}
