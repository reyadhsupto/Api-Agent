'use client';

import React, { useEffect, useMemo, useState } from 'react';

import { api } from '@/lib/api';

import { Button, Input, MethodBadge, Modal, Notice } from '@/components/ui/primitives';
import type { EndpointResponse, ExecutionResult, FlowStep, Project, SavedRequest } from '@/types/api';

import RefreshStepDialog from './RefreshStepDialog';
import StepCard from './StepCard';
import { dataLinks, fieldsOfBody, fieldsOfContract, providedBy, type ResponseSample } from './dataFlow';
import { stepCollectionId } from './resolve';
import { resultForStep, stepResultsOf } from './StepResults';
import {
  addStep, dependentsOf, moveStep, refreshStep, removeStep, savedIdOf, stepName, type MappingRef, type StepIssue,
} from './stepModel';

export interface FlowStepsEditorProps {
  steps: FlowStep[];
  onChange: (next: FlowStep[]) => void;
  /** Saved requests that steps can be added from or refreshed against. */
  endpoints: SavedRequest[];
  /** Collection names by id, shown in the add-step picker. */
  collectionNames: Record<string, string>;
  issues: StepIssue[];
  result?: ExecutionResult;
  /** Reports a step's blocking request error, or null when it is fixed. */
  onRequestError: (stepId: string, error: string | null) => void;
  readOnly: boolean;
  /** Show a hint that the panel can be widened. */
  showExpandHint?: boolean;
  onExpand?: () => void;
  /** Project, for showing `{{variables}}` with their values. */
  project?: Project | null;
  /** Project and case, to load the last saved run and saved response examples as samples. */
  projectId?: string;
  caseId?: string;
}

/** Name mappings that need attention after a move or remove. */
function brokenText(refs: MappingRef[], action: string): string {
  const where = refs.map((ref) => 'step ' + String(ref.step) + ' (' + ref.name + ')');
  return action + ' left ' + String(refs.length) + (refs.length === 1 ? ' value' : ' values') + ' without an earlier source in '
    + [...new Set(where)].join(', ') + '. Open Values from earlier steps there to choose a new source.';
}

/**
 * The ordered list of a flow's steps, with adding, moving, refreshing and
 * removing steps.
 *
 * @param props - Steps, saved requests, issues, the latest result and handlers.
 * @returns Step editor.
 */
