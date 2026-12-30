'use client';

import React, { useState } from 'react';

import AssertionsEditor, { countEnabled } from '@/components/ui/AssertionsEditor';
import Icon from '@/components/ui/Icon';
import { Badge, Input, Menu, MethodBadge, Tabs, cx, type MenuItem } from '@/components/ui/primitives';
import { normalizeAssertionGroups } from '@/lib/assertions';
import { outcomeTone } from '@/lib/testcases';
import type { FlowStep, Project } from '@/types/api';

import MappingEditor from './MappingEditor';
import RequestForm from './RequestForm';
import ResolvedText from './ResolvedText';
import { runtimePathValues, runtimeValues, variableValue } from './resolve';
import type { ResponseSample } from './dataFlow';
import { StepResultDetail, type StepResult } from './StepResults';
import {
  describeChecks, describeMapping, endpointOf, requestCopyOf, stepName, type StepIssue,
} from './stepModel';

export interface StepCardProps {
  step: FlowStep;
  /** 1-based position. */
  position: number;
  steps: FlowStep[];
  expanded: boolean;
  onToggle: () => void;
  onChange: (next: FlowStep) => void;
  /** Menu actions: move, refresh, remove. */
  actions: MenuItem[];
  issues: StepIssue[];
  /** This step's result from the latest run, when it ran. */
  result?: StepResult;
  /** Whether a run exists at all, to tell "not run" from "never run". */
  hasRun: boolean;
  /** Changes when steps are moved, removed or refreshed, so editors start again. */
  revision: number;
  onRequestError: (error: string | null) => void;
  readOnly: boolean;
  /** Project, for showing `{{variables}}` with their values. */
  project?: Project | null;
  /** Collection whose variables this step runs with. */
  collectionId?: string;
  /** Sample responses of all steps, by 1-based number, to choose fields from. */
  samples: Record<number, ResponseSample>;
  /** What this step gives to later steps. */
  provides: Array<{ field: string; toSteps: number[] }>;
}

/**
 * One flow step: a summary row, and when expanded its request, checks, values
 * from earlier steps and last result.
 *
 * @param props - Step, position, handlers and state.
 * @returns Step card.
 */
