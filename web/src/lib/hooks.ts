'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError } from '@/lib/api';

/**
 * Run one loader whenever its dependency key changes.
 *
 * @param loader - Promise factory; re-read on every reload so it sees fresh state.
 * @param deps - Values that should trigger a reload.
 * @returns Data, error message, loading flag, and a manual reload function.
 */
export function useAsync<T>(loader: () => Promise<T>, deps: readonly unknown[]) {
  const loaderRef = useRef(loader);

  // Keep the latest loader in the ref from an effect, not during render.
  useEffect(() => {
    loaderRef.current = loader;
  });

  const [tick, setTick] = useState(0);
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const key = JSON.stringify(deps);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);

    loaderRef.current().then(
      (value) => {
        if (!alive) return;
        setData(value);
        setLoading(false);
      },
      (reason: unknown) => {
        if (!alive) return;
        const message = reason instanceof ApiError
          ? reason.message
          : reason instanceof Error ? reason.message : 'Request failed';
        setError(message);
        setLoading(false);
      },
    );

    return () => {
      alive = false;
    };
  }, [key, tick]);

  const reload = useCallback(() => setTick((value) => value + 1), []);

  return { data, error, loading, reload };
}
