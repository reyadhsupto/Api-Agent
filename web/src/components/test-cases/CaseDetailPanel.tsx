'use client';

import React, { useRef, useState } from 'react';

import AssertionsEditor, { countEnabled, normalizeAssertionGroups } from '@/components/ui/AssertionsEditor';
import {
  Badge, Button, IconButton, Input, Menu, MethodBadge, Modal, Notice, Spinner, StatusPill, Tabs, Textarea, cx,
} from '@/components/ui/primitives';
import { formatLatency, prettyPayload, relativeTime, truncate } from '@/lib/format';
import { api } from '@/lib/api';
import { deleteCase, outcomeTone, recordManualOutcome, saveCases } from '@/lib/testcases';
import { showToast } from '@/components/ui/toast';
import type { Assertions, ExecutionResult, FlowStep, Project, SavedRequest, TestCase } from '@/types/api';

import FlowStepsEditor from './flow/FlowStepsEditor';
import RequestForm from './flow/RequestForm';
import ResolvedText from './flow/ResolvedText';
import { caseCollectionId, runtimeValues, stepCollectionId } from './flow/resolve';
import StepResults, { AssertionLines } from './flow/StepResults';
import DuplicateCaseDialog from './DuplicateCaseDialog';
import {
  endpointOf, orderSteps, requestCopyOf, stepName, stepsForSave, validateSteps, type RequestCopy,
} from './flow/stepModel';
import { caseKind, splitCaseName } from './useTestCaseWorkspace';

/**
 * Derive a flaky signal from recent executions.
 *
 * Three or more non-pass outcomes in the last ten runs mark a case as flaky.
 */
function isFlaky(executions: ExecutionResult[] | undefined): boolean {
  if (!executions?.length) return false;
  return executions.slice(-10).filter((item) => item.status !== 'passed').length >= 3;
}

const RESULT_LABEL: Record<string, string> = {
  passed: 'Passed', failed: 'Failed', error: 'Error', not_run: 'Not run',
};

export interface CaseDetailPanelProps {
  testCase: TestCase;
  projectId: string;
  /** Held in an older revision; edits and deletes are disabled. */
  readOnly: boolean;
  /** Normalised latest result. */
  status: string;
  lastRunAt?: string;
  /** Latest result from this session, from the panel or the list. */
  result?: ExecutionResult;
  running: boolean;
  /** Position label such as "3 of 48". */
  position?: string;
  /** Saved requests, for adding flow steps and refreshing them. */
  endpoints: SavedRequest[];
  /** Project, for showing `{{variables}}` with their current values. */
  project?: Project | null;
  /** Request collection names by id. */
  collectionNames: Record<string, string>;
  /** Whether the panel is widened for editing. */
  expanded: boolean;
  onToggleExpand: () => void;
  /** Run the case; `edited` is the just-saved version when Save and run was used. */
  onRun: (edited?: TestCase) => void;
  onResult: (id: string, result: ExecutionResult) => void;
  onDeleted: (id: string) => void;
  onDuplicated: (testCase: TestCase) => void;
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
}

/**
 * Show one case with its overview, request or steps, checks, result, and history.
 *
 * The header holds the one primary action: Run for API and Flow cases, Pass or
 * Fail for manual ones. Edits in any tab raise a footer with Save and Discard,
 * so changes are never hidden behind a menu, and Run becomes Save and run so a
 * run never uses unsaved edits. Flows are edited step by step, each with its
 * own request copy, checks and values from earlier steps; case-level checks do
 * not run for flows, so flows have no Assertions tab. Mount it with
 * `key={case.id}` so switching cases starts from the stored values.
 *
 * @param props - Case, its state, and handlers.
 * @returns Panel element.
 */
