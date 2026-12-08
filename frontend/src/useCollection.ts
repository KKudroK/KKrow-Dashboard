import { useMemo } from 'react';
import { useAnalysisApi } from './live/api';

export function useNetworkRead<T>(url?: string) {
  const query = useAnalysisApi<T>(url);
  return query.data !== undefined || query.error ? query : undefined;
}

export function useCollection<T>(url: string | undefined) {
  return useCollectionRead<T>(url, false).result;
}

export function useCollectionRead<T>(url: string | undefined, trackFirstPage = true) {
  const { data, error, firstPage, retry } = useAnalysisApi<T[]>(url, true);
  const result = useMemo(() => data ? { items: data, error: undefined } :
    error ? { items: undefined, error } : undefined, [data, error]);
  return { result, firstPage: trackFirstPage ? firstPage as readonly T[] | undefined : undefined, retry };
}
