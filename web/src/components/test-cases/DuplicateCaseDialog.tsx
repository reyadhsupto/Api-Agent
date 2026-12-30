'use client';

import React, { useEffect, useState } from 'react';

import { Button, Input, Modal, Notice, Select } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import type { TestCase, TestCaseRevision } from '@/types/api';

interface CaseCollection { id: string; name: string }

/** Collect the destination for a new editable copy of a saved case. */
export default function DuplicateCaseDialog({
  projectId, source, onClose, onDuplicated,
}: {
  projectId: string;
  source: TestCase;
  onClose: () => void;
  onDuplicated: (testCase: TestCase) => void;
}) {
  const general = source.case_kind === 'general';
  const [destination, setDestination] = useState<'collection' | 'revision'>('collection');
  const [collections, setCollections] = useState<CaseCollection[]>([]);
  const [revisions, setRevisions] = useState<TestCaseRevision[]>([]);
  const [collectionId, setCollectionId] = useState(general
    ? String(source.case_collection_id || '__general_scenarios__')
    : String(source.test_collection_id || ''));
  const [revisionId, setRevisionId] = useState(String(source.revision_id || ''));
  const [releaseLabel, setReleaseLabel] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const collectionsRoute = general
      ? `/api/v1/projects/${projectId}/general-case-collections`
      : `/api/v1/projects/${projectId}/workspace-records/test-case-collections`;
    Promise.all([
      api.get<CaseCollection[]>(collectionsRoute),
      api.get<TestCaseRevision[]>(`/api/v1/projects/${projectId}/test-case-revisions`),
    ]).then(([savedCollections, savedRevisions]) => {
      if (!live) return;
      const nextCollections = Array.isArray(savedCollections) ? savedCollections : [];
      const nextRevisions = Array.isArray(savedRevisions) ? savedRevisions : [];
      setCollections(nextCollections);
      const orderedRevisions = [...nextRevisions].sort((a, b) => Number(a.ordinal || 0) - Number(b.ordinal || 0));
      setRevisions(orderedRevisions);
      setRevisionId((current) => orderedRevisions.some((item) => item.id === current)
        ? current
        : (orderedRevisions.find((item) => item.id === source.revision_id)?.id || orderedRevisions.at(-1)?.id || ''));
      setCollectionId((current) => nextCollections.some((item) => item.id === current) ? current : (nextCollections[0]?.id || ''));
      const defaultRevision = orderedRevisions.find((item) => item.id === (source.revision_id || '')) || orderedRevisions.at(-1);
      setReleaseLabel((current) => current || `${defaultRevision?.label || 'Release'} copy`);
    }).catch((caught) => {
      if (live) setError(caught instanceof Error ? caught.message : 'Could not load duplicate destinations.');
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [general, projectId]);

  async function duplicate() {
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<{ test_case: TestCase }>(
        `/api/v1/projects/${projectId}/test-cases/${source.id}/duplicate`,
        destination === 'revision'
          ? { destination_type: 'revision', revision_id: revisionId, release_label: releaseLabel }
          : { destination_type: 'collection', collection_id: collectionId },
      );
      onDuplicated(result.test_case);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not duplicate this test case.');
    } finally {
      setBusy(false);
    }
  }

  const canDuplicate = !loading && !busy && (destination === 'revision' ? Boolean(revisionId) : true);
  return (
    <Modal
      open
      title="Duplicate test case"
      description={`Create an editable copy of “${source.name}”. Its execution history will not be copied.`}
      onClose={() => { if (!busy) onClose(); }}
      footer={(
        <>
          <Button small disabled={busy} onClick={onClose}>Cancel</Button>
          <Button small tone="primary" icon="copy" loading={busy} disabled={!canDuplicate} onClick={() => void duplicate()}>
            Duplicate case
          </Button>
        </>
      )}
    >
      <div className="space-y-3">
        {error ? <Notice tone="bad" inline>{error}</Notice> : null}
        <label className="block text-caption font-semibold text-text-dim">
          <span className="mb-1 block">Destination</span>
          <Select
            value={destination}
            disabled={loading || busy}
            aria-label="Duplicate destination"
            onChange={(event) => setDestination(event.target.value as 'collection' | 'revision')}
          >
            <option value="collection">Test-case collection</option>
            <option value="revision" disabled={!revisions.length}>New revision</option>
          </Select>
        </label>
        {destination === 'collection' ? (
          <label className="block text-caption font-semibold text-text-dim">
            <span className="mb-1 block">{general ? 'General collection' : 'Test-case collection'}</span>
            <Select value={collectionId} disabled={loading || busy || collections.length === 0} aria-label="Destination collection" onChange={(event) => setCollectionId(event.target.value)}>
              {!general ? <option value="">No collection (unassigned)</option> : null}
              {collections.length ? collections.map((item) => <option key={item.id} value={item.id}>{item.name}</option>) : <option value="">No collection available</option>}
            </Select>
          </label>
        ) : (
          <div className="space-y-2">
            <label className="block text-caption font-semibold text-text-dim">
              <span className="mb-1 block">Baseline revision</span>
              <Select value={revisionId} disabled={loading || busy} aria-label="Baseline revision" onChange={(event) => setRevisionId(event.target.value)}>
                {revisions.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.case_ids?.length || 0} cases</option>)}
              </Select>
            </label>
            <Input value={releaseLabel} disabled={busy} aria-label="New revision label" placeholder="New revision label (optional)" onChange={(event) => setReleaseLabel(event.target.value)} />
            <p className="text-micro text-text-mute">The selected baseline is copied into a new revision with this duplicate. The baseline stays unchanged.</p>
          </div>
        )}
        {loading ? <p className="text-caption text-text-mute">Loading destinations…</p> : null}
      </div>
    </Modal>
  );
}
