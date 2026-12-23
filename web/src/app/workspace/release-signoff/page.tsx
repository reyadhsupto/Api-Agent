'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';

import { modKey, useIsMac, useStoredNumber } from '@/components/api-workspace/useLayoutPrefs';
import { useDrag, useMediaQuery } from '@/components/collections/MasterDetail';
import { useUnsavedGuard } from '@/components/collections/useUnsavedGuard';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import DetailsPane, { type PrefillPlan, type PrefillRun } from '@/components/signoff/DetailsPane';
import DocumentPane from '@/components/signoff/DocumentPane';
import DraftsMenu from '@/components/signoff/DraftsMenu';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { Badge, EmptyState, Segmented, Skeleton } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { api, LLM_TIMEOUT_MS } from '@/lib/api';
import {
  DOC_KINDS, EMPTY_DETAILS, detailsFromDocument, mergePrefill, signoffStatus,
  type Approver, type ReleaseDetails, type ReleaseDocKind, type ReleaseDocument, type SignoffPurpose, type TextField,
} from '@/lib/releaseDocs';

const RECORDS = 'qa-release-mails';
const DETAILS_MIN = 360;
const DETAILS_MAX = 720;
const DETAILS_DEFAULT = 480;

/** Working text for one document kind; each keeps its own until saved. */
type WorkingDoc = { id?: string; content: string; savedContent: string; provider_metadata?: Record<string, unknown> };
const EMPTY_DOC: WorkingDoc = { content: '', savedContent: '' };

/**
 * Tell whether a working document has text that is not saved.
 *
 * @param doc - Working document.
 * @returns True when there are unsaved changes.
 */
function isDirty(doc: WorkingDoc): boolean {
  return doc.content.trim() !== '' && doc.content !== doc.savedContent;
}

/** Skeleton for one pane while drafts and sources load. */
function PaneSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-4" role="status" aria-label="Loading">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-6 w-2/3" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

/**
 * Release Sign-off: draft the UAT report (with sign-off block), the sign-off
 * mail, and the release mail from one set of release details, then copy them
 * for Gmail and keep drafts in the project.
 *
 * The details and the document sit side by side and scroll on their own;
 * below 1280px they share the page through a Details / Document switch.
 *
 * @returns Release Sign-off page.
 */
