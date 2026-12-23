'use client';

import React, { useEffect, useState } from 'react';

import { Badge, Button, Checkbox, Field, Input, MethodBadge, Modal, Select, Textarea } from '@/components/ui/primitives';
import { LLM_TIMEOUT_MS, api } from '@/lib/api';
import type { Collection } from '@/types/api';

import NameDialog from './NameDialog';

/** Endpoints read from a contract before they are saved. */
interface ImportPreview {
  source_id: string;
  source_format: string;
  endpoints: Array<Record<string, unknown>>;
  base_url_required: boolean;
}

type SourceType = 'file' | 'text' | 'url';
type FormatHint = 'auto' | 'openapi' | 'postman' | 'text';

/** Stable id of a previewed endpoint. */
function endpointKey(endpoint: Record<string, unknown>, index: number): string {
  return String(endpoint.id || endpoint.source_id || index);
}

/**
 * Import requests from an API definition: OpenAPI or Swagger, a Postman
 * collection, PDF, DOCX, Markdown, or text, uploaded, pasted, or fetched from
 * a public URL. The endpoints are previewed and only the chosen ones are saved
 * into the chosen collection.
 *
 * @param props - Open state, collections, and handlers owned by the page.
 * @returns Dialog element, or nothing while closed.
 */
export default function ImportDialog({
  open,
  onClose,
  collections,
  runTask,
  onCreateCollection,
  onImport,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  collections: Collection[];
  /** Run a long step behind the page's progress dialog. */
  runTask: <T>(label: string, task: () => Promise<T>) => Promise<T>;
  onCreateCollection: (name: string) => Promise<{ id: string }>;
  /** Save endpoints into a collection; throws on failure. */
  onImport: (collectionId: string, endpoints: Array<Record<string, unknown>>) => Promise<void>;
  onError: (reason: unknown) => void;
}) {
  const [sourceType, setSourceType] = useState<SourceType>('file');
  const [file, setFile] = useState<File | null>(null);
  const [content, setContent] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [formatHint, setFormatHint] = useState<FormatHint>('auto');
  const [baseUrl, setBaseUrl] = useState('');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [destination, setDestination] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && !destination && collections.length === 1) setDestination(collections[0].id);
  }, [open, destination, collections]);

  const ready = sourceType === 'file' ? Boolean(file) : Boolean(content.trim());

  /** Read the source and list the endpoints it describes. */
  const runPreview = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setPreview(null);
    setSelected(new Set());
    try {
      const result = await runTask('Reading the API definition', async () => {
        if (sourceType === 'file' && file) {
          const form = new FormData();
          form.append('file', file);
          form.append('format_hint', formatHint);
          form.append('base_url', baseUrl);
          return api.post<ImportPreview>('/api/v1/contracts/upload-preview', form, { timeoutMs: LLM_TIMEOUT_MS });
        }
        return api.post<ImportPreview>('/api/v1/contracts/preview', {
          source_type: sourceType,
          content,
          source_name: sourceName || undefined,
          format_hint: formatHint,
          base_url: baseUrl || undefined,
        }, { timeoutMs: LLM_TIMEOUT_MS });
      });
      setPreview(result);
      setSelected(new Set(result.endpoints.map(endpointKey)));
    } catch (reason) {
      onError(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Save the chosen endpoints and reset the form. */
  const save = async () => {
    if (!preview || !destination || busy) return;
    const chosen = preview.endpoints.filter((item, index) => selected.has(endpointKey(item, index)));
    setBusy(true);
    try {
      await runTask('Saving imported endpoints', () => onImport(destination, chosen));
      setPreview(null);
      setFile(null);
      setContent('');
      setSourceName('');
      onClose();
    } catch (reason) {
      onError(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Check or uncheck one previewed endpoint. */
  const toggle = (id: string, on: boolean) => setSelected((current) => {
    const next = new Set(current);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });

  const allChecked = Boolean(preview?.endpoints.length) && selected.size === preview?.endpoints.length;

  return (
    <>
      <Modal
        open={open}
        title="Import requests"
        description="From OpenAPI or Swagger, a Postman collection, or PDF, DOCX, Markdown, or text documentation."
        onClose={() => { if (!busy && !creating) onClose(); }}
        wide
        footer={preview ? (
          <>
            <span className="mr-auto text-caption text-text-mute">
              {String(selected.size)} of {String(preview.endpoints.length)} selected
            </span>
            <Button disabled={busy} onClick={() => setPreview(null)}>Back</Button>
            <Button
              tone="primary"
              icon="save"
              loading={busy}
              disabled={busy || preview.base_url_required || !destination || selected.size === 0}
              onClick={() => void save()}
            >
              Import {String(selected.size)}
            </Button>
          </>
        ) : (
          <>
            <Button disabled={busy} onClick={onClose}>Cancel</Button>
            <Button tone="primary" icon="search" loading={busy} disabled={busy || !ready} onClick={() => void runPreview()}>
              Preview endpoints
            </Button>
          </>
        )}
      >
        {!preview ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Source" tooltip="Upload a file, paste its contents, or fetch a public documentation URL.">
              <Select value={sourceType} onChange={(event) => setSourceType(event.target.value as SourceType)}>
                <option value="file">Upload file</option>
                <option value="text">Paste text</option>
                <option value="url">Public documentation URL</option>
              </Select>
            </Field>
            <Field label="Format" tooltip="Auto-detect suits most sources.">
              <Select value={formatHint} onChange={(event) => setFormatHint(event.target.value as FormatHint)}>
                <option value="auto">Auto detect</option>
                <option value="openapi">OpenAPI / Swagger</option>
                <option value="postman">Postman</option>
                <option value="text">Markdown / prose</option>
              </Select>
            </Field>
            <div className="sm:col-span-2">
              {sourceType === 'file' ? (
                <Field label="File" tooltip="Up to 5 MB. PDF and DOCX are converted to text before endpoints are extracted.">
                  <Input type="file" accept=".json,.yaml,.yml,.md,.markdown,.txt,.pdf,.docx" onChange={(event) => setFile(event.target.files?.[0] || null)} />
                </Field>
              ) : sourceType === 'url' ? (
                <Field label="Documentation URL" tooltip="The backend fetches this public URL and extracts requests from it.">
                  <Input type="url" value={content} placeholder="https://docs.example.com/api" onChange={(event) => setContent(event.target.value)} />
                </Field>
              ) : (
                <Field label="Content" tooltip="An OpenAPI document, a Postman collection, or endpoint documentation.">
                  <Textarea rows={8} value={content} placeholder="Paste API documentation here" className="font-mono text-caption" onChange={(event) => setContent(event.target.value)} />
                </Field>
              )}
            </div>
            <Field label="API base URL" tooltip="Resolves relative paths such as /v1/orders. Leave blank when the source has server URLs.">
              <Input value={baseUrl} placeholder="https://api.example.com" onChange={(event) => setBaseUrl(event.target.value)} />
            </Field>
            <Field label="Source name" tooltip="Optional label recorded with the imported requests.">
              <Input value={sourceName} placeholder={file?.name || 'API documentation'} onChange={(event) => setSourceName(event.target.value)} />
            </Field>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {preview.base_url_required ? (
              <div className="grid gap-2 rounded-md border border-warn/40 bg-warn-soft p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <Field label="API base URL" hint="Required: the paths in this source are relative. Example: https://api.example.com">
                  <Input type="url" value={baseUrl} placeholder="https://api.example.com" onChange={(event) => setBaseUrl(event.target.value)} />
                </Field>
                <Button small icon="refresh" disabled={busy || !baseUrl.trim()} onClick={() => void runPreview()}>
                  Apply and preview again
                </Button>
              </div>
            ) : null}
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <Field label="Save into collection">
                <Select value={destination} aria-label="Destination collection" onChange={(event) => setDestination(event.target.value)}>
                  <option value="">Choose a collection</option>
                  {collections.map((collection) => <option key={collection.id} value={collection.id}>{collection.name}</option>)}
                </Select>
              </Field>
              <Button icon="plus" onClick={() => setCreating(true)}>New collection</Button>
            </div>
            <div className="flex items-center gap-2 text-caption text-text-mute">
              <label className="inline-flex items-center gap-1.5 font-semibold text-text-dim">
                <Checkbox
                  checked={allChecked}
                  aria-label="Select all endpoints"
                  onChange={(event) => setSelected(event.target.checked ? new Set(preview.endpoints.map(endpointKey)) : new Set())}
                />
                All
              </label>
              <Badge tone="neutral">{preview.source_format}</Badge>
              <span>{String(preview.endpoints.length)} endpoints found</span>
            </div>
            <div className="aa-scroll max-h-[48vh] overflow-auto rounded-md border border-line">
              {preview.endpoints.map((endpoint, index) => {
                const id = endpointKey(endpoint, index);
                return (
                  <label key={id} className="flex cursor-pointer items-center gap-2 border-b border-line-soft px-3 py-1.5 last:border-0 hover:bg-hover">
                    <Checkbox
                      checked={selected.has(id)}
                      aria-label={'Import ' + String(endpoint.name || endpoint.url || 'endpoint')}
                      onChange={(event) => toggle(id, event.target.checked)}
                    />
                    <MethodBadge method={String(endpoint.method || 'GET')} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body-sm font-semibold text-text">{String(endpoint.name || 'Untitled request')}</span>
                      <span className="block truncate font-mono text-micro text-text-mute">{String(endpoint.url || '')}</span>
                    </span>
                    <span className="hidden max-w-[15rem] truncate text-micro text-text-mute md:block">{String(endpoint.description || '')}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </Modal>

      <NameDialog
        open={creating}
        title="New collection"
        description="The imported requests are saved into it."
        label="Collection name"
        placeholder="e.g. Orders API"
        confirmLabel="Create collection"
        onClose={() => setCreating(false)}
        onSubmit={async (name) => {
          const created = await onCreateCollection(name);
          setDestination(created.id);
          setCreating(false);
        }}
      />
    </>
  );
}
