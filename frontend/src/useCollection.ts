import { useEffect, useState } from 'react';

type List<T> = { items: T[]; total: number; has_more: boolean };
type Result<T> = { url: string; items?: T[]; error?: string };

export function useCollection<T>(url: string | undefined) {
  const [result, setResult] = useState<Result<T>>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const read = async () => {
      const items: T[] = [];
      for (;;) {
        const response = await fetch(url + (url.includes('?') ? '&' : '?') + 'limit=100&offset=' + items.length, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message || String(response.status));
        const page: List<T> = body.data;
        items.push(...page.items);
        if (!page.has_more) break;
        if (!page.items.length) throw new Error('The API returned an empty page before the end of the record list.');
      }
      if (!controller.signal.aborted) setResult({ url, items });
    };
    read().catch(error => { if (!controller.signal.aborted) setResult({ url, error: String(error) }); });
    return () => controller.abort();
  }, [url]);
  return result?.url === url ? result : undefined;
}
