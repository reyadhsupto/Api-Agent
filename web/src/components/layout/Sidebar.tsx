'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import Icon, { type IconName } from '@/components/ui/Icon';
import { Badge, Button, Input, Modal, cx } from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { useSession } from '@/context/AuthContext';
import { api } from '@/lib/api';
import ThemeToggle from './ThemeToggle';
import { WORKSPACE_MODULES } from '@/lib/navigation';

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

const NAV: NavEntry[] = [
  { label: 'Home', href: '/workspace', icon: 'home', hint: 'Workspace overview' },
  ...WORKSPACE_MODULES,
];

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
        <span className="flex h-8 w-8 items-center justify-center rounded-md border border-line-accent bg-accent-soft text-[12px] font-extrabold tracking-tight text-text">
          AA
        </span>
        {!collapsed && (
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-bold leading-tight text-text">Api-Agent</span>
            <span className="block text-[10px] font-semibold uppercase tracking-[0.09em] text-text-mute">
              QA Workbench
            </span>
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
          className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.09em] text-text-mute"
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
            'h-9 w-full cursor-pointer rounded-md border border-line-strong bg-panel-alt px-2 text-[12.5px] font-medium text-text',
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
            <summary className="flex cursor-pointer list-none items-center gap-1 text-[11px] font-semibold text-text-dim hover:text-text [&::-webkit-details-marker]:hidden">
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
              {error ? <p className="text-[11px] text-bad">{error}</p> : null}
            </div>
          </details>
        )}
        </> : null}
      </div>

      <nav className="aa-scroll flex-1 overflow-y-auto p-2">
        <ul className="flex flex-col gap-0.5">
          {NAV.map((item) => {
            const active = pathname === item.href || (
              item.href !== '/workspace' && pathname.startsWith(item.href + '/')
            );
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  aria-label={collapsed ? item.label : undefined}
                  onMouseEnter={(event) => showCollapsedTooltip(event, `${item.label} · ${item.hint}`)}
                  onMouseLeave={() => setCollapsedTooltip(null)}
                  onFocus={(event) => showCollapsedTooltip(event, `${item.label} · ${item.hint}`)}
                  onBlur={() => setCollapsedTooltip(null)}
                  className={cx(
                    'flex items-center gap-2 rounded-md border px-2 py-2 transition-colors',
                    collapsed && 'justify-center px-1',
                    'overflow-hidden',
                    active
                      ? 'border-line-accent bg-accent-soft text-text'
                      : 'border-transparent text-text-dim hover:bg-hover hover:text-text',
                  )}
                >
                  <div className="shrink-0"><Icon name={item.icon} size={15} /></div>
                  {!collapsed && (
                    <span className="min-w-0 overflow-hidden">
                      <span className="block truncate text-[12.5px] font-semibold">{item.label}</span>
                      <span className="block truncate text-[10.5px] text-text-mute">{item.hint}</span>
                    </span>
                  )}
                  {collapsed ? <span className="sr-only">{item.label}: {item.hint}</span> : null}
                </Link>
              </li>
            );
          })}
          {identity?.role === 'super_admin' ? (
            <li>
              <Link
                href="/workspace/admin"
                aria-current={pathname === '/workspace/admin' ? 'page' : undefined}
                aria-label={collapsed ? 'Admin' : undefined}
                onMouseEnter={(event) => showCollapsedTooltip(event, 'Admin · Users & Project ACL')}
                onMouseLeave={() => setCollapsedTooltip(null)}
                onFocus={(event) => showCollapsedTooltip(event, 'Admin · Users & Project ACL')}
                onBlur={() => setCollapsedTooltip(null)}
                className={cx(
                  'flex items-center gap-2 rounded-md border px-2 py-2 transition-colors',
                  collapsed && 'justify-center px-1',
                  'overflow-hidden',
                  pathname === '/workspace/admin'
                    ? 'border-line-accent bg-accent-soft text-text'
                    : 'border-transparent text-text-dim hover:bg-hover hover:text-text',
                )}
              >
                <div className="shrink-0"><Icon name="layers" size={15} /></div>
                {!collapsed && (
                  <span className="min-w-0 overflow-hidden">
                    <span className="block truncate text-[12.5px] font-semibold">Admin</span>
                    <span className="block truncate text-[10.5px] text-text-mute">Users &amp; Project ACL</span>
                  </span>
                )}
              </Link>
            </li>
          ) : null}
        </ul>
        {staticPages.length > 0 ? (
          <div className="mt-3 border-t border-line-soft pt-2">
            {!collapsed ? (
              <p className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-[0.09em] text-text-mute">
                Tools
              </p>
            ) : null}
            <ul className="flex flex-col gap-0.5">
              {staticPages.map((page) => {
                const href = `/workspace/tools/${encodeURIComponent(page.slug)}`;
                const active = pathname === href;
                return (
                  <li key={page.slug}>
                    <Link
                      href={href}
                      aria-current={active ? 'page' : undefined}
                      aria-label={collapsed ? page.title : undefined}
                      onMouseEnter={(event) => showCollapsedTooltip(event, `${page.title} · ${page.hint}`)}
                      onMouseLeave={() => setCollapsedTooltip(null)}
                      onFocus={(event) => showCollapsedTooltip(event, `${page.title} · ${page.hint}`)}
                      onBlur={() => setCollapsedTooltip(null)}
                      className={cx(
                        'flex items-center gap-2 rounded-md border px-2 py-2 transition-colors',
                        collapsed && 'justify-center px-1',
                        'overflow-hidden',
                        active
                          ? 'border-line-accent bg-accent-soft text-text'
                          : 'border-transparent text-text-dim hover:bg-hover hover:text-text',
                      )}
                    >
                      <div className="shrink-0">
                        <Icon
                          name={ALLOWED_TOOL_ICONS.has(page.icon as IconName) ? (page.icon as IconName) : 'file'}
                          size={15}
                        />
                      </div>
                      {!collapsed && (
                        <span className="min-w-0 overflow-hidden">
                          <span className="block truncate text-[12.5px] font-semibold">{page.title}</span>
                          <span className="block truncate text-[10.5px] text-text-mute">{page.hint}</span>
                        </span>
                      )}
                    </Link>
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
          {!collapsed ? <span className="text-[12.5px] font-semibold">Project flow</span> : null}
        </button>
      </div>

      <div className={cx('border-t border-line py-3', collapsed ? 'px-2' : 'px-3')}>
        {collapsed ? (
          <Button small icon="chevronRight" onClick={toggleCollapsed} aria-label="Expand sidebar" className="mb-2 w-full" />
        ) : null}
        <ThemeToggle compact={collapsed} />
        {!collapsed && (
          <p className="mt-2 text-[10px] text-text-mute">v0.2.0 / FastAPI + Next.js</p>
        )}
      </div>
      {collapsedTooltip && collapsed ? (
        <div
          role="tooltip"
          className="pointer-events-none fixed z-[100] -translate-y-1/2 max-w-64 break-words rounded-md border border-line-strong bg-elevated px-2.5 py-1.5 text-[11px] font-medium text-text shadow-2"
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
                    <span className="block truncate text-[12px] font-semibold">{project.name}</span>
                    <span className="block truncate font-mono text-[9px] text-text-mute">{project.id}</span>
                  </span>
                  {selected ? <Badge tone="accent" dot={false}>Current</Badge> : null}
                </button>
              );
            })}
            {visibleProjects.length === 0 ? (
              <p className="px-3 py-4 text-center text-[11px] text-text-mute">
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
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            { step: '1', title: 'Home', text: 'Choose a project and get an overview of its testing workspace.' },
            { step: '2', title: 'API Workspace', text: 'Create collections & folders, upload docs (PDF, DOCX, Markdown, TXT) or import OpenAPI/Postman collections, edit requests, inspect responses, and discover dependent flows.' },
            { step: '3', title: 'Test Cases', text: 'Select endpoints, add run-specific requirements, generate independent cases or flows, edit them, and execute tests.' },
            { step: '4', title: 'Project Chat', text: 'Discuss product behavior and uncertainties. Review conversation context, prepare Knowledge Hub updates, and save approved project knowledge.' },
            { step: '5', title: 'Activity', text: 'Inspect generation and Knowledge Hub activity, including prompts, model responses, saved versions, and outcomes.' },
          ].map((item) => (
            <section key={item.step} className="rounded-lg border border-line-soft bg-panel-alt p-3">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-bold text-accent">{item.step}</span>
                <h3 className="text-[12.5px] font-bold text-text">{item.title}</h3>
              </div>
              <p className="mt-2 text-[11.5px] leading-relaxed text-text-dim">{item.text}</p>
            </section>
          ))}
          <section className="rounded-lg border border-line-soft bg-panel-alt p-3 sm:col-span-2">
            <h3 className="text-[12.5px] font-bold text-text">Typical sequence</h3>
            <p className="mt-2 text-[11.5px] leading-relaxed text-text-dim">
              Organize and import requests in API Workspace, select endpoints and generate cases in Test Cases, run and review outcomes, then use Project Chat to curate durable knowledge for future generation. Use Activity to audit what the model received and returned.
            </p>
          </section>
        </div>
      </Modal>
    </aside>
  );
}
