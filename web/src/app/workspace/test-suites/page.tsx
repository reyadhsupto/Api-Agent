'use client';

import { useRouter } from 'next/navigation';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { modKey, useIsMac } from '@/components/api-workspace/useLayoutPrefs';
import AddCasesDrawer from '@/components/collections/AddCasesDrawer';
import MasterDetail from '@/components/collections/MasterDetail';
import RecordList, { focusRecordSearch, type RecordListItem } from '@/components/collections/RecordList';
import { readSelectedId, useUnsavedGuard, writeSelectedId } from '@/components/collections/useUnsavedGuard';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import SuiteDetail, { type SuiteDraft } from '@/components/suites/SuiteDetail';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { Button, EmptyState } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { suiteDeleteMessage } from '@/lib/deleteMessages';
import { formatCount, relativeTime } from '@/lib/format';
import { createRun, deleteRun, listRuns, updateRun } from '@/lib/runs';
import { fetchCaseStatuses } from '@/lib/testcases';
import type { TestRun } from '@/types/api';

const NEW_ID = '__new__';

/** Whether a draft differs from the saved suite it came from. */
function isDirty(draft: SuiteDraft | null, saved: TestRun | undefined): boolean {
  if (!draft) return false;
  if (!saved) return true;
  return draft.name !== saved.name || draft.caseIds.join('\n') !== (saved.case_ids || []).join('\n');
}

/** Pick a copy name that no other suite uses. */
function copyName(name: string, suites: TestRun[]): string {
  const taken = new Set(suites.map((suite) => suite.name.toLowerCase()));
  let candidate = name + ' copy';
  for (let index = 2; taken.has(candidate.toLowerCase()); index += 1) candidate = `${name} copy ${index}`;
  return candidate;
}

/**
 * Test Suites: a list of suites beside the selected suite, edited in place.
 *
 * @returns Test Suites page.
 */
