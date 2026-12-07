'use client';

import React, { useEffect, useState } from 'react';

import Icon from '@/components/ui/Icon';
import {
  Button, Card, Input, MethodBadge, Notice, Select,
} from '@/components/ui/primitives';
import { buildManualCase } from '@/lib/manualcase';
import { saveCases } from '@/lib/testcases';
import { api } from '@/lib/api';
import type { SavedRequest, TestCase, TestCaseRevision, TestRun } from '@/types/api';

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
  runs = [],
  onCreated,
}: {
  projectId: string;
  endpoints: SavedRequest[];
  revisions?: TestCaseRevision[];
  runs?: TestRun[];
  onCreated: () => Promise<void> | void;
}) {
  const [mode, setMode] = useState<'single' | 'flow' | 'general'>('single');
  const [requestId, setRequestId] = useState('');
  const [flowOrder, setFlowOrder] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [manualSteps, setManualSteps] = useState('');
  const [collectionId, setCollectionId] = useState('');
  const [collectionName, setCollectionName] = useState('');
  const [createCollectionName, setCreateCollectionName] = useState('');
  const [revisionId, setRevisionId] = useState('');
  const [suiteId, setSuiteId] = useState('');
  const [collections, setCollections] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byId = new Map(endpoints.map((item) => [item.id, item]));
  const remaining = endpoints.filter((item) => !flowOrder.includes(item.id));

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
        case_collection_id: collectionId || '__general_scenarios__', case_collection_name: collectionName || 'General scenarios',
      } : buildManualCase(chosen, name, mode === 'flow');
      if (collectionId) {
        testCase.test_collection_id = collectionId; testCase.test_collection_name = collectionName;
        if (mode === 'general') { testCase.case_collection_id = collectionId; testCase.case_collection_name = collectionName; }
      }
      if (revisionId) {
        const response = await api.post<{ test_cases: TestCase[] }>(`/api/v1/projects/${projectId}/test-case-revisions/${revisionId}/append-manual`, { test_case: testCase });
        if (suiteId) {
          const suite = runs.find((item) => item.id === suiteId);
          const appendedCaseId = response.test_cases[response.test_cases.length - 1]?.id;
          if (suite && appendedCaseId) await api.put(`/api/v1/projects/${projectId}/test-runs/${suiteId}`, { name: suite.name, case_ids: [...new Set([...suite.case_ids, appendedCaseId])] });
        }
      } else {
        await saveCases(projectId, [testCase]);
        if (suiteId) {
          const suite = runs.find((item) => item.id === suiteId);
          if (suite) await api.put(`/api/v1/projects/${projectId}/test-runs/${suiteId}`, { name: suite.name, case_ids: [...new Set([...suite.case_ids, testCase.id])] });
        }
      }
      setName('');
      setDescription(''); setManualSteps(''); setRevisionId(''); setSuiteId('');
      setFlowOrder([]);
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
        <h3 className="text-[12px] font-bold text-text">Add manual test</h3>
        <span className="ml-auto flex gap-1">
          <Button
            small
            tone={mode === 'single' ? 'secondary' : 'ghost'}
            aria-pressed={mode === 'single'}
            onClick={() => setMode('single')}
          >
            Single test
          </Button>
          <Button
            small
            tone={mode === 'flow' ? 'secondary' : 'ghost'}
            aria-pressed={mode === 'flow'}
            onClick={() => setMode('flow')}
          >
            Flow
          </Button>
          <Button small tone={mode === 'general' ? 'secondary' : 'ghost'} aria-pressed={mode === 'general'} onClick={() => setMode('general')}>General</Button>
        </span>
      </div>

      {error ? <div className="mt-1.5"><Notice tone="bad">{error}</Notice></div> : null}

      {endpoints.length === 0 && mode !== 'general' ? (
        <p className="mt-1.5 text-[11px] text-text-mute">
          Save a request in API Workspace first.
        </p>
      ) : null}

      {mode === 'general' ? (
        <div className="mt-2 space-y-2">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Scenario name" aria-label="Scenario name" />
          <Input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Scenario context (optional)" aria-label="Scenario context" />
          <textarea value={manualSteps} onChange={(event) => setManualSteps(event.target.value)} rows={5} placeholder={'One manual step per line\n1. Sign in as…\n2. Verify…'} aria-label="Manual test steps" className="w-full rounded-md border border-line-strong bg-panel px-3 py-2 text-xs text-text placeholder:text-text-mute" />
          <div className="flex justify-end">
            <Button small icon="plus" disabled={busy || !manualSteps.trim()} onClick={() => void create()}>
              {busy ? 'Adding…' : 'Add general case'}
            </Button>
          </div>
        </div>
      ) : null}

      {mode === 'single' && endpoints.length > 0 ? (
        <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-[1.4fr_1.4fr_auto]">
          <Select
            value={requestId}
            aria-label="Saved request"
            className="h-8"
            onChange={(event) => setRequestId(event.target.value)}
          >
            <option value="">Choose a request</option>
            {endpoints.map((item) => (
              <option key={item.id} value={item.id}>
                {(item.method || 'GET') + ' - ' + (item.name || item.url)}
              </option>
            ))}
          </Select>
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
        <Select value={suiteId} onChange={(event) => setSuiteId(event.target.value)} aria-label="Add to test suite"><option value="">No test suite</option>{runs.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>
      </div>

      {mode === 'flow' && endpoints.length > 0 ? (
        <div className="mt-2 flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Select
              value=""
              aria-label="Add step"
              className="h-8 min-w-[9rem]"
              onChange={(event) => {
                const id = event.target.value;
                if (id) setFlowOrder((previous) => [...previous, id]);
              }}
            >
              <option value="">Add a step</option>
              {remaining.map((item) => (
                <option key={item.id} value={item.id}>
                  {(item.method || 'GET') + ' - ' + (item.name || item.url)}
                </option>
              ))}
            </Select>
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
              <p className="text-[10.5px] text-text-mute">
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
                  <span className="w-4 shrink-0 text-center font-mono text-[9.5px] text-text-mute">
                    {String(index + 1)}
                  </span>
                  <MethodBadge method={item?.method} />
                  <span className="min-w-0 flex-1 truncate text-[11px] text-text">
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
