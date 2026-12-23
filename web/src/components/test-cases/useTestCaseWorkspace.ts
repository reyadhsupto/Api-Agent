'use client';

import type { CascadeTarget } from '@/lib/cascadeDelete';
import type { Project, TestCase, TestCaseRevision } from '@/types/api';

import type { CaseFilters } from './useCaseFilters';

/** One titled group of cases in the list. */
export interface CaseGroup {
  id: string;
  title: string;
  cases: TestCase[];
}

/** Result counts shown in the status segment. */
export type StatusCounts = Record<'all' | 'passed' | 'failed' | 'error' | 'not_run', number>;

/** Inputs the derived Test Cases data depends on. */
export interface WorkspaceInputs {
  project: Project | null;
  /** Cases created in this session, already persisted by the generator. */
  generated: TestCase[];
  /** Latest result per case id. */
  statuses: Record<string, string>;
  filters: CaseFilters;
  testCollections: Array<{ id: string; name: string }>;
  /** When set, only these case ids are listed. */
  onlyIds: Set<string> | null;
}

const CASE_CODE = /^([A-Z0-9]{1,6}_TC_\d+)\b[\s:·\-–—]*(.*)$/;

/**
 * Split a generated case name into its `ABC_TC_001` code and the readable title.
 *
 * @param name - Stored case name.
 * @returns Code (empty when the name has none) and title.
 */
export function splitCaseName(name: string): { code: string; title: string } {
  const value = String(name || '').trim();
  const match = CASE_CODE.exec(value);
  if (!match) return { code: '', title: value || 'Untitled case' };
  return { code: match[1], title: match[2].trim() || match[1] };
}

/**
 * Name the kind of a case for the Kind chip and filter.
 *
 * @param item - Case to classify.
 * @returns `manual` for requirement-only scenarios, `flow` for multi-step cases, else `api`.
 */
export function caseKind(item: TestCase): 'api' | 'flow' | 'manual' {
  if (item.case_kind === 'general') return 'manual';
  if (item.is_flow || item.steps) return 'flow';
  return 'api';
}

/**
 * Check whether a case matches the search text.
 *
 * Looks at the name (which carries the case code), tags, requirement
 * references, the source request name, and the request URL.
 */
function matchesSearch(item: TestCase, needle: string): boolean {
  if (!needle) return true;
  const haystack = [
    item.name,
    item.source_endpoint_name,
    item.request?.url,
    ...(item.technique_tags || []),
    ...(item.requirement_refs || []),
  ].filter(Boolean).join(' ').toLowerCase();
  return needle.split(/\s+/).every((word) => haystack.includes(word));
}

/**
 * Derive every list, group, count, and delete target the Test Cases page shows.
 *
 * Revision and collection rules are the ones the page used before the redesign;
 * search and the Kind filter are new. Counts in the status segment follow every
 * filter except the result filter itself.
 *
 * @param inputs - Project data, session cases, statuses, filters, and collections.
 * @returns Derived workspace data and helpers.
 */
