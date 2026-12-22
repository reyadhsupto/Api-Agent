'use client';

import React, { useEffect, useState } from 'react';

import CasePicker, { type PickerRun } from '@/components/bugs/CasePicker';
import { Button, Input, Modal, Notice, Select, Textarea } from '@/components/ui/primitives';
import { BUG_PRIORITIES, BUG_SEVERITIES, EMPTY_BUG_FIELDS, type Bug, type BugFields } from '@/lib/bugs';
import type { Project } from '@/types/api';

/** Copy a bug's editable fields into a form. */
function fieldsOf(bug: Bug | null): BugFields {
  if (!bug) return { ...EMPTY_BUG_FIELDS, case_ids: [] };
  return {
    title: bug.title || '', description: bug.description || '', steps_to_reproduce: bug.steps_to_reproduce || '',
    expected_result: bug.expected_result || '', actual_result: bug.actual_result || '', environment: bug.environment || '',
    severity: bug.severity, priority: bug.priority, assignee: bug.assignee || '', case_ids: [...(bug.case_ids || [])],
  };
}

/**
 * Report a new bug or edit one, including the test cases it is linked to.
 * Cases are picked from all current cases or from one revision, collection,
 * suite, or test run.
 *
 * @param props - The bug to edit (null for a new one), sources, and handlers.
 * @returns The dialog element.
 */
export default function BugFormDialog({
  open, bug, project, testCollections, runs, members, linksOnly = false, onClose, onSubmit,
}: {
  open: boolean;
  bug: Bug | null;
  project: Project | null;
  testCollections: Array<{ id: string; name: string }>;
  runs: PickerRun[];
  members: string[];
  /** Show only the linked-cases picker, for "Manage links". */
  linksOnly?: boolean;
  onClose: () => void;
  onSubmit: (fields: BugFields) => Promise<void>;
}) {
  const [form, setForm] = useState<BugFields>(() => fieldsOf(bug));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(fieldsOf(bug));
    setBusy(false);
    setError(null);
  }, [open, bug]);

  /** Change one field. */
  function set<K extends keyof BugFields>(key: K, value: BugFields[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  /** Save, keeping the dialog open with the error shown if it fails. */
  async function submit() {
    if (!form.title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ ...form, title: form.title.trim() });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the bug.');
      setBusy(false);
    }
  }

  const heading = linksOnly ? `Linked cases for ${bug?.key || 'bug'}` : bug ? `Edit ${bug.key}` : 'Report bug';
  const label = 'block text-caption font-semibold text-text-dim';
  const picker = (
    <CasePicker project={project} testCollections={testCollections} runs={runs} selected={form.case_ids} onChange={(ids) => set('case_ids', ids)} />
  );

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      wide
      title={heading}
      description={linksOnly ? 'Pick the cases this bug affects. A retest is due on each of them once it is fixed.' : bug ? 'Changes are kept in the bug history.' : 'The bug starts Open and gets the next number.'}
      footer={(
        <>
          <Button small onClick={onClose} disabled={busy}>Cancel</Button>
          <Button small tone="primary" loading={busy} disabled={busy || !form.title.trim()} onClick={() => void submit()}>
            {linksOnly ? 'Save links' : bug ? 'Save changes' : 'Report bug'}
          </Button>
        </>
      )}
    >
      {error ? <div className="mb-3"><Notice tone="bad">{error}</Notice></div> : null}
      {linksOnly ? picker : (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={`${label} sm:col-span-2`}><span className="mb-1 block">Title</span>
            <Input value={form.title} maxLength={300} onChange={(event) => set('title', event.target.value)} placeholder="Checkout returns 500 when the cart has a gift card" autoFocus />
          </label>
          <div className="grid grid-cols-3 gap-2 sm:col-span-2">
            <label className={label}><span className="mb-1 block">Severity</span>
              <Select value={form.severity} onChange={(event) => set('severity', event.target.value as BugFields['severity'])}>{BUG_SEVERITIES.map((item) => <option key={item}>{item}</option>)}</Select>
            </label>
            <label className={label}><span className="mb-1 block">Priority</span>
              <Select value={form.priority} onChange={(event) => set('priority', event.target.value as BugFields['priority'])}>{BUG_PRIORITIES.map((item) => <option key={item}>{item}</option>)}</Select>
            </label>
            <label className={label}><span className="mb-1 block">Assignee</span>
              <Select value={form.assignee} onChange={(event) => set('assignee', event.target.value)}>
                <option value="">Unassigned</option>
                {[...new Set([...members, form.assignee].filter(Boolean))].map((item) => <option key={item} value={item}>{item}</option>)}
              </Select>
            </label>
          </div>
          <label className={`${label} sm:col-span-2`}><span className="mb-1 block">Description</span>
            <Textarea rows={2} value={form.description} onChange={(event) => set('description', event.target.value)} />
          </label>
          <label className={`${label} sm:col-span-2`}><span className="mb-1 block">Steps to reproduce</span>
            <Textarea rows={4} value={form.steps_to_reproduce} onChange={(event) => set('steps_to_reproduce', event.target.value)} placeholder={'1. Add a gift card to the cart\n2. Open checkout'} />
          </label>
          <label className={label}><span className="mb-1 block">Expected result</span>
            <Textarea rows={3} value={form.expected_result} onChange={(event) => set('expected_result', event.target.value)} />
          </label>
          <label className={label}><span className="mb-1 block">Actual result</span>
            <Textarea rows={3} value={form.actual_result} onChange={(event) => set('actual_result', event.target.value)} />
          </label>
          <label className={`${label} sm:col-span-2`}><span className="mb-1 block">Environment</span>
            <Input value={form.environment} onChange={(event) => set('environment', event.target.value)} placeholder="UAT, build 2.4.0-rc2" />
          </label>
          <div className="sm:col-span-2">
            <p className="mb-1 text-caption font-semibold text-text-dim">Linked test cases</p>
            {picker}
          </div>
        </div>
      )}
    </Modal>
  );
}
