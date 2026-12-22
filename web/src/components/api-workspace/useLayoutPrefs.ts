'use client';

import { useCallback, useSyncExternalStore } from 'react';

const CHANGE_EVENT = 'aa-api-layout-change';

/** Re-render subscribers when a layout preference changes in this tab or another. */
function subscribeStorage(callback: () => void): () => void {
  window.addEventListener('storage', callback);
  window.addEventListener(CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(CHANGE_EVENT, callback);
  };
}

/** Read one stored value, tolerating a browser that blocks storage. */
function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Keep one numeric layout preference (a pane size) in localStorage.
 *
 * The server render and first client render use the fallback, so hydration
 * matches; the stored value applies right after.
 *
 * @param key - Storage key.
 * @param fallback - Value used when nothing valid is stored.
 * @param min - Smallest accepted value.
 * @param max - Largest accepted value.
 * @returns The current value and a setter that clamps and stores it.
 */
export function useStoredNumber(key: string, fallback: number, min: number, max: number): [number, (next: number) => void] {
  const raw = useSyncExternalStore(subscribeStorage, () => readStored(key), () => null);
  const parsed = raw === null ? NaN : Number(raw);
  const value = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
  const setValue = useCallback((next: number) => {
    const clamped = Math.min(max, Math.max(min, next));
    try {
      window.localStorage.setItem(key, String(clamped));
    } catch {
      // Storage can be unavailable; the layout just stops persisting.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, [key, min, max]);
  return [value, setValue];
}

/**
 * Keep one on/off layout preference in localStorage.
 *
 * @param key - Storage key.
 * @param fallback - Value used when nothing is stored.
 * @returns The current value and a setter that stores it.
 */
export function useStoredFlag(key: string, fallback: boolean): [boolean, (next: boolean) => void] {
  const raw = useSyncExternalStore(subscribeStorage, () => readStored(key), () => null);
  const value = raw === null ? fallback : raw === '1';
  const setValue = useCallback((next: boolean) => {
    try {
      window.localStorage.setItem(key, next ? '1' : '0');
    } catch {
      // Storage can be unavailable; the layout just stops persisting.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, [key]);
  return [value, setValue];
}

const WIDE_QUERY = '(min-width: 1280px)';

/** Re-render when the viewport crosses the wide-layout breakpoint. */
function subscribeWide(callback: () => void): () => void {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

/** Whether the viewport is wide enough to show the navigator beside the editor. */
export function useWideWorkspace(): boolean {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE_QUERY).matches, () => true);
}

/** Subscribe to nothing; the platform does not change during a visit. */
function subscribeNever(): () => void {
  return () => undefined;
}

/** Whether shortcuts should be shown with the Command key. */
export function useIsMac(): boolean {
  return useSyncExternalStore(
    subscribeNever,
    () => /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent),
    () => false,
  );
}

/** Label for the platform's primary modifier key. */
export function modKey(isMac: boolean): string {
  return isMac ? '⌘' : 'Ctrl+';
}