export default function ReleaseSignoffPage() {
  const mod = modKey(useIsMac());
  const wide = useMediaQuery('(min-width: 1280px)');
  const { project, isLoading, isLoadingProject } = useProject();
  const projectId = project?.id || '';
  const [kind, setKind] = useState<ReleaseDocKind>('uat_report');
  const [details, setDetails] = useState<ReleaseDetails>({ ...EMPTY_DETAILS });
  const [docs, setDocs] = useState<Record<ReleaseDocKind, WorkingDoc>>({ uat_report: EMPTY_DOC, signoff_mail: EMPTY_DOC, release_mail: EMPTY_DOC });
  const [purpose, setPurpose] = useState<SignoffPurpose>('request');
  const [drafts, setDrafts] = useState<ReleaseDocument[]>([]);
  const [runs, setRuns] = useState<PrefillRun[]>([]);
  const [plans, setPlans] = useState<PrefillPlan[]>([]);
  const [runId, setRunId] = useState('');
  const [planId, setPlanId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'' | 'generate' | 'save' | 'prefill'>('');
  const [pendingDelete, setPendingDelete] = useState<ReleaseDocument | null>(null);
  const [pane, setPane] = useState<'details' | 'document'>('details');
  const [width, setWidth] = useStoredNumber('aa-signoff-details-width', DETAILS_DEFAULT, DETAILS_MIN, DETAILS_MAX);
  const shellRef = useRef<HTMLDivElement>(null);
  const drag = useDrag((event) => setWidth(event.clientX - (shellRef.current?.getBoundingClientRect().left ?? 0)));

  const doc = docs[kind];
  const kindMeta = DOC_KINDS.find((item) => item.id === kind) ?? DOC_KINDS[0];
  const status = signoffStatus(details.approvers);
  const dirty = isDirty(doc);
  const anyDirty = Object.values(docs).some(isDirty);
  const { guard, dialog } = useUnsavedGuard(anyDirty);
  const draftCounts = useMemo(() => {
    const counts: Record<ReleaseDocKind, number> = { uat_report: 0, signoff_mail: 0, release_mail: 0 };
    for (const draft of drafts) counts[(draft.kind || 'release_mail') as ReleaseDocKind] += 1;
    return counts;
  }, [drafts]);
  const model = doc.provider_metadata?.model ? `${String(doc.provider_metadata.provider || 'LLM')} · ${String(doc.provider_metadata.model)}` : '';

  // Opened from a run page with ?run_id=…: preselect that run for Fill.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('run_id');
    if (fromUrl) setRunId(fromUrl);
  }, []);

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
      api.get<PrefillRun[]>(`${base}/test-execution-runs`).catch(() => []),
      api.get<PrefillPlan[]>(`${base}/test-plans`).catch(() => []),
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

  /** Replace the working document for the active kind. */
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

  /** Ask the model to draft the active document from the details. */
  async function generate() {
    setBusy('generate');
    if (!wide) setPane('document');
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
    if (!doc.content.trim() || busy) return;
    if (!asNew && doc.id && !dirty) return;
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

  /** Open a saved draft in its kind and restore the details it was written from. */
  function loadDraft(draft: ReleaseDocument) {
    const draftKind = (draft.kind || 'release_mail') as ReleaseDocKind;
    setDetails(detailsFromDocument(draft));
    setDocs((current) => ({ ...current, [draftKind]: { id: draft.id, content: draft.content, savedContent: draft.content, provider_metadata: draft.provider_metadata } }));
    if (draftKind === 'signoff_mail' && (draft.signoff_purpose === 'request' || draft.signoff_purpose === 'confirm')) setPurpose(draft.signoff_purpose);
    setKind(draftKind);
    if (!wide) setPane('document');
  }

  /** Delete the draft awaiting confirmation; the open text stays. */
  async function confirmDelete(): Promise<void> {
    const draft = pendingDelete;
    if (!draft) return;
    await api.delete(`/api/v1/projects/${projectId}/workspace-records/${RECORDS}/${draft.id}`);
    setPendingDelete(null);
    setDrafts((current) => current.filter((item) => item.id !== draft.id));
    setDocs((current) => {
      const next = { ...current };
      for (const key of Object.keys(next) as ReleaseDocKind[]) {
        if (next[key].id === draft.id) next[key] = { ...next[key], id: undefined, savedContent: '' };
      }
      return next;
    });
    showToast('Draft deleted.', 'success');
  }

  /** Copy the active document as plain text for Gmail. */
  function copy() {
    void navigator.clipboard.writeText(doc.content)
      .then(() => showToast('Copied. Paste it into Gmail.', 'success'))
      .catch(() => showToast('Could not copy. Select the text and copy it manually.', 'error'));
  }

  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveRef.current(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!project && !isLoading && !isLoadingProject) {
    return (
      <PageShell>
        <PageHeader title="Release Sign-off" description="UAT report, sign-off mail, and release mail." />
        <EmptyState title="No project selected" body="Select a project in the sidebar to prepare release documents." />
      </PageShell>
    );
  }

  const waiting = loading || isLoading || isLoadingProject;
  const detailsPane = waiting ? <PaneSkeleton /> : (
    <DetailsPane
      kind={kind}
      details={details}
      onField={updateField}
      onApprovers={updateApprovers}
      runs={runs}
      plans={plans}
      runId={runId}
      planId={planId}
      onRunId={setRunId}
      onPlanId={setPlanId}
      onPrefill={() => void prefill()}
      prefilling={busy === 'prefill'}
      disabled={Boolean(busy)}
    />
  );
  const documentPane = waiting ? <PaneSkeleton /> : (
    <DocumentPane
      kind={kind}
      content={doc.content}
      draftId={doc.id}
      dirty={dirty}
      busy={busy}
      purpose={purpose}
      model={model}
      saveShortcut={mod + '+S'}
      onPurpose={setPurpose}
      onContent={(value) => updateDoc({ content: value })}
      onGenerate={() => (dirty ? guard(() => void generate()) : void generate())}
      onCopy={copy}
      onSave={(asNew) => void save(asNew)}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
        <h1 className="shrink-0 text-body font-bold text-text">Release Sign-off</h1>
        <Segmented
          label="Document"
          value={kind}
          onChange={(value) => setKind(value as ReleaseDocKind)}
          items={DOC_KINDS.map((item) => ({
            id: item.id,
            label: item.label,
            tone: isDirty(docs[item.id]) ? 'warn' : undefined,
            ariaLabel: `${item.label}, ${draftCounts[item.id]} saved ${draftCounts[item.id] === 1 ? 'draft' : 'drafts'}${isDirty(docs[item.id]) ? ', unsaved changes' : ''}`,
          }))}
        />
        {status ? <Badge tone={status.tone}>{status.label}</Badge> : null}
        <span className="ml-auto">
          <DraftsMenu
            drafts={drafts}
            kind={kind}
            openIds={Object.values(docs).map((item) => item.id).filter((id): id is string => Boolean(id))}
            onOpen={(draft) => (draft.id && draft.id === docs[(draft.kind || 'release_mail') as ReleaseDocKind].id
              ? setKind((draft.kind || 'release_mail') as ReleaseDocKind)
              : guard(() => loadDraft(draft)))}
            onDelete={setPendingDelete}
          />
        </span>
      </div>

      {wide ? (
        <div ref={shellRef} className="flex min-h-0 flex-1">
          <aside className="min-h-0 shrink-0 border-r border-line bg-panel" style={{ width }} aria-label="Release details">
            {detailsPane}
          </aside>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize release details"
            aria-valuemin={DETAILS_MIN}
            aria-valuemax={DETAILS_MAX}
            aria-valuenow={Math.round(width)}
            tabIndex={0}
            title="Drag to resize. Double-click to reset."
            onDoubleClick={() => setWidth(DETAILS_DEFAULT)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault();
                setWidth(width + (event.key === 'ArrowRight' ? 16 : -16));
              }
            }}
            {...drag}
            className="relative z-10 -ml-[3px] w-[5px] shrink-0 cursor-col-resize touch-none outline-none transition-colors hover:bg-accent/40 focus-visible:bg-accent/60"
          />
          <section className="min-h-0 min-w-0 flex-1" aria-label={kindMeta.label}>{documentPane}</section>
        </div>
      ) : (
        <>
          <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
            <Segmented
              label="Show"
              value={pane}
              onChange={(value) => setPane(value as 'details' | 'document')}
              items={[{ id: 'details', label: 'Details' }, { id: 'document', label: kindMeta.label, tone: dirty ? 'warn' : undefined }]}
            />
          </div>
          <div className="min-h-0 flex-1 bg-panel">{pane === 'details' ? detailsPane : documentPane}</div>
        </>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Delete draft"
        subject={pendingDelete?.release_name || pendingDelete?.project_name || 'Untitled release'}
        removes={['The saved draft and the release details stored with it.']}
        keeps={['Text open in the editor stays until you leave the page.', 'Other drafts of this release.']}
        confirmLabel="Delete draft"
        onConfirm={confirmDelete}
        onClose={() => setPendingDelete(null)}
      />
      {dialog}
    </div>
  );
}
