'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import { Badge, Button, Card, Checkbox, EmptyState, Input, Modal, Select } from '@/components/ui/primitives';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import { formatCount } from '@/lib/format';
import { showToast } from '@/components/ui/toast';
import type { TestCase, TestRun } from '@/types/api';

type RunRecord = {
  id: string; name: string; status: string; total: number; completed: number;
  case_ids: string[]; outcomes: Array<Record<string, unknown>>; suite_ids?: string[];
  suite_names?: string[]; plan_id?: string | null; plan_name?: string | null;
  waiting_case_id?: string | null; updated_at?: string; created_at?: string;
  case_snapshots?: Record<string, TestCase>;
};
type Plan = { id: string; name: string; case_ids?: string[] };
type UploadField = { id: string; key: string; caseName: string };

function requiredUploadFields(items: TestCase[]): UploadField[] {
  const fields = items.flatMap((testCase) => {
    const requests = testCase.is_flow ? (testCase.steps || []).map((step) => step.endpoint) : [testCase.request];
    return requests.flatMap((request) => request?.body_type === 'multipart' ? request.body_fields || [] : [])
      .filter((field) => field.enabled && field.kind === 'file' && field.key.trim())
      .map((field) => ({ id: field.id, key: field.key, caseName: testCase.name }));
  });
  return [...new Map(fields.map((field) => [field.id, field])).values()];
}

function statusTone(status: string): 'ok' | 'bad' | 'warn' | 'info' | 'neutral' {
  return status === 'passed' ? 'ok' : status === 'failed' || status === 'error' ? 'bad' : status === 'waiting_manual' ? 'warn' : status === 'running' ? 'info' : 'neutral';
}

