'use client';

import { useRouter } from 'next/navigation';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { modKey, useIsMac } from '@/components/api-workspace/useLayoutPrefs';
import AddCasesDrawer from '@/components/collections/AddCasesDrawer';
import MasterDetail from '@/components/collections/MasterDetail';
import RecordList, { focusRecordSearch, type RecordListItem } from '@/components/collections/RecordList';
import { readSelectedId, useUnsavedGuard, writeSelectedId } from '@/components/collections/useUnsavedGuard';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PlanDetail from '@/components/plans/PlanDetail';
import {
  PLAN_STATUSES, PLAN_STATUS_TONE, formatPlanDate, planChanged, planStatus, toDraft, type PlanDraft,
} from '@/components/plans/planModel';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { Badge, Button, EmptyState, Segmented } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import { planDeleteMessage } from '@/lib/deleteMessages';
import type { RunRecord } from '@/lib/executionRuns';
import { formatCount } from '@/lib/format';
import { fetchCaseStatuses } from '@/lib/testcases';
import type { ProjectRequirement, TestPlan } from '@/types/api';

const NEW_ID = '__new__';

/** Pick a copy name that no other plan uses. */
function copyName(name: string, plans: TestPlan[]): string {
  const taken = new Set(plans.map((plan) => String(plan.name || '').toLowerCase()));
  let candidate = name + ' copy';
  for (let index = 2; taken.has(candidate.toLowerCase()); index += 1) candidate = `${name} copy ${index}`;
  return candidate;
}

/**
 * Test Plans: a list of plans beside the selected plan, edited in place.
 *
 * @returns Test Plans page.
 */