export function useTestCaseWorkspace({ project, generated, statuses, filters, testCollections, onlyIds }: WorkspaceInputs) {
  const savedCases = project?.test_cases || [];
  const endpoints = project?.endpoints || [];
  const collections = project?.collections || [];
  const revisions: TestCaseRevision[] = project?.test_case_revisions || [];

  const generalCollections = (() => {
    const byId = new Map<string, { id: string; name: string }>();
    (project?.general_case_collections || []).forEach((item) => byId.set(item.id, item));
    savedCases.filter((item) => item.case_kind === 'general').forEach((item) => {
      const id = item.case_collection_id || '__general_scenarios__';
      byId.set(id, { id, name: item.case_collection_name || 'General scenarios' });
    });
    return [...byId.values()].sort((left, right) => left.name.localeCompare(right.name));
  })();

  // Saved cases keep the server order, then session-only cases follow.
  const knownCaseIds = new Set(savedCases.map((item) => item.id));
  const cases = [...savedCases, ...generated.filter((item) => !knownCaseIds.has(item.id))];

  const testCollectionNames = new Map(testCollections.map((item) => [item.id, item.name]));

  /** Revisions that hold any of the given cases. */
  const getAffectedRevisions = (items: TestCase[]) => {
    const ids = new Set(items.map((item) => String(item.id)));
    return revisions.filter((revision) => (
      (revision.case_ids || []).some((caseId) => ids.has(String(caseId)))
      || items.some((testCase) => testCase.revision_id === revision.id)
    ));
  };

  /** Collections (suite and general) that hold any of the given cases, keyed for display. */
  const getAffectedCollections = (items: TestCase[]) => {
    const names = new Map<string, string>();
    items.forEach((testCase) => {
      if (testCase.test_collection_id || testCase.test_collection_name) {
        const id = String(testCase.test_collection_id || testCase.test_collection_name);
        names.set('suite:' + id, testCase.test_collection_name || testCollectionNames.get(id) || id);
      }
      if (testCase.case_collection_id || testCase.case_collection_name) {
        const id = String(testCase.case_collection_id || testCase.case_collection_name);
        names.set('general:' + id, testCase.case_collection_name || id);
      }
    });
    return names;
  };

  const { col, rev, result, kind } = filters;
  const needle = filters.q.trim().toLowerCase();

  /** Whether a case belongs to the collection picked in the filter. */
  const matchesCollection = (item: TestCase): boolean => {
    if (col.startsWith('general:')) {
      return item.case_kind === 'general' && (item.case_collection_id || '__general_scenarios__') === col.slice(8);
    }
    if (col.startsWith('case:')) return (item.test_collection_id || '') === col.slice(5);
    if (col === '__general__') return item.case_kind === 'general';
    return col === 'All' || (item.case_collection_id || '') === col;
  };

  const orderedRevisions = [...revisions].sort((left, right) => Number(left.ordinal || 0) - Number(right.ordinal || 0));

  /** Revisions are tracked per project, general collection, or test collection. */
  const revisionGroupKey = (item: TestCase): string => {
    if (item.case_kind === 'general') return 'general:' + (item.case_collection_id || '__general_scenarios__');
    if (item.test_collection_id) return 'test:' + item.test_collection_id;
    return 'project';
  };

  const latestRevisionByGroup = new Map<string, string>();
  orderedRevisions.forEach((revision) => {
    const memberIds = new Set((revision.case_ids || []).map(String));
    cases.filter((item) => memberIds.has(item.id)).forEach((item) => {
      latestRevisionByGroup.set(revisionGroupKey(item), revision.id);
    });
  });

  const collectionCases = cases.filter(matchesCollection);
  const latestRevision = [...orderedRevisions].reverse().find((revision) => (
    collectionCases.some((item) => item.revision_id === revision.id)
  )) || null;

  /** Whether a case passes the revision filter. */
  const matchesRevision = (item: TestCase): boolean => {
    if (rev === 'latest') {
      const isLatestSnapshot = item.revision_id && latestRevisionByGroup.get(revisionGroupKey(item)) === item.revision_id;
      return Boolean(isLatestSnapshot || !item.revision_id);
    }
    if (rev === 'unversioned') return !item.revision_id;
    return rev === 'all' || item.revision_id === rev;
  };

  const statusOf = (item: TestCase): string => {
    const value = statuses[item.id] || (item.case_kind === 'general' ? item.manual_status : '') || 'not_run';
    return value === 'passed' || value === 'failed' || value === 'error' ? value : 'not_run';
  };

  // Everything but the result filter, so the status counts describe what the other filters show.
  const baseCases = cases.filter((item) => (
    matchesCollection(item)
    && !item.superseded_by_activity_id
    && matchesRevision(item)
    && (kind === 'all' || caseKind(item) === kind)
    && matchesSearch(item, needle)
    && (!onlyIds || onlyIds.has(item.id))
  ));

  const statusCounts: StatusCounts = { all: baseCases.length, passed: 0, failed: 0, error: 0, not_run: 0 };
  baseCases.forEach((item) => { statusCounts[statusOf(item) as keyof StatusCounts] += 1; });

  const visibleCases = result === 'All' ? baseCases : baseCases.filter((item) => statusOf(item) === result);

  const visibleGroups: CaseGroup[] = (() => {
    const groups: CaseGroup[] = orderedRevisions
      .filter((revision) => visibleCases.some((item) => item.revision_id === revision.id))
      .reverse()
      .map((revision) => ({
        id: revision.id,
        title: rev === 'latest' ? 'Latest · ' + revision.label : revision.label,
        cases: visibleCases.filter((item) => item.revision_id === revision.id),
      }));
    const unversionedCases = visibleCases.filter((item) => !item.revision_id);
    if (unversionedCases.length > 0) groups.push({ id: 'unversioned', title: 'Unversioned', cases: unversionedCases });
    return groups;
  })();

  /** A case held in an older revision of its group, which is read-only. */
  const isHistoricalCase = (item: TestCase): boolean => Boolean(
    item.revision_id && latestRevisionByGroup.get(revisionGroupKey(item)) !== item.revision_id,
  );

  // The revision or collection picked in the filters can be deleted with its cases.
  const filteredRevision = revisions.find((revision) => revision.id === rev);
  const revisionDeleteTarget: CascadeTarget | null = filteredRevision
    ? { kind: 'revision', id: filteredRevision.id, name: filteredRevision.label || 'Revision ' + String(filteredRevision.ordinal || '') }
    : null;
  const collectionDeleteTarget: CascadeTarget | null = col.startsWith('general:')
    ? { kind: 'general', id: col.slice(8), name: generalCollections.find((item) => item.id === col.slice(8))?.name || 'General scenarios' }
    : col.startsWith('case:')
      ? { kind: 'test', id: col.slice(5), name: testCollectionNames.get(col.slice(5)) || col.slice(5) }
      : null;

  /** Whether a case went with a deleted revision or collection. */
  const belongsTo = (target: CascadeTarget, item: TestCase): boolean => {
    if (target.kind === 'revision') {
      return item.revision_id === target.id || (filteredRevision?.case_ids || []).map(String).includes(item.id);
    }
    if (target.kind === 'general') return item.case_kind === 'general' && (item.case_collection_id || '__general_scenarios__') === target.id;
    return item.test_collection_id === target.id;
  };

  const filtersActive = Boolean(needle) || rev !== 'latest' || col !== 'All' || kind !== 'all' || result !== 'All' || Boolean(onlyIds);

  return {
    savedCases,
    endpoints,
    collections,
    revisions,
    generalCollections,
    cases,
    visibleCases,
    visibleGroups,
    statusCounts,
    statusOf,
    latestRevision,
    isHistoricalCase,
    getAffectedRevisions,
    getAffectedCollections,
    revisionDeleteTarget,
    collectionDeleteTarget,
    belongsTo,
    filtersActive,
  };
}
