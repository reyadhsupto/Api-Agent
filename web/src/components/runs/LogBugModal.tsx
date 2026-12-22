'use client';

import React, { useEffect, useState } from 'react';

import { Button, Input, Modal, Select, Textarea } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { createBug, type BugPriority, type BugSeverity } from '@/lib/bugs';
import type { BugDraft, RunBug } from '@/lib/executionRuns';

const SEVERITIES = ['Blocker', 'Critical', 'Major', 'Minor'];
const PRIORITIES = ['Critical', 'High', 'Medium', 'Low'];

/**
 * Log a bug from a case in a run. The form starts pre-filled and the saved bug
 * is linked to the run and the case.
 *
 * @param props.draft - Pre-filled fields, or null when closed.
 * @returns The modal.
 */
export default function LogBugModal({ draft, onClose, onSaved, projectId, runId, runName, caseId }: {
  draft: BugDraft | null;
  onClose: () => void;
  onSaved: (bug: RunBug) => void;
  projectId: string;
  runId: string;
  runName: string;
  caseId: string;
}) {
  const [form, setForm] = useState<BugDraft | null>(draft);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setForm(draft); }, [draft]);

  /** Change one field of the form. */
  function set<K extends keyof BugDraft>(key: K, value: BugDraft[K]) {
    setForm((current) => (current ? { ...current, [key]: value } : current));
  }

  /** Save the bug as a project bug report linked to this run and case. */
  async function save() {
    if (!form?.title.trim()) return;
    setBusy(true);
    try {
      const saved = await createBug(projectId, {
        ...form, title: form.title.trim(), severity: form.severity as BugSeverity, priority: form.priority as BugPriority,
        assignee: '', case_ids: [caseId], run_id: runId, run_name: runName,
      });
      showToast(`${saved.key} logged and linked to this run.`, 'success');
      onSaved(saved);
    } catch (caught) { showToast(caught instanceof Error ? caught.message : 'Could not log the bug', 'error'); }
    finally { setBusy(false); }
  }

  return (
    <Modal open={Boolean(draft && form)} onClose={onClose} wide title="Log bug" description={`Linked to this case and the run "${runName}". Edit anything before saving.`}
      footer={<><Button small onClick={onClose}>Cancel</Button><Button small tone="primary" loading={busy} disabled={busy || !form?.title.trim()} onClick={() => void save()}>Log bug</Button></>}>
      {form ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-caption font-semibold text-text-dim sm:col-span-2"><span className="mb-1 block">Title</span>
            <Input value={form.title} onChange={(event) => set('title', event.target.value)} autoFocus /></label>
          <label className="block text-caption font-semibold text-text-dim"><span className="mb-1 block">Severity</span>
            <Select value={form.severity} onChange={(event) => set('severity', event.target.value)}>{SEVERITIES.map((item) => <option key={item}>{item}</option>)}</Select></label>
          <label className="block text-caption font-semibold text-text-dim"><span className="mb-1 block">Priority</span>
            <Select value={form.priority} onChange={(event) => set('priority', event.target.value)}>{PRIORITIES.map((item) => <option key={item}>{item}</option>)}</Select></label>
          <label className="block text-caption font-semibold text-text-dim sm:col-span-2"><span className="mb-1 block">Steps to reproduce</span>
            <Textarea rows={4} value={form.steps_to_reproduce} onChange={(event) => set('steps_to_reproduce', event.target.value)} /></label>
          <label className="block text-caption font-semibold text-text-dim"><span className="mb-1 block">Expected result</span>
            <Textarea rows={3} value={form.expected_result} onChange={(event) => set('expected_result', event.target.value)} /></label>
          <label className="block text-caption font-semibold text-text-dim"><span className="mb-1 block">Actual result</span>
            <Textarea rows={3} value={form.actual_result} onChange={(event) => set('actual_result', event.target.value)} /></label>
          <label className="block text-caption font-semibold text-text-dim"><span className="mb-1 block">Environment</span>
            <Input value={form.environment} onChange={(event) => set('environment', event.target.value)} placeholder="UAT, build 2.4.0-rc2" /></label>
          <label className="block text-caption font-semibold text-text-dim"><span className="mb-1 block">Description</span>
            <Input value={form.description} onChange={(event) => set('description', event.target.value)} /></label>
        </div>
      ) : null}
    </Modal>
  );
}
