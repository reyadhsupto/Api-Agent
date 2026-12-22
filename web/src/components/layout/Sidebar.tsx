'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import Icon, { type IconName } from '@/components/ui/Icon';
import { Badge, Button, Input, Modal, cx } from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { useSession } from '@/context/AuthContext';
import { api } from '@/lib/api';
import WorkflowSketch from '@/components/login/WorkflowSketch';
import ThemeToggle from './ThemeToggle';
import { MODULE_GROUP_COPY, MODULE_GROUPS, WORKSPACE_MODULES } from '@/lib/navigation';

interface NavEntry {
  label: string;
  href: string;
  icon: IconName;
  hint: string;
}

const ALLOWED_TOOL_ICONS = new Set<IconName>([
  'file', 'plug', 'flask', 'layers', 'code', 'database', 'pulse', 'info', 'home', 'chat',
]);

interface StaticPageEntry {
  slug: string;
  title: string;
  hint: string;
  icon?: string;
}

const HOME: NavEntry = { label: 'Home', href: '/workspace', icon: 'home', hint: 'Workspace overview' };

/**
 * Render one sidebar destination with its active indicator.
 *
 * @param props - Destination, active state, rail mode, and tooltip handlers.
 * @returns Navigation link element.
 */
function NavLink({
  item,
  active,
  collapsed,
  onTooltip,
  onTooltipEnd,
}: {
  item: NavEntry;
  active: boolean;
  collapsed: boolean;
  onTooltip: (event: React.MouseEvent<HTMLElement> | React.FocusEvent<HTMLElement>, label: string) => void;
  onTooltipEnd: () => void;
}) {
  const tip = `${item.label} · ${item.hint}`;
  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      aria-label={collapsed ? item.label : undefined}
      onMouseEnter={(event) => onTooltip(event, tip)}
      onMouseLeave={onTooltipEnd}
      onFocus={(event) => onTooltip(event, tip)}
      onBlur={onTooltipEnd}
      className={cx(
        'relative flex items-center gap-2.5 rounded-md px-2 py-1.5 text-body-sm transition-colors',
        collapsed && 'justify-center px-1 py-2',
        active
          ? 'bg-active font-semibold text-text'
          : 'text-text-dim hover:bg-hover hover:text-text',
      )}
    >
      {active ? <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-0.5 rounded-r bg-accent" /> : null}
      <Icon name={item.icon} size={15} className={cx('shrink-0', active ? 'text-accent' : 'text-text-mute')} />
      {!collapsed && <span className="min-w-0 truncate">{item.label}</span>}
      {collapsed ? <span className="sr-only">{item.label}: {item.hint}</span> : null}
    </Link>
  );
}

/**
 * Render the persistent project rail and workspace navigation.
 *
 * Hidden below md because the header repeats these links as a horizontal strip
 * on narrow screens; showing both would spend the viewport twice.
 *
 * @returns Sidebar element.
 */
