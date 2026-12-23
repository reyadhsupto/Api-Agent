import type { BadgeTone } from '@/components/ui/primitives';

/** The two history streams the backend records. */
export type ActivityStream = 'generation' | 'knowledge';

/** One activity list row, as either list route returns it. */
export type ActivityRow = Record<string, unknown>;

/** Filters sent to the list routes; empty values are left out. */
export interface ActivityFilters {
  status: string;
  /** Generation mode, or a knowledge event group. */
  type: string;
  q: string;
}

export const EMPTY_FILTERS: ActivityFilters = { status: '', type: '', q: '' };

export const GENERATION_STATUSES = [
  { id: 'succeeded', label: 'Succeeded' },
  { id: 'failed', label: 'Failed' },
  { id: 'superseded', label: 'Superseded' },
];

export const KNOWLEDGE_STATUSES = [
  { id: 'completed', label: 'Completed' },
  { id: 'draft_ready', label: 'Draft ready' },
  { id: 'failed', label: 'Failed' },
];

export const KNOWLEDGE_GROUPS = [
  { id: 'drafts', label: 'Drafts' },
  { id: 'saves', label: 'Saves and restores' },
  { id: 'pages', label: 'Pages and links' },
  { id: 'extraction', label: 'Extraction' },
];

/** Human labels for the Hub events the backend records. */
const KNOWLEDGE_EVENT_LABEL: Record<string, string> = {
  extracted: 'Knowledge extracted',
  extraction_failed: 'Extraction failed',
  hub_page_created: 'Hub page created',
  hub_feature_services_updated: 'Feature services updated',
  hub_draft_prepared: 'Hub draft prepared',
  hub_draft_failed: 'Hub draft failed',
  hub_rollup_draft_prepared: 'Roll-up draft prepared',
  hub_rollup_draft_failed: 'Roll-up draft failed',
  hub_update_saved: 'Hub versions saved',
  hub_version_restored: 'Hub version restored',
};

/**
 * Read a nested object without a cast.
 *
 * @param value - Candidate object.
 * @returns The object, or an empty object.
 */
export function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Read a list without a cast.
 *
 * @param value - Candidate list.
 * @returns The list, or an empty list.
 */
export function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Decide the status shown for one row.
 *
 * @param stream - Which stream the row is from.
 * @param row - List row or full record.
 * @returns A status id and its label and tone.
 */
export function rowStatus(stream: ActivityStream, row: ActivityRow): { id: string; label: string; tone: BadgeTone } {
  if (stream === 'generation') {
    if (row.superseded_by_activity_id) return { id: 'superseded', label: 'Superseded', tone: 'neutral' };
    const status = String(row.status || 'recorded');
    if (status === 'failed') return { id: 'failed', label: 'Failed', tone: 'bad' };
    if (status === 'succeeded') return { id: 'succeeded', label: 'Succeeded', tone: 'ok' };
    return { id: status, label: status.charAt(0).toUpperCase() + status.slice(1), tone: 'info' };
  }
  const summary = recordOf(row.summary);
  const eventType = String(row.event_type || '');
  if (summary.error || eventType.endsWith('_failed')) return { id: 'failed', label: 'Failed', tone: 'bad' };
  if (eventType === 'hub_draft_prepared' || eventType === 'hub_rollup_draft_prepared') return { id: 'draft_ready', label: 'Draft ready', tone: 'info' };
  return { id: 'completed', label: 'Completed', tone: 'ok' };
}

/**
 * Name one row for the list and the detail header.
 *
 * @param stream - Which stream the row is from.
 * @param row - List row or full record.
 * @returns Readable activity name.
 */
export function rowTitle(stream: ActivityStream, row: ActivityRow): string {
  if (stream === 'generation') {
    const mode = String(row.mode || row.activity_type || 'Test');
    return /generation|revision|follow/i.test(mode) ? mode : `${mode} generation`;
  }
  const eventType = String(row.event_type || 'event');
  return KNOWLEDGE_EVENT_LABEL[eventType] || eventType.replace(/_/g, ' ');
}

/**
 * Describe one row in a short second line.
 *
 * @param stream - Which stream the row is from.
 * @param row - List row.
 * @returns Case counts, labels, requirement text, or page names.
 */
export function rowSubtitle(stream: ActivityStream, row: ActivityRow): string {
  const parts: string[] = [];
  if (stream === 'generation') {
    const cases = listOf(row.generated_case_ids).length;
    if (cases) parts.push(`${cases} ${cases === 1 ? 'case' : 'cases'}`);
    const label = row.release_label || row.revision_label;
    if (label) parts.push(String(label));
    const requirements = String(row.business_requirements || '').replace(/\s+/g, ' ').trim();
    if (requirements) parts.push(requirements);
    else if (row.error) parts.push(String(row.error));
    return parts.join(' · ') || 'No requirements recorded';
  }
  const summary = recordOf(row.summary);
  const names = listOf(summary.page_names).map(String);
  if (names.length) parts.push(names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : ''));
  else if (Number(summary.page_count)) parts.push(`${Number(summary.page_count)} pages`);
  const proposals = Number(summary.proposal_count || 0);
  if (proposals) parts.push(`${proposals} ${proposals === 1 ? 'proposal' : 'proposals'}`);
  if (row.source_name) parts.push(String(row.source_name));
  if (summary.error) parts.push(String(summary.error));
  return parts.join(' · ') || 'Project knowledge';
}

/**
 * Name the calendar day of a timestamp for list grouping.
 *
 * @param iso - Timestamp.
 * @param now - Reference time.
 * @returns Today, Yesterday, or a date.
 */
export function dayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Undated';
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((start(now) - start(date)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: days < 7 ? 'long' : undefined, day: 'numeric', month: 'short', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

/**
 * Build the list query for one stream.
 *
 * @param stream - Which stream to list.
 * @param filters - Active filters.
 * @param limit - Page size.
 * @param offset - Records to skip.
 * @returns Path and query string under the project.
 */
export function listPath(stream: ActivityStream, filters: ActivityFilters, limit: number, offset: number): string {
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (stream === 'generation') query.set('view', 'summary');
  if (filters.status) query.set('status', filters.status);
  if (filters.type) query.set(stream === 'generation' ? 'mode' : 'group', filters.type);
  if (filters.q.trim()) query.set('q', filters.q.trim());
  return (stream === 'generation' ? '/generation-activity?' : '/knowledge/activity?') + query.toString();
}

/**
 * Read the activity view from the page URL.
 *
 * @returns Stream, selected ID, and filters.
 */
export function readActivityUrl(): { stream: ActivityStream; id: string | null; filters: ActivityFilters } {
  const params = new URLSearchParams(window.location.search);
  return {
    stream: params.get('stream') === 'knowledge' ? 'knowledge' : 'generation',
    id: params.get('id'),
    filters: { status: params.get('status') || '', type: params.get('type') || '', q: params.get('q') || '' },
  };
}

/**
 * Keep the activity view in the page URL so reloads and links restore it.
 *
 * @param stream - Selected stream.
 * @param id - Selected record, if any.
 * @param filters - Active filters.
 */
export function writeActivityUrl(stream: ActivityStream, id: string | null, filters: ActivityFilters): void {
  const url = new URL(window.location.href);
  const set = (key: string, value: string | null) => (value ? url.searchParams.set(key, value) : url.searchParams.delete(key));
  set('stream', stream === 'knowledge' ? 'knowledge' : null);
  set('id', id);
  set('status', filters.status || null);
  set('type', filters.type || null);
  set('q', filters.q.trim() || null);
  window.history.replaceState(window.history.state, '', url.pathname + url.search);
}
