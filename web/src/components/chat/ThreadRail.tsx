'use client';

import React, { useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Button, Input, Menu, Segmented, Skeleton, cx } from '@/components/ui/primitives';
import { relativeTime } from '@/lib/format';
import type { ChatThread } from '@/types/api';

/** Focus the thread search box. */
export function focusThreadSearch(): void {
  document.querySelector<HTMLInputElement>('[data-thread-search]')?.focus();
}

/** Date group a thread's last activity falls in. */
function groupOf(iso?: string): string {
  if (!iso) return 'Older';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Older';
  const today = new Date();
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((start(today) - start(date)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'Previous 7 days';
  return 'Older';
}

const GROUP_ORDER = ['Today', 'Yesterday', 'Previous 7 days', 'Older'];

/**
 * Render the project's chat threads, grouped by last activity.
 *
 * Search filters titles; Active and Archived switch the set shown. Each row
 * has a hover or focus menu for Rename (inline), Archive or Restore, and Delete.
 *
 * @param props - Threads, selection, and handlers.
 * @returns Thread rail element.
 */
export default function ThreadRail({
  threads,
  activeId,
  loading,
  renamingId,
  onRenamingChange,
  onSelect,
  onCreate,
  onRename,
  onArchive,
  onDelete,
}: {
  threads: ChatThread[];
  activeId: string | null;
  loading?: boolean;
  /** Thread whose title is being edited in the rail. */
  renamingId: string | null;
  onRenamingChange: (id: string | null) => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRename: (id: string, title: string) => void;
  onArchive: (thread: ChatThread) => void;
  onDelete: (thread: ChatThread) => void;
}) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'active' | 'archived'>('active');
  const [draft, setDraft] = useState('');
  const [editingFor, setEditingFor] = useState<string | null>(null);

  if (renamingId !== editingFor) {
    setEditingFor(renamingId);
    setDraft(threads.find((thread) => thread.id === renamingId)?.title || '');
  }

  const counts = {
    active: threads.filter((item) => !item.archived).length,
    archived: threads.filter((item) => item.archived).length,
  };
  const needle = query.trim().toLowerCase();
  const visible = threads
    .filter((thread) => (scope === 'archived' ? thread.archived : !thread.archived))
    .filter((thread) => !needle || thread.title.toLowerCase().includes(needle))
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  const groups = GROUP_ORDER
    .map((name) => ({ name, rows: visible.filter((thread) => groupOf(thread.updated_at) === name) }))
    .filter((group) => group.rows.length);

  /** Save or cancel the inline rename. */
  const finishRename = (id: string, save: boolean) => {
    const title = draft.trim();
    if (save && title && title !== threads.find((thread) => thread.id === id)?.title) onRename(id, title);
    onRenamingChange(null);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-line px-2.5 pb-2 pt-2">
        <div className="flex h-7 items-center gap-1.5">
          <h2 className="text-body-sm font-bold text-text">Threads</h2>
          <Button small icon="plus" className="ml-auto" title="New chat (Alt+N)" onClick={onCreate}>New chat</Button>
        </div>
        <div className="relative">
          <Icon name="search" size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-mute" />
          <Input
            data-thread-search=""
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                setQuery('');
              }
            }}
            placeholder="Search threads"
            aria-label="Search threads"
            className="!h-8 pl-7 pr-7 text-caption"
          />
          <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-line px-1 font-mono text-micro text-text-mute">/</kbd>
        </div>
        <Segmented
          label="Show threads"
          value={scope}
          onChange={(value) => setScope(value as 'active' | 'archived')}
          items={[
            { id: 'active', label: 'Active', count: counts.active },
            { id: 'archived', label: 'Archived', count: counts.archived },
          ]}
          className="w-full"
        />
      </div>

      <div className="aa-scroll min-h-0 flex-1 overflow-y-auto py-1">
        {loading ? (
          <div className="space-y-1.5 px-2.5 py-1" role="status" aria-label="Loading threads">
            {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-9 w-full" />)}
          </div>
        ) : null}
        {!loading && !visible.length ? (
          <p className="px-3 py-6 text-center text-caption text-text-mute">
            {needle ? 'No threads match.' : scope === 'archived' ? 'No archived threads.' : 'No threads yet.'}
          </p>
        ) : null}
        {!loading ? groups.map((group) => (
          <section key={group.name} aria-label={group.name} className="pb-1">
            <h3 className="px-3 pb-0.5 pt-2 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">{group.name}</h3>
            <ul>
              {group.rows.map((thread) => {
                const active = thread.id === activeId;
                if (renamingId === thread.id) {
                  return (
                    <li key={thread.id} className="px-2 py-1">
                      <Input
                        autoFocus
                        value={draft}
                        aria-label="Thread title"
                        className="!h-8 text-caption"
                        onChange={(event) => setDraft(event.target.value)}
                        onBlur={() => finishRename(thread.id, true)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') { event.preventDefault(); finishRename(thread.id, true); }
                          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finishRename(thread.id, false); }
                        }}
                      />
                    </li>
                  );
                }
                return (
                  <li key={thread.id} className={cx('group relative flex items-center', active ? 'bg-accent-soft' : 'hover:bg-hover')}>
                    {active ? <span aria-hidden="true" className="absolute inset-y-1 left-0 w-[3px] rounded-r bg-accent" /> : null}
                    <button
                      type="button"
                      aria-current={active ? 'true' : undefined}
                      onClick={() => onSelect(thread.id)}
                      className="min-w-0 flex-1 py-1.5 pl-3 pr-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40"
                    >
                      <span className={cx('block truncate text-caption', active ? 'font-semibold text-text' : 'text-text')}>{thread.title}</span>
                      <span className="block truncate text-micro text-text-mute">{relativeTime(thread.updated_at) || 'No activity yet'}</span>
                    </button>
                    <div className="shrink-0 pr-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                      <Menu
                        label={'Actions for ' + thread.title}
                        items={[
                          { label: 'Rename', icon: 'edit', onSelect: () => onRenamingChange(thread.id) },
                          { label: thread.archived ? 'Restore' : 'Archive', icon: 'download', onSelect: () => onArchive(thread) },
                          { label: 'Delete…', icon: 'trash', danger: true, onSelect: () => onDelete(thread) },
                        ]}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )) : null}
      </div>
    </div>
  );
}
