import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Pager } from '../ui';
import type { CaseRef, CaseSummary, Page, RouteParams, UrlParams, Workload } from './contracts';

export const pageSize = 40;

type ResponseSnapshot = { data?: unknown; error?: string };
type RequestEntry = {
  snapshot: ResponseSnapshot;
  updatedAt: number;
  pending?: Promise<void>;
  listeners: Set<() => void>;
  prepared?: true;
};
type ResponseCache = Map<string, RequestEntry>;
export type ApiQuery<T> = { data?: T; error?: string; loading: boolean; retry: () => void };
export type LiveScreenProps = { params: UrlParams; activeCase: CaseSummary; onPrepared?: () => void };

const emptySnapshot: ResponseSnapshot = {};
const cacheLimit = 512;
const reuseForMs = 30_000;
const requestTimeoutMs = 30_000;

type PreparedResponse = { path: string; filters: RouteParams; data: CaseRef };
type StartupData = { prepared_at_ms: number; responses: PreparedResponse[] };

function apiUrl(path: string, filters: RouteParams) {
  const query = new URLSearchParams(Object.entries(filters).flatMap(([key, value]) =>
    value == null || value === '' ? [] : [[key, String(value)]]));
  query.sort();
  return '/api/v1' + path + (query.size ? '?' + query.toString() : '');
}

function readStartupData(): StartupData | undefined {
  const source = document.getElementById('dashboard-bootstrap')?.textContent;
  if (!source) return;
  try {
    const startup = JSON.parse(source) as StartupData | null;
    if (startup && Array.isArray(startup.responses) && Number.isFinite(startup.prepared_at_ms)) return startup;
  } catch {
    // The standalone frontend can load its data through the API.
  }
}

const startup = readStartupData();

function seedCache(activeCase?: CaseRef): ResponseCache {
  const cache: ResponseCache = new Map();
  if (!startup) return cache;
  const now = Date.now();
  for (const { path, filters, data } of startup.responses) {
    const matches = activeCase
      ? path !== '/case' && data.case_id === activeCase.case_id && data.run_id === activeCase.run_id
      : path === '/case';
    if (!matches) continue;
    const updatedAt = path === '/case' || path.startsWith('/indicators') ? Math.min(now, startup.prepared_at_ms) : now;
    cache.set(apiUrl(path, filters), { snapshot: { data }, updatedAt, listeners: new Set(), prepared: true });
    if (path === '/workloads') {
      const page = data as Page<Workload>;
      for (const pod of page.items) {
        if (pod.pod_uid && page.offset === 0) {
          const url = apiUrl('/workloads', { node: pod.node_id, pod_uid: pod.pod_uid, limit: page.limit, offset: 0 });
          const scoped = { ...page, items: [pod], total: 1 };
          cache.set(url, { snapshot: { data: scoped }, updatedAt, listeners: new Set(), prepared: true });
        }
        const processes = [...pod.processes_unattributed, ...pod.containers.flatMap(container => container.processes)];
        for (const process of processes) {
          const url = apiUrl('/processes/' + encodeURIComponent(process.id), {});
          if (!cache.has(url)) {
            const record = { ...process, case_id: data.case_id, run_id: data.run_id };
            cache.set(url, { snapshot: { data: record }, updatedAt, listeners: new Set(), prepared: true });
          }
        }
      }
    }
  }
  return cache;
}

const ApiCacheContext = createContext<ResponseCache>(seedCache());

export function CaseApiCache({ activeCase, children }: { activeCase: CaseRef; children: ReactNode }) {
  const [cache] = useState<ResponseCache>(() => seedCache(activeCase));
  return <ApiCacheContext value={cache}>{children}</ApiCacheContext>;
}

function requestEntry(cache: ResponseCache, url: string): RequestEntry {
  const entry = cache.get(url) ?? { snapshot: emptySnapshot, updatedAt: 0, listeners: new Set() };
  cache.delete(url);
  cache.set(url, entry);
  return entry;
}

function trimCache(cache: ResponseCache) {
  let excess = cache.size - cacheLimit;
  if (excess <= 0) return;
  for (const entry of cache.values()) {
    if (entry.prepared) excess--;
  }
  for (const [url, entry] of cache) {
    if (excess <= 0) break;
    if (!entry.prepared && !entry.pending && !entry.listeners.size) {
      cache.delete(url);
      excess--;
    }
  }
}

