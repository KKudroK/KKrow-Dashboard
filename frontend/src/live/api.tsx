import React, { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Pager } from '../ui';
import type { CaseRef, CaseSummary, Page, RouteParams, UrlParams, Workload } from './contracts';

export const pageSize = 40;

type ResponseSnapshot = { data?: unknown; error?: string; firstPage?: readonly unknown[] };
type RequestLoader = (url: string, signal: AbortSignal, preview: (items: readonly unknown[]) => void) => Promise<unknown>;
type RequestEntry = {
  snapshot: ResponseSnapshot;
  updatedAt: number;
  pending?: Promise<void>;
  listeners: Set<() => void>;
  prepared?: true;
};
type ResponseCache = Map<string, RequestEntry>;
export type ApiQuery<T> = { data?: T; firstPage?: readonly unknown[]; error?: string; loading: boolean; retry: () => void };
export type LiveScreenProps = { params: UrlParams; activeCase: CaseSummary };

const emptySnapshot: ResponseSnapshot = {};
const cacheLimit = 512;
const analysisCollectionCacheLimit = 24;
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

function isImmutable(path: string) {
  return ['/workloads', '/processes', '/functions', '/provenance', '/memory', '/bytes']
    .some(prefix => path === prefix || path.startsWith(prefix + '/'));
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
    const url = apiUrl(path, filters);
    const entry: RequestEntry = { snapshot: { data }, updatedAt, listeners: new Set(), prepared: true };
    cache.set(url, entry);
    if (path === '/workloads') {
      const page = data as Page<Workload>;
      if (page.offset === 0 && page.items.length >= page.total) {
        cache.set(url + '#all-pages', { ...entry, listeners: new Set() });
      }
      for (const pod of page.items) {
        if (pod.pod_uid && page.offset === 0) {
          const podUrl = apiUrl('/workloads', { node: pod.node_id, pod_uid: pod.pod_uid, limit: page.limit, offset: 0 });
          const scoped = { ...page, items: [pod], total: 1 };
          const podEntry: RequestEntry = { snapshot: { data: scoped }, updatedAt, listeners: new Set(), prepared: true };
          cache.set(podUrl, podEntry);
          cache.set(podUrl + '#all-pages', { ...podEntry, listeners: new Set() });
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
  const analysisCollection = (url: string) => url.startsWith('/api/v1/v13/') && url.endsWith('#all-pages');
  let excess = cache.size - cacheLimit;
  let analysisExcess = [...cache.keys()].filter(analysisCollection).length - analysisCollectionCacheLimit;
  if (excess <= 0 && analysisExcess <= 0) return;
  for (const entry of cache.values()) {
    if (entry.prepared) excess--;
  }
  for (const [url, entry] of cache) {
    if (excess <= 0 && analysisExcess <= 0) break;
    const collection = analysisCollection(url);
    if ((excess > 0 || collection) && !entry.prepared && !entry.pending && !entry.listeners.size) {
      cache.delete(url);
      excess--;
      if (collection) analysisExcess--;
    }
  }
}

function publish(entry: RequestEntry, snapshot: ResponseSnapshot) {
  entry.snapshot = snapshot;
  entry.listeners.forEach(listener => listener());
}

async function fetchJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('로컬 Dashboard API에 연결할 수 없습니다.');
  }
  if (!response.ok) {
    const messages: Record<number, string> = {
      400: '잘못된 조회 조건입니다.',
      404: '요청한 레코드가 없습니다.',
      503: '분석 결과 또는 근거를 읽을 수 없습니다.'
    };
    throw new Error(messages[response.status] || 'Dashboard API 응답에 문제가 있습니다.');
  }
  return response.json();
}

type CollectionPage = Pick<Page<unknown>, 'items' | 'total' | 'offset' | 'case_id'> & {
  run_id?: string;
  has_more?: boolean;
};

function checkPage(first: CollectionPage, page: CollectionPage, offset: number, message: string) {
  if (page.offset !== offset || page.total !== first.total || page.case_id !== first.case_id ||
      page.run_id !== first.run_id || (!page.items.length && (page.has_more ?? true))) {
    throw new Error(message);
  }
}

async function collectPages(
  first: CollectionPage,
  readPage: (offset: number) => Promise<CollectionPage>,
  preview: Parameters<RequestLoader>[2],
  changedMessage: string,
) {
  const items = [...first.items];
  let page = first;
  const hasMore = () => page.has_more ?? (first.offset + items.length < first.total);
  if (hasMore() && first.items.length) preview(first.items);
  while (hasMore()) {
    const offset = first.offset + items.length;
    page = await readPage(offset);
    checkPage(first, page, offset, changedMessage);
    items.push(...page.items);
  }
  return items;
}

function pageUrl(url: URL, offset: number) {
  url.searchParams.set('offset', String(offset));
  return url.pathname + url.search;
}

async function fetchAllPages(url: string, signal: AbortSignal, preview: Parameters<RequestLoader>[2]): Promise<Page<unknown>> {
  const first = await fetchJson(url, signal) as Page<unknown>;
  if (first.offset + first.items.length >= first.total) return first;

  const nextUrl = new URL(url, window.location.origin);
  const readPage = async (offset: number) => await fetchJson(pageUrl(nextUrl, offset), signal) as Page<unknown>;
  const items = await collectPages(first, readPage, preview, '조회 중 기록이 변경되었습니다. 다시 불러와 주세요.');
  return { ...first, items };
}

async function fetchAnalysis<T>(url: string, signal: AbortSignal): Promise<{ case_id: string; data: T }> {
  const response = await fetch(url, { signal });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message || String(response.status));
  return body;
}

