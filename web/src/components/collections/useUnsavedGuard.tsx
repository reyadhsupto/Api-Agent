'use client';

import React, { useEffect, useRef, useState } from 'react';

import { Button, Modal } from '@/components/ui/primitives';

/**
 * Ask before an action would drop unsaved changes.
 *
 * Also warns when the browser tab is closed or reloaded with changes.
 *
 * @param dirty - Whether there are unsaved changes.
 * @returns A guard that runs an action now or after confirmation, and the dialog to render.
 */
export function useUnsavedGuard(dirty: boolean) {
  const [pending, setPending] = useState<(() => void) | null>(null);
  const dirtyRef = useRef(dirty);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  /** Run the action, asking first when there are unsaved changes. */
  const guard = (action: () => void) => {
    if (dirtyRef.current) setPending(() => action);
    else action();
  };

  const dialog = (
    <Modal
      open={Boolean(pending)}
      title="Discard unsaved changes?"
      description="Your edits to this item have not been saved."
      onClose={() => setPending(null)}
      footer={(
        <>
          <Button small onClick={() => setPending(null)}>Keep editing</Button>
          <Button
            small
            tone="danger"
            onClick={() => {
              const action = pending;
              setPending(null);
              action?.();
            }}
          >
            Discard changes
          </Button>
        </>
      )}
    >
      <p className="text-body-sm text-text-dim">Leave without saving, or go back and save first.</p>
    </Modal>
  );

  return { guard, dialog };
}

/**
 * Keep the selected record's ID in the page URL as `?id=`.
 *
 * @param id - Selected ID, or null to remove it.
 */
export function writeSelectedId(id: string | null): void {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set('id', id);
  else url.searchParams.delete('id');
  window.history.replaceState(window.history.state, '', url.pathname + url.search);
}

/** Read the `?id=` of the page URL. */
export function readSelectedId(): string | null {
  return new URLSearchParams(window.location.search).get('id');
}
