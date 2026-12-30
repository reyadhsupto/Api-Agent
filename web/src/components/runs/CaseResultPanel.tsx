'use client';

import React from 'react';
import Link from 'next/link';

import { Badge, Button, MethodBadge, StatusPill, Textarea, cx } from '@/components/ui/primitives';
import {
  KIND_LABEL, STATUS_LABEL, STATUS_TONE, VERDICTS, formatWhen, needsReason,
  type RunBug, type RunCaseRow, type Verdict,
} from '@/lib/executionRuns';
import { bugStatusTone } from '@/lib/bugs';
import type { TestCase } from '@/types/api';
import { StepResultDetail, type StepResult } from '@/components/test-cases/flow/StepResults';

/** The verdict being edited for the selected case. */
export interface VerdictDraft {
  status: Verdict | null;
  reason: string;
  remarks: string;
}

const REASON_LABEL: Record<Verdict, string> = {
  passed: '', failed: 'Failure reason', blocked: 'What is blocking it?', skipped: 'Why skip it?',
};
const REASON_PLACEHOLDER: Record<Verdict, string> = {
  passed: '',
  failed: 'What happened instead of the expected result',
  blocked: 'Environment down, missing data, dependency not deployed…',
  skipped: 'Out of scope for this release, covered elsewhere…',
};

/**
 * The selected case of a run: what it checks, the automated result, the
 * tester verdict form, linked bugs, and verdict history.
 *
 * @returns Case panel.
 */
