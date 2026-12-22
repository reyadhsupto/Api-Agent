'use client';

import React, { useEffect, useMemo, useState } from 'react';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import { Badge, Button, Card, Checkbox, EmptyState, IconButton, Input, Notice, Select } from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import { createRun, deleteRun, listRuns, updateRun } from '@/lib/runs';
import { formatCount } from '@/lib/format';
import { showToast } from '@/components/ui/toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { suiteDeleteMessage } from '@/lib/deleteMessages';
import type { TestCase, TestRun } from '@/types/api';

type Group = { id: string; name: string };
type SourceKind = 'all' | 'case-collection' | 'general-collection' | 'api-collection' | 'revision' | 'suite';

function endpointIds(testCase: TestCase): string[] {
  const ids = [testCase.source_endpoint_id]
    .filter((item): item is string => typeof item === 'string');
  for (const step of testCase.steps || []) {
    const id = step.endpoint_id ?? step.endpoint?.id;
    if (id !== undefined && id !== null) ids.push(String(id));
  }
  return [...new Set(ids)];
}

/** Build ordered reusable suites from project test cases and saved sources. */
export default function TestSuitesPage() {
  const { project, isLoading, isLoadingProject, isLoadingTestCases, refreshProject } = useProject();
  const projectId = project?.id || '';
  const [suites, setSuites] = useState<TestRun[]>([]);
  const [pendingDelete, setPendingDelete] = useState<TestRun | null>(null);
  const [caseGroups, setCaseGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<SourceKind>('all');
  const [sourceId, setSourceId] = useState('all');
  const [name, setName] = useState('');
  const [caseIds, setCaseIds] = useState<string[]>([]);
  const [sourceSelection, setSourceSelection] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [recentId, setRecentId] = useState<string | null>(null);
  const [orderFilter, setOrderFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!projectId || isLoading || isLoadingProject || isLoadingTestCases) return;
    let live = true;
    setLoading(true);
    Promise.all([
      listRuns(projectId),
      api.get<Group[]>(`/api/v1/projects/${projectId}/workspace-records/test-case-collections`),
    ]).then(([saved, groups]) => {
      if (!live) return;
      setSuites(saved);
      setCaseGroups(Array.isArray(groups) ? groups : []);
    }).catch((caught) => {
      if (live) setError(caught instanceof Error ? caught.message : 'Could not load suites');
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, isLoading, isLoadingProject, isLoadingTestCases]);

  const activeCases = useMemo(() => (project?.test_cases || []).filter((item) => !item.superseded_by_activity_id), [project?.test_cases]);
  const savedCases = useMemo(() => project?.test_cases || [], [project?.test_cases]);
  const caseById = useMemo(() => new Map(savedCases.map((item) => [item.id, item])), [savedCases]);
  const generalGroups = useMemo(() => project?.general_case_collections || [], [project?.general_case_collections]);
  const revisions = useMemo(() => project?.test_case_revisions || [], [project?.test_case_revisions]);
  const apiCollections = useMemo(() => project?.collections || [], [project?.collections]);
  const sources: Array<{ id: string; name: string; kind: SourceKind }> = useMemo(() => {
    if (kind === 'all') return [{ id: 'all', name: 'All active saved cases', kind }];
    if (kind === 'case-collection') return caseGroups.map((item) => ({ ...item, kind }));
    if (kind === 'general-collection') return generalGroups.map((item) => ({ id: item.id, name: item.name, kind }));
    if (kind === 'api-collection') return apiCollections.map((item) => ({ id: item.id, name: item.name, kind }));
    if (kind === 'revision') return revisions.map((item) => ({ id: item.id, name: item.label, kind }));
    return suites.map((item) => ({ id: item.id, name: item.name, kind }));
  }, [kind, caseGroups, generalGroups, apiCollections, revisions, suites]);
  const selectedSource = sources.find((item) => item.id === sourceId) || sources[0];
  const sourceCaseIds = useMemo(() => {
    if (kind === 'all') return activeCases.map((item) => item.id);
    if (kind === 'revision') return revisions.find((item) => item.id === sourceId)?.case_ids || [];
    if (kind === 'suite') return suites.find((item) => item.id === sourceId)?.case_ids || [];
    if (kind === 'case-collection') return activeCases.filter((item) => item.test_collection_id === sourceId).map((item) => item.id);
    if (kind === 'general-collection') return activeCases.filter((item) => item.case_collection_id === sourceId).map((item) => item.id);
    const endpointIdsForSource = new Set((project?.endpoints || []).filter((item) => item.collection_id === sourceId).map((item) => item.id));
    return activeCases.filter((item) => endpointIds(item).some((id) => endpointIdsForSource.has(id))).map((item) => item.id);
  }, [kind, sourceId, activeCases, revisions, suites, project?.endpoints]);
  const revisionOrSuiteSource = kind === 'revision' || kind === 'suite';
  const sourceCases = sourceCaseIds.map((id) => (revisionOrSuiteSource ? savedCases : activeCases).find((item) => item.id === id)).filter((item): item is TestCase => Boolean(item));
  const pickedSource = sourceSelection.filter((id) => sourceCaseIds.includes(id));
  const toggleCase = (id: string) => setSourceSelection((old) => old.includes(id) ? old.filter((value) => value !== id) : [...old, id]);
  const addCases = (ids: string[]) => {
    setCaseIds((old) => [...new Set([...old, ...ids])]);
    showToast(`Added ${formatCount(ids.length, 'case')} to the suite draft.`, 'success');
  };
  const removeCase = (id: string) => setCaseIds((old) => old.filter((value) => value !== id));
  /** Move the case at one position of the draft order to another position. */
  const moveCase = (from: number, to: number) => setCaseIds((old) => {
    if (from === to || to < 0 || to >= old.length) return old;
    const next = [...old];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return next;
  });
  const filterText = orderFilter.trim().toLowerCase();
  const orderRows = caseIds
    .map((id, index) => ({ id, index, item: caseById.get(id) }))
    .filter((row) => !filterText || (row.item?.name || '').toLowerCase().includes(filterText) || row.id.toLowerCase().includes(filterText));
  const showBuilder = builderOpen || suites.length === 0;

  /** Clear the draft and close the builder, keeping saved suites unchanged. */
  function closeBuilder() {
    setBuilderOpen(false); setEditingId(null); setName(''); setCaseIds([]);
    setSourceSelection([]); setKind('all'); setSourceId('all'); setOrderFilter(''); setError(null);
  }

  /** Open an empty builder for a new suite. */
  function startNewSuite() {
    closeBuilder(); setRecentId(null); setBuilderOpen(true);
  }

  async function saveSuite() {
    if (!projectId || !name.trim() || !caseIds.length) return;
    setBusy(true); setError(null);
    const wasEditing = Boolean(editingId);
    try {
      const saved = editingId
        ? await updateRun(projectId, editingId, name, caseIds)
        : await createRun(projectId, name, caseIds);
      setSuites(await listRuns(projectId));
      closeBuilder();
      setRecentId(saved.id);
      showToast(wasEditing ? `Test suite "${saved.name}" updated.` : `Test suite "${saved.name}" created with ${formatCount(saved.case_ids.length, 'case')}.`, 'success');
      await refreshProject();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save suite'); }
    finally { setBusy(false); }
  }

  /** Load a saved suite into the builder and bring the builder into view. */
  async function editSuite(suite: TestRun) {
    setEditingId(suite.id); setName(suite.name); setCaseIds(suite.case_ids || []);
    setOrderFilter(''); setError(null); setRecentId(null); setBuilderOpen(true);
    window.requestAnimationFrame(() => document.getElementById('suite-builder')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  /** Delete the suite awaiting confirmation; a failure is shown in the dialog. */
  async function removeSuite(): Promise<void> {
    const suite = pendingDelete;
    if (!projectId || !suite) return;
    await deleteRun(projectId, suite.id);
    setPendingDelete(null);
    if (editingId === suite.id) closeBuilder();
    if (recentId === suite.id) setRecentId(null);
    showToast('Test suite deleted.', 'success');
    try {
      setSuites(await listRuns(projectId));
      await refreshProject();
    } catch (caught) { showToast(caught instanceof Error ? caught.message : 'Could not refresh suites', 'error'); }
  }

  return <PageShell>
    <PageHeader title="Test Suites" description="Assemble ordered, reusable sets of saved test cases for planned test runs." actions={project && !showBuilder ? <Button tone="primary" icon="plus" onClick={startNewSuite}>New suite</Button> : null} />
    {isLoading || isLoadingProject || isLoadingTestCases || loading ? <PageLoadingSkeleton layout="list" /> : !project ? <EmptyState title="No project selected" body="Select a project to create a test suite." /> : <div className="grid gap-3">
      {showBuilder ? <section id="suite-builder" className="grid scroll-mt-4 gap-3 xl:grid-cols-[minmax(0,1.15fr)_minmax(19rem,.85fr)]">
      <Card className="min-w-0 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1"><h2 className="text-body font-bold text-text">{editingId ? 'Edit suite' : 'Build a suite'}</h2><p className="mt-1 text-caption text-text-mute">Add all cases from a source or choose a subset. Order here becomes run order.</p></div>
          {suites.length ? <Button small tone="ghost" onClick={closeBuilder}>Cancel</Button> : null}
        </div>
        {error ? <div className="mt-3"><Notice tone="bad">{error}</Notice></div> : null}
        <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_1.4fr]">
          <Input value={name} onChange={(event) => setName(event.target.value)} aria-label="Suite name" placeholder="Suite name" />
          <div className="grid gap-2 sm:grid-cols-2">
            <Select value={kind} onChange={(event) => { const next = event.target.value as SourceKind; setKind(next); setSourceId(next === 'all' ? 'all' : ''); setSourceSelection([]); }} aria-label="Case source type">
              <option value="all">All active cases</option><option value="case-collection">Test case collection</option><option value="general-collection">General collection</option><option value="api-collection">API collection</option><option value="revision">Revision</option><option value="suite">Existing suite</option>
            </Select>
            {kind !== 'all' ? <Select value={sourceId} onChange={(event) => { setSourceId(event.target.value); setSourceSelection([]); }} aria-label="Case source"><option value="">Choose a source</option>{sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</Select> : <div className="flex items-center rounded-md border border-line bg-panel-alt px-3 text-caption text-text-dim">{activeCases.length} active saved cases</div>}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-b border-line-soft pb-2">
          <span className="min-w-0 flex-1 truncate text-caption font-semibold text-text">{selectedSource?.name || 'Select a source'}</span>
          <Badge tone="neutral" dot={false}>{formatCount(sourceCases.length, 'available case')}</Badge>
          <Button small tone="ghost" disabled={!sourceCases.length} onClick={() => addCases(sourceCases.map((item) => item.id))}>Add all</Button>
          <Button small tone="secondary" disabled={!pickedSource.length} onClick={() => { addCases(pickedSource); setSourceSelection([]); }}>Add selected ({pickedSource.length})</Button>
        </div>
        <div className="mt-1 max-h-[48vh] divide-y divide-line-soft overflow-y-auto pr-1">
          {sourceCases.map((item) => <label key={item.id} className="flex cursor-pointer items-center gap-2 py-2">
            <Checkbox checked={sourceSelection.includes(item.id)} onChange={() => toggleCase(item.id)} />
            <span className="min-w-0 flex-1"><span className="block truncate text-caption font-semibold text-text">{item.name}</span><span className="block truncate text-micro text-text-mute">{item.is_flow ? `Flow · ${(item.steps || []).length} steps` : item.case_kind === 'general' ? 'General scenario' : `${item.type} · ${item.source_endpoint_name || item.request?.url || 'Saved case'}`}</span></span>
            {item.revision_id ? <Badge tone="neutral" dot={false}>Revision</Badge> : null}
          </label>)}
          {sourceCases.length === 0 ? <p className="py-5 text-center text-caption text-text-mute">No saved cases are available in this source.</p> : null}
        </div>
      </Card>

      <Card className="flex min-w-0 flex-col p-4">
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 text-body font-bold text-text">Suite order</h2>
          <Badge tone="neutral" dot={false}>{formatCount(caseIds.length, 'case')}</Badge>
          {caseIds.length ? <Button small tone="ghost" onClick={() => { setCaseIds([]); setOrderFilter(''); }}>Clear</Button> : null}
        </div>
        {caseIds.length > 8 ? <div className="mt-2"><Input value={orderFilter} onChange={(event) => setOrderFilter(event.target.value)} aria-label="Filter cases in this suite" placeholder={`Filter ${formatCount(caseIds.length, 'case')}`} className="h-8" /></div> : null}
        {caseIds.length > 1 ? <p className="mt-2 text-micro text-text-mute">Type a number in the position box to move a case there.</p> : null}
        <div className="mt-1 max-h-[48vh] min-h-[8rem] divide-y divide-line-soft overflow-y-auto pr-1">
          {orderRows.map(({ id, index, item }) => {
            const label = item?.name || `Unavailable case · ${id}`;
            return <div key={id} className="group flex items-center gap-1.5 py-0.5">
              <input
                key={`${id}-${index}`}
                defaultValue={index + 1}
                inputMode="numeric"
                aria-label={`Position of ${label}`}
                className="h-6 w-10 shrink-0 rounded border border-transparent bg-transparent px-1 text-right font-mono text-micro tabular-nums text-text-mute hover:border-line focus:border-line-accent focus:bg-panel focus:text-text focus:outline-none"
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                  if (event.key === 'Escape') { event.currentTarget.value = String(index + 1); event.currentTarget.blur(); }
                }}
                onBlur={(event) => {
                  const target = Number.parseInt(event.currentTarget.value, 10);
                  event.currentTarget.value = String(index + 1);
                  if (Number.isFinite(target)) moveCase(index, Math.min(Math.max(target, 1), caseIds.length) - 1);
                }}
              />
              <span className={`min-w-0 flex-1 truncate text-caption ${item ? 'text-text' : 'text-text-mute'}`} title={label}>{label}</span>
              <span className="flex shrink-0 items-center opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                <IconButton icon="arrowUp" label={`Move ${label} up`} className="h-6! w-6!" disabled={index === 0} onClick={() => moveCase(index, index - 1)} />
                <IconButton icon="arrowDown" label={`Move ${label} down`} className="h-6! w-6!" disabled={index === caseIds.length - 1} onClick={() => moveCase(index, index + 1)} />
                <IconButton icon="close" label={`Remove ${label} from suite`} className="h-6! w-6! hover:text-bad" onClick={() => removeCase(id)} />
              </span>
            </div>;
          })}
          {caseIds.length === 0 ? <p className="py-8 text-center text-caption text-text-mute">Choose a source and add cases to begin.</p> : null}
          {caseIds.length > 0 && orderRows.length === 0 ? <p className="py-6 text-center text-caption text-text-mute">No cases in this suite match the filter.</p> : null}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-line-soft pt-3">
          <span className="text-micro text-text-mute">Suite edits do not change saved cases or revisions.</span>
          <Button tone="primary" disabled={busy || !name.trim() || !caseIds.length} onClick={() => void saveSuite()}>{busy ? 'Saving…' : editingId ? 'Save suite' : 'Create suite'}</Button>
        </div>
      </Card>
      </section> : null}

      <Card className="overflow-hidden p-0">
        <div className="flex items-center justify-between border-b border-line-soft px-4 py-3"><div><h2 className="text-body font-bold text-text">Saved suites</h2><p className="text-micro text-text-mute">Reusable memberships, sorted by latest update.</p></div><Badge tone="neutral" dot={false}>{suites.length}</Badge></div>
        {suites.length ? <div className="divide-y divide-line-soft">{suites.map((suite) => <div key={suite.id} className={`flex flex-wrap items-center gap-2 px-4 py-3 transition-colors hover:bg-hover/50 ${suite.id === recentId ? 'bg-accent-soft' : ''} ${suite.id === editingId ? 'bg-hover/60' : ''}`}><span className="min-w-0 flex-1"><span className="block truncate text-caption font-semibold text-text">{suite.name}</span><span className="text-micro text-text-mute">{formatCount((suite.case_ids || []).length, 'case')} · updated {suite.updated_at ? new Date(String(suite.updated_at)).toLocaleString() : 'N/A'}</span></span>{suite.id === recentId ? <Badge tone="ok" dot={false}>Just saved</Badge> : null}{suite.id === editingId ? <Badge tone="neutral" dot={false}>Editing</Badge> : null}<Button small tone="ghost" onClick={() => void editSuite(suite)}>Edit</Button><Button small tone="danger" icon="trash" onClick={() => setPendingDelete(suite)}>Delete</Button></div>)}</div> : <div className="p-4"><EmptyState icon="layers" title="No suites yet" body="Build a suite from all cases or selected cases in a project source." /></div>}
      </Card>
    </div>}
    <ConfirmDialog
      open={Boolean(pendingDelete)}
      {...(pendingDelete ? suiteDeleteMessage(pendingDelete) : { title: '', subject: '', removes: [], keeps: [], confirmLabel: '' })}
      onConfirm={removeSuite}
      onClose={() => setPendingDelete(null)}
    />
  </PageShell>;
}
