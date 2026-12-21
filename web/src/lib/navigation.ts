import type { IconName } from '@/components/ui/Icon';

/** Shared destinations for the workspace's core modules. */
export interface WorkspaceModule {
  href: string;
  label: string;
  icon: IconName;
  hint: string;
  body: string;
}

/** Keep Home cards, desktop sidebar, and mobile navigation in sync. */
export const WORKSPACE_MODULES: WorkspaceModule[] = [
  { href: '/workspace/api', label: 'API Workspace', icon: 'plug', hint: 'Compose and send requests', body: 'Create collections, compose requests, inspect responses, and import API definitions.' },
  { href: '/workspace/test-cases', label: 'Test Cases', icon: 'flask', hint: 'Generate and run suites', body: 'Generate independent cases and flows, write manual scenarios, and execute tests.' },
  { href: '/workspace/test-suites', label: 'Test Suites', icon: 'layers', hint: 'Build reusable test sets', body: 'Assemble ordered cases from collections, revisions, and existing suites.' },
  { href: '/workspace/test-plans', label: 'Test Plans', icon: 'layers', hint: 'Plan scope and execution', body: 'Combine requirements and cases from collections, revisions, and suites into a plan.' },
  { href: '/workspace/runs', label: 'Test Runs', icon: 'play', hint: 'Execution progress and history', body: 'Track run progress, manual checkpoints, outcomes, and execution history.' },
  { href: '/workspace/bugs', label: 'Bug Reports', icon: 'alert', hint: 'Track QA findings', body: 'Record reproducible defects, severity, priority, status, and related cases.' },
  { href: '/workspace/rtm', label: 'Traceability', icon: 'file', hint: 'Map requirements to cases', body: 'Link requirements to test cases and review coverage separately from run results.' },
  { href: '/workspace/chat', label: 'Project Chat', icon: 'chat', hint: 'Talk through the product', body: 'Discuss product behavior and curate reviewed project knowledge.' },
  { href: '/workspace/release-mail', label: 'Release Mail', icon: 'send', hint: 'Draft a QA release email', body: 'Generate, edit, save, and copy a Gmail-ready QA release email.' },
  { href: '/workspace/activity', label: 'Activity Logs', icon: 'pulse', hint: 'Generation and knowledge history', body: 'Inspect generation and Knowledge Hub records, including prompts, responses, and outcomes.' },
];
