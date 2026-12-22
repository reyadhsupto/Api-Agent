'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

import Icon from '@/components/ui/Icon';
import type { ToastPayload } from './toast';

interface ToastItem extends ToastPayload {
  id: number;
}

/** Render and manage transient app-wide success and error feedback. */
export default function ToastViewport() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);

  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<ToastPayload>).detail;
      if (!detail?.message) return;
      const item = { ...detail, id: ++nextId.current };
      setItems((current) => [...current.slice(-2), item]);
    };
    window.addEventListener('aa-toast', receive);
    return () => window.removeEventListener('aa-toast', receive);
  }, []);

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  if (items.length === 0) return null;
  return (
    <div className="pointer-events-none fixed right-4 top-4 z-[120] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
      {items.map((item) => (
        <ToastCard key={item.id} item={item} onDismiss={dismiss} />
      ))}
    </div>
  );
}

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const remaining = useRef(3000);
  const startedAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pauseReasons = useRef(new Set<string>());
  const [paused, setPaused] = useState(false);

  const schedule = useCallback(() => {
    if (timer.current || pauseReasons.current.size > 0) return;
    startedAt.current = Date.now();
    timer.current = setTimeout(() => {
      timer.current = null;
      onDismiss(item.id);
    }, remaining.current);
  }, [item.id, onDismiss]);

  const pause = useCallback((reason: string) => {
    pauseReasons.current.add(reason);
    setPaused(true);
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current));
  }, []);

  const resume = useCallback((reason: string) => {
    pauseReasons.current.delete(reason);
    if (pauseReasons.current.size === 0) {
      setPaused(false);
      schedule();
    }
  }, [schedule]);

  useEffect(() => {
    schedule();
    return () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [schedule]);

  return (
    <div
      role={item.tone === 'error' ? 'alert' : 'status'}
      aria-live={item.tone === 'error' ? 'assertive' : 'polite'}
      onPointerEnter={() => pause('hover')}
      onPointerLeave={() => resume('hover')}
      onPointerDown={() => pause('press')}
      onPointerUp={() => resume('press')}
      onPointerCancel={() => resume('press')}
      onFocus={() => pause('focus')}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) resume('focus');
      }}
      className={`aa-toast pointer-events-auto relative overflow-hidden rounded-lg border bg-elevated px-3.5 py-3 shadow-3 animate-[aa-toast-in_180ms_ease-out] focus-within:ring-2 focus-within:ring-accent/35 ${item.tone === 'success' ? 'border-ok/50' : 'border-bad/55'}`}
    >
      <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${item.tone === 'success' ? 'bg-ok' : 'bg-bad'}`} />
      <div className="flex items-start gap-2.5 pl-1">
        <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${item.tone === 'success' ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'}`}>
          <Icon name={item.tone === 'success' ? 'check' : 'alert'} size={13} />
        </span>
        <p className="min-w-0 flex-1 text-body-sm leading-relaxed text-text">{item.message}</p>
        <button
          type="button"
          aria-label="Dismiss notification"
          onClick={() => onDismiss(item.id)}
          className="-mr-1 -mt-1 rounded p-1 text-text-mute hover:bg-hover hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Icon name="close" size={13} />
        </button>
      </div>
      <div
        style={{ animationPlayState: paused ? 'paused' : 'running' }}
        className={`aa-toast-progress absolute inset-x-0 bottom-0 h-[2px] origin-left ${item.tone === 'success' ? 'bg-ok' : 'bg-bad'}`}
      />
    </div>
  );
}
