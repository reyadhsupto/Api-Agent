'use client';

import React from 'react';

import Icon from '@/components/ui/Icon';
import { Badge, MethodBadge, StatusPill, cx } from '@/components/ui/primitives';
import { formatLatency, prettyPayload } from '@/lib/format';
import { outcomeTone } from '@/lib/testcases';
import type { ExecutionResult, FlowStep } from '@/types/api';

import { splitAssertionDetail, stepName } from './stepModel';

/** One item of a flow result's `step_results`. */
export interface StepResult {
  step_id?: string;
  step_order?: number;
  endpoint?: string;
  method?: string;
  url?: string;
  request_headers?: Record<string, unknown>;
  request_query_params?: Record<string, unknown>;
  request_body?: unknown;
  response_status?: number | null;
  response_headers?: Record<string, unknown>;
  response_body?: string | null;
  response_body_truncated?: boolean;
  latency_ms?: number;
  status?: string;
  error?: string;
  assertion_detail?: string;
}

/** A flow result's step results, typed. */
export function stepResultsOf(result: ExecutionResult | undefined): StepResult[] {
  return Array.isArray(result?.step_results) ? (result.step_results as StepResult[]) : [];
}

/**
 * Find the result for one step: by step id, else by position.
 *
 * @param results - Step results of one run.
 * @param step - The step.
 * @param position - Its 1-based position.
 * @returns The matching result, if the step ran.
 */
export function resultForStep(results: StepResult[], step: FlowStep, position: number): StepResult | undefined {
  return results.find((item) => item.step_id && item.step_id === step.step_id)
    || results.find((item) => !item.step_id && Number(item.step_order) === position);
}

/** One line per check, with a pass or fail mark. */
export function AssertionLines({ detail }: { detail: unknown }) {
  const lines = splitAssertionDetail(detail);
  if (!lines.length) return null;
  return (
    <ul className="flex flex-col gap-0.5">
      {lines.map((line, index) => (
        <li key={String(index)} className="flex items-start gap-1.5 text-caption">
          {line.passed === null ? (
            <Icon name="info" size={12} className="mt-0.5 shrink-0 text-text-mute" />
          ) : (
            <Icon name={line.passed ? 'check' : 'close'} size={12} className={cx('mt-0.5 shrink-0', line.passed ? 'text-ok' : 'text-bad')} />
          )}
          <span className={cx('aa-wrap-anywhere', line.passed === false ? 'text-text' : 'text-text-dim')}>
            {line.passed === null ? line.text : <><span className="sr-only">{line.passed ? 'Passed: ' : 'Failed: '}</span>{line.text}</>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A collapsible payload block. */
function Payload({ label, value, open = false }: { label: string; value: unknown; open?: boolean }) {
  const text = prettyPayload(value);
  if (!text || text === '{}') return null;
  return (
    <details className="rounded-md border border-line bg-panel-alt px-2 py-1.5" open={open}>
      <summary className="cursor-pointer text-caption font-semibold text-text-dim">{label}</summary>
      <pre className="aa-scroll aa-wrap-anywhere mt-1 max-h-[20rem] overflow-auto font-mono text-caption text-text">{text}</pre>
    </details>
  );
}

/** What one step sent and received; `summary` repeats the outcome row for use outside a list. */
export function StepResultDetail({ item, summary = true }: { item: StepResult; summary?: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      {summary ? <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={outcomeTone(item.status || '')}>{item.status || 'unknown'}</Badge>
        {item.method ? <MethodBadge method={item.method} /> : null}
        {item.response_status ? <StatusPill status={item.response_status} /> : null}
        {item.latency_ms ? <span className="text-caption text-text-mute">{formatLatency(item.latency_ms)}</span> : null}
      </div> : null}
      {item.url ? <p className="aa-wrap-anywhere font-mono text-caption text-text-dim">{item.url}</p> : null}
      {item.error ? <p className="whitespace-pre-wrap text-caption text-bad">{item.error}</p> : null}
      <AssertionLines detail={item.assertion_detail} />
      <Payload label="Request headers" value={item.request_headers} />
      <Payload label="Query parameters" value={item.request_query_params} />
      <Payload label="Request body" value={item.request_body} />
      <Payload label={'Response body' + (item.response_body_truncated ? ' (cut short)' : '')} value={item.response_body} open={item.status !== 'passed'} />
    </div>
  );
}

/**
 * Show a flow run step by step, including the steps it never reached.
 *
 * @param props - Run result and the case's ordered steps.
 * @returns Step result list.
 */
export default function StepResults({ result, steps }: { result: ExecutionResult; steps: FlowStep[] }) {
  const results = stepResultsOf(result);
  const lastRan = results.length ? Number(results[results.length - 1].step_order) || results.length : 0;
  const total = Math.max(steps.length, Number(result.total_steps) || 0, results.length);
  const rows = Array.from({ length: total }, (_, index) => {
    const step = steps[index];
    const item = step ? resultForStep(results, step, index + 1) : results[index];
    return { index, step, item };
  });

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={outcomeTone(result.status)}>{result.status}</Badge>
        <span className="text-caption text-text-dim">{String(results.length) + ' of ' + String(total) + ' steps ran'}</span>
      </div>
      <ol className="flex flex-col gap-1.5">
        {rows.map(({ index, step, item }) => {
          const name = step ? stepName(step, index + 1) : String(item?.endpoint || 'Step ' + String(index + 1));
          if (!item) {
            return (
              <li key={String(index)} className="flex items-center gap-2 rounded-md border border-dashed border-line px-2.5 py-2 text-caption text-text-mute">
                <span className="font-mono font-semibold">{index + 1}</span>
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span>{'Not run' + (lastRan ? ' (stopped after step ' + String(lastRan) + ')' : '')}</span>
              </li>
            );
          }
          return (
            <li key={String(index)}>
              <details className="rounded-md border border-line bg-panel-alt" open={item.status !== 'passed'}>
                <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 [&::-webkit-details-marker]:hidden">
                  <span className="font-mono text-caption font-semibold text-text-mute">{index + 1}</span>
                  <Badge tone={outcomeTone(item.status || '')}>{item.status || 'unknown'}</Badge>
                  {item.method ? <MethodBadge method={item.method} /> : null}
                  <span className="min-w-0 flex-1 truncate text-body-sm font-medium text-text">{name}</span>
                  {item.response_status ? <StatusPill status={item.response_status} /> : null}
                  {item.latency_ms ? <span className="text-caption text-text-mute">{formatLatency(item.latency_ms)}</span> : null}
                </summary>
                <div className="border-t border-line px-2.5 py-2">
                  <StepResultDetail item={item} summary={false} />
                </div>
              </details>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
