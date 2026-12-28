'use client';

import React, { useEffect, useState } from 'react';

import LoadingModal, { TaskProgressStatus } from '@/components/layout/LoadingModal';
import Icon from '@/components/ui/Icon';
import {
  Badge, Button, Checkbox, Drawer, IconButton, Input, MethodBadge, Segmented, Select, Textarea, cx,
} from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { formatCount } from '@/lib/format';
import { answerClarifications, generateCases } from '@/lib/testcases';
import ExampleCasePicker from './ExampleCasePicker';
import TestCollectionPicker, { type TestCollection } from './TestCollectionPicker';
import type {
  BriefScope, ChatThread, ClarificationQuestion, CoverageSummary, GenerationResponse, SavedRequest, TestCase,
  TestCaseRevision,
} from '@/types/api';

type Mode = 'Single' | 'General' | 'Flow';

/** Coverage and clarifications from the latest generation, held by the page. */
export interface GenerationOutcome {
  questions: ClarificationQuestion[];
  summary: CoverageSummary | null;
  activityId: string | null;
}

export interface GenerateDrawerProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  endpoints: SavedRequest[];
  savedCases: TestCase[];
  /** Saved generation order of request ids. */
  order: string[];
  threads: ChatThread[];
  scopes: BriefScope[];
  outcome: GenerationOutcome | null;
  /** Cases created in this session. */
  newCount: number;
  /** Merge a generation response into the page; returns how many cases it added. */
  onResponse: (response: GenerationResponse) => number;
  /** Reload the project after the server changed it. */
  refreshProject: () => Promise<unknown> | void;
  /** Close the drawer and list only this session's new cases. */
  onViewNew: () => void;
  /** Test case collections that Single and Flow cases can be saved into. */
  testCollections: TestCollection[];
  /** Reload the page's collection list after one is created here. */
  onTestCollectionCreated: () => void;
  /** Release revisions, for choosing examples by revision. */
  revisions: TestCaseRevision[];
  /** General collections, for choosing examples by collection. */
  generalCollections: Array<{ id: string; name: string }>;
}

