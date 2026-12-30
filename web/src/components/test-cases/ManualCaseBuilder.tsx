'use client';

import React, { useEffect, useId, useRef, useState } from 'react';

import Icon from '@/components/ui/Icon';
import {
  Button, Card, Input, MethodBadge, Notice, Select,
} from '@/components/ui/primitives';
import { buildManualCase } from '@/lib/manualcase';
import { saveCases } from '@/lib/testcases';
import { api } from '@/lib/api';
import type { SavedRequest, TestCase, TestCaseRevision } from '@/types/api';

function requestLabel(item: SavedRequest): string {
  return [item.method || 'GET', item.name || item.url, item.name && item.url ? item.url : ''].filter(Boolean).join(' · ');
}

/** Search saved requests in-place and choose one result from a compact list. */
function RequestPicker({
  endpoints,
  onSelect,
  placeholder,
  ariaLabel,
  resetKey,
  clearAfterSelect = false,
  emptyMessage = 'No saved requests match this search.',
  onQueryChange,
}: {
  endpoints: SavedRequest[];
  onSelect: (item: SavedRequest) => void;
  placeholder: string;
  ariaLabel: string;
  resetKey: number;
  clearAfterSelect?: boolean;
  emptyMessage?: string;
  onQueryChange?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const normalized = query.trim().toLocaleLowerCase();
  const matches = endpoints.filter((item) => !normalized || [item.name, item.method, item.url]
    .some((value) => String(value || '').toLocaleLowerCase().includes(normalized)));

  useEffect(() => setQuery(''), [resetKey]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  return (
    <div ref={rootRef} className="relative min-w-0">
      <Input
        value={query}
        role="combobox"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listboxId}
        className="h-8"
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onChange={(event) => { setQuery(event.target.value); onQueryChange?.(); setOpen(true); }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setOpen(false);
          if (event.key === 'Enter' && open && matches[0]) {
            event.preventDefault();
            onSelect(matches[0]);
            setQuery(clearAfterSelect ? '' : requestLabel(matches[0]));
            setOpen(false);
          }
        }}
      />
      {open ? (
        <div id={listboxId} role="listbox" className="absolute inset-x-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-md border border-line-strong bg-panel p-1 shadow-xl">
          {matches.length ? matches.map((item) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={false}
              title={item.url}
              className="flex w-full min-w-0 items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-panel-alt focus-visible:bg-panel-alt focus-visible:outline-none"
              onClick={() => {
                onSelect(item);
                setQuery(clearAfterSelect ? '' : requestLabel(item));
                setOpen(false);
              }}
            >
              <MethodBadge method={item.method} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-caption font-medium text-text">{item.name || item.url}</span>
                {item.name && item.url ? <span className="block truncate font-mono text-micro text-text-mute">{item.url}</span> : null}
              </span>
            </button>
          )) : <p className="px-2 py-2 text-caption text-text-mute">{emptyMessage}</p>}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Render the manual case builder.
 *
 * Two shapes are supported: a single case copied from one saved request, and an
 * ordered flow copied from several. A manual case is authored by hand rather
 * than generated, so it can be tuned without spending a model call.
 *
 * @param props - Project, saved requests, and the created hook.
 * @returns Manual builder card.
 */
export default function ManualCaseBuilder({
  projectId,
  endpoints,
  revisions = [],
  onCreated,
}: {
  projectId: string;
  endpoints: SavedRequest[];
  revisions?: TestCaseRevision[];
  onCreated: () => Promise<void> | void;
}) {
  const [mode, setMode] = useState<'single' | 'flow' | 'general'>('single');
  const [requestId, setRequestId] = useState('');
  const [pickerResetKey, setPickerResetKey] = useState(0);
  const [flowOrder, setFlowOrder] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [manualSteps, setManualSteps] = useState('');
  const [expectedResult, setExpectedResult] = useState('');
  const [testData, setTestData] = useState('');
  const [collectionId, setCollectionId] = useState('');
  const [collectionName, setCollectionName] = useState('');
  const [createCollectionName, setCreateCollectionName] = useState('');
  const [revisionId, setRevisionId] = useState('');
  const [collections, setCollections] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byId = new Map(endpoints.map((item) => [item.id, item]));

  useEffect(() => {
    if (!projectId) return;
    Promise.all([
      api.get<Array<{ id: string; name: string }>>(`/api/v1/projects/${projectId}/workspace-records/test-case-collections`),
      api.get<Array<{ id: string; name: string }>>(`/api/v1/projects/${projectId}/general-case-collections`),
    ]).then(([saved, legacy]) => {
      const combined = new Map<string, { id: string; name: string }>();
      [...saved, ...legacy].forEach((item) => combined.set(item.id, item));
      setCollections([...combined.values()]);
    }).catch(() => setCollections([]));
  }, [projectId]);

  async function createCollection() {
    const clean = createCollectionName.trim();
    if (!clean) return;
    try {
      const created = await api.post<{ id: string; name: string }>(`/api/v1/projects/${projectId}/workspace-records/test-case-collections`, { name: clean });
      setCollections((current) => [created, ...current]); setCollectionId(created.id); setCollectionName(created.name); setCreateCollectionName('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the test-case collection');
    }
  }

  /**
   * Move one entry inside the flow order.
   *
   * @param index - Current position.
   * @param step - Negative for earlier, positive for later.
   */
  function move(index: number, step: number): void {
    const next = [...flowOrder];
    const target = index + step;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setFlowOrder(next);
  }

  /**
   * Persist the composed case and report success upward.
   */
  async function create(): Promise<void> {
    const chosen = mode === 'single'
      ? endpoints.filter((item) => item.id === requestId)
      : flowOrder.map((id) => byId.get(id)).filter((item): item is SavedRequest => Boolean(item));
    if (mode !== 'general' && chosen.length === 0) {
      setError('Choose at least one saved request.');
      return;
    }
    if (mode === 'general' && !manualSteps.trim()) { setError('Add at least one manual test step.'); return; }
    setBusy(true);
    setError(null);
    try {
      const testCase: TestCase = mode === 'general' ? {
        id: crypto.randomUUID(), type: 'manual', case_kind: 'general', name: name.trim() || 'General test scenario',
        description: description.trim(), manual_steps: manualSteps.split('\n').map((line) => line.trim()).filter(Boolean),
        expected_result: expectedResult.trim(), test_data: testData.trim(),
        case_collection_id: collectionId || '__general_scenarios__', case_collection_name: collectionName || 'General scenarios',
      } : buildManualCase(chosen, name, mode === 'flow');
      if (collectionId) {
        testCase.test_collection_id = collectionId; testCase.test_collection_name = collectionName;
        if (mode === 'general') { testCase.case_collection_id = collectionId; testCase.case_collection_name = collectionName; }
      }
      if (revisionId) {
        await api.post(`/api/v1/projects/${projectId}/test-case-revisions/${revisionId}/append-manual`, { test_case: testCase });
      } else {
        await saveCases(projectId, [testCase]);
      }
      setName('');
      setDescription(''); setManualSteps(''); setExpectedResult(''); setTestData(''); setRevisionId('');
      setFlowOrder([]);
      setPickerResetKey((current) => current + 1);
      if (mode === 'single') setRequestId('');
      await onCreated();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the case');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Icon name="plus" size={13} className="text-accent" />
        <h3 className="text-body-sm font-bold text-text">Add manual test</h3>
        <span className="ml-auto flex gap-1">
          <Button
            small
            tone={mode === 'single' ? 'secondary' : 'ghost'}
            aria-pressed={mode === 'single'}
            onClick={() => { setMode('single'); setRequestId(''); setPickerResetKey((current) => current + 1); }}
          >
            Single test
          </Button>
          <Button
            small
            tone={mode === 'flow' ? 'secondary' : 'ghost'}
            aria-pressed={mode === 'flow'}
            onClick={() => { setMode('flow'); setRequestId(''); setPickerResetKey((current) => current + 1); }}
          >
            Flow
          </Button>
          <Button small tone={mode === 'general' ? 'secondary' : 'ghost'} aria-pressed={mode === 'general'} onClick={() => { setMode('general'); setRequestId(''); setPickerResetKey((current) => current + 1); }}>General</Button>
        </span>
      </div>

      {error ? <div className="mt-1.5"><Notice tone="bad">{error}</Notice></div> : null}

      {endpoints.length === 0 && mode !== 'general' ? (
        <p className="mt-1.5 text-caption text-text-mute">
          Save a request in API Workspace first.
        </p>
      ) : null}

      {mode === 'general' ? (
        <div className="mt-2 space-y-2">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Scenario name" aria-label="Scenario name" />
          <Input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Scenario context (optional)" aria-label="Scenario context" />
          <textarea value={manualSteps} onChange={(event) => setManualSteps(event.target.value)} rows={5} placeholder={'One manual step per line\n1. Sign in as…\n2. Verify…'} aria-label="Manual test steps" className="w-full rounded-md border border-line-strong bg-panel px-3 py-2 text-caption text-text placeholder:text-text-mute" />
          <Input value={expectedResult} maxLength={4000} onChange={(event) => setExpectedResult(event.target.value)} placeholder="Expected outcome (optional)" aria-label="Expected outcome" />
          <Input value={testData} maxLength={4000} onChange={(event) => setTestData(event.target.value)} placeholder="Test data (optional)" aria-label="Test data" />
          <div className="flex justify-end">
            <Button small icon="plus" disabled={busy || !manualSteps.trim()} onClick={() => void create()}>
              {busy ? 'Adding…' : 'Add general case'}
            </Button>
          </div>
        </div>
      ) : null}

      {mode === 'single' && endpoints.length > 0 ? (
        <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2 xl:grid-cols-[minmax(14rem,1.4fr)_minmax(10rem,1fr)_auto]">
          <RequestPicker
            endpoints={endpoints}
            ariaLabel="Search saved requests"
            placeholder={requestId ? 'Change request' : 'Search saved requests'}
            resetKey={pickerResetKey}
            onQueryChange={() => setRequestId('')}
            onSelect={(item) => setRequestId(item.id)}
          />
          <Input
            value={name}
            aria-label="Case name"
            className="h-8"
            placeholder="Defaults to the request name"
            onChange={(event) => setName(event.target.value)}
          />
          <Button small icon="plus" disabled={busy || !requestId} onClick={() => void create()}>
            {busy ? 'Adding' : 'Add case'}
          </Button>
        </div>
      ) : null}

      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <Select value={collectionId} onChange={(event) => { setCollectionId(event.target.value); setCollectionName(collections.find((item) => item.id === event.target.value)?.name || ''); }} aria-label="Test case collection">
          <option value="">No test case collection</option>{collections.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
        <div className="flex gap-1"><Input value={createCollectionName} onChange={(event) => setCreateCollectionName(event.target.value)} placeholder="New case collection" aria-label="New case collection name" /><Button small onClick={() => void createCollection()} disabled={!createCollectionName.trim()}>Create</Button></div>
        <Select value={revisionId} onChange={(event) => setRevisionId(event.target.value)} aria-label="Add to revision"><option value="">Save outside a revision</option>{revisions.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</Select>
      </div>

      {mode === 'flow' && endpoints.length > 0 ? (
        <div className="mt-2 flex flex-col gap-1.5">
          <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-[minmax(14rem,1.4fr)_minmax(10rem,1fr)_auto]">
            <RequestPicker
              endpoints={endpoints.filter((item) => !flowOrder.includes(item.id))}
              ariaLabel="Search saved requests to add as flow steps"
              placeholder="Add a step · search requests"
              resetKey={pickerResetKey + flowOrder.length}
              clearAfterSelect
              emptyMessage={flowOrder.length === endpoints.length ? 'All saved requests are already in this flow.' : 'No saved requests match this search.'}
              onSelect={(item) => setFlowOrder((previous) => [...previous, item.id])}
            />
            <Input
              value={name}
              aria-label="Flow name"
              className="h-8"
              placeholder="Defaults to Manual flow"
              onChange={(event) => setName(event.target.value)}
            />
            <Button
              small
              icon="plus"
              disabled={busy || flowOrder.length === 0}
              onClick={() => void create()}
            >
              {busy ? 'Adding' : 'Add flow'}
            </Button>
          </div>

          <div className="flex flex-col gap-1">
            {flowOrder.length === 0 ? (
              <p className="text-caption text-text-mute">
                No steps yet. Add saved requests in the order they should run.
              </p>
            ) : null}
            {flowOrder.map((id, index) => {
              const item = byId.get(id);
              return (
                <div
                  key={id}
                  className="flex flex-wrap items-center gap-1.5 rounded border border-line bg-panel-alt px-1.5 py-1"
                >
                  <span className="w-4 shrink-0 text-center font-mono text-micro text-text-mute">
                    {String(index + 1)}
                  </span>
                  <MethodBadge method={item?.method} />
                  <span className="min-w-0 flex-1 truncate text-caption text-text">
                    {item?.name || item?.url || id}
                  </span>
                  <Button
                    small
                    onClick={() => move(index, -1)}
                    disabled={index === 0}
                    aria-label="Move step earlier"
                  >
                    Up
                  </Button>
                  <Button
                    small
                    onClick={() => move(index, 1)}
                    disabled={index === flowOrder.length - 1}
                    aria-label="Move step later"
                  >
                    Down
                  </Button>
                  <Button
                    small
                    tone="danger"
                    onClick={() => setFlowOrder((previous) => previous.filter((entry) => entry !== id))}
                  >
                    Remove
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
