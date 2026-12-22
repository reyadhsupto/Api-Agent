// Deleting a revision or a case collection together with its cases: the
// impact the backend reports, and the wording the confirmation dialog shows.

import { api } from '@/lib/api';
import { formatCount } from '@/lib/format';

/** What can be cascade-deleted: a revision, a General collection, or a test-case collection. */
export type CascadeKind = 'revision' | 'general' | 'test';

/** The revision or collection to delete. */
export interface CascadeTarget {
  kind: CascadeKind;
  id: string;
  name: string;
}

/** A suite, plan, requirement, revision, or bug that loses cases. */
export interface TrimmedList {
  id: string;
  name: string;
  removed: number;
  remaining: number;
}

/** What a delete removes and changes, as reported by the backend before deleting. */
export interface CascadeImpact {
  kind: CascadeKind;
  id: string;
  name: string;
  cases: { total: number; current: number; older: number; manual: number; executions: number; names: string[] };
  revisions_deleted: Array<{ id: string; name: string }>;
  revisions_trimmed: TrimmedList[];
  latest_changes: Array<{ group: string; was: string; now: string | null }>;
  suites: TrimmedList[];
  plans: TrimmedList[];
  requirements: TrimmedList[];
  bugs: TrimmedList[];
  runs: { total: number; active: number };
}

/** The dialog's text, grouped by what happens. */
export interface CascadeMessage {
  title: string;
  deletes: string[];
  rollsBack: string[];
  updates: string[];
  stays: string[];
  warnings: string[];
  confirmLabel: string;
}

const LIST_LIMIT = 6;

/** Base path of a target's delete and impact endpoints. */
function targetPath(projectId: string, target: Pick<CascadeTarget, 'kind' | 'id'>): string {
  const project = '/api/v1/projects/' + encodeURIComponent(projectId);
  return target.kind === 'revision'
    ? `${project}/test-case-revisions/${encodeURIComponent(target.id)}`
    : `${project}/case-collections/${target.kind}/${encodeURIComponent(target.id)}`;
}

/**
 * Ask the backend what deleting a revision or collection would remove and change.
 *
 * @param projectId - Owning project.
 * @param target - Revision or collection.
 * @returns The impact; nothing is deleted.
 */
export function fetchCascadeImpact(projectId: string, target: Pick<CascadeTarget, 'kind' | 'id'>): Promise<CascadeImpact> {
  return api.get<CascadeImpact>(targetPath(projectId, target) + '/delete-impact');
}

/**
 * Delete a revision or collection with all of its cases.
 *
 * @param projectId - Owning project.
 * @param target - Revision or collection.
 * @returns How many cases were deleted.
 */
export async function deleteCascadeTarget(projectId: string, target: Pick<CascadeTarget, 'kind' | 'id'>): Promise<{ cases: number }> {
  const result = await api.delete<{ counts: { cases: number } }>(targetPath(projectId, target));
  return { cases: result.counts?.cases ?? 0 };
}

/** Keep a long list readable: the first few lines, then a count of the rest. */
function capped(lines: string[], noun: string): string[] {
  if (lines.length <= LIST_LIMIT) return lines;
  return [...lines.slice(0, LIST_LIMIT - 1), `and ${formatCount(lines.length - LIST_LIMIT + 1, noun)} more`];
}

/** "loses 2 of 5 cases", with what is left when nothing is. */
function loses(item: TrimmedList, noun: string, emptyNote: string): string {
  const total = item.removed + item.remaining;
  return `loses ${item.removed} of ${formatCount(total, noun)}${item.remaining === 0 ? emptyNote : ''}`;
}

/** Label of what is being deleted, for titles and the first line. */
export function cascadeKindLabel(kind: CascadeKind): string {
  return kind === 'revision' ? 'revision' : kind === 'general' ? 'General collection' : 'test-case collection';
}

/**
 * Turn the impact into the dialog's lines: what is deleted, which revision
 * becomes the latest again, which lists lose cases, and what stays.
 *
 * @param impact - The backend's impact report.
 * @returns Grouped lines and the confirm label.
 */
export function cascadeDeleteMessage(impact: CascadeImpact): CascadeMessage {
  const { cases } = impact;
  const isRevision = impact.kind === 'revision';
  const caseLine = cases.total
    ? `${formatCount(cases.total, 'test case')}${cases.older ? ` (${cases.current} current, ${cases.older} older ${cases.older === 1 ? 'version' : 'versions'})` : ''}${cases.executions ? `, with ${formatCount(cases.executions, 'saved result')}` : ''}`
    : 'No test cases: it holds none.';
  const deletes = [
    `The ${cascadeKindLabel(impact.kind)} "${impact.name}"`,
    caseLine,
    ...capped(impact.revisions_deleted.map((item) => `Revision "${item.name}", because every case in it is deleted`), 'revision'),
  ];
  const rollsBack = impact.latest_changes.map((item) => (item.now
    ? `${item.group}: "${item.now}" becomes the latest revision again`
    : `${item.group}: no revision is left, so its unversioned cases show as the latest`));
  const updates = [
    ...capped(impact.revisions_trimmed.map((item) => `Revision "${item.name}" ${loses(item, 'case', '')}`), 'revision'),
    ...capped(impact.suites.map((item) => `Suite "${item.name}" ${loses(item, 'case', ', leaving it empty')}`), 'suite'),
    ...capped(impact.plans.map((item) => `Test plan "${item.name}" ${loses(item, 'planned case', ', leaving it empty')}`), 'test plan'),
    ...capped(impact.requirements.map((item) => `Requirement "${item.name}" ${loses(item, 'linked case', ' and is no longer covered')}`), 'requirement'),
    ...capped(impact.bugs.map((item) => `Bug "${item.name}" is unlinked from ${formatCount(item.removed, 'case')}; the case names stay on the bug`), 'bug'),
  ];
  const stays = [
    impact.runs.total ? `${formatCount(impact.runs.total, 'test run')} that used these cases keep their own copies and results` : '',
    impact.bugs.length ? 'Bug reports, which stay in Bug Reports' : '',
    isRevision ? 'Other revisions and their cases' : 'Cases in other collections',
    'Generation history in Activity Logs',
  ].filter(Boolean);
  const warnings = [
    isRevision && impact.latest_changes.length ? 'This is the latest revision. Deleting it rolls back to the revision before it.' : '',
    impact.runs.active ? `${formatCount(impact.runs.active, 'running test run')} ${impact.runs.active === 1 ? 'uses' : 'use'} these cases; ${impact.runs.active === 1 ? 'it keeps' : 'they keep'} running with ${impact.runs.active === 1 ? 'its' : 'their'} own copies.` : '',
  ].filter(Boolean);
  const label = isRevision ? 'revision' : 'collection';
  return {
    title: `Delete ${cascadeKindLabel(impact.kind)}`,
    deletes, rollsBack, updates, stays, warnings,
    confirmLabel: cases.total ? `Delete ${label} and ${formatCount(cases.total, 'case')}` : `Delete ${label}`,
  };
}
