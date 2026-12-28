'use client';

import React, { useEffect, useRef } from 'react';

import { Drawer, cx } from '@/components/ui/primitives';

import { useStoredNumber } from './useLayoutPrefs';

const NAV_DEFAULT = 272;
const NAV_MIN = 224;
const NAV_MAX = 448;
const SPLIT_DEFAULT = 0.5;
const SPLIT_MIN = 0.25;
const SPLIT_MAX = 0.75;

/**
 * Track a pointer drag on a divider and report each new position.
 *
 * @param onMove - Receives the pointer event for every move while dragging.
 * @returns Pointer handlers for the divider element.
 */
function useDrag(onMove: (event: PointerEvent) => void) {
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
 * Lay out the API workbench: the collections navigator beside a vertical
 * split of request editor over response.
 *
 * The navigator can be dragged between 14 and 28rem or folded to a rail;
 * the split can be dragged between 25 and 75 percent, reset with a double
 * click, and moved with the arrow keys. Sizes are kept in localStorage.
 * Below the wide breakpoint the navigator opens as a drawer instead.
 *
 * @param props - Pane contents, layout mode, and drawer state.
 * @returns Full-height workbench element.
 */
export default function WorkspaceShell({
  wide,
  navigator,
  rail,
  navCollapsed,
  navOpen,
  onNavOpenChange,
  tabsBar,
  request,
  response,
  responseMaximized,
  empty,
  main,
}: {
  wide: boolean;
  navigator: React.ReactNode;
  /** Content of the folded navigator rail. */
  rail: React.ReactNode;
  navCollapsed: boolean;
  /** Drawer state below the wide breakpoint. */
  navOpen: boolean;
  onNavOpenChange: (open: boolean) => void;
  tabsBar: React.ReactNode;
  request: React.ReactNode;
  response: React.ReactNode;
  responseMaximized: boolean;
  /** Shown instead of the split when no request is open. */
  empty?: React.ReactNode;
  /** Shown instead of everything below the tab strip, such as the Runner. */
  main?: React.ReactNode;
}) {
  const [navWidth, setNavWidth] = useStoredNumber('aa-api-nav-width', NAV_DEFAULT, NAV_MIN, NAV_MAX);
  const [split, setSplit] = useStoredNumber('aa-api-split', SPLIT_DEFAULT, SPLIT_MIN, SPLIT_MAX);
  const shellRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);

  const navDrag = useDrag((event) => {
    const left = shellRef.current?.getBoundingClientRect().left ?? 0;
    setNavWidth(event.clientX - left);
  });
  const splitDrag = useDrag((event) => {
    const rect = splitRef.current?.getBoundingClientRect();
    if (rect && rect.height > 0) setSplit((event.clientY - rect.top) / rect.height);
  });

  return (
    <div ref={shellRef} className="flex min-h-0 flex-1">
      {wide ? (
        navCollapsed ? (
          <aside className="flex w-10 shrink-0 flex-col items-center gap-1 border-r border-line bg-panel py-1.5">{rail}</aside>
        ) : (
          <>
            <aside className="flex min-h-0 shrink-0 flex-col border-r border-line" style={{ width: navWidth }}>
              {navigator}
            </aside>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize collections"
              aria-valuemin={NAV_MIN}
              aria-valuemax={NAV_MAX}
              aria-valuenow={Math.round(navWidth)}
              tabIndex={0}
              title="Drag to resize. Double-click to reset."
              onDoubleClick={() => setNavWidth(NAV_DEFAULT)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  event.preventDefault();
                  setNavWidth(navWidth + (event.key === 'ArrowRight' ? 16 : -16));
                }
              }}
              {...navDrag}
              className="relative z-10 -ml-[3px] w-[5px] shrink-0 cursor-col-resize touch-none outline-none transition-colors hover:bg-accent/40 focus-visible:bg-accent/60"
            />
          </>
        )
      ) : (
        <Drawer
          open={navOpen}
          title="Collections"
          hideHeader
          side="left"
          width="max-w-[22rem]"
          onClose={() => onNavOpenChange(false)}
        >
          {navigator}
        </Drawer>
      )}

      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
        {tabsBar}
        {main ? (
          <div className="min-h-0 flex-1 overflow-hidden">{main}</div>
        ) : empty ? (
          <div className="aa-scroll min-h-0 flex-1 overflow-y-auto">{empty}</div>
        ) : (
          <div ref={splitRef} className="flex min-h-0 flex-1 flex-col">
            {responseMaximized ? null : (
              <>
                <div className="min-h-0 overflow-hidden" style={{ flexBasis: `${split * 100}%`, flexGrow: 0, flexShrink: 0 }}>
                  {request}
                </div>
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label="Resize request and response"
                  aria-valuemin={SPLIT_MIN * 100}
                  aria-valuemax={SPLIT_MAX * 100}
                  aria-valuenow={Math.round(split * 100)}
                  tabIndex={0}
                  title="Drag to resize. Double-click to reset."
                  onDoubleClick={() => setSplit(SPLIT_DEFAULT)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                      event.preventDefault();
                      setSplit(split + (event.key === 'ArrowDown' ? 0.05 : -0.05));
                    }
                  }}
                  {...splitDrag}
                  className={cx(
                    'group relative z-10 flex h-[7px] shrink-0 cursor-row-resize touch-none items-center justify-center border-y border-line bg-panel outline-none',
                    'hover:bg-accent-soft focus-visible:bg-accent-soft',
                  )}
                >
                  <span aria-hidden="true" className="h-[3px] w-8 rounded-pill bg-line-strong group-hover:bg-accent" />
                </div>
              </>
            )}
            <div className="min-h-0 flex-1 overflow-hidden">{response}</div>
          </div>
        )}
      </section>
    </div>
  );
}