export default function CaseDetailPanel({
  testCase, projectId, readOnly, status, lastRunAt, result, running, position, endpoints, project, collectionNames,
  expanded, onToggleExpand, onRun, onResult, onDeleted, onDuplicated, onSaved, onDirtyChange, onPrev, onNext, onClose,
}: CaseDetailPanelProps) {
  const kind = caseKind(testCase);
  const isGeneral = kind === 'manual';
  const isFlow = kind === 'flow';
  const { code } = splitCaseName(testCase.name);

  const [tab, setTab] = useState('overview');
  const [name, setName] = useState(testCase.name);
  const [description, setDescription] = useState(testCase.description || '');
  const [expectedResult, setExpectedResult] = useState(testCase.expected_result || '');
  const [testData, setTestData] = useState(testCase.test_data || '');
  const [tags, setTags] = useState<string[]>(() => testCase.technique_tags || []);
  const [refs, setRefs] = useState<string[]>(() => testCase.requirement_refs || []);
  const [tagDraft, setTagDraft] = useState('');
  const [refDraft, setRefDraft] = useState('');
  const [labelsEditing, setLabelsEditing] = useState(false);
  // Stored cases may hold either assertion shape; the editor needs lists.
  const [assertions, setAssertions] = useState<Assertions>(() => normalizeAssertionGroups(testCase.assertions));
  const [steps, setSteps] = useState<FlowStep[]>(() => orderSteps(testCase.steps));
  const [request, setRequest] = useState<RequestCopy>(() => requestCopyOf(testCase.request));
  // Blocking request errors (invalid JSON bodies) by step id, or "request" for a single case.
  const [requestErrors, setRequestErrors] = useState<Record<string, string>>({});
  const [attempted, setAttempted] = useState(false);
  // Bumped on discard so the request and step editors start again from the stored case.
  const [editorVersion, setEditorVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [history, setHistory] = useState<ExecutionResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [manualOutcome, setManualOutcome] = useState<'passed' | 'failed' | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [duplicateOpen, setDuplicateOpen] = useState(false);

  const flag = isFlaky(history || undefined);
  const orderedFlowSteps = steps;
  // Incomplete mapping rows are only reported after a save attempt, so typing is not interrupted.
  const stepIssues = isFlow
    ? validateSteps(steps).filter((issue) => attempted || !issue.message.endsWith('needs a source and a destination.'))
    : [];
  const blockingRequestError = Object.values(requestErrors)[0] || null;
  const singleScope = { project, collectionId: caseCollectionId(testCase, endpoints) };
  const manualSteps = (testCase.manual_steps || []).map((step) => String(step).trim()).filter(Boolean);
  const ran = relativeTime(lastRunAt);

  /** Mark the panel as edited and tell the page. */
  const touch = () => {
    if (!dirty) {
      setDirty(true);
      onDirtyChange(true);
    }
  };

  /** Clear the edited flag after a save or discard. */
  const settle = () => {
    setDirty(false);
    onDirtyChange(false);
  };

  /** Put every field back to the stored case. */
  const discard = () => {
    setName(testCase.name);
    setDescription(testCase.description || '');
    setExpectedResult(testCase.expected_result || '');
    setTestData(testCase.test_data || '');
    setTags(testCase.technique_tags || []);
    setRefs(testCase.requirement_refs || []);
    setTagDraft('');
    setRefDraft('');
    setLabelsEditing(false);
    setAssertions(normalizeAssertionGroups(testCase.assertions));
    setSteps(orderSteps(testCase.steps));
    setRequest(requestCopyOf(testCase.request));
    setRequestErrors({});
    setAttempted(false);
    setEditorVersion((current) => current + 1);
    setError(null);
    settle();
  };

  /** Add a trimmed tag/reference without duplicates. */
  const addLabel = (value: string, current: string[], update: (next: string[]) => void, clear: () => void) => {
    const normalized = value.trim();
    if (!normalized || current.some((item) => item.toLocaleLowerCase() === normalized.toLocaleLowerCase())) return;
    update([...current, normalized]);
    clear();
    touch();
  };

  /** Remove one tag or requirement reference from the editable case. */
  const removeLabel = (value: string, current: string[], update: (next: string[]) => void) => {
    update(current.filter((item) => item !== value));
    touch();
  };

  /** Record or clear one blocking request error. */
  const setRequestError = (key: string, message: string | null) => {
    setRequestErrors((current) => {
      if ((current[key] || null) === message) return current;
      const next = { ...current };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });
  };

  /** The case as it would be saved now, or an error message. */
  const buildCase = (): { value: TestCase } | { error: string; tab: string } => {
    if (isFlow) {
      const problems = validateSteps(steps);
      if (problems.length) return { error: problems[0].message + (problems.length > 1 ? ' (' + String(problems.length - 1) + ' more on the steps below)' : ''), tab: 'steps' };
    }
    if (blockingRequestError) return { error: blockingRequestError, tab: isFlow ? 'steps' : 'request' };
    if (!isFlow && !isGeneral && !request.url.trim()) return { error: 'The request needs a URL.', tab: 'request' };
    return {
      value: {
        ...testCase,
        name: name.trim() || 'Untitled case',
        description,
        technique_tags: tags,
        requirement_refs: refs,
        ...(isGeneral ? { expected_result: expectedResult.trim(), test_data: testData.trim() } : {}),
        assertions: normalizeAssertionGroups(assertions),
        ...(isFlow ? { steps: stepsForSave(steps) } : {}),
        ...(!isFlow && !isGeneral ? { request: endpointOf(request) } : {}),
      },
    };
  };

  /**
   * Persist name, overview, checks, and request or step edits.
   *
   * @returns The saved case, or null when it could not be saved.
   */
  const save = async (): Promise<TestCase | null> => {
    if (readOnly) return null;
    setAttempted(true);
    const built = buildCase();
    if ('error' in built) {
      setError(built.error);
      setTab(built.tab);
      return null;
    }
    setBusy(true);
    setError(null);
    try {
      await saveCases(projectId, [built.value]);
      setLabelsEditing(false);
      settle();
      showToast('Test case saved.', 'success');
      onSaved();
      return built.value;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the case');
      return null;
    } finally {
      setBusy(false);
    }
  };

  /** Run the case, saving edits first so history never records an unsaved version. */
  const run = async () => {
    if (dirty && !readOnly) {
      const saved = await save();
      if (!saved) return;
      onRun(saved);
    } else {
      onRun();
    }
    setTab('result');
  };

  /** Load execution history the first time the tab opens. */
  const loadHistory = async () => {
    setTab('history');
    if (history) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.get<{ executions: ExecutionResult[] }>(
        '/api/v1/projects/' + projectId + '/test-cases/' + testCase.id + '/history?limit=50',
      );
      setHistory(data.executions || []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load history');
    } finally {
      setBusy(false);
    }
  };

  /** Record a manual outcome for a requirements-only case. */
  const recordManual = async (outcome: 'passed' | 'failed') => {
    setManualBusy(true);
    setError(null);
    try {
      const response = await recordManualOutcome(projectId, testCase.id, outcome, reason.trim());
      onResult(testCase.id, response);
      setReason('');
      setManualOutcome(null);
      setHistory(null);
      onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not record the outcome');
    } finally {
      setManualBusy(false);
    }
  };

  /** Delete the case after confirmation and let the page drop it. */
  const remove = async () => {
    if (readOnly) return;
    setBusy(true);
    setError(null);
    try {
      await deleteCase(projectId, testCase.id);
      setDeleteOpen(false);
      settle();
      showToast('Test case deleted.', 'success');
      onDeleted(testCase.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete the case');
      setBusy(false);
    }
  };

  /** Copy a link that opens this case with the current filters. */
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      showToast('Link copied.', 'success');
    } catch {
      showToast('Could not copy the link.', 'error');
    }
  };

  const shownStatus = result?.status || status;
  const root = useRef<HTMLDivElement>(null);

  /** Close on Escape pressed inside the panel; dialogs stacked above it handle their own. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || !root.current?.contains(event.target)) return;
    event.stopPropagation();
    onClose();
  };

  return (
    <div ref={root} onKeyDown={onKeyDown} className="flex h-full min-h-0 flex-col">
      <header className="border-b border-line px-4 pb-3 pt-3">
        <div className="flex items-center gap-1">
          {code ? <span className="font-mono text-micro font-semibold text-text-mute">{code}</span> : null}
          {position ? <span className="text-micro text-text-mute">{(code ? ' · ' : '') + position}</span> : null}
          <span className="ml-auto flex items-center">
            <IconButton
              icon={expanded ? 'collapse' : 'expand'}
              label={expanded ? 'Collapse the panel' : 'Expand the panel'}
              title={expanded ? 'Collapse the panel' : 'Expand the panel'}
              onClick={onToggleExpand}
            />
            <IconButton icon="arrowUp" label="Previous case" disabled={!onPrev} onClick={onPrev} />
            <IconButton icon="arrowDown" label="Next case" disabled={!onNext} onClick={onNext} />
            <Menu
              label={'More actions for ' + testCase.name}
              items={[
                { label: 'Copy link', icon: 'copy', onSelect: () => void copyLink() },
                { label: 'Duplicate case…', icon: 'copy', onSelect: () => setDuplicateOpen(true) },
                { label: 'Delete case…', icon: 'trash', danger: true, disabled: readOnly, onSelect: () => setDeleteOpen(true) },
              ]}
            />
            <IconButton icon="close" label="Close case" onClick={onClose} />
          </span>
        </div>
        <textarea
          value={name}
          rows={1}
          readOnly={readOnly}
          aria-label="Case title"
          onChange={(event) => { setName(event.target.value.replace(/\n/g, ' ')); touch(); }}
          className={cx(
            'mt-1 w-full resize-none overflow-hidden rounded-md border border-transparent bg-transparent px-1 py-0.5 -mx-1',
            'text-body font-bold leading-snug text-text [field-sizing:content]',
            'hover:border-line focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25',
            readOnly && 'hover:border-transparent',
          )}
        />
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Badge tone={outcomeTone(shownStatus === 'not_run' ? '' : shownStatus)}>{RESULT_LABEL[shownStatus] || shownStatus}</Badge>
          {ran ? <span className="text-caption text-text-mute" title={lastRunAt}>{ran}</span> : null}
          <span className="text-caption text-text-mute">·</span>
          <span className="text-caption font-semibold text-text-dim">{kind === 'api' ? 'API' : kind === 'flow' ? 'Flow' : 'Manual'}</span>
          {testCase.type ? <span className="text-caption capitalize text-text-dim">{testCase.type}</span> : null}
          {flag ? <Badge tone="warn">flaky</Badge> : null}
          <span className="ml-auto flex items-center gap-1.5">
            {isGeneral ? (
              <>
                <Button small tone="success" icon="check" disabled={manualBusy} onClick={() => { setError(null); setManualOutcome('passed'); }}>
                  Pass
                </Button>
                <Button small tone="dangerSolid" icon="close" disabled={manualBusy} onClick={() => { setError(null); setManualOutcome('failed'); }}>
                  Fail
                </Button>
              </>
            ) : (
              <Button small tone="primary" icon="play" loading={running} disabled={running || busy || (dirty && Boolean(blockingRequestError))} onClick={() => void run()}>
                {running ? 'Running…' : dirty && !readOnly ? 'Save and run' : 'Run'}
              </Button>
            )}
          </span>
        </div>
        {readOnly ? (
          <p className="mt-2 rounded-md border border-line-soft bg-panel-alt px-2.5 py-1.5 text-caption text-text-dim">
            This case belongs to an older revision and is read-only.
          </p>
        ) : null}
      </header>

      <Tabs
        className="px-3"
        value={tab}
        onChange={(next) => {
          if (next === 'history') void loadHistory();
          else setTab(next);
        }}
        tabs={[
          { id: 'overview', label: 'Overview' },
          ...(isFlow ? [{ id: 'steps', label: 'Steps', badge: steps.length || undefined }] : []),
          ...(!isFlow && !isGeneral ? [{ id: 'request', label: 'Request' }] : []),
          ...(isFlow ? [] : [{ id: 'assertions', label: 'Assertions', badge: countEnabled(assertions) || undefined }]),
          { id: 'result', label: 'Result' },
          { id: 'history', label: 'History', badge: history?.length || undefined },
        ]}
      />

      <div className="aa-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {error ? <div className="mb-3"><Notice tone="bad" inline>{error}</Notice></div> : null}

        {tab === 'overview' ? (
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Overview</span>
              <Textarea
                rows={3}
                value={description}
                aria-label="Case overview"
                placeholder="Describe the purpose of this case"
                readOnly={readOnly}
                className="text-body-sm"
                onChange={(event) => { setDescription(event.target.value); touch(); }}
              />
            </label>

            {isGeneral ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Expected outcome</span>
                  <Textarea
                    rows={3}
                    value={expectedResult}
                    maxLength={4000}
                    aria-label="Expected outcome"
                    placeholder="What the tester should see when the case passes"
                    readOnly={readOnly}
                    className="text-body-sm"
                    onChange={(event) => { setExpectedResult(event.target.value); touch(); }}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Test data</span>
                  <Textarea
                    rows={3}
                    value={testData}
                    maxLength={4000}
                    aria-label="Test data"
                    placeholder="Accounts, inputs or files the tester uses"
                    readOnly={readOnly}
                    className="text-body-sm"
                    onChange={(event) => { setTestData(event.target.value); touch(); }}
                  />
                </label>
              </div>
            ) : null}

            {(isGeneral ? manualSteps.length : isFlow ? orderedFlowSteps.length : 0) > 0 ? (
              <section>
                <h3 className="mb-1.5 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">
                  {'Test process · ' + String(isGeneral ? manualSteps.length : orderedFlowSteps.length) + ' steps'}
                </h3>
                <ol className="divide-y divide-line-soft rounded-md border border-line-soft bg-panel-alt">
                  {isGeneral ? manualSteps.map((step, index) => (
                    <li key={String(index)} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2 px-3 py-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full border border-line-strong bg-panel text-micro font-bold text-accent">{index + 1}</span>
                      <p className="min-w-0 whitespace-pre-wrap text-body-sm leading-relaxed text-text">{step}</p>
                    </li>
                  )) : orderedFlowSteps.map((step, index) => {
                    const endpoint = step.endpoint || {};
                    const endpointName = String(endpoint.name || '').trim();
                    const method = String(endpoint.method || '').trim().toUpperCase();
                    const url = String(endpoint.url || '').trim();
                    const endpointLabel = [method, url].filter(Boolean).join(' ');
                    const scope = { project, collectionId: stepCollectionId(step, endpoints), runtime: runtimeValues(step, index + 1) };
                    const instruction = String(step.description || endpointName || endpointLabel || stepName(step, index + 1));
                    return (
                      <li key={String(step.step_id || step.step_order || index)} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2 px-3 py-2">
                        <span className="flex h-5 w-5 items-center justify-center rounded-full border border-line-strong bg-panel text-micro font-bold text-accent">{index + 1}</span>
                        <div className="min-w-0">
                          <p className="whitespace-pre-wrap text-body-sm font-medium leading-relaxed text-text">{instruction}</p>
                          {endpointLabel ? (
                            <p className="mt-0.5 aa-wrap-anywhere font-mono text-micro text-text-mute">
                              {method ? method + ' ' : ''}
                              <ResolvedText text={url} scope={scope} />
                            </p>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ) : null}

            {isFlow ? (
              <Button small icon="edit" className="self-start" onClick={() => setTab('steps')}>
                {readOnly ? 'View steps and checks' : 'Edit steps and checks'}
              </Button>
            ) : null}

            {!isGeneral && !isFlow && testCase.request ? (
              <section>
                <h3 className="mb-1.5 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Request</h3>
                <p className="flex min-w-0 items-center gap-2">
                  <MethodBadge method={request.method} />
                  <ResolvedText text={request.url} scope={singleScope} className="aa-wrap-anywhere font-mono text-caption text-text-dim" />
                </p>
              </section>
            ) : null}

            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Tags and requirements</h3>
                {!readOnly ? (
                  <Button small icon={labelsEditing ? 'check' : 'edit'} onClick={() => {
                    setLabelsEditing((editing) => !editing);
                    setTagDraft('');
                    setRefDraft('');
                  }}>
                    {labelsEditing ? 'Done' : 'Edit'}
                  </Button>
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <p className="mb-1 text-caption text-text-dim">Technique tags</p>
                  <div className="flex min-h-7 flex-wrap items-center gap-1">
                    {tags.map((tag) => (
                      <span key={'t-' + tag} className="inline-flex items-center gap-0.5">
                        <Badge tone="accent" dot={false}>{tag}</Badge>
                        {labelsEditing ? <IconButton icon="close" label={'Remove tag ' + tag} className="h-6 w-6" onClick={() => removeLabel(tag, tags, setTags)} /> : null}
                      </span>
                    ))}
                    {!tags.length ? <span className="text-caption text-text-mute">No tags</span> : null}
                  </div>
                  {labelsEditing ? (
                    <form className="mt-1.5 flex gap-1.5" onSubmit={(event) => { event.preventDefault(); addLabel(tagDraft, tags, setTags, () => setTagDraft('')); }}>
                      <Input value={tagDraft} aria-label="Technique tag" placeholder="e.g. BVA" onChange={(event) => setTagDraft(event.target.value)} />
                      <Button small onClick={() => addLabel(tagDraft, tags, setTags, () => setTagDraft(''))}>Add</Button>
                    </form>
                  ) : null}
                </div>
                <div className="min-w-0">
                  <p className="mb-1 text-caption text-text-dim">Requirement references</p>
                  <div className="flex min-h-7 flex-wrap items-center gap-1">
                    {refs.map((ref) => (
                      <span key={'r-' + ref} className="inline-flex items-center gap-0.5">
                        <Badge tone="neutral" dot={false}>{ref}</Badge>
                        {labelsEditing ? <IconButton icon="close" label={'Remove requirement reference ' + ref} className="h-6 w-6" onClick={() => removeLabel(ref, refs, setRefs)} /> : null}
                      </span>
                    ))}
                    {!refs.length ? <span className="text-caption text-text-mute">No references</span> : null}
                  </div>
                  {labelsEditing ? (
                    <form className="mt-1.5 flex gap-1.5" onSubmit={(event) => { event.preventDefault(); addLabel(refDraft, refs, setRefs, () => setRefDraft('')); }}>
                      <Input value={refDraft} aria-label="Requirement reference" placeholder="e.g. FOD-7" onChange={(event) => setRefDraft(event.target.value)} />
                      <Button small onClick={() => addLabel(refDraft, refs, setRefs, () => setRefDraft(''))}>Add</Button>
                    </form>
                  ) : null}
                </div>
              </div>
            </section>
          </div>
        ) : null}

        {tab === 'assertions' ? (
          <div className="flex flex-col gap-2.5">
            {isGeneral ? (
              <p className="rounded-md border border-line bg-panel-alt p-2.5 text-caption text-text-dim">
                Manual scenarios are not checked automatically. Use Pass or Fail to record the outcome.
              </p>
            ) : null}
            <AssertionsEditor
              value={assertions}
              onChange={(next) => { setAssertions(next); touch(); }}
              hint={isGeneral ? 'not run for general scenarios' : 'run with this case'}
              readOnly={readOnly}
            />
          </div>
        ) : null}

        {tab === 'steps' && isFlow ? (
          <FlowStepsEditor
            key={editorVersion}
            steps={steps}
            onChange={(next) => { setSteps(next); touch(); }}
            endpoints={endpoints}
            collectionNames={collectionNames}
            issues={stepIssues}
            result={result}
            readOnly={readOnly}
            onRequestError={(stepId, message) => setRequestError(stepId, message)}
            showExpandHint={!expanded}
            project={project}
            projectId={projectId}
            caseId={testCase.id}
            onExpand={onToggleExpand}
          />
        ) : null}

        {tab === 'request' && !isFlow && !isGeneral ? (
          <RequestForm
            key={editorVersion}
            value={request}
            readOnly={readOnly}
            onChange={(next) => { setRequest(next); touch(); }}
            onErrorChange={(message) => setRequestError('request', message)}
            scope={singleScope}
            note="Edits change this case's copy only; the saved request in API Workspace is unchanged."
          />
        ) : null}

        {tab === 'result' ? (
          running && !result ? (
            <Spinner label="Running the case" />
          ) : !result ? (
            <p className="text-caption text-text-mute">
              {isGeneral ? 'Record a result with Pass or Fail.' : 'Run this case to see its response here.'}
              {lastRunAt ? ' Earlier runs are in History.' : ''}
            </p>
          ) : isFlow ? (
            <StepResults result={result} steps={steps} />
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={outcomeTone(result.status)}>{result.status}</Badge>
                {result.request_method ? <MethodBadge method={result.request_method} /> : null}
                {result.response_status ? <StatusPill status={result.response_status} /> : null}
                {result.latency_ms ? <Badge tone="neutral">{formatLatency(result.latency_ms)}</Badge> : null}
              </div>
              {result.request_url ? <p className="aa-wrap-anywhere font-mono text-caption text-text-dim">{result.request_url}</p> : null}
              <AssertionLines detail={result.assertion_detail} />
              {result.request_body ? (
                <details className="rounded-md border border-line bg-panel-alt px-2 py-1.5">
                  <summary className="cursor-pointer text-caption font-semibold text-text-dim">Request body</summary>
                  <pre className="aa-scroll aa-wrap-anywhere mt-1 max-h-[16rem] overflow-auto font-mono text-caption text-text">{prettyPayload(result.request_body)}</pre>
                </details>
              ) : null}
              {result.response_body ? (
                <details className="rounded-md border border-line bg-panel-alt px-2 py-1.5" open>
                  <summary className="cursor-pointer text-caption font-semibold text-text-dim">Response body</summary>
                  <pre className="aa-scroll aa-wrap-anywhere mt-1 max-h-[24rem] overflow-auto font-mono text-caption text-text">{prettyPayload(result.response_body)}</pre>
                </details>
              ) : null}
            </div>
          )
        ) : null}

        {tab === 'history' ? (
          <div className="flex flex-col gap-2">
            {busy && history === null ? <Spinner label="Loading execution history" /> : null}
            {history !== null && history.length === 0 ? <p className="text-caption text-text-mute">This case has not been executed yet.</p> : null}
            {flag ? <Notice tone="warn" inline>Flaky signal: three or more of the last ten executions did not pass.</Notice> : null}
            {history?.map((item, index) => (
              <details key={String(item.id || index)} className="rounded-md border border-line bg-panel-alt px-2 py-1.5">
                <summary className="flex cursor-pointer flex-wrap items-center gap-1.5 text-caption text-text-dim">
                  <span className="font-mono text-micro text-text-mute">#{String(history.length - index)}</span>
                  <Badge tone={outcomeTone(item.status)}>{item.status}</Badge>
                  <span>{formatLatency(item.latency_ms)}</span>
                  <span className="ml-auto text-text-mute">{truncate(String(item.created_at || item.executed_at || ''), 22)}</span>
                </summary>
                <p className="aa-wrap-anywhere mt-1 text-caption text-text-dim">{item.assertion_detail || 'No assertion detail recorded.'}</p>
                <pre className="aa-scroll aa-wrap-anywhere mt-1 max-h-[14rem] overflow-auto font-mono text-micro text-text-mute">{prettyPayload(item)}</pre>
              </details>
            ))}
          </div>
        ) : null}
      </div>

      {dirty && !readOnly ? (
        <footer className="flex items-center gap-2 border-t border-line bg-panel-alt px-4 py-2.5">
          <span className="min-w-0 flex-1 text-caption font-semibold text-text-dim">Unsaved changes</span>
          <Button small tone="ghost" disabled={busy} onClick={discard}>Discard</Button>
          <Button small tone="primary" icon="save" loading={busy} disabled={Boolean(blockingRequestError)} title={blockingRequestError || undefined} onClick={() => void save()}>Save</Button>
        </footer>
      ) : null}

      <Modal
        open={manualOutcome !== null}
        title="Record manual outcome"
        description={testCase.name}
        onClose={() => { if (!manualBusy) setManualOutcome(null); }}
        footer={(
          <>
            <Button small disabled={manualBusy} onClick={() => setManualOutcome(null)}>Cancel</Button>
            <Button
              small
              tone={manualOutcome === 'failed' ? 'dangerSolid' : 'success'}
              loading={manualBusy}
              disabled={!manualOutcome || manualBusy}
              onClick={() => { if (manualOutcome) void recordManual(manualOutcome); }}
            >
              {manualOutcome === 'passed' ? 'Confirm pass' : 'Confirm failure'}
            </Button>
          </>
        )}
      >
        <div className="flex flex-col gap-3">
          <p className="text-caption text-text-dim">{'Mark this case as ' + (manualOutcome === 'passed' ? 'passed.' : 'failed.')}</p>
          {manualOutcome === 'failed' ? (
            <Textarea
              rows={3}
              value={reason}
              aria-label="Optional failure reason"
              placeholder="Failure reason (optional)"
              onChange={(event) => setReason(event.target.value)}
              disabled={manualBusy}
            />
          ) : null}
          {error ? <Notice tone="bad" inline>{error}</Notice> : null}
        </div>
      </Modal>

      <Modal
        open={deleteOpen}
        title="Delete this test case?"
        description={'This permanently removes "' + (testCase.name || 'Untitled case') + '" and its execution history.'}
        onClose={() => { if (!busy) setDeleteOpen(false); }}
        footer={(
          <>
            <Button small disabled={busy} onClick={() => setDeleteOpen(false)}>Cancel</Button>
            <Button small tone="dangerSolid" icon="trash" loading={busy} onClick={() => void remove()}>Delete case</Button>
          </>
        )}
      >
        <p className="text-caption text-text-dim">This cannot be undone.</p>
      </Modal>
      {duplicateOpen ? (
        <DuplicateCaseDialog
          projectId={projectId}
          source={testCase}
          onClose={() => setDuplicateOpen(false)}
          onDuplicated={(copy) => {
            setDuplicateOpen(false);
            showToast('Test case duplicated.', 'success');
            onDuplicated(copy);
          }}
        />
      ) : null}
    </div>
  );
}
