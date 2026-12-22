'use client';

import React, { useCallback } from 'react';

import Icon from '@/components/ui/Icon';
import { Menu, cx, type MenuItem } from '@/components/ui/primitives';
import type { Collection, CollectionFolder, SavedRequest } from '@/types/api';

import { methodTextClass } from './draft';

/** One visible row of the collections tree. */
export type TreeNode =
  | { kind: 'collection'; id: string; collection: Collection; count: number; expanded: boolean }
  | { kind: 'folder'; id: string; collection: Collection; folder: CollectionFolder; count: number; expanded: boolean }
  | { kind: 'request'; id: string; collection: Collection; request: SavedRequest; depth: 1 | 2 };

/** Check state of a row in selection mode. */
export type CheckState = 'on' | 'off' | 'mixed';

/** Native checkbox that can show the mixed state of a collection or folder. */
function TriCheckbox({ state, label }: { state: CheckState; label: string }) {
  const setRef = useCallback((element: HTMLInputElement | null) => {
    if (element) element.indeterminate = state === 'mixed';
  }, [state]);
  return (
    <input
      ref={setRef}
      type="checkbox"
      tabIndex={-1}
      aria-hidden="true"
      title={label}
      checked={state === 'on'}
      readOnly
      className="pointer-events-none h-3.5 w-3.5 shrink-0 accent-accent"
    />
  );
}

/**
 * Render one 28px row of the collections tree.
 *
 * The row is a treeitem; its actions menu sits at the end and shows on hover
 * or focus. In selection mode the row shows a checkbox and a click toggles it.
 *
 * @param props - Node, state flags, handlers, and menu items.
 * @returns Tree row element.
 */
export default function NavigatorRow({
  node,
  focused,
  current,
  selecting,
  check,
  dropActive,
  menuItems,
  onActivate,
  onFocusRow,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  node: TreeNode;
  /** This row holds the tree's single tab stop. */
  focused: boolean;
  /** The request is open in the active tab. */
  current: boolean;
  selecting: boolean;
  check: CheckState;
  /** A dragged request would land here. */
  dropActive: boolean;
  menuItems: MenuItem[];
  onActivate: () => void;
  onFocusRow: () => void;
  onDragStart?: (event: React.DragEvent) => void;
  onDragEnd?: () => void;
  onDragOver?: (event: React.DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (event: React.DragEvent) => void;
}) {
  const depth = node.kind === 'collection' ? 0 : node.kind === 'folder' ? 1 : node.depth;
  const group = node.kind !== 'request';
  const name = node.kind === 'collection'
    ? node.collection.name
    : node.kind === 'folder' ? node.folder.name : node.request.name || 'Untitled request';
  const eligible = node.kind === 'request' && check === 'on';
  const draggable = node.kind === 'request' && !selecting;

  return (
    <div
      role="treeitem"
      data-node-id={node.id}
      aria-level={depth + 1}
      aria-expanded={group ? node.expanded : undefined}
      aria-selected={selecting ? check === 'on' : current}
      aria-checked={selecting ? (check === 'mixed' ? 'mixed' : check === 'on') : undefined}
      aria-label={node.kind === 'request' ? `${node.request.method} ${name}` : name}
      tabIndex={focused ? 0 : -1}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onFocusRow();
      }}
      onClick={() => {
        onFocusRow();
        onActivate();
      }}
      title={node.kind === 'request' ? `${node.request.method} ${node.request.url || ''}` : undefined}
      style={{ paddingLeft: 6 + depth * 14 }}
      className={cx(
        'group relative flex h-7 cursor-pointer select-none items-center gap-1.5 rounded-md pr-0.5 text-body-sm outline-none',
        'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60',
        current && !selecting ? 'bg-accent-soft text-text' : 'hover:bg-hover',
        dropActive && 'bg-accent-soft ring-1 ring-inset ring-accent',
        draggable && 'active:cursor-grabbing',
      )}
    >
      {current && !selecting ? <span aria-hidden="true" className="absolute inset-y-1 left-0 w-0.5 rounded-pill bg-accent" /> : null}
      {selecting ? <TriCheckbox state={check} label={check === 'on' ? 'Selected for test generation' : 'Not selected'} /> : null}
      {group ? (
        <Icon name={node.expanded ? 'chevronDown' : 'chevronRight'} size={12} className="shrink-0 text-text-mute" />
      ) : null}
      {node.kind === 'folder' ? <Icon name="layers" size={12} className="shrink-0 text-text-mute" /> : null}
      {node.kind === 'request' ? (
        <span className={cx('w-11 shrink-0 font-mono text-[0.625rem] font-bold uppercase tracking-label', methodTextClass(node.request.method))}>
          {String(node.request.method || 'GET').toUpperCase()}
        </span>
      ) : null}
      <span className={cx(
        'min-w-0 flex-1 truncate',
        node.kind === 'collection' ? 'font-semibold text-text' : node.kind === 'folder' ? 'font-medium text-text-dim' : 'text-text',
      )}
      >
        {name}
      </span>
      {eligible && !selecting ? (
        <span
          aria-hidden="true"
          title="Selected for test generation"
          className="h-1.5 w-1.5 shrink-0 rounded-pill bg-accent"
        />
      ) : null}
      {group ? (
        <span className="shrink-0 font-mono text-micro tabular-nums text-text-mute group-hover:hidden group-focus-within:hidden">
          {String(node.count)}
        </span>
      ) : null}
      {!selecting ? (
        <div
          className={cx(
            '-my-1 hidden shrink-0 group-hover:block group-focus-within:block has-[[aria-expanded=true]]:block',
            focused && 'max-lg:block',
          )}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Menu label={'Actions for ' + name} items={menuItems} />
        </div>
      ) : null}
    </div>
  );
}
