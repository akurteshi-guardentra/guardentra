/**
 * Browser side of the outside checks (#472): talks to /api/org/vendor-signals.
 * The server decides whether the feature exists; when it says no (or cannot
 * be reached), the screens show nothing new.
 */
import { useCallback, useEffect, useState } from 'react';
import { authHeaders } from '../authHeaders';
import type { OutsideDetail, OutsideListResponse, OutsideSummary } from './outsideChecks';

export interface OutsideDetailResponse {
  detail: OutsideDetail;
  canEdit: boolean;
}

async function readJson<T>(response: Response, fallback: string): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || fallback);
  return body;
}

export async function fetchOutsideList(): Promise<OutsideListResponse> {
  const response = await fetch('/api/org/vendor-signals', { headers: await authHeaders() });
  if (!response.ok) return { enabled: false, items: [] };
  const body = (await response.json().catch(() => null)) as OutsideListResponse | null;
  return body && body.enabled === true && Array.isArray(body.items) ? body : { enabled: false, items: [] };
}

export async function fetchOutsideDetail(vendorId: string): Promise<OutsideDetailResponse> {
  const response = await fetch(`/api/org/vendor-signals/vendor?vendorId=${encodeURIComponent(vendorId)}`, {
    headers: await authHeaders(),
  });
  return readJson<OutsideDetailResponse>(response, 'Could not load the outside checks.');
}

export async function saveOutsideWebsite(vendorId: string, website: string): Promise<OutsideDetailResponse> {
  const response = await fetch('/api/org/vendor-signals/website', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ vendorId, website }),
  });
  return readJson<OutsideDetailResponse>(response, 'Could not save the website.');
}

export async function runOutsideCheckNow(vendorId: string): Promise<OutsideDetailResponse> {
  const response = await fetch('/api/org/vendor-signals/check', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ vendorId }),
  });
  return readJson<OutsideDetailResponse>(response, 'Could not run the check.');
}

/**
 * Outside-check state for the vendor list. `active` is false where the list
 * must not ask at all: the local demo, and a partner looking at a client.
 * Any failure reads as "feature off".
 */
export function useOutsideSummaries(active: boolean): {
  enabled: boolean;
  byVendor: ReadonlyMap<string, OutsideSummary>;
  refresh: () => void;
} {
  const [state, setState] = useState<{ enabled: boolean; byVendor: ReadonlyMap<string, OutsideSummary> }>({
    enabled: false,
    byVendor: new Map(),
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) {
      setState({ enabled: false, byVendor: new Map() });
      return;
    }
    let cancelled = false;
    fetchOutsideList()
      .then((list) => {
        if (cancelled) return;
        setState({ enabled: list.enabled, byVendor: new Map(list.items.map((item) => [item.vendorId, item])) });
      })
      .catch(() => {
        if (!cancelled) setState({ enabled: false, byVendor: new Map() });
      });
    return () => {
      cancelled = true;
    };
  }, [active, tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { ...state, refresh };
}
