'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';

import { modKey, useIsMac } from '@/components/api-workspace/useLayoutPrefs';
import AddCasesDrawer from '@/components/collections/AddCasesDrawer';
import { readSelectedId, useUnsavedGuard, writeSelectedId } from '@/components/collections/useUnsavedGuard';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import RequirementPanel from '@/components/rtm/RequirementPanel';
import RequirementsMatrix from '@/components/rtm/RequirementsMatrix';
import {
  buildRows, requirementChanged, requirementLabel, summarize, toRequirementDraft, visibleRows,
  type RequirementDraft, type RtmFilter, type RtmSort,
} from '@/components/rtm/rtmModel';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Icon from '@/components/ui/Icon';
import { Button, EmptyState, Input, Segmented } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import { requirementDeleteMessage } from '@/lib/deleteMessages';
import { formatCount } from '@/lib/format';
import { fetchCaseStatuses } from '@/lib/testcases';
import type { ProjectRequirement, TestPlan } from '@/types/api';

const FILTERS: RtmFilter[] = ['all', 'uncovered', 'failing', 'notrun'];
const FILTER_LABEL: Record<RtmFilter, string> = { all: 'All', uncovered: 'Uncovered', failing: 'Failing', notrun: 'Not run' };

/** Read the matrix filter from `?filter=`. */
function readFilter(): RtmFilter {
  const value = new URLSearchParams(window.location.search).get('filter');
  return FILTERS.includes(value as RtmFilter) ? (value as RtmFilter) : 'all';
}

/** Keep the matrix filter in `?filter=`, leaving it out for All. */
function writeFilter(filter: RtmFilter): void {
  const url = new URL(window.location.href);
  if (filter === 'all') url.searchParams.delete('filter');
  else url.searchParams.set('filter', filter);
  window.history.replaceState(window.history.state, '', url.pathname + url.search);
}

/**
 * Traceability: the requirements matrix with coverage and latest results, and
 * a side panel to edit a requirement and its linked cases.
 *
 * @returns Traceability page.
 */
