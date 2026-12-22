'use client';

import React, { useEffect, useState } from 'react';

import { Button, Modal, Notice, Spinner } from '@/components/ui/primitives';
import {
  cascadeDeleteMessage, cascadeKindLabel, deleteCascadeTarget, fetchCascadeImpact,
  type CascadeImpact, type CascadeTarget,
} from '@/lib/cascadeDelete';

/** One labelled list in the dialog; nothing is shown when it is empty. */
function Section({ label, lines }: { label: string; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div>
      <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">{label}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {lines.map((line) => <li key={line} className="break-words">{line}</li>)}
      </ul>
    </div>
  );
}

/**
 * Confirm deleting a revision or case collection together with its cases.
 *
 * The dialog first asks the backend for the impact, then lists what is
 * deleted, which revision becomes the latest again, which suites, plans,
 * requirements, revisions, and bugs lose cases, and what stays. Cancel has
 * focus, so Enter does not delete. A failure keeps the dialog open.
 *
 * @param props - Project, target, and handlers.
 * @returns The dialog element, or nothing while closed.
 */
export default function CascadeDeleteDialog({
  projectId, target, onClose, onDeleted,
}: {
  projectId: string;
  target: CascadeTarget | null;
  onClose: () => void;
  onDeleted: (target: CascadeTarget, deletedCases: number) => void | Promise<void>;
}) {
  const [impact, setImpact] = useState<CascadeImpact | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target || !projectId) return;
    let live = true;
    setImpact(null); setLoadError(null); setError(null); setBusy(false);
    fetchCascadeImpact(projectId, target)
      .then((result) => { if (live) setImpact(result); })
      .catch((caught) => { if (live) setLoadError(caught instanceof Error ? caught.message : 'Could not check what depends on it.'); });
    return () => { live = false; };
  }, [projectId, target]);

  /** Close unless the delete is still running. */
  function close(): void {
    if (!busy) onClose();
  }

  /** Delete and hand the result back; a failure is shown inside the dialog. */
  async function confirm(): Promise<void> {
    if (!target) return;
    setBusy(true); setError(null);
    try {
      const result = await deleteCascadeTarget(projectId, target);
      await onDeleted(target, result.cases);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete it.');
      setBusy(false);
    }
  }

  const message = impact ? cascadeDeleteMessage(impact) : null;
  const hiddenNames = impact ? impact.cases.total - impact.cases.names.length : 0;

  return (
    <Modal
      open={Boolean(target)}
      title={message?.title || (target ? `Delete ${cascadeKindLabel(target.kind)}` : '')}
      onClose={close}
      footer={(
        <>
          <Button small autoFocus onClick={close} disabled={busy}>Cancel</Button>
          <Button small tone="danger" icon="trash" loading={busy} disabled={busy || !impact} onClick={() => void confirm()}>
            {busy ? 'Deleting…' : message?.confirmLabel || 'Delete'}
          </Button>
        </>
      )}
    >
      <div className="space-y-3 text-body-sm text-text-dim">
        <p className="break-words font-semibold text-text">{impact?.name || target?.name}</p>
        {loadError ? <Notice tone="bad" inline>{loadError}</Notice> : null}
        {!impact && !loadError ? <Spinner label="Checking what depends on it" /> : null}
        {message ? (
          <>
            {message.warnings.map((line) => (
              <p key={line} className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-caption font-semibold text-text">{line}</p>
            ))}
            <Section label="Deletes" lines={message.deletes} />
            {impact && impact.cases.names.length ? (
              <details className="rounded-md border border-line-soft bg-panel-alt px-3 py-2 text-caption">
                <summary className="cursor-pointer font-semibold text-text">Show the cases</summary>
                <ul className="aa-scroll mt-2 max-h-40 space-y-0.5 overflow-y-auto">
                  {impact.cases.names.map((name, index) => <li key={`${index}-${name}`} className="truncate" title={name}>{name}</li>)}
                  {hiddenNames > 0 ? <li className="text-text-mute">and {hiddenNames} more</li> : null}
                </ul>
              </details>
            ) : null}
            <Section label="Becomes the latest" lines={message.rollsBack} />
            <Section label="Loses these cases" lines={message.updates} />
            <Section label="Stays" lines={message.stays} />
            <p className="text-caption text-text-mute">This cannot be undone.</p>
          </>
        ) : null}
        {error ? <Notice tone="bad" inline>{error}</Notice> : null}
      </div>
    </Modal>
  );
}
