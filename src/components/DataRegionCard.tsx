import React, { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { useAuth } from '../lib/AuthContext';
import { db } from '../firebase';
import { dataRegionNotice } from '../lib/dataRegionNotice';

/**
 * Settings, "Data region". Read-only.
 *
 * The earlier "pin" control recorded a preference (for example EU) without moving
 * any data, and then showed it as the "current region". There is no choice of
 * region to offer (see docs/adr/one-deployment-per-region.md), so the card now
 * says so, and tells an organization that selected EU that the selection moved no data. It makes no
 * statement about where data is stored: that needs verified facts and approved
 * wording (docs/trust/DATA_HANDLING_AND_SERVICES.md).
 */
export function DataRegionCard() {
  const { profile } = useAuth();
  const orgId = profile?.organizationId;
  const [preference, setPreference] = useState<unknown>(null);

  useEffect(() => {
    // A value read for another organization must never show for this one.
    setPreference(null);
    if (!orgId) return;
    let cancelled = false;
    getDoc(doc(db, 'organizations', orgId))
      .then((snap) => {
        if (!cancelled) setPreference(snap.data()?.dataRegion ?? null);
      })
      .catch(() => {
        // Only the note about an earlier selection depends on this read.
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  const notice = dataRegionNotice(preference);

  return (
    <Card className="border-white/10 bg-slate-900/50 backdrop-blur-xl">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Globe className="h-5 w-5 text-primary-text" aria-hidden="true" />
          Data region
        </CardTitle>
        <CardDescription>Whether you can choose where this workspace is hosted.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 p-6">
        <p className="text-sm text-slate-100" data-testid="data-region-statement">
          {notice.statement}
        </p>
        {notice.earlierSetting ? (
          <p className="text-sm text-amber-200" data-testid="data-region-earlier-setting">
            {notice.earlierSetting}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
