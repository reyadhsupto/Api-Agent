'use client';

import React, { useEffect, useMemo, useState } from 'react';

import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import Icon from '@/components/ui/Icon';
import { Badge, Button, Card, EmptyState, IconButton, Input, Modal, Select, Tabs, Textarea, cx } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { api, LLM_TIMEOUT_MS } from '@/lib/api';
import {
  DOC_KINDS, EMPTY_DETAILS, SECTIONS_BY_KIND, SIGNOFF_DECISIONS,
  detailsFromDocument, mergePrefill, newApprover, signoffStatus,
  type Approver, type ReleaseDetails, type ReleaseDocKind, type ReleaseDocument, type SignoffPurpose, type TextField,
} from '@/lib/releaseDocs';

const RECORDS = 'qa-release-mails';

type FieldSpec = { key: TextField; label: string; placeholder?: string; multiline?: boolean; wide?: boolean; type?: string };

/** Details sections in display order. Sign-off has its own editor, so it has no fields here. */
const SECTIONS: Array<{ id: string; title: string; fields: FieldSpec[] }> = [
  { id: 'release', title: 'Release', fields: [
    { key: 'project_name', label: 'Project' },
    { key: 'release_name', label: 'Release name or version', placeholder: 'v2.4 · December release' },
    { key: 'uat_start', label: 'UAT start', type: 'date' },
    { key: 'uat_end', label: 'UAT end', type: 'date' },
    { key: 'environment', label: 'Environment', placeholder: 'UAT, staging, build 2.4.0-rc2' },
  ] },
  { id: 'scope', title: 'Scope', fields: [
    { key: 'in_scope', label: 'In scope', placeholder: 'Features, fixes, and endpoints tested', multiline: true },
    { key: 'out_of_scope', label: 'Out of scope', placeholder: 'Known exclusions', multiline: true },
    { key: 'test_strategy', label: 'Test strategy', placeholder: 'Approach, environments, and exit criteria', multiline: true },
  ] },
  { id: 'results', title: 'Results', fields: [
    { key: 'scenarios_executed', label: 'Scenarios executed', placeholder: '48 of 52' },
    { key: 'passed', label: 'Passed' },
    { key: 'failed', label: 'Failed' },
    { key: 'manual', label: 'Manual checks' },
    { key: 'not_run', label: 'Not run' },
    { key: 'pass_rate', label: 'Pass rate', placeholder: '92%' },
    { key: 'requirements_coverage', label: 'Requirements coverage', placeholder: '14 of 15 requirements linked', wide: true },
    { key: 'automated_coverage', label: 'Automated coverage', placeholder: 'Suites executed and coverage summary', multiline: true },
    { key: 'platforms_covered', label: 'Platforms covered', placeholder: 'Web, iOS, payments service' },
    { key: 'validated_areas', label: 'Validated areas by platform', placeholder: 'Group validated scenarios under each platform', multiline: true },
    { key: 'test_scenarios', label: 'Test scenarios summary', placeholder: 'Scenario count, scope, or reference', multiline: true },
    { key: 'overall_summary', label: 'Overall result summary', placeholder: 'What did testing conclude?', multiline: true },
  ] },
  { id: 'issues', title: 'Issues', fields: [
    { key: 'open_defects', label: 'Open defects', placeholder: '- [Critical] Double charge on retry (In Progress)', multiline: true },
    { key: 'known_issues', label: 'Known issues and limitations', placeholder: 'Accepted risks and limitations', multiline: true },
    { key: 'clarifications', label: 'Open clarifications', placeholder: 'Questions that still need an answer', multiline: true },
  ] },
  { id: 'signoff', title: 'Sign-off', fields: [] },
  { id: 'links', title: 'Links', fields: [
    { key: 'test_case_documentation_link', label: 'Test case documentation', placeholder: 'https://…' },
    { key: 'regression_cases_link', label: 'Regression suite', placeholder: 'https://…' },
    { key: 'work_ticket_link', label: 'Work ticket', placeholder: 'https://…' },
  ] },
  { id: 'recommendation', title: 'Recommendation', fields: [
    { key: 'release_recommendation', label: 'Release recommendation', placeholder: 'Ready, ready with conditions, or not ready, and why', multiline: true },
  ] },
];

