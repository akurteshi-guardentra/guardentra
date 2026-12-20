import React, { useState } from 'react';
import { ActivityHistoryCard } from './ActivityHistoryCard';
import { AuditSpineCard, type AuditTrailState } from './AuditSpineCard';

/**
 * Settings, "Audit trail": the check/export card and the activity history.
 * The history's first request already tells whether the trail is switched on, so
 * the check/export buttons are offered only when it is (or when that could not be told).
 */
export function AuditTrailSection() {
  const [trail, setTrail] = useState<AuditTrailState>('checking');
  return (
    <div className="space-y-6">
      <AuditSpineCard trail={trail} />
      <ActivityHistoryCard onTrailState={setTrail} />
    </div>
  );
}
