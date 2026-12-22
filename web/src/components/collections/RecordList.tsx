'use client';

import React from 'react';

import Icon from '@/components/ui/Icon';
import { IconButton, Input, Skeleton, cx } from '@/components/ui/primitives';

/** One row of a record list. */
export interface RecordListItem {
  id: string;
  name: string;
  /** Second line, such as a case count and update time. */
  meta: React.ReactNode;
  /** Right-aligned marker, such as a status badge or count. */
  aside?: React.ReactNode;
  /** Mark rows with unsaved changes. */
  dirty?: boolean;
  /** Muted styling for drafts not saved yet. */
  draft?: boolean;
}

/** Focus the search box of the record list on the page. */
export function focusRecordSearch(): void {
  document.querySelector<HTMLInputElement>('[data-record-search]')?.focus();
}

/**
 * Render the searchable list pane of a list and detail page.
 *
 * Rows are one tab stop: the arrow keys move between them, Home and End jump
 * to the ends, and Enter or a click selects.
 *
 * @param props - Heading, rows, selection, search and create handlers.
 * @returns List pane element.
 */
export default function RecordList({
  title,
  count,
  createLabel,
  onCreate,
  search,
  onSearch,
  searchPlaceholder,
  filters,
  items,
  selectedId,
  onSelect,
  loading,
  empty,
  footer,
}: {
  title: string;
  count: number;
  createLabel: string;
  onCreate: () => void;
  search: string;
  onSearch: (value: string) => void;
  searchPlaceholder: string;
  /** Controls placed under the search box. */
  filters?: React.ReactNode;
  items: RecordListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  loading?: boolean;
  /** Shown when there are no rows. */
  empty: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const focusId = items.some((item) => item.id === selectedId) ? selectedId : items[0]?.id;

  /** Move focus between rows with the arrow keys. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-record-row]'));
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = Math.min(rows.length - 1, index + 1);
    if (event.key === 'ArrowUp') next = Math.max(0, index - 1);
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = rows.length - 1;
    if (next < 0) return;
    event.preventDefault();
    rows.forEach((row, rowIndex) => { row.tabIndex = rowIndex === next ? 0 : -1; });
    rows[next]?.focus();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-line px-2.5 pb-2 pt-2">
        <div className="flex h-7 items-center gap-1.5">
          <h2 className="text-body-sm font-bold text-text">{title}</h2>
          <span className="text-caption text-text-mute">{count}</span>
          <IconButton icon="plus" label={createLabel} className="ml-auto !h-7 !w-7" onClick={onCreate} />
        </div>
        <div className="relative">
          <Icon name="search" size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-mute" />
          <Input
            data-record-search=""
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && search) {
                event.preventDefault();
                onSearch('');
              }
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                document.querySelector<HTMLButtonElement>('[data-record-row][tabindex="0"]')?.focus();
              }
            }}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className="!h-8 pl-7 pr-7 text-caption"
          />
          <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-line px-1 font-mono text-micro text-text-mute">/</kbd>
        </div>
        {filters}
      </div>

      <div className="aa-scroll min-h-0 flex-1 overflow-y-auto py-1">
        {loading ? (
          <div className="space-y-1.5 px-2.5 py-1" role="status" aria-label="Loading">
            {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-10 w-full" />)}
          </div>
        ) : items.length ? (
          <ul role="list" aria-label={title} onKeyDown={onKeyDown}>
            {items.map((item) => {
              const active = item.id === selectedId;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    data-record-row=""
                    tabIndex={item.id === focusId ? 0 : -1}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onSelect(item.id)}
                    className={cx(
                      'relative flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left outline-none transition-colors',
                      'focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40',
                      active ? 'bg-accent-soft' : 'hover:bg-hover',
                    )}
                  >
                    {active ? <span aria-hidden="true" className="absolute inset-y-1 left-0 w-[3px] rounded-r bg-accent" /> : null}
                    <span className="min-w-0 flex-1">
                      <span className={cx('flex items-center gap-1.5 truncate text-caption font-semibold', item.draft ? 'italic text-text-dim' : 'text-text')}>
                        <span className="truncate">{item.name}</span>
                        {item.dirty ? <span aria-label="Unsaved changes" className="h-1.5 w-1.5 shrink-0 rounded-pill bg-accent" /> : null}
                      </span>
                      <span className="block truncate text-micro text-text-mute">{item.meta}</span>
                    </span>
                    {item.aside ? <span className="shrink-0">{item.aside}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="px-3 py-6 text-center text-caption text-text-mute">{empty}</div>
        )}
      </div>
      {footer}
    </div>
  );
}
