'use client';

import React from 'react';

import { Button, Modal } from '@/components/ui/primitives';

/** One keyboard shortcut and what it does. */
export interface Shortcut {
  keys: string;
  action: string;
}

/**
 * List the API Workspace keyboard shortcuts.
 *
 * @param props - Open state, the shortcuts, and the close handler.
 * @returns Dialog element, or nothing while closed.
 */
export default function ShortcutsDialog({
  open,
  shortcuts,
  onClose,
}: {
  open: boolean;
  shortcuts: Shortcut[];
  onClose: () => void;
}) {
  return (
    <Modal open={open} title="Keyboard shortcuts" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2">
        {shortcuts.map((shortcut) => (
          <React.Fragment key={shortcut.action}>
            <dt>
              <kbd className="rounded border border-line-strong bg-panel-alt px-1.5 py-0.5 font-mono text-caption text-text">{shortcut.keys}</kbd>
            </dt>
            <dd className="text-body-sm text-text-dim">{shortcut.action}</dd>
          </React.Fragment>
        ))}
      </dl>
    </Modal>
  );
}
