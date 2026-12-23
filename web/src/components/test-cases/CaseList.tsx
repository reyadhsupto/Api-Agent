'use client';

import React, { useRef, useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Button, cx } from '@/components/ui/primitives';
import { formatCount } from '@/lib/format';
import type { TestCase } from '@/types/api';

import CaseRow from './CaseRow';
import type { Density } from './useCaseFilters';
import type { CaseGroup } from './useTestCaseWorkspace';

const PAGE_SIZE = 200;

export interface CaseListProps {
  groups: CaseGroup[];
  density: Density;
  onDensityChange: (value: Density) => void;
  statusOf: (item: TestCase) => string;
  lastRunAt: Record<string, string>;
  activeId: string | null;
  selected: Set<string>;
  newIds: Set<string>;
  runningIds: Set<string>;
  isHistorical: (item: TestCase) => boolean;
  onOpen: (id: string) => void;
  /** Close the open case (Escape). */
  onClose: () => void;
  /** Check or uncheck these cases. */
  onSelectChange: (ids: string[], checked: boolean) => void;
  onRun: (item: TestCase) => void;
}

/**
 * Render the grouped, keyboard-driven case list.
 *
 * The list is a single tab stop with roving focus: Up and Down move, Home and
 * End jump, Enter opens the case, Space checks it, Shift+Space or Shift+click
 * checks a range, and Escape closes the open case. Groups collapse from their
 * headers. The first 200 rows render, and more load on request, so very large
 * projects stay responsive without a virtualisation library.
 *
 * @param props - Groups, display state, and handlers.
 * @returns List element.
 */
