'use client';

import React, { useEffect, useState } from 'react';

import CasePicker, { type PickerRun } from '@/components/bugs/CasePicker';
import { Button, Drawer } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import type { Project } from '@/types/api';

/**
 * Pick cases from any project source and add them to a suite or plan.
 *
 * Cases already in the target are shown ticked and cannot be picked again.
 *
 * @param props - Project, cases already added, and handlers.
 * @returns Drawer element.
 */
export default function AddCasesDrawer({
  open,
  project,
  existing,
  targetLabel,
  onClose,
  onAdd,
}: {
  open: boolean;
  project: Project | null;
  existing: string[];
  /** Name of what the cases are added to, such as "suite". */
  targetLabel: string;
  onClose: () => void;
  onAdd: (ids: string[]) => void;
}) {
  const projectId = project?.id || '';
  const [selected, setSelected] = useState<string[]>([]);
  const [testCollections, setTestCollections] = useState<Array<{ id: string; name: string }>>([]);
  const [runs, setRuns] = useState<PickerRun[]>([]);
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSelected([]);
  }

  useEffect(() => {
    if (!open || !projectId) return;
    let live = true;
    api.get<Array<{ id: string; name: string }>>(`/api/v1/projects/${projectId}/workspace-records/test-case-collections`)
      .then((items) => { if (live) setTestCollections(Array.isArray(items) ? items : []); })
      .catch(() => undefined);
    api.get<PickerRun[]>(`/api/v1/projects/${projectId}/test-execution-runs`)
      .then((items) => {
        if (live) setRuns((Array.isArray(items) ? items : []).map((item) => ({ id: item.id, name: item.name, case_ids: item.case_ids })));
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [open, projectId]);

  return (
    <Drawer
      open={open}
      title="Add cases"
      description={`Pick a source, then tick cases. Cases already in this ${targetLabel} cannot be added twice; new cases go to the end.`}
      width="max-w-[40rem]"
      onClose={onClose}
      footer={(
        <div className="flex w-full items-center justify-end gap-2">
          <Button small onClick={onClose}>Cancel</Button>
          <Button small tone="primary" disabled={!selected.length} onClick={() => onAdd(selected)}>
            {selected.length ? `Add ${selected.length} ${selected.length === 1 ? 'case' : 'cases'}` : 'Add cases'}
          </Button>
        </div>
      )}
    >
      <div className="p-4">
        <CasePicker
        project={project}
        testCollections={testCollections}
        runs={runs}
        selected={selected}
        onChange={setSelected}
        locked={existing}
        lockedLabel={'in this ' + targetLabel}
        />
      </div>
    </Drawer>
  );
}
