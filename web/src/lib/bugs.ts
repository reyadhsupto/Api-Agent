// Bug tracking: statuses and their workflow, bug records, and API calls.

import type { BadgeTone } from '@/components/ui/primitives';
import { api } from '@/lib/api';

export const BUG_STATUSES = ['Open', 'In Progress', 'Fixed', 'Ready for retest', 'Closed', 'Reopened', "Won't fix", 'Duplicate'] as const;
export type BugStatus = typeof BUG_STATUSES[number];
export const BUG_SEVERITIES = ['Blocker', 'Critical', 'Major', 'Minor'] as const;
export const BUG_PRIORITIES = ['Critical', 'High', 'Medium', 'Low'] as const;
export type BugSeverity = typeof BUG_SEVERITIES[number];
export type BugPriority = typeof BUG_PRIORITIES[number];

/** Statuses that need a note when a bug moves into them. */
export const STATUSES_NEEDING_NOTE: BugStatus[] = ['Closed', "Won't fix", 'Duplicate', 'Reopened'];

/** Groups used by the summary chips and the status filter. */
export const STATUS_GROUPS = [
  { id: 'open', label: 'Open', statuses: ['Open', 'Reopened'] },
  { id: 'progress', label: 'In progress', statuses: ['In Progress'] },
  { id: 'retest', label: 'Fixed, to retest', statuses: ['Fixed', 'Ready for retest'] },
  { id: 'closed', label: 'Closed', statuses: ['Closed', "Won't fix", 'Duplicate'] },
] as const satisfies ReadonlyArray<{ id: string; label: string; statuses: readonly BugStatus[] }>;
export type StatusGroupId = typeof STATUS_GROUPS[number]['id'];

/** One entry of a bug's history: created, a status or field change, an edit, links, or a comment. */
export interface BugHistoryEntry {
  id: string;
  type: 'created' | 'status' | 'change' | 'edit' | 'links' | 'comment';
  by?: string;
  at?: string;
  from?: string;
  to?: string;
  field?: 'severity' | 'priority' | 'assignee';
  fields?: string[];
  note?: string;
  text?: string;
  added?: number;
  removed?: number;
}

/** A bug as the backend returns it. */
export interface Bug {
  id: string;
  number: number | null;
  key: string;
  title: string;
  description?: string;
  steps_to_reproduce?: string;
  expected_result?: string;
  actual_result?: string;
  environment?: string;
  status: BugStatus;
  severity: BugSeverity;
  priority: BugPriority;
  assignee: string;
  reporter?: string;
  case_ids: string[];
  run_id?: string | null;
  run_name?: string | null;
  run_deleted_at?: string | null;
  deleted_cases?: Array<{ id?: string; name?: string; deleted_at?: string }>;
  resolution?: string;
  closed_at?: string | null;
  closed_by?: string;
  fixed_at?: string | null;
  duplicate_of?: { id: string; key: string; title: string } | null;
  reopen_count?: number;
  history: BugHistoryEntry[];
  created_at?: string;
  updated_at?: string;
}

/** Editable fields of a bug report. */
export interface BugFields {
  title: string;
  description: string;
  steps_to_reproduce: string;
  expected_result: string;
  actual_result: string;
  environment: string;
  severity: BugSeverity;
  priority: BugPriority;
  assignee: string;
  case_ids: string[];
}

export const EMPTY_BUG_FIELDS: BugFields = {
  title: '', description: '', steps_to_reproduce: '', expected_result: '', actual_result: '', environment: '',
  severity: 'Major', priority: 'Medium', assignee: '', case_ids: [],
};

/** Whether a bug no longer needs work. Fixed and Ready for retest stay open until a tester closes them. */
export function isBugClosed(status: string | undefined | null): boolean {
  return ['closed', "won't fix", 'duplicate'].includes(String(status || '').toLowerCase());
}

/** Badge tone for a bug status. */
export function bugStatusTone(status: string): BadgeTone {
  if (status === 'Closed') return 'ok';
  if (status === "Won't fix" || status === 'Duplicate') return 'neutral';
  if (status === 'Fixed' || status === 'Ready for retest') return 'info';
  if (status === 'In Progress') return 'accent';
  return 'bad';
}