export default function StepCard({
  step, position, steps, expanded, onToggle, onChange, actions, issues, result, hasRun, revision, onRequestError, readOnly,
  project, collectionId, samples, provides,
}: StepCardProps) {
  const [section, setSection] = useState<'request' | 'checks' | 'values' | 'result'>('request');
  const copy = requestCopyOf(step.endpoint);
  const checks = describeChecks(step.assertions);
  const mappings = (step.variable_mappings || []).filter((item) => String(item.from || '').trim() || String(item.to || '').trim());
  const name = stepName(step, position);
  const description = String(step.description || '').trim();
  const assertions = normalizeAssertionGroups(step.assertions);
  const hasIssue = issues.length > 0;
  const editorKey = String(step.step_id) + ':' + String(revision);
  const scope = { project, collectionId, runtime: runtimeValues(step, position), paths: runtimePathValues(step, position) };

  return (
    <li
      className={cx(
        'rounded-md border bg-panel-alt',
        hasIssue ? 'border-bad/60' : expanded ? 'border-line-accent' : 'border-line',
      )}
    >
      <div className="flex items-start gap-2 px-2.5 py-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={(expanded ? 'Collapse' : 'Expand') + ' step ' + String(position) + ': ' + name}
          className="flex min-w-0 flex-1 items-start gap-2 text-left"
        >
          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-line-strong bg-panel text-micro font-bold text-accent">
            {position}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <MethodBadge method={copy.method} />
              <span className="min-w-0 truncate text-body-sm font-semibold text-text">{name}</span>
              {result ? <Badge tone={outcomeTone(result.status || '')}>{result.status}</Badge> : hasRun ? <Badge tone="neutral" dot={false}>not run</Badge> : null}
            </span>
            {description && description !== name ? <span className="mt-0.5 block text-caption text-text-dim">{description}</span> : null}
            {copy.url ? (
              <ResolvedText text={copy.url} scope={scope} className="mt-0.5 block truncate font-mono text-micro text-text-mute" />
            ) : <span className="mt-0.5 block font-mono text-micro text-text-mute">No URL</span>}
            {checks.length ? (
              <span className="mt-1.5 flex flex-wrap gap-1" aria-label="Checks">
                {checks.map((text, index) => (
                  <span key={'c' + String(index)} className="inline-flex items-center gap-1 rounded-pill border border-chip-line bg-chip-fill px-1.5 py-0.5 text-micro text-text-dim">
                    <Icon name="check" size={10} className="text-text-mute" />
                    {text}
                  </span>
                ))}
              </span>
            ) : (
              <span className="mt-1 block text-micro text-text-mute">No checks: this step passes on any response.</span>
            )}
            {mappings.length ? (
              <span className="mt-1 flex flex-wrap items-center gap-1" aria-label="Values this step uses">
                <span className="text-micro font-semibold text-text-mute">Uses</span>
                {mappings.map((mapping, index) => (
                  <span key={'m' + String(index)} className="inline-flex max-w-full items-center gap-1 rounded-pill border border-line-accent bg-accent-soft px-1.5 py-0.5 text-micro text-text">
                    <Icon name="route" size={10} className="text-accent" />
                    <span className="truncate">{describeMapping(mapping, position)}</span>
                  </span>
                ))}
              </span>
            ) : null}
            {provides.length ? (
              <span className="mt-1 flex flex-wrap items-center gap-1" aria-label="Values this step gives to later steps">
                <span className="text-micro font-semibold text-text-mute">Gives</span>
                {provides.map((item) => (
                  <span key={item.field} className="inline-flex max-w-full items-center gap-1 rounded-pill border border-ok/40 bg-ok-soft px-1.5 py-0.5 text-micro text-text">
                    <span className="truncate font-mono">{item.field}</span>
                    <span className="text-text-mute">{'→ step ' + item.toSteps.join(', ')}</span>
                  </span>
                ))}
              </span>
            ) : null}
          </span>
        </button>
        <span className="flex shrink-0 items-center">
          {!readOnly ? <Menu label={'Actions for step ' + String(position)} items={actions} /> : null}
          <button
            type="button"
            onClick={onToggle}
            aria-hidden="true"
            tabIndex={-1}
            className="flex h-8 w-6 items-center justify-center text-text-mute hover:text-text"
          >
            <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
          </button>
        </span>
      </div>

      {hasIssue ? (
        <ul className="border-t border-bad/30 px-3 py-1.5 text-caption text-bad" role="alert">
          {issues.map((issue) => <li key={issue.message}>{issue.message}</li>)}
        </ul>
      ) : null}

      {expanded ? (
        <div className="border-t border-line px-3 pb-3 pt-1">
          <Input
            aria-label={'What step ' + String(position) + ' does'}
            value={String(step.description || '')}
            readOnly={readOnly}
            placeholder="What this step does, for example: Sign in and get a token"
            className="mt-2 !h-8"
            onChange={(event) => onChange({ ...step, description: event.target.value })}
          />
          <Tabs
            className="mt-2"
            value={section}
            onChange={(next) => setSection(next as typeof section)}
            tabs={[
              { id: 'request', label: 'Request' },
              { id: 'checks', label: 'Checks', badge: countEnabled(assertions) || undefined },
              { id: 'values', label: 'Use earlier responses', badge: mappings.length || undefined },
              { id: 'result', label: 'Last result' },
            ]}
          />
          <div className="pt-2.5">
            {section === 'request' ? (
              <RequestForm
                key={editorKey}
                value={copy}
                readOnly={readOnly}
                onChange={(next) => onChange({ ...step, endpoint: endpointOf(next) })}
                onErrorChange={onRequestError}
                scope={scope}
                note="Edits change this case's copy only; the saved request in API Workspace is unchanged."
              />
            ) : null}
            {section === 'checks' ? (
              <AssertionsEditor
                value={assertions}
                readOnly={readOnly}
                hint="checked on this step's response; the flow stops at the first failing step"
                runtimeVariables={Object.keys(scope.runtime)}
                onChange={(next) => onChange({ ...step, assertions: next })}
              />
            ) : null}
            {section === 'values' ? (
              <MappingEditor
                key={editorKey}
                steps={steps}
                position={position}
                readOnly={readOnly}
                issues={issues.filter((issue) => issue.mapping !== undefined)}
                samples={samples}
                savedValue={(name) => {
                  const value = variableValue(name, project, collectionId);
                  return value.kind === 'value' || value.kind === 'masked' ? value.display : undefined;
                }}
                onChange={(next) => onChange({ ...step, variable_mappings: next })}
              />
            ) : null}
            {section === 'result' ? (
              result ? <StepResultDetail item={result} /> : (
                <p className="text-caption text-text-mute">
                  {hasRun ? 'This step did not run in the latest run: an earlier step failed.' : 'Run the case to see what this step sent and received.'}
                </p>
              )
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}
