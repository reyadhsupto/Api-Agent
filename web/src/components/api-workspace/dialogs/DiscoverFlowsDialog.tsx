'use client';

import React, { useState } from 'react';

import TestCollectionPicker, { type TestCollection, useTestCollections } from '@/components/test-cases/TestCollectionPicker';
import { Badge, Button, Checkbox, Field, Modal, Notice, Select, Textarea } from '@/components/ui/primitives';
import { LLM_TIMEOUT_MS, api } from '@/lib/api';
import type { SavedRequest } from '@/types/api';

import type { ContractDiscovery } from '../draft';

/** One imported contract the dependency analysis can run on. */
export interface ContractSource {
  id: string;
  name: string;
  count: number;
}

/**
 * Find response fields that feed later requests in an imported contract,
 * review the paths they form, and generate flow test cases from chosen paths.
 *
 * @param props - Open state, contract sources, saved requests, and handlers.
 * @returns Dialog element, or nothing while closed.
 */
export default function DiscoverFlowsDialog({
  open,
  onClose,
  projectId,
  sources,
  requests,
  runTask,
  onGenerated,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  sources: ContractSource[];
  requests: SavedRequest[];
  runTask: <T>(label: string, task: () => Promise<T>) => Promise<T>;
  /** Called with the number of generated flows, and the collection they went to, once they are saved. */
  onGenerated: (count: number, collection: TestCollection | null) => Promise<void>;
  onError: (reason: unknown) => void;
}) {
  const [sourceId, setSourceId] = useState('');
  const [result, setResult] = useState<ContractDiscovery | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [requirements, setRequirements] = useState('');
  const [testCollection, setTestCollection] = useState<TestCollection | null>(null);
  const [busy, setBusy] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  const testCollections = useTestCollections(projectId, open);

  // Start fresh each time the dialog opens, not when the project refreshes.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setSourceId(sources[0]?.id || '');
      setResult(null);
      setSelected(new Set());
      setRequirements('');
      setTestCollection(null);
    }
  }

  /** Label one saved request for the dependency lists. */
  const describe = (id: string) => {
    const endpoint = requests.find((item) => item.id === id);
    return endpoint ? `${endpoint.method} ${endpoint.name || endpoint.url}` : id;
  };

  /** Rebuild the dependency edges and candidate flows for the chosen contract. */
  const analyze = async () => {
    if (!sourceId) return;
    setBusy(true);
    setResult(null);
    setSelected(new Set());
    try {
      const found = await api.post<ContractDiscovery>(
        '/api/v1/projects/' + projectId + '/contracts/flow-candidates',
        { source_id: sourceId },
      );
      setResult(found);
      setSelected(new Set(found.candidate_flows.map((item) => item.id)));
    } catch (reason) {
      onError(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Generate flow cases from the chosen paths. */
  const generate = async () => {
    if (!sourceId || selected.size === 0) return;
    setBusy(true);
    try {
      const created = await runTask('Generating dependency flows', () => api.post<{ test_cases?: unknown[] }>(
        '/api/v1/projects/' + projectId + '/contracts/generate-flows',
        {
          source_id: sourceId,
          candidate_ids: Array.from(selected),
          business_requirements: requirements.trim() || null,
          test_collection_id: testCollection?.id || null,
        },
        { timeoutMs: LLM_TIMEOUT_MS },
      ));
      await onGenerated(created.test_cases?.length || 0, testCollection);
    } catch (reason) {
      onError(reason);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Discover dependency flows"
      description="Find response fields that feed later requests, review the paths, and generate flow test cases from the ones you choose."
      onClose={() => { if (!busy) onClose(); }}
      wide
      footer={(
        <>
          <Button disabled={busy} onClick={onClose}>Close</Button>
          <Button
            tone="primary"
            icon="layers"
            loading={busy && Boolean(result)}
            disabled={busy || !result || selected.size === 0}
            onClick={() => void generate()}
          >
            Generate {selected.size ? String(selected.size) + ' ' : ''}flows
          </Button>
        </>
      )}
    >
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Field label="Imported API contract" tooltip="Only requests saved from this import are analysed together.">
          <Select
            value={sourceId}
            aria-label="Imported API contract"
            onChange={(event) => {
              setSourceId(event.target.value);
              setResult(null);
              setSelected(new Set());
            }}
          >
            {sources.map((source) => (
              <option key={source.id} value={source.id}>{source.name} · {String(source.count)} requests</option>
            ))}
          </Select>
        </Field>
        <Button icon="search" loading={busy && !result} disabled={busy || !sourceId} onClick={() => void analyze()}>
          Analyze
        </Button>
      </div>

      {busy && !result ? (
        <p className="mt-3 text-caption text-text-dim" role="status">Comparing response fields and saved scripts with later requests…</p>
      ) : null}

      {result ? (
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-wrap gap-1.5">
            <Badge tone="neutral">{String(result.dependencies.length)} dependency links</Badge>
            <Badge tone="neutral">{String(result.candidate_flows.length)} candidate flows</Badge>
          </div>
          {result.dependencies.length ? (
            <details className="rounded-md border border-line bg-panel-alt px-3 py-2">
              <summary className="cursor-pointer text-caption font-semibold text-text">Dependency evidence</summary>
              <ul className="mt-2 flex flex-col gap-1.5">
                {result.dependencies.map((edge, index) => (
                  <li key={`${edge.from}-${edge.to}-${index}`} className="text-caption text-text-dim">
                    <span className="font-semibold">{describe(edge.from)}</span>
                    {' → '}
                    <span className="font-semibold">{describe(edge.to)}</span>
                    <span className="ml-1 text-text-mute">
                      {edge.evidence.map((item) => (item.via === 'script'
                        ? `${item.response_field || 'response'} → {{${item.field_name || 'variable'}}} (saved by script)`
                        : `${item.response_field || item.field_name || 'response'} → ${item.request_field || 'request'}`)).join(', ')}
                      {edge.cyclic ? ' · cycle edge' : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : (
            <Notice tone="info">No dependencies were found: no response field matches a later request field, and no saved post-response script stores a value that a later request uses as a {'{{variable}}'}.</Notice>
          )}

          {result.candidate_flows.length ? (
            <div className="aa-scroll max-h-[30vh] overflow-y-auto rounded-md border border-line">
              {result.candidate_flows.map((candidate) => {
                const path = candidate.endpoint_ids.map(describe);
                return (
                  <label key={candidate.id} className="flex cursor-pointer items-start gap-2 border-b border-line-soft px-3 py-2 last:border-0 hover:bg-hover">
                    <Checkbox
                      checked={selected.has(candidate.id)}
                      aria-label={`Select flow ${path.join(' then ')}`}
                      onChange={(event) => setSelected((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(candidate.id);
                        else next.delete(candidate.id);
                        return next;
                      })}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-caption font-semibold text-text">{path.join(' → ')}</span>
                      <span className="text-micro text-text-mute">{String(candidate.dependency_count)} linked dependencies</span>
                    </span>
                  </label>
                );
              })}
            </div>
          ) : null}

          <Field label="Business requirements (optional)" tooltip="Product behaviour that guides flow names, steps, and assertions.">
            <Textarea
              rows={3}
              value={requirements}
              placeholder="Business rules or expected outcomes for these flows."
              onChange={(event) => setRequirements(event.target.value)}
            />
          </Field>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="discover-test-collection" className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">
              Save flows to collection
            </label>
            <TestCollectionPicker
              id="discover-test-collection"
              projectId={projectId}
              value={testCollection?.id || ''}
              collections={testCollections.collections}
              loadError={testCollections.error}
              disabled={busy}
              onChange={(_, collection) => setTestCollection(collection)}
              hint={testCollection ? 'Flows are saved in ' + testCollection.name + '.' : 'Flows are saved without a collection.'}
            />
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
