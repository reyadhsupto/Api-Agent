'use client';

import React from 'react';
import Link from 'next/link';

import PageShell from '@/components/layout/PageShell';
import Icon from '@/components/ui/Icon';
import { Card, EmptyState, Skeleton } from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { MODULE_GROUP_COPY as GROUP_COPY, MODULE_GROUPS, WORKSPACE_MODULES as MODULES } from '@/lib/navigation';

/**
 * Render the workspace landing page: project summary counts and module links.
 *
 * @returns Workspace page element.
 */
export default function WorkspacePage() {
  const { project, isLoading, isLoadingProject } = useProject();
  const loading = isLoading || isLoadingProject;
  const counts = (project?.counts && typeof project.counts === 'object'
    ? project.counts
    : {}) as Record<string, number | undefined>;
  const collections = Number(counts.collections ?? project?.collections?.length ?? 0);

  const stats = [
    {
      label: 'Saved requests',
      value: Number(counts.endpoints ?? project?.endpoints?.length ?? 0),
      hint: `in ${collections} ${collections === 1 ? 'collection' : 'collections'}`,
    },
    { label: 'Test cases', value: Number(counts.test_cases ?? project?.test_cases?.length ?? 0) },
    { label: 'Test suites', value: Number(counts.suites ?? 0) },
    { label: 'Executions', value: Number(counts.executions ?? 0) },
  ];

  if (!project && !loading) {
    return (
      <PageShell>
        <EmptyState icon="database" title="No project selected" body="Select a project in the sidebar, or create one to begin." />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <header className="aa-scene mb-5 rounded-lg border border-line px-5 py-5">
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-6 w-64 max-w-full" />
            <Skeleton className="h-4 w-96 max-w-full" />
          </div>
        ) : (
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-title font-bold leading-tight tracking-[-0.025em] text-text">{project?.name || 'Workspace'}</h1>
              <p className="mt-1 max-w-3xl text-body-sm text-text-dim">
                {project?.description || 'Requests, test cases, plans, and release history for this project.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href="/workspace/test-cases"
                className="inline-flex h-9 items-center rounded-md border border-line-strong bg-panel px-3.5 text-body-sm font-semibold text-text transition-colors hover:border-line-accent hover:bg-hover"
              >
                Test cases
              </Link>
              <Link
                href="/workspace/api"
                className="inline-flex h-9 items-center rounded-md border border-accent-fill bg-accent-fill px-3.5 text-body-sm font-semibold text-on-accent transition-colors hover:bg-accent-fill-hover"
              >
                Open API Workspace
              </Link>
            </div>
          </div>
        )}
      </header>

      <dl className="mb-6 grid grid-cols-2 overflow-hidden rounded-lg border border-line bg-panel lg:grid-cols-4">
        {stats.map((stat, index) => (
          <div
            key={stat.label}
            className={[
              'px-4 py-3',
              index % 2 === 1 ? 'border-l border-line-soft' : '',
              index >= 2 ? 'border-t border-line-soft lg:border-t-0' : '',
              index === 2 ? 'lg:border-l' : '',
            ].join(' ')}
          >
            <dt className="text-caption text-text-mute">{stat.label}</dt>
            <dd className="mt-0.5 flex items-baseline gap-2">
              {loading ? <Skeleton className="h-6 w-12" /> : <span className="text-title font-semibold tabular-nums text-text">{stat.value.toLocaleString()}</span>}
              {!loading && stat.hint ? <span className="text-caption text-text-mute">{stat.hint}</span> : null}
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-4 lg:grid-cols-2">
        {MODULE_GROUPS.map((group) => (
          <Card key={group} className="overflow-hidden">
            <section aria-labelledby={`group-${group}`}>
              <header className="border-b border-line-soft px-4 py-2.5">
                <h2 id={`group-${group}`} className="text-body-sm font-semibold text-text">{group}</h2>
                <p className="text-caption text-text-mute">{GROUP_COPY[group]}</p>
              </header>
              <ul className="divide-y divide-line-soft">
                {MODULES.filter((module) => module.group === group).map((module) => (
                  <li key={module.href}>
                    <Link href={module.href} className="group flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-hover">
                      <Icon name={module.icon} size={15} className="mt-0.5 shrink-0 text-text-mute group-hover:text-accent" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-body-sm font-semibold text-text">{module.label}</span>
                        <span className="block text-caption text-text-dim">{module.body}</span>
                      </span>
                      <Icon name="chevronRight" size={14} className="mt-1 shrink-0 text-text-mute group-hover:text-text" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          </Card>
        ))}
      </div>
    </PageShell>
  );
}
