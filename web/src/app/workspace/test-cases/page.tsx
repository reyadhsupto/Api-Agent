'use client';

import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';

import PageShell, { PageHeader } from '@/components/layout/PageShell';
import LoadingModal, { TaskProgressStatus } from '@/components/layout/LoadingModal';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import Icon from '@/components/ui/Icon';
import BulkActionBar from '@/components/test-cases/BulkActionBar';
import CaseDetailPanel from '@/components/test-cases/CaseDetailPanel';
import CaseList from '@/components/test-cases/CaseList';
import CasesToolbar from '@/components/test-cases/CasesToolbar';
import CascadeDeleteDialog from '@/components/test-cases/CascadeDeleteDialog';
import GenerateDrawer, { type GenerationOutcome } from '@/components/test-cases/GenerateDrawer';
import ManualCaseBuilder from '@/components/test-cases/ManualCaseBuilder';
import ExportCsvDialog from '@/components/test-cases/ExportCsvDialog';
import RevisionDialog from '@/components/test-cases/RevisionDialog';
import { useCaseFilters } from '@/components/test-cases/useCaseFilters';
import { useTestCaseWorkspace } from '@/components/test-cases/useTestCaseWorkspace';
import {
  Button, Drawer, EmptyState, Menu, Modal, Notice, Skeleton, type MenuItem,
} from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import { formatCount } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { executeCase, fetchCaseOutcomes } from '@/lib/testcases';
import type { CascadeTarget } from '@/lib/cascadeDelete';
import type { BriefScope, ChatThread, ExecutionResult, GenerationResponse, TestCase } from '@/types/api';

interface RuntimeFileField { id: string; key: string; caseName: string; }

/** List the multipart file fields a case needs before it can run. */
function multipartFileFields(testCase: TestCase): RuntimeFileField[] {
  const requests = testCase.is_flow
    ? (testCase.steps || []).map((step) => step.endpoint)
    : [testCase.request];
  return requests.flatMap((request) => (request?.body_type === 'multipart' ? request.body_fields || [] : []))
    .filter((field) => field.enabled && field.kind === 'file' && field.key.trim())
    .map((field) => ({ id: field.id, key: field.key, caseName: testCase.name }));
}

const WIDE_QUERY = '(min-width: 1280px)';

/** Subscribe to the wide-layout media query. */
function subscribeWide(listener: () => void): () => void {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}

/** Whether the viewport is wide enough for the side panel. */
function useWideLayout(): boolean {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE_QUERY).matches, () => false);
}

const EXPANDED_KEY = 'aa-case-panel-expanded';
const EXPANDED_EVENT = 'aa-case-panel-expanded-change';

/** Subscribe to the stored expanded-panel choice, in this tab and others. */
function subscribeExpanded(listener: () => void): () => void {
  window.addEventListener('storage', listener);
  window.addEventListener(EXPANDED_EVENT, listener);
  return () => {
    window.removeEventListener('storage', listener);
    window.removeEventListener(EXPANDED_EVENT, listener);
  };
}

