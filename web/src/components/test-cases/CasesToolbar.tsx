'use client';

import React, { useEffect, useRef, useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Button, Segmented, Select, cx } from '@/components/ui/primitives';
import type { Collection, TestCaseRevision } from '@/types/api';

import type { CaseFilters, KindFilter } from './useCaseFilters';
import type { StatusCounts } from './useTestCaseWorkspace';

export interface CasesToolbarProps {
  filters: CaseFilters;
  setFilters: (patch: Partial<CaseFilters>) => void;
  counts: StatusCounts;
  revisions: TestCaseRevision[];
  generalCollections: Array<{ id: string; name: string }>;
  testCollections: Array<{ id: string; name: string }>;
  collections: Collection[];
  filtersActive: boolean;
  onClearFilters: () => void;
}

const FILTER_SELECT = 'h-8 py-0 text-caption';

/**
 * Render the result segment, search, and filters above the list.
 *
 * The result segment doubles as the result filter and shows counts for the
 * other filters. Search waits 150 ms after typing before it filters, and `/`
 * focuses it from anywhere on the page outside a text field.
 *
 * @param props - Filters, counts, and filter options.
 * @returns Toolbar element.
 */
export default function CasesToolbar({
  filters, setFilters, counts, revisions, generalCollections, testCollections, collections,
  filtersActive, onClearFilters,
}: CasesToolbarProps) {
  const [query, setQuery] = useState(filters.q);
  const [lastUrlQuery, setLastUrlQuery] = useState(filters.q);
  const search = useRef<HTMLInputElement>(null);

  // Follow the URL when it changes from outside the box (Clear filters, Back).
  if (filters.q !== lastUrlQuery) {
    setLastUrlQuery(filters.q);
    setQuery(filters.q);
  }

  useEffect(() => {
    if (query === filters.q) return undefined;
    const timer = window.setTimeout(() => setFilters({ q: query }), 150);
    return () => window.clearTimeout(timer);
  }, [query, filters.q, setFilters]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      search.current?.focus();
      search.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Segmented
        label="Filter by latest result"
        value={filters.result}
        onChange={(id) => setFilters({ result: id })}
        items={[
          { id: 'All', label: 'All', count: counts.all },
          { id: 'passed', label: 'Passed', count: counts.passed, tone: 'ok' },
          { id: 'failed', label: 'Failed', count: counts.failed, tone: 'bad' },
          { id: 'error', label: 'Error', count: counts.error, tone: 'warn' },
          { id: 'not_run', label: 'Not run', count: counts.not_run, tone: 'neutral' },
        ]}
      />
      <label className="relative flex min-w-[12rem] flex-1 items-center">
        <span className="sr-only">Search cases</span>
        <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 text-text-mute" />
        <input
          ref={search}
          type="search"
          value={query}
          placeholder="Search cases"
          title="Matches the name, case code, tags, requirement references, and request URL"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.preventDefault();
              setQuery('');
              setFilters({ q: '' });
            }
          }}
          className={cx(
            'h-8 w-full rounded-md border border-line-strong bg-panel-alt pl-8 pr-8 text-body-sm text-text',
            'placeholder:text-text-mute hover:border-line-contrast focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25',
          )}
        />
        <kbd aria-hidden="true" className="pointer-events-none absolute right-2 rounded border border-line px-1 font-mono text-micro text-text-mute">/</kbd>
      </label>
      <div className="w-36 shrink-0">
        <Select value={filters.rev} aria-label="Revision" className={FILTER_SELECT} onChange={(event) => setFilters({ rev: event.target.value })}>
          <option value="latest">Latest revision</option>
          <option value="all">All revisions</option>
          <option value="unversioned">Unversioned</option>
          {revisions.map((revision) => <option key={revision.id} value={revision.id}>{revision.label}</option>)}
        </Select>
      </div>
      <div className="w-36 shrink-0">
        <Select value={filters.col} aria-label="Collection" className={FILTER_SELECT} onChange={(event) => setFilters({ col: event.target.value })}>
          <option value="All">All collections</option>
          {generalCollections.length ? (
            <optgroup label="General">
              {generalCollections.map((item) => <option key={'g' + item.id} value={'general:' + item.id}>{item.name}</option>)}
            </optgroup>
          ) : null}
          {testCollections.length ? (
            <optgroup label="Test case collections">
              {testCollections.map((item) => <option key={'c' + item.id} value={'case:' + item.id}>{item.name}</option>)}
            </optgroup>
          ) : null}
          {collections.length ? (
            <optgroup label="API collections">
              {collections.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </optgroup>
          ) : null}
        </Select>
      </div>
      <div className="w-28 shrink-0">
        <Select value={filters.kind} aria-label="Kind" className={FILTER_SELECT} onChange={(event) => setFilters({ kind: event.target.value as KindFilter })}>
          <option value="all">All kinds</option>
          <option value="api">API</option>
          <option value="flow">Flow</option>
          <option value="manual">Manual</option>
        </Select>
      </div>
      {filtersActive ? <Button small tone="ghost" icon="close" onClick={onClearFilters}>Clear</Button> : null}
    </div>
  );
}
