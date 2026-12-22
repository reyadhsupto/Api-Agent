'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

import PageShell, { PageHeader } from '@/components/layout/PageShell';
import LoadingModal, { TaskProgressStatus } from '@/components/layout/LoadingModal';
import Icon from '@/components/ui/Icon';
import TestCaseCard from '@/components/test-cases/TestCaseCard';
import ManualCaseBuilder from '@/components/test-cases/ManualCaseBuilder';
import RevisionDialog from '@/components/test-cases/RevisionDialog';
import CascadeDeleteDialog from '@/components/test-cases/CascadeDeleteDialog';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import {
  Badge, Button, Card, Checkbox, EmptyState, Input, Menu, MethodBadge, Modal, Notice, Select, Skeleton,
  Textarea, cx,
} from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { useAsync } from '@/lib/hooks';
import { api } from '@/lib/api';
import { formatCount } from '@/lib/format';
import { answerClarifications, executeCase, exportCasesCsv, generateCases, saveCases } from '@/lib/testcases';
import { showToast } from '@/components/ui/toast';
import type { CascadeTarget } from '@/lib/cascadeDelete';
import type {
  BriefScope, ChatThread, ClarificationQuestion, CoverageSummary, GenerationResponse, TestCase,
} from '@/types/api';

const MODES = ['Single', 'General', 'Flow'] as const;

interface RuntimeFileField { id: string; key: string; caseName: string; }

function multipartFileFields(testCase: TestCase): RuntimeFileField[] {
  const requests = testCase.is_flow
    ? (testCase.steps || []).map((step) => step.endpoint)
    : [testCase.request];
  return requests.flatMap((request) => (request?.body_type === 'multipart' ? request.body_fields || [] : []))
    .filter((field) => field.enabled && field.kind === 'file' && field.key.trim())
    .map((field) => ({ id: field.id, key: field.key, caseName: testCase.name }));
}

