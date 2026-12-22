import type { BadgeTone } from '@/components/ui/primitives';
import type { TestPlan } from '@/types/api';

/** Lifecycle states a plan can be in. */
export const PLAN_STATUSES = ['Draft', 'Active', 'Completed'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** Badge tone for each plan status. */
export const PLAN_STATUS_TONE: Record<PlanStatus, BadgeTone> = { Draft: 'neutral', Active: 'accent', Completed: 'ok' };

/** The editable fields of a plan. */
export interface PlanDraft {
  /** Saved ID; missing for a new plan. */
  id?: string;
  name: string;
  status: PlanStatus;
  environment: string;
  target_date: string;
  description: string;
  exit_criteria: string;
  requirement_ids: string[];
  case_ids: string[];
}

/**
 * Read a stored status as one of the known states.
 *
 * @param value - Stored status, possibly from an older plan.
 * @returns Draft, Active, or Completed.
 */
export function planStatus(value: unknown): PlanStatus {
  const text = String(value || '').toLowerCase();
  if (text === 'active' || text === 'in progress') return 'Active';
  if (text === 'completed' || text === 'closed' || text === 'resolved' || text === 'done') return 'Completed';
  return 'Draft';
}

/**
 * Make an editable draft from a saved plan, or an empty one.
 *
 * @param plan - Saved plan, if any.
 * @returns Draft with every field filled.
 */
export function toDraft(plan?: TestPlan): PlanDraft {
  return {
    id: plan?.id,
    name: String(plan?.name || ''),
    status: planStatus(plan?.status),
    environment: String(plan?.environment || ''),
    target_date: String(plan?.target_date || ''),
    description: String(plan?.description || ''),
    exit_criteria: String(plan?.exit_criteria || ''),
    requirement_ids: [...(plan?.requirement_ids || [])].map(String),
    case_ids: [...(plan?.case_ids || [])].map(String),
  };
}

/**
 * Whether a draft differs from the plan it came from.
 *
 * @param draft - Current draft.
 * @param plan - Saved plan; a draft without one is always changed.
 * @returns True when there is something to save.
 */
export function planChanged(draft: PlanDraft | null, plan?: TestPlan): boolean {
  if (!draft) return false;
  if (!plan) return true;
  return JSON.stringify(draft) !== JSON.stringify(toDraft(plan));
}

/**
 * Format a stored YYYY-MM-DD date for display.
 *
 * @param value - Stored date.
 * @returns Short date, or an empty string.
 */
export function formatPlanDate(value?: string): string {
  if (!value) return '';
  const date = new Date(value + 'T00:00:00');
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
