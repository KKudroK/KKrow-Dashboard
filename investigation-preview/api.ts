import type { Page } from '../src/live/contracts';

export async function readJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('조회 오류 (' + response.status + ')');
  return response.json() as Promise<T>;
}

export async function readSaved<T>(
  path: string,
  signal: AbortSignal,
  fallback: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  try {
    return await readJson<T>(path, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return fallback(signal);
  }
}

export async function readPages<T>(path: string, filters: Record<string, string>, signal: AbortSignal, limit = 100): Promise<T[]> {
  const items: T[] = [];
  while (true) {
    const query = new URLSearchParams({ ...filters, limit: String(limit), offset: String(items.length) });
    const page = await readJson<Page<T>>('/api/v1' + path + '?' + query, signal);
    if (!page.items.length) return items;
    items.push(...page.items);
    if (items.length >= page.total) return items;
  }
}
