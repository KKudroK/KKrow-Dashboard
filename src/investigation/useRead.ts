import { useEffect, useState } from 'react';

export type Load<T> = { value: T } | { error: true } | undefined;

export function useRead<T>(read?: (signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<Load<T>>();
  useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    read(controller.signal).then(value => {
      if (!controller.signal.aborted) setResult({ value });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ error: true });
    });
    return () => controller.abort();
  }, [read]);
  return result;
}

export function valueOf<T>(result: Load<T>) {
  return result && 'value' in result ? result.value : undefined;
}

export function failed<T>(result: Load<T>) {
  return result && 'error' in result;
}