async function fetchAnalysisData(url: string, signal: AbortSignal) {
  return (await fetchAnalysis(url, signal)).data;
}

type AnalysisPage = { items: unknown[]; total: number; offset: number; has_more: boolean };

const fetchAnalysisPages: RequestLoader = async (url, signal, preview) => {
  const nextUrl = new URL(url, window.location.origin);
  nextUrl.searchParams.set('limit', '100');
  const readPage = async (offset: number) => {
    const { data, case_id } = await fetchAnalysis<AnalysisPage>(pageUrl(nextUrl, offset), signal);
    return { ...data, case_id };
  };
  const first = await readPage(0);
  const changedMessage = 'The records changed while loading. Please try again.';
  checkPage(first, first, 0, changedMessage);
  return collectPages(first, readPage, preview, changedMessage);
};

function loadResponse(cache: ResponseCache, url: string, key: string, loader: RequestLoader) {
  const entry = requestEntry(cache, key);
  if (entry.pending) return entry.pending;
  const signal = AbortSignal.timeout(requestTimeoutMs);
  entry.pending = loader(url, signal, firstPage => {
    if (entry.snapshot.data === undefined) publish(entry, { firstPage });
  })
    .then(data => {
      entry.updatedAt = Date.now();
      publish(entry, { data });
    }, (error: Error) => {
      entry.updatedAt = Date.now();
      const message = error.name === 'TimeoutError' ? 'Dashboard API 응답 시간이 초과되었습니다.' : error.message;
      if (entry.snapshot.data === undefined) publish(entry, { error: message });
    })
    .finally(() => {
      entry.pending = undefined;
      trimCache(cache);
    });
  return entry.pending;
}

export function useApi<T>(path?: string | null, filters: RouteParams = {}, refreshMs = 0, allPages = false): ApiQuery<T> {
  const url = path ? apiUrl(path, filters) : '';
  return useCachedRequest<T>(url, refreshMs, allPages, path ? isImmutable(path) : false, allPages ? fetchAllPages : fetchJson);
}

export function useAnalysisApi<T>(url?: string, allPages = false) {
  if (url) {
    const [path, query] = url.split('?');
    const filters = new URLSearchParams(query);
    filters.sort();
    url = path + (filters.size ? '?' + filters.toString() : '');
  }
  return useCachedRequest<T>(url || '', 0, allPages, true, allPages ? fetchAnalysisPages : fetchAnalysisData);
}

function useCachedRequest<T>(url: string, refreshMs: number, allPages: boolean, immutable: boolean, loader: RequestLoader) {
  const key = allPages ? url + '#all-pages' : url;
  const cache = useContext(ApiCacheContext);
  const subscribe = useCallback((listener: () => void) => {
    if (!url) return () => {};
    const entry = requestEntry(cache, key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      trimCache(cache);
    };
  }, [cache, url, key]);
  const snapshot = useCallback(() => url ? cache.get(key)?.snapshot ?? emptySnapshot : emptySnapshot, [cache, url, key]);
  const current = useSyncExternalStore(subscribe, snapshot);

  useEffect(() => {
    if (!url) return;
    const existing = cache.get(key);
    if (refreshMs === 0 && existing?.snapshot.data !== undefined && immutable) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      await loadResponse(cache, url, key, loader);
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
  }, [cache, url, key, refreshMs, immutable, loader]);

  return {
    data: current.data as T | undefined,
    firstPage: current.firstPage,
    error: current.error,
    loading: Boolean(url && current.data === undefined && !current.error),
    retry: () => { if (url) void loadResponse(cache, url, key, loader); }
  };
}

export function QueryState<T>({ query, children, fallback = null, language = 'ko' }: {
  query: ApiQuery<T>; children: (data: T) => ReactNode; fallback?: ReactNode; language?: 'en' | 'ko';
}) {
  if (query.error) return <div className="live-state" role="alert">
    <p>{language === 'en' ? 'Could not load the requested data.' : query.error}</p>
    <button type="button" className="btn" onClick={query.retry}>{language === 'en' ? 'Retry' : '다시 불러오기'}</button>
  </div>;
  return query.data ? children(query.data) : fallback;
}

export function usePage(params: RouteParams) {
  const page = Number(params.page);
  return Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1;
}

export function PageNav({ page, data, go, dragSelector, scopeSelector }: {
  page: number; data: Page<unknown>; go: (page: number) => void; dragSelector: string; scopeSelector?: string;
}) {
  return <Pager page={page} size={data.limit} total={data.total} onChange={go}
    dragSelector={dragSelector} scopeSelector={scopeSelector}/>;
}

export function shortContainerId(id: string): string {
  return id.replace(/^[\w-]+:\/\//, '').slice(0, 12);
}

export function shown(value: unknown): string {
  if (value == null || value === '') return 'N/A';
  if (typeof value === 'boolean') return value ? '예' : '아니요';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