/** Read the stored expanded-panel choice; storage may be unavailable. */
function readExpanded(): boolean {
  try {
    return window.localStorage.getItem(EXPANDED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Whether the case panel is widened for editing, remembered between visits.
 *
 * @returns The current choice and a setter that stores it.
 */
function usePanelExpanded(): [boolean, (next: boolean) => void] {
  const expanded = useSyncExternalStore(subscribeExpanded, readExpanded, () => false);
  const setExpanded = useCallback((next: boolean) => {
    try {
      window.localStorage.setItem(EXPANDED_KEY, next ? '1' : '0');
    } catch {
      // Keep working without storage; the choice then lasts until reload only via the event below.
    }
    window.dispatchEvent(new Event(EXPANDED_EVENT));
  }, []);
  return [expanded, setExpanded];
}

type ExecutionRun = {
  id: string; name: string; targets: TestCase[]; index: number;
  outcomes: Array<Record<string, unknown>>; files: Record<string, File>;
};

/**
 * Render the Test Cases workspace: a dense, filterable case list with a detail
 * panel, a generation drawer, and bulk actions for checked cases.
 *
 * @returns Test cases page element.
 */
export default function TestCasesPage() {
  const { project, isLoading, isLoadingProject, isLoadingTestCases, refreshProject } = useProject();
  const projectId = project?.id || '';
  const { filters, setFilters, density, setDensity } = useCaseFilters();
  const wide = useWideLayout();
  const [panelExpanded, setPanelExpanded] = usePanelExpanded();

  const [generated, setGenerated] = useState<TestCase[]>([]);
  const [outcome, setOutcome] = useState<GenerationOutcome | null>(null);
  const [onlyNew, setOnlyNew] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [lastRunAt, setLastRunAt] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, ExecutionResult>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set());
  const [testCollections, setTestCollections] = useState<Array<{ id: string; name: string }>>([]);

  const [flash, setFlash] = useState<string | null>(null);
  // The run a flash message is about, so its "Open run" link never sticks to a later message.
  const [flashRun, setFlashRun] = useState<{ id: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Cases the export dialog exports: their IDs, or null for every case; undefined while closed. */
  const [exportScope, setExportScope] = useState<string[] | null | undefined>(undefined);
  const [runningCases, setRunningCases] = useState(false);
  const [runProgressVisible, setRunProgressVisible] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [runErrors, setRunErrors] = useState<string[]>([]);

  const [generateOpen, setGenerateOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);
  const [deleteSelectedOpen, setDeleteSelectedOpen] = useState(false);
  const [cascadeTarget, setCascadeTarget] = useState<CascadeTarget | null>(null);
  const [filePickerFields, setFilePickerFields] = useState<RuntimeFileField[]>([]);
  const [filePickerValues, setFilePickerValues] = useState<Record<string, File>>({});
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [filePickerTargets, setFilePickerTargets] = useState<TestCase[]>([]);
  const [panelDirty, setPanelDirty] = useState(false);
  // A case switch waiting on the unsaved-edits prompt; `null` means "close the panel".
  const [pendingCase, setPendingCase] = useState<{ id: string | null } | null>(null);

  const threads = useAsync<ChatThread[]>(
    () => (projectId
      ? api.get<ChatThread[]>('/api/v1/projects/' + projectId + '/chat/threads?include_archived=true')
      : Promise.resolve([])),
    [projectId],
  );
  const scopes = useAsync<BriefScope[]>(
    () => (projectId ? api.get<BriefScope[]>('/api/v1/projects/' + projectId + '/brief-scopes') : Promise.resolve([])),
    [projectId],
  );

  /** Load the test-case collections shown in the collection filter. */
  const loadTestCollections = useCallback(() => {
    if (!projectId) return;
    api.get<Array<{ id: string; name: string }>>(`/api/v1/projects/${projectId}/workspace-records/test-case-collections`)
      .then(setTestCollections).catch(() => setTestCollections([]));
  }, [projectId]);

  useEffect(() => { loadTestCollections(); }, [loadTestCollections]);

  // Seed results from recorded executions, so a reload does not report every case as unrun.
  useEffect(() => {
    if (!projectId) {
      setStatuses({});
      setLastRunAt({});
      return;
    }
    fetchCaseOutcomes(projectId)
      .then((data) => { setStatuses(data.statuses); setLastRunAt(data.lastRunAt); })
      .catch(() => { setStatuses({}); setLastRunAt({}); });
  }, [projectId]);

  // A test plan link checks the plan's cases.
  useEffect(() => {
    if (!projectId) return;
    const planId = new URLSearchParams(window.location.search).get('test_plan');
    if (!planId) return;
    api.get<Array<Record<string, unknown>>>(`/api/v1/projects/${projectId}/workspace-records/test-plans`)
      .then((plans) => {
        const plan = plans.find((item) => item.id === planId);
        const ids = Array.isArray(plan?.case_ids) ? plan.case_ids.filter((id): id is string => typeof id === 'string') : [];
        setSelected(new Set(ids));
        setFlash('Test plan loaded with ' + formatCount(ids.length, 'case') + ' checked.');
      })
      .catch((error) => showToast(error instanceof Error ? error.message : 'Could not load test plan', 'error'));
  }, [projectId]);

  const newIds = useMemo(() => new Set(generated.map((item) => item.id)), [generated]);
  const workspace = useTestCaseWorkspace({
    project, generated, statuses, filters, testCollections, onlyIds: onlyNew ? newIds : null,
  });
  const {
    cases, visibleCases, visibleGroups, statusCounts, statusOf, isHistoricalCase, endpoints, collections,
    revisions, generalCollections, savedCases,
  } = workspace;

  const selectedCases = cases.filter((item) => selected.has(item.id));
  const selectedHistoricalCases = selectedCases.filter(isHistoricalCase);
  const selectedAffectedRevisions = workspace.getAffectedRevisions(selectedCases);
  const selectedAffectedCollections = workspace.getAffectedCollections(selectedCases);
  const affectedRevisions = workspace.getAffectedRevisions(savedCases);
  const affectedCollections = workspace.getAffectedCollections(savedCases);
  const checkedMatching = visibleCases.filter((item) => selected.has(item.id)).length;

  // Rows in list order, for Previous and Next in the panel.
  const listOrder = visibleGroups.flatMap((group) => group.cases);
  const foundCase = filters.caseId ? cases.find((item) => item.id === filters.caseId) || null : null;
  // A save reloads the project, which empties the case list until it arrives.
  // Keep showing the open case meanwhile, so the panel keeps its tab and open steps.
  const [heldCase, setHeldCase] = useState<TestCase | null>(null);
  if (foundCase && foundCase !== heldCase) setHeldCase(foundCase);
  const openCase = foundCase
    || (filters.caseId && isLoadingTestCases && heldCase?.id === filters.caseId ? heldCase : null);
  const openIndex = openCase ? listOrder.findIndex((item) => item.id === openCase.id) : -1;

  /** Open a case, or close the panel, asking first when the panel has unsaved edits. */
  const requestOpen = useCallback((id: string | null) => {
    if (id === filters.caseId) return;
    if (panelDirty) {
      setPendingCase({ id });
      return;
    }
    setFilters({ caseId: id });
  }, [filters.caseId, panelDirty, setFilters]);

  /** Check or uncheck a set of cases. */
  const changeSelection = useCallback((ids: string[], checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      ids.forEach((id) => (checked ? next.add(id) : next.delete(id)));
      return next;
    });
  }, []);

  /** Store one execution result and its status. */
  const recordResult = useCallback((id: string, result: ExecutionResult) => {
    setResults((previous) => ({ ...previous, [id]: result }));
    setStatuses((previous) => ({ ...previous, [id]: result.status }));
    setLastRunAt((previous) => ({ ...previous, [id]: new Date().toISOString() }));
  }, []);

  /** Run one case from its row or the panel. */
  const runOne = useCallback(async (item: TestCase) => {
    if (!projectId) return;
    setRunningIds((previous) => new Set(previous).add(item.id));
    try {
      recordResult(item.id, await executeCase(projectId, item));
    } catch (caught) {
      setStatuses((previous) => ({ ...previous, [item.id]: 'error' }));
      showToast(caught instanceof Error ? caught.message : 'Execution failed', 'error');
    } finally {
      setRunningIds((previous) => {
        const next = new Set(previous);
        next.delete(item.id);
        return next;
      });
    }
  }, [projectId, recordResult]);

  /** Merge a generation envelope into the session's new cases and outcome. */
  const mergeResponse = useCallback((response: GenerationResponse): number => {
    const incoming = response.test_cases || [];
    setGenerated((previous) => {
      const seen = new Set(previous.map((item) => item.id));
      return [...previous, ...incoming.filter((item) => !seen.has(item.id))];
    });
    setOutcome({
      questions: response.clarification_questions || [],
      summary: response.coverage_summary || null,
      activityId: response.activity?.id || null,
    });
    return incoming.length;
  }, []);

  /** Reload the project after a manual case is added. */
  const afterCreated = useCallback(async (): Promise<void> => {
    await refreshProject();
    setManualOpen(false);
    showToast('Manual test case added.', 'success');
  }, [refreshProject]);

  /** Reload the project after a revision is created and show its cases. */
  const afterRevision = useCallback(async (response: GenerationResponse): Promise<void> => {
    await refreshProject();
    const count = mergeResponse(response);
    setFilters({ rev: 'all' });
    setFlash('Created a release revision with ' + formatCount(count, 'case') + '.');
  }, [mergeResponse, refreshProject, setFilters]);

  /** Drop deleted cases from every local list. */
  const forgetCases = useCallback((gone: Set<string>) => {
    setGenerated((previous) => previous.filter((item) => !gone.has(item.id)));
    setSelected((previous) => new Set([...previous].filter((id) => !gone.has(id))));
    setStatuses((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => !gone.has(id))));
    if (filters.caseId && gone.has(filters.caseId)) {
      setPanelDirty(false);
      setFilters({ caseId: null });
    }
  }, [filters.caseId, setFilters]);

  /** Delete every case after the user confirms the impact. */
  const deleteAll = async (): Promise<void> => {
    if (!projectId || cases.length === 0) return;
    setBusy(true);
    setFlash(null);
    try {
      await api.delete('/api/v1/projects/' + projectId + '/test-cases');
      setGenerated([]);
      setSelected(new Set());
      setStatuses({});
      setOutcome(null);
      setOnlyNew(false);
      setPanelDirty(false);
      setFilters({ caseId: null });
      setDeleteAllOpen(false);
      await refreshProject();
      showToast('Deleted all test cases in the project.', 'success');
    } catch (caught) {
      setFlash(caught instanceof Error ? caught.message : 'Could not delete the test cases.');
    } finally {
      setBusy(false);
    }
  };

  /** Delete the checked cases in one backend transaction. */
  const deleteSelectedCases = async (): Promise<void> => {
    if (!projectId || selectedCases.length === 0 || selectedHistoricalCases.length > 0) return;
    const ids = selectedCases.map((item) => item.id);
    setBusy(true);
    setFlash(null);
    try {
      const result = await api.post<{ deleted_count: number }>(
        '/api/v1/projects/' + projectId + '/test-cases/bulk-delete',
        { test_case_ids: ids },
      );
      forgetCases(new Set(ids));
      setDeleteSelectedOpen(false);
      await refreshProject();
      showToast('Deleted ' + formatCount(result.deleted_count, 'case') + '.', 'success');
    } catch (caught) {
      setFlash(caught instanceof Error ? caught.message : 'Could not delete the selected cases.');
    } finally {
      setBusy(false);
    }
  };

  /** Drop local state for a deleted revision or collection and reset its filter. */
  const afterCascadeDelete = async (target: CascadeTarget, deletedCases: number): Promise<void> => {
    forgetCases(new Set(cases.filter((item) => workspace.belongsTo(target, item)).map((item) => item.id)));
    setFilters(target.kind === 'revision' ? { rev: 'latest' } : { col: 'All' });
    setCascadeTarget(null);
    showToast(`Deleted ${target.kind === 'revision' ? 'revision' : 'collection'} "${target.name}" and ${formatCount(deletedCases, 'case')}.`, 'success');
    if (target.kind === 'test') loadTestCollections();
    await refreshProject();
  };

  /** Persist execution-run progress independently from case execution history. */
  const persistExecutionRun = async (run: ExecutionRun, status: string) => {
    await api.post(`/api/v1/projects/${projectId}/workspace-records/test-execution-runs`, {
      id: run.id, name: run.name, status,
      total: run.targets.length, completed: run.index, outcomes: run.outcomes,
      case_ids: run.targets.map((item) => item.id),
      case_kinds: Object.fromEntries(run.targets.map((item) => [item.id, item.case_kind === 'general' ? 'manual' : item.is_flow ? 'flow' : 'api'])),
      case_names: Object.fromEntries(run.targets.map((item) => [item.id, item.name])),
      plan_id: new URLSearchParams(window.location.search).get('test_plan') || null,
    });
  };

  /** Run automated cases in order. Manual cases are left for a tester on the run page. */
  const continueExecutionRun = async (initial: ExecutionRun) => {
    const current = { ...initial, outcomes: [...initial.outcomes] };
    setRunningCases(true); setRunProgressVisible(true); setRunErrors([]);
    while (current.index < current.targets.length) {
      const item = current.targets[current.index];
      if (item.case_kind === 'general') {
        current.index += 1;
        setProgress({ done: current.index, total: current.targets.length });
        continue;
      }
      try {
        const result = await executeCase(projectId, item, current.files);
        current.outcomes.push({
          test_case_id: item.id,
          status: result.status,
          http_status: result.response_status,
          elapsed_ms: result.latency_ms,
          assertions_passed: result.assertions_passed,
        });
        recordResult(item.id, result);
      } catch (caught) {
        const error = caught instanceof Error ? caught.message : 'Execution failed';
        current.outcomes.push({ test_case_id: item.id, status: 'error', error });
        setRunErrors((previous) => [...previous, item.name + ': ' + error]);
        setStatuses((previous) => ({ ...previous, [item.id]: 'error' }));
      }
      current.index += 1;
      setProgress({ done: current.index, total: current.targets.length });
      await persistExecutionRun(current, 'running');
    }
    const manualCount = current.targets.filter((item) => item.case_kind === 'general').length;
    const automatedStatus = current.outcomes.some((item) => item.status === 'failed' || item.status === 'error') ? 'failed' : 'passed';
    await persistExecutionRun(current, manualCount ? 'in_progress' : automatedStatus);
    setRunningCases(false); setBusy(false); setProgress(null);
    const message = manualCount
      ? `Automated cases finished: ${automatedStatus}. ${formatCount(manualCount, 'manual case')} ${manualCount === 1 ? 'is' : 'are'} waiting for a tester in the run.`
      : `Run completed: ${automatedStatus.toUpperCase()} (${current.targets.length} cases).`;
    setFlashRun({ id: current.id, message });
    setFlash(message);
    await refreshProject();
  };

  /** Start a durable run for the given cases, in project order. */
  const startSelectedRun = async (orderedTargets: TestCase[], files: Record<string, File>) => {
    setBusy(true);
    setRunningCases(true);
    setRunProgressVisible(true);
    setRunErrors([]);
    setFlash(null);
    setProgress({ done: 0, total: orderedTargets.length });
    try {
      const run: ExecutionRun = { id: crypto.randomUUID(), name: 'Run · ' + new Date().toLocaleString(), targets: orderedTargets, index: 0, outcomes: [], files };
      await persistExecutionRun(run, 'running');
      await continueExecutionRun(run);
    } catch (caught) {
      setRunningCases(false); setBusy(false); setRunProgressVisible(false); setProgress(null);
      showToast(caught instanceof Error ? caught.message : 'Could not start test run', 'error');
    }
  };

  /** Run the checked cases, asking for any files their multipart bodies need. */
  const runSelected = async () => {
    if (selectedCases.length === 0) return;
    const neededFields = selectedCases.flatMap(multipartFileFields);
    if (neededFields.length) {
      setFilePickerTargets(selectedCases);
      setFilePickerFields(neededFields);
      setFilePickerValues({});
      setFilePickerOpen(true);
      return;
    }
    await startSelectedRun(selectedCases, {});
  };

  /** Open the export dialog for the checked cases, or for every case when `all` is set. */
  const exportCsv = (all: boolean) => setExportScope(all ? null : selectedCases.map((item) => item.id));

  /** Put every filter back to its default. */
  const clearFilters = () => {
    setOnlyNew(false);
    setFilters({ q: '', rev: 'latest', col: 'All', kind: 'all', result: 'All' });
  };

  const moreItems: MenuItem[] = [
    { label: 'Export all (CSV)', icon: 'download', disabled: busy || cases.length === 0, onSelect: () => exportCsv(true) },
    { label: 'Create revision…', icon: 'refresh', disabled: busy || cases.length === 0, onSelect: () => setRevisionOpen(true) },
    ...(workspace.revisionDeleteTarget ? [{
      label: 'Delete this revision…', icon: 'trash' as const, danger: true, disabled: busy,
      onSelect: () => setCascadeTarget(workspace.revisionDeleteTarget),
    }] : []),
    ...(workspace.collectionDeleteTarget ? [{
      label: 'Delete this collection…', icon: 'trash' as const, danger: true, disabled: busy,
      onSelect: () => setCascadeTarget(workspace.collectionDeleteTarget),
    }] : []),
    { label: 'Delete all cases…', icon: 'trash', danger: true, disabled: busy || cases.length === 0, onSelect: () => setDeleteAllOpen(true) },
  ];

  const loadingCases = !project || isLoadingTestCases;
  const collectionNames = useMemo(
    () => Object.fromEntries(collections.map((item) => [String(item.id), String(item.name || '')])),
    [collections],
  );
  const listHidden = Boolean(openCase && wide && panelExpanded);
  const panel = openCase ? (
    <CaseDetailPanel
      key={openCase.id}
      testCase={openCase}
      projectId={projectId}
      readOnly={isHistoricalCase(openCase)}
      status={statusOf(openCase)}
      lastRunAt={lastRunAt[openCase.id]}
      result={results[openCase.id]}
      running={runningIds.has(openCase.id)}
      position={openIndex >= 0 ? String(openIndex + 1) + ' of ' + String(listOrder.length) : 'Hidden by filters'}
      endpoints={endpoints}
      project={project}
      collectionNames={collectionNames}
      expanded={panelExpanded}
      onToggleExpand={() => setPanelExpanded(!panelExpanded)}
      onRun={(edited) => void runOne(edited || openCase)}
      onResult={recordResult}
      onDeleted={(id) => { forgetCases(new Set([id])); void refreshProject(); }}
      onDuplicated={(copy) => { void refreshProject().then(() => requestOpen(copy.id)); }}
      onSaved={() => void refreshProject()}
      onDirtyChange={setPanelDirty}
      onPrev={openIndex > 0 ? () => requestOpen(listOrder[openIndex - 1].id) : undefined}
      onNext={openIndex >= 0 && openIndex < listOrder.length - 1 ? () => requestOpen(listOrder[openIndex + 1].id) : undefined}
      onClose={() => requestOpen(null)}
    />
  ) : null;

  return (
    <>
      <PageShell>
        <PageHeader
          title="Test Cases"
          description="Review, run, and organise the project's cases. Generate new ones from saved requests or requirements."
          actions={project ? (
            <>
              <Button icon="plus" onClick={() => setManualOpen(true)}>New case</Button>
              <Button tone="primary" icon="flask" onClick={() => setGenerateOpen(true)}>Generate cases</Button>
              <Menu label="More test case actions" items={moreItems} />
            </>
          ) : null}
        />

        {flash ? (
          <div className="mb-3">
            <Notice tone="info">
              <div className="flex items-start gap-2">
                <span className="min-w-0 flex-1">
                  {flash}
                  {flashRun && flashRun.message === flash ? <> <Link href={`/workspace/runs/${flashRun.id}`} className="font-semibold text-accent">Open run</Link></> : null}
                </span>
                <button
                  type="button"
                  aria-label="Dismiss message"
                  onClick={() => setFlash(null)}
                  className="-mr-1 -mt-1 rounded p-1 text-text-mute hover:bg-hover hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            </Notice>
          </div>
        ) : null}

        {!project && !isLoading && !isLoadingProject ? (
          <EmptyState title="No project selected" body="Select a project in the sidebar, then save a request in API Workspace." />
        ) : !project ? (
          <PageLoadingSkeleton layout="list" />
        ) : (
          <div className="flex flex-col gap-3">
            {cases.length > 0 || loadingCases ? <CasesToolbar
              filters={filters}
              setFilters={setFilters}
              counts={statusCounts}
              revisions={revisions}
              generalCollections={generalCollections}
              testCollections={testCollections}
              collections={collections}
              filtersActive={workspace.filtersActive}
              onClearFilters={clearFilters}
            /> : null}

            {generated.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line-accent bg-accent-soft px-3 py-2">
                <span className="min-w-0 flex-1 text-body-sm text-text">
                  <span className="font-semibold">{formatCount(generated.length, 'new case')}</span>
                  {' added this session. They are already saved to the project.'}
                </span>
                <Button small tone="ghost" onClick={() => setOnlyNew((value) => !value)} aria-pressed={onlyNew}>
                  {onlyNew ? 'Show all cases' : 'Show only new'}
                </Button>
                {outcome && (outcome.summary || outcome.questions.length > 0) ? (
                  <Button small tone="ghost" onClick={() => setGenerateOpen(true)}>
                    {outcome.questions.length ? 'Coverage and ' + formatCount(outcome.questions.length, 'question') : 'Coverage'}
                  </Button>
                ) : null}
                <Button small tone="ghost" onClick={() => { setGenerated([]); setOnlyNew(false); }}>Clear marks</Button>
              </div>
            ) : null}

            {progress || runErrors.length > 0 ? (
              <div className="rounded-lg border border-line bg-panel px-3 py-2">
                {progress ? (
                  <div className="flex items-center gap-3">
                    <span className="text-caption font-semibold text-text-dim">{'Running ' + String(progress.done) + ' of ' + String(progress.total)}</span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-pill bg-chip-fill">
                      <div className="h-full bg-accent transition-[width]" style={{ width: (progress.total ? Math.round((progress.done / progress.total) * 100) : 0) + '%' }} />
                    </div>
                  </div>
                ) : null}
                {runErrors.length > 0 ? (
                  <div className="mt-1.5 flex flex-col gap-1">
                    {runErrors.map((item, index) => <p key={String(index)} className="aa-wrap-anywhere text-caption text-bad">{item}</p>)}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className={openCase && wide && !panelExpanded ? 'grid items-start gap-4 grid-cols-[minmax(0,1fr)_30rem]' : ''}>
              <div className={listHidden ? 'hidden' : 'min-w-0'}>
                {loadingCases ? (
                  <div className="overflow-hidden rounded-lg border border-line bg-panel" role="status" aria-label="Loading test cases">
                    {Array.from({ length: 10 }, (_, index) => (
                      <div key={index} className="flex items-center gap-3 border-b border-line-soft px-3 py-3">
                        <Skeleton className="h-4 w-4 rounded" />
                        <Skeleton className="h-3 flex-1 rounded" />
                        <Skeleton className="h-3 w-16 rounded" />
                      </div>
                    ))}
                  </div>
                ) : cases.length === 0 ? (
                  <EmptyState
                    title="No test cases yet"
                    body="Generate cases from the requests you saved in API Workspace, or write one by hand."
                    action={(
                      <div className="flex flex-wrap justify-center gap-2">
                        <Button tone="primary" icon="flask" onClick={() => setGenerateOpen(true)}>Generate cases</Button>
                        <Button icon="plus" onClick={() => setManualOpen(true)}>New case</Button>
                      </div>
                    )}
                  />
                ) : visibleCases.length === 0 ? (
                  <EmptyState
                    title="No cases match these filters"
                    body="Try a different search, or clear the filters to see every case."
                    action={<Button onClick={clearFilters}>Clear filters</Button>}
                  />
                ) : (
                  <CaseList
                    key={filters.q + '|' + filters.rev + '|' + filters.col + '|' + filters.kind + '|' + filters.result}
                    groups={visibleGroups}
                    density={density}
                    onDensityChange={setDensity}
                    statusOf={statusOf}
                    lastRunAt={lastRunAt}
                    activeId={openCase?.id || null}
                    selected={selected}
                    newIds={newIds}
                    runningIds={runningIds}
                    isHistorical={isHistoricalCase}
                    onOpen={(id) => requestOpen(id)}
                    onClose={() => requestOpen(null)}
                    onSelectChange={changeSelection}
                    onRun={(item) => void runOne(item)}
                  />
                )}
                <BulkActionBar
                  count={selectedCases.length}
                  matching={visibleCases.length}
                  checkedMatching={checkedMatching}
                  busy={busy}
                  onSelectAllMatching={() => changeSelection(visibleCases.map((item) => item.id), true)}
                  onRun={() => void runSelected()}
                  onExport={() => exportCsv(false)}
                  onDelete={() => setDeleteSelectedOpen(true)}
                  onClear={() => setSelected(new Set())}
                />
              </div>
              {openCase && wide ? (
                <aside
                  aria-label="Case details"
                  className="sticky top-0 h-[calc(100dvh-7rem)] overflow-hidden rounded-lg border border-line bg-panel shadow-1"
                >
                  {panel}
                </aside>
              ) : null}
            </div>
          </div>
        )}

        {projectId ? (
          <ExportCsvDialog
            open={exportScope !== undefined}
            onClose={() => setExportScope(undefined)}
            projectId={projectId}
            caseIds={exportScope ?? null}
            totalCases={cases.length}
          />
        ) : null}

        <RevisionDialog
          open={revisionOpen}
          onClose={() => setRevisionOpen(false)}
          projectId={projectId}
          testCases={cases}
          endpoints={endpoints}
          collections={collections}
          generalCollections={generalCollections}
          briefs={scopes.data || []}
          threads={threads.data || []}
          unsavedCount={0}
          onCreated={afterRevision}
        />
      </PageShell>

      {openCase && !wide ? (
        <Drawer open onClose={() => requestOpen(null)} title={openCase.name || 'Case details'} hideHeader width={panelExpanded ? 'max-w-[72rem]' : 'max-w-[36rem]'}>
          {panel}
        </Drawer>
      ) : null}

      <GenerateDrawer
        open={generateOpen}
        onClose={() => setGenerateOpen(false)}
        projectId={projectId}
        endpoints={endpoints}
        savedCases={savedCases}
        order={project?.generation_order_ids || []}
        threads={threads.data || []}
        scopes={scopes.data || []}
        outcome={outcome}
        newCount={generated.length}
        onResponse={mergeResponse}
        refreshProject={refreshProject}
        testCollections={testCollections}
        onTestCollectionCreated={loadTestCollections}
        revisions={project?.test_case_revisions || []}
        generalCollections={project?.general_case_collections || []}
        onViewNew={() => {
          setGenerateOpen(false);
          setOnlyNew(true);
          setFilters({ rev: 'all', col: 'All', kind: 'all', result: 'All', q: '' });
        }}
      />

      <Drawer open={manualOpen} onClose={() => setManualOpen(false)} title="New test case" description="Write a case by hand: one request, a Flow, or a manual scenario." width="max-w-[40rem]">
        <div className="p-4">
          <ManualCaseBuilder projectId={projectId} endpoints={endpoints} revisions={revisions} onCreated={afterCreated} />
        </div>
      </Drawer>

      <LoadingModal
        open={runningCases && runProgressVisible}
        title="Executing test run"
        description={progress ? `Completed ${progress.done} of ${progress.total} cases. Outcomes are saved as each case finishes.` : 'Running checked cases and recording their results.'}
        onClose={() => setRunProgressVisible(false)}
      />
      {runningCases && !runProgressVisible ? (
        <TaskProgressStatus label="Test execution is still running" onClick={() => setRunProgressVisible(true)} />
      ) : null}

      <Modal
        open={pendingCase !== null}
        title="Discard unsaved changes?"
        description="The open case has edits that are not saved."
        onClose={() => setPendingCase(null)}
        footer={(
          <>
            <Button small onClick={() => setPendingCase(null)}>Keep editing</Button>
            <Button
              small
              tone="dangerSolid"
              onClick={() => {
                const next = pendingCase?.id ?? null;
                setPendingCase(null);
                setPanelDirty(false);
                setFilters({ caseId: next });
              }}
            >
              Discard changes
            </Button>
          </>
        )}
      >
        <p className="text-caption text-text-dim">Save them from the panel footer, or discard them to continue.</p>
      </Modal>

      <Modal
        open={deleteSelectedOpen}
        title="Delete checked test cases?"
        description={'This permanently removes ' + formatCount(selectedCases.length, 'checked case') + ' and their execution history.'}
        onClose={() => { if (!busy) setDeleteSelectedOpen(false); }}
        footer={(
          <>
            <Button small disabled={busy} onClick={() => setDeleteSelectedOpen(false)}>Cancel</Button>
            <Button
              small
              tone="dangerSolid"
              icon="trash"
              loading={busy}
              disabled={selectedCases.length === 0 || selectedHistoricalCases.length > 0}
              onClick={() => void deleteSelectedCases()}
            >
              {'Delete ' + formatCount(selectedCases.length, 'case')}
            </Button>
          </>
        )}
      >
        {selectedHistoricalCases.length > 0 ? (
          <div className="mb-2">
            <Notice tone="warn">
              {formatCount(selectedHistoricalCases.length, 'checked case') + ' belong to older read-only revisions. Uncheck those cases to continue.'}
            </Notice>
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <section className="rounded-md border border-line bg-panel-alt px-3 py-2">
            <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">{'Checked cases · ' + String(selectedCases.length)}</p>
            <ul className="aa-scroll mt-1 max-h-36 space-y-1 overflow-y-auto text-caption text-text-dim" aria-label="Checked case names">
              {selectedCases.map((item) => <li key={item.id} className="truncate" title={item.name}>{item.name || 'Untitled case'}</li>)}
            </ul>
          </section>
          <div className="flex flex-col gap-2">
            <section className="rounded-md border border-line bg-panel-alt px-3 py-2">
              <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">{'Affected revisions · ' + String(selectedAffectedRevisions.length)}</p>
              <ul className="aa-scroll mt-1 max-h-16 space-y-1 overflow-y-auto text-caption text-text-dim" aria-label="Checked cases affected revisions">
                {selectedAffectedRevisions.map((revision) => (
                  <li key={revision.id} className="truncate" title={revision.label}>{revision.label || 'Revision ' + String(revision.ordinal || '')}</li>
                ))}
                {selectedAffectedRevisions.length === 0 ? <li>None</li> : null}
              </ul>
            </section>
            <section className="rounded-md border border-line bg-panel-alt px-3 py-2">
              <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">{'Affected collections · ' + String(selectedAffectedCollections.size)}</p>
              <ul className="aa-scroll mt-1 max-h-16 space-y-1 overflow-y-auto text-caption text-text-dim" aria-label="Checked cases affected collections">
                {[...selectedAffectedCollections.entries()].map(([key, name]) => <li key={key} className="truncate" title={name}>{name}</li>)}
                {selectedAffectedCollections.size === 0 ? <li>None</li> : null}
              </ul>
            </section>
          </div>
        </div>
        <p className="mt-2 text-caption text-text-mute">Revision and collection records remain. The cases are also removed from suites, Test Plans and requirements; bugs keep a note of them.</p>
      </Modal>

      <CascadeDeleteDialog projectId={projectId} target={cascadeTarget} onClose={() => setCascadeTarget(null)} onDeleted={afterCascadeDelete} />

      <Modal
        open={deleteAllOpen}
        title="Delete all test cases?"
        description="This permanently removes the project’s test cases and execution history, and empties suites, Test Plans and requirement links. Revision and test collection records remain, and bugs keep a note of the deleted cases."
        onClose={() => { if (!busy) setDeleteAllOpen(false); }}
        footer={(
          <>
            <Button small disabled={busy} onClick={() => setDeleteAllOpen(false)}>Cancel</Button>
            <Button small tone="dangerSolid" icon="trash" loading={busy} onClick={() => void deleteAll()}>
              {'Delete all ' + String(cases.length)}
            </Button>
          </>
        )}
      >
        {selectedCases.length > 0 ? (
          <div className="mb-2">
            <Notice tone="info">{formatCount(selectedCases.length, 'case') + ' checked. Delete all affects every case in the project, not only checked cases.'}</Notice>
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label="Deletion impact">
          <div className="rounded-md border border-line bg-panel-alt px-3 py-2">
            <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">Test cases</p>
            <p className="mt-1 text-lg font-bold tabular-nums text-text">{String(cases.length)}</p>
          </div>
          <div className="rounded-md border border-line bg-panel-alt px-3 py-2">
            <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">Affected revisions</p>
            <p className="mt-1 text-lg font-bold tabular-nums text-text">{String(affectedRevisions.length)}</p>
            <ul className="aa-scroll mt-1 max-h-24 space-y-1 overflow-y-auto text-caption text-text-dim" aria-label="Affected revision names">
              {affectedRevisions.length ? affectedRevisions.map((revision) => (
                <li key={revision.id} className="truncate" title={revision.label}>{revision.label || 'Revision ' + String(revision.ordinal || '')}</li>
              )) : <li>None</li>}
            </ul>
          </div>
          <div className="rounded-md border border-line bg-panel-alt px-3 py-2">
            <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">Affected collections</p>
            <p className="mt-1 text-lg font-bold tabular-nums text-text">{String(affectedCollections.size)}</p>
            <ul className="aa-scroll mt-1 max-h-24 space-y-1 overflow-y-auto text-caption text-text-dim" aria-label="Affected collection names">
              {[...affectedCollections.entries()].map(([key, name]) => <li key={key} className="truncate" title={name}>{name}</li>)}
              {affectedCollections.size === 0 ? <li>None</li> : null}
            </ul>
          </div>
        </div>
      </Modal>

      <Modal
        open={filePickerOpen}
        title="Choose files for this run"
        description="Files are sent for this run only and are not saved with the test cases."
        onClose={() => setFilePickerOpen(false)}
        footer={(
          <>
            <Button small onClick={() => setFilePickerOpen(false)}>Cancel</Button>
            <Button
              small
              tone="primary"
              icon="play"
              disabled={filePickerFields.some((field) => !filePickerValues[field.id])}
              onClick={() => {
                const unique = Array.from(new Map(filePickerFields.map((field) => [field.id, field])).values());
                if (unique.some((field) => !filePickerValues[field.id])) return;
                setFilePickerOpen(false);
                void startSelectedRun(filePickerTargets, filePickerValues);
              }}
            >
              Start run
            </Button>
          </>
        )}
      >
        <div className="max-h-[55vh] space-y-3 overflow-y-auto">
          {Array.from(new Map(filePickerFields.map((field) => [field.id, field])).values()).map((field) => (
            <label key={field.id} className="block text-caption font-semibold text-text-dim">
              <span className="mb-1 block">{field.key} <span className="font-normal text-text-mute">· {field.caseName}</span></span>
              <input
                type="file"
                className="block w-full rounded-md border border-line bg-panel px-2 py-1.5 text-caption text-text"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) setFilePickerValues((current) => ({ ...current, [field.id]: file }));
                }}
              />
            </label>
          ))}
        </div>
      </Modal>
    </>
  );
}
