'use client';

import React, { useEffect, useMemo, useState } from 'react';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import { Badge, Button, Card, Checkbox, EmptyState, Input, Notice, Select } from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import { createRun, deleteRun, listRuns, updateRun } from '@/lib/runs';
import { formatCount } from '@/lib/format';
import { showToast } from '@/components/ui/toast';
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
  const [caseGroups, setCaseGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<SourceKind>('all');
  const [sourceId, setSourceId] = useState('all');
  const [name, setName] = useState('');
  const [caseIds, setCaseIds] = useState<string[]>([]);
  const [sourceSelection, setSourceSelection] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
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
  const savedCases = project?.test_cases || [];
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

  async function saveSuite() {
    if (!projectId || !name.trim() || !caseIds.length) return;
    setBusy(true); setError(null);
    try {
      const saved = editingId
        ? await updateRun(projectId, editingId, name, caseIds)
        : await createRun(projectId, name, caseIds);
      setSuites(await listRuns(projectId)); setEditingId(saved.id); setName(saved.name); setCaseIds(saved.case_ids);
      await refreshProject();
      showToast(editingId ? 'Test suite updated.' : 'Test suite created.', 'success');
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save suite'); }
    finally { setBusy(false); }
  }

  async function editSuite(suite: TestRun) {
    setEditingId(suite.id); setName(suite.name); setCaseIds(suite.case_ids || []);
  }

  async function removeSuite(suite: TestRun) {
    if (!projectId || !window.confirm(`Delete suite “${suite.name}”? Its test cases will remain saved.`)) return;
    try {
      await deleteRun(projectId, suite.id); setSuites(await listRuns(projectId));
      if (editingId === suite.id) { setEditingId(null); setName(''); setCaseIds([]); }
      await refreshProject(); showToast('Test suite deleted.', 'success');
    } catch (caught) { showToast(caught instanceof Error ? caught.message : 'Could not delete suite', 'error'); }
  }

  return <PageShell>
    <PageHeader title="Test Suites" description="Assemble ordered, reusable sets of saved test cases for planned test runs." />
    {isLoading || isLoadingProject || isLoadingTestCases || loading ? <PageLoadingSkeleton layout="list" /> : !project ? <EmptyState title="No project selected" body="Select a project to create a test suite." /> : <div className="grid gap-3 xl:grid-cols-[minmax(0,1.15fr)_minmax(19rem,.85fr)]">
      <Card className="min-w-0 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1"><h2 className="text-sm font-bold text-text">{editingId ? 'Edit suite' : 'Build a suite'}</h2><p className="mt-1 text-xs text-text-mute">Add all cases from a source or choose a subset. Order here becomes run order.</p></div>
          {editingId ? <Button small tone="ghost" onClick={() => { setEditingId(null); setName(''); setCaseIds([]); }}>New suite</Button> : null}
        </div>
        {error ? <div className="mt-3"><Notice tone="bad">{error}</Notice></div> : null}
        <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_1.4fr]">
          <Input value={name} onChange={(event) => setName(event.target.value)} aria-label="Suite name" placeholder="Suite name" />
          <div className="grid gap-2 sm:grid-cols-2">
            <Select value={kind} onChange={(event) => { const next = event.target.value as SourceKind; setKind(next); setSourceId(next === 'all' ? 'all' : ''); setSourceSelection([]); }} aria-label="Case source type">
              <option value="all">All active cases</option><option value="case-collection">Test case collection</option><option value="general-collection">General collection</option><option value="api-collection">API collection</option><option value="revision">Revision</option><option value="suite">Existing suite</option>
            </Select>
            {kind !== 'all' ? <Select value={sourceId} onChange={(event) => { setSourceId(event.target.value); setSourceSelection([]); }} aria-label="Case source"><option value="">Choose a source</option>{sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</Select> : <div className="flex items-center rounded-md border border-line bg-panel-alt px-3 text-xs text-text-dim">{activeCases.length} active saved cases</div>}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-b border-line-soft pb-2">
          <span className="min-w-0 flex-1 truncate text-xs font-semibold text-text">{selectedSource?.name || 'Select a source'}</span>
          <Badge tone="neutral" dot={false}>{formatCount(sourceCases.length, 'available case')}</Badge>
          <Button small tone="ghost" disabled={!sourceCases.length} onClick={() => addCases(sourceCases.map((item) => item.id))}>Add all</Button>
          <Button small tone="secondary" disabled={!pickedSource.length} onClick={() => { addCases(pickedSource); setSourceSelection([]); }}>Add selected ({pickedSource.length})</Button>
        </div>
        <div className="mt-1 max-h-[48vh] divide-y divide-line-soft overflow-y-auto pr-1">
          {sourceCases.map((item) => <label key={item.id} className="flex cursor-pointer items-center gap-2 py-2">
            <Checkbox checked={sourceSelection.includes(item.id)} onChange={() => toggleCase(item.id)} />
            <span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold text-text">{item.name}</span><span className="block truncate text-[10px] text-text-mute">{item.is_flow ? `Flow · ${(item.steps || []).length} steps` : item.case_kind === 'general' ? 'General scenario' : `${item.type} · ${item.source_endpoint_name || item.request?.url || 'Saved case'}`}</span></span>
            {item.revision_id ? <Badge tone="neutral" dot={false}>Revision</Badge> : null}
          </label>)}
          {sourceCases.length === 0 ? <p className="py-5 text-center text-xs text-text-mute">No saved cases are available in this source.</p> : null}
        </div>
      </Card>

      <Card className="flex min-h-[22rem] min-w-0 flex-col p-4">
        <div className="flex items-center gap-2"><h2 className="min-w-0 flex-1 text-sm font-bold text-text">Suite order</h2><Badge tone="neutral" dot={false}>{formatCount(caseIds.length, 'case')}</Badge></div>
        <div className="mt-3 min-h-0 flex-1 divide-y divide-line-soft overflow-y-auto">
          {caseIds.map((id, index) => {
            const item = activeCases.find((testCase) => testCase.id === id);
            return <div key={id} className="flex items-center gap-2 py-2">
              <span className="w-6 text-center font-mono text-[10px] text-text-mute">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-text">{item?.name || `Unavailable case · ${id}`}</span>
              <button type="button" className="text-[10px] text-text-mute hover:text-text" aria-label={`Move ${item?.name || 'case'} up`} disabled={index === 0} onClick={() => setCaseIds((old) => { const next = [...old]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; })}>↑</button>
              <button type="button" className="text-[10px] text-text-mute hover:text-text" aria-label={`Move ${item?.name || 'case'} down`} disabled={index === caseIds.length - 1} onClick={() => setCaseIds((old) => { const next = [...old]; [next[index], next[index + 1]] = [next[index + 1], next[index]]; return next; })}>↓</button>
              <button type="button" className="px-1 text-sm text-text-mute hover:text-bad" aria-label={`Remove ${item?.name || 'case'} from suite`} onClick={() => removeCase(id)}>×</button>
            </div>;
          })}
          {caseIds.length === 0 ? <p className="py-8 text-center text-xs text-text-mute">Choose a source and add cases to begin.</p> : null}
        </div>
        <div className="mt-3 flex items-center justify-between border-t border-line-soft pt-3">
          <span className="text-[10px] text-text-mute">Suite edits do not change saved cases or revisions.</span>
          <Button tone="primary" disabled={busy || !name.trim() || !caseIds.length} onClick={() => void saveSuite()}>{busy ? 'Saving…' : editingId ? 'Save suite' : 'Create suite'}</Button>
        </div>
      </Card>

      <Card className="overflow-hidden p-0 xl:col-span-2">
        <div className="flex items-center justify-between border-b border-line-soft px-4 py-3"><div><h2 className="text-sm font-bold text-text">Saved suites</h2><p className="text-[10px] text-text-mute">Reusable memberships, sorted by latest update.</p></div><Badge tone="neutral" dot={false}>{suites.length}</Badge></div>
        {suites.length ? <div className="divide-y divide-line-soft">{suites.map((suite) => <div key={suite.id} className="flex flex-wrap items-center gap-2 px-4 py-3"><span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold text-text">{suite.name}</span><span className="text-[10px] text-text-mute">{formatCount((suite.case_ids || []).length, 'case')} · updated {suite.updated_at ? new Date(String(suite.updated_at)).toLocaleString() : 'N/A'}</span></span><Button small tone="ghost" onClick={() => void editSuite(suite)}>Edit</Button><Button small tone="ghost" onClick={() => void removeSuite(suite)}>Delete</Button></div>)}</div> : <div className="p-4"><EmptyState title="No suites yet" body="Build a suite from all cases or selected cases in a project source." /></div>}
      </Card>
    </div>}
  </PageShell>;
}