export default function CaseList({
  groups, density, onDensityChange, statusOf, lastRunAt, activeId, selected, newIds, runningIds, isHistorical,
  onOpen, onClose, onSelectChange, onRun,
}: CaseListProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const holder = useRef<HTMLDivElement>(null);

  // Rows in display order, skipping collapsed groups, capped at the render limit.
  const flat: TestCase[] = [];
  groups.forEach((group) => {
    if (!collapsed.has(group.id)) flat.push(...group.cases);
  });
  const rendered = flat.slice(0, limit);
  const renderedIds = new Set(rendered.map((item) => item.id));
  const allIds = groups.flatMap((group) => group.cases.map((item) => item.id));
  const checkedCount = allIds.filter((id) => selected.has(id)).length;

  const tabStop = (focusedId && renderedIds.has(focusedId) ? focusedId : null)
    || (activeId && renderedIds.has(activeId) ? activeId : null)
    || rendered[0]?.id
    || null;

  /** Move keyboard focus to a row and scroll it into view. */
  const focusRow = (id: string) => {
    setFocusedId(id);
    const row = holder.current?.querySelector<HTMLElement>(`[data-case-id="${CSS.escape(id)}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  };

  /** Check one row, or every row between the last checked row and this one. */
  const toggleSelect = (id: string, range: boolean) => {
    const checked = !selected.has(id);
    if (range && anchor.current) {
      const from = rendered.findIndex((item) => item.id === anchor.current);
      const to = rendered.findIndex((item) => item.id === id);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        onSelectChange(rendered.slice(start, end + 1).map((item) => item.id), checked);
        anchor.current = id;
        return;
      }
    }
    anchor.current = id;
    onSelectChange([id], checked);
  };

  /** Handle list navigation keys on the focused row. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const id = target.dataset?.caseId;
    if (!id) return;
    const index = rendered.findIndex((item) => item.id === id);
    const move = (next: number) => {
      const row = rendered[Math.max(0, Math.min(rendered.length - 1, next))];
      if (row) focusRow(row.id);
    };
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); move(index + 1); break;
      case 'ArrowUp': event.preventDefault(); move(index - 1); break;
      case 'Home': event.preventDefault(); move(0); break;
      case 'End': event.preventDefault(); move(rendered.length - 1); break;
      case 'PageDown': event.preventDefault(); move(index + 10); break;
      case 'PageUp': event.preventDefault(); move(index - 10); break;
      case 'Enter': event.preventDefault(); onOpen(id); break;
      case ' ': event.preventDefault(); toggleSelect(id, event.shiftKey); break;
      case 'Escape':
        if (activeId) { event.preventDefault(); onClose(); }
        break;
      default:
    }
  };

  /** Collapse or expand one group. */
  const toggleGroup = (id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  // Each group's rendered rows, sharing one row budget across groups.
  const slices = groups.reduce<{ used: number; rows: TestCase[][] }>((acc, group) => {
    const rows = collapsed.has(group.id) ? [] : group.cases.slice(0, Math.max(0, limit - acc.used));
    return { used: acc.used + rows.length, rows: [...acc.rows, rows] };
  }, { used: 0, rows: [] }).rows;

  return (
    <div ref={holder} className="@container rounded-lg border border-line bg-panel shadow-1">
      <div className="flex items-center gap-2.5 rounded-t-lg border-b border-line bg-panel-alt pl-3 pr-2 py-1 text-micro font-semibold uppercase tracking-label text-text-mute">
        <input
          type="checkbox"
          checked={allIds.length > 0 && checkedCount === allIds.length}
          ref={(element) => { if (element) element.indeterminate = checkedCount > 0 && checkedCount < allIds.length; }}
          aria-label={checkedCount === allIds.length ? 'Uncheck all matching cases' : 'Check all ' + String(allIds.length) + ' matching cases'}
          onChange={() => onSelectChange(allIds, checkedCount !== allIds.length)}
          className="h-4 w-4 shrink-0 cursor-pointer accent-accent"
        />
        <span className="w-2 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1">Case</span>
        <span className="hidden w-14 shrink-0 @md:inline">Kind</span>
        <span className="hidden w-16 shrink-0 @lg:inline">Type</span>
        <span className="hidden w-40 shrink-0 @3xl:inline">Tags</span>
        <span className="hidden w-16 shrink-0 text-right @lg:inline">Last run</span>
        <button
          type="button"
          aria-label={density === 'compact' ? 'Show case overviews (comfortable rows)' : 'Hide case overviews (compact rows)'}
          aria-pressed={density === 'comfortable'}
          title={density === 'compact' ? 'Comfortable rows' : 'Compact rows'}
          onClick={() => onDensityChange(density === 'compact' ? 'comfortable' : 'compact')}
          className="inline-flex h-6 w-7 shrink-0 items-center justify-center rounded text-text-mute hover:bg-hover hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Icon name="layers" size={13} />
        </button>
      </div>
      <div
        role="listbox"
        aria-multiselectable="true"
        aria-label="Test cases"
        onKeyDown={onKeyDown}
      >
        {groups.map((group, groupIndex) => {
          const isCollapsed = collapsed.has(group.id);
          const rows = slices[groupIndex];
          if (!isCollapsed && rows.length === 0) return null;
          const failed = group.cases.filter((item) => statusOf(item) === 'failed').length;
          return (
            <section key={group.id} role="group" aria-label={group.title}>
              <button
                type="button"
                tabIndex={-1}
                aria-expanded={!isCollapsed}
                onClick={() => toggleGroup(group.id)}
                className="sticky top-0 z-[5] flex w-full items-center gap-2 border-b border-line-soft bg-panel/95 px-3 py-1.5 text-left backdrop-blur hover:bg-hover"
              >
                <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={13} className="text-text-mute" />
                <span className="min-w-0 flex-1 truncate text-caption font-semibold text-text-dim">{group.title}</span>
                {failed ? <span className="text-micro font-semibold text-bad">{String(failed) + ' failed'}</span> : null}
                <span className="text-micro tabular-nums text-text-mute">{formatCount(group.cases.length, 'case')}</span>
              </button>
              {rows.map((item) => (
                <CaseRow
                  key={item.id}
                  testCase={item}
                  status={statusOf(item)}
                  lastRunAt={lastRunAt[item.id]}
                  density={density}
                  active={item.id === activeId}
                  focused={item.id === tabStop}
                  selected={selected.has(item.id)}
                  historical={isHistorical(item)}
                  isNew={newIds.has(item.id)}
                  running={runningIds.has(item.id)}
                  onOpen={() => { setFocusedId(item.id); onOpen(item.id); }}
                  onToggleSelect={(range) => toggleSelect(item.id, range)}
                  onRun={() => onRun(item)}
                  onFocusRow={() => setFocusedId(item.id)}
                />
              ))}
            </section>
          );
        })}
      </div>
      {flat.length > rendered.length ? (
        <div className={cx('flex items-center justify-center gap-3 px-3 py-2.5')}>
          <span className="text-caption text-text-mute">
            {'Showing ' + String(rendered.length) + ' of ' + String(flat.length)}
          </span>
          <Button small onClick={() => setLimit((value) => value + PAGE_SIZE)}>
            {'Show ' + String(Math.min(PAGE_SIZE, flat.length - rendered.length)) + ' more'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
