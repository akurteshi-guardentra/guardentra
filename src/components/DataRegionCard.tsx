import React, { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { useAuth } from '../lib/AuthContext';
import { db } from '../firebase';
import { deploymentRegion, regionStatement } from '../lib/deploymentRegion';

/**
 * Settings, "Data region": says where this workspace's data is stored. Read-only.
 *
 * The region is a property of the deployment (one deployment per region), so
 * there is nothing to choose here. The earlier "pin" control recorded a
 * preference without moving anything; a recorded preference that differs from
 * the real location is shown as exactly that.
 */
export function DataRegionCard() {
  const { profile } = useAuth();
  const orgId = profile?.organizationId;
  const [preference, setPreference] = useState<unknown>(null);

  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    getDoc(doc(db, 'organizations', orgId))
      .then((snap) => {
        if (!cancelled) setPreference(snap.data()?.dataRegion ?? null);
      })
      .catch(() => {
        // The location statement does not depend on this read; only the note about
        // an older recorded preference does.
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  const statement = regionStatement(deploymentRegion(), preference);

  return (
    <Card className="border-white/10 bg-slate-900/50 backdrop-blur-xl">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Globe className="h-5 w-5 text-primary-text" aria-hidden="true" />
          Data region
        </CardTitle>
        <CardDescription>Where the data of this workspace is stored.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 p-6">
        <p className="text-sm text-slate-100" data-testid="data-region-stored">
          {statement.stored}
        </p>
        {statement.exception ? <p className="text-sm text-slate-300">{statement.exception}</p> : null}
        {statement.preference ? (
          <p className="text-sm text-amber-200" data-testid="data-region-preference">
            {statement.preference}
          </p>
        ) : null}
        <p className="text-xs text-slate-400">
          The region is fixed for the whole workspace and cannot be changed in Settings. Hosting in
          another region is not available yet.
        </p>
      </CardContent>
    </Card>
  );
}
