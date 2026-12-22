'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';

import BugDetail from '@/components/bugs/BugDetail';
import BugFormDialog from '@/components/bugs/BugFormDialog';
import BugStatusDialog from '@/components/bugs/BugStatusDialog';
import type { PickerRun } from '@/components/bugs/CasePicker';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { Badge, Button, EmptyState, Input, Select, cx } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useSession } from '@/context/AuthContext';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import {
  BUG_PRIORITIES, BUG_SEVERITIES, STATUS_GROUPS, STATUSES_NEEDING_NOTE, bugLastActivity, bugStatusTone, commentOnBug,
  createBug, deleteBug, isBugClosed, listBugs, listMembers, priorityTone, severityTone, shortAge, updateBug,
  type Bug, type BugAction, type BugFields, type StatusGroupId,
} from '@/lib/bugs';
import { bugDeleteMessage } from '@/lib/deleteMessages';
import type { TestCase } from '@/types/api';

type GroupFilter = 'active' | 'all' | StatusGroupId;
type SortKey = 'newest' | 'updated' | 'severity' | 'priority';

const SEVERITY_RANK: Record<string, number> = { Blocker: 0, Critical: 1, Major: 2, Minor: 3 };
const PRIORITY_RANK: Record<string, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };

/** Read the bug ID from the page address, for deep links. */
function bugFromAddress(): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get('bug') || '';
}

/** Put the open bug in the page address without a navigation. */
function writeAddress(bugId: string) {
  const url = new URL(window.location.href);
  if (bugId) url.searchParams.set('bug', bugId); else url.searchParams.delete('bug');
  window.history.replaceState(window.history.state, '', url.toString());
}

/** A small coloured dot plus label, for severity and priority cells. */
function Level({ value, tone }: { value: string; tone: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-caption text-text-dim">
      <span className={cx('h-1.5 w-1.5 shrink-0 rounded-full', tone === 'bad' ? 'bg-bad' : tone === 'warn' ? 'bg-warn' : 'bg-text-mute')} />{value}
    </span>
  );
}

/**
 * Bug tracking: a filterable list of the project's bugs with a detail panel
 * for the QA lifecycle (Open, In Progress, Fixed, Ready for retest, Closed,
 * Reopened, Won't fix, Duplicate), assignment, linked cases, and comments.
 *
 * @returns Bugs page.
 */
