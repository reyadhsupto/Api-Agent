'use client';

import React, { useMemo, useRef, useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Button, IconButton, Input, Select, cx, type MenuItem } from '@/components/ui/primitives';
import type { Collection, CollectionFolder, SavedRequest } from '@/types/api';

import { METHODS, isEligible } from './draft';
import NavigatorRow, { type CheckState, type TreeNode } from './NavigatorRow';

/** Actions the navigator offers on collections, folders, and requests. */
export interface NavigatorActions {
  onOpen: (request: SavedRequest) => void;
  onNewRequest: (collectionId?: string, folderId?: string | null) => void;
  onNewCollection: () => void;
  onImport: () => void;
  onNewFolder: (collection: Collection) => void;
  onCollectionSettings: (collection: Collection) => void;
  onRenameCollection: (collection: Collection) => void;
  onExportCollection: (collection: Collection) => void;
  onDeleteCollection: (collection: Collection) => void;
  onRenameFolder: (collection: Collection, folder: CollectionFolder) => void;
  onDeleteFolder: (collection: Collection, folder: CollectionFolder) => void;
  onCopyCurl: (request: SavedRequest, collection: Collection) => void;
  onDuplicate: (request: SavedRequest) => void;
  onMove: (request: SavedRequest, collection: Collection, folderId: string | null) => void;
  onDeleteRequest: (request: SavedRequest) => void;
  onToggleEligible: (requestIds: string[], next: boolean) => void;
  onGenerate: () => void;
  /** Open the collection runner on a collection, or on one folder of it. */
  onRun: (collection: Collection, folder: CollectionFolder | null) => void;
}

/** Focus the navigator search box, if it is on screen. */
export function focusNavigatorSearch(): boolean {
  const input = document.querySelector<HTMLInputElement>('[data-nav-search]');
  if (!input) return false;
  input.focus();
  input.select();
  return true;
}

/** Whether a request matches the search text and method filter. */
function matches(request: SavedRequest, query: string, method: string): boolean {
  const text = (String(request.name) + ' ' + String(request.url) + ' ' + String(request.method)).toLowerCase();
  return (!query || text.includes(query)) && (method === 'All' || String(request.method || '').toUpperCase() === method);
}

/** Combine the generation state of several requests into one checkbox state. */
function combined(requests: SavedRequest[]): CheckState {
  if (requests.length === 0) return 'off';
  const on = requests.filter(isEligible).length;
  return on === 0 ? 'off' : on === requests.length ? 'on' : 'mixed';
}

/**
 * Render the collections navigator: search, method filter, the request tree,
 * and the selection mode that picks requests for test generation.
 *
 * The tree is one tab stop. Arrow keys move, Right and Left expand and
 * collapse, Enter opens a request, and Space toggles a row in selection mode.
 * Requests can be dragged onto a folder, a collection, or a request in the
 * same collection to move them.
 *
 * @param props - Collections, the open request, selection state, and actions.
 * @returns Navigator column.
 */
