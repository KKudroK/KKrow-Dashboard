import { useEffect, useState } from 'react';

type List<T> = { items: T[]; total: number; has_more: boolean };
type Result<T> = { items?: T[]; error?: string };
type CollectionState<T> = { url: string; result?: Result<T>; firstPage?: readonly T[] };

export function useCollection<T>(url: string | undefined) {
  return useCollectionRead<T>(url, false).result;
}

export function useCollectionRead<T>(url: string | undefined, trackFirstPage = true) {
  const [state, setState] = useState<CollectionState<T>>();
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
        if (page.has_more && !page.items.length) throw new Error('The API returned an empty page before the end of the record list.');
        if (trackFirstPage && !items.length && page.has_more && !controller.signal.aborted) {
          setState({ url, firstPage: page.items });
        }
        items.push(...page.items);
        if (!page.has_more) break;
      }
      if (!controller.signal.aborted) setState({ url, result: { items } });
    };
    read().catch(error => { if (!controller.signal.aborted) setState({ url, result: { error: String(error) } }); });
    return () => controller.abort();
  }, [url, trackFirstPage]);
  const current = state?.url === url ? state : undefined;
  return { result: current?.result, firstPage: current?.firstPage };
}
