import type { TestCase, TestCaseRevision } from '@/types/api';

/** Collection ID General cases fall back to when they name none. */
export const GENERAL_COLLECTION_ID = '__general_scenarios__';
const GENERAL_COLLECTION_NAME = 'General scenarios';

/** A named collection of cases. */
interface NamedCollection {
  id: string;
  name: string;
}

/** One group of cases that can be chosen together as generation examples. */
export interface ExampleGroup {
  /** Stable key, such as `test:<id>`, `general:<id>`, `none`, `revision:<id>`, or `unversioned`. */
  key: string;
  name: string;
  /** Short note shown after the name, such as "General" or "latest". */
  note?: string;
  cases: TestCase[];
}

/**
 * Scope a case's revisions are tracked in: its General collection, its test
 * case collection, or the project.
 *
 * @param item - Case to place.
 * @returns Scope key.
 */
export function revisionScope(item: TestCase): string {
  if (item.case_kind === 'general') return 'general:' + (item.case_collection_id || GENERAL_COLLECTION_ID);
  if (item.test_collection_id) return 'test:' + item.test_collection_id;
  return 'project';
}

/** Revisions from oldest to newest. */
function ordered(revisions: TestCaseRevision[]): TestCaseRevision[] {
  return [...revisions].sort((left, right) => Number(left.ordinal || 0) - Number(right.ordinal || 0));
}

/**
 * Newest revision that holds a case in each scope.
 *
 * @param cases - Cases to consider.
 * @param revisions - The project's revisions.
 * @returns Revision ID by scope key.
 */
export function latestRevisionByScope(cases: TestCase[], revisions: TestCaseRevision[]): Map<string, string> {
  const latest = new Map<string, string>();
  ordered(revisions).forEach((revision) => {
    const memberIds = new Set((revision.case_ids || []).map(String));
    cases.filter((item) => memberIds.has(item.id)).forEach((item) => latest.set(revisionScope(item), revision.id));
  });
  return latest;
}

/**
 * Whether a case is a copy held in an older revision of its scope.
 *
 * @param item - Case to check.
 * @param latest - Result of `latestRevisionByScope`.
 * @returns True for an older revision's copy.
 */
export function isHistoricalCase(item: TestCase, latest: Map<string, string>): boolean {
  return Boolean(item.revision_id && latest.get(revisionScope(item)) !== item.revision_id);
}

/** Cases that can be examples: superseded cases are refused by the server. */
function usable(cases: TestCase[]): TestCase[] {
  return cases.filter((item) => !item.superseded_by_activity_id);
}

/**
 * Group the current cases by collection, for choosing examples.
 *
 * Only the newest copy of each case is included, as in the Test Cases list's
 * default view. Groups come in this order: test case collections, General
 * collections, then cases in no collection. Empty groups are left out.
 *
 * @param cases - Saved cases.
 * @param revisions - The project's revisions.
 * @param testCollections - Test case collections.
 * @param generalCollections - General collections.
 * @returns Non-empty groups.
 */
export function exampleGroupsByCollection(
  cases: TestCase[],
  revisions: TestCaseRevision[],
  testCollections: NamedCollection[],
  generalCollections: NamedCollection[],
): ExampleGroup[] {
  const latest = latestRevisionByScope(cases, revisions);
  const current = usable(cases).filter((item) => !isHistoricalCase(item, latest));
  const testNames = new Map(testCollections.map((item) => [item.id, item.name]));
  const generalNames = new Map(generalCollections.map((item) => [item.id, item.name]));
  const tests = new Map<string, ExampleGroup>();
  const generals = new Map<string, ExampleGroup>();
  const none: ExampleGroup = { key: 'none', name: 'No collection', cases: [] };

  current.forEach((item) => {
    if (item.case_kind === 'general') {
      const id = item.case_collection_id || GENERAL_COLLECTION_ID;
      const group = generals.get(id) || {
        key: 'general:' + id,
        name: generalNames.get(id) || item.case_collection_name || GENERAL_COLLECTION_NAME,
        note: 'General',
        cases: [],
      };
      group.cases.push(item);
      generals.set(id, group);
      return;
    }
    if (item.test_collection_id) {
      const id = item.test_collection_id;
      const group = tests.get(id) || {
        key: 'test:' + id, name: testNames.get(id) || item.test_collection_name || id, cases: [],
      };
      group.cases.push(item);
      tests.set(id, group);
      return;
    }
    none.cases.push(item);
  });

  const byName = (left: ExampleGroup, right: ExampleGroup) => left.name.localeCompare(right.name);
  return [
    ...[...tests.values()].sort(byName),
    ...[...generals.values()].sort(byName),
    ...(none.cases.length ? [none] : []),
  ];
}

/**
 * Group cases by release revision, newest first, then cases in no revision.
 *
 * A revision holds every case it lists and every case that points at it, so
 * older revisions can be chosen too. Empty groups are left out.
 *
 * @param cases - Saved cases.
 * @param revisions - The project's revisions.
 * @returns Non-empty groups.
 */
export function exampleGroupsByRevision(cases: TestCase[], revisions: TestCaseRevision[]): ExampleGroup[] {
  const live = usable(cases);
  const latest = latestRevisionByScope(cases, revisions);
  const latestIds = new Set(latest.values());
  const groups: ExampleGroup[] = ordered(revisions).reverse().map((revision) => {
    const memberIds = new Set((revision.case_ids || []).map(String));
    return {
      key: 'revision:' + revision.id,
      name: revision.label || 'Revision ' + String(revision.ordinal || ''),
      note: latestIds.has(revision.id) ? 'latest' : undefined,
      cases: live.filter((item) => item.revision_id === revision.id || memberIds.has(item.id)),
    };
  });
  const unversioned = live.filter((item) => !item.revision_id);
  if (unversioned.length) groups.push({ key: 'unversioned', name: 'Unversioned', cases: unversioned });
  return groups.filter((group) => group.cases.length > 0);
}

/**
 * Choose or clear a whole group.
 *
 * When every case in the group is already chosen, they are all removed;
 * otherwise the missing ones are added after the current choice, keeping order.
 *
 * @param selected - Chosen case IDs, in order.
 * @param groupIds - Case IDs in the group.
 * @returns The new choice.
 */
export function toggleGroup(selected: string[], groupIds: string[]): string[] {
  const chosen = new Set(selected);
  if (groupIds.length > 0 && groupIds.every((id) => chosen.has(id))) {
    const remove = new Set(groupIds);
    return selected.filter((id) => !remove.has(id));
  }
  return [...selected, ...groupIds.filter((id) => !chosen.has(id))];
}
