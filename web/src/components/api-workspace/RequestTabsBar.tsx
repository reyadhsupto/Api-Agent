'use client';

import React, { useState } from 'react';

import Icon from '@/components/ui/Icon';
import { IconButton, Select, cx } from '@/components/ui/primitives';
import type { ProjectEnvironment } from '@/types/api';

import { methodTextClass, type Draft } from './draft';

/**
 * Render the strip of open request tabs with the environment picker.
 *
 * Tabs show the method, name, and an unsaved dot. A middle click closes a
 * tab, and tabs can be dragged to reorder them.
 *
 * @param props - Tabs, the active tab, handlers, and environments.
 * @returns Tab strip element.
 */
export default function RequestTabsBar({
  drafts,
  activeId,
  onSelect,
  onClose,
  onNew,
  onReorder,
  environments,
  onActivateEnvironment,
  onManageEnvironments,
  onOpenCollections,
  newShortcut,
  closeShortcut,
  pinned,
}: {
  drafts: Draft[];
  activeId: string | null;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onNew: () => void;
  onReorder: (sourceTabId: string, targetTabId: string) => void;
  environments: ProjectEnvironment[];
  onActivateEnvironment: (envId: string) => void;
  onManageEnvironments: () => void;
  /** Shown below the wide breakpoint, where the navigator is a drawer. */
  onOpenCollections?: () => void;
  newShortcut: string;
  closeShortcut: string;
  /** The Runner tab, shown first while the runner is open. */
  pinned?: { active: boolean; running: boolean; onSelect: () => void; onClose: () => void };
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const activeEnv = environments.find((env) => env.is_active)?.id || '';

  return (
    <div className="flex h-10 shrink-0 items-stretch border-b border-line bg-panel">
      {onOpenCollections ? (
        <button
          type="button"
          onClick={onOpenCollections}
          className="flex shrink-0 items-center gap-1.5 border-r border-line px-3 text-caption font-semibold text-text-dim hover:bg-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
        >
          <Icon name="layers" size={14} />
          Collections
        </button>
      ) : null}
      <div className="aa-scroll flex min-w-0 flex-1 items-stretch overflow-x-auto" aria-label="Open requests">
        {pinned ? (
          <div className={cx('group relative flex shrink-0 items-center border-r border-line', pinned.active ? 'bg-canvas' : 'hover:bg-hover')}>
            {pinned.active ? <span aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 bg-accent" /> : null}
            <button
              type="button"
              onClick={pinned.onSelect}
              aria-current={pinned.active ? 'page' : undefined}
              className="flex h-full items-center gap-1.5 pl-3 pr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
            >
              <Icon name="play" size={13} className={pinned.running ? 'text-accent' : 'text-text-mute'} />
              <span className={cx('text-caption', pinned.active ? 'font-semibold text-text' : 'text-text-dim')}>Runner</span>
              {pinned.running ? <span aria-label="A run is going on" className="h-2 w-2 animate-pulse rounded-pill bg-accent" /> : null}
            </button>
            <button
              type="button"
              aria-label="Close the runner"
              onClick={pinned.onClose}
              className="mx-1 flex h-5 w-5 items-center justify-center rounded text-text-mute hover:bg-active hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        ) : null}
        {drafts.map((draft) => {
          const active = draft.tabId === activeId;
          const name = draft.name || 'Untitled';
          return (
            <div
              key={draft.tabId}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', draft.tabId);
                setDragId(draft.tabId);
              }}
              onDragEnd={() => setDragId(null)}
              onDragOver={(event) => {
                if (dragId) event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragId) onReorder(dragId, draft.tabId);
                setDragId(null);
              }}
              className={cx(
                'group relative flex max-w-[14rem] shrink-0 items-center border-r border-line-soft',
                active ? 'bg-canvas' : 'hover:bg-hover',
                dragId === draft.tabId && 'opacity-50',
              )}
            >
              {active ? <span aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 bg-accent" /> : null}
              <button
                type="button"
                onClick={() => onSelect(draft.tabId)}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    onClose(draft.tabId);
                  }
                }}
                aria-current={active ? 'page' : undefined}
                title={`${draft.method} ${name}${draft.url ? '\n' + draft.url : ''}`}
                className="flex h-full min-w-0 items-center gap-1.5 pl-3 pr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
              >
                <span className={cx('shrink-0 font-mono text-micro font-bold', methodTextClass(draft.method))}>
                  {draft.method}
                </span>
                <span className={cx('truncate text-caption', active ? 'font-semibold text-text' : 'text-text-dim')}>{name}</span>
              </button>
              <span className="relative flex h-6 w-6 shrink-0 items-center justify-center">
                {draft.dirty ? (
                  <span
                    aria-label="Unsaved changes"
                    className="h-2 w-2 rounded-pill bg-accent group-hover:hidden group-focus-within:hidden"
                  />
                ) : null}
                <button
                  type="button"
                  aria-label={'Close ' + name}
                  title={'Close tab (' + closeShortcut + ')'}
                  onClick={() => onClose(draft.tabId)}
                  className={cx(
                    'absolute inset-0 m-auto flex h-5 w-5 items-center justify-center rounded text-text-mute hover:bg-active hover:text-text',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                    draft.dirty ? 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100' : active ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                  )}
                >
                  <Icon name="close" size={12} />
                </button>
              </span>
            </div>
          );
        })}
        <IconButton icon="plus" label={'New request (' + newShortcut + ')'} className="my-auto ml-1" onClick={onNew} />
      </div>
      <div className="flex shrink-0 items-center gap-1 border-l border-line pl-2 pr-1">
        <div className="w-40">
          <Select
            value={activeEnv}
            aria-label="Active environment"
            title="Active environment. Its {{variables}} override collection defaults."
            className="!h-7 text-caption"
            onChange={(event) => onActivateEnvironment(event.target.value)}
          >
            <option value="">No environment</option>
            {environments.map((env) => <option key={env.id} value={env.id}>{env.name}</option>)}
          </Select>
        </div>
        <IconButton icon="edit" label="Manage environments" onClick={onManageEnvironments} />
      </div>
    </div>
  );
}