/** Badge tone for a severity. */
export function severityTone(severity: string): BadgeTone {
  return severity === 'Blocker' || severity === 'Critical' ? 'bad' : severity === 'Major' ? 'warn' : 'neutral';
}

/** Badge tone for a priority. */
export function priorityTone(priority: string): BadgeTone {
  return priority === 'Critical' || priority === 'High' ? 'bad' : priority === 'Medium' ? 'warn' : 'neutral';
}

/** One action offered for a bug in its current status. */
export interface BugAction {
  to: BugStatus;
  label: string;
  primary?: boolean;
}

/**
 * The next steps offered for a bug, following the QA lifecycle:
 * Open, In Progress, Fixed, Ready for retest, then Closed or Reopened.
 *
 * @param status - Current status.
 * @returns Actions in display order; the first may be marked primary.
 */
export function bugActions(status: BugStatus): BugAction[] {
  switch (status) {
    case 'Open':
    case 'Reopened':
      return [{ to: 'In Progress', label: 'Start work', primary: true }, { to: 'Fixed', label: 'Mark fixed' }, { to: "Won't fix", label: "Won't fix" }, { to: 'Duplicate', label: 'Duplicate' }];
    case 'In Progress':
      return [{ to: 'Fixed', label: 'Mark fixed', primary: true }, { to: "Won't fix", label: "Won't fix" }];
    case 'Fixed':
      return [{ to: 'Ready for retest', label: 'Ready for retest', primary: true }, { to: 'Closed', label: 'Close' }, { to: 'Reopened', label: 'Reopen' }];
    case 'Ready for retest':
      return [{ to: 'Closed', label: 'Verified, close', primary: true }, { to: 'Reopened', label: 'Still failing, reopen' }];
    default:
      return [{ to: 'Reopened', label: 'Reopen' }];
  }
}

/** When a bug last changed: its newest history entry, else when it was created. */
export function bugLastActivity(bug: Bug): string {
  const latest = bug.history.reduce((acc, entry) => (entry.at && entry.at > acc ? entry.at : acc), '');
  return latest || bug.created_at || '';
}

/** Short relative age such as "3d" or "5h", for the bug list. */
export function shortAge(iso: string | undefined | null, now = Date.now()): string {
  if (!iso) return '';
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return '';
  const minutes = Math.max(0, Math.round((now - time) / 60000));
  if (minutes < 60) return `${minutes || 1}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  return days < 60 ? `${days}d` : `${Math.round(days / 30)}mo`;
}

const base = (projectId: string) => '/api/v1/projects/' + encodeURIComponent(projectId);

/** List the project's bugs, newest first. */
export function listBugs(projectId: string): Promise<Bug[]> {
  return api.get<Bug[]>(base(projectId) + '/bugs');
}

/** Report a bug; it starts Open with the next number. */
export function createBug(projectId: string, fields: BugFields & { run_id?: string; run_name?: string }): Promise<Bug> {
  return api.post<Bug>(base(projectId) + '/bugs', fields);
}

/** Change a bug; each change is kept in its history. */
export function updateBug(projectId: string, bugId: string, changes: Partial<BugFields> & { status?: BugStatus; note?: string; duplicate_of?: string }): Promise<Bug> {
  return api.patch<Bug>(base(projectId) + '/bugs/' + encodeURIComponent(bugId), changes);
}

/** Add a comment to a bug. */
export function commentOnBug(projectId: string, bugId: string, text: string): Promise<Bug> {
  return api.post<Bug>(base(projectId) + '/bugs/' + encodeURIComponent(bugId) + '/comments', { text });
}

/** Delete a bug report. */
export function deleteBug(projectId: string, bugId: string): Promise<unknown> {
  return api.delete(base(projectId) + '/workspace-records/bug-reports/' + encodeURIComponent(bugId));
}

/** Usernames that bugs can be assigned to. */
export function listMembers(projectId: string): Promise<Array<{ username: string; role: string }>> {
  return api.get<Array<{ username: string; role: string }>>(base(projectId) + '/members');
}
