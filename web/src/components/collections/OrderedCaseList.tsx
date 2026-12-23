'use client';

import Link from 'next/link';
import React, { useState } from 'react';

import { methodTextClass } from '@/components/api-workspace/draft';
import { caseMeta } from '@/components/bugs/CasePicker';
import Icon from '@/components/ui/Icon';
import { Badge, Button, Checkbox, IconButton, Input, cx } from '@/components/ui/primitives';
import { formatCount } from '@/lib/format';
import { outcomeTone } from '@/lib/testcases';
import type { TestCase } from '@/types/api';

/** Short label for what kind of case a row is, with its colour. */
function kindLabel(testCase: TestCase | undefined): { text: string; className: string } {
  if (!testCase) return { text: '—', className: 'text-text-mute' };
  if (testCase.case_kind === 'general') return { text: 'MANUAL', className: 'text-info' };
  if (testCase.is_flow) return { text: 'FLOW', className: 'text-accent' };
  const method = String(testCase.request?.method || 'API').toUpperCase();
  return { text: method, className: methodTextClass(method) };
}

/** Human label for a latest execution status. */
function outcomeLabel(status: string | undefined): string {
  if (!status) return 'Not run';
  const text = status.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Render an ordered list of cases that can be reordered, filtered and trimmed.
 *
 * Rows can be dragged, or moved with Alt and the arrow keys while focused.
 * Checked rows can be moved to the top or removed together. Each row shows
 * the case kind, name, where it comes from, and its latest outcome.
 *
 * @param props - Ordered IDs, case lookup, latest statuses, and change handler.
 * @returns Case list element.
 */
export default function OrderedCaseList({
  caseIds,
  caseById,
  statuses,
  onChange,
  empty,
  ordered = true,
  label,
}: {
  caseIds: string[];
  caseById: Map<string, TestCase>;
  statuses: Record<string, string>;
  onChange: (ids: string[]) => void;
  /** Shown when the list has no cases. */
  empty: React.ReactNode;
  /** Whether order matters; hides positions and reordering when false. */
  ordered?: boolean;
  /** Accessible name of the list. */
  label: string;
}) {
  const [filter, setFilter] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  const needle = filter.trim().toLowerCase();
  const rows = caseIds
    .map((id, index) => ({ id, index, item: caseById.get(id) }))
    .filter((row) => !needle
      || (row.item?.name || '').toLowerCase().includes(needle)
      || (row.item ? caseMeta(row.item) : '').toLowerCase().includes(needle));
  const canReorder = ordered && !needle;
  const liveChecked = caseIds.filter((id) => checked.has(id));
  const allShownChecked = rows.length > 0 && rows.every((row) => checked.has(row.id));

  /** Move one case to another position and keep focus on it. */
  const move = (from: number, to: number, refocus = false) => {
    if (from === to || to < 0 || to >= caseIds.length) return;
    const next = [...caseIds];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onChange(next);
    if (refocus) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-case-row="${CSS.escape(moved)}"]`)?.focus());
    }
  };

  /** Check or uncheck one row. */
  const toggle = (id: string) => setChecked((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  /** Remove the given cases from the list. */
  const remove = (ids: string[]) => {
    const drop = new Set(ids);
    onChange(caseIds.filter((id) => !drop.has(id)));
    setChecked((current) => new Set([...current].filter((id) => !drop.has(id))));
  };

  if (!caseIds.length) return <>{empty}</>;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <Checkbox
          aria-label="Select all shown cases"
          className="ml-2.5"
          checked={allShownChecked}
          onChange={() => setChecked(allShownChecked ? new Set() : new Set(rows.map((row) => row.id)))}
        />
        {liveChecked.length ? (
          <>
            <span className="text-caption font-semibold text-text">{liveChecked.length} selected</span>
            {ordered ? (
              <Button small tone="ghost" icon="arrowUp" onClick={() => {
                const picked = new Set(liveChecked);
                onChange([...caseIds.filter((id) => picked.has(id)), ...caseIds.filter((id) => !picked.has(id))]);
              }}>
                Move to top
              </Button>
            ) : null}
            <Button small tone="ghost" icon="trash" onClick={() => remove(liveChecked)}>Remove</Button>
            <Button small tone="ghost" onClick={() => setChecked(new Set())}>Clear</Button>
          </>
        ) : (
          <span className="text-caption text-text-mute">
            {formatCount(caseIds.length, 'case')}
            {ordered && caseIds.length > 1 ? ' · drag rows or press Alt and the arrow keys to reorder' : ''}
          </span>
        )}
        {caseIds.length > 8 ? (
          <div className="relative ml-auto w-56">
            <Icon name="filter" size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-mute" />
            <Input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter cases"
              aria-label="Filter cases"
              className="!h-7 pl-7 text-caption"
            />
          </div>
        ) : null}
      </div>

      <ol aria-label={label} className="overflow-hidden rounded-md border border-line bg-panel">
        {rows.map(({ id, index, item }) => {
          const kind = kindLabel(item);
          const status = statuses[id];
          const name = item?.name || 'Case no longer saved';
          return (
            <li
              key={id}
              data-case-row={id}
              tabIndex={0}
              draggable={canReorder}
              aria-label={`${ordered ? `${index + 1}. ` : ''}${name}`}
              onDragStart={(event) => {
                setDragFrom(index);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', id);
              }}
              onDragOver={(event) => {
                if (dragFrom === null) return;
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                setDropAt(event.clientY < rect.top + rect.height / 2 ? index : index + 1);
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragFrom !== null && dropAt !== null) move(dragFrom, dropAt > dragFrom ? dropAt - 1 : dropAt);
                setDragFrom(null);
                setDropAt(null);
              }}
              onDragEnd={() => { setDragFrom(null); setDropAt(null); }}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.altKey && canReorder && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                  event.preventDefault();
                  move(index, index + (event.key === 'ArrowUp' ? -1 : 1), true);
                  return;
                }
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  const sibling = event.key === 'ArrowUp' ? event.currentTarget.previousElementSibling : event.currentTarget.nextElementSibling;
                  (sibling as HTMLElement | null)?.focus();
                }
                if (event.key === ' ') {
                  event.preventDefault();
                  toggle(id);
                }
                if (event.key === 'Delete' || event.key === 'Backspace') {
                  event.preventDefault();
                  remove([id]);
                }
              }}
              className={cx(
                'group relative flex min-h-10 items-center gap-2 border-b border-line-soft px-2.5 py-1 outline-none last:border-b-0',
                'focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40',
                checked.has(id) ? 'bg-accent-soft/50' : 'hover:bg-hover/60',
                dragFrom === index && 'opacity-40',
              )}
            >
              {dropAt === index && dragFrom !== null ? <span aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 bg-accent" /> : null}
              {dropAt === index + 1 && dragFrom !== null && index === caseIds.length - 1 ? <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-accent" /> : null}
              <Checkbox aria-label={'Select ' + name} checked={checked.has(id)} onChange={() => toggle(id)} />
              {ordered ? (
                <>
                  <span className="w-7 shrink-0 text-right font-mono text-micro tabular-nums text-text-mute">{index + 1}</span>
                  <span
                    aria-hidden="true"
                    className={cx('inline-flex shrink-0 text-text-mute', canReorder ? 'cursor-grab opacity-50 group-hover:opacity-100' : 'opacity-20')}
                  >
                    <Icon name="more" size={13} />
                  </span>
                </>
              ) : null}
              <span className={cx('w-14 shrink-0 font-mono text-micro font-bold', kind.className)}>{kind.text}</span>
              <span className="min-w-0 flex-1">
                <span className={cx('block truncate text-caption font-semibold', item ? 'text-text' : 'italic text-text-mute')} title={name}>{name}</span>
                {item ? <span className="block truncate text-micro text-text-mute">{caseMeta(item)}</span> : null}
              </span>
              <Badge tone={status ? outcomeTone(status) : 'neutral'} dot={Boolean(status)} className="shrink-0">
                {outcomeLabel(status)}
              </Badge>
              <span className="pointer-events-none absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center rounded-md border border-line bg-panel opacity-0 shadow-1 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-focus-visible:pointer-events-auto group-focus-visible:opacity-100">
                {item ? (
                  <Link
                    href={'/workspace/test-cases?case=' + encodeURIComponent(id)}
                    title="Open in Test Cases"
                    aria-label={'Open ' + name + ' in Test Cases'}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-mute hover:bg-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    <Icon name="external" size={13} />
                  </Link>
                ) : null}
                <IconButton icon="close" label={'Remove ' + name} className="!h-7 !w-7 hover:text-bad" onClick={() => remove([id])} />
              </span>
            </li>
          );
        })}
        {!rows.length ? <li className="px-3 py-6 text-center text-caption text-text-mute">No cases match the filter.</li> : null}
      </ol>
    </div>
  );
}
