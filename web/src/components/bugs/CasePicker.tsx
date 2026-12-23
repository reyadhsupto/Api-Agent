'use client';

import React, { useMemo, useState } from 'react';

import { Button, Checkbox, IconButton, Input, Select, cx } from '@/components/ui/primitives';
import { formatCount } from '@/lib/format';
import type { Project, TestCase } from '@/types/api';

/** Where cases are picked from. */
type SourceKind = 'all' | 'revision' | 'general' | 'test' | 'api' | 'suite' | 'run';

const SOURCE_LABEL: Record<SourceKind, string> = {
  all: 'All current cases', revision: 'Revision', general: 'General collection', test: 'Test-case collection',
  api: 'API collection', suite: 'Suite', run: 'Test run',
};

/** A run as the picker needs it: its name and cases. */
export interface PickerRun { id: string; name: string; case_ids?: string[] }

/** Endpoint IDs a case uses, for matching API collections. */
function endpointIds(testCase: TestCase): string[] {
  const ids = testCase.source_endpoint_id ? [String(testCase.source_endpoint_id)] : [];
  for (const step of testCase.steps || []) {
    const id = step.endpoint_id ?? step.endpoint?.id;
    if (id) ids.push(String(id));
  }
  return ids;
}

/** One line about where a case comes from. */
export function caseMeta(testCase: TestCase): string {
  if (testCase.case_kind === 'general') return `Manual · ${testCase.case_collection_name || 'General scenarios'}`;
  if (testCase.is_flow) return `Flow · ${(testCase.steps || []).length} steps`;
  return `${testCase.request?.method || 'API'} · ${testCase.source_endpoint_name || testCase.request?.url || 'Saved case'}`;
}

/**
 * Pick test cases to link to a bug, from all current cases or from one
 * revision, collection, suite, or test run, with search and select-all.
 *
 * @param props - Project data, extra sources, and the selection.
 * @returns Picker element.
 */
