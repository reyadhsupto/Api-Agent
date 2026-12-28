'use client';

import React, { useCallback, useEffect, useState } from 'react';

import { Button, Input, Select } from '@/components/ui/primitives';
import { api } from '@/lib/api';

/** A saved test case collection (a `test-case-collections` record). */
export interface TestCollection {
  id: string;
  name: string;
}

const NEW_OPTION = '__new__';
const NAME_LIMIT = 120;

/** Route of the project's test case collections. */
function collectionsRoute(projectId: string): string {
  return '/api/v1/projects/' + encodeURIComponent(projectId) + '/workspace-records/test-case-collections';
}

/**
 * Load a project's test case collections.
 *
 * For screens that do not already hold the list, such as API Workspace.
 *
 * @param projectId - Owning project; empty loads nothing.
 * @param enabled - Load only while true (for example, while a dialog is open).
 * @returns The collections, a load error, and a reload function.
 */
export function useTestCollections(projectId: string, enabled = true) {
  const [collections, setCollections] = useState<TestCollection[]>([]);
  const [error, setError] = useState<string | null>(null);

  /** Fetch the list again. */
  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      const items = await api.get<TestCollection[]>(collectionsRoute(projectId));
      setCollections(Array.isArray(items) ? items : []);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load test case collections');
    }
  }, [projectId]);

  useEffect(() => {
    if (!enabled || !projectId) return;
    let live = true;
    api.get<TestCollection[]>(collectionsRoute(projectId))
      .then((items) => { if (live) { setCollections(Array.isArray(items) ? items : []); setError(null); } })
      .catch((caught) => { if (live) setError(caught instanceof Error ? caught.message : 'Could not load test case collections'); });
    return () => { live = false; };
  }, [projectId, enabled]);

  return { collections, error, reload };
}

/**
 * Choose the test case collection that receives new cases, or create one.
 *
 * "New collection…" opens a name field in place. Creating a collection whose
 * name matches an existing one (ignoring case) selects that one instead of
 * making a duplicate.
 *
 * @param props - Project, the chosen ID, the known collections, and handlers.
 * @returns Select with an inline create row.
 */
export default function TestCollectionPicker({
  projectId,
  value,
  onChange,
  collections,
  onCreated,
  loadError,
  hint,
  disabled = false,
  id,
}: {
  projectId: string;
  /** Chosen collection ID; empty means no collection. */
  value: string;
  onChange: (collectionId: string, collection: TestCollection | null) => void;
  collections: TestCollection[];
  /** Called after a collection is created, so the owner can refresh its list. */
  onCreated?: (collection: TestCollection) => void;
  /** Why the list could not be loaded, if it failed. */
  loadError?: string | null;
  /** Line under the select describing where cases go; replaced while naming a new collection. */
  hint?: React.ReactNode;
  disabled?: boolean;
  id?: string;
}) {
  // Collections created here show at once, before the owner's list reloads.
  const [created, setCreated] = useState<TestCollection[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const known = new Map<string, TestCollection>();
  [...collections, ...created].forEach((item) => known.set(item.id, item));
  const options = [...known.values()].sort((left, right) => left.name.localeCompare(right.name));
  const missing = Boolean(value) && !known.has(value);

  /** Select an existing collection with this name, or create it. */
  const create = async () => {
    const clean = name.trim();
    if (!clean || busy) return;
    const existing = options.find((item) => item.name.trim().toLowerCase() === clean.toLowerCase());
    if (existing) {
      onChange(existing.id, existing);
      setCreating(false); setName(''); setError(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await api.post<TestCollection>(collectionsRoute(projectId), { name: clean });
      if (!saved || !saved.id) throw new Error('The server did not return the new collection.');
      const collection = { id: String(saved.id), name: String(saved.name || clean) };
      setCreated((current) => [...current, collection]);
      onChange(collection.id, collection);
      onCreated?.(collection);
      setCreating(false);
      setName('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the collection');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Select
        id={id}
        value={creating ? NEW_OPTION : value}
        className="h-8"
        aria-label="Test case collection"
        disabled={disabled || busy}
        onChange={(event) => {
          const next = event.target.value;
          setError(null);
          if (next === NEW_OPTION) { setCreating(true); return; }
          setCreating(false);
          onChange(next, known.get(next) || null);
        }}
      >
        <option value="">No collection</option>
        {missing ? <option value={value}>Unavailable collection</option> : null}
        {options.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        <option value={NEW_OPTION}>New collection…</option>
      </Select>
      {creating ? (
        <div className="flex gap-1.5">
          <Input
            autoFocus
            value={name}
            maxLength={NAME_LIMIT}
            className="h-8 min-w-0 flex-1"
            placeholder="Collection name"
            aria-label="New collection name"
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); void create(); }
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setCreating(false); setName(''); setError(null); }
            }}
          />
          <Button small tone="primary" loading={busy} disabled={busy || !name.trim()} onClick={() => void create()}>
            Create
          </Button>
          <Button small tone="ghost" disabled={busy} onClick={() => { setCreating(false); setName(''); setError(null); }}>
            Cancel
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-caption text-bad">{error}</p> : null}
      {!error && missing ? (
        <p className="text-caption text-warn">This collection was deleted. Choose another one or create a new one.</p>
      ) : null}
      {!error && loadError ? <p className="text-caption text-warn">Could not load collections: {loadError}</p> : null}
      {!error && !missing && creating ? (
        <p className="text-caption text-text-mute">Press Create to add the collection and choose it.</p>
      ) : null}
      {!error && !missing && !creating && hint ? <p className="text-caption text-text-mute">{hint}</p> : null}
    </div>
  );
}