export default function CaseResultPanel({
  row, position, total, testCase, bugs, draft, onDraft, busy, automationActive, locked = '',
  onSave, onClear, onRerun, onLogBug,
}: {
  row: RunCaseRow;
  position: number;
  total: number;
  testCase?: TestCase;
  bugs: RunBug[];
  draft: VerdictDraft;
  onDraft: (draft: VerdictDraft) => void;
  busy: boolean;
  automationActive: boolean;
  /** When set, the run is paused or completed: results are read-only and this says why. */
  locked?: string;
  onSave: (next: boolean) => void;
  onClear: () => void;
  onRerun: () => void;
  onLogBug: () => void;
}) {
  const auto = row.automated;
  const reasonMissing = Boolean(draft.status && needsReason(draft.status) && !draft.reason.trim());
  const history = [...(row.verdict?.history || [])].reverse();
  const failed = row.status === 'failed' || row.status === 'error';

  return (
    <div className="space-y-5">
      <header>
        <p className="text-micro text-text-mute">Case {position} of {total} · {KIND_LABEL[row.case_kind]}</p>
        <h2 className="mt-1 text-body font-bold leading-snug text-text">{row.name}</h2>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Badge tone={STATUS_TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge>
          {row.overridden ? <span className="text-micro text-text-mute">Tester verdict over automated {auto?.status}</span> : null}
          {row.verdict?.by || row.verdict?.at ? <span className="text-micro text-text-mute">Marked {row.verdict?.by ? `by ${row.verdict.by}` : ''} {formatWhen(row.verdict?.at)}</span> : null}
        </div>
        {row.verdict?.failure_reason ? <p className="mt-2 whitespace-pre-wrap rounded-md border border-line-soft bg-panel-alt px-3 py-2 text-caption text-text">{row.verdict.failure_reason}</p> : null}
        {row.verdict?.remarks ? <p className="mt-2 whitespace-pre-wrap text-caption text-text-dim"><span className="font-semibold text-text">Remarks: </span>{row.verdict.remarks}</p> : null}
      </header>

      <section aria-label="What the case checks">
        {testCase?.description ? <p className="whitespace-pre-wrap text-caption leading-5 text-text-dim">{testCase.description}</p> : null}
        {row.case_kind === 'manual' ? (
          testCase?.manual_steps?.length ? (
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-caption text-text">
              {testCase.manual_steps.map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}
            </ol>
          ) : <p className="mt-2 text-caption text-text-mute">No steps were written for this case.</p>
        ) : row.case_kind === 'flow' ? (
          <ol className="mt-2 space-y-1 text-caption">
            {(testCase?.steps || []).map((step, index) => (
              <li key={step.step_id || index} className="flex items-center gap-2">
                <span className="w-4 text-right text-text-mute">{index + 1}</span>
                <MethodBadge method={step.endpoint?.method} />
                <span className="min-w-0 truncate font-mono text-micro text-text-dim">{step.endpoint?.name || step.endpoint?.url}</span>
              </li>
            ))}
          </ol>
        ) : testCase?.request ? (
          <p className="mt-2 flex items-center gap-2 text-caption">
            <MethodBadge method={testCase.request.method} />
            <span className="min-w-0 truncate font-mono text-micro text-text-dim">{testCase.request.url}</span>
          </p>
        ) : null}
        {row.case_kind !== 'manual' && testCase?.expected_status ? <p className="mt-2 text-micro text-text-mute">Expects HTTP {testCase.expected_status}</p> : null}
        {row.case_kind === 'manual' && testCase?.test_data ? (
          <p className="mt-2 whitespace-pre-wrap text-caption text-text-dim"><span className="font-semibold text-text">Test data: </span>{testCase.test_data}</p>
        ) : null}
        {row.case_kind === 'manual' && testCase?.expected_result ? (
          <p className="mt-2 whitespace-pre-wrap text-caption text-text-dim"><span className="font-semibold text-text">Expected: </span>{testCase.expected_result}</p>
        ) : null}
      </section>

      {row.case_kind !== 'manual' ? (
        <section className="rounded-md border border-line-soft p-3" aria-label="Automated result">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-caption font-bold text-text">Automated result</h3>
            {auto ? <Badge tone={auto.status === 'passed' ? 'ok' : auto.status === 'failed' ? 'bad' : 'warn'}>{auto.status}</Badge> : <span className="text-caption text-text-mute">{automationActive ? 'Waiting to run' : 'Not run'}</span>}
            {typeof auto?.http_status === 'number' ? <StatusPill status={auto.http_status} /> : null}
            {typeof auto?.elapsed_ms === 'number' ? <span className="text-micro text-text-mute">{auto.elapsed_ms} ms</span> : null}
            {auto?.rerun ? <span className="text-micro text-text-mute">re-run</span> : null}
            <span className="flex-1" />
            <Button small icon="refresh" disabled={busy || automationActive || row.needs_upload || Boolean(locked)} onClick={onRerun}
              title={locked || (row.needs_upload ? 'This case uploads files; start a new run to choose them' : automationActive ? 'Wait for automation to finish' : undefined)}>Run again</Button>
          </div>
          {auto?.error ? <p className="mt-2 whitespace-pre-wrap text-caption text-bad">{auto.error}</p> : null}
          {auto?.assertions_passed === false ? <p className="mt-2 text-caption text-text-dim">One or more assertions failed.</p> : null}
          {Array.isArray(auto?.steps) && auto.steps.length ? (
            <ol className="mt-2 space-y-1">
              {auto.steps.map((rawStep, index) => {
                const step = rawStep as StepResult & Record<string, unknown>;
                const label = String(step.name || step.endpoint || step.endpoint_name || `Step ${index + 1}`);
                return (
                  <li key={step.step_id || index}>
                    <details className="rounded-md border border-line-soft bg-panel-alt">
                      <summary className="flex cursor-pointer items-center gap-2 px-2.5 py-2 text-caption">
                        <span className="font-mono text-text-mute">{index + 1}</span>
                        {step.method ? <MethodBadge method={step.method} /> : null}
                        <span className="min-w-0 flex-1 truncate font-medium text-text">{label}</span>
                        <Badge tone={step.status === 'passed' ? 'ok' : step.status === 'failed' ? 'bad' : 'neutral'}>{String(step.status || 'pending')}</Badge>
                        {step.response_status ? <StatusPill status={step.response_status} /> : null}
                      </summary>
                      <div className="border-t border-line-soft px-2.5 py-2">
                        <StepResultDetail item={step} summary={false} />
                      </div>
                    </details>
                  </li>
                );
              })}
            </ol>
          ) : null}
          {auto?.at ? <p className="mt-2 text-micro text-text-mute">{formatWhen(auto.at)}</p> : null}
        </section>
      ) : null}

      {locked ? (
        <section aria-label="Tester verdict">
          <h3 className="text-caption font-bold text-text">Tester verdict</h3>
          <p className="mt-2 rounded-md border border-line-soft bg-panel-alt px-3 py-2 text-caption text-text-dim">{locked}</p>
        </section>
      ) : <section aria-label="Tester verdict">
        <h3 className="text-caption font-bold text-text">{row.verdict ? 'Change verdict' : row.case_kind === 'manual' ? 'Record result' : 'Override result'}</h3>
        <div role="radiogroup" aria-label="Verdict" className="mt-2 grid grid-cols-4 gap-1 rounded-md border border-line bg-panel-alt p-1">
          {VERDICTS.map((item) => {
            const active = draft.status === item.id;
            return (
              <button key={item.id} type="button" role="radio" aria-checked={active}
                onClick={() => onDraft({ ...draft, status: item.id })}
                className={cx('flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-caption font-semibold transition-colors',
                  active
                    ? item.id === 'passed' ? 'bg-ok text-on-status' : item.id === 'failed' ? 'bg-bad text-on-status' : item.id === 'blocked' ? 'bg-warn text-on-status' : 'bg-text-dim text-canvas'
                    : 'text-text-dim hover:bg-hover hover:text-text')}>
                {item.label}
                <kbd className={cx('hidden rounded border px-1 font-mono text-[10px] leading-4 sm:inline', active ? 'border-current/40' : 'border-line text-text-mute')}>{item.key.toUpperCase()}</kbd>
              </button>
            );
          })}
        </div>
        {draft.status && needsReason(draft.status) ? (
          <label className="mt-3 block text-caption font-semibold text-text-dim">
            <span className="mb-1 block">{REASON_LABEL[draft.status]} <span className="font-normal text-text-mute">(required)</span></span>
            <Textarea rows={3} value={draft.reason} onChange={(event) => onDraft({ ...draft, reason: event.target.value })} placeholder={REASON_PLACEHOLDER[draft.status]} />
          </label>
        ) : null}
        {draft.status ? (
          <label className="mt-3 block text-caption font-semibold text-text-dim">
            <span className="mb-1 block">Remarks <span className="font-normal text-text-mute">(optional)</span></span>
            <Textarea rows={2} value={draft.remarks} onChange={(event) => onDraft({ ...draft, remarks: event.target.value })} placeholder="Test data used, build, observations" />
          </label>
        ) : <p className="mt-2 text-micro text-text-mute">Pick a verdict to record it. Fail, Blocked, and Skip need a reason.</p>}
        {draft.status ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button small tone="primary" loading={busy} disabled={busy || reasonMissing} onClick={() => onSave(true)}>Save and next</Button>
            <Button small disabled={busy || reasonMissing} onClick={() => onSave(false)}>Save</Button>
            {row.verdict ? <Button small tone="ghost" disabled={busy} onClick={onClear}>Clear verdict</Button> : null}
          </div>
        ) : row.verdict ? <Button small tone="ghost" className="mt-2" disabled={busy} onClick={onClear}>Clear verdict</Button> : null}
      </section>}

      <section aria-label="Bugs">
        <div className="flex items-center gap-2">
          <h3 className="text-caption font-bold text-text">Bugs</h3>
          <span className="flex-1" />
          <Button small icon="bug" tone={failed ? 'primary' : 'secondary'} onClick={onLogBug}>Log bug</Button>
        </div>
        {bugs.length ? (
          <ul className="mt-2 divide-y divide-line-soft rounded-md border border-line-soft">
            {bugs.map((bug) => (
              <li key={bug.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-caption">
                <Link href={`/workspace/bugs?bug=${encodeURIComponent(bug.id)}`} className="min-w-0 flex-1 truncate font-semibold text-text hover:text-accent">
                  {bug.key ? <span className="mr-1.5 font-mono text-micro text-text-mute">{bug.key}</span> : null}{bug.title}
                </Link>
                <span className="text-micro text-text-mute">{bug.severity || 'Major'}</span>
                <Badge tone={bugStatusTone(bug.status || 'Open')}>{bug.status || 'Open'}</Badge>
              </li>
            ))}
          </ul>
        ) : <p className="mt-1 text-micro text-text-mute">No bugs logged for this case in this run.</p>}
      </section>

      {history.length ? (
        <section aria-label="History">
          <h3 className="text-caption font-bold text-text">History</h3>
          <ol className="mt-2 space-y-2 border-l border-line-soft pl-3">
            {history.map((entry, index) => (
              <li key={index} className="text-micro text-text-dim">
                <span className="font-semibold text-text">{entry.status === 'cleared' ? 'Verdict cleared' : STATUS_LABEL[(entry.status || 'not_executed') as keyof typeof STATUS_LABEL]}</span>
                {entry.by ? ` by ${entry.by}` : ''} · {formatWhen(entry.at)}
                {entry.failure_reason ? <span className="block whitespace-pre-wrap">{entry.failure_reason}</span> : null}
                {entry.remarks ? <span className="block whitespace-pre-wrap text-text-mute">Remarks: {entry.remarks}</span> : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}
