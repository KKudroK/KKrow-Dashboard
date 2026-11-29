import React, { useEffect, useState, type ReactNode } from 'react';
import { Empty, Pager } from '../ui';
import type { Page, RouteParams } from './contracts';

export const pageSize = 40;

type RequestState<T> = { url?: string | null; attempt?: number; data?: T; error?: string };
export type ApiQuery<T> = RequestState<T> & { loading: boolean; retry: () => void };

export function useApi<T>(path?: string | null, filters: RouteParams = {}, refreshMs = 0): ApiQuery<T> {
  const query = new URLSearchParams(Object.entries(filters).flatMap(([key, value]) =>
    value == null || value === '' ? [] : [[key, String(value)]]));
  const url = path && '/api/v1' + path + (query.size ? '?' + query.toString() : '');
  const [request, setRequest] = useState<RequestState<T>>({ url: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(async response => {
        if (!response.headers.get('content-type')?.includes('application/json')) {
          throw new Error('로컬 Dashboard API에 연결할 수 없습니다.');
        }
        if (!response.ok) {
          const messages: Record<number, string> = {
            400: '잘못된 조회 조건입니다.',
            404: '요청한 레코드가 없습니다.',
            503: '분석 결과 또는 근거를 읽을 수 없습니다.'
          };
          const message = messages[response.status] || 'Dashboard API 응답에 문제가 있습니다.';
          throw new Error(message);
        }
        return response.json() as Promise<T>;
      })
      .then(data => { if (!controller.signal.aborted) setRequest({ url, attempt, data }); })
      .catch(error => { if (!controller.signal.aborted) setRequest({ url, attempt, error: error.message }); })
      .finally(() => {
        if (!controller.signal.aborted && refreshMs > 0) timer = setTimeout(load, refreshMs);
      });
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, attempt, refreshMs]);
  const current = request.url === url && request.attempt === attempt ? request : {};
  return { ...current, loading: Boolean(url && !current.data && !current.error), retry: () => setAttempt(i => i + 1) };
}

export function QueryState<T>({ query, children }: { query: ApiQuery<T>; children: (data: T) => ReactNode }) {
  if (query.loading) return <p className="live-state" role="status">저장된 결과를 읽는 중입니다.</p>;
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

export function ResultList<T>({ data, page, go, empty, render }: {
  data: Page<T>; page: number; go: (page: number) => void; empty: ReactNode; render: (item: T) => ReactNode
}) {
  return <>
    {data.items.length ? <div className="live-list">{data.items.map(render)}</div> : <Empty>{empty}</Empty>}
    {data.total > data.limit && <PageNav page={page} data={data} go={go}/>}
  </>;
}

export function shown(value: unknown): string {
  if (value == null || value === '') return '—';
  if (typeof value === 'boolean') return value ? '예' : '아니요';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function RecordLink({ to, current, title, subtitle, end }: {
  to: string; current?: boolean; title: ReactNode; subtitle?: ReactNode; end?: ReactNode
}) {
  return <a href={to} aria-current={current ? 'true' : undefined} className="live-record">
    <span><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</span>
    {end && <small>{end}</small>}
  </a>;
}