export default function RequestNavigator({
  collections,
  currentSavedId,
  selecting,
  onSelectingChange,
  eligibleCount,
  actions,
  headerAction,
}: {
  collections: Collection[];
  currentSavedId?: string;
  selecting: boolean;
  onSelectingChange: (next: boolean) => void;
  eligibleCount: number;
  actions: NavigatorActions;
  /** Collapse (wide layout) or close (drawer) control for the header. */
  headerAction?: React.ReactNode;
}) {
  const [search, setSearch] = useState('');
  const [method, setMethod] = useState('All');
  // Collections and folders start collapsed; this holds the ones opened.
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [dragging, setDragging] = useState<{ id: string; collectionId: string; folderId: string | null } | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  const query = search.trim().toLowerCase();
  const filtering = Boolean(query) || method !== 'All';

  // Flatten the visible tree once per change so rendering and keys share it.
  const { nodes, groupRequests, parents } = useMemo(() => {
    const list: TreeNode[] = [];
    const members = new Map<string, SavedRequest[]>();
    const parentOf = new Map<string, string>();
    collections.forEach((collection) => {
      const all = collection.requests || [];
      const visible = all.filter((request) => matches(request, query, method));
      if (filtering && visible.length === 0) return;
      const expanded = filtering || Boolean(opened[collection.id]);
      members.set(collection.id, visible);
      list.push({ kind: 'collection', id: collection.id, collection, count: visible.length, expanded });
      if (!expanded) return;
      const folders = collection.folders || [];
      const folderIds = new Set(folders.map((folder) => folder.id));
      folders.forEach((folder) => {
        const inFolder = visible.filter((request) => request.folder_id === folder.id);
        if (filtering && inFolder.length === 0) return;
        const key = 'folder:' + folder.id;
        const open = filtering || Boolean(opened[key]);
        members.set(key, inFolder);
        parentOf.set(key, collection.id);
        list.push({ kind: 'folder', id: key, collection, folder, count: inFolder.length, expanded: open });
        if (!open) return;
        inFolder.forEach((request) => {
          parentOf.set(request.id, key);
          list.push({ kind: 'request', id: request.id, collection, request, depth: 2 });
        });
      });
      visible
        .filter((request) => !request.folder_id || !folderIds.has(request.folder_id))
        .forEach((request) => {
          parentOf.set(request.id, collection.id);
          list.push({ kind: 'request', id: request.id, collection, request, depth: 1 });
        });
    });
    return { nodes: list, groupRequests: members, parents: parentOf };
  }, [collections, query, method, filtering, opened]);

  const focusId = focusedId && nodes.some((node) => node.id === focusedId) ? focusedId : nodes[0]?.id ?? null;

  /** Move the tab stop to a row and focus it. */
  const focusNode = (id: string | undefined) => {
    if (!id) return;
    setFocusedId(id);
    const element = treeRef.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: 'nearest' });
  };

  /** Expand or collapse one collection or folder row. */
  const setExpanded = (node: TreeNode, open: boolean) => {
    if (node.kind === 'request' || filtering) return;
    setOpened((current) => ({ ...current, [node.id]: open }));
  };

  /** Requests a row stands for in selection mode. */
  const requestsOf = (node: TreeNode): SavedRequest[] => (
    node.kind === 'request' ? [node.request] : groupRequests.get(node.id) || []
  );

  /** Check state of a row. */
  const checkOf = (node: TreeNode): CheckState => (
    node.kind === 'request' ? (isEligible(node.request) ? 'on' : 'off') : combined(requestsOf(node))
  );

  /** Flip the generation state of every request a row stands for. */
  const toggleCheck = (node: TreeNode) => {
    const targets = requestsOf(node);
    if (targets.length === 0) return;
    actions.onToggleEligible(targets.map((request) => request.id), checkOf(node) !== 'on');
  };

  /** Run the row's main action: toggle in selection mode, otherwise open or expand. */
  const activate = (node: TreeNode) => {
    if (selecting) {
      toggleCheck(node);
      return;
    }
    if (node.kind === 'request') actions.onOpen(node.request);
    else setExpanded(node, !node.expanded);
  };

  /** Keyboard navigation for the whole tree. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const index = nodes.findIndex((node) => node.id === focusId);
    const node = nodes[index];
    if (!node) return;
    const handled = () => event.preventDefault();
    switch (event.key) {
      case 'ArrowDown': handled(); focusNode(nodes[Math.min(nodes.length - 1, index + 1)]?.id); break;
      case 'ArrowUp': handled(); focusNode(nodes[Math.max(0, index - 1)]?.id); break;
      case 'Home': handled(); focusNode(nodes[0]?.id); break;
      case 'End': handled(); focusNode(nodes[nodes.length - 1]?.id); break;
      case 'ArrowRight':
        handled();
        if (node.kind !== 'request' && !node.expanded) setExpanded(node, true);
        else if (node.kind !== 'request') focusNode(nodes[index + 1]?.id);
        break;
      case 'ArrowLeft':
        handled();
        if (node.kind !== 'request' && node.expanded && !filtering) setExpanded(node, false);
        else focusNode(parents.get(node.id));
        break;
      case 'Enter': handled(); activate(node); break;
      case ' ':
        handled();
        if (selecting) toggleCheck(node);
        else activate(node);
        break;
      default:
    }
  };

  /** Menu items for one row. */
  const menuFor = (node: TreeNode): MenuItem[] => {
    if (node.kind === 'collection') {
      const { collection } = node;
      return [
        { label: 'New request', icon: 'plus', onSelect: () => actions.onNewRequest(collection.id, null) },
        { label: 'New folder', icon: 'layers', onSelect: () => actions.onNewFolder(collection) },
        { label: 'Run collection', icon: 'play', onSelect: () => actions.onRun(collection, null) },
        { label: 'Variables, auth and scripts', icon: 'lock', onSelect: () => actions.onCollectionSettings(collection) },
        { label: 'Rename', icon: 'edit', onSelect: () => actions.onRenameCollection(collection) },
        { label: 'Export Postman', icon: 'download', onSelect: () => actions.onExportCollection(collection) },
        { label: 'Delete collection', icon: 'trash', danger: true, onSelect: () => actions.onDeleteCollection(collection) },
      ];
    }
    if (node.kind === 'folder') {
      const { collection, folder } = node;
      return [
        { label: 'New request here', icon: 'plus', onSelect: () => actions.onNewRequest(collection.id, folder.id) },
        { label: 'Run folder', icon: 'play', onSelect: () => actions.onRun(collection, folder) },
        { label: 'Rename', icon: 'edit', onSelect: () => actions.onRenameFolder(collection, folder) },
        { label: 'Delete folder', icon: 'trash', danger: true, onSelect: () => actions.onDeleteFolder(collection, folder) },
      ];
    }
    const { collection, request } = node;
    return [
      { label: 'Open', icon: 'external', onSelect: () => actions.onOpen(request) },
      { label: 'Copy as cURL', icon: 'copy', onSelect: () => actions.onCopyCurl(request, collection) },
      { label: 'Duplicate', icon: 'copy', onSelect: () => actions.onDuplicate(request) },
      ...(request.folder_id ? [{ label: 'Move to collection root', icon: 'layers' as const, onSelect: () => actions.onMove(request, collection, null) }] : []),
      { label: 'Delete request', icon: 'trash', danger: true, onSelect: () => actions.onDeleteRequest(request) },
    ];
  };

  /** Folder a dragged request would move to when dropped on this row, or undefined. */
  const dropFolder = (node: TreeNode): string | null | undefined => {
    if (!dragging || node.collection.id !== dragging.collectionId) return undefined;
    const target = node.kind === 'collection' ? null
      : node.kind === 'folder' ? node.folder.id
        : node.request.folder_id ?? null;
    return target === dragging.folderId ? undefined : target;
  };

  /** Drag handlers for one row. */
  const dragProps = (node: TreeNode) => ({
    onDragStart: node.kind === 'request' ? (event: React.DragEvent) => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', node.request.id);
      setDragging({ id: node.request.id, collectionId: node.collection.id, folderId: node.request.folder_id ?? null });
    } : undefined,
    onDragEnd: () => {
      setDragging(null);
      setDropId(null);
    },
    onDragOver: (event: React.DragEvent) => {
      if (dropFolder(node) === undefined) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const highlight = node.kind === 'request' ? parents.get(node.id) || null : node.id;
      if (highlight !== dropId) setDropId(highlight);
    },
    onDragLeave: () => undefined,
    onDrop: (event: React.DragEvent) => {
      const target = dropFolder(node);
      event.preventDefault();
      if (target !== undefined && dragging) {
        const request = (node.collection.requests || []).find((item) => item.id === dragging.id);
        if (request) actions.onMove(request, node.collection, target);
      }
      setDragging(null);
      setDropId(null);
    },
  });

  const total = collections.reduce((sum, collection) => sum + (collection.requests || []).length, 0);

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line pl-3 pr-1">
        <h2 className="min-w-0 flex-1 truncate text-body-sm font-bold text-text">
          Collections
          <span className="ml-1.5 font-mono text-micro font-normal text-text-mute">{String(total)}</span>
        </h2>
        <IconButton icon="plus" label="New collection" onClick={actions.onNewCollection} />
        {headerAction}
      </div>

      {collections.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
          <Icon name="layers" size={22} className="text-text-mute" />
          <div>
            <p className="text-body-sm font-semibold text-text">No collections yet</p>
            <p className="mt-0.5 text-caption text-text-mute">Collections group saved requests.</p>
          </div>
          <div className="flex flex-wrap justify-center gap-1.5">
            <Button small icon="plus" onClick={actions.onNewCollection}>New collection</Button>
            <Button small icon="file" onClick={actions.onImport}>Import</Button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-1 px-2 py-2">
            <div className="relative min-w-0 flex-1">
              <Icon name="search" size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-text-mute" />
              <Input
                value={search}
                aria-label="Search requests"
                placeholder="Search"
                title="Search by name, URL, or method. Press / to focus."
                className="!h-8 pl-7 pr-6"
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && search) {
                    event.preventDefault();
                    event.stopPropagation();
                    setSearch('');
                  } else if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    focusNode(nodes[0]?.id);
                  }
                }}
                data-nav-search=""
                data-autofocus=""
              />
              {!search ? (
                <kbd className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 rounded border border-line px-1 font-mono text-micro text-text-mute">/</kbd>
              ) : null}
            </div>
            <div className="w-[5.25rem] shrink-0">
              <Select
                value={method}
                aria-label="Filter by method"
                title="Show only requests with this method."
                className="!h-8 px-1.5 text-caption"
                onChange={(event) => setMethod(event.target.value)}
              >
                <option value="All">All</option>
                {METHODS.map((item) => <option key={item} value={item}>{item}</option>)}
              </Select>
            </div>
          </div>

          <div
            ref={treeRef}
            role="tree"
            aria-label="Collections"
            aria-multiselectable={selecting || undefined}
            onKeyDown={onKeyDown}
            className="aa-scroll min-h-0 flex-1 overflow-y-auto px-1.5 pb-2"
          >
            {nodes.length === 0 ? (
              <div className="px-2 py-6 text-center">
                <p className="text-caption text-text-mute">No requests match.</p>
                <Button small tone="ghost" className="mt-1" onClick={() => { setSearch(''); setMethod('All'); }}>
                  Clear filters
                </Button>
              </div>
            ) : nodes.map((node) => (
              <NavigatorRow
                key={node.id}
                node={node}
                focused={node.id === focusId}
                current={node.kind === 'request' && node.request.id === currentSavedId}
                selecting={selecting}
                check={selecting || node.kind === 'request' ? checkOf(node) : 'off'}
                dropActive={Boolean(dragging) && dropId === node.id}
                menuItems={menuFor(node)}
                onActivate={() => activate(node)}
                onFocusRow={() => setFocusedId(node.id)}
                {...dragProps(node)}
              />
            ))}
          </div>

          <div className={cx('shrink-0 border-t border-line px-2 py-2', selecting && 'bg-accent-soft')}>
            {selecting ? (
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate text-caption font-semibold text-text">
                  {String(eligibleCount)} selected
                </span>
                <Button small tone="primary" disabled={eligibleCount === 0} onClick={actions.onGenerate}>
                  Generate tests
                </Button>
                <Button small onClick={() => onSelectingChange(false)}>Done</Button>
              </div>
            ) : (
              <Button
                small
                tone="ghost"
                icon="check"
                className="w-full justify-start"
                title="Choose which requests Test Cases generates tests for. Saved in this browser."
                onClick={() => onSelectingChange(true)}
              >
                Select for tests
                <span className="ml-auto font-mono text-micro text-text-mute">{String(eligibleCount)}</span>
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