/** Working text for one tab; each tab keeps its own until saved. */
type WorkingDoc = { id?: string; content: string; savedContent: string; provider_metadata?: Record<string, unknown> };
const EMPTY_DOC: WorkingDoc = { content: '', savedContent: '' };

type ExecutionRun = { id: string; name?: string; status?: string; created_at?: string; total?: number };
type TestPlan = { id: string; name?: string };

/**
 * Release Sign-off: draft the UAT report (with sign-off block), the sign-off
 * mail, and the release mail from one set of release details, then copy them
 * for Gmail and keep drafts in the project.
 *
 * @returns Release Sign-off page.
 */
export default function ReleaseSignoffPage() {
  const { project, isLoading, isLoadingProject } = useProject();
  const projectId = project?.id || '';
  const [kind, setKind] = useState<ReleaseDocKind>('uat_report');
  const [details, setDetails] = useState<ReleaseDetails>({ ...EMPTY_DETAILS });
  const [docs, setDocs] = useState<Record<ReleaseDocKind, WorkingDoc>>({ uat_report: EMPTY_DOC, signoff_mail: EMPTY_DOC, release_mail: EMPTY_DOC });
  const [purpose, setPurpose] = useState<SignoffPurpose>('request');
  const [drafts, setDrafts] = useState<ReleaseDocument[]>([]);
  const [runs, setRuns] = useState<ExecutionRun[]>([]);
  const [plans, setPlans] = useState<TestPlan[]>([]);
  const [runId, setRunId] = useState('');
  // Opened from a run page with ?run_id=…: preselect that run for "Fill from project data".
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('run_id');
    if (fromUrl) setRunId(fromUrl);
  }, []);
  const [planId, setPlanId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'' | 'generate' | 'save' | 'prefill'>('');
  const [confirm, setConfirm] = useState<{ action: 'load' | 'delete'; draft: ReleaseDocument } | null>(null);

  const doc = docs[kind];
  const kindMeta = DOC_KINDS.find((item) => item.id === kind) ?? DOC_KINDS[0];
  const status = signoffStatus(details.approvers);
  const kindDrafts = useMemo(() => drafts.filter((item) => (item.kind || 'release_mail') === kind), [drafts, kind]);
  const usedSections = SECTIONS_BY_KIND[kind];

  useEffect(() => {
    setDetails((previous) => (previous.project_name ? previous : { ...previous, project_name: project?.name || '' }));
  }, [project?.name]);

  useEffect(() => {
    if (!projectId) {
      if (!isLoading && !isLoadingProject) setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    const base = `/api/v1/projects/${projectId}/workspace-records`;
    Promise.all([
      api.get<ReleaseDocument[]>(`${base}/${RECORDS}`),
      api.get<ExecutionRun[]>(`${base}/test-execution-runs`).catch(() => []),
      api.get<TestPlan[]>(`${base}/test-plans`).catch(() => []),
    ])
      .then(([savedDrafts, savedRuns, savedPlans]) => {
        if (!live) return;
        setDrafts(Array.isArray(savedDrafts) ? savedDrafts : []);
        setRuns(Array.isArray(savedRuns) ? savedRuns : []);
        setPlans(Array.isArray(savedPlans) ? savedPlans : []);
      })
      .catch((error) => { if (live) showToast(error instanceof Error ? error.message : 'Could not load drafts', 'error'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, isLoading, isLoadingProject]);

  /** Replace one text field of the shared details. */
  function updateField(key: TextField, value: string) {
    setDetails((current) => ({ ...current, [key]: value }));
  }

  /** Replace the approver rows. */
  function updateApprovers(next: Approver[]) {
    setDetails((current) => ({ ...current, approvers: next }));
  }

  /** Replace the working document for the active tab. */
  function updateDoc(patch: Partial<WorkingDoc>) {
    setDocs((current) => ({ ...current, [kind]: { ...current[kind], ...patch } }));
  }

  /** Fill empty details from the chosen run and plan. */
  async function prefill() {
    setBusy('prefill');
    try {
      const query = new URLSearchParams();
      if (runId) query.set('run_id', runId);
      if (planId) query.set('plan_id', planId);
      const result = await api.get<{ fields: Partial<Record<TextField, string>> }>(`/api/v1/projects/${projectId}/release-documents/prefill?${query}`);
      const merged = mergePrefill(details, result.fields || {});
      setDetails(merged.details);
      showToast(merged.filled ? `Filled ${merged.filled} empty ${merged.filled === 1 ? 'field' : 'fields'} from project data.` : 'Nothing to fill: those fields already have values.', 'success');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not read project data', 'error'); }
    finally { setBusy(''); }
  }

  /** Ask the LLM to draft the active document from the details. */
  async function generate() {
    setBusy('generate');
    try {
      const drafted = await api.post<ReleaseDocument>(
        `/api/v1/projects/${projectId}/release-documents/generate`,
        { ...details, kind, signoff_purpose: kind === 'signoff_mail' ? purpose : '' },
        { timeoutMs: LLM_TIMEOUT_MS },
      );
      if (!details.project_name && drafted.project_name) updateField('project_name', drafted.project_name);
      updateDoc({ content: drafted.content, provider_metadata: drafted.provider_metadata });
      showToast(`${kindMeta.label} drafted. Review it before sending.`, 'success');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not draft the document', 'error'); }
    finally { setBusy(''); }
  }

  /** Save the active document, updating its draft or creating a new one. */
  async function save(asNew: boolean) {
    setBusy('save');
    try {
      const body: Partial<ReleaseDocument> = {
        ...details, kind, signoff_purpose: kind === 'signoff_mail' ? purpose : '',
        content: doc.content, provider_metadata: doc.provider_metadata,
      };
      if (!asNew && doc.id) body.id = doc.id;
      const saved = await api.post<ReleaseDocument>(`/api/v1/projects/${projectId}/workspace-records/${RECORDS}`, body);
      setDrafts((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
      updateDoc({ id: saved.id, savedContent: saved.content });
      showToast(asNew || !doc.id ? 'Draft saved.' : 'Draft updated.', 'success');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not save the draft', 'error'); }
    finally { setBusy(''); }
  }

  /** Open a saved draft in its tab and restore the details it was written from. */
  function loadDraft(draft: ReleaseDocument) {
    const draftKind = (draft.kind || 'release_mail') as ReleaseDocKind;
    setDetails(detailsFromDocument(draft));
    setDocs((current) => ({ ...current, [draftKind]: { id: draft.id, content: draft.content, savedContent: draft.content, provider_metadata: draft.provider_metadata } }));
    if (draftKind === 'signoff_mail' && (draft.signoff_purpose === 'request' || draft.signoff_purpose === 'confirm')) setPurpose(draft.signoff_purpose);
    setKind(draftKind);
  }

  /** Delete a saved draft; the open text stays so nothing on screen is lost. */
  async function deleteDraft(draft: ReleaseDocument) {
    try {
      await api.delete(`/api/v1/projects/${projectId}/workspace-records/${RECORDS}/${draft.id}`);
      setDrafts((current) => current.filter((item) => item.id !== draft.id));
      setDocs((current) => {
        const next = { ...current };
        for (const key of Object.keys(next) as ReleaseDocKind[]) {
          if (next[key].id === draft.id) next[key] = { ...next[key], id: undefined, savedContent: '' };
        }
        return next;
      });
      showToast('Draft deleted.', 'success');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not delete the draft', 'error'); }
  }

  /** Copy the active document as plain text for Gmail. */
  function copy() {
    void navigator.clipboard.writeText(doc.content)
      .then(() => showToast('Copied. Paste it into Gmail.', 'success'))
      .catch(() => showToast('Could not copy. Select the text and copy it manually.', 'error'));
  }

  const dirty = doc.content.trim() !== '' && doc.content !== doc.savedContent;

  return <PageShell>
    <PageHeader
      title="Release Sign-off"
      description="Write the UAT report, collect sign-off, and announce the release from one set of release details. Copy each document into Gmail and keep drafts here."
      actions={status ? <Badge tone={status.tone}>{status.label}</Badge> : null}
    />
    {isLoading || isLoadingProject || loading ? <PageLoadingSkeleton layout="editor" /> : !project ? (
      <EmptyState title="No project selected" body="Select a project in the sidebar to prepare release documents." />
    ) : <>
      <Tabs
        className="mb-4"
        value={kind}
        onChange={(id) => setKind(id as ReleaseDocKind)}
        tabs={DOC_KINDS.map((item) => ({ id: item.id, label: item.label, badge: drafts.filter((draft) => (draft.kind || 'release_mail') === item.id).length || undefined }))}
      />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(22rem,0.85fr)_minmax(30rem,1.15fr)]">
        <Card className="p-4">
          <h2 className="text-body font-bold text-text">Release details</h2>
          <p className="text-caption text-text-mute">Shared by all three documents. Fill them once.</p>

          <div className="mt-3 rounded-md border border-line-soft bg-panel-alt p-3">
            <p className="text-caption font-semibold text-text">Fill from project data</p>
            <p className="text-micro text-text-mute">Counts, pass rate, coverage, and open defects from a saved run and Test Plan. Only empty fields are filled.</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <Select value={runId} onChange={(event) => setRunId(event.target.value)} aria-label="Test run">
                <option value="">{runs.length ? 'Choose a test run' : 'No test runs yet'}</option>
                {runs.map((run) => <option key={run.id} value={run.id}>{run.name || 'Test run'}{run.status ? ` · ${run.status}` : ''}</option>)}
              </Select>
              <Select value={planId} onChange={(event) => setPlanId(event.target.value)} aria-label="Test Plan">
                <option value="">{plans.length ? 'Test Plan (optional)' : 'No Test Plans yet'}</option>
                {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name || 'Test Plan'}</option>)}
              </Select>
              <Button loading={busy === 'prefill'} disabled={!!busy || (!runId && !planId)} onClick={() => void prefill()}>Fill</Button>
            </div>
          </div>

          <p className="mt-3 text-micro text-text-mute">
            {kindMeta.label} uses: {SECTIONS.filter((section) => usedSections.includes(section.id)).map((section) => section.title).join(', ')}.
          </p>

          <div className="mt-2 divide-y divide-line-soft border-y border-line-soft">
            {SECTIONS.map((section) => {
              const used = usedSections.includes(section.id);
              const filled = section.id === 'signoff'
                ? details.approvers.filter((row) => row.name.trim()).length
                : section.fields.filter((field) => String(details[field.key] || '').trim()).length;
              const total = section.id === 'signoff' ? null : section.fields.length;
              return (
                <details key={`${kind}-${section.id}`} open={used} className="group py-1">
                  <summary className="flex cursor-pointer list-none items-center gap-2 py-1.5 text-body-sm font-semibold text-text">
                    <Icon name="chevronRight" size={13} className="text-text-mute transition-transform group-open:rotate-90" />
                    <span className={cx(!used && 'text-text-dim')}>{section.title}</span>
                    <span className="text-micro font-normal text-text-mute">
                      {section.id === 'signoff' ? `${filled} ${filled === 1 ? 'approver' : 'approvers'}` : `${filled}/${total}`}
                      {!used ? ' · not used here' : ''}
                    </span>
                  </summary>
                  {section.id === 'signoff'
                    ? <SignoffEditor approvers={details.approvers} due={details.signoff_due} onDue={(value) => updateField('signoff_due', value)} onChange={updateApprovers} />
                    : <div className="grid gap-2.5 pb-2 pt-1 sm:grid-cols-2">
                      {section.fields.map((field) => (
                        <label key={field.key} className={cx('block text-caption font-semibold text-text-dim', (field.multiline || field.wide) && 'sm:col-span-2')}>
                          {field.label}
                          {field.multiline
                            ? <Textarea className="mt-1 min-h-[4.5rem]" value={details[field.key]} onChange={(event) => updateField(field.key, event.target.value)} placeholder={field.placeholder} />
                            : <Input className="mt-1" type={field.type || 'text'} value={details[field.key]} onChange={(event) => updateField(field.key, event.target.value)} placeholder={field.placeholder} />}
                        </label>
                      ))}
                    </div>}
                </details>
              );
            })}
          </div>
        </Card>

        <Card className="p-4">
          <div className="flex flex-wrap items-start gap-2">
            <div className="mr-auto min-w-0">
              <h2 className="text-body font-bold text-text">{kindMeta.label}</h2>
              <p className="text-caption text-text-mute">{kindMeta.note}</p>
            </div>
            {kind === 'signoff_mail' ? (
              <div role="radiogroup" aria-label="Sign-off mail purpose" className="inline-flex rounded-md border border-line-strong p-0.5">
                {(['request', 'confirm'] as SignoffPurpose[]).map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={purpose === value}
                    onClick={() => setPurpose(value)}
                    className={cx('rounded px-2.5 py-1 text-caption font-semibold transition-colors', purpose === value ? 'bg-active text-text' : 'text-text-dim hover:text-text')}
                  >
                    {value === 'request' ? 'Request sign-off' : 'Confirm sign-off'}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button tone="primary" icon="refresh" loading={busy === 'generate'} disabled={!!busy} onClick={() => void generate()}>
              {doc.content ? 'Regenerate' : kindMeta.generate}
            </Button>
            <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />
            <Button small icon="copy" disabled={!doc.content.trim()} onClick={copy}>Copy for Gmail</Button>
            {doc.id ? <Button small icon="save" disabled={!dirty || !!busy} onClick={() => void save(false)}>Update draft</Button> : null}
            <Button small icon="plus" disabled={!doc.content.trim() || !!busy} onClick={() => void save(true)}>Save as new draft</Button>
            {dirty ? <span className="text-micro text-warn">Unsaved changes</span> : null}
          </div>

          <Textarea
            className="mt-3 min-h-[34rem] w-full resize-y whitespace-pre-wrap font-sans text-body leading-6"
            value={doc.content}
            onChange={(event) => updateDoc({ content: event.target.value })}
            placeholder={`Generate the ${kindMeta.noun} from the details, or write it here. Plain text keeps numbering and spacing when pasted into Gmail.`}
            aria-label={`${kindMeta.label} text`}
          />
          {doc.provider_metadata?.model ? <p className="mt-1.5 text-micro text-text-mute">Drafted with {String(doc.provider_metadata.provider || 'LLM')} · {String(doc.provider_metadata.model)}</p> : null}

          <section className="mt-5 border-t border-line pt-4" aria-label={`Saved ${kindMeta.label} drafts`}>
            <h3 className="text-caption font-bold text-text">Saved {kindMeta.noun} drafts</h3>
            {kindDrafts.length ? (
              <ul className="mt-2 divide-y divide-line-soft rounded-md border border-line-soft">
                {kindDrafts.map((draft) => {
                  const open = draft.id === doc.id;
                  return (
                    <li key={draft.id} className={cx('flex items-center gap-2 px-3 py-2', open && 'bg-active')}>
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => (dirty && !open ? setConfirm({ action: 'load', draft }) : loadDraft(draft))}>
                        <span className="block truncate text-caption font-semibold text-text">
                          {draft.release_name || draft.project_name || 'Untitled release'}
                          {draft.kind === 'signoff_mail' && draft.signoff_purpose ? <span className="font-normal text-text-mute"> · {draft.signoff_purpose === 'confirm' ? 'confirmation' : 'request'}</span> : null}
                          {open ? <span className="font-normal text-text-mute"> · open</span> : null}
                        </span>
                        <span className="block truncate text-micro text-text-mute">
                          {draft.updated_at ? new Date(draft.updated_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) + ' · ' : ''}
                          {draft.content.split('\n').find((line) => line.trim()) || 'Empty draft'}
                        </span>
                      </button>
                      <IconButton icon="trash" label="Delete draft" onClick={() => setConfirm({ action: 'delete', draft })} />
                    </li>
                  );
                })}
              </ul>
            ) : <p className="mt-1 text-caption text-text-mute">No saved drafts yet. Saved drafts keep the details they were written from.</p>}
          </section>
        </Card>
      </div>
    </>}

    <Modal
      open={!!confirm}
      title={confirm?.action === 'delete' ? 'Delete this draft?' : 'Open this draft?'}
      description={confirm?.action === 'delete'
        ? 'The saved draft is removed. Text open in the editor stays until you leave the page.'
        : 'The open text has unsaved changes. Opening the draft replaces it and the release details.'}
      onClose={() => setConfirm(null)}
      footer={<>
        <Button small onClick={() => setConfirm(null)}>Cancel</Button>
        <Button small tone={confirm?.action === 'delete' ? 'dangerSolid' : 'primary'} onClick={() => {
          if (confirm?.action === 'delete') void deleteDraft(confirm.draft);
          else if (confirm) loadDraft(confirm.draft);
          setConfirm(null);
        }}>{confirm?.action === 'delete' ? 'Delete draft' : 'Open draft'}</Button>
      </>}
    >
      <p className="text-body-sm text-text-dim">{confirm?.draft.release_name || confirm?.draft.project_name}</p>
    </Modal>
  </PageShell>;
}

/**
 * Edit the hand-filled sign-off block: one row per approver plus a due date.
 *
 * @param props - Current rows, due date, and change handlers.
 * @returns Sign-off editor element.
 */
function SignoffEditor({ approvers, due, onDue, onChange }: {
  approvers: Approver[];
  due: string;
  onDue: (value: string) => void;
  onChange: (next: Approver[]) => void;
}) {
  /** Change one field of one approver row. */
  function set(index: number, patch: Partial<Approver>) {
    onChange(approvers.map((row, position) => (position === index ? { ...row, ...patch } : row)));
  }
  const status = signoffStatus(approvers);

  return (
    <div className="space-y-2 pb-2 pt-1">
      <p className="text-micro text-text-mute">Record each approver&apos;s decision as they give it. The UAT report and sign-off mail use these rows exactly as written.</p>
      {approvers.map((row, index) => (
        <div key={index} className="rounded-md border border-line-soft p-2">
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Input value={row.name} onChange={(event) => set(index, { name: event.target.value })} placeholder="Name" aria-label={`Approver ${index + 1} name`} />
            <Input value={row.role} onChange={(event) => set(index, { role: event.target.value })} placeholder="Role, e.g. Product owner" aria-label={`Approver ${index + 1} role`} />
            <IconButton icon="trash" label={`Remove approver ${index + 1}`} onClick={() => onChange(approvers.filter((_, position) => position !== index))} />
          </div>
          <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_10rem]">
            <Select value={row.decision} onChange={(event) => set(index, { decision: event.target.value as Approver['decision'] })} aria-label={`Approver ${index + 1} decision`}>
              {SIGNOFF_DECISIONS.map((decision) => <option key={decision}>{decision}</option>)}
            </Select>
            <Input type="date" value={row.date} onChange={(event) => set(index, { date: event.target.value })} aria-label={`Approver ${index + 1} decision date`} />
          </div>
          {row.decision !== 'Pending' ? (
            <Textarea
              className="mt-2 min-h-[3rem]"
              value={row.comments}
              onChange={(event) => set(index, { comments: event.target.value })}
              placeholder={row.decision === 'Approved with conditions' ? 'Conditions to meet before release' : row.decision === 'Rejected' ? 'Reason for rejection' : 'Comments (optional)'}
              aria-label={`Approver ${index + 1} comments`}
            />
          ) : null}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button small icon="plus" onClick={() => onChange([...approvers, newApprover()])}>Add approver</Button>
        {status ? <Badge tone={status.tone}>{status.label}</Badge> : null}
      </div>
      <label className="block text-caption font-semibold text-text-dim">
        Sign-off due
        <Input className="mt-1" type="date" value={due} onChange={(event) => onDue(event.target.value)} />
      </label>
    </div>
  );
}