function publish(entry: RequestEntry, snapshot: ResponseSnapshot) {
  entry.snapshot = snapshot;
  entry.listeners.forEach(listener => listener());
}

function loadResponse(cache: ResponseCache, url: string) {
  const entry = requestEntry(cache, url);
  if (entry.pending) return entry.pending;

  entry.pending = fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(requestTimeoutMs) })
    .then(async response => {
      if (!response.headers.get('content-type')?.includes('application/json')) {
        throw new Error('로컬 Dashboard API에 연결할 수 없습니다.');
      }
      if (!response.ok) {
        const messages: Record<number, string> = {
          400: '잘못된 조회 조건입니다.',
          404: '요청한 레코드가 없습니다.',
          429: '조회 요청이 많습니다. 잠시 후 다시 시도하세요.',
          503: '분석 결과 또는 근거를 읽을 수 없습니다.'
        };
        throw new Error(messages[response.status] || 'Dashboard API 응답에 문제가 있습니다.');
      }
      return response.json() as Promise<unknown>;
    })
    .then(data => {
      entry.updatedAt = Date.now();
      publish(entry, { data });
    }, (error: Error) => {
      entry.updatedAt = Date.now();
      const message = error.name === 'TimeoutError'
        ? 'Dashboard API 응답 시간이 초과되었습니다.'
        : error.name === 'AbortError'
          ? '조회 요청이 중단되었습니다.'
          : error.message;
      publish(entry, { error: message });
    })
    .finally(() => {
      entry.pending = undefined;
      trimCache(cache);
    });
  return entry.pending;
}

export function useApi<T>(path?: string | null, filters: RouteParams = {}, refreshMs = 0): ApiQuery<T> {
  const url = path && apiUrl(path, filters);
  const cache = useContext(ApiCacheContext);
  const subscribe = useCallback((listener: () => void) => {
    if (!url) return () => {};
    const entry = requestEntry(cache, url);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      trimCache(cache);
    };
  }, [cache, url]);
  const snapshot = useCallback(() => url ? cache.get(url)?.snapshot ?? emptySnapshot : emptySnapshot, [cache, url]);
  const current = useSyncExternalStore(subscribe, snapshot);

  useEffect(() => {
    if (!url || !path) return;
    const existing = cache.get(url);
    const immutableReady =
      refreshMs === 0 &&
      existing?.snapshot.data !== undefined &&
      path !== '/case' &&
      !path.startsWith('/indicators');
    if (immutableReady) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      await loadResponse(cache, url);
      if (active && refreshMs > 0) timer = setTimeout(load, refreshMs);
    };
    const age = Date.now() - (existing?.updatedAt ?? 0);
    const wait = (refreshMs || reuseForMs) - age;
    if (wait <= 0) void load();
    else if (refreshMs > 0) timer = setTimeout(load, wait);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cache, path, url, refreshMs]);

  return {
    data: current.data as T | undefined,
    error: current.error,
    loading: Boolean(url && current.data === undefined && !current.error),
    retry: () => { if (url) void loadResponse(cache, url); }
  };
}

export function useScreenPreparation(onPrepared: LiveScreenProps['onPrepared'], ...queries: ApiQuery<unknown>[]) {
  const ready = queries.every(query => !query.loading);
  useLayoutEffect(() => {
    if (ready) onPrepared?.();
  }, [onPrepared, ready]);
  return Boolean(onPrepared);
}

export function QueryState<T>({ query, children }: { query: ApiQuery<T>; children: (data: T) => ReactNode }) {
  if (query.error) return <div className="live-state" role="alert">
    <p>{query.error}</p><button type="button" className="btn" onClick={query.retry}>다시 불러오기</button>
  </div>;
  return query.data ? children(query.data) : null;
}

export function usePage(params: RouteParams) {
  const page = Number(params.page);
  return Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1;
}

export function PageNav({ page, data, go }: { page: number; data: Page<unknown>; go: (page: number) => void }) {
  return <Pager page={page} size={data.limit} total={data.total} onChange={go}/>;
}

export function shortContainerId(id: string): string {
  return id.replace(/^[\w-]+:\/\//, '').slice(0, 12);
}

export function shown(value: unknown): string {
  if (value == null || value === '') return '—';
  if (typeof value === 'boolean') return value ? '예' : '아니요';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
