'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import { Badge, Button, Card, Checkbox, EmptyState, Input, Textarea } from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import { showToast } from '@/components/ui/toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { planDeleteMessage, requirementDeleteMessage, type DeleteMessage } from '@/lib/deleteMessages';
import type { TestCase } from '@/types/api';

type WorkspaceRecord = Record<string, any> & { id: string; created_at?: string; updated_at?: string };
type PageMode = 'plans' | 'rtm';

function RecordCheck({ checked, onChange, children }: { checked: boolean; onChange: () => void; children: React.ReactNode }) {
  return <label className="flex cursor-pointer items-center gap-2 text-caption text-text-dim"><Checkbox checked={checked} onChange={onChange} /><span>{children}</span></label>;
}

/** Project-scoped quality planning pages sharing consistent record and table behavior. */
export default function QualityPages({ mode }: { mode: PageMode }) {
  const { project, isLoading, isLoadingProject, isLoadingTestCases, refreshProject } = useProject();
  const projectId = project?.id || '';
  const [records, setRecords] = useState<WorkspaceRecord[]>([]);
  const [requirements, setRequirements] = useState<WorkspaceRecord[]>([]);
  const [cases, setCases] = useState<TestCase[]>([]);
  const [busy, setBusy] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [selectedCases, setSelectedCases] = useState<string[]>([]);
  const [selectedRequirements, setSelectedRequirements] = useState<string[]>([]);
  const [selectedSuites, setSelectedSuites] = useState<string[]>([]);
  const [selectedRevisions, setSelectedRevisions] = useState<string[]>([]);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [caseCollections, setCaseCollections] = useState<WorkspaceRecord[]>([]);
  const [executionRecords, setExecutionRecords] = useState<Array<Record<string, unknown>>>([]);
  const [requirementKey, setRequirementKey] = useState('');
  const [expandedRequirement, setExpandedRequirement] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<WorkspaceRecord | null>(null);

  const recordType = mode === 'plans' ? 'test-plans' : 'requirements';
  const heading = mode === 'plans' ? 'Test Plans' : 'Requirements Traceability Matrix';

  const load = useCallback(async () => {
    if (!projectId) return;
    const [primary, reqs] = await Promise.all([
      api.get<WorkspaceRecord[]>(`/api/v1/projects/${projectId}/workspace-records/${recordType}`),
      api.get<WorkspaceRecord[]>(`/api/v1/projects/${projectId}/workspace-records/requirements`),
    ]);
    setRecords(primary);
    setRequirements(reqs);
    if (mode === 'plans') {
      const groups = await api.get<WorkspaceRecord[]>(`/api/v1/projects/${projectId}/workspace-records/test-case-collections`);
      setCaseCollections(groups);
    }
    setCases((project?.test_cases || []).filter((item) => !item.superseded_by_activity_id));
  }, [projectId, recordType, mode, project?.test_cases]);

  useEffect(() => {
    if (isLoading || isLoadingProject || isLoadingTestCases) return;
    if (!projectId) {
      setInitialLoading(false);
      return;
    }
    let live = true;
    setInitialLoading(true);
    void load()
      .catch((error) => showToast(error instanceof Error ? error.message : 'Could not load records', 'error'))
      .finally(() => { if (live) setInitialLoading(false); });
    return () => { live = false; };
  }, [load, isLoading, isLoadingProject, isLoadingTestCases, projectId]);

  useEffect(() => {
    if (!projectId) {
      setExecutionRecords([]);
      return;
    }
    api.get<{ executions: Array<Record<string, unknown>> }>(`/api/v1/projects/${projectId}/executions?limit=5000`)
      .then((result) => setExecutionRecords(Array.isArray(result.executions) ? result.executions : []))
      .catch(() => setExecutionRecords([]));
  }, [projectId]);

  const toggle = (values: string[], value: string) => values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
  const caseIndex = useMemo(() => new Map(cases.map((item) => [item.id, item])), [cases]);
  const suites = project?.test_runs || [];
  const revisions = project?.test_case_revisions || [];
  const apiCollections = project?.collections || [];
  const latestExecution = useMemo(() => {
    const rows = executionRecords;
    const index = new Map<string, string>();
    rows.forEach((row) => {
      const id = typeof row.test_case_id === 'string' ? row.test_case_id : '';
      const outcome = typeof row.status === 'string' ? row.status : '';
      if (id && outcome) index.set(id, outcome);
    });
    return index;
  }, [executionRecords]);

  async function save(payload: Record<string, unknown>) {
    setBusy(true);
    try {
      await api.post(`/api/v1/projects/${projectId}/workspace-records/${recordType}`, payload);
      setTitle(''); setDescription(''); setSelectedCases([]); setSelectedRequirements([]); setSelectedSuites([]); setSelectedRevisions([]); setSelectedCollections([]);
      setRequirementKey('');
      await load();
      await refreshProject();
      showToast('Saved successfully.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not save', 'error');
    } finally { setBusy(false); }
  }

  /** Wording for the record awaiting delete confirmation. */
  function deleteMessage(record: WorkspaceRecord): DeleteMessage {
    if (mode === 'plans') return planDeleteMessage(record);
    return requirementDeleteMessage(record);
  }

  /** Delete the record awaiting confirmation; a failure is shown in the dialog. */
  async function remove(): Promise<void> {
    const record = pendingDelete;
    if (!record) return;
    await api.delete(`/api/v1/projects/${projectId}/workspace-records/${recordType}/${record.id}`);
    setPendingDelete(null);
    showToast(mode === 'plans' ? 'Test plan deleted.' : 'Requirement deleted.', 'success');
    try { await load(); } catch (error) { showToast(error instanceof Error ? error.message : 'Could not refresh', 'error'); }
  }

  async function updateRequirement(requirement: WorkspaceRecord, caseIds: string[]) {
    try {
      const updated = await api.post<WorkspaceRecord>(`/api/v1/projects/${projectId}/workspace-records/requirements`, { ...requirement, case_ids: caseIds });
      setRequirements((current) => current.map((item) => item.id === requirement.id ? updated : item));
      showToast('Requirement links updated.', 'success');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not update links', 'error'); }
  }

  return (
    <PageShell>
      <PageHeader title={heading} description={mode === 'rtm' ? 'Define requirements and link them to cases. Coverage is shown separately from execution results.' : 'Define release scope, requirements, and the cases that make up a planned run.'} />
      {isLoading || isLoadingProject || isLoadingTestCases || initialLoading ? (
        <PageLoadingSkeleton layout={mode === 'rtm' ? 'table' : 'list'} />
      ) : !project ? (
        <EmptyState title="No project selected" body="Select a project in the sidebar to manage this workspace." />
      ) : mode === 'rtm' ? (
        <>
          <Card className="mb-4 p-4">
            <h2 className="text-body font-bold text-text">Add requirement</h2>
            <div className="mt-3 grid gap-2 md:grid-cols-[10rem_1fr]">
              <Input value={requirementKey} onChange={(event) => setRequirementKey(event.target.value)} placeholder="Key (e.g. PAY-12)" aria-label="Requirement key" />
              <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Requirement title" aria-label="Requirement title" />
            </div>
            <Textarea className="mt-2" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Requirement details" aria-label="Requirement details" />
            <Button className="mt-2" tone="primary" loading={busy} disabled={!title.trim()} onClick={() => void save({ key: requirementKey, title, description, case_ids: [] })}>Add requirement</Button>
          </Card>
          <div className="overflow-x-auto rounded-lg border border-line bg-panel">
            <div className="grid grid-cols-[minmax(8rem,1fr)_minmax(14rem,2fr)_8rem_10rem_minmax(8rem,1fr)] gap-3 border-b border-line bg-panel-alt px-4 py-2 text-micro font-bold uppercase tracking-wide text-text-mute"><span>Requirement</span><span>Description</span><span>Linked cases</span><span>Coverage</span><span>Latest outcomes</span></div>
            {requirements.map((requirement) => {
              const linked = (Array.isArray(requirement.case_ids) ? requirement.case_ids : []).filter((id: string) => caseIndex.has(id));
              const isOpen = expandedRequirement === requirement.id;
              return <div key={requirement.id} className="border-b border-line-soft last:border-0">
                <div className="grid grid-cols-[minmax(8rem,1fr)_minmax(14rem,2fr)_8rem_10rem_minmax(8rem,1fr)] items-center gap-3 px-4 py-3 text-caption">
                  <span className="font-semibold text-text">{requirement.key ? `${requirement.key} · ` : ''}{requirement.title}</span>
                  <span className="line-clamp-2 text-text-dim">{requirement.description || 'N/A'}</span>
                  <span>{linked.length}</span>
                  <span className="flex items-center gap-2"><Badge tone={linked.length ? 'ok' : 'warn'}>{linked.length ? 'Covered' : 'Unlinked'}</Badge><Button small onClick={() => setExpandedRequirement(isOpen ? null : requirement.id)}>{isOpen ? 'Done' : 'Link cases'}</Button></span>
                  <span className="text-micro leading-4 text-text-dim">{linked.length ? linked.map((id) => `${caseIndex.get(id)?.name || id}: ${latestExecution.get(id) || 'not run'}`).join(' · ') : 'N/A'}</span>
                </div>
                {isOpen ? <div className="grid gap-2 border-t border-line-soft bg-panel-alt p-4 sm:grid-cols-2">{cases.map((testCase) => <RecordCheck key={testCase.id} checked={linked.includes(testCase.id)} onChange={() => void updateRequirement(requirement, toggle(linked, testCase.id))}>{testCase.name}</RecordCheck>)}</div> : null}
              </div>;
            })}
            {requirements.length === 0 ? <div className="p-8"><EmptyState title="No requirements yet" body="Add product requirements to build the traceability matrix." /></div> : null}
          </div>
        </>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.5fr)]">
          <Card className="p-4">
            <h2 className="text-body font-bold text-text">Create test plan</h2>
            <Input className="mt-3" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Release or plan name" aria-label="Test plan name" />
            <Textarea className="mt-2" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Scope, strategy, environment, exit criteria…" aria-label="Details" />
            {mode === 'plans' ? <>
              <p className="mt-4 text-caption font-bold uppercase tracking-wide text-text-mute">Baseline requirements</p>
              <div className="mt-2 max-h-36 space-y-2 overflow-y-auto">{requirements.map((item) => <RecordCheck key={item.id} checked={selectedRequirements.includes(item.id)} onChange={() => setSelectedRequirements((current) => toggle(current, item.id))}>{`${item.key ? item.key + ' · ' : ''}${item.title}`}</RecordCheck>)}</div>
              <p className="mt-3 text-caption font-bold uppercase tracking-wide text-text-mute">Include saved sources</p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <div className="max-h-28 space-y-2 overflow-y-auto rounded border border-line-soft p-2"><p className="text-micro font-semibold text-text-mute">Test case collections</p>{caseCollections.map((item) => <RecordCheck key={item.id} checked={selectedCollections.includes(item.id)} onChange={() => setSelectedCollections((current) => toggle(current, item.id))}>{item.name}</RecordCheck>)}</div>
                <div className="max-h-28 space-y-2 overflow-y-auto rounded border border-line-soft p-2"><p className="text-micro font-semibold text-text-mute">API collections</p>{apiCollections.map((item) => <RecordCheck key={item.id} checked={selectedCollections.includes(`api:${item.id}`)} onChange={() => setSelectedCollections((current) => toggle(current, `api:${item.id}`))}>{item.name}</RecordCheck>)}</div>
                <div className="max-h-28 space-y-2 overflow-y-auto rounded border border-line-soft p-2"><p className="text-micro font-semibold text-text-mute">Revisions</p>{revisions.map((item) => <RecordCheck key={item.id} checked={selectedRevisions.includes(item.id)} onChange={() => setSelectedRevisions((current) => toggle(current, item.id))}>{item.label}</RecordCheck>)}</div>
                <div className="max-h-28 space-y-2 overflow-y-auto rounded border border-line-soft p-2"><p className="text-micro font-semibold text-text-mute">Named suites</p>{suites.map((item) => <RecordCheck key={item.id} checked={selectedSuites.includes(item.id)} onChange={() => setSelectedSuites((current) => toggle(current, item.id))}>{item.name}</RecordCheck>)}</div>
              </div>
              <p className="mt-3 text-caption font-bold uppercase tracking-wide text-text-mute">Planned cases</p>
              <div className="mt-2 max-h-52 space-y-2 overflow-y-auto">{cases.map((item) => <RecordCheck key={item.id} checked={selectedCases.includes(item.id)} onChange={() => setSelectedCases((current) => toggle(current, item.id))}>{item.name}</RecordCheck>)}</div>
            </> : null}
            <Button className="mt-4" tone="primary" loading={busy} disabled={!title.trim()} onClick={() => {
              {
                const ids = new Set(selectedCases);
                suites.filter((item) => selectedSuites.includes(item.id)).forEach((item) => item.case_ids.forEach((id) => ids.add(id)));
                revisions.filter((item) => selectedRevisions.includes(item.id)).forEach((item) => (item.case_ids || []).forEach((id) => ids.add(id)));
                cases.forEach((item) => {
                  if (item.test_collection_id && selectedCollections.includes(item.test_collection_id)) ids.add(item.id);
                  if (item.case_kind === 'general' && item.case_collection_id && selectedCollections.includes(item.case_collection_id)) ids.add(item.id);
                  if (selectedCollections.some((value) => value.startsWith('api:')) && (item.source_endpoint_id || item.steps?.some((step) => selectedCollections.includes(`api:${project?.endpoints?.find((endpoint) => endpoint.id === step.endpoint_id)?.collection_id}`)))) {
                    const endpoint = project?.endpoints?.find((entry) => entry.id === item.source_endpoint_id);
                    const flowEndpoint = item.steps?.some((step) => project?.endpoints?.some((entry) => entry.id === step.endpoint_id && selectedCollections.includes(`api:${entry.collection_id}`)));
                    if ((endpoint && selectedCollections.includes(`api:${endpoint.collection_id}`)) || flowEndpoint) ids.add(item.id);
                  }
                });
                void save({ name: title, description, status: 'Draft', requirement_ids: selectedRequirements, case_ids: [...ids], results: [] });
              }
            }}>Create plan</Button>
          </Card>
          <section className="space-y-2">
            {records.map((record) => <Card key={record.id} className="flex flex-wrap items-start gap-3 p-4">
              <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h3 className="text-body font-bold text-text">{record.name || record.title}</h3><Badge tone={record.status === 'Resolved' || record.status === 'Closed' ? 'ok' : 'neutral'}>{record.status || 'Draft'}</Badge></div><p className="mt-1 whitespace-pre-wrap text-caption leading-5 text-text-dim">{record.description || 'N/A'}</p><p className="mt-2 text-micro text-text-mute">{mode === 'plans' ? `${(record.case_ids || []).length} planned cases · ${(record.requirement_ids || []).length} requirements` : `${(record.case_ids || []).length} linked cases`}</p></div>
              {mode === 'plans' ? <Link href={`/workspace/test-cases?test_plan=${encodeURIComponent(record.id)}`} className="inline-flex h-7 items-center rounded-md border border-accent-fill bg-accent-fill px-2 text-caption font-semibold text-on-accent hover:bg-accent-fill-hover">Open plan cases</Link> : null}
              <Button small tone="danger" icon="trash" onClick={() => setPendingDelete(record)}>Delete</Button>
            </Card>)}
            {records.length === 0 ? <Card className="p-8"><EmptyState title="No test plans yet" body="Create a plan, then start a run from its planned cases." /></Card> : null}
          </section>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        {...(pendingDelete ? deleteMessage(pendingDelete) : { title: '', subject: '', removes: [], keeps: [], confirmLabel: '' })}
        onConfirm={remove}
        onClose={() => setPendingDelete(null)}
      />
    </PageShell>
  );
}
