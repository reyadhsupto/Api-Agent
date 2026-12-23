'use client';

import React, { useEffect, useRef, useSyncExternalStore } from 'react';

import { useStoredNumber } from '@/components/api-workspace/useLayoutPrefs';
import Icon from '@/components/ui/Icon';
import { Drawer } from '@/components/ui/primitives';

const LIST_MIN = 240;
const LIST_MAX = 416;
const LIST_DEFAULT = 288;

/**
 * Follow a CSS media query.
 *
 * @param query - Media query text.
 * @param serverValue - Value used for the server render and hydration.
 * @returns Whether the query matches.
 */
export function useMediaQuery(query: string, serverValue = true): boolean {
  return useSyncExternalStore(
    (callback) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', callback);
      return () => list.removeEventListener('change', callback);
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

/** Whether the viewport is wide enough to show a list beside its detail. */
export function useSplitLayout(): boolean {
  return useMediaQuery('(min-width: 1024px)');
}

/**
 * Call a handler for every pointer move while a drag that started on the element lasts.
 *
 * @param onMove - Called with each pointer move.
 * @returns Pointer-down handler to spread on the drag handle.
 */
export function useDrag(onMove: (event: PointerEvent) => void) {
  const moveRef = useRef(onMove);
  useEffect(() => {
    moveRef.current = onMove;
  });
  return {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const target = event.currentTarget;
      target.setPointerCapture(event.pointerId);
      document.body.style.userSelect = 'none';
      const move = (moveEvent: PointerEvent) => moveRef.current(moveEvent);
      const up = () => {
        target.removeEventListener('pointermove', move);
        target.removeEventListener('pointerup', up);
        target.removeEventListener('pointercancel', up);
        document.body.style.userSelect = '';
      };
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', up);
      target.addEventListener('pointercancel', up);
    },
  };
}

/**
 * Lay out a full-height page as a list beside the selected item's detail.
 *
 * The list can be dragged between 15 and 26rem and its width is kept in
 * localStorage. Below 1024px the list opens as a drawer from a button above
 * the detail.
 *
 * @param props - Storage key, list and detail content, and drawer state.
 * @returns Full-height two-pane element.
 */
export default function MasterDetail({
  storageKey,
  listLabel,
  list,
  detail,
  listOpen,
  onListOpenChange,
  currentLabel,
}: {
  storageKey: string;
  /** Name of the list, such as "Suites", for the narrow-layout button. */
  listLabel: string;
  list: React.ReactNode;
  detail: React.ReactNode;
  listOpen: boolean;
  onListOpenChange: (open: boolean) => void;
  /** Name of the selected item, shown beside the narrow-layout button. */
  currentLabel?: string;
}) {
  const split = useSplitLayout();
  const [width, setWidth] = useStoredNumber(storageKey, LIST_DEFAULT, LIST_MIN, LIST_MAX);
  const shellRef = useRef<HTMLDivElement>(null);
  const drag = useDrag((event) => {
    const left = shellRef.current?.getBoundingClientRect().left ?? 0;
    setWidth(event.clientX - left);
  });

  return (
    <div ref={shellRef} className="flex h-full min-h-0">
      {split ? (
        <>
          <aside className="flex min-h-0 shrink-0 flex-col border-r border-line bg-panel" style={{ width }}>
            {list}
          </aside>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={'Resize ' + listLabel.toLowerCase()}
            aria-valuemin={LIST_MIN}
            aria-valuemax={LIST_MAX}
            aria-valuenow={Math.round(width)}
            tabIndex={0}
            title="Drag to resize. Double-click to reset."
            onDoubleClick={() => setWidth(LIST_DEFAULT)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault();
                setWidth(width + (event.key === 'ArrowRight' ? 16 : -16));
              }
            }}
            {...drag}
            className="relative z-10 -ml-[3px] w-[5px] shrink-0 cursor-col-resize touch-none outline-none transition-colors hover:bg-accent/40 focus-visible:bg-accent/60"
          />
        </>
      ) : (
        <Drawer open={listOpen} title={listLabel} hideHeader side="left" width="max-w-[22rem]" onClose={() => onListOpenChange(false)}>
          {list}
        </Drawer>
      )}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
        {split ? null : (
          <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-panel px-2">
            <button
              type="button"
              onClick={() => onListOpenChange(true)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2 text-caption font-semibold text-text-dim hover:bg-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            >
              <Icon name="layers" size={13} />
              {listLabel}
            </button>
            {currentLabel ? <span className="min-w-0 truncate text-caption text-text-mute">{currentLabel}</span> : null}
          </div>
        )}
        {detail}
      </section>
    </div>
  );
}
