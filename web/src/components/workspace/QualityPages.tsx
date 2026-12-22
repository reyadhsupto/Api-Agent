'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import { Badge, Button, Card, Checkbox, EmptyState, Input, Textarea } from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import { fetchCaseStatuses } from '@/lib/testcases';
import { showToast } from '@/components/ui/toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { requirementDeleteMessage, type DeleteMessage } from '@/lib/deleteMessages';
import type { TestCase } from '@/types/api';

type WorkspaceRecord = Record<string, any> & { id: string; created_at?: string; updated_at?: string };

function RecordCheck({ checked, onChange, children }: { checked: boolean; onChange: () => void; children: React.ReactNode }) {
  return <label className="flex cursor-pointer items-center gap-2 text-caption text-text-dim"><Checkbox checked={checked} onChange={onChange} /><span>{children}</span></label>;
}

/** Requirements Traceability Matrix: requirements, their linked cases, and latest outcomes. */
export default function QualityPages() {
  const { project, isLoading, isLoadingProject, isLoadingTestCases, refreshProject } = useProject();
  const projectId = project?.id || '';
  const [requirements, setRequirements] = useState<WorkspaceRecord[]>([]);
  const [cases, setCases] = useState<TestCase[]>([]);
  const [busy, setBusy] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [executionStatuses, setExecutionStatuses] = useState<Record<string, string>>({});
  const [requirementKey, setRequirementKey] = useState('');
  const [expandedRequirement, setExpandedRequirement] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<WorkspaceRecord | null>(null);

  const recordType = 'requirements';
  const heading = 'Requirements Traceability Matrix';

  const load = useCallback(async () => {
    if (!projectId) return;
    const reqs = await api.get<WorkspaceRecord[]>(`/api/v1/projects/${projectId}/workspace-records/${recordType}`);
    setRequirements(reqs);
    setCases((project?.test_cases || []).filter((item) => !item.superseded_by_activity_id));
  }, [projectId, project?.test_cases]);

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
      setExecutionStatuses({});
      return;
    }
    fetchCaseStatuses(projectId)
      .then(setExecutionStatuses)
      .catch(() => setExecutionStatuses({}));
  }, [projectId]);

  const toggle = (values: string[], value: string) => values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
  const caseIndex = useMemo(() => new Map(cases.map((item) => [item.id, item])), [cases]);
  const latestExecution = useMemo(() => new Map(Object.entries(executionStatuses)), [executionStatuses]);

  async function save(payload: Record<string, unknown>) {
    setBusy(true);
    try {
      await api.post(`/api/v1/projects/${projectId}/workspace-records/${recordType}`, payload);
      setTitle(''); setDescription('');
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
    return requirementDeleteMessage(record);
  }

  /** Delete the record awaiting confirmation; a failure is shown in the dialog. */
  async function remove(): Promise<void> {
    const record = pendingDelete;
    if (!record) return;
    await api.delete(`/api/v1/projects/${projectId}/workspace-records/${recordType}/${record.id}`);
    setPendingDelete(null);
    showToast('Requirement deleted.', 'success');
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
      <PageHeader title={heading} description="Define requirements and link them to cases. Coverage is shown separately from execution results." />
      {isLoading || isLoadingProject || isLoadingTestCases || initialLoading ? (
        <PageLoadingSkeleton layout="table" />
      ) : !project ? (
        <EmptyState title="No project selected" body="Select a project in the sidebar to manage this workspace." />
      ) : (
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