export default function CasePicker({
  project, testCollections, runs, selected, onChange, locked = [], lockedLabel = 'already linked', onPick,
}: {
  project: Project | null;
  testCollections: Array<{ id: string; name: string }>;
  runs: PickerRun[];
  selected: string[];
  onChange: (ids: string[]) => void;
  /** Cases shown ticked and disabled, such as cases already in a run. */
  locked?: string[];
  lockedLabel?: string;
  /** Called with the source's label, such as "Suite: Refunds", when cases are picked from it. */
  onPick?: (source: string) => void;
}) {
  const [kind, setKind] = useState<SourceKind>('all');
  const [sourceId, setSourceId] = useState('');
  const [search, setSearch] = useState('');

  const allCases = useMemo(() => project?.test_cases || [], [project?.test_cases]);
  const byId = useMemo(() => new Map(allCases.map((item) => [item.id, item])), [allCases]);
  const generalCollections = useMemo(() => {
    const names = new Map<string, string>();
    (project?.general_case_collections || []).forEach((item) => names.set(item.id, item.name));
    allCases.filter((item) => item.case_kind === 'general').forEach((item) => {
      const id = item.case_collection_id || '__general_scenarios__';
      if (!names.has(id)) names.set(id, item.case_collection_name || 'General scenarios');
    });
    return [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [project?.general_case_collections, allCases]);

  const sources = useMemo<Array<{ id: string; name: string }>>(() => {
    if (kind === 'revision') return [...(project?.test_case_revisions || [])].sort((a, b) => Number(b.ordinal || 0) - Number(a.ordinal || 0)).map((item) => ({ id: item.id, name: item.label }));
    if (kind === 'general') return generalCollections;
    if (kind === 'test') return testCollections;
    if (kind === 'api') return (project?.collections || []).map((item) => ({ id: item.id, name: item.name }));
    if (kind === 'suite') return (project?.test_runs || []).map((item) => ({ id: item.id, name: item.name }));
    if (kind === 'run') return runs.map((item) => ({ id: item.id, name: item.name }));
    return [];
  }, [kind, project?.test_case_revisions, project?.collections, project?.test_runs, generalCollections, testCollections, runs]);

  const sourceCases = useMemo<TestCase[]>(() => {
    const pick = (ids: string[]) => [...new Set(ids)].map((id) => byId.get(id)).filter((item): item is TestCase => Boolean(item));
    if (kind === 'all') return allCases.filter((item) => !item.superseded_by_activity_id);
    if (!sourceId) return [];
    if (kind === 'revision') {
      const revision = project?.test_case_revisions?.find((item) => item.id === sourceId);
      return pick([...(revision?.case_ids || []).map(String), ...allCases.filter((item) => item.revision_id === sourceId).map((item) => item.id)]);
    }
    if (kind === 'general') return allCases.filter((item) => item.case_kind === 'general' && (item.case_collection_id || '__general_scenarios__') === sourceId && !item.superseded_by_activity_id);
    if (kind === 'test') return allCases.filter((item) => item.test_collection_id === sourceId && !item.superseded_by_activity_id);
    if (kind === 'api') {
      const endpoints = new Set((project?.endpoints || []).filter((item) => item.collection_id === sourceId).map((item) => item.id));
      return allCases.filter((item) => !item.superseded_by_activity_id && endpointIds(item).some((id) => endpoints.has(id)));
    }
    if (kind === 'suite') return pick((project?.test_runs || []).find((item) => item.id === sourceId)?.case_ids || []);
    return pick(runs.find((item) => item.id === sourceId)?.case_ids || []);
  }, [kind, sourceId, allCases, byId, project?.test_case_revisions, project?.endpoints, project?.test_runs, runs]);

  const needle = search.trim().toLowerCase();
  const shown = needle ? sourceCases.filter((item) => item.name.toLowerCase().includes(needle) || caseMeta(item).toLowerCase().includes(needle)) : sourceCases;
  const chosen = new Set(selected);
  const lockedSet = new Set(locked);
  const pickable = shown.filter((item) => !lockedSet.has(item.id));
  const allShownChosen = pickable.length > 0 && pickable.every((item) => chosen.has(item.id));
  const sourceLabel = kind === 'all' ? SOURCE_LABEL.all : `${SOURCE_LABEL[kind]}: ${sources.find((item) => item.id === sourceId)?.name || ''}`;
  const selectedCases = selected.map((id) => ({ id, name: byId.get(id)?.name || 'Case no longer saved' }));

  /** Add or remove one case. */
  function toggle(id: string) {
    if (!chosen.has(id)) onPick?.(sourceLabel);
    onChange(chosen.has(id) ? selected.filter((value) => value !== id) : [...selected, id]);
  }

  /** Add every shown case, or remove them all when they are all chosen. */
  function toggleShown() {
    const ids = pickable.map((item) => item.id);
    if (!allShownChosen) onPick?.(sourceLabel);
    onChange(allShownChosen ? selected.filter((id) => !ids.includes(id)) : [...new Set([...selected, ...ids])]);
  }

  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-[11rem_minmax(0,1fr)]">
        <Select value={kind} aria-label="Pick cases from" onChange={(event) => { setKind(event.target.value as SourceKind); setSourceId(''); }}>
          {(Object.keys(SOURCE_LABEL) as SourceKind[]).map((item) => <option key={item} value={item}>{SOURCE_LABEL[item]}</option>)}
        </Select>
        {kind === 'all' ? (
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search cases" aria-label="Search cases" />
        ) : (
          <Select value={sourceId} aria-label={SOURCE_LABEL[kind]} onChange={(event) => setSourceId(event.target.value)}>
            <option value="">{sources.length ? `Choose a ${SOURCE_LABEL[kind].toLowerCase()}` : `No ${SOURCE_LABEL[kind].toLowerCase()} yet`}</option>
            {sources.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        )}
      </div>
      {kind !== 'all' && sourceId ? <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search these cases" aria-label="Search cases" className="h-8" /> : null}
      <div className="rounded-md border border-line">
        <div className="flex items-center gap-2 border-b border-line-soft px-3 py-1.5 text-micro text-text-mute">
          <Checkbox aria-label="Select all shown cases" checked={allShownChosen} disabled={!pickable.length} onChange={toggleShown} />
          <span className="flex-1">{kind !== 'all' && !sourceId ? 'Choose a source to see its cases' : formatCount(shown.length, 'case')}</span>
          {lockedSet.size && shown.length !== pickable.length ? <span>{shown.length - pickable.length} {lockedLabel}</span> : null}
          {selected.length ? <span className="font-semibold text-accent">{selected.length} chosen</span> : null}
        </div>
        <ul className="aa-scroll max-h-56 divide-y divide-line-soft overflow-y-auto">
          {shown.map((item) => {
            const isLocked = lockedSet.has(item.id);
            return (
              <li key={item.id}>
                <label className={cx('flex items-center gap-2 px-3 py-1.5', isLocked ? 'cursor-default opacity-60' : 'cursor-pointer', chosen.has(item.id) && 'bg-accent-soft/40')}>
                  <Checkbox checked={isLocked || chosen.has(item.id)} disabled={isLocked} onChange={() => toggle(item.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-caption font-semibold text-text">{item.name}</span>
                    <span className="block truncate text-micro text-text-mute">{caseMeta(item)}{item.superseded_by_activity_id ? ' · older version' : ''}{isLocked ? ` · ${lockedLabel}` : ''}</span>
                  </span>
                </label>
              </li>
            );
          })}
          {(kind === 'all' || sourceId) && !shown.length ? <li className="px-3 py-4 text-center text-caption text-text-mute">No cases match.</li> : null}
        </ul>
      </div>
      {selectedCases.length ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {selectedCases.slice(0, 12).map((item) => (
            <span key={item.id} className="inline-flex max-w-full items-center gap-1 rounded-pill border border-line bg-panel-alt py-0.5 pl-2.5 pr-1 text-micro text-text">
              <span className="truncate">{item.name}</span>
              <IconButton icon="close" label={`Unlink ${item.name}`} className="h-5! w-5!" onClick={() => toggle(item.id)} />
            </span>
          ))}
          {selectedCases.length > 12 ? <span className="text-micro text-text-mute">and {selectedCases.length - 12} more</span> : null}
          <Button small tone="ghost" onClick={() => onChange([])}>Clear</Button>
        </div>
      ) : null}
    </div>
  );
}