export default function TestPlansPage() {
  const router = useRouter();
  const mod = modKey(useIsMac());
  const { project, isLoading, isLoadingProject, isLoadingTestCases } = useProject();
  const projectId = project?.id || '';
  const base = `/api/v1/projects/${projectId}/workspace-records`;
  const [plans, setPlans] = useState<TestPlan[]>([]);
  const [requirements, setRequirements] = useState<ProjectRequirement[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [tab, setTab] = useState('overview');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<TestPlan | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const saved = plans.find((plan) => plan.id === selectedId);
  const dirty = planChanged(draft, saved);
  const { guard, dialog } = useUnsavedGuard(dirty);
  const caseById = useMemo(() => new Map((project?.test_cases || []).map((item) => [item.id, item])), [project?.test_cases]);

  useEffect(() => {
    if (!projectId || isLoading || isLoadingProject || isLoadingTestCases) return;
    let live = true;
    setLoading(true);
    Promise.all([
      api.get<TestPlan[]>(`/api/v1/projects/${projectId}/workspace-records/test-plans`),
      api.get<ProjectRequirement[]>(`/api/v1/projects/${projectId}/workspace-records/requirements`).catch(() => []),
      api.get<RunRecord[]>(`/api/v1/projects/${projectId}/test-execution-runs`).catch(() => []),
      fetchCaseStatuses(projectId).catch(() => ({})),
    ])
      .then(([planRows, reqRows, runRows, latest]) => {
        if (!live) return;
        const list = Array.isArray(planRows) ? planRows : [];
        setPlans(list);
        setRequirements(Array.isArray(reqRows) ? reqRows : []);
        setRuns(Array.isArray(runRows) ? runRows : []);
        setStatuses(latest);
        const wanted = readSelectedId();
        const first = list.find((row) => row.id === wanted) || list[0];
        setSelectedId(first?.id || null);
        setDraft(first ? toDraft(first) : null);
      })
      .catch((caught) => showToast(caught instanceof Error ? caught.message : 'Could not load test plans', 'error'))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, isLoading, isLoadingProject, isLoadingTestCases]);

  /** Open a saved plan, or nothing. */
  function open(id: string | null, rows: TestPlan[] = plans) {
    const plan = rows.find((row) => row.id === id);
    setSelectedId(plan?.id || null);
    setDraft(plan ? toDraft(plan) : null);
    writeSelectedId(plan?.id || null);
    setListOpen(false);
  }

  /** Start a new, unsaved plan and focus its name. */
  function startNew() {
    guard(() => {
      setSelectedId(NEW_ID);
      setDraft(toDraft());
      setTab('overview');
      writeSelectedId(null);
      setListOpen(false);
      requestAnimationFrame(() => nameRef.current?.focus());
    });
  }

  /** Save the draft, keeping every stored field the editor does not show. */
  async function save() {
    if (!draft || !projectId || saving || !draft.name.trim()) return;
    setSaving(true);
    try {
      const body = { ...(saved || { results: [] }), ...draft, name: draft.name.trim() };
      if (!draft.id) delete (body as Record<string, unknown>).id;
      const result = await api.post<TestPlan>(`${base}/test-plans`, body);
      const rows = [result, ...plans.filter((plan) => plan.id !== result.id)];
      setPlans(rows);
      open(result.id, rows);
      showToast(draft.id ? `Saved "${result.name}".` : `Created "${result.name}".`, 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not save the plan', 'error');
    } finally {
      setSaving(false);
    }
  }

  /** Copy the saved plan as a new Draft plan and open it. */
  async function duplicate(plan: TestPlan) {
    try {
      const copy = { ...toDraft(plan), id: undefined, name: copyName(String(plan.name || 'Plan'), plans), status: 'Draft', results: [] };
      delete (copy as Record<string, unknown>).id;
      const created = await api.post<TestPlan>(`${base}/test-plans`, copy);
      const rows = [created, ...plans];
      setPlans(rows);
      open(created.id, rows);
      showToast(`Created "${created.name}".`, 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not copy the plan', 'error');
    }
  }

  /** Delete the plan awaiting confirmation and open the next one. */
  async function confirmDelete(): Promise<void> {
    const plan = pendingDelete;
    if (!plan) return;
    await api.delete(`${base}/test-plans/${plan.id}`);
    setPendingDelete(null);
    const rows = plans.filter((row) => row.id !== plan.id);
    setPlans(rows);
    if (selectedId === plan.id) open(rows[0]?.id || null, rows);
    showToast('Test plan deleted.', 'success');
  }

  const saveRef = useRef(save);
  const newRef = useRef(startNew);
  useEffect(() => {
    saveRef.current = save;
    newRef.current = startNew;
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'));
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveRef.current();
        return;
      }
      if (typing || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (event.key === '/') {
        event.preventDefault();
        focusRecordSearch();
      }
      if (event.altKey && event.code === 'KeyN') {
        event.preventDefault();
        newRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!project && !isLoading && !isLoadingProject) {
    return (
      <PageShell>
        <PageHeader title="Test Plans" description="Release scope, requirements, and planned cases." />
        <EmptyState title="No project selected" body="Select a project to manage test plans." />
      </PageShell>
    );
  }

  const needle = search.trim().toLowerCase();
  const statusCounts = Object.fromEntries(PLAN_STATUSES.map((status) => [status, plans.filter((plan) => planStatus(plan.status) === status).length]));
  const items: RecordListItem[] = [
    ...(selectedId === NEW_ID && draft ? [{
      id: NEW_ID,
      name: draft.name.trim() || 'Untitled plan',
      meta: formatCount(draft.case_ids.length, 'case') + ' · not saved',
      draft: true,
      aside: <Badge tone="neutral">Draft</Badge>,
    }] : []),
    ...plans
      .filter((plan) => statusFilter === 'all' || planStatus(plan.status) === statusFilter)
      .filter((plan) => !needle || String(plan.name || '').toLowerCase().includes(needle) || String(plan.environment || '').toLowerCase().includes(needle))
      .map((plan) => {
        const current = plan.id === selectedId && draft ? draft : toDraft(plan);
        const status = current.status;
        return {
          id: plan.id,
          name: current.name.trim() || String(plan.name || 'Untitled plan'),
          meta: [formatCount(current.case_ids.length, 'case'), current.target_date ? formatPlanDate(current.target_date) : current.environment]
            .filter(Boolean).join(' · '),
          aside: <Badge tone={PLAN_STATUS_TONE[status]}>{status}</Badge>,
          dirty: plan.id === selectedId && dirty,
        };
      }),
  ];

  const list = (
    <RecordList
      title="Plans"
      count={plans.length}
      createLabel="New plan (Alt+N)"
      onCreate={startNew}
      search={search}
      onSearch={setSearch}
      searchPlaceholder="Search plans"
      filters={plans.length ? (
        <Segmented
          label="Filter plans by status"
          value={statusFilter}
          onChange={setStatusFilter}
          items={[{ id: 'all', label: 'All' }, ...PLAN_STATUSES.map((status) => ({ id: status, label: status, ariaLabel: `${status}, ${statusCounts[status]}` }))]}
          className="w-full"
        />
      ) : null}
      items={items}
      selectedId={selectedId}
      onSelect={(id) => {
        if (id === selectedId) { setListOpen(false); return; }
        guard(() => open(id));
      }}
      loading={loading || isLoading || isLoadingProject || isLoadingTestCases}
      empty={plans.length ? 'No plans match.' : 'No plans yet.'}
    />
  );

  const planRuns = draft?.id ? runs.filter((run) => run.plan_id === draft.id) : [];
  const detail = draft ? (
    <PlanDetail
      draft={draft}
      updatedAt={saved?.updated_at ? String(saved.updated_at) : undefined}
      dirty={dirty}
      saving={saving}
      tab={tab}
      onTabChange={setTab}
      caseById={caseById}
      statuses={statuses}
      requirements={requirements}
      runs={planRuns}
      nameRef={nameRef}
      saveShortcut={mod}
      onChange={(patch) => setDraft((current) => (current ? { ...current, ...patch } : current))}
      onSave={() => void save()}
      onDiscard={() => (saved ? open(saved.id) : open(plans[0]?.id || null))}
      onAddCases={() => setAdding(true)}
      onStartRun={() => draft.id && router.push('/workspace/runs?new=1&plan=' + encodeURIComponent(draft.id))}
      menuItems={saved ? [
        { label: 'Open plan cases in Test Cases', icon: 'external', onSelect: () => guard(() => router.push('/workspace/test-cases?test_plan=' + encodeURIComponent(saved.id))) },
        { label: 'Duplicate', icon: 'copy', onSelect: () => guard(() => void duplicate(saved)) },
        { label: 'Delete plan…', icon: 'trash', danger: true, onSelect: () => setPendingDelete(saved) },
      ] : []}
    />
  ) : (
    <div className="aa-scroll flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
      {loading ? null : (
        <div className="w-full max-w-lg">
          <EmptyState
            icon="clipboard"
            title="Plan your first release"
            body="A test plan records the scope, environment, target date and exit criteria for a release, the requirements it verifies, and the cases to run."
            action={<Button tone="primary" icon="plus" onClick={startNew}>New plan</Button>}
          />
        </div>
      )}
    </div>
  );

  return (
    <>
      <MasterDetail
        storageKey="aa-plans-list-width"
        listLabel="Plans"
        list={list}
        detail={detail}
        listOpen={listOpen}
        onListOpenChange={setListOpen}
        currentLabel={draft?.name}
      />
      <AddCasesDrawer
        open={adding}
        project={project}
        existing={draft?.case_ids || []}
        targetLabel="plan"
        onClose={() => setAdding(false)}
        onAdd={(ids) => {
          setDraft((current) => (current ? { ...current, case_ids: [...current.case_ids, ...ids.filter((id) => !current.case_ids.includes(id))] } : current));
          setAdding(false);
          setTab('cases');
          showToast(`Added ${formatCount(ids.length, 'case')}. Save to keep them.`, 'success');
        }}
      />
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        {...(pendingDelete ? planDeleteMessage(pendingDelete) : { title: '', subject: '', removes: [], keeps: [], confirmLabel: '' })}
        onConfirm={confirmDelete}
        onClose={() => setPendingDelete(null)}
      />
      {dialog}
    </>
  );
}
