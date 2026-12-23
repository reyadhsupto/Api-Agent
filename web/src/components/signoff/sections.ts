import type { TextField } from '@/lib/releaseDocs';

/** One release-details field. */
export type FieldSpec = { key: TextField; label: string; placeholder?: string; multiline?: boolean; wide?: boolean; type?: string };

/** Details sections in display order. Sign-off has its own editor, so it has no fields here. */
export const SECTIONS: Array<{ id: string; title: string; fields: FieldSpec[] }> = [
  { id: 'release', title: 'Release', fields: [
    { key: 'project_name', label: 'Project' },
    { key: 'release_name', label: 'Release name or version', placeholder: 'v2.4 · December release' },
    { key: 'uat_start', label: 'UAT start', type: 'date' },
    { key: 'uat_end', label: 'UAT end', type: 'date' },
    { key: 'environment', label: 'Environment', placeholder: 'UAT, staging, build 2.4.0-rc2' },
  ] },
  { id: 'scope', title: 'Scope', fields: [
    { key: 'in_scope', label: 'In scope', placeholder: 'Features, fixes, and endpoints tested', multiline: true },
    { key: 'out_of_scope', label: 'Out of scope', placeholder: 'Known exclusions', multiline: true },
    { key: 'test_strategy', label: 'Test strategy', placeholder: 'Approach, environments, and exit criteria', multiline: true },
  ] },
  { id: 'results', title: 'Results', fields: [
    { key: 'scenarios_executed', label: 'Scenarios executed', placeholder: '48 of 52' },
    { key: 'passed', label: 'Passed' },
    { key: 'failed', label: 'Failed' },
    { key: 'manual', label: 'Manual checks' },
    { key: 'not_run', label: 'Not run' },
    { key: 'pass_rate', label: 'Pass rate', placeholder: '92%' },
    { key: 'requirements_coverage', label: 'Requirements coverage', placeholder: '14 of 15 requirements linked', wide: true },
    { key: 'automated_coverage', label: 'Automated coverage', placeholder: 'Suites executed and coverage summary', multiline: true },
    { key: 'platforms_covered', label: 'Platforms covered', placeholder: 'Web, iOS, payments service' },
    { key: 'validated_areas', label: 'Validated areas by platform', placeholder: 'Group validated scenarios under each platform', multiline: true },
    { key: 'test_scenarios', label: 'Test scenarios summary', placeholder: 'Scenario count, scope, or reference', multiline: true },
    { key: 'overall_summary', label: 'Overall result summary', placeholder: 'What did testing conclude?', multiline: true },
  ] },
  { id: 'issues', title: 'Issues', fields: [
    { key: 'open_defects', label: 'Open defects', placeholder: '- [Critical] Double charge on retry (In Progress)', multiline: true },
    { key: 'known_issues', label: 'Known issues and limitations', placeholder: 'Accepted risks and limitations', multiline: true },
    { key: 'clarifications', label: 'Open clarifications', placeholder: 'Questions that still need an answer', multiline: true },
  ] },
  { id: 'signoff', title: 'Sign-off', fields: [] },
  { id: 'links', title: 'Links', fields: [
    { key: 'test_case_documentation_link', label: 'Test case documentation', placeholder: 'https://…' },
    { key: 'regression_cases_link', label: 'Regression suite', placeholder: 'https://…' },
    { key: 'work_ticket_link', label: 'Work ticket', placeholder: 'https://…' },
  ] },
  { id: 'recommendation', title: 'Recommendation', fields: [
    { key: 'release_recommendation', label: 'Release recommendation', placeholder: 'Ready, ready with conditions, or not ready, and why', multiline: true },
  ] },
];