export default function BugTracker() {
  const { project, isLoading, isLoadingProject, isLoadingTestCases } = useProject();
  const { identity } = useSession();
  const projectId = project?.id || '';
  const me = identity?.username || '';
  const [bugs, setBugs] = useState<Bug[]>([]);
  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<string[]>([]);
  const [runs, setRuns] = useState<PickerRun[]>([]);
  const [testCollections, setTestCollections] = useState<Array<{ id: string; name: string }>>([]);
  const [latestStatus, setLatestStatus] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState('');
  const [group, setGroup] = useState<GroupFilter>('active');
  const [mine, setMine] = useState(false);
  const [search, setSearch] = useState('');
  const [severity, setSeverity] = useState('');
  const [priority, setPriority] = useState('');
  const [assignee, setAssignee] = useState('');
  const [sort, setSort] = useState<SortKey>('newest');
  const [form, setForm] = useState<{ bug: Bug | null; linksOnly: boolean } | null>(null);
  const [pendingAction, setPendingAction] = useState<BugAction | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Bug | null>(null);

  const cases = useMemo(() => project?.test_cases || [], [project?.test_cases]);
  const caseById = useMemo(() => new Map<string, TestCase>(cases.map((item) => [item.id, item])), [cases]);

  const refresh = useCallback(async () => {
    if (!projectId) return;
    setBugs(await listBugs(projectId));
  }, [projectId]);

  useEffect(() => {
    if (!projectId || isLoading || isLoadingProject) return;
    let live = true;
    setLoading(true);
    void refresh().catch((caught) => showToast(caught instanceof Error ? caught.message : 'Could not load bugs', 'error'))
      .finally(() => { if (live) setLoading(false); });
    listMembers(projectId).then((items) => { if (live) setMembers(items.map((item) => item.username)); }).catch(() => undefined);
    api.get<PickerRun[]>(`/api/v1/projects/${projectId}/test-execution-runs`)
      .then((items) => { if (live) setRuns(Array.isArray(items) ? items.map((run) => ({ id: run.id, name: run.name, case_ids: run.case_ids })) : []); })
      .catch(() => undefined);
    api.get<Array<{ id: string; name: string }>>(`/api/v1/projects/${projectId}/workspace-records/test-case-collections`)
      .then((items) => { if (live) setTestCollections(Array.isArray(items) ? items : []); }).catch(() => undefined);
    api.get<{ executions: Array<Record<string, unknown>> }>(`/api/v1/projects/${projectId}/executions?limit=5000`)
      .then((result) => {
        if (!live) return;
        const latest: Record<string, string> = {};
        (Array.isArray(result.executions) ? result.executions : []).forEach((item) => {
          if (typeof item.test_case_id === 'string' && typeof item.status === 'string') latest[item.test_case_id] = item.status;
        });
        setLatestStatus(latest);
      }).catch(() => undefined);
    return () => { live = false; };
  }, [projectId, isLoading, isLoadingProject, refresh]);

  useEffect(() => { setSelectedId(bugFromAddress()); }, []);

  // A link to a closed bug opens it under All, so its row is visible beside the panel.
  const [linkChecked, setLinkChecked] = useState(false);
  useEffect(() => {
    if (linkChecked || !bugs.length) return;
    setLinkChecked(true);
    const linked = bugs.find((item) => item.id === bugFromAddress());
    if (linked && isBugClosed(linked.status)) setGroup('all');
  }, [bugs, linkChecked]);

  const people = useMemo(() => [...new Set([...members, me].filter(Boolean))].sort((a, b) => a.localeCompare(b)), [members, me]);
  const selected = bugs.find((item) => item.id === selectedId) || null;

  const counts = useMemo(() => {
    const byGroup: Record<string, number> = { active: 0, all: bugs.length };
    STATUS_GROUPS.forEach((item) => { byGroup[item.id] = 0; });
    bugs.forEach((bug) => {
      const found = STATUS_GROUPS.find((item) => (item.statuses as readonly string[]).includes(bug.status));
      if (found) byGroup[found.id] += 1;
      if (!isBugClosed(bug.status)) byGroup.active += 1;
    });
    return byGroup;
  }, [bugs]);
  const mineCount = bugs.filter((bug) => bug.assignee === me && !isBugClosed(bug.status)).length;

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const groupStatuses = STATUS_GROUPS.find((item) => item.id === group)?.statuses as readonly string[] | undefined;
    const list = bugs.filter((bug) => {
      if (group === 'active' && isBugClosed(bug.status)) return false;
      if (groupStatuses && !groupStatuses.includes(bug.status)) return false;
      if (mine && bug.assignee !== me) return false;
      if (severity && bug.severity !== severity) return false;
      if (priority && bug.priority !== priority) return false;
      if (assignee && (assignee === '__none__' ? bug.assignee : bug.assignee !== assignee)) return false;
      if (needle && !`${bug.key} ${bug.title} ${bug.description || ''} ${bug.environment || ''}`.toLowerCase().includes(needle)) return false;
      return true;
    });
    const newest = (a: Bug, b: Bug) => Number(b.number || 0) - Number(a.number || 0);
    return list.sort((a, b) => {
      if (sort === 'updated') return bugLastActivity(b).localeCompare(bugLastActivity(a));
      if (sort === 'severity') return (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || newest(a, b);
      if (sort === 'priority') return (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || newest(a, b);
      return newest(a, b);
    });
  }, [bugs, group, mine, me, severity, priority, assignee, search, sort]);

  const filtered = Boolean(search || severity || priority || assignee || mine);

  /** Open a bug in the panel, or close the panel. */
  function select(bugId: string) {
    setSelectedId(bugId);
    writeAddress(bugId);
  }

  /** Put a changed bug into the list. */
  function replace(bug: Bug) {
    setBugs((current) => (current.some((item) => item.id === bug.id) ? current.map((item) => (item.id === bug.id ? bug : item)) : [bug, ...current]));
  }

  /** Save the form: report a new bug, change fields, or change links. */
  async function submitForm(fields: BugFields) {
    if (!form) return;
    if (!form.bug) {
      const created = await createBug(projectId, fields);
      replace(created);
      select(created.id);
      showToast(`${created.key} reported.`, 'success');
    } else {
      const saved = await updateBug(projectId, form.bug.id, form.linksOnly ? { case_ids: fields.case_ids } : fields);
      replace(saved);
      showToast(form.linksOnly ? 'Linked cases saved.' : `${saved.key} saved.`, 'success');
    }
    setForm(null);
  }

  /** Apply a workflow step at once, or ask for a note when it needs one. */
  async function runAction(action: BugAction) {
    if (!selected) return;
    if (STATUSES_NEEDING_NOTE.includes(action.to)) {
      setPendingAction(action);
      return;
    }
    try {
      replace(await updateBug(projectId, selected.id, { status: action.to }));
      showToast(`${selected.key} is ${action.to}.`, 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not change the status', 'error');
    }
  }

  /** Finish a workflow step that needed a note. */
  async function submitAction(note: string, duplicateOf: string) {
    if (!selected || !pendingAction) return;
    const saved = await updateBug(projectId, selected.id, { status: pendingAction.to, note, ...(duplicateOf ? { duplicate_of: duplicateOf } : {}) });
    replace(saved);
    setPendingAction(null);
    showToast(`${saved.key} is ${saved.status}.`, 'success');
  }

  /** Change severity, priority, or assignee from the panel. */
  async function changeField(field: 'severity' | 'priority' | 'assignee', value: string) {
    if (!selected) return;
    try {
      replace(await updateBug(projectId, selected.id, { [field]: value } as Partial<BugFields>));
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not save the change', 'error');
    }
  }

  /** Add a comment to the open bug. */
  async function comment(text: string) {
    if (!selected) return;
    try {
      replace(await commentOnBug(projectId, selected.id, text));
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not add the comment', 'error');
      throw caught;
    }
  }

  /** Delete the bug awaiting confirmation. */
  async function confirmDelete() {
    if (!pendingDelete) return;
    await deleteBug(projectId, pendingDelete.id);
    setBugs((current) => current.filter((item) => item.id !== pendingDelete.id));
    if (selectedId === pendingDelete.id) select('');
    showToast(`${pendingDelete.key} deleted.`, 'success');
    setPendingDelete(null);
  }

  /** Clear the search and filters. */
  function clearFilters() {
    setSearch(''); setSeverity(''); setPriority(''); setAssignee(''); setMine(false);
  }

  if ((isLoading || isLoadingProject || isLoadingTestCases || loading) && !bugs.length) return <PageLoadingSkeleton />;
  if (!project) return <PageShell><EmptyState title="Choose a project" body="Bugs belong to a project. Pick one from the header." icon="bug" /></PageShell>;

  const chips: Array<{ id: GroupFilter; label: string }> = [
    { id: 'active', label: 'Active' },
    ...STATUS_GROUPS.map((item) => ({ id: item.id as GroupFilter, label: item.label })),
    { id: 'all', label: 'All' },
  ];
  const deleteMessage = pendingDelete ? bugDeleteMessage(pendingDelete) : null;
  const statusDescription = (status: string) => STATUS_GROUPS.find((item) => (item.statuses as readonly string[]).includes(status))?.label;

  return (
    <PageShell>
      <PageHeader
        title="Bug Reports"
        description="Track defects from report to retest: assign them, link the cases they break, and close them with a resolution."
        actions={<Button tone="primary" icon="plus" onClick={() => setForm({ bug: null, linksOnly: false })}>Report bug</Button>}
      />

      <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Status">
        {chips.map((chip) => (
          <button key={chip.id} type="button" aria-pressed={group === chip.id} onClick={() => setGroup(chip.id)}
            className={cx('inline-flex h-8 items-center gap-1.5 rounded-pill border px-3 text-caption font-semibold transition-colors',
              group === chip.id ? 'border-accent-fill bg-accent-fill text-on-accent' : 'border-line bg-panel text-text-dim hover:border-line-accent hover:text-text')}>
            {chip.label}<span className={cx('tabular-nums', group === chip.id ? 'opacity-85' : 'text-text-mute')}>{counts[chip.id] ?? 0}</span>
          </button>
        ))}
        {me ? (
          <button type="button" aria-pressed={mine} onClick={() => setMine((value) => !value)}
            className={cx('ml-auto inline-flex h-8 items-center gap-1.5 rounded-pill border px-3 text-caption font-semibold transition-colors',
              mine ? 'border-line-accent bg-accent-soft text-accent' : 'border-dashed border-line-strong text-text-dim hover:text-text')}>
            Assigned to me<span className="tabular-nums text-text-mute">{mineCount}</span>
          </button>
        ) : null}
      </div>

      <div className="mb-3 grid gap-2 sm:grid-cols-[minmax(12rem,1fr)_repeat(4,minmax(0,9.5rem))]">
        <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by key, title, environment" aria-label="Search bugs" />
        <Select value={severity} onChange={(event) => setSeverity(event.target.value)} aria-label="Severity"><option value="">Any severity</option>{BUG_SEVERITIES.map((item) => <option key={item}>{item}</option>)}</Select>
        <Select value={priority} onChange={(event) => setPriority(event.target.value)} aria-label="Priority"><option value="">Any priority</option>{BUG_PRIORITIES.map((item) => <option key={item}>{item}</option>)}</Select>
        <Select value={assignee} onChange={(event) => setAssignee(event.target.value)} aria-label="Assignee">
          <option value="">Anyone</option><option value="__none__">Unassigned</option>
          {[...new Set([...people, ...bugs.map((bug) => bug.assignee)].filter(Boolean))].map((item) => <option key={item} value={item}>{item}</option>)}
        </Select>
        <Select value={sort} onChange={(event) => setSort(event.target.value as SortKey)} aria-label="Sort">
          <option value="newest">Newest first</option><option value="updated">Recently updated</option><option value="severity">Severity</option><option value="priority">Priority</option>
        </Select>
      </div>

      <div className={cx('grid items-start gap-4', selected && 'xl:grid-cols-[minmax(0,1fr)_30rem]')}>
        <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-panel shadow-1">
          {shown.length ? (
            <table className="w-full table-fixed text-left">
              <thead className="border-b border-line bg-panel-alt text-micro font-semibold uppercase tracking-wide text-text-mute">
                <tr>
                  <th className="w-20 px-3 py-2">ID</th>
                  <th className="px-3 py-2">Title</th>
                  <th className="w-40 px-3 py-2">Status</th>
                  <th className={cx('w-24 px-3 py-2', selected ? 'hidden 2xl:table-cell' : 'hidden md:table-cell')}>Severity</th>
                  <th className={cx('w-24 px-3 py-2', selected ? 'hidden 2xl:table-cell' : 'hidden md:table-cell')}>Priority</th>
                  <th className={cx('w-32 px-3 py-2', selected ? 'hidden' : 'hidden lg:table-cell')}>Assignee</th>
                  <th className="w-16 px-3 py-2 text-right">Age</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-soft">
                {shown.map((bug) => {
                  const active = bug.id === selectedId;
                  return (
                    <tr key={bug.id} onClick={() => select(active ? '' : bug.id)}
                      className={cx('cursor-pointer transition-colors', active ? 'bg-accent-soft/50' : 'hover:bg-hover', isBugClosed(bug.status) && !active && 'text-text-mute')}>
                      <td className={cx('border-l-2 px-3 py-2 font-mono text-caption font-semibold', active ? 'border-accent text-accent' : 'border-transparent text-text-mute')}>{bug.key}</td>
                      <td className="min-w-0 px-3 py-2">
                        <button type="button" className="block w-full truncate text-left text-caption font-semibold text-text hover:text-accent"
                          aria-expanded={active} onClick={(event) => { event.stopPropagation(); select(active ? '' : bug.id); }}>{bug.title}</button>
                        <span className="block truncate text-micro text-text-mute">
                          {bug.case_ids.length ? `${bug.case_ids.length} linked case${bug.case_ids.length === 1 ? '' : 's'}` : 'No linked cases'}
                          {bug.run_name ? ` · ${bug.run_name}` : ''}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2"><Badge tone={bugStatusTone(bug.status)} title={statusDescription(bug.status)}>{bug.status}</Badge></td>
                      <td className={cx('px-3 py-2', selected ? 'hidden 2xl:table-cell' : 'hidden md:table-cell')}><Level value={bug.severity} tone={severityTone(bug.severity)} /></td>
                      <td className={cx('px-3 py-2', selected ? 'hidden 2xl:table-cell' : 'hidden md:table-cell')}><Level value={bug.priority} tone={priorityTone(bug.priority)} /></td>
                      <td className={cx('truncate px-3 py-2 text-caption', selected ? 'hidden' : 'hidden lg:table-cell', bug.assignee ? 'text-text-dim' : 'text-text-mute')}>{bug.assignee || 'Unassigned'}</td>
                      <td className="px-3 py-2 text-right text-micro tabular-nums text-text-mute" title={`Reported ${bug.created_at || ''}`}>{shortAge(bug.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : bugs.length ? (
            <EmptyState icon="filter" title="No bugs match" body="Try another status or clear the filters."
              action={filtered ? <Button small onClick={clearFilters}>Clear filters</Button> : <Button small onClick={() => setGroup('all')}>Show all bugs</Button>} />
          ) : (
            <EmptyState icon="bug" title="No bugs reported" body="Report a bug here, or log one from a failed case in a test run so it is linked to the run."
              action={<Button small tone="primary" icon="plus" onClick={() => setForm({ bug: null, linksOnly: false })}>Report bug</Button>} />
          )}
        </div>

        {selected ? (
          <div className="xl:sticky xl:top-0 xl:max-h-[calc(100vh-7rem)] xl:[&>aside]:max-h-[calc(100vh-7rem)]">
            <BugDetail
              bug={selected}
              caseById={caseById}
              latestStatus={latestStatus}
              members={people}
              onAction={(action) => void runAction(action)}
              onField={(field, value) => void changeField(field, value)}
              onEdit={() => setForm({ bug: selected, linksOnly: false })}
              onManageLinks={() => setForm({ bug: selected, linksOnly: true })}
              onDelete={() => setPendingDelete(selected)}
              onComment={comment}
              onClose={() => select('')}
            />
          </div>
        ) : null}
      </div>

      <BugFormDialog open={Boolean(form)} bug={form?.bug || null} linksOnly={form?.linksOnly} project={project} testCollections={testCollections}
        runs={runs} members={people} onClose={() => setForm(null)} onSubmit={submitForm} />
      <BugStatusDialog bug={pendingAction ? selected : null} action={pendingAction} bugs={bugs} onClose={() => setPendingAction(null)} onSubmit={submitAction} />
      {deleteMessage ? (
        <ConfirmDialog open title={deleteMessage.title} subject={deleteMessage.subject} removes={deleteMessage.removes} keeps={deleteMessage.keeps}
          warning={deleteMessage.warning} confirmLabel={deleteMessage.confirmLabel} onConfirm={confirmDelete} onClose={() => setPendingDelete(null)} />
      ) : null}
    </PageShell>
  );
}
