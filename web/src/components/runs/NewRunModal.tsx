'use client';

import React, { useState } from 'react';
import Link from 'next/link';

import { Button, Checkbox, Input, Modal, Select } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { formatCount } from '@/lib/format';
import type { RunRecord } from '@/lib/executionRuns';
import type { TestCase, TestRun } from '@/types/api';

type Plan = { id: string; name: string; case_ids?: string[] };
type UploadField = { id: string; key: string; caseName: string };

/** File fields the selected cases upload, which must be chosen for each run. */
function requiredUploadFields(items: TestCase[]): UploadField[] {
  const fields = items.flatMap((testCase) => {
    const requests = testCase.is_flow ? (testCase.steps || []).map((step) => step.endpoint) : [testCase.request];
    return requests.flatMap((request) => request?.body_type === 'multipart' ? request.body_fields || [] : [])
      .filter((field) => field.enabled && field.kind === 'file' && field.key.trim())
      .map((field) => ({ id: field.id, key: field.key, caseName: testCase.name }));
  });
  return [...new Map(fields.map((field) => [field.id, field])).values()];
}

/**
 * Start a run from suites and an optional Test Plan, asking for upload files when needed.
 *
 * @param props.open - Whether the modal is shown.
 * @param props.onClose - Close without starting.
 * @param props.onStarted - Called with the new run.
 * @returns The modal.
 */
export default function NewRunModal({ open, onClose, onStarted, projectId, suites, plans, cases, initialSuiteIds, initialPlanId }: {
  open: boolean;
  /** Suites ticked when the dialog opens. */
  initialSuiteIds?: string[];
  /** Test Plan chosen when the dialog opens. */
  initialPlanId?: string;
  onClose: () => void;
  onStarted: (run: RunRecord) => void;
  projectId: string;
  suites: TestRun[];
  plans: Plan[];
  cases: TestCase[];
}) {
  const [selectedSuites, setSelectedSuites] = useState<string[]>([]);
  const [planId, setPlanId] = useState('');
  const [runName, setRunName] = useState('');
  const [fileFields, setFileFields] = useState<UploadField[]>([]);
  const [fileValues, setFileValues] = useState<Record<string, File>>({});
  const [busy, setBusy] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open && (initialSuiteIds?.length || initialPlanId)) {
      setSelectedSuites(initialSuiteIds || []);
      setPlanId(initialPlanId || '');
    }
  }

  const orderedIds = [...new Set([
    ...selectedSuites.flatMap((id) => suites.find((suite) => suite.id === id)?.case_ids || []),
    ...(plans.find((plan) => plan.id === planId)?.case_ids || []),
  ])];
  const targets = orderedIds.map((id) => cases.find((item) => item.id === id)).filter((item): item is TestCase => Boolean(item));
  const manualCount = targets.filter((item) => item.case_kind === 'general').length;

  /** Reset the form and close. */
  function close() {
    setFileFields([]); setFileValues({}); onClose();
  }

  /** Ask for upload files first when the selection needs them, otherwise start. */
  async function start() {
    if (!fileFields.length) {
      const fields = requiredUploadFields(targets);
      if (fields.length) { setFileFields(fields); setFileValues({}); return; }
    }
    setBusy(true);
    try {
      const payload = { name: runName.trim() || `Run · ${new Date().toLocaleString()}`, suite_ids: selectedSuites, plan_id: planId || null };
      let body: unknown = payload;
      if (Object.keys(fileValues).length) {
        const form = new FormData();
        form.append('request', JSON.stringify(payload));
        for (const [fieldId, file] of Object.entries(fileValues)) form.append('upload_' + fieldId, file, file.name);
        body = form;
      }
      const started = await api.post<RunRecord>(`/api/v1/projects/${projectId}/test-execution-runs`, body);
      setSelectedSuites([]); setPlanId(''); setRunName(''); setFileFields([]); setFileValues({});
      onStarted(started);
    } catch (caught) { showToast(caught instanceof Error ? caught.message : 'Could not start the test run', 'error'); }
    finally { setBusy(false); }
  }

  const choosingFiles = fileFields.length > 0;
  return (
    <Modal open={open} onClose={close}
      title={choosingFiles ? 'Choose files for this run' : 'New test run'}
      description={choosingFiles ? 'Files are sent for this run only and are not saved with the test cases.' : 'Choose suites, a Test Plan, or both. Duplicate cases run once.'}
      footer={<>
        {choosingFiles ? <Button small onClick={() => setFileFields([])}>Back</Button> : <Button small onClick={close}>Cancel</Button>}
        <Button small tone="primary" loading={busy}
          disabled={busy || !orderedIds.length || (choosingFiles && fileFields.some((field) => !fileValues[field.id]))}
          onClick={() => void start()}>Start run</Button>
      </>}>
      {choosingFiles ? (
        <div className="space-y-3">{fileFields.map((field) => (
          <label key={field.id} className="block text-caption font-semibold text-text-dim">
            <span className="mb-1 block">{field.key} <span className="font-normal text-text-mute">· {field.caseName}</span></span>
            <input type="file" className="block w-full rounded-md border border-line bg-panel px-2 py-1.5 text-caption text-text"
              onChange={(event) => { const file = event.target.files?.[0]; if (file) setFileValues((current) => ({ ...current, [field.id]: file })); }} />
          </label>
        ))}</div>
      ) : (
        <div className="space-y-4">
          <fieldset>
            <legend className="mb-1.5 text-caption font-semibold text-text-dim">Suites</legend>
            <div className="max-h-52 overflow-y-auto rounded-md border border-line-soft bg-panel-alt p-1">
              {suites.length ? suites.map((suite) => (
                <label key={suite.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-panel">
                  <Checkbox checked={selectedSuites.includes(suite.id)} onChange={() => setSelectedSuites((old) => old.includes(suite.id) ? old.filter((id) => id !== suite.id) : [...old, suite.id])} />
                  <span className="min-w-0 flex-1 truncate text-caption font-medium text-text">{suite.name}</span>
                  <span className="text-micro text-text-mute">{formatCount((suite.case_ids || []).length, 'case')}</span>
                </label>
              )) : <p className="p-2 text-caption text-text-mute">No suites yet. <Link href="/workspace/test-suites" className="font-semibold text-accent">Build one in Test Suites</Link>.</p>}
            </div>
          </fieldset>
          <label className="block text-caption font-semibold text-text-dim">
            <span className="mb-1 block">Test Plan (optional)</span>
            <Select value={planId} onChange={(event) => setPlanId(event.target.value)}>
              <option value="">No Test Plan</option>
              {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {(plan.case_ids || []).length} cases</option>)}
            </Select>
          </label>
          <label className="block text-caption font-semibold text-text-dim">
            <span className="mb-1 block">Run name (optional)</span>
            <Input value={runName} onChange={(event) => setRunName(event.target.value)} placeholder="UAT regression, build 2.4.0-rc2" />
          </label>
          <p className="text-caption text-text-mute">
            {orderedIds.length
              ? `${formatCount(orderedIds.length, 'case')}. Automated cases run in the background${manualCount ? `; ${formatCount(manualCount, 'manual case')} will wait for a tester` : ''}.`
              : 'Nothing selected yet.'}
          </p>
        </div>
      )}
    </Modal>
  );
}
