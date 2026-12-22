'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';

/** Row height preference for the case list. */
export type Density = 'compact' | 'comfortable';

/** Case kinds the Kind filter offers. */
export type KindFilter = 'all' | 'api' | 'flow' | 'manual';

/** Filters, search, and the open case, as read from the URL. */
export interface CaseFilters {
  q: string;
  rev: string;
  col: string;
  kind: KindFilter;
  result: string;
  caseId: string | null;
}

const DEFAULTS = { q: '', rev: 'latest', col: 'All', kind: 'all', result: 'All' } as const;

/** URL query key for each filter field. */
const KEYS: Record<keyof CaseFilters, string> = {
  q: 'q', rev: 'rev', col: 'col', kind: 'kind', result: 'result', caseId: 'case',
};

const DENSITY_KEY = 'aa-test-case-density';
const densityListeners = new Set<() => void>();

/** Read the saved density; compact unless the user chose otherwise. */
function readDensity(): Density {
  try {
    return window.localStorage.getItem(DENSITY_KEY) === 'comfortable' ? 'comfortable' : 'compact';
  } catch {
    return 'compact';
  }
}

/** Subscribe to density changes made in this tab or another one. */
function subscribeDensity(listener: () => void): () => void {
  densityListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === DENSITY_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    densityListeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Keep the Test Cases filters, search, and open case in the query string.
 *
 * Values are read with `useSearchParams` and written with
 * `window.history.replaceState`, which Next.js folds into its router, so a
 * reload or a shared link restores the same view. Default values are left out
 * of the URL, and unrelated parameters such as `test_plan` are kept.
 *
 * @returns Current filters, a setter for any subset of them, and the density preference.
 */
export function useCaseFilters() {
  const params = useSearchParams();
  const kindParam = params.get(KEYS.kind);
  const filters: CaseFilters = {
    q: params.get(KEYS.q) ?? DEFAULTS.q,
    rev: params.get(KEYS.rev) || DEFAULTS.rev,
    col: params.get(KEYS.col) || DEFAULTS.col,
    kind: kindParam === 'api' || kindParam === 'flow' || kindParam === 'manual' ? kindParam : 'all',
    result: params.get(KEYS.result) || DEFAULTS.result,
    caseId: params.get(KEYS.caseId) || null,
  };

  /** Write some filters to the URL without adding a history entry. */
  const setFilters = useCallback((patch: Partial<CaseFilters>) => {
    const next = new URLSearchParams(window.location.search);
    (Object.keys(patch) as Array<keyof CaseFilters>).forEach((field) => {
      const value = patch[field];
      const fallback = field === 'caseId' ? null : DEFAULTS[field];
      if (value === null || value === undefined || value === '' || value === fallback) next.delete(KEYS[field]);
      else next.set(KEYS[field], String(value));
    });
    const query = next.toString();
    window.history.replaceState(null, '', window.location.pathname + (query ? '?' + query : ''));
  }, []);

  const density = useSyncExternalStore<Density>(subscribeDensity, readDensity, () => 'compact');

  /** Save the density preference and tell every subscriber. */
  const setDensity = useCallback((value: Density) => {
    try {
      window.localStorage.setItem(DENSITY_KEY, value);
    } catch {
      // Storage can be unavailable in private windows; the choice then lasts for this render only.
    }
    densityListeners.forEach((listener) => listener());
  }, []);

  return { filters, setFilters, density, setDensity };
}
