'use client';

import React from 'react';

import { Button, Modal, Notice } from '@/components/ui/primitives';
import type { FlowStep, SavedRequest } from '@/types/api';

import { requestCopyOf, requestDiff } from './stepModel';

/** Render one side of a change, with a placeholder for nothing. */
function Side({ text, label }: { text: string; label: string }) {
  return (
    <div className="min-w-0">
      <p className="mb-0.5 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">{label}</p>
      <pre className="aa-scroll aa-wrap-anywhere max-h-40 overflow-auto rounded border border-code-border bg-code-bg px-2 py-1 font-mono text-micro text-text">
        {text || '(none)'}
      </pre>
    </div>
  );
}

/**
 * Preview and apply a refresh of a step's request from its saved request.
 *
 * Only the request copy changes; the step's checks, values from earlier
 * steps and description stay as they are.
 *
 * @param props - Step, its saved request (missing when deleted), and handlers.
 * @returns Confirmation dialog.
 */
export default function RefreshStepDialog({
  open, step, position, saved, onClose, onApply,
}: {
  open: boolean;
  step: FlowStep | null;
  position: number;
  saved: SavedRequest | undefined;
  onClose: () => void;
  onApply: () => void;
}) {
  const changes = step && saved ? requestDiff(requestCopyOf(step.endpoint), saved) : [];
  return (
    <Modal
      open={open}
      wide
      title={'Refresh step ' + String(position) + ' from its saved request?'}
      description={saved ? 'Copies "' + saved.name + '" from API Workspace into this step. Checks and values from earlier steps are kept.' : undefined}
      onClose={onClose}
      footer={(
        <>
          <Button small onClick={onClose}>Cancel</Button>
          <Button small tone="primary" icon="refresh" disabled={!saved || changes.length === 0} onClick={onApply}>
            Refresh step
          </Button>
        </>
      )}
    >
      {!saved ? (
        <Notice tone="warn" inline>The saved request no longer exists, so this step cannot be refreshed.</Notice>
      ) : changes.length === 0 ? (
        <p className="text-caption text-text-dim">This step already matches its saved request.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {changes.map((change) => (
            <li key={change.field}>
              <p className="mb-1 text-body-sm font-semibold capitalize text-text">{change.field}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <Side label="In this step" text={change.before} />
                <Side label="Saved request" text={change.after} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-caption text-text-mute">Save the case afterwards to keep the change.</p>
    </Modal>
  );
}
