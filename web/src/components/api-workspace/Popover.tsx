'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { cx } from '@/components/ui/primitives';

/**
 * Render a small floating panel anchored under a trigger.
 *
 * The panel is portalled to the body with fixed positioning, so scrolling
 * panes cannot clip it. It closes on an outside pointer press, Escape (which
 * returns focus to the trigger), resize, or scroll.
 *
 * @param props - Trigger renderer, panel content, alignment, width, and role.
 * @returns The trigger, plus the panel while open.
 */
export default function Popover({
  trigger,
  children,
  align = 'end',
  width = 'w-56',
  role = 'menu',
  label,
}: {
  /** Render the trigger; spread the given props onto the trigger button. */
  trigger: (props: {
    ref: React.Ref<HTMLButtonElement>;
    onClick: () => void;
    'aria-expanded': boolean;
    'aria-haspopup': 'menu' | 'dialog';
  }) => React.ReactNode;
  /** Panel content; call close() after a choice. */
  children: (close: () => void) => React.ReactNode;
  align?: 'start' | 'end';
  width?: string;
  role?: 'menu' | 'dialog';
  label: string;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left?: number; right?: number }>({ top: 0 });

  /** Close the panel. */
  const close = () => setOpen(false);

  /** Open below the trigger, or close when already open. */
  const toggle = () => {
    if (open) {
      close();
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setPosition(align === 'end'
        ? { top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) }
        : { top: rect.bottom + 4, left: Math.max(8, rect.left) });
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return undefined;
    const first = panelRef.current?.querySelector<HTMLElement>('[role^="menuitem"],button,input,select');
    first?.focus({ preventScroll: true });
    const onPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!panelRef.current?.contains(event.target) && !triggerRef.current?.contains(event.target)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
      triggerRef.current?.focus();
    };
    const onViewport = (event: Event) => {
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) return;
      close();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onViewport);
    window.addEventListener('scroll', onViewport, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onViewport);
      window.removeEventListener('scroll', onViewport, true);
    };
  }, [open]);

  /** Move between menu items with the arrow keys. */
  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (role !== 'menu' || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    const items = [...(panelRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') || [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    items[(index + step + items.length) % items.length]?.focus();
  };

  return (
    <>
      {trigger({ ref: triggerRef, onClick: toggle, 'aria-expanded': open, 'aria-haspopup': role })}
      {open ? createPortal(
        <div
          ref={panelRef}
          role={role}
          aria-label={label}
          onKeyDown={onPanelKeyDown}
          style={position}
          className={cx(
            'fixed z-[100] max-h-[min(22rem,calc(100dvh-1rem))] overflow-y-auto rounded-lg border border-line-strong bg-elevated p-1 shadow-3',
            width,
          )}
        >
          {children(close)}
        </div>,
        document.body,
      ) : null}
    </>
  );
}

/** Shared classes for one row inside a Popover menu. */
export const POPOVER_ITEM = cx(
  'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-body-sm text-text transition-colors',
  'hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40',
);
