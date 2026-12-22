'use client';

import React, { useEffect, useState } from 'react';

import { Button, Modal, Notice } from '@/components/ui/primitives';

/** What a confirmation dialog needs to describe one destructive action. */
export interface ConfirmDialogProps {
  /** Whether the dialog is shown. */
  open: boolean;
  /** Short heading, for example "Delete test run". */
  title: string;
  /** Name of the item being acted on, shown in bold. */
  subject: string;
  /** What the action removes. */
  removes: string[];
  /** What the action leaves in place. */
  keeps?: string[];
  /** Highlighted extra caution, for example while automation is running. */
  warning?: string | null;
  /** Label of the confirm button, for example "Delete run". */
  confirmLabel: string;
  /** Perform the action; a thrown error is shown in the dialog. */
  onConfirm: () => Promise<void>;
  /** Close without acting. */
  onClose: () => void;
}

/**
 * Ask before a destructive action, saying exactly what it removes and keeps.
 *
 * Cancel has focus when the dialog opens, so Enter does not confirm by
 * accident. A failure keeps the dialog open with the error shown inside it.
 *
 * @param props - Dialog content and handlers.
 * @returns The dialog element, or nothing while closed.
 */
export default function ConfirmDialog({
  open, title, subject, removes, keeps = [], warning, confirmLabel, onConfirm, onClose,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setBusy(false);
      setError(null);
    }
  }, [open]);

  /** Close unless the action is still in progress. */
  function close(): void {
    if (!busy) onClose();
  }

  /** Run the action and report a failure inside the dialog. */
  async function confirm(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not complete this action.');
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={title}
      onClose={close}
      footer={(
        <>
          <Button small autoFocus onClick={close} disabled={busy}>Cancel</Button>
          <Button small tone="danger" icon="trash" loading={busy} disabled={busy} onClick={() => void confirm()}>
            {busy ? 'Deleting…' : confirmLabel}
          </Button>
        </>
      )}
    >
      <div className="space-y-3 text-body-sm text-text-dim">
        <p className="break-words font-semibold text-text">{subject}</p>
        {warning ? (
          <p className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-caption font-semibold text-text">{warning}</p>
        ) : null}
        <div>
          <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">Deletes</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {removes.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
        {keeps.length ? (
          <div>
            <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">Stays</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {keeps.map((line) => <li key={line}>{line}</li>)}
            </ul>
          </div>
        ) : null}
        <p className="text-caption text-text-mute">This cannot be undone.</p>
        {error ? <Notice tone="bad" inline>{error}</Notice> : null}
      </div>
    </Modal>
  );
}
