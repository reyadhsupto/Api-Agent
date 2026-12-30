'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Checkbox, Input, Segmented } from '@/components/ui/primitives';
import {
  exampleGroupsByCollection, exampleGroupsByRevision, toggleGroup, type ExampleGroup,
} from '@/lib/caseGroups';
import { formatCount } from '@/lib/format';
import type { TestCase, TestCaseRevision } from '@/types/api';

/** Above this many chosen examples, say that the prompt may leave some out. */
const LARGE_SELECTION = 40;

/** Checkbox that can show a partly chosen group. */
function GroupCheckbox({ checked, partial, ...rest }: React.InputHTMLAttributes<HTMLInputElement> & { partial: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = partial; }, [partial]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      aria-checked={partial ? 'mixed' : checked}
      className="h-4 w-4 shrink-0 cursor-pointer accent-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      {...rest}
    />
  );
}

/** Short kind label for a case row. */
function kindOf(item: TestCase): string {
  if (item.case_kind === 'general') return 'General';
  if (item.is_flow || Array.isArray(item.steps)) return 'Flow';
  return 'Single';
}

/**
 * Choose example cases one by one, or a whole collection or revision at once.
 *
 * Groups can be ticked as a whole (a partly chosen group shows a dash) or
 * opened to tick single cases. Searching opens every group with a match, and
 * ticking a group then covers only its matching cases.
 *
 * @param props - Saved cases, revisions, collections, and the chosen IDs.
 * @returns Grouped example picker.
 */
export default function ExampleCasePicker({
  cases,
  revisions,
  testCollections,
  generalCollections,
  selected,
  onChange,
}: {
  cases: TestCase[];
  revisions: TestCaseRevision[];
  testCollections: Array<{ id: string; name: string }>;
  generalCollections: Array<{ id: string; name: string }>;
  /** Chosen case IDs, in the order they were chosen. */
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const [view, setView] = useState<'collection' | 'revision'>('collection');
  const [query, setQuery] = useState('');
  const [opened, setOpened] = useState<Set<string>>(new Set());

  const groups = useMemo<ExampleGroup[]>(() => (view === 'revision'
    ? exampleGroupsByRevision(cases, revisions)
    : exampleGroupsByCollection(cases, revisions, testCollections, generalCollections)
  ), [view, cases, revisions, testCollections, generalCollections]);

  const needle = query.trim().toLowerCase();
  const shown = needle
    ? groups
      .map((group) => ({ ...group, cases: group.cases.filter((item) => (item.name || '').toLowerCase().includes(needle)) }))
      .filter((group) => group.cases.length > 0)
    : groups;
  const chosen = new Set(selected);
  const total = groups.reduce((sum, group) => sum + group.cases.length, 0);

  /** Open or close one group. */
  const toggleOpen = (key: string) => setOpened((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return (
    <div className="flex flex-col gap-2">
      {revisions.length > 0 ? (
        <Segmented
          label="Group examples by"
          value={view}
          onChange={(id) => setView(id as 'collection' | 'revision')}
          items={[{ id: 'collection', label: 'Collections' }, { id: 'revision', label: 'Revisions' }]}
        />
      ) : null}
      {total > 8 ? (
        <Input
          type="search"
          value={query}
          className="h-8"
          placeholder="Filter cases by name"
          aria-label="Filter example cases"
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}

      <div className="aa-scroll flex max-h-[16rem] flex-col overflow-y-auto rounded-md border border-line bg-panel">
        {shown.length === 0 ? (
          <p className="px-2 py-1.5 text-caption text-text-mute">{needle ? 'No cases match the filter.' : 'No cases can be used as examples.'}</p>
        ) : null}
        {shown.map((group) => {
          const ids = group.cases.map((item) => item.id);
          const count = ids.filter((id) => chosen.has(id)).length;
          const all = count > 0 && count === ids.length;
          const open = Boolean(needle) || opened.has(group.key);
          return (
            <div key={group.key} className="border-b border-line-soft last:border-0">
              <div className="flex items-center gap-2 px-2 py-1.5 hover:bg-hover">
                <GroupCheckbox
                  checked={all}
                  partial={count > 0 && !all}
                  aria-label={(all ? 'Stop using ' : 'Use ') + 'all ' + formatCount(ids.length, 'case') + ' in ' + group.name + ' as examples'}
                  onChange={() => onChange(toggleGroup(selected, ids))}
                />
                <button
                  type="button"
                  aria-expanded={open}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  onClick={() => toggleOpen(group.key)}
                >
                  <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} className="shrink-0 text-text-mute" />
                  <span className="truncate text-caption font-semibold text-text">{group.name}</span>
                  {group.note ? (
                    <span className="shrink-0 text-micro uppercase tracking-label text-text-mute">{group.note}</span>
                  ) : null}
                  <span className="ml-auto shrink-0 text-micro text-text-mute">
                    {count ? String(count) + ' of ' + String(ids.length) : String(ids.length)}
                  </span>
                </button>
              </div>
              {open ? (
                <div className="flex flex-col pb-1">
                  {group.cases.map((item) => (
                    <label key={item.id} className="flex cursor-pointer items-center gap-2 py-1 pl-7 pr-2 text-caption text-text-dim hover:bg-hover">
                      <Checkbox
                        checked={chosen.has(item.id)}
                        aria-label={'Use ' + item.name + ' as an example'}
                        onChange={() => onChange(chosen.has(item.id) ? selected.filter((id) => id !== item.id) : [...selected, item.id])}
                      />
                      <span className="min-w-0 flex-1 truncate">{item.name}</span>
                      <span className="shrink-0 text-micro text-text-mute">{kindOf(item)}</span>
                    </label>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 text-caption text-text-mute">
        <span className="flex-1">{selected.length ? formatCount(selected.length, 'example') + ' chosen' : 'No examples chosen'}</span>
        {selected.length ? (
          <button type="button" className="font-semibold text-accent hover:underline" onClick={() => onChange([])}>Clear</button>
        ) : null}
      </div>
      {selected.length > LARGE_SELECTION ? (
        <p className="text-caption text-warn">
          Large example sets may not all fit: examples are sent in the order chosen until the prompt size limit is reached.
        </p>
      ) : null}
    </div>
  );
}
