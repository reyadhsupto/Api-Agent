import type { IconName } from '@/components/ui/Icon';

/** Workflow stage that groups modules in the sidebar and on Home. */
export type ModuleGroup = 'Build' | 'Execute' | 'Track' | 'Insight';

/** Shared destinations for the workspace's core modules. */
export interface WorkspaceModule {
  href: string;
  label: string;
  icon: IconName;
  group: ModuleGroup;
  hint: string;
  body: string;
  /** Longer step description shown in the sidebar Project flow guide. */
  guide: string;
}

/** Sidebar and Home section order. */
export const MODULE_GROUPS: ModuleGroup[] = ['Build', 'Execute', 'Track', 'Insight'];

/** One-line purpose of each group, shown on Home and in the Project flow guide. */
export const MODULE_GROUP_COPY: Record<ModuleGroup, string> = {
  Build: 'Collect requests and turn them into test cases and suites.',
  Execute: 'Plan scope and run suites with progress and history.',
  Track: 'Record defects, trace requirements, and report a release.',
  Insight: 'Discuss the product and review model activity.',
};

/** Keep Home cards, desktop sidebar, and mobile navigation in sync. */
export const WORKSPACE_MODULES: WorkspaceModule[] = [
  { href: '/workspace/api', label: 'API Workspace', icon: 'plug', group: 'Build', hint: 'Compose and send requests', body: 'Create collections, compose requests, inspect responses, and import API definitions.', guide: 'Create collections and folders, then compose, send, and inspect requests, including JSON, form, and multipart bodies. Import OpenAPI, Postman, or cURL, upload project documents (PDF, DOCX, Markdown, TXT), and discover dependent flows.' },
  { href: '/workspace/test-cases', label: 'Test Cases', icon: 'flask', group: 'Build', hint: 'Generate and run suites', body: 'Generate independent cases and flows, write manual scenarios, and execute tests.', guide: 'Select saved requests and generate Single cases, sequential Flows, or requirements-only General scenarios. Add manual cases, create a release revision from an earlier generation, filter by revision, collection, or result, then run or export the selected cases.' },
  { href: '/workspace/test-suites', label: 'Test Suites', icon: 'layers', group: 'Build', hint: 'Build reusable test sets', body: 'Assemble ordered cases from collections, revisions, and existing suites.', guide: 'Assemble ordered, reusable sets of saved cases from collections, revisions, other suites, and past runs. Drag to set the run order, check the latest outcomes, and start a run from the suite.' },
  { href: '/workspace/test-plans', label: 'Test Plans', icon: 'clipboard', group: 'Execute', hint: 'Plan scope and execution', body: 'Combine requirements and cases from collections, revisions, and suites into a plan.', guide: "Set the plan's status, environment, target date, scope, and exit criteria. Link requirements and see which lack a case in the plan, add cases from collections, revisions, and suites, and start runs that show up under the plan." },
  { href: '/workspace/runs', label: 'Test Runs', icon: 'play', group: 'Execute', hint: 'Results, verdicts, and bugs per run', body: 'Run suites and plans, record Pass, Fail, Blocked, or Skip with reasons, and log bugs from the run.', guide: 'Start a run from suites or a Test Plan and choose any files multipart requests need. Automated cases run in the background; manual cases wait for a tester. Open a run to see execution and pass rates, mark each case with a reason and remarks, override automated results, re-run cases, and log bugs linked to the run.' },
  { href: '/workspace/bugs', label: 'Bug Reports', icon: 'bug', group: 'Track', hint: 'Track QA findings', body: 'Record reproducible defects, severity, priority, status, and related cases.', guide: 'Record defects with reproduction steps, expected and actual results, environment, severity, priority, and status, and link the affected cases.' },
  { href: '/workspace/rtm', label: 'Traceability', icon: 'route', group: 'Track', hint: 'Map requirements to cases', body: 'Link requirements to test cases and review coverage separately from run results.', guide: 'See coverage at a glance and filter to uncovered or failing requirements. Open a requirement to edit it and link cases, then save. Coverage is kept separate from run results.' },
  { href: '/workspace/chat', label: 'Project Chat', icon: 'chat', group: 'Insight', hint: 'Talk through the product', body: 'Discuss product behavior and curate reviewed project knowledge.', guide: 'Discuss product behavior with endpoint and approved-knowledge context. Prepare Knowledge Hub updates from the conversation and save the pages later generations use as context.' },
  { href: '/workspace/release-signoff', label: 'Release Sign-off', icon: 'send', group: 'Track', hint: 'UAT report, sign-off, release mail', body: 'Write the UAT report, collect sign-off, and draft the release mail from one set of release details.', guide: 'Fill the release details on the left, or fill them from a test run and Test Plan. Generate the UAT report, the sign-off mail, or the release mail on the right, edit it, copy it into Gmail, and keep drafts from the Drafts menu.' },
  { href: '/workspace/activity', label: 'Activity Logs', icon: 'pulse', group: 'Insight', hint: 'Generation and knowledge history', body: 'Inspect generation and Knowledge Hub records, including prompts, responses, and outcomes.', guide: 'Filter and search generation and Knowledge Hub records, then open one to read its overview, prompt, response, and context. Press j and k to move between records.' },
];
