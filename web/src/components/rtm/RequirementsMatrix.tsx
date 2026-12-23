'use client';

import React from 'react';

import type { OutcomeCounts } from '@/components/collections/OutcomeSummary';
import Icon from '@/components/ui/Icon';
import { Badge, Skeleton, cx } from '@/components/ui/primitives';

import { STATE_LABEL, STATE_TONE, type RequirementRow, type RtmSort } from './rtmModel';

const SEGMENTS: Array<{ key: keyof Omit<OutcomeCounts, 'total'>; fill: string; label: string }> = [
  { key: 'passed', fill: 'bg-ok', label: 'passed' },
  { key: 'failed', fill: 'bg-bad', label: 'failed' },
  { key: 'attention', fill: 'bg-warn', label: 'error or blocked' },
  { key: 'notRun', fill: 'bg-line-strong', label: 'not run' },
];

/**
 * Draw a compact outcome bar with a short legend for one requirement.
 *
 * @param props - Outcome counts of the linked cases.
 * @returns Outcome cell content.
 */
function OutcomeCell({ counts }: { counts: OutcomeCounts }) {
  const parts = SEGMENTS.filter((segment) => counts[segment.key]);
  const text = parts.map((segment) => `${counts[segment.key]} ${segment.label}`).join(' · ');
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex h-1.5 w-16 shrink-0 overflow-hidden rounded-pill bg-panel-alt" role="img" aria-label={text}>
        {parts.map((segment) => (
          <span key={segment.key} className={cx('h-full', segment.fill)} style={{ width: `${(counts[segment.key] / Math.max(counts.total, 1)) * 100}%` }} />
        ))}
      </span>
      <span className="min-w-0 truncate text-caption text-text-dim" title={text}>{text}</span>
    </span>
  );
}

/**
 * Render a clickable column header that sorts the matrix.
 *
 * @param props - Column, label, current sort, and handler.
 * @returns Header cell.
 */
function SortHeader({ column, label, sort, descending, onSort, className }: {
  column: RtmSort;
  label: string;
  sort: RtmSort;
  descending: boolean;
  onSort: (column: RtmSort) => void;
  className?: string;
}) {
  const active = sort === column;
  return (
    <th scope="col" aria-sort={active ? (descending ? 'descending' : 'ascending') : 'none'} className={cx('sticky top-0 z-10 border-b border-line bg-panel-alt px-3 py-2', className)}>
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cx('inline-flex items-center gap-1 rounded uppercase tracking-eyebrow hover:text-text', active && 'text-text')}
      >
        {label}
        <Icon name={active && descending ? 'arrowDown' : 'arrowUp'} size={11} className={active ? 'opacity-100' : 'opacity-0'} />
      </button>
    </th>
  );
}

/**
 * Move focus between matrix rows with the arrow keys, Home, and End.
 *
 * @param event - Key event from a row.
 */
function moveRowFocus(event: React.KeyboardEvent<HTMLTableRowElement>) {
  const rows = [...(event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[data-req-row]') || [])];
  const index = rows.indexOf(event.currentTarget);
  const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1 : event.key === 'Home' ? 0 : rows.length - 1;
  event.preventDefault();
  rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
}

/**
 * The requirements traceability matrix: one row per requirement with its key,
 * title, linked-case count, latest outcomes, and plans.
 *
 * @param props - Rows to show, selection, sorting, and handlers.
 * @returns Matrix table.
 */
export default function RequirementsMatrix({
  rows,
  loading,
  selectedId,
  sort,
  descending,
  onSort,
  onOpen,
  empty,
}: {
  rows: RequirementRow[];
  loading: boolean;
  selectedId: string | null;
  sort: RtmSort;
  descending: boolean;
  onSort: (column: RtmSort) => void;
  onOpen: (id: string) => void;
  empty: React.ReactNode;
}) {
  if (loading) {
    return (
      <div className="flex flex-col gap-2 p-4" role="status" aria-label="Loading requirements">
        {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-10 w-full" />)}
      </div>
    );
  }
  if (!rows.length) return <div className="p-6">{empty}</div>;

  return (
    <table className="w-full min-w-[46rem] border-separate border-spacing-0 text-left">
      <thead className="text-micro font-bold text-text-mute">
        <tr>
          <SortHeader column="key" label="Key" sort={sort} descending={descending} onSort={onSort} className="w-28 pl-4" />
          <SortHeader column="title" label="Requirement" sort={sort} descending={descending} onSort={onSort} />
          <SortHeader column="cases" label="Cases" sort={sort} descending={descending} onSort={onSort} className="w-20 text-right" />
          <SortHeader column="status" label="Latest results" sort={sort} descending={descending} onSort={onSort} className="w-56 xl:w-[19rem]" />
          <th scope="col" className="sticky top-0 z-10 w-20 border-b border-line bg-panel-alt px-3 py-2 uppercase tracking-eyebrow">Plans</th>
          <th scope="col" className="sticky top-0 z-10 w-8 border-b border-line bg-panel-alt"><span className="sr-only">Open</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const { requirement } = row;
          const active = requirement.id === selectedId;
          return (
            <tr
              key={requirement.id}
              data-req-row={requirement.id}
              tabIndex={0}
              aria-label={`${requirement.key ? requirement.key + ' ' : ''}${requirement.title}, ${STATE_LABEL[row.state]}`}
              onClick={() => onOpen(requirement.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(requirement.id); }
                if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) moveRowFocus(event);
              }}
              className={cx(
                'group cursor-pointer outline-none [&>td]:border-b [&>td]:border-line-soft',
                'focus-visible:bg-hover focus-visible:[&>td:first-child]:shadow-[inset_2px_0_0_var(--aa-accent)]',
                active ? 'bg-accent-soft/60 [&>td:first-child]:shadow-[inset_2px_0_0_var(--aa-accent)]' : row.state === 'uncovered' ? 'bg-warn-soft/30 hover:bg-hover' : 'hover:bg-hover',
              )}
            >
              <td className="py-2 pl-4 pr-3 align-top font-mono text-caption font-semibold text-text-dim">{requirement.key || <span className="text-text-mute">-</span>}</td>
              <td className="max-w-0 px-3 py-2 align-top">
                <span className="block truncate text-body-sm font-semibold text-text" title={requirement.title}>{requirement.title || 'Untitled requirement'}</span>
                {requirement.description ? <span className="block truncate text-caption text-text-mute" title={String(requirement.description)}>{String(requirement.description)}</span> : null}
              </td>
              <td className="px-3 py-2 text-right align-top font-mono text-caption tabular-nums text-text">{row.linked.length}</td>
              <td className="px-3 py-2 align-top">
                {row.state === 'uncovered'
                  ? <Badge tone={STATE_TONE.uncovered}>Uncovered</Badge>
                  : <OutcomeCell counts={row.counts} />}
              </td>
              <td className="px-3 py-2 align-top text-caption text-text-dim">{row.plans || <span className="text-text-mute">-</span>}</td>
              <td className="py-2 pr-3 align-top text-text-mute"><Icon name="chevronRight" size={13} className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