/** Download a blob without leaving the page. */
function downloadBlob(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

/**
 * Render the Test Cases workspace.
 *
 * @returns Test cases page element.
 */
export default function TestCasesPage() {
  const { project, isLoading, isLoadingProject, isLoadingTestCases, refreshProject } = useProject();
  const projectId = project?.id || '';

  const [mode, setMode] = useState<'Single' | 'General' | 'Flow'>('Single');
  const [endpointIds, setEndpointIds] = useState<string[]>([]);
  const [draggingEndpointId, setDraggingEndpointId] = useState<string | null>(null);
  const [dropEndpointId, setDropEndpointId] = useState<string | null>(null);
  const [exampleIds, setExampleIds] = useState<string[]>([]);
  const [briefIds, setBriefIds] = useState<string[]>([]);
  const [threadId, setThreadId] = useState('');
  const [requirements, setRequirements] = useState('');
  const [coverage, setCoverage] = useState<'changed' | 'full'>('changed');
  const [generalName, setGeneralName] = useState('General scenarios');

  const [phase, setPhase] = useState<'idle' | 'running' | 'done' | 'error'>('idle');
  const [generationTaskTitle, setGenerationTaskTitle] = useState('Generating test cases with AI');
  const [progressVisible, setProgressVisible] = useState(false);
  const [note, setNote] = useState('');
  const [generated, setGenerated] = useState<TestCase[]>([]);
  const [questions, setQuestions] = useState<ClarificationQuestion[]>([]);
  const [summary, setSummary] = useState<CoverageSummary | null>(null);
  const [activityId, setActivityId] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});

  const [expanded, setExpanded] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState('All');
  const [revisionFilter, setRevisionFilter] = useState('latest');
  const [collectionFilter, setCollectionFilter] = useState('All');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [runErrors, setRunErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [runningCases, setRunningCases] = useState(false);
  const [runProgressVisible, setRunProgressVisible] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [manualBuilderOpen, setManualBuilderOpen] = useState(false);
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);
  const [deleteSelectedOpen, setDeleteSelectedOpen] = useState(false);
  const [cascadeTarget, setCascadeTarget] = useState<CascadeTarget | null>(null);
  const [testCollections, setTestCollections] = useState<Array<{ id: string; name: string }>>([]);
  const [filePickerFields, setFilePickerFields] = useState<RuntimeFileField[]>([]);
  const [filePickerValues, setFilePickerValues] = useState<Record<string, File>>({});
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [filePickerTargets, setFilePickerTargets] = useState<TestCase[]>([]);
  // The run a flash message is about, so its "Open run" link never sticks to a later message.
  const [flashRun, setFlashRun] = useState<{ id: string; message: string } | null>(null);
  const [executionRecords, setExecutionRecords] = useState<Array<Record<string, unknown>>>([]);

  useEffect(() => {
    setProgressVisible(phase === 'running');
  }, [phase]);

  const threads = useAsync<ChatThread[]>(
    () => (projectId
      ? api.get<ChatThread[]>('/api/v1/projects/' + projectId + '/chat/threads?include_archived=true')
      : Promise.resolve([])),
    [projectId],
  );

  const scopes = useAsync<BriefScope[]>(
    () => (projectId
      ? api.get<BriefScope[]>('/api/v1/projects/' + projectId + '/brief-scopes')
      : Promise.resolve([])),
    [projectId],
  );

  const savedCases = project?.test_cases;
  const endpoints = project?.endpoints || [];
  const eligibleEndpoints = endpoints.filter((item) => item.include_for_generation ?? item.include ?? false);
  const eligibleEndpointIds = eligibleEndpoints.map((item) => item.id);
  const collections = project?.collections || [];
  const generalCollections = (() => {
    const byId = new Map<string, { id: string; name: string }>();
    (project?.general_case_collections || []).forEach((item) => byId.set(item.id, item));
    (savedCases || []).filter((item) => item.case_kind === 'general').forEach((item) => {
      const id = item.case_collection_id || '__general_scenarios__';
      byId.set(id, { id, name: item.case_collection_name || 'General scenarios' });
    });
    return [...byId.values()].sort((left, right) => left.name.localeCompare(right.name));
  })();
  const revisions = project?.test_case_revisions || [];
  const order = project?.generation_order_ids || [];

  /** Load the test-case collections shown in the collection filter. */
  const loadTestCollections = useCallback(() => {
    if (!projectId) return;
    api.get<Array<{ id: string; name: string }>>(`/api/v1/projects/${projectId}/workspace-records/test-case-collections`)
      .then(setTestCollections).catch(() => setTestCollections([]));
  }, [projectId]);

  useEffect(() => { loadTestCollections(); }, [loadTestCollections]);

  useEffect(() => {
    if (!projectId) {
      setExecutionRecords([]);
      return;
    }
    api.get<{ executions: Array<Record<string, unknown>> }>(`/api/v1/projects/${projectId}/executions?limit=5000`)
      .then((result) => setExecutionRecords(Array.isArray(result.executions) ? result.executions : []))
      .catch(() => setExecutionRecords([]));
  }, [projectId]);

  useEffect(() => {
    if (!projectId || typeof window === 'undefined') return;
    const planId = new URLSearchParams(window.location.search).get('test_plan');
    if (!planId) return;
    api.get<Array<Record<string, unknown>>>(`/api/v1/projects/${projectId}/workspace-records/test-plans`)
      .then((plans) => {
        const plan = plans.find((item) => item.id === planId);
        const ids = Array.isArray(plan?.case_ids) ? plan.case_ids.filter((id): id is string => typeof id === 'string') : [];
        setSelected(ids);
        setFlash('Test plan loaded with ' + formatCount(ids.length, 'case') + '.');
      })
      .catch((error) => showToast(error instanceof Error ? error.message : 'Could not load test plan', 'error'));
  }, [projectId]);

  // Use API Workspace eligibility as the source of truth for generation scope.
  // A handoff may pass repeated `endpoint` query parameters to preselect a subset.
  useEffect(() => {
    if (!projectId) return;
    const params = new URLSearchParams(window.location.search);
    const requested = params.getAll('endpoint');
    const initial = params.has('endpoint')
      ? requested.filter((id) => eligibleEndpointIds.includes(id))
      : eligibleEndpointIds;
    setEndpointIds([...new Set(initial)]);
    // This initializes once per project; refreshing project data must not
    // overwrite the user's current selection or Flow order.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // Seed the result filter from recorded executions. Without this a reload reports
  // every saved case as unrun, including cases that failed and are still failing.
  useEffect(() => {
    const records = executionRecords;
    const seeded: Record<string, string> = {};
    records.forEach((item) => {
      const caseId = typeof item.test_case_id === 'string' ? item.test_case_id : '';
      const status = typeof item.status === 'string' ? item.status : '';
      if (caseId && status) seeded[caseId] = status;
    });
    setStatuses(seeded);
  }, [executionRecords]);

  /**
   * Reload the project after a case is added.
   */
  const afterCreated = useCallback(async (): Promise<void> => {
    await refreshProject();
    showToast('Manual test case added.', 'success');
  }, [refreshProject]);

  /**
   * Reload the project after a revision is generated and show its cases.
   *
   * @param created - Cases produced by the revision.
   */
  const afterRevision = useCallback(async (response: GenerationResponse): Promise<void> => {
    await refreshProject();
    const created = response.test_cases || [];
    setGenerated((prev) => [...prev, ...created.filter((item) => !prev.some((row) => row.id === item.id))]);
    setQuestions(response.clarification_questions || []);
    setSummary(response.coverage_summary || null);
    setActivityId(response.activity?.id || null);
    setAnswers({});
    setRevisionFilter('all');
    setFlash('Created a release revision with ' + formatCount(created.length, 'case') + '.');
  }, [refreshProject]);


  /** Cases authored in this session that the project does not have yet. */
  const unsavedCount = generated.length;

  /** Delete every case after the user confirms the impact in a modal. */
  const deleteAll = async (): Promise<void> => {
    if (!projectId || cases.length === 0) return;
    setBusy(true);
    setFlash(null);
    try {
      await api.delete('/api/v1/projects/' + projectId + '/test-cases');
      setGenerated([]);
      setSelected([]);
      setExpanded([]);
      setStatuses({});
      setQuestions([]);
      setSummary(null);
      setDeleteAllOpen(false);
      await refreshProject();
      setFlash('Deleted all test cases in the project.');
    } catch (caught) {
      setFlash(caught instanceof Error ? caught.message : 'Could not delete the test cases.');
    } finally {
      setBusy(false);
    }
  };

  // Saved cases keep the server order, then session-only cases follow.
  const knownCaseIds = new Set((savedCases || []).map((item) => item.id));
  const cases = [
    ...(savedCases || []),
    ...generated.filter((item) => !knownCaseIds.has(item.id)),
  ];
  const getAffectedRevisions = (items: TestCase[]) => {
    const ids = new Set(items.map((item) => String(item.id)));
    return revisions.filter((revision) => (
      (revision.case_ids || []).some((caseId) => ids.has(String(caseId)))
      || items.some((testCase) => testCase.revision_id === revision.id)
    ));
  };
  const testCollectionNames = new Map(testCollections.map((item) => [item.id, item.name]));
  const getAffectedCollections = (items: TestCase[]) => {
    const names = new Map<string, string>();
    items.forEach((testCase) => {
      if (testCase.test_collection_id || testCase.test_collection_name) {
        const id = String(testCase.test_collection_id || testCase.test_collection_name);
        names.set('suite:' + id, testCase.test_collection_name || testCollectionNames.get(id) || id);
      }
      if (testCase.case_collection_id || testCase.case_collection_name) {
        const id = String(testCase.case_collection_id || testCase.case_collection_name);
        names.set('general:' + id, testCase.case_collection_name || id);
      }
    });
    return names;
  };
  const affectedRevisions = getAffectedRevisions(savedCases || []);
  const affectedCollections = getAffectedCollections(savedCases || []);
  const matchesCollection = (item: TestCase): boolean => {
    if (collectionFilter.startsWith('general:')) {
      return item.case_kind === 'general'
        && (item.case_collection_id || '__general_scenarios__') === collectionFilter.slice(8);
    }
    if (collectionFilter.startsWith('case:')) {
      return (item.test_collection_id || '') === collectionFilter.slice(5);
    }
    if (collectionFilter === '__general__') return item.case_kind === 'general';
    return collectionFilter === 'All' || (item.case_collection_id || '') === collectionFilter;
  };
  const orderedRevisions = [...revisions].sort((left, right) => (
    Number(left.ordinal || 0) - Number(right.ordinal || 0)
  ));
  const revisionGroupKey = (item: TestCase): string => {
    if (item.case_kind === 'general') return 'general:' + (item.case_collection_id || '__general_scenarios__');
    if (item.test_collection_id) return 'test:' + item.test_collection_id;
    return 'project';
  };
  const latestRevisionByGroup = new Map<string, string>();
  orderedRevisions.forEach((revision) => {
    const memberIds = new Set((revision.case_ids || []).map(String));
    cases.filter((item) => memberIds.has(item.id)).forEach((item) => {
      latestRevisionByGroup.set(revisionGroupKey(item), revision.id);
    });
  });
  const collectionCases = cases.filter(matchesCollection);
  const latestRevision = [...orderedRevisions].reverse().find((revision) => (
    collectionCases.some((item) => item.revision_id === revision.id)
  )) || null;
  const visibleCases = cases.filter((item) => {
    if (!matchesCollection(item)) return false;
    if (item.superseded_by_activity_id) return false;
    if (revisionFilter === 'latest') {
      const isLatestSnapshot = item.revision_id
        && latestRevisionByGroup.get(revisionGroupKey(item)) === item.revision_id;
      const isActiveUnversioned = !item.revision_id;
      if (!isLatestSnapshot && !isActiveUnversioned) return false;
    } else if (revisionFilter === 'unversioned') {
      if (item.revision_id) return false;
    } else if (revisionFilter !== 'all' && item.revision_id !== revisionFilter) {
      return false;
    }
    if (statusFilter !== 'All' && (statuses[item.id] || 'not_run') !== statusFilter) return false;
    return true;
  });

  const visibleGroups = (() => {
    const groups = orderedRevisions
      .filter((revision) => visibleCases.some((item) => item.revision_id === revision.id))
      .reverse()
      .map((revision) => ({
        id: revision.id,
        title: revisionFilter === 'latest' ? 'Latest · ' + revision.label : revision.label,
        cases: visibleCases.filter((item) => item.revision_id === revision.id),
      }));
    const unversionedCases = visibleCases.filter((item) => !item.revision_id);
    if (unversionedCases.length > 0) {
      groups.push({ id: 'unversioned', title: 'Unversioned', cases: unversionedCases });
    }
    return groups;
  })();
  const isHistoricalCase = (item: TestCase): boolean => Boolean(
    item.revision_id
    && latestRevisionByGroup.get(revisionGroupKey(item)) !== item.revision_id,
  );
  const selectedCases = cases.filter((item) => selected.includes(item.id));
  const selectedHistoricalCases = selectedCases.filter(isHistoricalCase);
  const selectedAffectedRevisions = getAffectedRevisions(selectedCases);
  const selectedAffectedCollections = getAffectedCollections(selectedCases);
  /** Delete only the selected current cases in one backend transaction. */
  const deleteSelectedCases = async (): Promise<void> => {
    if (!projectId || selectedCases.length === 0 || selectedHistoricalCases.length > 0) return;
    const selectedIds = selectedCases.map((item) => item.id);
    const selectedIdSet = new Set(selectedIds);
    setBusy(true);
    setFlash(null);
    try {
      const result = await api.post<{ deleted_count: number }>(
        '/api/v1/projects/' + projectId + '/test-cases/bulk-delete',
        { test_case_ids: selectedIds },
      );
      setGenerated((previous) => previous.filter((item) => !selectedIdSet.has(item.id)));
      setSelected((previous) => previous.filter((id) => !selectedIdSet.has(id)));
      setExpanded((previous) => previous.filter((id) => !selectedIdSet.has(id)));
      setStatuses((previous) => Object.fromEntries(
        Object.entries(previous).filter(([id]) => !selectedIdSet.has(id)),
      ));
      setDeleteSelectedOpen(false);
      await refreshProject();
      setFlash('Deleted ' + formatCount(result.deleted_count, 'case') + '.');
    } catch (caught) {
      setFlash(caught instanceof Error ? caught.message : 'Could not delete the selected cases.');
    } finally {
      setBusy(false);
    }
  };
  const isReadOnly = revisionFilter !== 'latest'
    && revisionFilter !== 'all'
    && revisionFilter !== 'unversioned'
    && revisionFilter !== latestRevision?.id;

  // The revision or collection picked in the filters can be deleted with its cases.
  const filteredRevision = revisions.find((revision) => revision.id === revisionFilter);
  const revisionDeleteTarget: CascadeTarget | null = filteredRevision
    ? { kind: 'revision', id: filteredRevision.id, name: filteredRevision.label || 'Revision ' + String(filteredRevision.ordinal || '') }
    : null;
  const collectionDeleteTarget: CascadeTarget | null = collectionFilter.startsWith('general:')
    ? { kind: 'general', id: collectionFilter.slice(8), name: generalCollections.find((item) => item.id === collectionFilter.slice(8))?.name || 'General scenarios' }
    : collectionFilter.startsWith('case:')
      ? { kind: 'test', id: collectionFilter.slice(5), name: testCollectionNames.get(collectionFilter.slice(5)) || collectionFilter.slice(5) }
      : null;

  /** Whether a case went with a deleted revision or collection. */
  const belongsTo = (target: CascadeTarget, item: TestCase): boolean => {
    if (target.kind === 'revision') {
      return item.revision_id === target.id || (filteredRevision?.case_ids || []).map(String).includes(item.id);
    }
    if (target.kind === 'general') return item.case_kind === 'general' && (item.case_collection_id || '__general_scenarios__') === target.id;
    return item.test_collection_id === target.id;
  };

  /** Drop local state for the deleted cases, reset the filter, and reload the project. */
  const afterCascadeDelete = async (target: CascadeTarget, deletedCases: number): Promise<void> => {
    const gone = new Set(cases.filter((item) => belongsTo(target, item)).map((item) => item.id));
    setGenerated((previous) => previous.filter((item) => !gone.has(item.id)));
    setSelected((previous) => previous.filter((id) => !gone.has(id)));
    setExpanded((previous) => previous.filter((id) => !gone.has(id)));
    if (target.kind === 'revision') setRevisionFilter('latest');
    else setCollectionFilter('All');
    setCascadeTarget(null);
    showToast(`Deleted ${target.kind === 'revision' ? 'revision' : 'collection'} "${target.name}" and ${formatCount(deletedCases, 'case')}.`, 'success');
    if (target.kind === 'test') loadTestCollections();
    await refreshProject();
  };

  /** Result counts across every case, for the toolbar summary. */
  const statusCounts: Record<'passed' | 'failed' | 'error' | 'not_run', number> = {
    passed: 0, failed: 0, error: 0, not_run: 0,
  };
  cases.forEach((item) => {
    const status = statuses[item.id] || 'not_run';
    if (status === 'passed' || status === 'failed' || status === 'error') statusCounts[status] += 1;
    else statusCounts.not_run += 1;
  });

  const eligibleById = new Map(eligibleEndpoints.map((item) => [item.id, item]));
  const selectedEndpoints = endpointIds
    .map((id) => eligibleById.get(id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const generationList = [
    ...endpointIds.map((id) => eligibleById.get(id)).filter((item): item is NonNullable<typeof item> => Boolean(item)),
    ...eligibleEndpoints
      .filter((item) => !endpointIds.includes(item.id))
      .sort((left, right) => {
        const li = order.indexOf(left.id);
        const ri = order.indexOf(right.id);
        return (li < 0 ? 1e9 : li) - (ri < 0 ? 1e9 : ri);
      }),
  ];

  const allExpanded = visibleCases.length > 0
    && visibleCases.every((item) => expanded.includes(item.id));

  /** Add or remove one identifier from a selection list. */
  const toggle = (list: string[], id: string) => (
    list.includes(id) ? list.filter((item) => item !== id) : [...list, id]
  );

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
      setFlash(caught instanceof Error ? caught.message : 'Could not save Flow order');
    }
  };

  /** Merge a generation envelope into the local case list. */
  const mergeResponse = (response: GenerationResponse) => {
    const incoming = response.test_cases || [];
    setGenerated((prev) => {
      const seen = new Set(prev.map((item) => item.id));
      return [...prev, ...incoming.filter((item) => !seen.has(item.id))];
    });
    setQuestions(response.clarification_questions || []);
    setSummary(response.coverage_summary || null);
    setActivityId(response.activity?.id || null);
    setAnswers({});
    return incoming.length;
  };

  /** Ask the configured providers for a new suite. */
  const generate = async () => {
    if (!projectId || (mode !== 'General' && selectedEndpoints.length === 0) || phase === 'running') return;
    setGenerationTaskTitle('Generating test cases with AI');
    setPhase('running');
    setNote('Generating with the configured providers.');
    setFlash(null);
    try {
      const response = await generateCases({
        mode,
        endpoints: selectedEndpoints,
        exampleIds,
        requirements,
        projectId,
        threadId: threadId || null,
        briefScopeIds: briefIds,
        coverage,
        generalCollectionId: null,
        generalCollectionName: mode === 'General' ? generalName : null,
      });
      const count = mergeResponse(response);
      setPhase(count ? 'done' : 'error');
      setNote(count
        ? 'Generated ' + formatCount(count, 'case') + '.'
        : 'No test cases were returned.');
      await refreshProject();
    } catch (caught) {
      setPhase('error');
      setNote(caught instanceof Error ? caught.message : 'Generation failed');
    } finally {
      setCooldown(true);
      window.setTimeout(() => setCooldown(false), 3000);
    }
  };

  /** Send clarification answers and merge the refined suite. */
  const submitAnswers = async () => {
    if (!activityId) return;
    setGenerationTaskTitle('Refining test cases with AI');
    setPhase('running');
    setNote('Refining with your answers.');
    try {
      const response = await answerClarifications(projectId, activityId, answers);
      const count = mergeResponse(response);
      setPhase(count ? 'done' : 'error');
      setNote('Refined suite contains ' + formatCount(count, 'case') + '.');
      await refreshProject();
    } catch (caught) {
      setPhase('error');
      setNote(caught instanceof Error ? caught.message : 'Could not refine the suite');
    }
  };

  /** Persist execution-run progress independently from case execution history. */
  const persistExecutionRun = async (run: { id: string; name: string; targets: TestCase[]; index: number; outcomes: Array<Record<string, unknown>> }, status: string) => {
    await api.post(`/api/v1/projects/${projectId}/workspace-records/test-execution-runs`, {
      id: run.id, name: run.name, status,
      total: run.targets.length, completed: run.index, outcomes: run.outcomes,
      case_ids: run.targets.map((item) => item.id),
      case_kinds: Object.fromEntries(run.targets.map((item) => [item.id, item.case_kind === 'general' ? 'manual' : item.is_flow ? 'flow' : 'api'])),
      case_names: Object.fromEntries(run.targets.map((item) => [item.id, item.name])), plan_id: new URLSearchParams(window.location.search).get('test_plan') || null,
    });
  };

  /** Run automated cases in order. General cases are left for a tester on the run page. */
  const continueExecutionRun = async (initial: { id: string; name: string; targets: TestCase[]; index: number; outcomes: Array<Record<string, unknown>>; files: Record<string, File> }) => {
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
        setStatuses((prev) => ({ ...prev, [item.id]: result.status }));
      } catch (caught) {
        const error = caught instanceof Error ? caught.message : 'Execution failed';
        current.outcomes.push({ test_case_id: item.id, status: 'error', error });
        setRunErrors((previous) => [...previous, item.name + ': ' + error]);
        setStatuses((prev) => ({ ...prev, [item.id]: 'error' }));
      }
      current.index += 1;
      setProgress({ done: current.index, total: current.targets.length });
      await persistExecutionRun(current, 'running');
    }
    const manualCount = current.targets.filter((item) => item.case_kind === 'general').length;
    const automatedStatus = current.outcomes.some((item) => item.status === 'failed' || item.status === 'error') ? 'failed' : 'passed';
    await persistExecutionRun(current, manualCount ? 'in_progress' : automatedStatus);
    setRunningCases(false); setBusy(false);
    const message = manualCount
      ? `Automated cases finished: ${automatedStatus}. ${formatCount(manualCount, 'manual case')} ${manualCount === 1 ? 'is' : 'are'} waiting for a tester in the run.`
      : `Run completed: ${automatedStatus.toUpperCase()} (${current.targets.length} cases).`;
    setFlashRun({ id: current.id, message });
    setFlash(message);
    await refreshProject();
  };

  /** Start a durable run for the selected cases, preserving their configured order. */
  const runSelected = async () => {
    const targets = visibleCases.filter((item) => selected.includes(item.id));
    if (targets.length === 0) {
      setFlash('Select at least one case first.');
      return;
    }
    const targetIds = new Set(targets.map((item) => item.id));
    const orderedTargets = cases.filter((item) => targetIds.has(item.id));
    const neededFields = orderedTargets.flatMap(multipartFileFields);
    if (neededFields.length) {
      setFilePickerTargets(orderedTargets);
      setFilePickerFields(neededFields);
      setFilePickerValues({});
      setFilePickerOpen(true);
      return;
    }
    await startSelectedRun(orderedTargets, {});
  };

  const startSelectedRun = async (orderedTargets: TestCase[], files: Record<string, File>) => {
    setBusy(true);
    setRunningCases(true);
    setRunProgressVisible(true);
    setRunErrors([]);
    setFlash(null);
    setProgress({ done: 0, total: orderedTargets.length });
    try {
      const run = { id: crypto.randomUUID(), name: 'Run · ' + new Date().toLocaleString(), targets: orderedTargets, index: 0, outcomes: [] as Array<Record<string, unknown>>, files };
      await persistExecutionRun(run, 'running');
      await continueExecutionRun(run);
    } catch (caught) {
      setRunningCases(false); setBusy(false); setRunProgressVisible(false);
      showToast(caught instanceof Error ? caught.message : 'Could not start test run', 'error');
    }
  };

  /** Download the CSV for selected cases, or every visible case. */
  const exportCsv = async () => {
    if (!projectId) return;
    setBusy(true);
    setFlash(null);
    try {
      const ids = visibleCases.filter((item) => selected.includes(item.id)).map((item) => item.id);
      const { blob, filename } = await exportCasesCsv(projectId, ids);
      downloadBlob(blob, filename);
      showToast('Exported ' + formatCount(ids.length || visibleCases.length, 'case') + '.', 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Export failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  /** Persist selected and newly generated cases. */
  const saveAll = async () => {
    if (!projectId) return;
    const targets = visibleCases.filter((item) => (
      !isHistoricalCase(item)
      && (
      generated.some((candidate) => candidate.id === item.id)
      || selected.includes(item.id)
      )
    ));
    if (targets.length === 0) {
      setFlash('Nothing to save yet.');
      return;
    }
    setBusy(true);
    try {
      const result = await saveCases(projectId, targets);
      setGenerated((prev) => prev.filter((item) => (
        !targets.some((saved) => saved.id === item.id)
      )));
      setFlash('Saved ' + formatCount(Number(result.count ?? targets.length), 'case') + ' to the project.');
      await refreshProject();
    } catch (caught) {
      setFlash(caught instanceof Error ? caught.message : 'Could not save the cases');
    } finally {
      setBusy(false);
    }
  };

  /** Drop a deleted case from every local selection. */
  const removeCase = async (id: string) => {
    setGenerated((prev) => prev.filter((item) => item.id !== id));
    setSelected((prev) => prev.filter((item) => item !== id));
    setExpanded((prev) => prev.filter((item) => item !== id));
    await refreshProject();
  };

  /** Toggle every visible card between expanded and collapsed. */
  const toggleAll = () => {
    setExpanded(allExpanded ? [] : visibleCases.map((item) => item.id));
  };

  return (
    <>
    <PageShell>
      <PageHeader
        title="Test Cases"
        description="Generate cases from saved requests or requirements, then review and run them."
        actions={
          isLoading || isLoadingProject || isLoadingTestCases ? (
            <span className="flex gap-1.5" role="status" aria-label="Loading test case summary">
              {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-6 w-16 rounded-pill" />)}
            </span>
          ) : <>
            <Badge tone="neutral">{String(cases.length)} total</Badge>
            <Badge tone="ok">{String(statusCounts.passed) + ' passed'}</Badge>
            <Badge tone="bad">{String(statusCounts.failed) + ' failed'}</Badge>
            <Badge tone="warn">{String(statusCounts.error) + ' error'}</Badge>
            <Badge tone="neutral">{String(statusCounts.not_run) + ' not run'}</Badge>
            <Menu
              label="Batch actions"
              items={[
                { label: 'Run selected', icon: 'play', disabled: busy || selected.length === 0, onSelect: () => void runSelected() },
                { label: 'Export CSV', icon: 'download', disabled: busy || visibleCases.length === 0, onSelect: () => void exportCsv() },
                { label: 'Save to project', icon: 'save', disabled: busy, onSelect: () => void saveAll() },
              ]}
            />
          </>
        }
      />

      {flash ? (
        <div className="mb-3">
          <Notice tone="info">
            <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1">{flash}{flashRun && flashRun.message === flash ? <> <Link href={`/workspace/runs/${flashRun.id}`} className="font-semibold text-accent">Open run</Link></> : null}</span>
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
        <EmptyState
          title="No project selected"
          body="Select a project in the sidebar, then save a request in API Workspace."
        />
      ) : !project ? (
        <PageLoadingSkeleton layout="list" />
      ) : isLoadingTestCases ? (
        <div className="space-y-3" role="status" aria-label="Loading test cases">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-14 rounded-lg" />)}
          </div>
          <div className="space-y-2">
            {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-24 rounded-lg" />)}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel px-2.5 py-2">
            <Button
              small
              icon={manualBuilderOpen ? 'chevronDown' : 'plus'}
              tone={manualBuilderOpen ? 'secondary' : 'ghost'}
              aria-expanded={manualBuilderOpen}
              onClick={() => {
                setManualBuilderOpen((open) => !open);
              }}
            >
              {manualBuilderOpen ? 'Close manual case form' : 'Add manual case'}
            </Button>
            <span className="ml-auto text-caption text-text-mute">
              {String(cases.length) + ' cases'}
            </span>
          </div>

          {manualBuilderOpen ? (
            <ManualCaseBuilder
              projectId={projectId}
              endpoints={endpoints}
              revisions={revisions}
              onCreated={afterCreated}
            />
          ) : null}

          <Card className="p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-body-sm font-bold text-text">Generate cases</h2>
              <div className="flex flex-wrap items-center gap-1">
                {MODES.map((value) => (
                  <Button
                    key={value}
                    small
                    tone={mode === value ? 'secondary' : 'ghost'}
                    aria-pressed={mode === value}
                    onClick={() => setMode(value)}
                  >
                    {value === 'Single' ? 'Single endpoint' : value === 'General' ? 'General' : 'Flow'}
                  </Button>
                ))}
              </div>
            </div>

            <p className="mt-1.5 text-caption text-text-mute">
              {mode === 'Flow'
                ? 'Drag selected requests into the order they should run. Order is saved to this project.'
                : mode === 'General'
                  ? 'Create scenarios from requirements, then record each outcome manually.'
                  : 'Select the saved requests you want the cases to cover.'}
            </p>

            <div className="aa-scroll mt-2 max-h-[8rem] overflow-y-auto rounded-md border border-line bg-panel-alt p-1.5">
              {eligibleEndpoints.length === 0 ? (
                <p className="px-1 py-1 text-caption text-text-mute">
                  No requests are enabled for generation. Enable requests in API Workspace first.
                </p>
              ) : null}
              {generationList.map((endpoint) => {
                const checked = endpointIds.includes(endpoint.id);
                const position = endpointIds.indexOf(endpoint.id);
                return (
                  <div
                    key={endpoint.id}
                    draggable={mode === 'Flow' && checked}
                    onDragStart={(event) => {
                      if (mode !== 'Flow' || !checked) return;
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', endpoint.id);
                      setDraggingEndpointId(endpoint.id);
                    }}
                    onDragOver={(event) => {
                      if (mode === 'Flow' && checked && draggingEndpointId) {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        setDropEndpointId(endpoint.id);
                      }
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const sourceId = event.dataTransfer.getData('text/plain') || draggingEndpointId;
                      if (sourceId) void reorderFlowEndpoints(sourceId, endpoint.id);
                      setDraggingEndpointId(null);
                      setDropEndpointId(null);
                    }}
                    onDragEnd={() => { setDraggingEndpointId(null); setDropEndpointId(null); }}
                    className={cx(
                      'flex items-center gap-1.5 rounded px-1 py-1 hover:bg-hover',
                      mode === 'Flow' && checked ? 'cursor-grab active:cursor-grabbing' : '',
                      draggingEndpointId === endpoint.id ? 'opacity-40' : '',
                      dropEndpointId === endpoint.id ? 'outline outline-1 outline-accent' : '',
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      aria-label={'Generate for ' + (endpoint.name || endpoint.url)}
                      onChange={() => setEndpointIds(toggle(endpointIds, endpoint.id))}
                    />
                    {mode === 'Flow' ? (
                      <span className="w-5 shrink-0 text-center font-mono text-micro text-text-mute" title="Selected Flow position">
                        {checked ? String(position + 1) : '–'}
                      </span>
                    ) : null}
                    <MethodBadge method={endpoint.method} />
                    <span className="min-w-0 flex-1 truncate text-body-sm text-text">
                      {endpoint.name || endpoint.url}
                    </span>
                    {mode === 'Flow' && checked ? (
                      <span className="flex shrink-0 items-center gap-1">
                        <Button
                          small
                          disabled={position <= 0}
                          aria-label="Move Flow endpoint earlier"
                          onClick={() => {
                            const previousId = endpointIds[position - 1];
                            if (previousId) void reorderFlowEndpoints(endpoint.id, previousId);
                          }}
                        >
                          Up
                        </Button>
                        <Button
                          small
                          disabled={position < 0 || position >= selectedEndpoints.length - 1}
                          aria-label="Move Flow endpoint later"
                          onClick={() => {
                            const nextId = endpointIds[position + 1];
                            if (nextId) void reorderFlowEndpoints(endpoint.id, nextId);
                          }}
                        >
                          Down
                        </Button>
                        <span aria-hidden="true" className="select-none px-0.5 text-text-mute">⠿</span>
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {mode === 'General' ? (
              <Input
                value={generalName}
                aria-label="General case collection name"
                placeholder="General collection name"
                className="mt-2 h-8"
                onChange={(event) => setGeneralName(event.target.value)}
              />
            ) : null}

            {(savedCases || []).length > 0 ? (
              <details className="mt-2 rounded-md border border-line bg-panel-alt px-2 py-1.5">
                <summary className="cursor-pointer list-none text-caption font-semibold text-text-dim [&::-webkit-details-marker]:hidden">
                  {'Examples (' + String(exampleIds.length) + ')'}
                </summary>
                <div className="aa-scroll mt-1.5 flex max-h-[8rem] flex-col gap-1 overflow-y-auto">
                  {(savedCases || []).map((item) => (
                    <label
                      key={item.id}
                      className="flex cursor-pointer items-center gap-1.5 text-caption text-text-dim"
                    >
                      <Checkbox
                        checked={exampleIds.includes(item.id)}
                        aria-label={'Use ' + item.name + ' as an example'}
                        onChange={() => setExampleIds(toggle(exampleIds, item.id))}
                      />
                      <span className="truncate">{item.name}</span>
                    </label>
                  ))}
                </div>
              </details>
            ) : null}

            <details className="mt-2 rounded-md border border-line bg-panel-alt px-2 py-1.5">
              <summary className="cursor-pointer list-none text-caption font-semibold text-text-dim [&::-webkit-details-marker]:hidden">
                {'Project context (' + String(briefIds.length + (threadId ? 1 : 0)) + ')'}
              </summary>
                               <div className="aa-scroll mt-1.5 flex max-h-[13rem] flex-col gap-1.5 overflow-y-auto">
                <p className="text-micro text-text-mute">
                  Only checked Knowledge Hub pages are sent. Select a feature and its linked services for focused generation.
                </p>
                {(scopes.data || []).map((scope) => (
                  <label
                    key={scope.id}
                    className="flex cursor-pointer items-center gap-1.5 text-caption text-text-dim"
                  >
                    <Checkbox
                      checked={briefIds.includes(scope.id)}
                      aria-label={'Include Knowledge Hub page ' + (scope.name || scope.id)}
                      onChange={() => setBriefIds(toggle(briefIds, scope.id))}
                    />
                    <span className="truncate">{scope.name || scope.id}</span>
                    <span className="ml-auto shrink-0 text-micro uppercase tracking-label text-text-mute">
                      {scope.scope_type || 'feature'}
                    </span>
                  </label>
                ))}
                <Select
                  value={threadId}
                  aria-label="Chat thread context"
                  className="h-8"
                  onChange={(event) => setThreadId(event.target.value)}
                >
                  <option value="">No chat thread</option>
                  {(threads.data || []).map((thread) => (
                    <option key={thread.id} value={thread.id}>
                      {thread.title + (thread.archived ? ' (archived)' : '')}
                    </option>
                  ))}
                </Select>
              </div>
            </details>

            <Textarea
              rows={3}
              className="mt-2 text-body-sm"
              value={requirements}
              aria-label="Business requirements"
              title="Requirements for this generation action only. Saved project and feature knowledge is included separately; this field does not update it."
              placeholder="Business rules, edge cases, or expected behavior..."
              onChange={(event) => setRequirements(event.target.value)}
            />

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Select
                value={coverage}
                aria-label="Knowledge coverage"
                title="Changed knowledge focuses on recent approved updates; full knowledge includes all relevant saved context."
                className="h-8 w-36"
                onChange={(event) => setCoverage(event.target.value as 'changed' | 'full')}
              >
                <option value="changed">Changed knowledge</option>
                <option value="full">Full knowledge</option>
              </Select>
              <Button
                tone="primary"
                icon="flask"
                loading={phase === 'running'}
                disabled={phase === 'running' || cooldown || (mode !== 'General' && selectedEndpoints.length === 0)}
                onClick={() => void generate()}
              >
                {phase === 'running' ? 'Generating…' : cooldown ? 'Wait a moment' : 'Generate cases'}
              </Button>
            </div>

            {note ? (
              <p
                className={cx(
                  'mt-1.5 aa-wrap-anywhere text-caption',
                  phase === 'error' ? 'text-bad' : phase === 'done' ? 'text-ok' : 'text-text-mute',
                )}
              >
                {note}
              </p>
            ) : null}
          </Card>

          {summary ? (
            <Card className="p-3">
              <details open>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
                  <span className="flex items-center gap-1.5 text-body-sm font-bold text-text">
                    <Icon name="chevronDown" size={13} />
                    Requirement coverage
                  </span>
                  <Badge tone="neutral">
                    {formatCount((summary.requirements || []).length, 'requirement')}
                  </Badge>
                </summary>
                <div className="mt-2.5 flex flex-col gap-1.5">
                  {(summary.requirements || []).map((item, index) => {
                    const statusRaw = String(item.status || (item.covered ? 'covered' : 'gap')).toLowerCase();
                    const isCovered = item.covered === true || statusRaw === 'covered';
                    const tone = isCovered ? 'ok' : statusRaw === 'partial' ? 'info' : 'warn';
                    const refLabel = item.ref || item.requirement_id;
                    const reqText = item.statement || item.requirement || item.description || refLabel || 'Requirement';
                    return (
                      <div key={String(index)} className="rounded-md border border-line-soft bg-panel-alt px-2.5 py-2 text-caption">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={tone}>{statusRaw}</Badge>
                          {refLabel ? (
                            <span className="font-mono text-micro font-semibold text-text-mute">{refLabel}</span>
                          ) : null}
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
                  {([...(summary.unsupported_coverage || []), ...(summary.unsupported_claims || [])]).map((claim, index) => (
                    <p key={String(index)} className="aa-wrap-anywhere text-caption text-warn">
                      Unsupported coverage claim: {claim}
                    </p>
                  ))}
                  {summary.note ? (
                    <p className="aa-wrap-anywhere text-caption text-text-mute">{summary.note}</p>
                  ) : null}
                </div>
              </details>
            </Card>
          ) : null}

          {questions.length > 0 ? (
            <Card className="p-3">
              <details open>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
                  <span className="flex items-center gap-1.5 text-body-sm font-bold text-text">
                    <Icon name="chevronDown" size={13} />
                    Clarifications
                  </span>
                  <Badge tone="warn">{formatCount(questions.length, 'question')}</Badge>
                </summary>
                <p className="mt-1.5 text-caption text-text-mute">
                  Answer what you know, then refine the suite with the same providers.
                </p>
                <div className="mt-2 flex flex-col gap-2">
                  {questions.map((item, index) => {
                    const isText = typeof item === 'string';
                    const key = (!isText && item.id) ? item.id : 'question_' + String(index);
                    const questionText = isText ? item : (item.question || item.text || 'Question');
                    const whyText = isText ? undefined : item.why;
                    return (
                      <div key={key} className="flex flex-col gap-1">
                        <span className="text-body-sm font-medium text-text">
                          {questionText}
                        </span>
                        {whyText ? (
                          <span className="text-micro text-text-mute">{whyText}</span>
                        ) : null}
                        <Input
                          value={answers[key] || ''}
                          aria-label={'Answer to ' + key}
                          placeholder="Your answer"
                          className="h-8"
                          onChange={(event) => setAnswers({ ...answers, [key]: event.target.value })}
                        />
                      </div>
                    );
                  })}
                </div>
                <Button
                  small
                  tone="primary"
                  icon="send"
                  loading={phase === 'running'}
                  className="mt-2 self-start"
                  disabled={phase === 'running'}
                  onClick={() => void submitAnswers()}
                >
                  {phase === 'running' ? 'Refining…' : 'Refine suite'}
                </Button>
              </details>
            </Card>
          ) : null}

          <Card className="p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button small icon="layers" onClick={toggleAll}>
                {allExpanded ? 'Collapse all' : 'Expand all'}
              </Button>
              <Button
                small
                onClick={() => setSelected(
                  selected.length === visibleCases.length
                    ? []
                    : visibleCases.map((item) => item.id),
                )}
              >
                {selected.length === visibleCases.length && visibleCases.length > 0
                  ? 'Deselect all'
                  : 'Select all'}
              </Button>
              <Button small icon="download" disabled={busy} onClick={() => void exportCsv()}>
                Export CSV
              </Button>
              <Button
                small
                icon="play"
                disabled={busy || selected.length === 0}
                onClick={() => void runSelected()}
              >
                Run selected
              </Button>
              <Button
                small
                tone="danger"
                icon="trash"
                disabled={busy || selectedCases.length === 0}
                onClick={() => setDeleteSelectedOpen(true)}
              >
                {'Delete selected (' + String(selectedCases.length) + ')'}
              </Button>
              <Button
                small
                icon="save"
                disabled={busy || isReadOnly || visibleCases.every(isHistoricalCase)}
                onClick={() => void saveAll()}
              >
                Save to project
              </Button>
              <Button
                small
                icon="refresh"
                disabled={busy || unsavedCount > 0}
                onClick={() => setRevisionOpen(true)}
              >
                Create revision
              </Button>
              <Button
                small
                tone="danger"
                icon="trash"
                disabled={busy || cases.length === 0}
                title="Delete every test case in this project."
                onClick={() => setDeleteAllOpen(true)}
              >
                Delete All
              </Button>
              <span className="ml-auto text-caption font-semibold text-text-mute">
                {progress
                  ? String(progress.done) + ' / ' + String(progress.total)
                  : formatCount(visibleCases.length, 'case')}
              </span>
            </div>

            <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-3">
              <Select
                value={revisionFilter}
                aria-label="Revision filter"
                className="h-8"
                onChange={(event) => setRevisionFilter(event.target.value)}
              >
                <option value="latest">Latest revision</option>
                <option value="all">All revisions</option>
                <option value="unversioned">Unversioned cases</option>
                {revisions.map((revision) => (
                  <option key={revision.id} value={revision.id}>{revision.label}</option>
                ))}
              </Select>
              <Select
                value={collectionFilter}
                aria-label="Collection filter"
                className="h-8"
                onChange={(event) => setCollectionFilter(event.target.value)}
              >
                <option value="All">All collections</option>
                {generalCollections.map((collection) => (
                  <option key={'general:' + collection.id} value={'general:' + collection.id}>
                    {'General · ' + collection.name}
                  </option>
                ))}
                {testCollections.map((collection) => (
                  <option key={'case:' + collection.id} value={'case:' + collection.id}>{'Test cases · ' + collection.name}</option>
                ))}
                {collections.map((collection) => (
                  <option key={collection.id} value={collection.id}>{collection.name}</option>
                ))}
              </Select>
              <Select
                value={statusFilter}
                aria-label="Result filter"
                className="h-8"
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                <option value="All">All results</option>
                <option value="passed">Passed</option>
                <option value="failed">Failed</option>
                <option value="error">Error</option>
                <option value="not_run">Not run</option>
              </Select>
            </div>
            {revisionDeleteTarget || collectionDeleteTarget ? (
              <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
                {revisionDeleteTarget ? (
                  <Button small tone="ghost" icon="trash" className="text-text-mute hover:text-bad" disabled={busy}
                    title="Delete this revision and its cases" onClick={() => setCascadeTarget(revisionDeleteTarget)}>
                    Delete revision
                  </Button>
                ) : null}
                {collectionDeleteTarget ? (
                  <Button small tone="ghost" icon="trash" className="text-text-mute hover:text-bad" disabled={busy}
                    title="Delete this collection and every case in it" onClick={() => setCascadeTarget(collectionDeleteTarget)}>
                    Delete collection
                  </Button>
                ) : null}
              </div>
            ) : null}

            {progress ? (
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-pill bg-chip-fill">
                <div
                  className="h-full bg-accent"
                  style={{
                    width: (progress.total
                      ? Math.round((progress.done / progress.total) * 100)
                      : 0) + '%',
                  }}
                />
              </div>
            ) : null}

            {runErrors.length > 0 ? (
              <div className="mt-2 flex flex-col gap-1">
                {runErrors.map((item, index) => (
                  <p key={String(index)} className="aa-wrap-anywhere text-caption text-bad">
                    {item}
                  </p>
                ))}
              </div>
            ) : null}
          </Card>

          <div className="flex flex-col gap-2">
            {visibleCases.length === 0 ? (
              <EmptyState
                title="No cases match the filters"
                body="Clear a filter, or generate a new suite from the panel above."
              />
            ) : null}

            {visibleGroups.map((group) => (
              <section key={group.id} className="flex flex-col gap-2">
                <div className="flex items-center gap-2 border-b border-line-soft px-1 pb-1.5">
                  <h3 className="min-w-0 flex-1 truncate text-caption font-semibold text-text-dim">{group.title}</h3>
                  <Badge tone="neutral" dot={false}>{formatCount(group.cases.length, 'case')}</Badge>
                </div>
                {group.cases.map((item) => (
                  <TestCaseCard
                    key={item.id}
                    testCase={item}
                    projectId={projectId}
                    readOnly={isHistoricalCase(item)}
                    latestStatus={statuses[item.id]}
                    selected={selected.includes(item.id)}
                    expanded={expanded.includes(item.id)}
                    onSelect={(next) => setSelected((prev) => (
                      next
                        ? [...new Set([...prev, item.id])]
                        : prev.filter((id) => id !== item.id)
                    ))}
                    onToggle={() => setExpanded((prev) => (
                      prev.includes(item.id)
                        ? prev.filter((id) => id !== item.id)
                        : [...prev, item.id]
                    ))}
                    onDeleted={(id) => void removeCase(id)}
                    onSaved={() => void refreshProject()}
                    onStatus={(id, status) => setStatuses((prev) => ({ ...prev, [id]: status }))}
                  />
                ))}
              </section>
            ))}
          </div>
        </div>
      )}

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
        unsavedCount={unsavedCount}
        onCreated={afterRevision}
      />
    </PageShell>
    <LoadingModal
      open={phase === 'running' && progressVisible}
      title={generationTaskTitle}
      description={generationTaskTitle.startsWith('Refining') ? 'Applying your clarification answers to the generated suite.' : 'Building the suite from the selected endpoints, requirements, and project knowledge.'}
      onClose={() => setProgressVisible(false)}
    />
    <LoadingModal
      open={runningCases && runProgressVisible}
      title="Executing test run"
      description={progress ? `Completed ${progress.done} of ${progress.total} cases. Outcomes are saved as each case finishes.` : 'Running selected requests and recording their results.'}
      onClose={() => setRunProgressVisible(false)}
    />
    <Modal
      open={deleteSelectedOpen}
      title="Delete selected test cases?"
      description={'This permanently removes ' + formatCount(selectedCases.length, 'selected case') + ' and their execution history.'}
      onClose={() => {
        if (!busy) setDeleteSelectedOpen(false);
      }}
      footer={(
        <>
          <Button small disabled={busy} onClick={() => setDeleteSelectedOpen(false)}>
            Cancel
          </Button>
          <Button
            small
            tone="dangerSolid"
            icon="trash"
            loading={busy}
            disabled={selectedCases.length === 0 || selectedHistoricalCases.length > 0}
            onClick={() => void deleteSelectedCases()}
          >
            Delete selected
          </Button>
        </>
      )}
    >
      {selectedHistoricalCases.length > 0 ? (
        <Notice tone="warn">
          {formatCount(selectedHistoricalCases.length, 'selected case') + ' belong to older read-only revisions. Deselect those cases to continue.'}
        </Notice>
      ) : null}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <section className="rounded-md border border-line bg-panel-alt px-3 py-2">
          <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">
            {'Selected cases · ' + String(selectedCases.length)}
          </p>
          <ul className="aa-scroll mt-1 max-h-36 space-y-1 overflow-y-auto text-caption text-text-dim" aria-label="Selected case names">
            {selectedCases.map((item) => (
              <li key={item.id} className="truncate" title={item.name}>{item.name || 'Untitled case'}</li>
            ))}
          </ul>
        </section>
        <div className="flex flex-col gap-2">
          <section className="rounded-md border border-line bg-panel-alt px-3 py-2">
            <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">
              {'Affected revisions · ' + String(selectedAffectedRevisions.length)}
            </p>
            <ul className="aa-scroll mt-1 max-h-16 space-y-1 overflow-y-auto text-caption text-text-dim" aria-label="Selected cases affected revisions">
              {selectedAffectedRevisions.map((revision) => (
                <li key={revision.id} className="truncate" title={revision.label}>
                  {revision.label || 'Revision ' + String(revision.ordinal || '')}
                </li>
              ))}
              {selectedAffectedRevisions.length === 0 ? <li>None</li> : null}
            </ul>
          </section>
          <section className="rounded-md border border-line bg-panel-alt px-3 py-2">
            <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">
              {'Affected collections · ' + String(selectedAffectedCollections.size)}
            </p>
            <ul className="aa-scroll mt-1 max-h-16 space-y-1 overflow-y-auto text-caption text-text-dim" aria-label="Selected cases affected collections">
              {[...selectedAffectedCollections.entries()].map(([key, name]) => (
                <li key={key} className="truncate" title={name}>{name}</li>
              ))}
              {selectedAffectedCollections.size === 0 ? <li>None</li> : null}
            </ul>
          </section>
        </div>
      </div>
      <p className="mt-2 text-caption text-text-mute">
        Revision and collection records remain; only these cases and their execution history are deleted.
      </p>
    </Modal>
    <CascadeDeleteDialog projectId={projectId} target={cascadeTarget}
      onClose={() => setCascadeTarget(null)} onDeleted={afterCascadeDelete} />
    <Modal
      open={deleteAllOpen}
      title="Delete all test cases?"
      description="This permanently removes the project’s test cases and execution history. Revision and test collection records remain, but their associated cases will be removed."
      onClose={() => {
        if (!busy) setDeleteAllOpen(false);
      }}
      footer={(
        <>
          <Button small disabled={busy} onClick={() => setDeleteAllOpen(false)}>
            Cancel
          </Button>
          <Button small tone="dangerSolid" icon="trash" loading={busy} onClick={() => void deleteAll()}>
            Delete
          </Button>
        </>
      )}
    >
      {selectedCases.length > 0 ? (
        <Notice tone="info">
          {formatCount(selectedCases.length, 'case') + ' selected. Delete All affects every case in the project, not only selected cases.'}
        </Notice>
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
              <li key={revision.id} className="truncate" title={revision.label}>
                {revision.label || 'Revision ' + String(revision.ordinal || '')}
              </li>
            )) : <li>None</li>}
          </ul>
        </div>
        <div className="rounded-md border border-line bg-panel-alt px-3 py-2">
          <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">Affected collections</p>
          <p className="mt-1 text-lg font-bold tabular-nums text-text">{String(affectedCollections.size)}</p>
          <ul className="aa-scroll mt-1 max-h-24 space-y-1 overflow-y-auto text-caption text-text-dim" aria-label="Affected collection names">
            {[...affectedCollections.entries()].map(([key, name]) => (
              <li key={key} className="truncate" title={name}>{name}</li>
            ))}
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
    {phase === 'running' && !progressVisible ? (
      <TaskProgressStatus label="Test case generation is still running" onClick={() => setProgressVisible(true)} />
    ) : null}
    {runningCases && !runProgressVisible ? (
      <TaskProgressStatus label="Test execution is still running" onClick={() => setRunProgressVisible(true)} />
    ) : null}
    </>
  );
}
