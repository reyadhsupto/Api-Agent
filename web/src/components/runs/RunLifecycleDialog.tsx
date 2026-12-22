'use client';

import React, { useEffect, useState } from 'react';

import { Button, Modal, Notice, Textarea, cx } from '@/components/ui/primitives';
import {
  COMPLETE_REASONS, PAUSE_REASONS, changeRunLifecycle, isAutomationActive,
  type RunRecord,
} from '@/lib/executionRuns';

/** What the run looks like when it is closed now, for the Complete dialog. */
function closingResult(run: RunRecord): string {
  const { summary } = run;
  if (summary.pending) return `${summary.pending} ${summary.pending === 1 ? 'case' : 'cases'} without a result ${summary.pending === 1 ? 'stays' : 'stay'} not executed and ${summary.pending === 1 ? 'is' : 'are'} reported as not run.`;
  return summary.failed ? `Every case has a result. The run closes with ${summary.failed} failed.` : 'Every case has a result. The run closes as passed.';
}

/**
 * Ask for a reason before pausing or completing a run, and say what changes.
 *
 * Pick a common reason, write one, or both. Pausing always needs a reason;
 * completing needs one while cases are still not executed. A failure keeps
 * the dialog open with the error shown inside it.
 *
 * @param props - The run, the action, and handlers.
 * @returns The dialog element, or nothing while closed.
 */
export default function RunLifecycleDialog({
  projectId, run, action, onClose, onDone,
}: {
  projectId: string;
  run: RunRecord;
  action: 'pause' | 'complete' | null;
  onClose: () => void;
  onDone: (run: RunRecord) => void;
}) {
  const [category, setCategory] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!action) return;
    setCategory(action === 'complete' && !run.summary.pending ? 'Testing finished' : '');
    setDetails('');
    setBusy(false);
    setError(null);
  }, [action, run.summary.pending]);

  const pausing = action === 'pause';
  const reasons = pausing ? PAUSE_REASONS : COMPLETE_REASONS;
  const reasonRequired = pausing || run.summary.pending > 0;
  const needsDetails = category === 'Other';
  const reason = details.trim() || (needsDetails ? '' : category);
  const missing = (reasonRequired && !reason) || (needsDetails && !details.trim());
  const automationActive = isAutomationActive(run.status);

  /** Close unless the change is still being saved. */
  function close(): void {
    if (!busy) onClose();
  }

  /** Save the change and hand the updated run back. */
  async function submit(): Promise<void> {
    if (!action || missing) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await changeRunLifecycle(projectId, run.id, action, reason, category === 'Other' ? '' : category));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change the run.');
      setBusy(false);
    }
  }

  const effects = pausing ? [
    `Results so far are kept: ${run.summary.executed} of ${run.summary.total} cases executed.`,
    automationActive ? 'Automation stops after the case it is running now. Resuming continues from the next case.' : '',
    'Testers cannot record or change results until the run is resumed.',
  ] : [
    closingResult(run),
    automationActive ? 'Automation stops after the case it is running now.' : '',
    'Results are locked. You can reopen the run later.',
  ];

  return (
    <Modal
      open={Boolean(action)}
      title={pausing ? 'Pause test run' : 'Complete test run'}
      onClose={close}
      footer={(
        <>
          <Button small autoFocus onClick={close} disabled={busy}>Cancel</Button>
          <Button small tone="primary" icon={pausing ? 'pause' : 'check'} loading={busy} disabled={busy || missing} onClick={() => void submit()}>
            {busy ? 'Saving…' : pausing ? 'Pause run' : 'Complete run'}
          </Button>
        </>
      )}
    >
      <div className="space-y-4 text-body-sm text-text-dim">
        <p className="break-words font-semibold text-text">{run.name}</p>
        <ul className="list-disc space-y-0.5 pl-5 text-caption">
          {effects.filter(Boolean).map((line) => <li key={line}>{line}</li>)}
        </ul>
        <fieldset>
          <legend className="text-caption font-semibold text-text-dim">
            Reason {reasonRequired ? <span className="font-normal text-text-mute">(required)</span> : <span className="font-normal text-text-mute">(optional)</span>}
          </legend>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {reasons.map((item) => (
              <button key={item} type="button" aria-pressed={category === item} onClick={() => setCategory(category === item ? '' : item)}
                className={cx('rounded-pill border px-2.5 py-1 text-caption font-semibold transition-colors',
                  category === item ? 'border-accent bg-accent-soft text-accent' : 'border-line text-text-dim hover:border-line-strong hover:text-text')}>
                {item}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="block text-caption font-semibold text-text-dim">
          <span className="mb-1 block">Details {needsDetails ? <span className="font-normal text-text-mute">(required for Other)</span> : <span className="font-normal text-text-mute">(optional when a reason is picked)</span>}</span>
          <Textarea rows={3} value={details} onChange={(event) => setDetails(event.target.value)} maxLength={2000}
            placeholder={pausing ? 'Team moved to the payments hotfix; back after Friday' : 'Product called off the December release; moving to the January train'} />
        </label>
        <p className="text-micro text-text-mute">The reason shows on the run, in the run list, and in the run&apos;s Activity.</p>
        {error ? <Notice tone="bad" inline>{error}</Notice> : null}
      </div>
    </Modal>
  );
}
