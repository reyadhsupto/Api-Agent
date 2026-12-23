'use client';

import React from 'react';

import { Button } from '@/components/ui/primitives';

export interface BulkActionBarProps {
  /** Checked cases. */
  count: number;
  /** Cases the current filters show. */
  matching: number;
  /** Checked cases the current filters show. */
  checkedMatching: number;
  busy: boolean;
  onSelectAllMatching: () => void;
  onRun: () => void;
  onExport: () => void;
  onDelete: () => void;
  onClear: () => void;
}

/**
 * Render the sticky bar for checked cases.
 *
 * It appears only while cases are checked, so bulk and destructive actions stay
 * out of the way until a user has chosen what they apply to.
 *
 * @param props - Selection counts and handlers.
 * @returns Bar element, or null with nothing checked.
 */
export default function BulkActionBar({
  count, matching, checkedMatching, busy, onSelectAllMatching, onRun, onExport, onDelete, onClear,
}: BulkActionBarProps) {
  if (count === 0) return null;
  return (
    <div
      role="region"
      aria-label="Actions for checked cases"
      className="sticky bottom-3 z-20 mx-auto mt-3 flex w-fit max-w-full flex-wrap items-center gap-2 rounded-lg border border-line-strong bg-elevated px-3 py-2 shadow-3"
    >
      <span className="text-body-sm font-semibold text-text" aria-live="polite">
        {String(count) + ' checked'}
        {count > checkedMatching ? (
          <span className="font-normal text-text-mute">{' · ' + String(count - checkedMatching) + ' hidden by filters'}</span>
        ) : null}
      </span>
      {checkedMatching < matching ? (
        <button type="button" className="text-caption font-semibold text-accent hover:underline" onClick={onSelectAllMatching}>
          {'Check all ' + String(matching) + ' matching'}
        </button>
      ) : null}
      <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />
      <Button small tone="primary" icon="play" disabled={busy} onClick={onRun}>Run</Button>
      <Button small icon="download" disabled={busy} onClick={onExport}>Export CSV</Button>
      <Button small tone="danger" icon="trash" disabled={busy} onClick={onDelete}>Delete…</Button>
      <Button small tone="ghost" onClick={onClear}>Clear</Button>
    </div>
  );
}