export default function TestSuitesPage() {
  const router = useRouter();
  const mod = modKey(useIsMac());
  const { project, isLoading, isLoadingProject, isLoadingTestCases, refreshProject } = useProject();
  const projectId = project?.id || '';
  const [suites, setSuites] = useState<TestRun[]>([]);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SuiteDraft | null>(null);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<TestRun | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const saved = suites.find((suite) => suite.id === selectedId);
  const dirty = isDirty(draft, saved);
  const { guard, dialog } = useUnsavedGuard(dirty);
  const caseById = useMemo(() => new Map((project?.test_cases || []).map((item) => [item.id, item])), [project?.test_cases]);

  useEffect(() => {
    if (!projectId || isLoading || isLoadingProject || isLoadingTestCases) return;
    let live = true;
    setLoading(true);
    Promise.all([listRuns(projectId), fetchCaseStatuses(projectId).catch(() => ({}))])
      .then(([rows, latest]) => {
        if (!live) return;
        setSuites(rows);
        setStatuses(latest);
        const wanted = readSelectedId();
        const first = rows.find((row) => row.id === wanted) || rows[0];
        setSelectedId(first?.id || null);
        setDraft(first ? { id: first.id, name: first.name, caseIds: [...(first.case_ids || [])] } : null);
      })
      .catch((caught) => showToast(caught instanceof Error ? caught.message : 'Could not load suites', 'error'))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, isLoading, isLoadingProject, isLoadingTestCases]);

  /** Open a saved suite, or nothing. */
  function open(id: string | null, rows: TestRun[] = suites) {
    const suite = rows.find((row) => row.id === id);
    setSelectedId(suite?.id || null);
    setDraft(suite ? { id: suite.id, name: suite.name, caseIds: [...(suite.case_ids || [])] } : null);
    writeSelectedId(suite?.id || null);
    setListOpen(false);
  }

  /** Start a new, unsaved suite and focus its name. */
  function startNew() {
    guard(() => {
      setSelectedId(NEW_ID);
      setDraft({ name: '', caseIds: [] });
      writeSelectedId(null);
      setListOpen(false);
      requestAnimationFrame(() => nameRef.current?.focus());
    });
  }

  /** Save the draft as a new suite or over the saved one. */
  async function save() {
    if (!draft || !projectId || saving || !draft.name.trim() || !draft.caseIds.length) return;
    setSaving(true);
    try {
      const result = draft.id
        ? await updateRun(projectId, draft.id, draft.name, draft.caseIds)
        : await createRun(projectId, draft.name, draft.caseIds);
      const rows = await listRuns(projectId);
      setSuites(rows);
      open(result.id, rows);
      showToast(draft.id ? `Saved "${result.name}".` : `Created "${result.name}" with ${formatCount(result.case_ids.length, 'case')}.`, 'success');
      void refreshProject();
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not save the suite', 'error');
    } finally {
      setSaving(false);
    }
  }

  /** Copy the saved suite under a new name and open the copy. */
  async function duplicate(suite: TestRun) {
    try {
      const created = await createRun(projectId, copyName(suite.name, suites), suite.case_ids || []);
      const rows = await listRuns(projectId);
      setSuites(rows);
      open(created.id, rows);
      showToast(`Created "${created.name}".`, 'success');
      void refreshProject();
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not copy the suite', 'error');
    }
  }

  /** Delete the suite awaiting confirmation and open the next one. */
  async function confirmDelete(): Promise<void> {
    const suite = pendingDelete;
    if (!suite) return;
    await deleteRun(projectId, suite.id);
    setPendingDelete(null);
    const rows = suites.filter((row) => row.id !== suite.id);
    setSuites(rows);
    if (selectedId === suite.id) open(rows[0]?.id || null, rows);
    showToast('Test suite deleted.', 'success');
    void refreshProject();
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
        <PageHeader title="Test Suites" description="Ordered, reusable sets of saved test cases." />
        <EmptyState title="No project selected" body="Select a project to build test suites." />
      </PageShell>
    );
  }

  const needle = search.trim().toLowerCase();
  const items: RecordListItem[] = [
    ...(selectedId === NEW_ID && draft ? [{
      id: NEW_ID,
      name: draft.name.trim() || 'Untitled suite',
      meta: formatCount(draft.caseIds.length, 'case') + ' · not saved',
      draft: true,
    }] : []),
    ...suites
      .filter((suite) => !needle || suite.name.toLowerCase().includes(needle))
      .map((suite) => ({
        id: suite.id,
        name: suite.id === selectedId && draft ? draft.name.trim() || suite.name : suite.name,
        meta: formatCount((suite.id === selectedId && draft ? draft.caseIds : suite.case_ids || []).length, 'case')
          + (suite.updated_at ? ' · ' + relativeTime(String(suite.updated_at)) : ''),
        dirty: suite.id === selectedId && dirty,
      })),
  ];

  const list = (
    <RecordList
      title="Suites"
      count={suites.length}
      createLabel={'New suite (Alt+N)'}
      onCreate={startNew}
      search={search}
      onSearch={setSearch}
      searchPlaceholder="Search suites"
      items={items}
      selectedId={selectedId}
      onSelect={(id) => {
        if (id === selectedId) { setListOpen(false); return; }
        guard(() => open(id));
      }}
      loading={loading || isLoading || isLoadingProject || isLoadingTestCases}
      empty={suites.length ? 'No suites match.' : 'No suites yet.'}
    />
  );

  const detail = draft ? (
    <SuiteDetail
      draft={draft}
      updatedAt={saved?.updated_at ? String(saved.updated_at) : undefined}
      dirty={dirty}
      saving={saving}
      caseById={caseById}
      statuses={statuses}
      nameRef={nameRef}
      saveShortcut={mod}
      onChange={(patch) => setDraft((current) => (current ? { ...current, ...patch } : current))}
      onSave={() => void save()}
      onDiscard={() => (saved ? open(saved.id) : open(suites[0]?.id || null))}
      onAddCases={() => setAdding(true)}
      onStartRun={() => draft.id && router.push('/workspace/runs?new=1&suite=' + encodeURIComponent(draft.id))}
      menuItems={saved ? [
        { label: 'Duplicate', icon: 'copy', onSelect: () => guard(() => void duplicate(saved)) },
        { label: 'Delete suite…', icon: 'trash', danger: true, onSelect: () => setPendingDelete(saved) },
      ] : []}
    />
  ) : (
    <div className="aa-scroll flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
      {loading ? null : (
        <div className="w-full max-w-lg">
          <EmptyState
            icon="layers"
            title="Build your first suite"
            body="A suite is an ordered, reusable set of saved test cases. Start runs from it, or include it in a test plan."
            action={<Button tone="primary" icon="plus" onClick={startNew}>New suite</Button>}
          />
        </div>
      )}
    </div>
  );

  return (
    <>
      <MasterDetail
        storageKey="aa-suites-list-width"
        listLabel="Suites"
        list={list}
        detail={detail}
        listOpen={listOpen}
        onListOpenChange={setListOpen}
        currentLabel={draft?.name}
      />
      <AddCasesDrawer
        open={adding}
        project={project}
        existing={draft?.caseIds || []}
        targetLabel="suite"
        onClose={() => setAdding(false)}
        onAdd={(ids) => {
          setDraft((current) => (current ? { ...current, caseIds: [...current.caseIds, ...ids.filter((id) => !current.caseIds.includes(id))] } : current));
          setAdding(false);
          showToast(`Added ${formatCount(ids.length, 'case')}. Save to keep them.`, 'success');
        }}
      />
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        {...(pendingDelete ? suiteDeleteMessage(pendingDelete) : { title: '', subject: '', removes: [], keeps: [], confirmLabel: '' })}
        onConfirm={confirmDelete}
        onClose={() => setPendingDelete(null)}
      />
      {dialog}
    </>
  );
}
