'use client';

import React, { useEffect, useMemo, useState } from 'react';

import CasePicker, { type PickerRun } from '@/components/bugs/CasePicker';
import { Button, Modal, Notice } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { addCasesToRun, type RunRecord } from '@/lib/executionRuns';
import type { Project } from '@/types/api';

/**
 * Add saved cases to a run that has started. Cases already in the run are
 * shown ticked and cannot be picked again. Each case is copied as it is now;
 * automated cases run in the background and manual ones wait for a tester.
 *
 * @param props - The run, the project's cases, and handlers.
 * @returns The dialog element.
 */
export default function AddCasesDialog({ open, project, run, onClose, onAdded }: {
  open: boolean;
  project: Project | null;
  run: RunRecord;
  onClose: () => void;
  onAdded: (next: RunRecord & { added: number; skipped: number }) => void;
}) {
  const projectId = project?.id || '';
  const [selected, setSelected] = useState<string[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testCollections, setTestCollections] = useState<Array<{ id: string; name: string }>>([]);
  const [runs, setRuns] = useState<PickerRun[]>([]);
  const inRun = useMemo(() => (run.case_ids || []).map(String), [run.case_ids]);

  useEffect(() => {
    if (!open) return;
    setSelected([]);
    setSources([]);
    setBusy(false);
    setError(null);
    if (!projectId) return;
    let live = true;
    api.get<Array<{ id: string; name: string }>>(`/api/v1/projects/${projectId}/workspace-records/test-case-collections`)
      .then((items) => { if (live) setTestCollections(Array.isArray(items) ? items : []); }).catch(() => undefined);
    api.get<PickerRun[]>(`/api/v1/projects/${projectId}/test-execution-runs`)
      .then((items) => {
        if (live) setRuns((Array.isArray(items) ? items : []).filter((item) => item.id !== run.id).map((item) => ({ id: item.id, name: item.name, case_ids: item.case_ids })));
      }).catch(() => undefined);
    return () => { live = false; };
  }, [open, projectId, run.id]);

  /** Remember where cases were picked from, for the run's activity. */
  function noteSource(source: string) {
    setSources((current) => (current.includes(source) ? current : [...current, source]));
  }

  /** Add the chosen cases; keep the dialog open with the error if it fails. */
  async function submit() {
    if (!selected.length) return;
    setBusy(true);
    setError(null);
    try {
      onAdded(await addCasesToRun(projectId, run.id, selected, sources.join('; ')));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not add the cases.');
      setBusy(false);
    }
  }

  const automated = selected.filter((id) => project?.test_cases?.find((item) => item.id === id)?.case_kind !== 'general').length;

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      wide
      title="Add cases to run"
      description="Cases are copied as they are now. Results already recorded in this run stay as they are."
      footer={(
        <>
          <Button small onClick={onClose} disabled={busy}>Cancel</Button>
          <Button small tone="primary" loading={busy} disabled={busy || !selected.length} onClick={() => void submit()}>
            {selected.length ? `Add ${selected.length} ${selected.length === 1 ? 'case' : 'cases'}` : 'Add cases'}
          </Button>
        </>
      )}
    >
      <div className="space-y-3">
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <CasePicker project={project} testCollections={testCollections} runs={runs} selected={selected} onChange={setSelected}
          locked={inRun} lockedLabel="in this run" onPick={noteSource} />
        {automated ? (
          <p className="text-micro text-text-mute">
            {automated} automated {automated === 1 ? 'case runs' : 'cases run'} in the background after adding. Manual cases wait for a tester.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