/** Add or remove one id from a list. */
function toggle(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

/**
 * Collect generation inputs in a right-side drawer and show what came back.
 *
 * Form state lives here and survives closing the drawer, so a user can check
 * the list and return to the same inputs. Coverage and clarifications come from
 * the page so a revision created elsewhere can show them too.
 *
 * @param props - Project data, the latest outcome, and handlers.
 * @returns Drawer, progress modal, and background progress chip.
 */
export default function GenerateDrawer({
  open, onClose, projectId, endpoints, savedCases, order, threads, scopes, outcome, newCount,
  onResponse, refreshProject, onViewNew, testCollections, onTestCollectionCreated, revisions, generalCollections,
}: GenerateDrawerProps) {
  const [mode, setMode] = useState<Mode>('Single');
  const [endpointIds, setEndpointIds] = useState<string[]>([]);
  const [endpointQuery, setEndpointQuery] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const [exampleIds, setExampleIds] = useState<string[]>([]);
  const [briefIds, setBriefIds] = useState<string[]>([]);
  const [threadId, setThreadId] = useState('');
  const [requirements, setRequirements] = useState('');
  const [coverage, setCoverage] = useState<'changed' | 'full'>('changed');
  const [generalName, setGeneralName] = useState('General scenarios');
  const [testCollection, setTestCollection] = useState<TestCollection | null>(null);
  const [phase, setPhase] = useState<'idle' | 'running' | 'done' | 'error'>('idle');
  const [taskTitle, setTaskTitle] = useState('Generating test cases with AI');
  const [progressVisible, setProgressVisible] = useState(false);
  const [note, setNote] = useState('');
  const [cooldown, setCooldown] = useState(false);
  // Answers belong to one generation; a new activity starts with empty answers.
  const [answerState, setAnswerState] = useState<{ activityId: string | null; values: Record<string, string> }>({ activityId: null, values: {} });

  // Refined (superseded) or deleted cases are dropped from the choice; the server refuses them.
  const usableCaseIds = new Set(savedCases.filter((item) => !item.superseded_by_activity_id).map((item) => item.id));
  const chosenExampleIds = exampleIds.filter((id) => usableCaseIds.has(id));

  const activityId = outcome?.activityId || null;
  const answers = answerState.activityId === activityId ? answerState.values : {};
  const questions = outcome?.questions || [];
  const summary = outcome?.summary || null;

  const eligibleEndpoints = endpoints.filter((item) => item.include_for_generation ?? item.include ?? false);
  const eligibleById = new Map(eligibleEndpoints.map((item) => [item.id, item]));
  const selectedEndpoints = endpointIds
    .map((id) => eligibleById.get(id))
    .filter((item): item is SavedRequest => Boolean(item));
  const generationList = [
    ...selectedEndpoints,
    ...eligibleEndpoints
      .filter((item) => !endpointIds.includes(item.id))
      .sort((left, right) => {
        const li = order.indexOf(left.id);
        const ri = order.indexOf(right.id);
        return (li < 0 ? 1e9 : li) - (ri < 0 ? 1e9 : ri);
      }),
  ];
  const needle = endpointQuery.trim().toLowerCase();
  const listedEndpoints = needle
    ? generationList.filter((item) => (item.name + ' ' + item.url + ' ' + item.method).toLowerCase().includes(needle))
    : generationList;

  // API Workspace eligibility is the source of truth for generation scope. A
  // handoff may pass repeated `endpoint` query parameters to preselect a subset.
  useEffect(() => {
    if (!projectId) return;
    const params = new URLSearchParams(window.location.search);
    const eligibleIds = eligibleEndpoints.map((item) => item.id);
    const initial = params.has('endpoint')
      ? params.getAll('endpoint').filter((id) => eligibleIds.includes(id))
      : eligibleIds;
    setEndpointIds([...new Set(initial)]);
    // Initialise once per project; refreshing project data must not overwrite
    // the user's current selection or Flow order.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, eligibleEndpoints.length > 0]);

  /** Move a selected request within a Flow and persist the project order. */
  const reorderFlowEndpoints = async (sourceId: string, targetId: string) => {
    if (!projectId || sourceId === targetId) return;
    const selectedOrder = endpointIds.filter((id) => eligibleById.has(id));
    const from = selectedOrder.indexOf(sourceId);
    const to = selectedOrder.indexOf(targetId);
    if (from < 0 || to < 0) return;
    const reorderedSelection = [...selectedOrder];
    const [moved] = reorderedSelection.splice(from, 1);
    reorderedSelection.splice(to, 0, moved);
    setEndpointIds((previous) => {
      const selection = previous.filter((id) => eligibleById.has(id));
      const untouched = previous.filter((id) => !eligibleById.has(id));
      return [...reorderedSelection, ...untouched, ...selection.filter((id) => !reorderedSelection.includes(id))];
    });

    const allIds = endpoints.map((item) => item.id);
    const oldOrder = [...new Set([...order.filter((id) => allIds.includes(id)), ...allIds])];
    const selectedSet = new Set(selectedOrder);
    let selectedIndex = 0;
    const nextOrder = oldOrder.map((id) => {
      if (!selectedSet.has(id)) return id;
      const nextId = reorderedSelection[selectedIndex];
      selectedIndex += 1;
      return nextId || id;
    });
    try {
      await api.put('/api/v1/projects/' + projectId + '/generation-order', { request_ids: nextOrder });
      await refreshProject();
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not save Flow order', 'error');
    }
  };

  /** Ask the configured providers for a new suite. */
  const generate = async () => {
    if (!projectId || (mode !== 'General' && selectedEndpoints.length === 0) || phase === 'running') return;
    setTaskTitle('Generating test cases with AI');
    setPhase('running');
    setProgressVisible(true);
    setNote('Generating with the configured providers.');
    try {
      const response = await generateCases({
        mode,
        endpoints: selectedEndpoints,
        exampleIds: chosenExampleIds,
        requirements,
        projectId,
        threadId: threadId || null,
        briefScopeIds: briefIds,
        coverage,
        generalCollectionId: null,
        generalCollectionName: mode === 'General' ? generalName : null,
        testCollectionId: mode === 'General' ? null : testCollection?.id || null,
      });
      const count = onResponse(response);
      const destination = mode !== 'General' && testCollection ? testCollection.name : 'the project';
      setPhase(count ? 'done' : 'error');
      setNote(count ? 'Added ' + formatCount(count, 'case') + ' to ' + destination + '.' : 'No test cases were returned.');
      await refreshProject();
    } catch (caught) {
      setPhase('error');
      setNote(caught instanceof Error ? caught.message : 'Generation failed');
    } finally {
      setProgressVisible(false);
      setCooldown(true);
      window.setTimeout(() => setCooldown(false), 3000);
    }
  };

  /** Send clarification answers and merge the refined suite. */
  const submitAnswers = async () => {
    if (!activityId) return;
    setTaskTitle('Refining test cases with AI');
    setPhase('running');
    setProgressVisible(true);
    setNote('Refining with your answers.');
    try {
      const response = await answerClarifications(projectId, activityId, answers);
      const count = onResponse(response);
      setPhase(count ? 'done' : 'error');
      setNote('Refined suite contains ' + formatCount(count, 'case') + '.');
      await refreshProject();
    } catch (caught) {
      setPhase('error');
      setNote(caught instanceof Error ? caught.message : 'Could not refine the suite');
    } finally {
      setProgressVisible(false);
    }
  };

  const contextCount = briefIds.length + (threadId ? 1 : 0);
  const canGenerate = !(phase === 'running' || cooldown || (mode !== 'General' && selectedEndpoints.length === 0));

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        title="Generate test cases"
        description="Cases are added to the project as soon as they are generated."
        footer={(
          <>
            <p
              role="status"
              className={cx(
                'min-w-0 flex-1 truncate text-caption',
                phase === 'error' ? 'text-bad' : phase === 'done' ? 'text-ok' : 'text-text-mute',
              )}
              title={note || undefined}
            >
              {note || (mode === 'General'
                ? 'Scenarios come from your requirements.'
                : formatCount(selectedEndpoints.length, 'request') + ' selected')}
            </p>
            <Button tone="ghost" onClick={onClose}>Close</Button>
            <Button tone="primary" icon="flask" loading={phase === 'running'} disabled={!canGenerate} onClick={() => void generate()}>
              {phase === 'running' ? 'Generating…' : cooldown ? 'Wait a moment' : 'Generate'}
            </Button>
          </>
        )}
      >
        <div className="flex flex-col gap-4 px-4 py-4">
          {newCount > 0 || summary || questions.length > 0 ? (
            <section className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel p-3" aria-label="Latest results">
              <div className="flex flex-wrap items-center gap-2">
                <Icon name="check" size={14} className="text-ok" />
                <span className="min-w-0 flex-1 text-body-sm font-semibold text-text">
                  {newCount > 0 ? formatCount(newCount, 'new case') + ' this session' : 'Latest generation'}
                </span>
                {newCount > 0 ? <Button small onClick={onViewNew}>View new cases</Button> : null}
              </div>

              {summary ? (
                <details className="rounded-md border border-line-soft bg-panel-alt px-2.5 py-2">
                  <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
                    <Icon name="chevronDown" size={13} className="text-text-mute" />
                    <span className="flex-1 text-caption font-semibold text-text">Requirement coverage</span>
                    <Badge tone="neutral" dot={false}>{formatCount((summary.requirements || []).length, 'requirement')}</Badge>
                  </summary>
                  <div className="mt-2 flex flex-col gap-1.5">
                    {(summary.requirements || []).map((item, index) => {
                      const statusRaw = String(item.status || (item.covered ? 'covered' : 'gap')).toLowerCase();
                      const isCovered = item.covered === true || statusRaw === 'covered';
                      const tone = isCovered ? 'ok' : statusRaw === 'partial' ? 'info' : 'warn';
                      const refLabel = item.ref || item.requirement_id;
                      const reqText = item.statement || item.requirement || item.description || refLabel || 'Requirement';
                      return (
                        <div key={String(index)} className="rounded-md border border-line-soft bg-panel px-2.5 py-2 text-caption">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={tone}>{statusRaw}</Badge>
                            {refLabel ? <span className="font-mono text-micro font-semibold text-text-mute">{refLabel}</span> : null}
                            <span className="min-w-0 font-medium text-text">{reqText}</span>
                          </div>
                          {item.note ? (
                            <p className="mt-1 aa-wrap-anywhere text-caption text-text-dim">
                              <span className="font-semibold text-text-mute">{isCovered ? 'Evidence: ' : 'Gap: '}</span>
                              {item.note}
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                    {[...(summary.unsupported_coverage || []), ...(summary.unsupported_claims || [])].map((claim, index) => (
                      <p key={String(index)} className="aa-wrap-anywhere text-caption text-warn">Unsupported coverage claim: {claim}</p>
                    ))}
                    {summary.note ? <p className="aa-wrap-anywhere text-caption text-text-mute">{summary.note}</p> : null}
                  </div>
                </details>
              ) : null}

              {questions.length > 0 ? (
                <details open className="rounded-md border border-line-soft bg-panel-alt px-2.5 py-2">
                  <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
                    <Icon name="chevronDown" size={13} className="text-text-mute" />
                    <span className="flex-1 text-caption font-semibold text-text">Clarifications</span>
                    <Badge tone="warn">{formatCount(questions.length, 'question')}</Badge>
                  </summary>
                  <p className="mt-1.5 text-caption text-text-mute">Answer what you know, then refine the suite with the same providers.</p>
                  <div className="mt-2 flex flex-col gap-2.5">
                    {questions.map((item, index) => {
                      const isText = typeof item === 'string';
                      const key = (!isText && item.id) ? item.id : 'question_' + String(index);
                      const questionText = isText ? item : (item.question || item.text || 'Question');
                      const whyText = isText ? undefined : item.why;
                      return (
                        <label key={key} className="flex flex-col gap-1">
                          <span className="text-body-sm font-medium text-text">{questionText}</span>
                          {whyText ? <span className="text-micro text-text-mute">{whyText}</span> : null}
                          <Input
                            value={answers[key] || ''}
                            placeholder="Your answer"
                            className="h-8"
                            onChange={(event) => setAnswerState({ activityId, values: { ...answers, [key]: event.target.value } })}
                          />
                        </label>
                      );
                    })}
                  </div>
                  <Button
                    small
                    icon="send"
                    className="mt-2.5"
                    loading={phase === 'running'}
                    disabled={phase === 'running' || !activityId}
                    onClick={() => void submitAnswers()}
                  >
                    {phase === 'running' ? 'Refining…' : 'Refine suite'}
                  </Button>
                </details>
              ) : null}
            </section>
          ) : null}

          <section className="flex flex-col gap-1.5">
            <h3 className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Mode</h3>
            <Segmented
              label="Generation mode"
              value={mode}
              onChange={(id) => setMode(id as Mode)}
              items={[
                { id: 'Single', label: 'Single endpoint' },
                { id: 'Flow', label: 'Flow' },
                { id: 'General', label: 'General' },
              ]}
            />
            <p className="text-caption text-text-mute">
              {mode === 'Flow'
                ? 'Cases chain the selected requests in order. Drag rows or use the arrows; the order is saved to this project.'
                : mode === 'General'
                  ? 'Manual scenarios from your requirements; a tester records each outcome.'
                  : 'Each selected request gets its own cases.'}
            </p>
          </section>

          <section className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <h3 className="flex-1 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">
                {'Requests · ' + String(selectedEndpoints.length) + ' of ' + String(eligibleEndpoints.length)}
                {mode === 'General' ? ' (optional)' : ''}
              </h3>
              {eligibleEndpoints.length > 0 ? (
                <button
                  type="button"
                  className="text-caption font-semibold text-accent hover:underline"
                  onClick={() => setEndpointIds(selectedEndpoints.length === eligibleEndpoints.length ? [] : eligibleEndpoints.map((item) => item.id))}
                >
                  {selectedEndpoints.length === eligibleEndpoints.length ? 'Select none' : 'Select all'}
                </button>
              ) : null}
            </div>
            {eligibleEndpoints.length > 6 ? (
              <Input
                type="search"
                value={endpointQuery}
                placeholder="Filter requests"
                aria-label="Filter requests"
                className="h-8"
                onChange={(event) => setEndpointQuery(event.target.value)}
              />
            ) : null}
            <div className="aa-scroll max-h-[16rem] overflow-y-auto rounded-md border border-line bg-panel-alt p-1">
              {eligibleEndpoints.length === 0 ? (
                <p className="px-1.5 py-1.5 text-caption text-text-mute">
                  No requests are enabled for generation. Enable requests in API Workspace first.
                </p>
              ) : listedEndpoints.length === 0 ? (
                <p className="px-1.5 py-1.5 text-caption text-text-mute">No requests match the filter.</p>
              ) : null}
              {listedEndpoints.map((endpoint) => {
                const checked = endpointIds.includes(endpoint.id);
                const position = selectedEndpoints.findIndex((item) => item.id === endpoint.id);
                const sortable = mode === 'Flow' && checked;
                return (
                  <div
                    key={endpoint.id}
                    draggable={sortable && !needle}
                    onDragStart={(event) => {
                      if (!sortable) return;
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', endpoint.id);
                      setDraggingId(endpoint.id);
                    }}
                    onDragOver={(event) => {
                      if (sortable && draggingId) {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        setDropId(endpoint.id);
                      }
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const sourceId = event.dataTransfer.getData('text/plain') || draggingId;
                      if (sourceId) void reorderFlowEndpoints(sourceId, endpoint.id);
                      setDraggingId(null);
                      setDropId(null);
                    }}
                    onDragEnd={() => { setDraggingId(null); setDropId(null); }}
                    className={cx(
                      'flex items-center gap-2 rounded px-1.5 py-1 hover:bg-hover',
                      sortable && !needle ? 'cursor-grab active:cursor-grabbing' : '',
                      draggingId === endpoint.id ? 'opacity-40' : '',
                      dropId === endpoint.id ? 'outline outline-1 outline-accent' : '',
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      aria-label={'Generate for ' + (endpoint.name || endpoint.url)}
                      onChange={() => setEndpointIds(toggle(endpointIds, endpoint.id))}
                    />
                    {mode === 'Flow' ? (
                      <span className="w-5 shrink-0 text-center font-mono text-micro text-text-mute" title="Position in the Flow">
                        {checked ? String(position + 1) : '–'}
                      </span>
                    ) : null}
                    <MethodBadge method={endpoint.method} />
                    <span className="min-w-0 flex-1 truncate text-body-sm text-text" title={endpoint.url}>{endpoint.name || endpoint.url}</span>
                    {sortable ? (
                      <span className="flex shrink-0 items-center">
                        <IconButton
                          icon="arrowUp"
                          label={'Move ' + (endpoint.name || endpoint.url) + ' earlier'}
                          className="h-6 w-6"
                          disabled={position <= 0}
                          onClick={() => {
                            const previousId = selectedEndpoints[position - 1]?.id;
                            if (previousId) void reorderFlowEndpoints(endpoint.id, previousId);
                          }}
                        />
                        <IconButton
                          icon="arrowDown"
                          label={'Move ' + (endpoint.name || endpoint.url) + ' later'}
                          className="h-6 w-6"
                          disabled={position < 0 || position >= selectedEndpoints.length - 1}
                          onClick={() => {
                            const nextId = selectedEndpoints[position + 1]?.id;
                            if (nextId) void reorderFlowEndpoints(endpoint.id, nextId);
                          }}
                        />
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>

          {mode !== 'General' ? (
            <section className="flex flex-col gap-1.5">
              <label htmlFor="generate-test-collection" className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">
                Save to collection
              </label>
              <TestCollectionPicker
                id="generate-test-collection"
                projectId={projectId}
                value={testCollection?.id || ''}
                collections={testCollections}
                disabled={phase === 'running'}
                onChange={(_, collection) => setTestCollection(collection)}
                onCreated={() => onTestCollectionCreated()}
                hint={testCollection
                  ? (mode === 'Flow' ? 'Generated flows' : 'Generated cases') + ' are saved in ' + testCollection.name + '.'
                  : 'Cases are saved without a collection. Choose one, or create one, to group them.'}
              />
            </section>
          ) : null}

          {mode === 'General' ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Collection name</span>
              <Input value={generalName} placeholder="General scenarios" className="h-8" onChange={(event) => setGeneralName(event.target.value)} />
            </label>
          ) : null}

          <label className="flex flex-col gap-1.5">
            <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Requirements for this run</span>
            <Textarea
              rows={4}
              className="text-body-sm"
              value={requirements}
              placeholder="Business rules, edge cases, or expected behavior..."
              onChange={(event) => setRequirements(event.target.value)}
            />
            <span className="text-caption text-text-mute">Used for this generation only. Saved project knowledge is added separately.</span>
          </label>

          <details className="rounded-md border border-line bg-panel-alt px-3 py-2">
            <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
              <Icon name="chevronRight" size={13} className="text-text-mute" />
              <span className="flex-1 text-caption font-semibold text-text">Project context</span>
              <span className="text-caption text-text-mute">{contextCount ? formatCount(contextCount, 'source') : 'None'}</span>
            </summary>
            <div className="mt-2 flex flex-col gap-2">
              <p className="text-caption text-text-mute">
                Only checked Knowledge Hub pages are sent. Pick a feature and its linked services for focused generation.
              </p>
              <div className="aa-scroll flex max-h-[11rem] flex-col gap-1 overflow-y-auto">
                {scopes.length === 0 ? <p className="text-caption text-text-mute">No Knowledge Hub pages yet.</p> : null}
                {scopes.map((scope) => (
                  <label key={scope.id} className="flex cursor-pointer items-center gap-2 text-caption text-text-dim">
                    <Checkbox
                      checked={briefIds.includes(scope.id)}
                      aria-label={'Include Knowledge Hub page ' + (scope.name || scope.id)}
                      onChange={() => setBriefIds(toggle(briefIds, scope.id))}
                    />
                    <span className="truncate">{scope.name || scope.id}</span>
                    <span className="ml-auto shrink-0 text-micro uppercase tracking-label text-text-mute">{scope.scope_type || 'feature'}</span>
                  </label>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Chat thread</span>
                  <Select value={threadId} className="h-8" onChange={(event) => setThreadId(event.target.value)}>
                    <option value="">No chat thread</option>
                    {threads.map((thread) => (
                      <option key={thread.id} value={thread.id}>{thread.title + (thread.archived ? ' (archived)' : '')}</option>
                    ))}
                  </Select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Knowledge coverage</span>
                  <Select
                    value={coverage}
                    className="h-8"
                    title="Changed knowledge focuses on recent approved updates; full knowledge includes all relevant saved context."
                    onChange={(event) => setCoverage(event.target.value as 'changed' | 'full')}
                  >
                    <option value="changed">Changed knowledge</option>
                    <option value="full">Full knowledge</option>
                  </Select>
                </label>
              </div>
            </div>
          </details>

          {savedCases.length > 0 ? (
            <details className="rounded-md border border-line bg-panel-alt px-3 py-2">
              <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
                <Icon name="chevronRight" size={13} className="text-text-mute" />
                <span className="flex-1 text-caption font-semibold text-text">Example cases</span>
                <span className="text-caption text-text-mute">{chosenExampleIds.length ? formatCount(chosenExampleIds.length, 'example') : 'None'}</span>
              </summary>
              <p className="mt-2 text-caption text-text-mute">
                Chosen cases show the providers the style you want. Tick a whole collection or revision, or open one to pick single cases.
              </p>
              <div className="mt-2">
                <ExampleCasePicker
                  cases={savedCases}
                  revisions={revisions}
                  testCollections={testCollections}
                  generalCollections={generalCollections}
                  selected={chosenExampleIds}
                  onChange={setExampleIds}
                />
              </div>
            </details>
          ) : null}
        </div>
      </Drawer>
      <LoadingModal
        open={phase === 'running' && progressVisible}
        title={taskTitle}
        description={taskTitle.startsWith('Refining')
          ? 'Applying your clarification answers to the generated suite.'
          : 'Building the suite from the selected endpoints, requirements, and project knowledge.'}
        onClose={() => setProgressVisible(false)}
      />
      {phase === 'running' && !progressVisible ? (
        <TaskProgressStatus label="Test case generation is still running" onClick={() => setProgressVisible(true)} />
      ) : null}
    </>
  );
}
