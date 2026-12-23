import { countOutcomes, type OutcomeCounts } from '@/components/collections/OutcomeSummary';
import type { BadgeTone } from '@/components/ui/primitives';
import type { ProjectRequirement, TestPlan } from '@/types/api';

/** One traceability state per requirement; filters and sorting use it. */
export type RequirementState = 'uncovered' | 'failing' | 'notrun' | 'passing';

/** Matrix filters: everything, or one state. */
export type RtmFilter = 'all' | Exclude<RequirementState, 'passing'>;

/** Sortable matrix columns. */
export type RtmSort = 'key' | 'title' | 'cases' | 'status';

/** A requirement with everything the matrix shows about it. */
export interface RequirementRow {
  requirement: ProjectRequirement;
  /** Linked case IDs that still exist in the project. */
  linked: string[];
  counts: OutcomeCounts;
  /** Plans that list the requirement. */
  plans: number;
  state: RequirementState;
}

/** Editable fields of a requirement. */
export interface RequirementDraft {
  id?: string;
  key: string;
  title: string;
  description: string;
  case_ids: string[];
}

export const STATE_LABEL: Record<RequirementState, string> = {
  uncovered: 'Uncovered',
  failing: 'Failing',
  notrun: 'Not run',
  passing: 'Passing',
};

export const STATE_TONE: Record<RequirementState, BadgeTone> = {
  uncovered: 'warn',
  failing: 'bad',
  notrun: 'neutral',
  passing: 'ok',
};

const STATE_ORDER: Record<RequirementState, number> = { uncovered: 0, failing: 1, notrun: 2, passing: 3 };

/**
 * Decide a requirement's state from its linked cases' latest outcomes.
 *
 * No linked case is uncovered; any failed, error or blocked case is failing; a
 * case with no result is not run; otherwise every linked case passed.
 *
 * @param linked - Linked case IDs.
 * @param counts - Their outcome counts.
 * @returns The requirement state.
 */
export function requirementState(linked: string[], counts: OutcomeCounts): RequirementState {
  if (!linked.length) return 'uncovered';
  if (counts.failed || counts.attention) return 'failing';
  if (counts.notRun) return 'notrun';
  return 'passing';
}

/**
 * Build the matrix rows.
 *
 * @param requirements - Saved requirements.
 * @param caseIds - IDs of cases that still exist.
 * @param statuses - Latest status per case ID.
 * @param plans - Saved test plans.
 * @returns One row per requirement, in saved order.
 */
export function buildRows(
  requirements: ProjectRequirement[],
  caseIds: Set<string>,
  statuses: Record<string, string>,
  plans: TestPlan[],
): RequirementRow[] {
  const planCount = new Map<string, number>();
  for (const plan of plans) {
    for (const id of plan.requirement_ids || []) planCount.set(id, (planCount.get(id) || 0) + 1);
  }
  return requirements.map((requirement) => {
    const linked = (Array.isArray(requirement.case_ids) ? requirement.case_ids : []).filter((id) => caseIds.has(id));
    const counts = countOutcomes(linked, statuses);
    return { requirement, linked, counts, plans: planCount.get(requirement.id) || 0, state: requirementState(linked, counts) };
  });
}

/**
 * Count requirements per state and the coverage share.
 *
 * @param rows - Matrix rows.
 * @returns Totals per state and the percentage with at least one linked case.
 */
export function summarize(rows: RequirementRow[]) {
  const by: Record<RequirementState, number> = { uncovered: 0, failing: 0, notrun: 0, passing: 0 };
  for (const row of rows) by[row.state] += 1;
  const covered = rows.length - by.uncovered;
  return { total: rows.length, covered, coverage: rows.length ? Math.round((covered / rows.length) * 100) : 0, ...by };
}

/**
 * Filter, search and sort the matrix rows.
 *
 * @param rows - Matrix rows.
 * @param filter - State filter.
 * @param search - Text matched against key, title and details.
 * @param sort - Column to sort by.
 * @param descending - Reverse the order.
 * @returns Visible rows.
 */
export function visibleRows(rows: RequirementRow[], filter: RtmFilter, search: string, sort: RtmSort, descending: boolean): RequirementRow[] {
  const needle = search.trim().toLowerCase();
  const shown = rows.filter((row) => {
    if (filter !== 'all' && row.state !== filter) return false;
    if (!needle) return true;
    const { key, title, description } = row.requirement;
    return [key, title, description].some((value) => String(value || '').toLowerCase().includes(needle));
  });
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const compare = (a: RequirementRow, b: RequirementRow): number => {
    if (sort === 'key') return collator.compare(String(a.requirement.key || '~'), String(b.requirement.key || '~'));
    if (sort === 'title') return collator.compare(String(a.requirement.title || ''), String(b.requirement.title || ''));
    if (sort === 'cases') return a.linked.length - b.linked.length;
    return STATE_ORDER[a.state] - STATE_ORDER[b.state];
  };
  const sorted = [...shown].sort(compare);
  return descending ? sorted.reverse() : sorted;
}

/**
 * Make an editable draft from a saved requirement, or an empty one.
 *
 * @param requirement - Saved requirement, if any.
 * @returns Draft fields.
 */
export function toRequirementDraft(requirement?: ProjectRequirement): RequirementDraft {
  return {
    id: requirement?.id,
    key: String(requirement?.key || ''),
    title: String(requirement?.title || ''),
    description: String(requirement?.description || ''),
    case_ids: Array.isArray(requirement?.case_ids) ? [...requirement.case_ids] : [],
  };
}

/**
 * Tell whether a draft differs from what is saved.
 *
 * @param draft - Draft being edited.
 * @param saved - Saved requirement, if any.
 * @returns True when there are unsaved changes.
 */
export function requirementChanged(draft: RequirementDraft | null, saved?: ProjectRequirement): boolean {
  if (!draft) return false;
  if (!saved) return Boolean(draft.key.trim() || draft.title.trim() || draft.description.trim() || draft.case_ids.length);
  return JSON.stringify(toRequirementDraft(saved)) !== JSON.stringify(draft);
}

/**
 * Label a requirement as "KEY Title".
 *
 * @param requirement - Requirement or draft.
 * @returns Display label.
 */
export function requirementLabel(requirement: { key?: string; title?: string }): string {
  return [requirement.key, requirement.title].filter(Boolean).join(' ') || 'Untitled requirement';
}