export default function Sidebar() {
  const pathname = usePathname();
  const { projects, selectedProjectId, setSelectedProjectId, isLoading, refreshProjects } = useProject();
  const { identity } = useSession();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [projectFlowOpen, setProjectFlowOpen] = useState(false);
  const [projectSearch, setProjectSearch] = useState('');
  const [staticPages, setStaticPages] = useState<StaticPageEntry[]>([]);
  const [collapsedTooltip, setCollapsedTooltip] = useState<{ label: string; top: number; left: number } | null>(null);

  /** Show an immediate fixed tooltip for icon-only navigation controls. */
  const showCollapsedTooltip = (event: React.MouseEvent<HTMLElement> | React.FocusEvent<HTMLElement>, label: string) => {
    if (!collapsed) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setCollapsedTooltip({ label, top: rect.top + rect.height / 2, left: rect.right + 8 });
  };

  useEffect(() => {
    setCollapsed(window.localStorage.getItem('aa-sidebar-collapsed') === 'true');
  }, []);

  useEffect(() => {
    const query = selectedProjectId ? `?project_id=${encodeURIComponent(selectedProjectId)}` : '';
    api.get<StaticPageEntry[]>(`/api/v1/static-pages${query}`)
      .then((items) => setStaticPages(Array.isArray(items) ? items : []))
      .catch(() => undefined);
  }, [selectedProjectId]);

  /** Persist the rail mode so navigation stays predictable after reload. */
  const toggleCollapsed = () => {
    setCollapsed((value) => {
      window.localStorage.setItem('aa-sidebar-collapsed', String(!value));
      return !value;
    });
  };

  /** Create a project from the rail and select it. */
  const createProject = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.post<{ id: string; name: string }>('/api/v1/projects', {
        name: trimmed,
        description: '',
      });
      await refreshProjects();
      setSelectedProjectId(created.id);
      setName('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create project');
    } finally {
      setBusy(false);
    }
  };

  const visibleProjects = projects.filter((project) => {
    const query = projectSearch.trim().toLowerCase();
    return !query || `${project.name} ${project.id}`.toLowerCase().includes(query);
  });

  return (
    <aside className={cx(
      'hidden shrink-0 flex-col border-r border-line bg-rail md:flex',
      collapsed ? 'w-16' : 'w-64',
    )}>
      <div className={cx('flex items-center gap-2.5 border-b border-line py-3.5', collapsed ? 'justify-center px-2' : 'px-4')}>
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent-fill font-mono text-caption font-bold text-on-accent">
          AA
        </span>
        {!collapsed && (
          <span className="min-w-0">
            <span className="block truncate text-body font-bold leading-tight text-text">Api-Agent</span>
            <span className="block text-micro text-text-mute">QA workbench</span>
          </span>
        )}
        {!collapsed ? (
          <Button small icon="chevronRight" onClick={toggleCollapsed} aria-label="Collapse sidebar" className="ml-auto rotate-180" />
        ) : null}
      </div>

      <div className={cx('border-b border-line py-3', collapsed ? 'px-2' : 'px-3')}>
        {collapsed ? (
          <div className="flex justify-center">
            <button
              type="button"
              aria-label="Change project"
              onMouseEnter={(event) => showCollapsedTooltip(event, 'Change project')}
              onMouseLeave={() => setCollapsedTooltip(null)}
              onFocus={(event) => showCollapsedTooltip(event, 'Change project')}
              onBlur={() => setCollapsedTooltip(null)}
              onClick={() => { setProjectSearch(''); setProjectPickerOpen(true); }}
              className="flex h-9 w-9 items-center justify-center rounded-md border border-transparent text-text-dim hover:border-line hover:bg-hover hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <Icon name="database" size={16} />
            </button>
          </div>
        ) : null}
        {!collapsed ? <>
        <label
          htmlFor="sidebar-project"
          className="mb-1.5 block text-micro font-semibold uppercase tracking-eyebrow text-text-mute"
        >
          Project
        </label>
        <select
          id="sidebar-project"
          value={selectedProjectId || ''}
          title="Choose which project's requests, cases, chat, and Knowledge Hub are open."
          onChange={(event) => setSelectedProjectId(event.target.value || null)}
          disabled={isLoading || projects.length === 0}
          className={cx(
            'h-9 w-full cursor-pointer rounded-md border border-line-strong bg-panel-alt px-2 text-body-sm font-medium text-text',
            'hover:border-line-contrast focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25',
            'disabled:cursor-not-allowed disabled:opacity-50',
          )}
        >
          {isLoading ? <option>Loading projects</option> : null}
          {!isLoading && projects.length === 0 ? <option>No projects yet</option> : null}
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name + ' / ' + project.id.slice(0, 8)}
            </option>
          ))}
        </select>

        {!collapsed && (
          <details className="mt-2">
            <summary className="flex cursor-pointer list-none items-center gap-1 text-caption font-semibold text-text-dim hover:text-text [&::-webkit-details-marker]:hidden">
              <Icon name="plus" size={12} />
              New project
            </summary>
            <div className="mt-2 flex flex-col gap-1.5">
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void createProject();
                }}
                placeholder="Project name"
                aria-label="New project name"
              />
              <Button
                tone="primary"
                small
                icon="plus"
                onClick={() => void createProject()}
                disabled={busy || !name.trim()}
                className="w-full"
              >
                {busy ? 'Creating' : 'Create project'}
              </Button>
              {error ? <p className="text-caption text-bad">{error}</p> : null}
            </div>
          </details>
        )}
        </> : null}
      </div>

      <nav className="aa-scroll flex-1 overflow-y-auto p-2">
        <ul className="flex flex-col gap-0.5">
          <li>
            <NavLink item={HOME} active={pathname === '/workspace'} collapsed={collapsed} onTooltip={showCollapsedTooltip} onTooltipEnd={() => setCollapsedTooltip(null)} />
          </li>
        </ul>
        {MODULE_GROUPS.map((group) => (
          <div key={group} className={cx('mt-2.5', collapsed && 'border-t border-line-soft pt-2')}>
            {!collapsed ? (
              <p className="mb-1 px-2 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">{group}</p>
            ) : null}
            <ul className="flex flex-col gap-0.5">
              {WORKSPACE_MODULES.filter((item) => item.group === group).map((item) => (
                <li key={item.href}>
                  <NavLink
                    item={item}
                    active={pathname === item.href || pathname.startsWith(item.href + '/')}
                    collapsed={collapsed}
                    onTooltip={showCollapsedTooltip}
                    onTooltipEnd={() => setCollapsedTooltip(null)}
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
        {identity?.role === 'super_admin' ? (
          <ul className={cx('mt-2.5 flex flex-col gap-0.5', collapsed && 'border-t border-line-soft pt-2')}>
            <li>
              <NavLink
                item={{ label: 'Admin', href: '/workspace/admin', icon: 'lock', hint: 'Accounts & permissions' }}
                active={pathname === '/workspace/admin'}
                collapsed={collapsed}
                onTooltip={showCollapsedTooltip}
                onTooltipEnd={() => setCollapsedTooltip(null)}
              />
            </li>
          </ul>
        ) : null}
        {staticPages.length > 0 ? (
          <div className="mt-3 border-t border-line-soft pt-2">
            {!collapsed ? (
              <p className="mb-1 px-2 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">
                Tools
              </p>
            ) : null}
            <ul className="flex flex-col gap-0.5">
              {staticPages.map((page) => {
                const href = `/workspace/tools/${encodeURIComponent(page.slug)}`;
                const icon = ALLOWED_TOOL_ICONS.has(page.icon as IconName) ? (page.icon as IconName) : 'file';
                return (
                  <li key={page.slug}>
                    <NavLink
                      item={{ label: page.title, href, icon, hint: page.hint }}
                      active={pathname === href}
                      collapsed={collapsed}
                      onTooltip={showCollapsedTooltip}
                      onTooltipEnd={() => setCollapsedTooltip(null)}
                    />
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </nav>

      <div className={cx('border-t border-line py-2', collapsed ? 'px-2' : 'px-3')}>
        <button
          type="button"
          aria-label="Project flow"
          onMouseEnter={(event) => showCollapsedTooltip(event, 'Project flow')}
          onMouseLeave={() => setCollapsedTooltip(null)}
          onFocus={(event) => showCollapsedTooltip(event, 'Project flow')}
          onBlur={() => setCollapsedTooltip(null)}
          aria-haspopup="dialog"
          onClick={() => setProjectFlowOpen(true)}
          className={cx(
            'flex w-full items-center gap-2 rounded-md border border-transparent px-2 py-2 text-left text-text-dim transition-colors hover:bg-hover hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
            collapsed && 'justify-center px-1',
          )}
        >
          <Icon name="info" size={15} />
          {!collapsed ? <span className="text-body-sm font-semibold">Project flow</span> : null}
        </button>
      </div>

      <div className={cx('border-t border-line py-3', collapsed ? 'px-2' : 'px-3')}>
        {collapsed ? (
          <Button small icon="chevronRight" onClick={toggleCollapsed} aria-label="Expand sidebar" className="mb-2 w-full" />
        ) : null}
        <ThemeToggle compact={collapsed} />
        {!collapsed && (
          <p className="mt-2 text-micro text-text-mute">v0.2.0 / FastAPI + Next.js</p>
        )}
      </div>
      {collapsedTooltip && collapsed ? (
        <div
          role="tooltip"
          className="pointer-events-none fixed z-[100] -translate-y-1/2 max-w-64 break-words rounded-md border border-line-strong bg-elevated px-2.5 py-1.5 text-caption font-medium text-text shadow-2"
          style={{ top: collapsedTooltip.top, left: collapsedTooltip.left }}
        >
          {collapsedTooltip.label}
        </div>
      ) : null}
      <Modal
        open={collapsed && projectPickerOpen}
        title="Change project"
        description="Choose the project to open across the workspace."
        onClose={() => setProjectPickerOpen(false)}
      >
        <div className="flex flex-col gap-2">
          <Input
            value={projectSearch}
            onChange={(event) => setProjectSearch(event.target.value)}
            placeholder="Search projects"
            aria-label="Search projects"
            autoFocus
          />
          <div className="aa-scroll max-h-[50vh] overflow-y-auto rounded-md border border-line-soft">
            {visibleProjects.map((project) => {
              const selected = project.id === selectedProjectId;
              return (
                <button
                  key={project.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setSelectedProjectId(project.id);
                    setProjectPickerOpen(false);
                  }}
                  className={cx(
                    'flex w-full items-center gap-3 border-b border-line-soft px-3 py-2.5 text-left last:border-b-0',
                    selected ? 'bg-accent-soft text-text' : 'text-text-dim hover:bg-hover hover:text-text',
                  )}
                >
                  <Icon name={selected ? 'check' : 'database'} size={14} className={selected ? 'text-accent' : 'text-text-mute'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body-sm font-semibold">{project.name}</span>
                    <span className="block truncate font-mono text-micro text-text-mute">{project.id}</span>
                  </span>
                  {selected ? <Badge tone="accent" dot={false}>Current</Badge> : null}
                </button>
              );
            })}
            {visibleProjects.length === 0 ? (
              <p className="px-3 py-4 text-center text-caption text-text-mute">
                {projects.length ? 'No projects match your search.' : 'No projects available.'}
              </p>
            ) : null}
          </div>
        </div>
      </Modal>
      <Modal
        open={projectFlowOpen}
        title="Project flow"
        description="A quick guide to where each part of the API testing workflow happens."
        onClose={() => setProjectFlowOpen(false)}
        wide
      >
        <ProjectFlowGuide isAdmin={identity?.role === 'super_admin'} onNavigate={() => setProjectFlowOpen(false)} />
      </Modal>
    </aside>
  );
}

interface FlowStep {
  href: string;
  label: string;
  guide: string;
}

/** Workspace entry step shown before the grouped modules. */
const HOME_STEP: FlowStep = {
  href: '/workspace',
  label: 'Home',
  guide: 'Choose a project and see its endpoint, case, suite, and run counts.',
};

/** Administration step, shown only to super admins. */
const ADMIN_STEP: FlowStep = {
  href: '/workspace/admin',
  label: 'Admin',
  guide: 'Manage accounts and project permissions, and mount custom HTML pages under Tools in the sidebar.',
};

/**
 * Render the Project flow guide: every workspace page, grouped and numbered in
 * sidebar order, with a link to each page and the usual end-to-end sequence.
 */
function ProjectFlowGuide({ isAdmin, onNavigate }: { isAdmin: boolean; onNavigate: () => void }) {
  let step = 1;
  const sections: Array<{ title: string; copy: string; steps: Array<FlowStep & { number: number }> }> = [
    { title: 'Start', copy: 'Pick the project every other page works in.', steps: [{ ...HOME_STEP, number: step++ }] },
    ...MODULE_GROUPS.map((group) => ({
      title: group,
      copy: MODULE_GROUP_COPY[group],
      steps: WORKSPACE_MODULES.filter((module) => module.group === group).map((module) => ({ ...module, number: step++ })),
    })),
    ...(isAdmin ? [{ title: 'Administer', copy: 'Visible to super admins only.', steps: [{ ...ADMIN_STEP, number: step++ }] }] : []),
  ];

  return (
    <div className="space-y-5">
      <div className="aa-scene rounded-md border border-line-soft px-4 py-3">
        <WorkflowSketch className="mx-auto w-full max-w-[520px]" />
      </div>
      {sections.map((section) => (
        <section key={section.title}>
          <h3 className="text-body-sm font-semibold text-text">
            {section.title} <span className="font-normal text-text-mute">· {section.copy}</span>
          </h3>
          <ol className="mt-1.5 divide-y divide-line-soft border-y border-line-soft">
            {section.steps.map((item) => (
              <li key={item.href} className="grid grid-cols-[2rem_9rem_minmax(0,1fr)] gap-x-3 py-2 max-sm:grid-cols-[2rem_minmax(0,1fr)]">
                <span className="pt-px text-right font-mono text-caption tabular-nums text-text-mute">{item.number}.</span>
                <Link href={item.href} onClick={onNavigate} className="text-body-sm font-semibold text-text underline-offset-2 hover:text-accent hover:underline">
                  {item.label}
                </Link>
                <p className="text-body-sm leading-relaxed text-text-dim max-sm:col-start-2">{item.guide}</p>
              </li>
            ))}
          </ol>
        </section>
      ))}
      <section>
        <h3 className="text-body-sm font-semibold text-text">Typical sequence</h3>
        <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-body-sm leading-relaxed text-text-dim">
          <li>Import or compose requests in API Workspace, and save product knowledge from Project Chat to the Knowledge Hub.</li>
          <li>Generate or write cases in Test Cases. Create a release revision when requirements change.</li>
          <li>Group cases into Test Suites, or into a Test Plan linked to requirements from Traceability.</li>
          <li>Start the run in Test Runs and log failures in Bug Reports.</li>
          <li>Write the UAT report and collect sign-off in Release Sign-off, send the release mail, and check prompts and outcomes in Activity Logs.</li>
        </ol>
      </section>
    </div>
  );
}
