'use client';

import React, { useEffect, useState } from 'react';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import { Badge, Button, Card, EmptyState, Input, Textarea } from '@/components/ui/primitives';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import { useProject } from '@/context/ProjectContext';
import { api, LLM_TIMEOUT_MS } from '@/lib/api';
import { showToast } from '@/components/ui/toast';

type ReleaseMail = {
  id?: string;
  project_name: string;
  in_scope: string;
  out_of_scope: string;
  test_strategy: string;
  automated_coverage: string;
  known_issues: string;
  overall_summary: string;
  platforms_covered: string;
  validated_areas: string;
  clarifications: string;
  scenarios_executed: string;
  requirements_coverage: string;
  test_scenarios: string;
  release_recommendation: string;
  test_case_documentation_link: string;
  regression_cases_link: string;
  work_ticket_link: string;
  content: string;
  provider_metadata?: Record<string, unknown>;
};

const EMPTY: ReleaseMail = {
  project_name: '', in_scope: '', out_of_scope: '', test_strategy: '', automated_coverage: '',
  known_issues: '', overall_summary: '', platforms_covered: '', validated_areas: '', clarifications: '',
  scenarios_executed: '', requirements_coverage: '', test_scenarios: '', release_recommendation: '',
  test_case_documentation_link: '', regression_cases_link: '', work_ticket_link: '', content: '',
};
const FIELDS: Array<{ key: keyof ReleaseMail; label: string; placeholder: string; multiline?: boolean }> = [
  { key: 'project_name', label: 'Project name', placeholder: 'Project or product name' },
  { key: 'in_scope', label: 'In scope', placeholder: 'Features, fixes, and test areas included', multiline: true },
  { key: 'out_of_scope', label: 'Out of scope', placeholder: 'Known exclusions', multiline: true },
  { key: 'test_strategy', label: 'Test strategy', placeholder: 'Approach, environments, and exit criteria', multiline: true },
  { key: 'automated_coverage', label: 'Automated coverage', placeholder: 'Suites executed and coverage summary', multiline: true },
  { key: 'known_issues', label: 'Known issues and limitations', placeholder: 'Known risks, defects, or limitations', multiline: true },
  { key: 'overall_summary', label: 'Overall result summary', placeholder: 'What did testing conclude? Include blocking issues only if confirmed.', multiline: true },
  { key: 'platforms_covered', label: 'Platforms covered', placeholder: 'Comma-separated platforms, teams, apps, or services', multiline: true },
  { key: 'validated_areas', label: 'Validated areas by platform', placeholder: 'Group validated scenarios under each app, service, or platform.', multiline: true },
  { key: 'clarifications', label: 'Open clarifications', placeholder: 'Questions or unresolved items requiring confirmation', multiline: true },
  { key: 'scenarios_executed', label: 'Total test scenarios executed', placeholder: 'Enter the confirmed count' },
  { key: 'requirements_coverage', label: 'Requirements coverage', placeholder: 'Enter the confirmed percentage or summary' },
  { key: 'test_scenarios', label: 'Test scenarios summary', placeholder: 'Scenario count, scope, or reference', multiline: true },
  { key: 'release_recommendation', label: 'Release recommendation', placeholder: 'For example: ready for deployment, conditional, or not ready', multiline: true },
  { key: 'test_case_documentation_link', label: 'Test case documentation', placeholder: 'https://…' },
  { key: 'regression_cases_link', label: 'Regression cases', placeholder: 'https://…' },
  { key: 'work_ticket_link', label: 'Work ticket', placeholder: 'https://…' },
];

