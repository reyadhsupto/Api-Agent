'use client';

import React, { useEffect, useState } from 'react';

import { Button, Modal, Notice, Select, Textarea } from '@/components/ui/primitives';
import { STATUSES_NEEDING_NOTE, type Bug, type BugAction } from '@/lib/bugs';

/** Prompt text for the note, by target status. */
const NOTE_PROMPT: Record<string, { title: string; label: string; placeholder: string }> = {
  Closed: { title: 'Close', label: 'Resolution', placeholder: 'Retested on build 2.4.1; the checkout returns 200 now.' },
  "Won't fix": { title: "Won't fix", label: 'Why it will not be fixed', placeholder: 'Works as designed; product confirmed gift cards cannot be split.' },
  Duplicate: { title: 'Mark duplicate', label: 'Note', placeholder: 'Same root cause as the payment timeout.' },
  Reopened: { title: 'Reopen', label: 'Why it is reopened', placeholder: 'Still fails on build 2.4.1 with a 502.' },
};

/**
 * Move a bug to another status. Closing, Won't fix, Duplicate, and Reopen
 * need a note; Duplicate also needs the bug it duplicates. Other moves can
 * carry an optional note.
 *
 * @param props - The bug, the chosen action, other bugs, and handlers.
 * @returns The dialog element.
 */
export default function BugStatusDialog({ bug, action, bugs, onClose, onSubmit }: {
  bug: Bug | null;
  action: BugAction | null;
  bugs: Bug[];
  onClose: () => void;
  onSubmit: (note: string, duplicateOf: string) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const [duplicateOf, setDuplicateOf] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = Boolean(bug && action);

  useEffect(() => {
    if (!open) return;
    setNote('');
    setDuplicateOf('');
    setBusy(false);
    setError(null);
  }, [open]);

  if (!bug || !action) return null;
  const needsNote = STATUSES_NEEDING_NOTE.includes(action.to);
  const prompt = NOTE_PROMPT[action.to] || { title: action.label, label: 'Note (optional)', placeholder: '' };
  const duplicate = action.to === 'Duplicate';
  const ready = (!needsNote || note.trim()) && (!duplicate || duplicateOf) && !busy;

  /** Apply the move; keep the dialog open with the error if it fails. */
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(note.trim(), duplicateOf);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change the status.');
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      title={`${prompt.title}: ${bug.key}`}
      description={`${bug.status} to ${action.to}. The note is kept in the bug history.`}
      footer={(
        <>
          <Button small onClick={onClose} disabled={busy}>Cancel</Button>
          <Button small tone="primary" loading={busy} disabled={!ready} onClick={() => void submit()}>{action.label}</Button>
        </>
      )}
    >
      <div className="space-y-3">
        <p className="truncate text-caption font-semibold text-text">{bug.title}</p>
        {error ? <Notice tone="bad">{error}</Notice> : null}
        {duplicate ? (
          <label className="block text-caption font-semibold text-text-dim"><span className="mb-1 block">Duplicate of</span>
            <Select value={duplicateOf} onChange={(event) => setDuplicateOf(event.target.value)}>
              <option value="">Choose the original bug</option>
              {bugs.filter((item) => item.id !== bug.id).map((item) => <option key={item.id} value={item.id}>{item.key} · {item.title}</option>)}
            </Select>
          </label>
        ) : null}
        <label className="block text-caption font-semibold text-text-dim"><span className="mb-1 block">{prompt.label}</span>
          <Textarea rows={3} value={note} maxLength={4000} onChange={(event) => setNote(event.target.value)} placeholder={prompt.placeholder} autoFocus />
        </label>
        {needsNote && !note.trim() ? <p className="text-micro text-text-mute">A note is required for this step.</p> : null}
      </div>
    </Modal>
  );
}
