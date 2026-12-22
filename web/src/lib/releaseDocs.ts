import type { BadgeTone } from '@/components/ui/primitives';

/** The three documents the Release Sign-off page drafts. */
export type ReleaseDocKind = 'uat_report' | 'signoff_mail' | 'release_mail';

/** Whether a sign-off mail asks for decisions or records them. */
export type SignoffPurpose = 'request' | 'confirm';

export const SIGNOFF_DECISIONS = ['Pending', 'Approved', 'Approved with conditions', 'Rejected'] as const;
export type SignoffDecision = (typeof SIGNOFF_DECISIONS)[number];

/** One row of the hand-filled sign-off block. */
export interface Approver {
  name: string;
  role: string;
  decision: SignoffDecision;
  date: string;
  comments: string;
}

/** Release details shared by all three documents. */
export interface ReleaseDetails {
  project_name: string;
  release_name: string;
  uat_start: string;
  uat_end: string;
  environment: string;
  in_scope: string;
  out_of_scope: string;
  test_strategy: string;
  scenarios_executed: string;
  passed: string;
  failed: string;
  manual: string;
  not_run: string;
  pass_rate: string;
  requirements_coverage: string;
  automated_coverage: string;
  validated_areas: string;
  platforms_covered: string;
  test_scenarios: string;
  overall_summary: string;
  known_issues: string;
  open_defects: string;
  clarifications: string;
  signoff_due: string;
  test_case_documentation_link: string;
  regression_cases_link: string;
  work_ticket_link: string;
  release_recommendation: string;
  approvers: Approver[];
}

/** A saved or freshly drafted document. */
export interface ReleaseDocument extends ReleaseDetails {
  id?: string;
  kind: ReleaseDocKind;
  signoff_purpose?: SignoffPurpose | '';
  content: string;
  provider_metadata?: Record<string, unknown>;
  updated_at?: string;
}

export type TextField = Exclude<keyof ReleaseDetails, 'approvers'>;

export const EMPTY_DETAILS: ReleaseDetails = {
  project_name: '', release_name: '', uat_start: '', uat_end: '', environment: '',
  in_scope: '', out_of_scope: '', test_strategy: '',
  scenarios_executed: '', passed: '', failed: '', manual: '', not_run: '', pass_rate: '',
  requirements_coverage: '', automated_coverage: '', validated_areas: '', platforms_covered: '', test_scenarios: '',
  overall_summary: '', known_issues: '', open_defects: '', clarifications: '', signoff_due: '',
  test_case_documentation_link: '', regression_cases_link: '', work_ticket_link: '', release_recommendation: '',
  approvers: [],
};

/** Labels and one-line purposes for each document tab. */
export const DOC_KINDS: Array<{ id: ReleaseDocKind; label: string; noun: string; generate: string; note: string }> = [
  { id: 'uat_report', label: 'UAT report', noun: 'UAT report', generate: 'Generate UAT report', note: 'Results, defects, coverage, and a sign-off block for each approver.' },
  { id: 'signoff_mail', label: 'Sign-off mail', noun: 'sign-off mail', generate: 'Generate sign-off mail', note: 'Ask approvers for a decision, or record the decisions they gave.' },
  { id: 'release_mail', label: 'Release mail', noun: 'release mail', generate: 'Generate release mail', note: 'Announce the tested release in your established QA format.' },
];

/** Which details sections each document reads; the others start collapsed. */
export const SECTIONS_BY_KIND: Record<ReleaseDocKind, string[]> = {
  uat_report: ['release', 'scope', 'results', 'issues', 'signoff', 'links', 'recommendation'],
  signoff_mail: ['release', 'results', 'issues', 'signoff', 'links', 'recommendation'],
  release_mail: ['release', 'scope', 'results', 'issues', 'links', 'recommendation'],
};

/**
 * Summarise the sign-off block as a badge label and tone.
 *
 * Signed off only when every approver approved (with or without conditions);
 * any rejection wins over pending rows.
 *
 * @param approvers - Rows from the sign-off section.
 * @returns Badge text and tone, or null when there are no approvers.
 */
export function signoffStatus(approvers: Approver[]): { label: string; tone: BadgeTone } | null {
  const rows = approvers.filter((row) => row.name.trim());
  if (!rows.length) return null;
  if (rows.some((row) => row.decision === 'Rejected')) return { label: 'Rejected', tone: 'bad' };
  const decided = rows.filter((row) => row.decision !== 'Pending').length;
  if (decided < rows.length) return { label: `Pending ${rows.length - decided} of ${rows.length}`, tone: 'warn' };
  if (rows.some((row) => row.decision === 'Approved with conditions')) return { label: 'Signed off with conditions', tone: 'info' };
  return { label: 'Signed off', tone: 'ok' };
}

/**
 * Fill empty detail fields from prefill values, never overwriting typed text.
 *
 * @param details - Current release details.
 * @param fields - Values computed from saved project data.
 * @returns The merged details and how many fields were filled.
 */
export function mergePrefill(details: ReleaseDetails, fields: Partial<Record<TextField, string>>): { details: ReleaseDetails; filled: number } {
  const next = { ...details };
  let filled = 0;
  for (const [key, value] of Object.entries(fields) as Array<[TextField, string]>) {
    if (key in EMPTY_DETAILS && value && !String(next[key] || '').trim()) {
      next[key] = value;
      filled += 1;
    }
  }
  return { details: next, filled };
}

/**
 * Pull the shared details out of a saved document, filling any missing keys.
 *
 * @param doc - A saved draft, possibly from before Release Sign-off existed.
 * @returns Release details with every field present.
 */
export function detailsFromDocument(doc: Partial<ReleaseDocument>): ReleaseDetails {
  const details = { ...EMPTY_DETAILS };
  for (const key of Object.keys(EMPTY_DETAILS) as Array<keyof ReleaseDetails>) {
    if (key === 'approvers') continue;
    details[key] = String(doc[key] ?? '');
  }
  details.approvers = Array.isArray(doc.approvers)
    ? doc.approvers.map((row) => ({ ...newApprover(), ...row }))
    : [];
  return details;
}

/** Return an empty approver row. */
export function newApprover(): Approver {
  return { name: '', role: '', decision: 'Pending', date: '', comments: '' };
}