/** Compose, revise, and retain editable QA release email drafts for the active project. */
export default function ReleaseMailPage() {
  const { project, isLoading, isLoadingProject } = useProject();
  const projectId = project?.id || '';
  const [form, setForm] = useState<ReleaseMail>({ ...EMPTY });
  const [drafts, setDrafts] = useState<ReleaseMail[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setForm((previous) => ({ ...previous, project_name: previous.project_name || project?.name || '' }));
  }, [project?.name]);

  useEffect(() => {
    if (!projectId) {
      if (!isLoading && !isLoadingProject) setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    api.get<ReleaseMail[]>(`/api/v1/projects/${projectId}/workspace-records/qa-release-mails`)
      .then((rows) => { if (live) setDrafts(Array.isArray(rows) ? rows : []); })
      .catch((error) => { if (live) showToast(error instanceof Error ? error.message : 'Could not load drafts', 'error'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, isLoading, isLoadingProject]);

  function update(key: keyof ReleaseMail, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function generate() {
    setBusy(true);
    try {
      const drafted = await api.post<ReleaseMail>(`/api/v1/projects/${projectId}/qa-release-mails/generate`, form, { timeoutMs: LLM_TIMEOUT_MS });
      setForm(drafted);
      showToast('QA release email drafted.', 'success');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not draft email', 'error'); }
    finally { setBusy(false); }
  }

  async function save() {
    setBusy(true);
    try {
      const saved = await api.post<ReleaseMail>(`/api/v1/projects/${projectId}/workspace-records/qa-release-mails`, form);
      setDrafts((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
      setForm(saved);
      showToast('Release email saved.', 'success');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not save email', 'error'); }
    finally { setBusy(false); }
  }

  async function saveAsNewDraft() {
    setBusy(true);
    try {
      const newDraft = { ...form };
      delete newDraft.id;
      const saved = await api.post<ReleaseMail>(`/api/v1/projects/${projectId}/workspace-records/qa-release-mails`, newDraft);
      setDrafts((current) => [saved, ...current]);
      setForm(saved);
      showToast('New release email draft saved.', 'success');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not save email', 'error'); }
    finally { setBusy(false); }
  }

  return <PageShell>
    <PageHeader title="QA Release Mail" description="Create a release email using your established QA format. Review the editable plain-text draft, then copy it into Gmail." actions={<Badge tone="info">Gmail-ready text</Badge>} />
    {isLoading || isLoadingProject || loading ? <PageLoadingSkeleton layout="editor" /> : !project ? <EmptyState title="No project selected" body="Select a project in the sidebar to create or review release emails." /> : <div className="grid items-start gap-4 2xl:grid-cols-[minmax(20rem,0.8fr)_minmax(34rem,1.2fr)]">
      <Card className="p-4">
        <h2 className="text-sm font-bold text-text">Release details</h2>
        <div className="mt-3 space-y-3">{FIELDS.map((field) => <label key={field.key} className="block text-[11px] font-semibold text-text-dim">{field.label}{field.multiline ? <Textarea className="mt-1" value={String(form[field.key] || '')} onChange={(event) => update(field.key, event.target.value)} placeholder={field.placeholder} /> : <Input className="mt-1" value={String(form[field.key] || '')} onChange={(event) => update(field.key, event.target.value)} placeholder={field.placeholder} />}</label>)}</div>
        <Button className="mt-4" tone="primary" loading={busy} disabled={busy} onClick={() => void generate()}>Generate release email</Button>
      </Card>
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2"><div className="mr-auto"><h2 className="text-sm font-bold text-text">Review and edit</h2><p className="text-[10px] text-text-mute">Plain text preserves your numbered sections when pasted into Gmail.</p></div><Button small icon="copy" onClick={() => void navigator.clipboard.writeText(form.content).then(() => showToast('Email copied. Paste it into Gmail.', 'success')).catch(() => showToast('Could not copy. Select the email text and copy it manually.', 'error'))} disabled={!form.content}>Copy for Gmail</Button>{form.id ? <Button small onClick={() => void save()} disabled={!form.content.trim() || busy}>Update draft</Button> : null}<Button small tone="primary" loading={busy} onClick={() => void saveAsNewDraft()} disabled={!form.content.trim() || busy}>Save as new draft</Button></div>
        <Textarea className="mt-3 min-h-[38rem] w-full resize-y whitespace-pre-wrap font-sans text-[13px] leading-6" value={form.content} onChange={(event) => update('content', event.target.value)} placeholder="Generate or write the release email here" aria-label="QA release email content" />
        {form.provider_metadata?.model ? <p className="mt-2 text-[10px] text-text-mute">Drafted with {String(form.provider_metadata.provider || 'LLM')} · {String(form.provider_metadata.model)}</p> : null}
        {drafts.length ? <div className="mt-5 border-t border-line pt-4"><h3 className="text-xs font-bold text-text">Saved drafts</h3><div className="mt-2 space-y-1.5">{drafts.map((draft) => <button key={draft.id} type="button" onClick={() => setForm(draft)} className="block w-full truncate rounded border border-line-soft px-3 py-2 text-left text-xs text-text-dim hover:bg-hover">{draft.project_name} · {draft.content.split('\n')[0] || 'Untitled draft'}</button>)}</div></div> : null}
      </Card>
    </div>}
  </PageShell>;
}