export default function TraceabilityPage() {
  const mod = modKey(useIsMac());
  const { project, isLoading, isLoadingProject, isLoadingTestCases } = useProject();
  const projectId = project?.id || '';
  const base = `/api/v1/projects/${projectId}/workspace-records`;
  const [requirements, setRequirements] = useState<ProjectRequirement[]>([]);
  const [plans, setPlans] = useState<TestPlan[]>([]);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<RtmFilter>('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<RtmSort>('key');
  const [descending, setDescending] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RequirementDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ProjectRequirement | null>(null);

  const saved = requirements.find((item) => item.id === selectedId);
  const dirty = requirementChanged(draft, saved);
  const { guard, dialog } = useUnsavedGuard(dirty);
  const activeCases = useMemo(() => (project?.test_cases || []).filter((item) => !item.superseded_by_activity_id), [project?.test_cases]);
  const caseById = useMemo(() => new Map(activeCases.map((item) => [item.id, item])), [activeCases]);
  const caseIds = useMemo(() => new Set(caseById.keys()), [caseById]);
  const rows = useMemo(() => buildRows(requirements, caseIds, statuses, plans), [requirements, caseIds, statuses, plans]);
  const totals = useMemo(() => summarize(rows), [rows]);
  const shown = useMemo(() => visibleRows(rows, filter, search, sort, descending), [rows, filter, search, sort, descending]);
  const planNames = useMemo(
    () => plans.filter((plan) => selectedId && (plan.requirement_ids || []).includes(selectedId)).map((plan) => plan.name),
    [plans, selectedId],
  );

  useEffect(() => {
    setFilter(readFilter());
  }, []);

  useEffect(() => {
    if (!projectId || isLoading || isLoadingProject || isLoadingTestCases) return;
    let live = true;
    setLoading(true);
    Promise.all([
      api.get<ProjectRequirement[]>(`/api/v1/projects/${projectId}/workspace-records/requirements`),
      api.get<TestPlan[]>(`/api/v1/projects/${projectId}/workspace-records/test-plans`).catch(() => []),
      fetchCaseStatuses(projectId).catch(() => ({})),
    ])
      .then(([reqRows, planRows, latest]) => {
        if (!live) return;
        const list = Array.isArray(reqRows) ? reqRows : [];
        setRequirements(list);
        setPlans(Array.isArray(planRows) ? planRows : []);
        setStatuses(latest);
        const wanted = list.find((row) => row.id === readSelectedId());
        setSelectedId(wanted?.id || null);
        setDraft(wanted ? toRequirementDraft(wanted) : null);
      })
      .catch((caught) => showToast(caught instanceof Error ? caught.message : 'Could not load requirements', 'error'))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, isLoading, isLoadingProject, isLoadingTestCases]);

  /** Open a requirement in the side panel, asking first if edits would be lost. */
  function open(id: string) {
    if (id === selectedId && draft) return;
    guard(() => {
      const requirement = requirements.find((item) => item.id === id);
      setSelectedId(requirement?.id || null);
      setDraft(requirement ? toRequirementDraft(requirement) : null);
      writeSelectedId(requirement?.id || null);
    });
  }

  /** Close the side panel and return focus to the row it came from. */
  function close() {
    guard(() => {
      const previous = selectedId;
      setSelectedId(null);
      setDraft(null);
      writeSelectedId(null);
      if (previous) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-req-row="${CSS.escape(previous)}"]`)?.focus());
    });
  }

  /** Start a new requirement in the side panel. */
  function startNew() {
    guard(() => {
      setSelectedId(null);
      setDraft(toRequirementDraft());
      writeSelectedId(null);
    });
  }

  /** Change the sort column, or flip the direction of the current one. */
  function changeSort(column: RtmSort) {
    if (column === sort) setDescending((value) => !value);
    else { setSort(column); setDescending(false); }
  }

  /** Save the draft as one upsert, keeping fields the panel does not show. */
  async function save() {
    if (!draft || !projectId || saving || !draft.title.trim()) return;
    if (draft.id && !dirty) return;
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        ...(saved || {}), ...draft, key: draft.key.trim(), title: draft.title.trim(), description: draft.description.trim(),
      };
      if (!draft.id) delete body.id;
      const result = await api.post<ProjectRequirement>(`${base}/requirements`, body);
      setRequirements((current) => (current.some((item) => item.id === result.id)
        ? current.map((item) => (item.id === result.id ? result : item))
        : [...current, result]));
      setSelectedId(result.id);
      setDraft(toRequirementDraft(result));
      writeSelectedId(result.id);
      showToast(draft.id ? `Saved ${requirementLabel(result)}.` : `Created ${requirementLabel(result)}.`, 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not save the requirement', 'error');
    } finally {
      setSaving(false);
    }
  }

  /** Delete the requirement awaiting confirmation; a failure shows in the dialog. */
  async function confirmDelete(): Promise<void> {
    const requirement = pendingDelete;
    if (!requirement) return;
    await api.delete(`${base}/requirements/${requirement.id}`);
    setPendingDelete(null);
    setRequirements((current) => current.filter((item) => item.id !== requirement.id));
    if (selectedId === requirement.id) {
      setSelectedId(null);
      setDraft(null);
      writeSelectedId(null);
    }
    showToast('Requirement deleted.', 'success');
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
        document.querySelector<HTMLInputElement>('[data-rtm-search]')?.focus();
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
        <PageHeader title="Traceability" description="Requirements, their linked cases, and latest results." />
        <EmptyState title="No project selected" body="Select a project to manage requirements." />
      </PageShell>
    );
  }

  const busy = loading || isLoading || isLoadingProject || isLoadingTestCases;
  const counts: Record<RtmFilter, number> = { all: totals.total, uncovered: totals.uncovered, failing: totals.failing, notrun: totals.notrun };

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-4">
        <h1 className="shrink-0 text-body font-bold text-text">Traceability</h1>
        {!busy && totals.total ? (
          <p className="min-w-0 truncate text-caption text-text-dim">
            <span className="font-semibold text-text">{totals.coverage}% covered</span>
            {' · '}{formatCount(totals.total, 'requirement')}
            {totals.uncovered ? <> · <span className="text-warn">{totals.uncovered} uncovered</span></> : null}
            {totals.failing ? <> · <span className="text-bad">{totals.failing} failing</span></> : null}
          </p>
        ) : null}
        <Button small tone="primary" icon="plus" className="ml-auto shrink-0" title="New requirement (Alt+N)" onClick={startNew}>Requirement</Button>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-2">
        <Segmented
          label="Filter requirements"
          value={filter}
          onChange={(value) => { setFilter(value as RtmFilter); writeFilter(value as RtmFilter); }}
          items={FILTERS.map((id) => ({ id, label: FILTER_LABEL[id], count: counts[id], tone: id === 'uncovered' ? 'warn' : id === 'failing' ? 'bad' : undefined }))}
        />
        <div className="relative ml-auto w-72 max-w-full">
          <Icon name="search" size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-mute" />
          <Input
            data-rtm-search=""
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && search) { event.preventDefault(); setSearch(''); }
              if (event.key === 'ArrowDown') { event.preventDefault(); document.querySelector<HTMLElement>('[data-req-row]')?.focus(); }
            }}
            placeholder="Search key, title, or details"
            aria-label="Search requirements"
            className="!h-8 pl-7 pr-7 text-caption"
          />
          <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-line px-1 font-mono text-micro text-text-mute">/</kbd>
        </div>
      </div>

      <div className="aa-scroll min-h-0 flex-1 overflow-auto bg-panel">
        <RequirementsMatrix
          rows={shown}
          loading={busy}
          selectedId={selectedId}
          sort={sort}
          descending={descending}
          onSort={changeSort}
          onOpen={open}
          empty={requirements.length ? (
            <EmptyState
              icon="filter"
              title="No requirements match"
              body="Change the filter or the search to see more requirements."
              action={<Button onClick={() => { setFilter('all'); writeFilter('all'); setSearch(''); }}>Show all</Button>}
            />
          ) : (
            <EmptyState
              icon="route"
              title="Add your first requirement"
              body="Requirements are covered when at least one test case is linked. Linked cases' latest results show beside each requirement, and plans and Release Sign-off read the coverage."
              action={<Button tone="primary" icon="plus" onClick={startNew}>Requirement</Button>}
            />
          )}
        />
      </div>

      <RequirementPanel
        open={Boolean(draft)}
        draft={draft}
        dirty={dirty}
        saving={saving}
        plans={planNames}
        caseById={caseById}
        statuses={statuses}
        saveShortcut={mod + '+S'}
        menuItems={saved ? [
          {
            label: 'Copy link',
            icon: 'copy',
            onSelect: () => {
              const url = new URL(window.location.href);
              url.searchParams.set('id', saved.id);
              void navigator.clipboard.writeText(url.toString()).then(() => showToast('Link copied.', 'success'));
            },
          },
          { label: 'Delete requirement…', icon: 'trash', danger: true, onSelect: () => setPendingDelete(saved) },
        ] : []}
        onChange={(patch) => setDraft((current) => (current ? { ...current, ...patch } : current))}
        onSave={() => void save()}
        onDiscard={() => setDraft(saved ? toRequirementDraft(saved) : null)}
        onClose={close}
        onAddCases={() => setAdding(true)}
      />
      <AddCasesDrawer
        open={adding}
        project={project}
        existing={draft?.case_ids || []}
        targetLabel="requirement"
        onClose={() => setAdding(false)}
        onAdd={(ids) => {
          setDraft((current) => (current ? { ...current, case_ids: [...current.case_ids, ...ids.filter((id) => !current.case_ids.includes(id))] } : current));
          setAdding(false);
          showToast(`Linked ${formatCount(ids.length, 'case')}. Save to keep them.`, 'success');
        }}
      />
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        {...(pendingDelete ? requirementDeleteMessage(pendingDelete) : { title: '', subject: '', removes: [], keeps: [], confirmLabel: '' })}
        onConfirm={confirmDelete}
        onClose={() => setPendingDelete(null)}
      />
      {dialog}
    </div>
  );
}
