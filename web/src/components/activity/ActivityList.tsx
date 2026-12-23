'use client';

import React from 'react';

import Icon from '@/components/ui/Icon';
import { Button, Input, Select, Skeleton, cx } from '@/components/ui/primitives';
import { formatTimestamp, relativeTime } from '@/lib/format';

import {
  GENERATION_STATUSES, KNOWLEDGE_GROUPS, KNOWLEDGE_STATUSES, dayLabel, rowStatus, rowSubtitle, rowTitle,
  type ActivityFilters, type ActivityRow, type ActivityStream,
} from './activityModel';

const DOT: Record<string, string> = { ok: 'bg-ok', bad: 'bg-bad', warn: 'bg-warn', info: 'bg-info', neutral: 'bg-line-strong', accent: 'bg-accent' };

/** Focus the activity search box. */
export function focusActivitySearch(): void {
  document.querySelector<HTMLInputElement>('[data-activity-search]')?.focus();
}

/**
 * Move focus to the next or previous activity row and select it.
 *
 * @param step - 1 for the next row, -1 for the previous one.
 * @returns The ID of the newly focused row, if any.
 */
export function stepActivityRow(step: number): string | null {
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[data-activity-row]')];
  if (!rows.length) return null;
  const current = rows.findIndex((row) => row.getAttribute('aria-current') === 'true');
  const next = rows[Math.max(0, Math.min(rows.length - 1, current < 0 ? 0 : current + step))];
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
  return next.dataset.activityRow || null;
}

/**
 * The activity list: search, status and type filters, rows grouped by day,
 * and Load more.
 *
 * @param props - Stream, rows, filters, selection, and handlers.
 * @returns List pane element.
 */
export default function ActivityList({
  stream,
  rows,
  total,
  loading,
  loadingMore,
  filters,
  modes,
  selectedId,
  onFilters,
  onSelect,
  onLoadMore,
}: {
  stream: ActivityStream;
  rows: ActivityRow[];
  total: number;
  loading: boolean;
  loadingMore: boolean;
  filters: ActivityFilters;
  /** Generation modes for the Type filter. */
  modes: string[];
  selectedId: string | null;
  onFilters: (patch: Partial<ActivityFilters>) => void;
  onSelect: (id: string) => void;
  onLoadMore: () => void;
}) {
  const statuses = stream === 'generation' ? GENERATION_STATUSES : KNOWLEDGE_STATUSES;
  const types = stream === 'generation' ? modes.map((mode) => ({ id: mode, label: mode })) : KNOWLEDGE_GROUPS;
  const filtered = Boolean(filters.status || filters.type || filters.q.trim());
  const focusId = rows.some((row) => String(row.id) === selectedId) ? selectedId : String(rows[0]?.id || '');
  const days = rows.map((row) => dayLabel(String(row.created_at || row.timestamp || '')));

  /** Move focus between rows with the arrow keys and select on focus. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'j' && event.key !== 'k') return;
    event.preventDefault();
    const id = stepActivityRow(event.key === 'ArrowDown' || event.key === 'j' ? 1 : -1);
    if (id) onSelect(id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-line px-2.5 pb-2 pt-2">
        <div className="relative">
          <Icon name="search" size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-mute" />
          <Input
            data-activity-search=""
            value={filters.q}
            onChange={(event) => onFilters({ q: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && filters.q) { event.preventDefault(); onFilters({ q: '' }); }
              if (event.key === 'ArrowDown') { event.preventDefault(); const id = stepActivityRow(0); if (id) onSelect(id); }
            }}
            placeholder={stream === 'generation' ? 'Search requirements and labels' : 'Search sources and pages'}
            aria-label="Search activity"
            className="!h-8 pl-7 pr-7 text-caption"
          />
          <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-line px-1 font-mono text-micro text-text-mute">/</kbd>
        </div>
        <div className="flex items-center gap-1.5">
          <Select className="!h-7 min-w-0 flex-1 text-caption" value={filters.status} onChange={(event) => onFilters({ status: event.target.value })} aria-label="Filter by status">
            <option value="">Any status</option>
            {statuses.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </Select>
          <Select className="!h-7 min-w-0 flex-1 text-caption" value={filters.type} onChange={(event) => onFilters({ type: event.target.value })} aria-label="Filter by type">
            <option value="">{stream === 'generation' ? 'Any mode' : 'Any event'}</option>
            {types.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </Select>
        </div>
        <div className="flex h-5 items-center gap-2 text-micro text-text-mute">
          <span>{loading ? 'Loading…' : `${total} ${total === 1 ? 'record' : 'records'}${filtered ? ' match' : ''}`}</span>
          {filtered ? (
            <button type="button" className="ml-auto rounded px-1 font-semibold text-accent hover:bg-accent-soft" onClick={() => onFilters({ status: '', type: '', q: '' })}>
              Clear filters
            </button>
          ) : null}
        </div>
      </div>

      <div className="aa-scroll min-h-0 flex-1 overflow-y-auto pb-2">
        {loading ? (
          <div className="space-y-1.5 px-2.5 py-2" role="status" aria-label="Loading activity">
            {[0, 1, 2, 3, 4, 5].map((row) => <Skeleton key={row} className="h-11 w-full" />)}
          </div>
        ) : rows.length ? (
          <ul role="list" aria-label="Activity" onKeyDown={onKeyDown}>
            {rows.map((row, index) => {
              const id = String(row.id);
              const created = String(row.created_at || row.timestamp || '');
              const header = index === 0 || days[index] !== days[index - 1] ? days[index] : null;
              const status = rowStatus(stream, row);
              const active = id === selectedId;
              return (
                <li key={id}>
                  {header ? <div className="px-3 pb-1 pt-3 text-micro font-bold uppercase tracking-eyebrow text-text-mute">{header}</div> : null}
                  <button
                    type="button"
                    data-activity-row={id}
                    tabIndex={id === focusId ? 0 : -1}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onSelect(id)}
                    className={cx(
                      'relative flex w-full min-w-0 items-start gap-2 px-3 py-1.5 text-left outline-none transition-colors',
                      'focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40',
                      active ? 'bg-accent-soft' : 'hover:bg-hover',
                    )}
                  >
                    {active ? <span aria-hidden="true" className="absolute inset-y-1 left-0 w-[3px] rounded-r bg-accent" /> : null}
                    <span className={cx('mt-1.5 h-2 w-2 shrink-0 rounded-full', DOT[status.tone] || DOT.neutral)} title={status.label} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-caption font-semibold text-text">{rowTitle(stream, row)}</span>
                        <span className="shrink-0 text-micro text-text-mute" title={formatTimestamp(created)}>{relativeTime(created)}</span>
                      </span>
                      <span className="block truncate text-micro text-text-mute">
                        {status.id !== 'succeeded' && status.id !== 'completed' ? <span className={status.tone === 'bad' ? 'text-bad' : undefined}>{status.label} · </span> : null}
                        {rowSubtitle(stream, row)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="px-4 py-8 text-center text-caption text-text-mute">
            {filtered ? 'No records match these filters.' : stream === 'generation' ? 'No generation activity yet. Generating test cases records each run here.' : 'No Knowledge Hub activity yet.'}
          </div>
        )}
        {!loading && rows.length < total ? (
          <div className="px-3 pt-2">
            <Button small className="w-full" loading={loadingMore} onClick={onLoadMore}>
              Load more ({total - rows.length} left)
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
