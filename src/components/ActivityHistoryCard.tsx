import React, { useCallback, useEffect, useRef, useState } from 'react';
import { History, Loader2 } from 'lucide-react';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { SelectMenu } from './ui/SelectMenu';
import { cn } from '../lib/utils';
import { useAuth } from '../lib/AuthContext';
import { authHeaders } from '../lib/authHeaders';
import {
  ACTIVITY_FILTER_OPTIONS,
  activitySentence,
  activityTime,
  fetchActivityPage,
  type ActivityFilterValue,
  type ActivityItem,
} from '../lib/activityHistory';

type View =
  | { state: 'loading' }
  | { state: 'off' }
  | { state: 'error'; message: string }
  | { state: 'ok' };

/**
 * Settings, "Audit trail": who did what and when, newest first. Read-only.
 * Shows a plain "not switched on" note where the audit trail is off.
 */
export function ActivityHistoryCard({
  onTrailState,
}: {
  /** Told after each first-page load whether the audit trail is on, off, or could not be told. */
  onTrailState?: (state: 'on' | 'off' | 'unknown') => void;
} = {}) {
  const { profile } = useAuth();
  const orgId = profile?.organizationId;
  const [filter, setFilter] = useState<ActivityFilterValue>('main');
  const [view, setView] = useState<View>({ state: 'loading' });
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [announce, setAnnounce] = useState('');
  // A newer request (filter change, reload) makes older answers irrelevant.
  const requestRef = useRef(0);
  const onTrailStateRef = useRef(onTrailState);
  onTrailStateRef.current = onTrailState;

  const loadFirst = useCallback(async () => {
    if (!orgId) return;
    const request = ++requestRef.current;
    setView({ state: 'loading' });
    setMoreError('');
    // An older "show older" request is dropped below; its button must not stay busy.
    setLoadingMore(false);
    setAnnounce('');
    const result = await fetchActivityPage({ tenantId: orgId, filter }, await authHeaders());
    if (request !== requestRef.current) return;
    onTrailStateRef.current?.(result.state === 'ok' ? 'on' : result.state === 'off' ? 'off' : 'unknown');
    if (result.state === 'ok') {
      setItems(result.page.items);
      setNextCursor(result.page.nextCursor);
      setView({ state: 'ok' });
    } else {
      setItems([]);
      setNextCursor(null);
      setView(result);
    }
  }, [orgId, filter]);

  useEffect(() => {
    void loadFirst();
    return () => {
      requestRef.current += 1;
    };
  }, [loadFirst]);

  const loadMore = async () => {
    if (!orgId || !nextCursor || loadingMore) return;
    const request = requestRef.current;
    setLoadingMore(true);
    setMoreError('');
    setAnnounce('Loading older activity');
    const result = await fetchActivityPage({ tenantId: orgId, filter, cursor: nextCursor }, await authHeaders());
    if (request !== requestRef.current) return;
    setLoadingMore(false);
    if (result.state === 'ok') {
      const seen = new Set(items.map((i) => i.eventId));
      const added = result.page.items.filter((i) => !seen.has(i.eventId));
      setItems([...items, ...added]);
      setNextCursor(result.page.nextCursor);
      setAnnounce(
        `${added.length} older ${added.length === 1 ? 'event' : 'events'} shown.${result.page.nextCursor ? '' : ' That is the start of the history.'}`,
      );
    } else {
      setAnnounce('');
      setMoreError(result.state === 'off' ? 'The activity history is no longer available.' : result.message);
    }
  };

  return (
    <Card className="border-white/10 bg-slate-900/50 backdrop-blur-xl">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="flex items-center gap-2 text-lg">
          <History className="h-5 w-5 text-primary-text" aria-hidden="true" />
          Activity history
        </CardTitle>
        <CardDescription>
          Who did what in this organization, newest first, with the time each action was recorded.
          This list is read-only.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 p-6">
        {view.state === 'off' ? (
          <p className="text-sm text-slate-300" data-testid="activity-off">
            Activity history is not switched on for this workspace yet, so there is nothing to show
            here. Actions are not being added to an audit trail until it is switched on.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="activity-filter" className="text-sm text-slate-300">
                Show
              </label>
              <SelectMenu
                id="activity-filter"
                className="min-w-[12rem]"
                value={filter}
                onChange={(next) => setFilter(next as ActivityFilterValue)}
                options={ACTIVITY_FILTER_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              />
            </div>

            <div aria-live="polite" aria-busy={view.state === 'loading'}>
              {view.state === 'loading' ? (
                <p className="flex items-center gap-2 text-sm text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Loading activity
                </p>
              ) : null}
              {view.state === 'error' ? (
                <div className="space-y-2">
                  <p className="text-sm text-rose-300" role="alert">
                    {view.message}
                  </p>
                  <Button type="button" variant="outline" className="border-white/10" onClick={() => void loadFirst()}>
                    Try again
                  </Button>
                </div>
              ) : null}
              {view.state === 'ok' && items.length === 0 ? (
                <p className="text-sm text-slate-400" data-testid="activity-empty">
                  {filter === 'main' || filter === 'everything'
                    ? 'Nothing has been recorded yet. New actions appear here as they happen.'
                    : 'Nothing recorded for this filter.'}
                </p>
              ) : null}
            </div>

            {view.state === 'ok' && items.length > 0 ? (
              <ol className="divide-y divide-white/5" data-testid="activity-list">
                {items.map((item) => (
                  <li key={item.eventId} className="py-3">
                    <p className="break-words text-sm text-slate-100">{activitySentence(item)}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      <time dateTime={item.at}>{activityTime(item.at)}</time>
                      {item.sealed ? null : ' · Being added to the audit trail'}
                    </p>
                  </li>
                ))}
              </ol>
            ) : null}

            {view.state === 'ok' && nextCursor ? (
              <Button
                type="button"
                variant="outline"
                className="border-white/10"
                aria-disabled={loadingMore}
                aria-busy={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                Show older activity
              </Button>
            ) : null}
            <p className="sr-only" role="status" data-testid="activity-announce">
              {announce}
            </p>
            {moreError ? (
              <p className="text-sm text-rose-300" role="alert">
                {moreError}
              </p>
            ) : null}
            {view.state === 'ok' && items.length > 0 ? (
              <p className="text-xs text-slate-500">
                For the full record with every detail, use Export in the audit trail card above.
              </p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