/** Start suites and plans, monitor durable backend runs, and record manual checkpoints. */
export default function TestRunsPage() {
  const { project, isLoading, isLoadingProject, isLoadingTestCases } = useProject();
  const projectId = project?.id || '';
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [selectedSuites, setSelectedSuites] = useState<string[]>([]);
  const [planId, setPlanId] = useState('');
  const [runName, setRunName] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [failureReason, setFailureReason] = useState('');
  const [fileFields, setFileFields] = useState<UploadField[]>([]);
  const [fileValues, setFileValues] = useState<Record<string, File>>({});
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const cases = useMemo(() => project?.test_cases || [], [project?.test_cases]);
  const suites: TestRun[] = project?.test_runs || [];
  const caseNames = useMemo(() => new Map(cases.map((item: TestCase) => [item.id, item.name])), [cases]);

  const refresh = useCallback(async () => {
    if (!projectId) return;
    const [savedRuns, savedPlans] = await Promise.all([
      api.get<RunRecord[]>(`/api/v1/projects/${projectId}/workspace-records/test-execution-runs`),
      api.get<Plan[]>(`/api/v1/projects/${projectId}/workspace-records/test-plans`),
    ]);
    setRuns(Array.isArray(savedRuns) ? savedRuns : []);
    setPlans(Array.isArray(savedPlans) ? savedPlans : []);
  }, [projectId]);

  useEffect(() => {
    if (!projectId || isLoading || isLoadingProject || isLoadingTestCases) return;
    let live = true;
    setLoading(true);
    void refresh().catch((caught) => showToast(caught instanceof Error ? caught.message : 'Could not load test runs', 'error'))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, isLoading, isLoadingProject, isLoadingTestCases, refresh]);

  useEffect(() => {
    if (!projectId || !runs.some((run) => run.status === 'queued' || run.status === 'running')) return;
    const timer = window.setInterval(() => { void refresh().catch(() => undefined); }, 1800);
    return () => window.clearInterval(timer);
  }, [projectId, runs, refresh]);

  async function startRun() {
    if (!projectId || (!selectedSuites.length && !planId)) return;
    const orderedIds = [...new Set([
      ...selectedSuites.flatMap((id) => suites.find((suite) => suite.id === id)?.case_ids || []),
      ...(plans.find((plan) => plan.id === planId)?.case_ids || []),
    ])];
    const targets = orderedIds.map((id) => cases.find((item) => item.id === id)).filter((item): item is TestCase => Boolean(item));
    const fields = requiredUploadFields(targets);
    if (fields.length) {
      setFileFields(fields); setFileValues({}); setFilePickerOpen(true); return;
    }
    await submitRun({});
  }

  async function submitRun(files: Record<string, File>) {
    if (!projectId) return;
    setBusy(true);
    try {
      const payload = {
        name: runName.trim() || `Run · ${new Date().toLocaleString()}`,
        suite_ids: selectedSuites, plan_id: planId || null,
      };
      let body: unknown = payload;
      if (Object.keys(files).length) {
        const form = new FormData();
        form.append('request', JSON.stringify(payload));
        for (const [fieldId, file] of Object.entries(files)) form.append('upload_' + fieldId, file, file.name);
        body = form;
      }
      const started = await api.post<RunRecord>(`/api/v1/projects/${projectId}/test-execution-runs`, body);
      setRunName(''); setExpanded(started.id); await refresh();
      showToast('Test run started in the background.', 'success');
    } catch (caught) { showToast(caught instanceof Error ? caught.message : 'Could not start the test run', 'error'); }
    finally { setBusy(false); }
  }

  async function recordManual(run: RunRecord, status: 'passed' | 'failed') {
    if (!projectId || !run.waiting_case_id) return;
    setBusy(true);
    try {
      await api.post(`/api/v1/projects/${projectId}/test-execution-runs/${run.id}/manual-result`, {
        status, failure_reason: status === 'failed' ? failureReason.trim() : '',
      });
      setFailureReason(''); await refresh();
      showToast('Manual result saved. The run has resumed.', 'success');
    } catch (caught) { showToast(caught instanceof Error ? caught.message : 'Could not save manual result', 'error'); }
    finally { setBusy(false); }
  }

  return <PageShell>
    <PageHeader title="Test Runs" description="Launch suites or Test Plans, monitor progress, and review case and flow-step outcomes." actions={<Link href="/workspace/test-suites" className="inline-flex h-8 items-center rounded-md border border-accent bg-accent px-3 text-xs font-semibold text-on-accent">Manage suites</Link>} />
    {isLoading || isLoadingProject || isLoadingTestCases || loading ? <PageLoadingSkeleton layout="list" /> : !project ? <EmptyState title="No project selected" body="Select a project in the sidebar to create and review runs." /> : <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-start gap-3"><div className="min-w-0 flex-1"><h2 className="text-sm font-bold text-text">Start a test run</h2><p className="mt-1 text-xs text-text-mute">Choose one or more suites. A Test Plan is optional and adds its cases after suite cases; duplicate cases run once.</p></div><Link href="/workspace/test-cases" className="text-xs font-semibold text-accent">Create cases</Link></div>
        <div className="mt-3 grid gap-3 lg:grid-cols-[1.2fr_1fr_auto]">
          <div className="max-h-36 overflow-y-auto rounded-md border border-line-soft bg-panel-alt p-2">
            {suites.length ? <div className="space-y-1">{suites.map((suite) => <label key={suite.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-panel"><Checkbox checked={selectedSuites.includes(suite.id)} onChange={() => setSelectedSuites((old) => old.includes(suite.id) ? old.filter((id) => id !== suite.id) : [...old, suite.id])} /><span className="min-w-0 flex-1 truncate text-xs font-medium text-text">{suite.name}</span><span className="text-[10px] text-text-mute">{formatCount((suite.case_ids || []).length, 'case')}</span></label>)}</div> : <p className="p-2 text-xs text-text-mute">No suites are saved. Build one in Test Suites.</p>}
          </div>
          <div className="space-y-2"><Select value={planId} onChange={(event) => setPlanId(event.target.value)} aria-label="Optional Test Plan"><option value="">No Test Plan</option>{plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {(plan.case_ids || []).length} cases</option>)}</Select><Input value={runName} onChange={(event) => setRunName(event.target.value)} placeholder="Run name (optional)" aria-label="Test run name" /></div>
          <Button tone="primary" disabled={busy || (!selectedSuites.length && !planId)} onClick={() => void startRun()}>{busy ? 'Working…' : 'Start run'}</Button>
        </div>
        <p className="mt-2 text-[10px] text-text-mute">General scenarios pause the run until a tester records Passed or Failed. The run continues if you leave this page.</p>
      </Card>

      <Modal open={filePickerOpen} title="Choose files for this run" description="Files are sent for this run only and are not saved with the test cases." onClose={() => setFilePickerOpen(false)} footer={<><Button small onClick={() => setFilePickerOpen(false)}>Cancel</Button><Button small tone="primary" disabled={fileFields.some((field) => !fileValues[field.id]) || busy} onClick={() => { setFilePickerOpen(false); void submitRun(fileValues); }}>{busy ? 'Starting…' : 'Start run'}</Button></>}>
        <div className="max-h-[55vh] space-y-3 overflow-y-auto">{fileFields.map((field) => <label key={field.id} className="block text-xs font-semibold text-text-dim"><span className="mb-1 block">{field.key} <span className="font-normal text-text-mute">· {field.caseName}</span></span><input type="file" className="block w-full rounded-md border border-line bg-panel px-2 py-1.5 text-xs text-text" onChange={(event) => { const file = event.target.files?.[0]; if (file) setFileValues((current) => ({ ...current, [field.id]: file })); }} /></label>)}</div>
      </Modal>

      <div className="space-y-2">{runs.map((run) => {
        const isOpen = expanded === run.id;
        const pct = run.total ? Math.min(100, run.completed / run.total * 100) : 0;
        const waitingCase = cases.find((item) => item.id === run.waiting_case_id) || run.case_snapshots?.[String(run.waiting_case_id)];
        return <Card key={run.id} className="overflow-hidden">
          <button type="button" onClick={() => setExpanded(isOpen ? null : run.id)} className="flex w-full flex-wrap items-center gap-3 p-4 text-left">
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold text-text">{run.name}</span><span className="mt-1 block text-[10px] text-text-mute">{run.created_at ? new Date(run.created_at).toLocaleString() : 'N/A'} · {run.completed} of {run.total} complete · {(run.suite_names || []).join(', ') || run.plan_name || 'Direct plan run'}</span></span>
            <Badge tone={statusTone(run.status)}>{run.status.replaceAll('_', ' ')}</Badge><span className="text-xs text-text-dim">{isOpen ? 'Hide details' : 'View run'}</span>
          </button>
          <div className="mx-4 h-1.5 overflow-hidden rounded bg-panel-alt"><div className="h-full rounded bg-accent transition-all" style={{ width: `${pct}%` }} /></div>
          {isOpen ? <div className="px-4 pb-4 pt-2">
            {run.status === 'waiting_manual' && waitingCase ? <section className="mb-3 rounded-md border border-line-strong bg-panel-alt p-3"><h3 className="text-xs font-bold text-text">Manual checkpoint: {waitingCase.name}</h3><ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-text-dim">{(waitingCase.manual_steps || []).map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}</ol><Input className="mt-3" value={failureReason} onChange={(event) => setFailureReason(event.target.value)} placeholder="Failure reason (optional; used only for Failed)" aria-label="Failure reason" /><div className="mt-2 flex justify-end gap-2"><Button small tone="danger" disabled={busy} onClick={() => void recordManual(run, 'failed')}>Failed</Button><Button small tone="primary" disabled={busy} onClick={() => void recordManual(run, 'passed')}>Passed</Button></div></section> : null}
            <div className="divide-y divide-line-soft">{(run.outcomes || []).map((outcome, index) => {
              const item = cases.find((testCase) => testCase.id === String(outcome.test_case_id));
              return <div key={`${String(outcome.test_case_id)}-${index}`} className="flex flex-wrap items-center gap-2 py-2 text-xs"><span className="min-w-0 flex-1 font-medium text-text">{caseNames.get(String(outcome.test_case_id)) || String(outcome.test_case_id || 'Case')}</span><Badge tone={statusTone(String(outcome.status || 'pending'))}>{String(outcome.status || 'pending')}</Badge>{typeof outcome.http_status === 'number' ? <span className="text-text-mute">HTTP {outcome.http_status}</span> : null}{typeof outcome.elapsed_ms === 'number' ? <span className="text-text-mute">{outcome.elapsed_ms} ms</span> : null}{outcome.error ? <span className="basis-full text-bad">{String(outcome.error)}</span> : null}{outcome.failure_reason ? <span className="basis-full text-text-dim">{String(outcome.failure_reason)}</span> : null}{Array.isArray(outcome.steps) && outcome.steps.length ? <div className="basis-full ml-3 space-y-1 border-l border-line-soft pl-3">{(outcome.steps as Array<Record<string, unknown>>).map((step, stepIndex) => <div key={stepIndex} className="flex flex-wrap gap-2 text-[10px] text-text-mute"><span className="min-w-0 flex-1">{String(step.name || step.endpoint_name || `Step ${stepIndex + 1}`)}</span><Badge tone={statusTone(String(step.status || 'pending'))}>{String(step.status || 'pending')}</Badge>{step.error ? <span className="basis-full text-bad">{String(step.error)}</span> : null}</div>)}</div> : null}{item?.case_kind === 'general' ? <span className="basis-full text-[10px] text-text-mute">Manual scenario</span> : null}</div>;
            })}</div>
            <p className="mt-3 text-[10px] text-text-mute">{formatCount(run.case_ids.length, 'case')} · Plan: {run.plan_name || 'None'} · Suites: {(run.suite_names || []).join(', ') || 'None'}</p>
          </div> : null}
        </Card>;
      })}{runs.length === 0 ? <EmptyState title="No test runs yet" body="Select a suite or Test Plan above and start a run." /> : null}</div>
    </div>}
  </PageShell>;
}
