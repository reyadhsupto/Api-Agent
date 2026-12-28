'use client';

import React, { useMemo, useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Badge, Button, Segmented, StatusPill, Tabs, cx, type BadgeTone } from '@/components/ui/primitives';
import { formatByteCount, formatLatency, isJsonPayload, prettyPayload } from '@/lib/format';
import type { CollectionRunStep, CollectionRunSummary, RunStepOutcome } from '@/types/api';

import { methodTextClass } from '../draft';
import { ScriptConsole, ScriptTests } from '../ResponsePane';

const OUTCOME: Record<RunStepOutcome, { label: string; tone: BadgeTone }> = {
  passed: { label: 'Pass', tone: 'ok' },
  failed: { label: 'Fail', tone: 'bad' },
  error: { label: 'Error', tone: 'bad' },
  skipped: { label: 'Skip', tone: 'neutral' },
};

type Filter = 'all' | 'passed' | 'failed' | 'errors';

/** Show the totals of a run in one line of figures. */
export function RunSummaryBar({ summary, iterationLabel }: { summary: CollectionRunSummary; iterationLabel: string }) {
  const items: Array<[string, React.ReactNode, string?]> = [
    ['Iteration', iterationLabel],
    ['Requests', summary.requests],
    ['Tests passed', summary.tests_passed, summary.tests_passed ? 'text-ok' : undefined],
    ['Tests failed', summary.tests_failed, summary.tests_failed ? 'text-bad' : undefined],
    ['Errors', summary.errors, summary.errors ? 'text-bad' : undefined],
    ['Total time', formatLatency(summary.total_ms)],
    ['Avg response', summary.avg_response_ms ? formatLatency(summary.avg_response_ms) : '—'],
  ];
  return (
    <dl className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-x-4 gap-y-1.5 rounded-lg border border-line bg-panel-alt px-3 py-2">
      {items.map(([label, value, tone]) => (
        <div key={label} className="min-w-0">
          <dt className="truncate text-micro font-semibold uppercase tracking-label text-text-mute" title={label}>{label}</dt>
          <dd className={cx('truncate text-body-sm font-semibold tabular-nums text-text', tone)}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Show a body as pretty JSON when it parses, else as text. */
function BodyBlock({ body, truncated, empty }: { body: string; truncated?: boolean; empty: string }) {
  if (!body) return <p className="px-1 py-2 text-caption text-text-mute">{empty}</p>;
  const text = isJsonPayload(body) ? prettyPayload(body) : body;
  return (
    <div className="flex flex-col gap-1">
      <pre className="aa-scroll aa-wrap-anywhere max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-line-soft bg-panel-alt p-2 font-mono text-caption text-text">{text}</pre>
      {truncated ? <p className="text-caption text-text-mute">The body was trimmed to keep the run small.</p> : null}
    </div>
  );
}

/** Show headers as a two-column list. */
function HeaderList({ headers }: { headers: Record<string, string> }) {
  const entries = Object.entries(headers || {});
  if (!entries.length) return <p className="px-1 py-2 text-caption text-text-mute">No headers.</p>;
  return (
    <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-3 gap-y-0.5 font-mono text-caption">
      {entries.map(([key, value]) => (
        <React.Fragment key={key}>
          <dt className="truncate text-text-dim">{key}</dt>
          <dd className="aa-wrap-anywhere text-text">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/** The details of one step: request, response, tests, console. */
function StepDetails({ step, onOpenRequest }: { step: CollectionRunStep; onOpenRequest?: (requestId: string) => void }) {
  const [tab, setTab] = useState(step.error && !step.response ? 'console' : 'response');
  const tests = step.tests.length;
  return (
    <div className="flex flex-col gap-2 border-t border-line-soft bg-canvas px-3 py-2">
      {step.error ? (
        <p className="flex items-start gap-1.5 text-body-sm text-bad"><Icon name="alert" size={14} className="mt-0.5 shrink-0" />{step.error}</p>
      ) : null}
      <div className="flex items-center gap-2">
        <Tabs
          className="min-w-0 flex-1"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'response', label: 'Response' },
            { id: 'request', label: 'Request' },
            { id: 'tests', label: 'Tests', badge: tests ? `${step.tests.filter((item) => item.passed).length}/${tests}` : undefined },
            { id: 'console', label: 'Console', badge: step.console.length ? String(step.console.length) : undefined },
          ]}
        />
        {onOpenRequest && step.request_id ? (
          <Button small tone="ghost" icon="external" onClick={() => onOpenRequest(step.request_id)}>Open request</Button>
        ) : null}
      </div>
      {tab === 'response' ? (
        step.response ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2 text-caption text-text-dim">
              <StatusPill status={step.response.status} />
              <span>{formatLatency(step.response.elapsed_ms)}</span>
              <span>{formatByteCount(step.response.size)}</span>
            </div>
            <HeaderList headers={step.response.headers} />
            <BodyBlock body={step.response.body} truncated={step.response.truncated} empty="The response has no body." />
          </div>
        ) : <p className="px-1 py-2 text-caption text-text-mute">No response: the request was not sent.</p>
      ) : null}
      {tab === 'request' ? (
        step.sent ? (
          <div className="flex flex-col gap-2">
            <p className="aa-wrap-anywhere font-mono text-caption text-text">
              <span className={cx('mr-2 font-semibold', methodTextClass(step.sent.method))}>{step.sent.method}</span>{step.sent.url}
            </p>
            <HeaderList headers={step.sent.headers} />
            <BodyBlock body={step.sent.body} truncated={step.sent.truncated} empty="No request body." />
            <p className="text-caption text-text-mute">Credential values are masked.</p>
          </div>
        ) : <p className="px-1 py-2 text-caption text-text-mute">The request was not sent.</p>
      ) : null}
      {tab === 'tests' ? <div className="flex flex-col gap-1"><ScriptTests tests={step.tests} /></div> : null}
      {tab === 'console' ? (
        <div className="aa-scroll max-h-72 overflow-auto rounded-lg border border-line">
          <ScriptConsole run={{ tests: step.tests, console: step.console, errors: step.errors }} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * List the steps of a run, grouped by iteration, with a filter and
 * expandable details.
 *
 * @param props - Steps, the number of iterations, and an optional handler to open a request.
 * @returns Results list element.
 */
export default function RunResults({
  steps,
  iterationCount,
  onOpenRequest,
  emptyText = 'No requests have run yet.',
}: {
  steps: CollectionRunStep[];
  iterationCount: number;
  onOpenRequest?: (requestId: string) => void;
  emptyText?: string;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<Set<number>>(new Set());
  const counts = useMemo(() => ({
    all: steps.length,
    passed: steps.filter((step) => step.outcome === 'passed').length,
    failed: steps.filter((step) => step.outcome === 'failed').length,
    errors: steps.filter((step) => step.outcome === 'error').length,
  }), [steps]);
  const shown = steps.filter((step) => (
    filter === 'all' ? true : filter === 'passed' ? step.outcome === 'passed' : filter === 'failed' ? step.outcome === 'failed' : step.outcome === 'error'
  ));
  const groups = useMemo(() => {
    const byIteration = new Map<number, CollectionRunStep[]>();
    shown.forEach((step) => byIteration.set(step.iteration, [...(byIteration.get(step.iteration) || []), step]));
    return Array.from(byIteration.entries()).sort((left, right) => left[0] - right[0]);
  }, [shown]);

  /** Open or close one step's details. */
  const toggle = (index: number) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    return next;
  });

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <Segmented
        label="Show results"
        value={filter}
        onChange={(id) => setFilter(id as Filter)}
        items={[
          { id: 'all', label: 'All', count: counts.all },
          { id: 'passed', label: 'Passed', count: counts.passed, tone: 'ok' },
          { id: 'failed', label: 'Failed', count: counts.failed, tone: 'bad' },
          { id: 'errors', label: 'Errors', count: counts.errors, tone: 'bad' },
        ]}
      />
      {!steps.length ? <p className="px-1 py-6 text-center text-body-sm text-text-mute">{emptyText}</p> : null}
      {steps.length && !shown.length ? <p className="px-1 py-6 text-center text-body-sm text-text-mute">No results match this filter.</p> : null}
      {groups.map(([iteration, items]) => (
        <section key={iteration} aria-label={'Iteration ' + (iteration + 1)} className="flex flex-col">
          {iterationCount > 1 ? (
            <h3 className="sticky top-0 z-[1] bg-panel px-1 py-1 text-micro font-semibold uppercase tracking-label text-text-mute">
              Iteration {iteration + 1} of {iterationCount}
            </h3>
          ) : null}
          <ul className="flex flex-col overflow-hidden rounded-lg border border-line">
            {items.map((step) => {
              const expanded = open.has(step.index);
              const passed = step.tests.filter((item) => item.passed).length;
              return (
                <li key={step.index} className="border-b border-line-soft last:border-0">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => toggle(step.index)}
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-body-sm hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                  >
                    <Icon name="chevronRight" size={13} className={cx('shrink-0 text-text-mute transition-transform', expanded && 'rotate-90')} />
                    <Badge tone={OUTCOME[step.outcome].tone}>{OUTCOME[step.outcome].label}</Badge>
                    <span className={cx('w-14 shrink-0 font-mono text-caption font-semibold', methodTextClass(step.method))}>{step.method}</span>
                    <span className="min-w-0 flex-1 truncate font-semibold text-text" title={step.path}>{step.name}</span>
                    {step.response ? <StatusPill status={step.response.status} /> : null}
                    <span className="hidden w-16 shrink-0 text-right text-caption tabular-nums text-text-dim sm:inline">
                      {step.response ? formatLatency(step.response.elapsed_ms) : '—'}
                    </span>
                    <span className="hidden w-16 shrink-0 text-right text-caption tabular-nums text-text-dim md:inline">
                      {step.response ? formatByteCount(step.response.size) : ''}
                    </span>
                    <span className={cx('w-14 shrink-0 text-right text-caption tabular-nums', step.tests.length ? (passed === step.tests.length ? 'text-ok' : 'text-bad') : 'text-text-mute')}>
                      {step.tests.length ? `${passed}/${step.tests.length}` : 'no tests'}
                    </span>
                  </button>
                  {expanded ? <StepDetails step={step} onOpenRequest={onOpenRequest} /> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