export default function FlowStepsEditor({
  steps, onChange, endpoints, collectionNames, issues, result, onRequestError, readOnly, showExpandHint, onExpand, project,
  projectId, caseId,
}: FlowStepsEditorProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [revision, setRevision] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [refreshIndex, setRefreshIndex] = useState<number | null>(null);
  const [removeIndex, setRemoveIndex] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [lastSaved, setLastSaved] = useState<ExecutionResult | null>(null);
  const [examples, setExamples] = useState<Record<string, EndpointResponse[]>>({});

  const byId = useMemo(() => new Map(endpoints.map((item) => [String(item.id), item])), [endpoints]);
  const results = stepResultsOf(result);
  const hasRun = results.length > 0;
  const savedIds = [...new Set(steps.map(savedIdOf).filter(Boolean))].join(',');

  // Samples to choose fields from: the last saved run of this case, and each
  // step's saved response examples. Loaded once per set of saved requests.
  useEffect(() => {
    if (!projectId || !caseId) return undefined;
    let live = true;
    api.get<{ executions: ExecutionResult[] }>('/api/v1/projects/' + projectId + '/test-cases/' + caseId + '/history?limit=1')
      .then((data) => { if (live) setLastSaved(data.executions?.[0] || null); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [projectId, caseId]);
  useEffect(() => {
    if (!projectId || !savedIds) return undefined;
    let live = true;
    savedIds.split(',').filter((id) => byId.has(id)).forEach((id) => {
      api.get<EndpointResponse[]>('/api/v1/projects/' + projectId + '/endpoints/' + id + '/responses')
        .then((rows) => { if (live) setExamples((current) => ({ ...current, [id]: Array.isArray(rows) ? rows : [] })); })
        .catch(() => undefined);
    });
    return () => { live = false; };
  }, [projectId, savedIds, byId]);

  const samples = useMemo(() => {
    const out: Record<number, ResponseSample> = {};
    const sessionResults = stepResultsOf(result);
    const savedResults = stepResultsOf(lastSaved || undefined);
    steps.forEach((step, index) => {
      const fromSession = resultForStep(sessionResults, step, index + 1);
      const fromSaved = resultForStep(savedResults, step, index + 1);
      const runFields = fieldsOfBody(fromSession?.response_body);
      if (runFields.length) { out[index + 1] = { fields: runFields, source: 'the last run' }; return; }
      const savedFields = fieldsOfBody(fromSaved?.response_body);
      if (savedFields.length) { out[index + 1] = { fields: savedFields, source: 'the last saved run' }; return; }
      const id = savedIdOf(step);
      const example = (examples[id] || []).find((item) => item.status_code >= 200 && item.status_code < 300) || (examples[id] || [])[0];
      const exampleFields = fieldsOfBody(example?.body);
      if (example && exampleFields.length) { out[index + 1] = { fields: exampleFields, source: 'the saved example "' + example.name + '"' }; return; }
      const contractFields = fieldsOfContract(byId.get(id)?.contract);
      if (contractFields.length) out[index + 1] = { fields: contractFields, source: 'the imported API description (names only)' };
    });
    return out;
  }, [steps, result, lastSaved, examples, byId]);
  const links = dataLinks(steps);

  /** Apply a change that renumbers or replaces steps, so the editors start again. */
  const restructure = (next: FlowStep[]) => {
    setRevision((current) => current + 1);
    onChange(next);
  };

  /** Toggle one card open or closed. */
  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** Move a step up or down. */
  const move = (index: number, offset: number) => {
    const outcome = moveStep(steps, index, index + offset);
    setNotice(outcome.broken.length ? brokenText(outcome.broken, 'The move') : null);
    restructure(outcome.steps);
  };

  /** Remove the step chosen for removal. */
  const confirmRemove = () => {
    if (removeIndex === null) return;
    const outcome = removeStep(steps, removeIndex);
    onRequestError(String(steps[removeIndex].step_id), null);
    setNotice(outcome.broken.length ? brokenText(outcome.broken, 'Removing the step') : null);
    setRemoveIndex(null);
    restructure(outcome.steps);
  };

  /** Replace a step's request copy with its saved request. */
  const confirmRefresh = () => {
    if (refreshIndex === null) return;
    const saved = byId.get(savedIdOf(steps[refreshIndex]));
    if (!saved) return;
    onRequestError(String(steps[refreshIndex].step_id), null);
    restructure(steps.map((step, index) => (index === refreshIndex ? refreshStep(step, saved) : step)));
    setRefreshIndex(null);
  };

  /** Append a step from a saved request and open it. */
  const add = (saved: SavedRequest) => {
    const next = addStep(steps, saved);
    const added = next[next.length - 1];
    setExpanded((current) => new Set(current).add(String(added.step_id)));
    setPickerOpen(false);
    setFilter('');
    restructure(next);
  };

  const query = filter.trim().toLowerCase();
  const choices = endpoints.filter((item) => !query
    || [item.name, item.url, item.method, collectionNames[String(item.collection_id || '')] || ''].join(' ').toLowerCase().includes(query));
  const general = issues.filter((issue) => issue.step === 0);
  const removeDependents = removeIndex === null ? [] : dependentsOf(steps, removeIndex);

  return (
    <div className="flex flex-col gap-2">
      <p className="text-caption text-text-mute">
        Steps run in this order, each with its own checks. The flow stops at the first step that fails.
        {showExpandHint && onExpand ? (
          <>
            {' '}
            <button type="button" className="font-semibold text-accent hover:underline" onClick={onExpand}>Expand the panel</button>
            {' to edit comfortably.'}
          </>
        ) : null}
      </p>
      {general.map((issue) => <Notice key={issue.message} tone="bad" inline>{issue.message}</Notice>)}
      {links.length ? (
        <section className="rounded-md border border-line bg-panel-alt px-3 py-2" aria-label="How data moves between steps">
          <h3 className="mb-1 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">How data moves between steps</h3>
          <ul className="flex flex-col gap-0.5">
            {links.map((link, index) => (
              <li key={String(index)} className="flex flex-wrap items-center gap-1.5 text-caption text-text-dim">
                <span className="font-semibold text-text">{link.fromStep < 1 ? 'A removed step' : 'Step ' + String(link.fromStep)}</span>
                <span>gives</span>
                <code className="rounded bg-chip-fill px-1 font-mono text-micro text-text">{link.field}</code>
                <span aria-hidden="true">→</span>
                <span className="font-semibold text-text">{'Step ' + String(link.toStep)}</span>
                <span>{'uses it for ' + link.into}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {notice ? <Notice tone="warn" inline>{notice}</Notice> : null}

      <ol className="flex flex-col gap-2">
        {steps.map((step, index) => {
          const id = String(step.step_id);
          const savedId = savedIdOf(step);
          return (
            <StepCard
              key={id}
              step={step}
              position={index + 1}
              steps={steps}
              expanded={expanded.has(id)}
              onToggle={() => toggle(id)}
              onChange={(next) => onChange(steps.map((item, at) => (at === index ? next : item)))}
              issues={issues.filter((issue) => issue.step === index + 1)}
              result={resultForStep(results, step, index + 1)}
              hasRun={hasRun}
              revision={revision}
              readOnly={readOnly}
              onRequestError={(error) => onRequestError(id, error)}
              project={project}
              collectionId={stepCollectionId(step, endpoints)}
              samples={samples}
              provides={providedBy(steps, index)}
              actions={[
                { label: 'Move up', icon: 'arrowUp', disabled: index === 0, onSelect: () => move(index, -1) },
                { label: 'Move down', icon: 'arrowDown', disabled: index === steps.length - 1, onSelect: () => move(index, 1) },
                { label: 'Refresh from saved request…', icon: 'refresh', disabled: !savedId, onSelect: () => setRefreshIndex(index) },
                { label: 'Remove step…', icon: 'trash', danger: true, onSelect: () => setRemoveIndex(index) },
              ]}
            />
          );
        })}
      </ol>

      {!readOnly ? (
        <Button small icon="plus" className="self-start" onClick={() => setPickerOpen(true)}>Add step</Button>
      ) : null}

      <Modal
        open={pickerOpen}
        title="Add a step"
        description="Copy a saved request into the flow as its last step. You can move it afterwards."
        onClose={() => { setPickerOpen(false); setFilter(''); }}
      >
        <div className="flex flex-col gap-2">
          <Input
            autoFocus
            aria-label="Find a saved request"
            placeholder="Find by name, URL or collection"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {endpoints.length === 0 ? (
            <p className="text-caption text-text-mute">Save a request in API Workspace first.</p>
          ) : choices.length === 0 ? (
            <p className="text-caption text-text-mute">No saved request matches.</p>
          ) : (
            <ul className="aa-scroll flex max-h-[24rem] flex-col gap-1 overflow-y-auto">
              {choices.map((item) => (
                <li key={String(item.id)}>
                  <button
                    type="button"
                    onClick={() => add(item)}
                    className="flex w-full min-w-0 items-start gap-2 rounded-md border border-line-soft bg-panel-alt px-2.5 py-1.5 text-left hover:border-line-accent hover:bg-hover"
                  >
                    <MethodBadge method={item.method} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body-sm font-semibold text-text">{item.name || item.url}</span>
                      <span className="block truncate font-mono text-micro text-text-mute">{item.url}</span>
                    </span>
                    {collectionNames[String(item.collection_id || '')] ? (
                      <span className="shrink-0 text-micro text-text-mute">{collectionNames[String(item.collection_id)]}</span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>

      <RefreshStepDialog
        open={refreshIndex !== null}
        step={refreshIndex === null ? null : steps[refreshIndex]}
        position={(refreshIndex ?? 0) + 1}
        saved={refreshIndex === null ? undefined : byId.get(savedIdOf(steps[refreshIndex]))}
        onClose={() => setRefreshIndex(null)}
        onApply={confirmRefresh}
      />

      <Modal
        open={removeIndex !== null}
        title={'Remove step ' + String((removeIndex ?? 0) + 1) + '?'}
        description={removeIndex === null ? undefined : '"' + stepName(steps[removeIndex], removeIndex + 1) + '" is taken out of this flow. The saved request is not changed.'}
        onClose={() => setRemoveIndex(null)}
        footer={(
          <>
            <Button small onClick={() => setRemoveIndex(null)}>Cancel</Button>
            <Button small tone="dangerSolid" icon="trash" onClick={confirmRemove}>Remove step</Button>
          </>
        )}
      >
        {removeDependents.length ? (
          <Notice tone="warn" inline>
            {String(removeDependents.length) + (removeDependents.length === 1 ? ' value' : ' values') + ' in later steps read this step: '
              + [...new Set(removeDependents.map((ref) => 'step ' + String(ref.step)))].join(', ') + '. You will need to choose a new source for them.'}
          </Notice>
        ) : (
          <p className="text-caption text-text-dim">No later step reads values from this one.</p>
        )}
      </Modal>
    </div>
  );
}
