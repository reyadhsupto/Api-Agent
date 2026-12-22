/**
 * Wording for delete confirmations: what each delete removes and what stays.
 *
 * Kept in one place so suites, plans, runs, requirements and bugs describe
 * their consequences the same way.
 */

import { formatCount } from '@/lib/format';
import { isAutomationActive, type RunRecord } from '@/lib/executionRuns';

/** The parts of a confirmation dialog that describe one delete. */
export interface DeleteMessage {
  title: string;
  subject: string;
  removes: string[];
  keeps: string[];
  warning?: string | null;
  confirmLabel: string;
}

/**
 * Describe deleting a test suite.
 *
 * @param suite - Suite name and its case IDs.
 * @returns Dialog wording.
 */
export function suiteDeleteMessage(suite: { name: string; case_ids?: string[] }): DeleteMessage {
  const cases = (suite.case_ids || []).length;
  return {
    title: 'Delete test suite',
    subject: suite.name,
    removes: [`The suite and its list of ${formatCount(cases, 'case')}.`],
    keeps: [
      cases ? `The ${formatCount(cases, 'test case')} stay in Test Cases.` : 'Your test cases are not changed.',
      'Runs started from this suite keep their results.',
      'Test plans built from it keep their cases.',
    ],
    confirmLabel: 'Delete suite',
  };
}

/**
 * Describe deleting a test plan.
 *
 * @param plan - Plan name, planned cases and linked requirements.
 * @returns Dialog wording.
 */
export function planDeleteMessage(plan: { id?: string; name?: string; title?: string; case_ids?: string[]; requirement_ids?: string[] }): DeleteMessage {
  const cases = (plan.case_ids || []).length;
  const requirements = (plan.requirement_ids || []).length;
  return {
    title: 'Delete test plan',
    subject: plan.name || plan.title || 'Untitled plan',
    removes: [`The plan and its lists of ${formatCount(cases, 'planned case')} and ${formatCount(requirements, 'linked requirement')}.`],
    keeps: [
      'Test cases and requirements stay saved.',
      'Runs started from this plan keep their results.',
    ],
    confirmLabel: 'Delete plan',
  };
}

/**
 * Describe deleting a requirement.
 *
 * @param requirement - Requirement title, key and linked cases.
 * @returns Dialog wording.
 */
export function requirementDeleteMessage(requirement: { id?: string; title?: string; key?: string; case_ids?: string[] }): DeleteMessage {
  const cases = (requirement.case_ids || []).length;
  return {
    title: 'Delete requirement',
    subject: [requirement.key, requirement.title].filter(Boolean).join(' ') || 'Untitled requirement',
    removes: [`The requirement and its links to ${formatCount(cases, 'test case')}.`],
    keeps: ['The linked test cases stay saved.', 'Test plans that list it keep their cases.'],
    confirmLabel: 'Delete requirement',
  };
}

/**
 * Describe deleting a bug report.
 *
 * @param bug - Bug title and linked cases.
 * @returns Dialog wording.
 */
export function bugDeleteMessage(bug: { id?: string; key?: string; title?: string; case_ids?: string[]; history?: Array<{ type?: string }>; run_name?: string | null; run_deleted_at?: string | null }): DeleteMessage {
  const cases = (bug.case_ids || []).length;
  const comments = (bug.history || []).filter((entry) => entry.type === 'comment').length;
  return {
    title: 'Delete bug report',
    subject: [bug.key, bug.title || 'Untitled bug'].filter(Boolean).join(' · '),
    removes: [
      `The bug report and its links to ${formatCount(cases, 'test case')}.`,
      `Its status history${comments ? ` and ${formatCount(comments, 'comment')}` : ''}.`,
    ],
    keeps: [
      'The linked test cases stay saved.',
      bug.run_name && !bug.run_deleted_at ? `The run "${bug.run_name}" keeps its results; it no longer counts this bug.` : 'Test runs keep their results.',
    ],
    confirmLabel: 'Delete bug',
  };
}

/**
 * Describe deleting a test run, from its list summary.
 *
 * @param run - Run as listed or opened.
 * @returns Dialog wording, with a warning while automation is still working.
 */
export function runDeleteMessage(run: Pick<RunRecord, 'name' | 'status' | 'summary' | 'total'>): DeleteMessage {
  const total = run.summary?.total ?? run.total ?? 0;
  const recorded = (run.summary?.executed ?? 0) + (run.summary?.blocked ?? 0) + (run.summary?.skipped ?? 0);
  const bugs = run.summary?.bugs_recorded ?? 0;
  return {
    title: 'Delete test run',
    subject: run.name,
    removes: [
      recorded
        ? `The run with its ${formatCount(total, 'case')}, ${formatCount(recorded, 'recorded result')}, tester verdicts, remarks and history.`
        : `The run with its ${formatCount(total, 'case')}. No results have been recorded yet.`,
    ],
    keeps: [
      'Test cases, suites and plans are not changed.',
      bugs
        ? `${formatCount(bugs, 'bug')} logged from this run stay in Bug Reports, marked as from a deleted run.`
        : 'No bugs were logged from this run.',
    ],
    warning: isAutomationActive(run.status) ? 'Automation is still running. It stops after the current case.' : null,
    confirmLabel: 'Delete run',
  };
}
