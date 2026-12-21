'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';

import PageShell, { PageHeader } from '@/components/layout/PageShell';
import LoadingModal, { TaskProgressStatus } from '@/components/layout/LoadingModal';
import AssertionsEditor, { countEnabled, emptyAssertions, flattenAssertions } from '@/components/ui/AssertionsEditor';
import {
  Badge, Button, Card, Checkbox, EmptyState, Field, IconButton, Input, Menu, MethodBadge, Modal,
  Notice, Select, StatusPill, Tabs, Textarea, cx,
} from '@/components/ui/primitives';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import Icon from '@/components/ui/Icon';
import ResponseTree, { beautifyXml } from '@/components/ui/ResponseTree';
import VariableInput, { VariableTextarea } from '@/components/ui/VariableInput';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { ApiError, LLM_TIMEOUT_MS, api, apiDownload } from '@/lib/api';
import { buildCurlCommand } from '@/lib/curl';
import {
  evaluateClientAssertions, resolveProjectVariables, sendBrowserRequest,
} from '@/lib/http-client';
import { interpolateValue } from '@/lib/http-client';
import { formatBytes, formatCount, formatLatency, formatTimestamp, isJsonPayload, prettyPayload, truncate } from '@/lib/format';
import type {
  ApiRequest, Assertions, Collection, CollectionAuth, CollectionFolder, EndpointResponse, HttpMethod, HttpResult,
  ParsedCurl, Project, ProjectEnvironment, RequestAuth, RequestBodyField, RequestBodyType, SavedRequest, ValueRow, VariableType,
} from '@/types/api';

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const BODY_TYPES: Array<{ value: RequestBodyType; label: string }> = [
  { value: 'json', label: 'JSON' }, { value: 'text', label: 'Text' }, { value: 'xml', label: 'XML' },
  { value: 'urlencoded', label: 'x-www-form-urlencoded' }, { value: 'multipart', label: 'form-data' },
];

/** One editable key/value row. */
interface Row {
  key: string;
  value: string;
  type?: VariableType;
  description: string;
  enabled: boolean;
}

/** One request editor tab. */
interface Draft {
  tabId: string;
  savedId?: string;
  collectionId?: string;
  folderId?: string | null;
  name: string;
  method: HttpMethod;
  url: string;
  headers: Row[];
  query: Row[];
  body: string;
  includeBody: boolean;
  bodyType: RequestBodyType;
  bodyFields: RequestBodyField[];
  bodyFiles: Record<string, File>;
  authType: RequestAuth['mode'];
  token: string;
  username: string;
  password: string;
  apiKeyHeader: string;
  apiKey: string;
  assertions: Assertions;
  response?: HttpResult;
  baseline: string;
  dirty: boolean;
  busy: boolean;
}

/** One response-field to request-field dependency found in an imported contract. */
interface ContractDependency {
  from: string;
  to: string;
  cyclic?: boolean;
  evidence: Array<{ response_field?: string; request_field?: string; field_name?: string }>;
}

/** One executable multi-request path from a contract dependency graph. */
interface ContractFlowCandidate {
  id: string;
  endpoint_ids: string[];
  dependency_count: number;
  dependencies: ContractDependency[];
}

/** Saved request deletion context used by the shared confirmation dialog. */
interface DeleteTarget {
  kind: 'collection' | 'folder' | 'endpoint';
  id: string;
  collectionId: string;
  name: string;
  requestIds: string[];
}

/** Dependency graph response returned for one imported contract. */
interface ContractDiscovery {
  dependencies: ContractDependency[];
  candidate_flows: ContractFlowCandidate[];
}

/** Create a unique identifier for drafts, rows, and assertions. */
function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return Math.random().toString(36).slice(2);
}

/** Build a blank key/value row. */
function blankRow(): Row {
  return { key: '', value: '', description: '', enabled: true };
}

/** Convert saved header or query rows into editor rows. */
function toRows(source: ValueRow[] | Record<string, unknown> | undefined): Row[] {
  if (!source) return [blankRow()];
  if (Array.isArray(source)) {
    const rows = source.map((item) => ({
      key: String(item.key ?? ''),
      value: String(item.value ?? ''),
      type: item.type,
      description: String(item.description ?? ''),
      enabled: item.enabled !== false,
    }));
    return rows.length ? rows : [blankRow()];
  }
  const rows = Object.entries(source).map(([key, value]) => ({
    key: key,
    value: String(value ?? ''),
    description: '',
    enabled: true,
  }));
  return rows.length ? rows : [blankRow()];
}

/** Render a stored body as editable text without losing its formatting. */
function bodyText(body: unknown): string {
  if (body === null || body === undefined) return '';
  if (typeof body === 'string') return body;
  try {
    return JSON.stringify(body, null, 2);
  } catch {
    return String(body);
  }
}

/** Normalise assertions read from storage into the repeatable editor shape. */
function normalizeAssertions(source: Assertions | undefined): Assertions {
  const base = emptyAssertions();
  if (!source) return base;
  (Object.keys(base) as Array<keyof Assertions>).forEach((type) => {
    const group = source[type];
    if (!Array.isArray(group)) return;
    base[type] = group.map((item) => ({
      ...item,
      id: item.id || newId(),
      enabled: item.enabled !== false,
    }));
  });
  return base;
}

/**
 * Reduce the editable draft to the values that define the request.
 *
 * Comparing meaning rather than representation is what lets a saved request
 * reopen as clean while a real edit marks the tab as unsaved.
 */
function signatureOf(draft: Draft): string {
  return JSON.stringify({
    method: draft.method,
    url: draft.url.trim(),
    headers: draft.headers.map((row) => [row.key.trim(), row.key ? row.value : '', row.enabled]),
    query: draft.query.map((row) => [row.key.trim(), row.key ? row.value : '', row.enabled]),
    body: draft.includeBody ? draft.body.trim() : '',
    bodyType: draft.bodyType,
    bodyFields: draft.bodyFields.map((field) => [field.id, field.key, field.value, field.enabled, field.kind, field.description]),
    authType: draft.authType,
    token: draft.token,
    username: draft.username,
    password: draft.password,
    apiKeyHeader: draft.apiKeyHeader,
    apiKey: draft.apiKey,
    assertions: draft.assertions,
  });
}

/** Return enabled rows as a plain mapping. */
function rowsToObject(rows: Row[]): Record<string, string> {
  const result: Record<string, string> = {};
  rows.forEach((row) => {
    const key = row.key.trim();
    if (key && row.enabled && !(key in result)) result[key] = row.value;
  });
  return result;
}

function emptyBodyField(kind: RequestBodyField['kind'] = 'text'): RequestBodyField {
  return { id: newId(), key: '', value: '', enabled: true, kind };
}

function multipartEnvelope(request: unknown, files: Record<string, File>): FormData {
  const form = new FormData();
  form.append('request', JSON.stringify(request));
  for (const [fieldId, file] of Object.entries(files)) form.append('upload_' + fieldId, file, file.name);
  return form;
}

/** Return the authorization header implied by the auth fields, if any. */
function authHeader(config: Pick<Draft, 'authType' | 'token' | 'username' | 'password' | 'apiKeyHeader' | 'apiKey'>): [string, string] | null {
  if (config.authType === 'bearer' && config.token.trim()) {
    return ['Authorization', 'Bearer ' + config.token.trim()];
  }
  if (config.authType === 'basic' && (config.username || config.password)) {
    try {
      return ['Authorization', 'Basic ' + btoa(config.username + ':' + config.password)];
    } catch {
      return null;
    }
  }
  if (config.authType === 'apiKey' && config.apiKey) {
    return [config.apiKeyHeader.trim() || 'X-API-Key', config.apiKey];
  }
  return null;
}

/** Resolve request or inherited collection auth immediately before sending. */
function effectiveAuthHeader(
  draft: Draft,
  collectionAuth: CollectionAuth | undefined,
  project?: Project | null,
): [string, string] | null {
  const inherited = draft.authType === 'inherit';
  const source = inherited ? collectionAuth : draft;
  const mode = inherited ? collectionAuth?.mode : draft.authType;
  if (!source || !mode || mode === 'none' || mode === 'inherit') return null;
  const variables = resolveProjectVariables(project, draft.collectionId);
  const resolve = (value: unknown, fallback = '') => String(interpolateValue(String(value ?? fallback), variables));
  return authHeader({
    authType: mode,
    token: resolve(source.token),
    username: resolve(source.username),
    password: resolve(source.password),
    apiKeyHeader: resolve(source.apiKeyHeader, 'X-API-Key'),
    apiKey: resolve(source.apiKey),
  });
}

/** Build the JSON payload the backend proxy should send. */
function buildRequest(draft: Draft, project?: Project | null): ApiRequest {
  const headers = rowsToObject(draft.headers);
  const collection = draft.collectionId
    ? (project?.collections || []).find((item) => item.id === draft.collectionId)
    : undefined;
  const auth = effectiveAuthHeader(draft, collection?.auth, project);
  if (auth) {
    const existing = Object.keys(headers).find((name) => name.toLowerCase() === auth[0].toLowerCase());
    if (!existing) headers[auth[0]] = auth[1];
  }
  let body: unknown;
  if (draft.includeBody && draft.body.trim()) {
    body = draft.body;
    if (draft.bodyType === 'json') {
      const variables = resolveProjectVariables(project, draft.collectionId);
      const resolvedBody = interpolateValue(draft.body, variables);
      try {
        body = typeof resolvedBody === 'string' ? JSON.parse(resolvedBody) : resolvedBody;
      } catch {
        body = resolvedBody;
      }
    }
  }
  return {
    method: draft.method,
    url: draft.url.trim(),
    headers,
    query_params: rowsToObject(draft.query),
    body: (body ?? null) as ApiRequest['body'],
    body_type: draft.includeBody ? draft.bodyType : undefined,
    body_fields: draft.includeBody ? draft.bodyFields : [],
    timeout_seconds: 120,
    ...(project?.id ? { project_id: project.id } : {}),
    ...(draft.collectionId ? { collection_id: draft.collectionId } : {}),
  };
}

/** Create a draft from a saved request, or a blank one for a new request. */
function newDraft(saved?: SavedRequest, collectionId?: string): Draft {
  const draft: Draft = {
    tabId: newId(),
    savedId: saved?.id,
    collectionId: saved?.collection_id || collectionId,
    folderId: saved?.folder_id ?? null,
    name: saved?.name || 'New request',
    method: (saved?.method || 'GET') as HttpMethod,
    url: saved?.url || '',
    headers: toRows(saved?.headers),
    query: toRows(saved?.query_params),
    body: bodyText(saved?.body),
    includeBody: saved
      ? saved.include_body !== false && (saved.body != null || Boolean(saved.body_fields?.length))
      : false,
    bodyType: saved?.body_type || 'json',
    bodyFields: Array.isArray(saved?.body_fields) ? saved.body_fields.map((field) => ({ ...field, id: field.id || newId() })) : [],
    bodyFiles: {},
    authType: saved ? ((saved.auth?.mode || 'none') as Draft['authType']) : 'inherit',
    token: String(saved?.auth?.token || ''),
    username: String(saved?.auth?.username || ''),
    password: String(saved?.auth?.password || ''),
    apiKeyHeader: String(saved?.auth?.apiKeyHeader || 'X-API-Key'),
    apiKey: String(saved?.auth?.apiKey || ''),
    assertions: normalizeAssertions(saved?.assertions),
    response: undefined,
    baseline: '',
    dirty: false,
    busy: false,
  };
  return { ...draft, baseline: signatureOf(draft), dirty: false };
}

/** Render editable key/value rows with per-row enable toggles. */
function RowEditor({
  rows,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
  project,
  collectionId,
  onSaved,
  onSubmit,
  showDescription = false,
}: {
  rows: Row[];
  onChange: (next: Row[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
  project?: Project | null;
  collectionId?: string;
  onSaved?: (scope: 'environment' | 'collection', scopeId: string, variables: ValueRow[]) => Promise<void> | void;
  onSubmit?: () => void;
  showDescription?: boolean;
}) {
  const patch = (index: number, next: Partial<Row>) => {
    onChange(rows.map((row, position) => (position === index ? { ...row, ...next } : row)));
  };

  return (
    <div className="flex flex-col gap-1.5">
      {rows.map((row, index) => (
        <div
          key={String(index)}
          className={cx(
            'grid items-center gap-1.5',
            showDescription
              ? 'grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]'
              : 'grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_auto]',
          )}
        >
          <Checkbox
            checked={row.enabled}
            aria-label={'Enable row ' + String(index + 1)}
            onChange={(event) => patch(index, { enabled: event.target.checked })}
          />
          {project && onSaved ? (
            <VariableInput
              value={row.key}
              heightClass="h-8"
              placeholder={keyPlaceholder}
              aria-label={'Key ' + String(index + 1)}
              title={keyPlaceholder === 'Header' ? 'HTTP header name, for example Accept or Authorization.' : 'Query parameter name added to the request URL.'}
              project={project}
              collectionId={collectionId}
              onSaved={onSaved}
              onSubmit={onSubmit}
              onChange={(key) => patch(index, { key })}
            />
          ) : (
            <Input
              value={row.key}
              placeholder={keyPlaceholder}
              aria-label={'Key ' + String(index + 1)}
              title={keyPlaceholder === 'Header' ? 'HTTP header name, for example Accept or Authorization.' : 'Query parameter name added to the request URL.'}
              className="h-8 font-mono"
              onChange={(event) => patch(index, { key: event.target.value })}
            />
          )}
          {project && onSaved ? (
            <VariableInput
              value={row.value}
              heightClass="h-8"
              placeholder={valuePlaceholder}
              aria-label={'Value ' + String(index + 1)}
              title="Value paired with this header or query parameter name."
              project={project}
              collectionId={collectionId}
              onSaved={onSaved}
              onSubmit={onSubmit}
              onChange={(value) => patch(index, { value })}
            />
          ) : (
            <Input
              value={row.value}
              placeholder={valuePlaceholder}
              aria-label={'Value ' + String(index + 1)}
              title="Value paired with this header or query parameter name."
              className="h-8 font-mono"
              onChange={(event) => patch(index, { value: event.target.value })}
            />
          )}
          {showDescription ? (
            <Input
              value={row.description}
              placeholder="Remark"
              aria-label={'Remark ' + String(index + 1)}
              title="Optional note describing this header or query parameter."
              className="h-8 min-w-0 font-mono"
              onChange={(event) => patch(index, { description: event.target.value })}
            />
          ) : null}
          <IconButton
            icon="trash"
            label={'Remove row ' + String(index + 1)}
            onClick={() => onChange(rows.filter((_, position) => position !== index))}
          />
        </div>
      ))}
      <Button small icon="plus" className="self-start" onClick={() => onChange([...rows, blankRow()])}>
        Add row
      </Button>
    </div>
  );
}

/** Render one draggable tab in the request tab strip. */
function DraftTab({
  draft,
  active,
  onSelect,
  onClose,
  onDragStart,
  onDropOnTab,
}: {
  draft: Draft;
  active: boolean;
  onSelect: () => void;
  onClose: () => void;
  onDragStart: () => void;
  onDropOnTab: () => void;
}) {
  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDropOnTab}
      className={cx(
        'flex shrink-0 cursor-grab items-center gap-1 border-b-2 px-1 active:cursor-grabbing',
        active ? 'border-accent bg-panel' : 'border-transparent hover:bg-hover',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? 'page' : undefined}
        className="inline-flex h-9 max-w-[13rem] items-center gap-1.5 px-1.5"
        title={draft.name || 'Untitled request'}
      >
        <MethodBadge method={draft.method} />
        <span className="truncate text-[11.5px] font-semibold text-text">{draft.name || 'Untitled'}</span>
        {draft.dirty ? <span className="text-accent" title="Unsaved changes">*</span> : null}
      </button>
      <IconButton icon="close" label={'Close ' + (draft.name || 'request')} onClick={onClose} />
    </div>
  );
}

/** Render the response inspector for one request. */
function ResponsePanel({
  result,
  savedResponses,
  onSaveResponse,
  onSelectSavedResponse,
  onDeleteSavedResponse,
}: {
  result?: HttpResult;
  savedResponses?: EndpointResponse[];
  onSaveResponse?: () => void;
  onSelectSavedResponse?: (resp: EndpointResponse) => void;
  onDeleteSavedResponse?: (respId: string) => void;
}) {
  const [tab, setTab] = useState('body');
  const [view, setView] = useState<'pretty' | 'raw'>('pretty');
  const [expandSignal, setExpandSignal] = useState(0);
  const [collapseSignal, setCollapseSignal] = useState(0);

  if (!result) {
    return (
      <div className="flex flex-col gap-2">
        <Card tone="quiet" className="flex min-h-[9rem] items-center justify-center p-4">
          <p className="text-[11.5px] text-text-mute">Send the request to inspect the response.</p>
        </Card>
        {savedResponses && savedResponses.length > 0 ? (
          <div className="rounded-md border border-line-soft bg-panel-alt p-2">
            <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-text-mute">
              Saved responses ({savedResponses.length})
            </p>
            <div className="flex flex-wrap gap-1.5">
              {savedResponses.map((resp) => (
                <div key={resp.id} className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2 py-1 text-[11px]">
                  <button type="button" className="font-medium text-text hover:text-accent" onClick={() => onSelectSavedResponse?.(resp)}>
                    {resp.name} ({resp.status_code})
                  </button>
                  <button type="button" className="text-text-mute hover:text-bad" aria-label={`Delete ${resp.name}`} onClick={() => onDeleteSavedResponse?.(resp.id)}>
                    ×
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  const text = typeof result.body === 'string' ? result.body : prettyPayload(result.body);
  const json = isJsonPayload(text);
  const beautifiedXml = !json ? beautifyXml(text) : null;
  const rawBeautified = json ? prettyPayload(text) : (beautifiedXml ?? text);
  const copyResponseBody = async () => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Response body copied.', 'success');
    } catch {
      showToast('Could not copy the response body.', 'error');
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusPill status={result.status} />
        <Badge tone="neutral">{formatLatency(result.elapsed_ms)}</Badge>
        <Badge tone="neutral">{formatBytes(text)}</Badge>
        {result.assertion_results ? (
          <Badge tone={result.assertions_passed ? 'ok' : 'bad'}>
            {String(result.assertion_results.filter((item) => item.passed).length)}
            {' / '}
            {String(result.assertion_results.length)} checks
          </Badge>
        ) : null}
        {onSaveResponse ? <Button small icon="save" className="ml-auto" onClick={onSaveResponse}>Save response</Button> : null}
      </div>

      {savedResponses && savedResponses.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-line-soft bg-panel-alt px-2 py-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-text-mute">Saved:</span>
          {savedResponses.map((resp) => (
            <div key={resp.id} className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2 py-0.5 text-[11px]">
              <button
                type="button"
                className="font-medium text-text hover:text-accent"
                title={formatTimestamp(resp.created_at)}
                onClick={() => onSelectSavedResponse?.(resp)}
              >
                {resp.name} ({resp.status_code})
              </button>
              <button
                type="button"
                className="text-text-mute hover:text-bad"
                aria-label={`Delete ${resp.name}`}
                onClick={() => onDeleteSavedResponse?.(resp.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'body', label: 'Body' },
          { id: 'headers', label: 'Headers', badge: Object.keys(result.headers || {}).length },
        ]}
      />

      {tab === 'body' ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button small tone={view === 'pretty' ? 'secondary' : 'ghost'} onClick={() => setView('pretty')}>
              Pretty
            </Button>
            <Button small tone={view === 'raw' ? 'secondary' : 'ghost'} onClick={() => setView('raw')}>
              Raw
            </Button>
            {view === 'pretty' && (json || beautifiedXml) ? (
              <span className="ml-1.5 flex items-center gap-1 border-l border-line pl-2">
                <Button small onClick={() => setExpandSignal((n) => n + 1)}>Expand all</Button>
                <Button small onClick={() => setCollapseSignal((n) => n + 1)}>Collapse all</Button>
              </span>
            ) : null}
            <IconButton
              icon="copy"
              label="Copy response body"
              className="ml-auto"
              onClick={() => void copyResponseBody()}
            />
          </div>
          {view === 'pretty' ? (
            <ResponseTree
              text={text}
              expandAllSignal={expandSignal}
              collapseAllSignal={collapseSignal}
            />
          ) : (
            <pre className="aa-scroll aa-wrap-anywhere max-h-[24rem] overflow-auto rounded-md border border-code-border bg-code-bg p-3 font-mono text-[11.5px] leading-relaxed text-text">
              {rawBeautified || '(empty response body)'}
            </pre>
          )}
        </div>
      ) : null}

      {tab === 'headers' ? (
        <div className="aa-scroll max-h-[24rem] overflow-auto rounded-md border border-line">
          <table className="w-full border-collapse text-[11.5px]">
            <tbody>
              {Object.entries(result.headers || {}).map(([key, value]) => (
                <tr key={key} className="border-b border-line-soft last:border-0">
                  <td className="w-1/3 px-2 py-1 align-top font-mono font-semibold text-text-dim">{key}</td>
                  <td className="aa-wrap-anywhere px-2 py-1 align-top font-mono text-text">{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {result.assertion_results?.length ? (
        <div className="flex flex-col gap-1 rounded-md border border-line bg-panel-alt p-2">
          <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-text-mute">Checks</p>
          {result.assertion_results.map((item, index) => (
            <div key={index} className="flex items-start gap-2 text-[11.5px]">
              <Badge tone={item.passed ? 'ok' : 'bad'}>{item.passed ? 'Pass' : 'Fail'}</Badge>
              <span className="min-w-0 text-text-dim">{item.detail}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Trigger a browser download for a blob fetched from the API. */
function downloadBlob(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

/**
 * Render the API workspace: collections on the right, request editor in the
 * centre, and the live response underneath.
 *
 * @returns API workspace page element.
 */
export default function ApiWorkspacePage() {
  const router = useRouter();
  const {
    project, isLoading, isLoadingProject, refreshProject, refreshProjects,
    applyGenerationEligibility, applyProjectVariableUpdate, applyCollectionAuthUpdate,
  } = useProject();
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [methodFilter, setMethodFilter] = useState('All');
  const [collapsedCollections, setCollapsedCollections] = useState<Record<string, boolean>>({});
  const [tab, setTab] = useState('params');
  const [busy, setBusy] = useState(false);
  const [longTaskLabel, setLongTaskLabel] = useState<string | null>(null);
  const [progressVisible, setProgressVisible] = useState(false);
  const [flash, setFlash] = useState<{ tone: 'ok' | 'bad' | 'info'; text: string } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [confirmProject, setConfirmProject] = useState(false);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importPreview, setImportPreview] = useState<{
    source_id: string;
    source_format: string;
    endpoints: Array<Record<string, unknown>>;
    base_url_required: boolean;
  } | null>(null);
  const [importSourceType, setImportSourceType] = useState<'file' | 'text' | 'url'>('file');
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importContent, setImportContent] = useState('');
  const [importSourceName, setImportSourceName] = useState('');
  const [importFormatHint, setImportFormatHint] = useState<'auto' | 'openapi' | 'postman' | 'text'>('auto');
  const [importBaseUrl, setImportBaseUrl] = useState('');
  const [importSelected, setImportSelected] = useState<Set<string>>(new Set());
  const [importDestinationCollection, setImportDestinationCollection] = useState<string>('');
  const [newImportCollection, setNewImportCollection] = useState('');
  const [creatingImportCollection, setCreatingImportCollection] = useState(false);
  const [dependencyOpen, setDependencyOpen] = useState(false);
  const [dependencySourceId, setDependencySourceId] = useState('');
  const [dependencyResult, setDependencyResult] = useState<ContractDiscovery | null>(null);
  const [dependencySelected, setDependencySelected] = useState<Set<string>>(new Set());
  const [dependencyRequirements, setDependencyRequirements] = useState('');
  const [dependencyBusy, setDependencyBusy] = useState(false);
  const [newName, setNewName] = useState('');

  // Automatically clear transient API Workspace feedback after three seconds.
  useEffect(() => {
    if (!flash) return undefined;
    const timeout = window.setTimeout(() => setFlash(null), 3000);
    return () => window.clearTimeout(timeout);
  }, [flash]);

  const active = drafts.find((item) => item.tabId === activeId) || drafts[0] || null;

  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragEndpoint, setDragEndpoint] = useState<{ id: string; collectionId: string } | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [envModalOpen, setEnvModalOpen] = useState(false);
  const [envDraftName, setEnvDraftName] = useState('');
  const [envEditing, setEnvEditing] = useState<ProjectEnvironment | null>(null);
  const [envRows, setEnvRows] = useState<Row[]>([blankRow()]);
  const [colVarsModal, setColVarsModal] = useState<{ id: string; name: string } | null>(null);
  const [colVarsRows, setColVarsRows] = useState<Row[]>([blankRow()]);
  const [colAuthModal, setColAuthModal] = useState<{ id: string; name: string } | null>(null);
  const [colAuthDraft, setColAuthDraft] = useState<CollectionAuth>({ mode: 'none' });
  const [folderModal, setFolderModal] = useState<{ collectionId: string; folder?: CollectionFolder } | null>(null);
  const [folderNameInput, setFolderNameInput] = useState('');
  const [saveRespOpen, setSaveRespOpen] = useState(false);
  const [saveRespName, setSaveRespName] = useState('');
  const [promptSaveFirstOpen, setPromptSaveFirstOpen] = useState(false);
  const [savedResponses, setSavedResponses] = useState<EndpointResponse[]>([]);
  const [sendMode, setSendMode] = useState<'direct' | 'proxy'>('direct');

  useEffect(() => {
    if (!project?.id || !active?.savedId) {
      setSavedResponses([]);
      return;
    }
    api.get<EndpointResponse[]>(
      `/api/v1/projects/${project.id}/endpoints/${active.savedId}/responses`,
    ).then((rows) => setSavedResponses(Array.isArray(rows) ? rows : []))
      .catch(() => setSavedResponses([]));
  }, [project?.id, active?.savedId]);

  /** Report an error without throwing away the editor state. */
  const fail = (reason: unknown) => {
    const message = reason instanceof ApiError
      ? reason.message
      : reason instanceof Error ? reason.message : 'Request failed';
    setFlash({ tone: 'bad', text: message });
  };

  /** Apply a patch to the active draft and recompute its dirty flag. */
  const update = (patch: Partial<Draft>) => {
    if (!active) return;
    setDrafts((prev) => prev.map((item) => {
      if (item.tabId !== active.tabId) return item;
      const next = { ...item, ...patch };
      return { ...next, dirty: signatureOf(next) !== next.baseline };
    }));
  };

  /** Apply the fields returned by the backend cURL parser to one editor tab. */
  const applyParsedCurl = (tabId: string, parsed: ParsedCurl) => {
    setDrafts((prev) => prev.map((item) => {
      if (item.tabId !== tabId) return item;
      const next: Draft = {
        ...item,
        method: (parsed.method || 'GET').toUpperCase() as HttpMethod,
        url: parsed.url || item.url,
        headers: toRows(parsed.headers),
        query: toRows(parsed.query_params),
        body: bodyText(parsed.body),
        includeBody: parsed.body != null || Boolean(parsed.body_fields?.length),
        bodyType: parsed.body_type || 'json',
        bodyFields: parsed.body_fields || [],
        bodyFiles: {},
        response: undefined,
      };
      return { ...next, dirty: signatureOf(next) !== item.baseline };
    }));
    setFlash({ tone: 'ok', text: 'cURL parsed into the editor.' });
  };

  /** Send the original clipboard text so single-line inputs cannot flatten cURL continuations. */
  const parseCurlCommand = (tabId: string, text: string) => {
    api.post<ParsedCurl>('/api/v1/curl/parse', { curl: text }).then(
      (parsed) => applyParsedCurl(tabId, parsed),
      (reason: unknown) => fail(reason),
    );
  };

  // Parse a pasted cURL command after a quiet period. The backend owns parsing.
  useEffect(() => {
    const text = active?.url ?? '';
    const tabId = active?.tabId;
    if (!tabId || !/^\s*curl(\.exe)?\s/i.test(text)) return undefined;

    const handle = window.setTimeout(() => {
      parseCurlCommand(tabId, text);
    }, 3000);

    return () => window.clearTimeout(handle);
  }, [active?.tabId, active?.url]);

  const createDraft = (collectionId?: string) => {
    const draft = newDraft(undefined, collectionId ?? project?.collections?.[0]?.id);
    setDrafts((prev) => [...prev, draft]);
    setActiveId(draft.tabId);
  };

  const openSaved = (saved: SavedRequest) => {
    const existing = drafts.find((item) => item.savedId === saved.id);
    if (existing) {
      setActiveId(existing.tabId);
      return;
    }
    const draft = newDraft(saved);
    setDrafts((prev) => [...prev, draft]);
    setActiveId(draft.tabId);
  };

  const closeDraft = (tabId: string) => {
    setDrafts((prev) => {
      const remaining = prev.filter((item) => item.tabId !== tabId);
      if (tabId === activeId) setActiveId(remaining[0]?.tabId ?? null);
      return remaining;
    });
  };

  /** Send the active draft directly via browser fetch(), falling back to backend proxy on CORS blocks. */
  const send = async () => {
    if (!active) return;
    update({ busy: true });
    const reqPayload = buildRequest(active, project);
    const proxyPayload = active.bodyType === 'multipart'
      ? multipartEnvelope(reqPayload, active.bodyFiles)
      : reqPayload;
    try {
      let result: HttpResult;
      if (sendMode === 'direct') {
        try {
          const vars = resolveProjectVariables(project, active.collectionId);
          result = await sendBrowserRequest(reqPayload, vars, 60_000, active.bodyFiles);
        } catch (err) {
          if (err instanceof TypeError) {
            result = await api.post<HttpResult>(active.bodyType === 'multipart' ? '/api/v1/http/send/multipart' : '/api/v1/http/send', proxyPayload, { timeoutMs: LLM_TIMEOUT_MS });
            showToast('Direct browser fetch was blocked by CORS; used backend proxy.', 'success');
          } else {
            throw err;
          }
        }
      } else {
        result = await api.post<HttpResult>(active.bodyType === 'multipart' ? '/api/v1/http/send/multipart' : '/api/v1/http/send', proxyPayload, { timeoutMs: LLM_TIMEOUT_MS });
      }
      update({ response: result, busy: false, bodyFiles: {} });
      setFlash({ tone: result.status < 400 ? 'ok' : 'bad', text: 'Response ' + String(result.status) + ' in ' + formatLatency(result.elapsed_ms) });
    } catch (reason) {
      update({ busy: false, bodyFiles: {} });
      fail(reason);
    }
  };

  /** Send the request and evaluate the enabled assertions on the fresh response. */
  const runAssertions = async () => {
    if (!active) return;
    const checks = flattenAssertions(active.assertions);
    if (checks.length === 0) {
      setFlash({ tone: 'info', text: 'Nothing to evaluate; enable at least one assertion.' });
      return;
    }
    update({ busy: true });
    const reqPayload = buildRequest(active, project);
    try {
      let result: HttpResult;
      if (sendMode === 'direct') {
        try {
          const vars = resolveProjectVariables(project, active.collectionId);
          const rawResult = await sendBrowserRequest(reqPayload, vars, 60_000, active.bodyFiles);
          result = evaluateClientAssertions(rawResult, checks);
        } catch (err) {
          if (err instanceof TypeError) {
            const assertionPayload = { request: reqPayload, assertions: checks };
            result = await api.post<HttpResult>(
              active.bodyType === 'multipart' ? '/api/v1/http/execute-assertions/multipart' : '/api/v1/http/execute-assertions',
              active.bodyType === 'multipart' ? multipartEnvelope(assertionPayload, active.bodyFiles) : assertionPayload,
              { timeoutMs: LLM_TIMEOUT_MS },
            );
            showToast('Direct browser fetch was blocked by CORS; used backend proxy.', 'success');
          } else {
            throw err;
          }
        }
      } else {
        const assertionPayload = { request: reqPayload, assertions: checks };
        result = await api.post<HttpResult>(
          active.bodyType === 'multipart' ? '/api/v1/http/execute-assertions/multipart' : '/api/v1/http/execute-assertions',
          active.bodyType === 'multipart' ? multipartEnvelope(assertionPayload, active.bodyFiles) : assertionPayload,
          { timeoutMs: LLM_TIMEOUT_MS },
        );
      }
      update({ response: result, busy: false, bodyFiles: {} });
      const passed = result.assertion_results?.filter((item) => item.passed).length ?? 0;
      setFlash({ tone: result.assertions_passed ? 'ok' : 'bad', text: String(passed) + ' of ' + String(checks.length) + ' checks passed.' });
    } catch (reason) {
      update({ busy: false, bodyFiles: {} });
      fail(reason);
    }
  };

  /** Persist the active draft to its collection and rebase the dirty flag. */
  const saveDraft = async () => {
    if (!active || !project) return;
    if (!active.collectionId) {
      setFlash({ tone: 'bad', text: 'Choose a collection header before saving.' });
      return;
    }
    let body: unknown = null;
    if (active.includeBody && active.body.trim()) {
      body = active.body;
      if (active.bodyType === 'json') {
        try {
          body = JSON.parse(active.body);
        } catch {
          body = active.body;
        }
      }
    }
    const payload = {
      id: active.savedId,
      name: active.name.trim() || 'Untitled request',
      method: active.method,
      url: active.url.trim(),
      headers: active.headers.filter((row) => row.key.trim()),
      query_params: active.query.filter((row) => row.key.trim()),
      body,
      body_type: active.bodyType,
      body_fields: active.bodyFields,
      include_body: active.includeBody,
      auth: {
        mode: active.authType,
        token: active.token,
        username: active.username,
        password: active.password,
        apiKeyHeader: active.apiKeyHeader,
        apiKey: active.apiKey,
      },
      assertions: active.assertions,
      folder_id: active.folderId ?? null,
    };
    setBusy(true);
    try {
      const base = '/api/v1/projects/' + project.id + '/collections/' + active.collectionId + '/requests';
      const saved = active.savedId
        ? await api.put<SavedRequest>(base + '/' + active.savedId, payload)
        : await api.post<SavedRequest>(base, payload);
      setDrafts((prev) => prev.map((item) => {
        if (item.tabId !== active.tabId) return item;
        const refreshed = newDraft(saved);
        return { ...refreshed, tabId: item.tabId, response: item.response };
      }));
      await refreshProject();
      setFlash({ tone: 'ok', text: 'Saved "' + saved.name + '".' });
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Reorder request tabs horizontally via drag-and-drop. */
  const reorderTabs = (sourceTabId: string, targetTabId: string) => {
    if (!sourceTabId || sourceTabId === targetTabId) return;
    setDrafts((prev) => {
      const from = prev.findIndex((item) => item.tabId === sourceTabId);
      const to = prev.findIndex((item) => item.tabId === targetTabId);
      if (from < 0 || to < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  /** Copy a draft or saved request as a cURL command. */
  const copyAsCurl = async (source: { method: string; url: string; headers?: ValueRow[] | Record<string, unknown>; query_params?: ValueRow[] | Record<string, unknown>; body?: unknown; body_type?: RequestBodyType; body_fields?: RequestBodyField[]; include_body?: boolean }, collectionId?: string) => {
    try {
      const variables = resolveProjectVariables(project, collectionId);
      const resolved = interpolateValue(source, variables);
      const cmd = buildCurlCommand(resolved);
      await navigator.clipboard.writeText(cmd);
      showToast('Copied as cURL.', 'success');
    } catch {
      showToast('Could not copy to clipboard.', 'error');
    }
  };

  /** Move an endpoint to a folder or back to collection root (folderId = null). */
  const moveEndpointToFolder = async (endpointId: string, collectionId: string, folderId: string | null) => {
    if (!project) return;
    try {
      await api.put(
        `/api/v1/projects/${project.id}/collections/${collectionId}/endpoints/${endpointId}/move`,
        { folder_id: folderId },
      );
      setDrafts((prev) => prev.map((d) => (d.savedId === endpointId ? { ...d, folderId } : d)));
      await refreshProject();
      showToast(folderId ? 'Moved endpoint to folder.' : 'Moved endpoint to collection root.', 'success');
    } catch (reason) {
      fail(reason);
    }
  };

  const saveFolder = async () => {
    if (!project || !folderModal || !folderNameInput.trim()) return;
    setBusy(true);
    try {
      if (folderModal.folder) {
        await api.put(
          `/api/v1/projects/${project.id}/collections/${folderModal.collectionId}/folders/${folderModal.folder.id}`,
          { name: folderNameInput.trim() },
        );
      } else {
        await api.post(
          `/api/v1/projects/${project.id}/collections/${folderModal.collectionId}/folders`,
          { name: folderNameInput.trim() },
        );
      }
      setFolderModal(null);
      setFolderNameInput('');
      await refreshProject();
      showToast('Folder saved.', 'success');
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  const saveCollectionVars = async () => {
    if (!project || !colVarsModal) return;
    setBusy(true);
    try {
      const cleaned = colVarsRows.filter((r) => r.key.trim());
      await api.put(
        `/api/v1/projects/${project.id}/collections/${colVarsModal.id}/variables`,
        { variables: cleaned },
      );
      applyProjectVariableUpdate('collection', colVarsModal.id, cleaned);
      setColVarsModal(null);
      showToast('Collection variables saved.', 'success');
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  const saveCollectionAuth = async () => {
    if (!project || !colAuthModal) return;
    setBusy(true);
    try {
      const cleaned: CollectionAuth = {
        mode: colAuthDraft.mode,
        ...(colAuthDraft.token ? { token: colAuthDraft.token } : {}),
        ...(colAuthDraft.username ? { username: colAuthDraft.username } : {}),
        ...(colAuthDraft.password ? { password: colAuthDraft.password } : {}),
        ...(colAuthDraft.apiKeyHeader ? { apiKeyHeader: colAuthDraft.apiKeyHeader } : {}),
        ...(colAuthDraft.apiKey ? { apiKey: colAuthDraft.apiKey } : {}),
      };
      await api.put(
        `/api/v1/projects/${project.id}/collections/${colAuthModal.id}/auth`,
        { auth: cleaned },
      );
      applyCollectionAuthUpdate(colAuthModal.id, cleaned);
      setColAuthModal(null);
      showToast('Collection authentication saved.', 'success');
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  const activateEnvironment = async (envId: string) => {
    if (!project) return;
    try {
      await api.post(`/api/v1/projects/${project.id}/environments/${envId || 'none'}/activate`, {});
      await refreshProject();
    } catch (reason) {
      fail(reason);
    }
  };

  const saveEnvironment = async () => {
    if (!project || !envDraftName.trim()) return;
    setBusy(true);
    try {
      const cleaned = envRows.filter((r) => r.key.trim());
      if (envEditing) {
        await api.put(`/api/v1/projects/${project.id}/environments/${envEditing.id}`, {
          name: envDraftName.trim(),
          variables: cleaned,
        });
        applyProjectVariableUpdate('environment', envEditing.id, cleaned);
      } else {
        await api.post(`/api/v1/projects/${project.id}/environments`, {
          name: envDraftName.trim(),
          variables: cleaned,
        });
      }
      setEnvEditing(null);
      setEnvDraftName('');
      setEnvRows([blankRow()]);
      if (!envEditing) await refreshProject();
      showToast('Environment saved.', 'success');
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  const deleteEnvironment = async (envId: string) => {
    if (!project) return;
    try {
      await api.delete(`/api/v1/projects/${project.id}/environments/${envId}`);
      if (envEditing?.id === envId) {
        setEnvEditing(null);
        setEnvDraftName('');
        setEnvRows([blankRow()]);
      }
      await refreshProject();
      showToast('Environment deleted.', 'success');
    } catch (reason) {
      fail(reason);
    }
  };

  const handleSaveResponseClick = () => {
    if (!active?.response) return;
    if (!active.savedId) {
      setPromptSaveFirstOpen(true);
      return;
    }
    setSaveRespName(`Example (${active.response.status})`);
    setSaveRespOpen(true);
  };

  const confirmSaveResponse = async () => {
    if (!project || !active?.savedId || !active?.response) return;
    setBusy(true);
    try {
      const saved = await api.post<EndpointResponse>(
        `/api/v1/projects/${project.id}/endpoints/${active.savedId}/responses`,
        {
          name: saveRespName.trim() || `Response ${active.response.status}`,
          status_code: active.response.status,
          headers: active.response.headers || {},
          body: active.response.body ?? '',
          elapsed_ms: active.response.elapsed_ms || 0,
        },
      );
      setSavedResponses((prev) => [saved, ...prev]);
      setSaveRespOpen(false);
      showToast('Response saved.', 'success');
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  const deleteSavedResponse = async (respId: string) => {
    if (!project || !active?.savedId) return;
    try {
      await api.delete(`/api/v1/projects/${project.id}/endpoints/${active.savedId}/responses/${respId}`);
      setSavedResponses((prev) => prev.filter((r) => r.id !== respId));
      showToast('Saved response deleted.', 'success');
    } catch (reason) {
      fail(reason);
    }
  };

  /** Create a collection and open an editor tab that saves into it. */
  const createCollection = async (name: string) => {
    if (!project || !name.trim()) return;
    setBusy(true);
    try {
      const created = await api.post<{ id: string; name: string }>(
        '/api/v1/projects/' + project.id + '/collections',
        { name: name.trim() },
      );
      await refreshProject();
      const draft = newDraft(undefined, created.id);
      setDrafts((prev) => [...prev, draft]);
      setActiveId(draft.tabId);
      setFlash({ tone: 'ok', text: 'Collection "' + created.name + '" created.' });
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Rename the collection currently held in the rename dialog. */
  const renameCollection = async () => {
    if (!project || !renaming || !renaming.name.trim()) return;
    setBusy(true);
    try {
      await api.put(
        '/api/v1/projects/' + project.id + '/collections/' + renaming.id,
        { name: renaming.name.trim() },
      );
      await refreshProject();
      setFlash({ tone: 'ok', text: 'Collection renamed.' });
      setRenaming(null);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Open a confirmation dialog for deleting a collection and all its requests. */
  const askDeleteCollection = (collection: Collection) => {
    setDeleteTarget({
      kind: 'collection',
      id: collection.id,
      collectionId: collection.id,
      name: collection.name,
      requestIds: (collection.requests || []).map((request) => request.id),
    });
  };

  /** Open a confirmation dialog that names every request affected by folder deletion. */
  const askDeleteFolder = (collection: Collection, folder: CollectionFolder) => {
    const requestIds = (collection.requests || [])
      .filter((request) => request.folder_id === folder.id)
      .map((request) => request.id);
    setDeleteTarget({
      kind: 'folder', id: folder.id, collectionId: collection.id,
      name: folder.name, requestIds,
    });
  };

  /** Open a confirmation dialog for deleting one saved endpoint. */
  const askDeleteEndpoint = (request: SavedRequest) => {
    if (!request.collection_id) return;
    setDeleteTarget({
      kind: 'endpoint', id: request.id, collectionId: request.collection_id,
      name: request.name || 'Untitled request', requestIds: [request.id],
    });
  };

  /** Delete the confirmed target and close editor tabs for any removed requests. */
  const confirmDelete = async () => {
    if (!project || !deleteTarget) return;
    const target = deleteTarget;
    setBusy(true);
    try {
      if (target.kind === 'collection') {
        await api.delete(`/api/v1/projects/${project.id}/collections/${target.id}`);
      } else if (target.kind === 'folder') {
        await api.delete(
          `/api/v1/projects/${project.id}/collections/${target.collectionId}/folders/${target.id}`,
        );
      } else {
        await api.delete(
          `/api/v1/projects/${project.id}/collections/${target.collectionId}/requests/${target.id}`,
        );
      }
      const removedRequestIds = new Set(target.requestIds);
      setDrafts((prev) => prev.filter((item) => {
        if (item.savedId && removedRequestIds.has(item.savedId)) return false;
        return target.kind !== 'collection' || item.collectionId !== target.id;
      }));
      await refreshProject();
      const label = target.kind === 'endpoint' ? 'Request' : target.kind === 'folder' ? 'Folder' : 'Collection';
      showToast(label + ' deleted.', 'success');
      setDeleteTarget(null);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Download one collection as a Postman v2.1 document. */
  const exportCollection = async (collectionId: string, name: string) => {
    try {
      const { blob, filename } = await apiDownload(
        '/api/v1/projects/' + project?.id + '/collections/' + collectionId + '/export',
        (name || 'collection') + '.postman_collection.json',
      );
      downloadBlob(blob, filename);
      setFlash({ tone: 'ok', text: 'Exported "' + name + '".' });
    } catch (reason) {
      fail(reason);
    }
  };

  /** Copy a saved request into the same collection as an excluded draft. */
  const duplicateSaved = async (saved: SavedRequest) => {
    if (!project || !saved.collection_id) return;
    setBusy(true);
    try {
      const copy: Record<string, unknown> = {
        ...saved,
        name: (saved.name || 'Request') + ' Copy',
        include_for_generation: false,
        include: false,
      };
      delete copy.id;
      await api.post('/api/v1/projects/' + project.id + '/collections/'
        + saved.collection_id + '/requests', copy);
      await refreshProject();
      setFlash({ tone: 'ok', text: 'Request duplicated.' });
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Update one request's browser-local generation eligibility immediately. */
  const toggleEligible = (saved: SavedRequest, next: boolean) => {
    if (!project) return;
    applyGenerationEligibility([saved.id], next);
  };

  /** Enable or exclude every request in a collection using browser-local state. */
  const toggleCollection = (collection: Collection, next: boolean) => {
    if (!project) return;
    const requestIds = (collection.requests || []).map((request) => request.id);
    applyGenerationEligibility(requestIds, next);
  };

  /** Delete the project and reset the workspace. */
  const deleteProject = async () => {
    if (!project) return;
    setBusy(true);
    try {
      await api.delete('/api/v1/projects/' + project.id);
      setDrafts([]);
      setActiveId(null);
      setConfirmProject(false);
      await refreshProjects();
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Import contract endpoints into a destination collection. */
  const importContract = async (payload: {
    collection_id: string;
    endpoints: Record<string, unknown>[];
  }): Promise<boolean> => {
    if (!project) return false;
    setBusy(true);
    setLongTaskLabel('Saving imported endpoints');
    setProgressVisible(true);
    try {
      await api.post(
        '/api/v1/projects/' + project.id + '/contracts/import',
        payload,
      );
      await refreshProject();
      setFlash({ tone: 'ok', text: 'Contract imported.' });
      setImporting(false);
      return true;
    } catch (reason) {
      fail(reason);
      return false;
    } finally {
      setLongTaskLabel(null);
      setBusy(false);
    }
  };

  /** Preview a contract document before import. */
  const previewContract = async () => {
    if (!project || (importSourceType === 'file' && !importFile)
      || (importSourceType !== 'file' && !importContent.trim())) return;
    setBusy(true);
    setLongTaskLabel('Reading the API definition');
    setProgressVisible(true);
    setImportPreview(null);
    setImportSelected(new Set());
    try {
      type PreviewResponse = {
        source_id: string;
        source_format: string;
        endpoints: Array<Record<string, unknown>>;
        base_url_required: boolean;
      };
      let preview: PreviewResponse;
      if (importSourceType === 'file' && importFile) {
        const form = new FormData();
        form.append('file', importFile);
        form.append('format_hint', importFormatHint);
        form.append('base_url', importBaseUrl);
        preview = await api.post<PreviewResponse>('/api/v1/contracts/upload-preview', form, { timeoutMs: LLM_TIMEOUT_MS });
      } else {
        preview = await api.post<PreviewResponse>('/api/v1/contracts/preview', {
          source_type: importSourceType,
          content: importContent,
          source_name: importSourceName || undefined,
          format_hint: importFormatHint,
          base_url: importBaseUrl || undefined,
        }, { timeoutMs: LLM_TIMEOUT_MS });
      }
      setImportPreview(preview);
      // Select all endpoints by default.
      setImportSelected(new Set(preview.endpoints.map((endpoint, index) => String(endpoint.id || endpoint.source_id || index))));
    } catch (reason) {
      fail(reason);
    } finally {
      setLongTaskLabel(null);
      setBusy(false);
    }
  };

  /** Create a destination collection without leaving the import review. */
  const createImportCollection = async () => {
    if (!project || !newImportCollection.trim()) return;
    setBusy(true);
    try {
      const created = await api.post<{ id: string; name: string }>(
        '/api/v1/projects/' + project.id + '/collections',
        { name: newImportCollection.trim() },
      );
      await refreshProject();
      setImportDestinationCollection(created.id);
      setNewImportCollection('');
      setCreatingImportCollection(false);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  /** Save only the reviewed endpoint rows selected in the preview. */
  const saveImportedEndpoints = async () => {
    if (!importPreview || !importDestinationCollection || !project) return;
    const selected = importPreview.endpoints.filter((item, index) => (
      importSelected.has(String(item.id || item.source_id || index))
    ));
    const succeeded = await importContract({ collection_id: importDestinationCollection, endpoints: selected });
    if (!succeeded) return;
    setImportPreview(null);
    setImportFile(null);
    setImportContent('');
    setImportSourceName('');
  };

  const collections = project?.collections || [];
  const requests = project?.endpoints || [];
  const contractSources = useMemo(() => {
    const sources = new Map<string, { name: string; count: number }>();
    (project?.endpoints || []).forEach((request) => {
      const contract = request.contract;
      if (!contract || typeof contract !== 'object') return;
      const sourceId = String(contract.source_id || '');
      if (!sourceId) return;
      const current = sources.get(sourceId);
      sources.set(sourceId, {
        name: String(contract.source_name || current?.name || sourceId),
        count: (current?.count || 0) + 1,
      });
    });
    return Array.from(sources, ([id, source]) => ({ id, ...source }));
  }, [project?.endpoints]);
  const totalSaved = requests.length;
  const eligibleCount = requests.filter((item) => item.include_for_generation ?? item.include).length;
  const openDependencyDiscovery = () => {
    setDependencySourceId(contractSources[0]?.id || '');
    setDependencyResult(null);
    setDependencySelected(new Set());
    setDependencyRequirements('');
    setDependencyOpen(true);
  };

  /** Rebuild dependency edges and candidate flows for a saved contract source. */
  const analyzeDependencies = async () => {
    if (!project || !dependencySourceId) return;
    setDependencyBusy(true);
    setDependencyResult(null);
    setDependencySelected(new Set());
    try {
      const result = await api.post<ContractDiscovery>(
        '/api/v1/projects/' + project.id + '/contracts/flow-candidates',
        { source_id: dependencySourceId },
      );
      setDependencyResult(result);
      setDependencySelected(new Set(result.candidate_flows.map((item) => item.id)));
    } catch (reason) {
      fail(reason);
    } finally {
      setDependencyBusy(false);
    }
  };

  /** Generate flows from the selected dependency paths and open the saved cases. */
  const generateDependencyFlows = async () => {
    if (!project || !dependencySourceId || dependencySelected.size === 0) return;
    setDependencyBusy(true);
    setLongTaskLabel('Generating dependency flows');
    setProgressVisible(true);
    try {
      const result = await api.post<{ test_cases?: unknown[] }>(
        '/api/v1/projects/' + project.id + '/contracts/generate-flows',
        {
          source_id: dependencySourceId,
          candidate_ids: Array.from(dependencySelected),
          business_requirements: dependencyRequirements.trim() || null,
        },
        { timeoutMs: LLM_TIMEOUT_MS },
      );
      await refreshProject();
      setDependencyOpen(false);
      setFlash({
        tone: 'ok',
        text: 'Generated ' + formatCount(result.test_cases?.length || 0, 'dependency flow') + '.',
      });
      router.push('/workspace/test-cases');
    } catch (reason) {
      fail(reason);
    } finally {
      setLongTaskLabel(null);
      setDependencyBusy(false);
    }
  };
  const goToGeneration = () => {
    const order = project?.generation_order_ids || [];
    const eligible = requests
      .filter((item) => item.include_for_generation ?? item.include ?? false)
      .sort((left, right) => {
        const leftIndex = order.indexOf(left.id);
        const rightIndex = order.indexOf(right.id);
        return (leftIndex < 0 ? Number.MAX_SAFE_INTEGER : leftIndex)
          - (rightIndex < 0 ? Number.MAX_SAFE_INTEGER : rightIndex);
      });
    const params = new URLSearchParams();
    eligible.forEach((item) => params.append('endpoint', item.id));
    router.push('/workspace/test-cases?' + params.toString());
  };

  const filtered = collections.map((collection) => ({
    collection,
    requests: (collection.requests || []).filter((request) => {
      const text = (String(request.name) + ' ' + String(request.url) + ' ' + String(request.method)).toLowerCase();
      const matchesText = !search || text.includes(search.toLowerCase());
      const matchesMethod = methodFilter === 'All'
        || String(request.method || '').toUpperCase() === methodFilter;
      return matchesText && matchesMethod;
    }),
  }));

  const bodyJsonValid = useMemo(() => {
    if (!active || !active.includeBody || active.bodyType !== 'json') return true;
    if (!active.body.trim()) return true;
    try {
      const resolvedBody = interpolateValue(active.body, resolveProjectVariables(project, active.collectionId));
      if (typeof resolvedBody !== 'string') return true;
      JSON.parse(resolvedBody);
      return true;
    } catch {
      return false;
    }
  }, [active, project]);

  const activeCollection = active?.collectionId
    ? collections.find((collection) => collection.id === active.collectionId)
    : undefined;
  const auth = active ? effectiveAuthHeader(active, activeCollection?.auth, project) : null;

  /** Reformat a JSON body in place, leaving invalid JSON untouched. */
  const beautify = () => {
    if (!active) return;
    try {
      update({ body: JSON.stringify(JSON.parse(active.body), null, 2) });
    } catch {
      setFlash({ tone: 'info', text: 'Body is not valid JSON, so it was left unchanged.' });
    }
  };

  /** Copy the body exactly as authored, including any {{variable}} placeholders. */
  const copyBody = async () => {
    if (!active?.body) return;
    try {
      await navigator.clipboard.writeText(active.body);
      showToast('Request body copied.', 'success');
    } catch {
      showToast('Could not copy the request body.', 'error');
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="API Workspace"
        description="Build and send requests, inspect responses, and save requests to collections."
        actions={
          <>
            <Badge tone="neutral">{String(totalSaved)} saved</Badge>
            <Badge
              tone={eligibleCount > 0 ? 'accent' : 'neutral'}
              title="Generation eligibility is saved in this browser for this project."
            >
              {String(eligibleCount)} eligible
            </Badge>
            <Button
              small
              tone="primary"
              icon="flask"
              disabled={eligibleCount === 0}
              title="Open Test Cases with the enabled requests preselected."
              onClick={goToGeneration}
            >
              Generate eligible
            </Button>
            {project ? (
              <>
                <Button
                  small
                  icon="layers"
                  disabled={contractSources.length === 0}
                  title={contractSources.length === 0 ? 'Import an API contract first.' : 'Find response-to-request dependencies and generate ordered flows.'}
                  onClick={openDependencyDiscovery}
                >
                  Discover dependencies
                </Button>
                <Button small icon="file" onClick={() => setImporting(true)}>Import</Button>
                <Button small icon="trash" disabled={busy} onClick={() => setConfirmProject(true)}>
                  Delete project
                </Button>
              </>
            ) : null}
          </>
        }
      />

      {flash ? (
        <div className="mb-3">
          <Notice tone={flash.tone === 'ok' ? 'ok' : flash.tone === 'bad' ? 'bad' : 'info'}>
            {flash.text}
          </Notice>
        </div>
      ) : null}

      <Modal
        open={dependencyOpen}
        title="Discover dependency flows"
        description="Find response fields that feed later requests, review the resulting paths, and generate flow cases from selected paths."
        onClose={() => { if (!dependencyBusy) setDependencyOpen(false); }}
        wide
        footer={(
          <>
            <Button disabled={dependencyBusy} onClick={() => setDependencyOpen(false)}>Close</Button>
            <Button
              tone="primary"
              icon="layers"
              loading={dependencyBusy && Boolean(dependencyResult)}
              disabled={dependencyBusy || !dependencyResult || dependencySelected.size === 0}
              onClick={() => void generateDependencyFlows()}
            >
              {dependencyBusy && dependencyResult ? 'Generating flows…' : 'Generate selected flows'}
            </Button>
          </>
        )}
      >
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <Field label="Imported API contract" tooltip="Only saved endpoints from the selected import are analyzed together.">
            <Select
              value={dependencySourceId}
              aria-label="Imported API contract"
              onChange={(event) => {
                setDependencySourceId(event.target.value);
                setDependencyResult(null);
                setDependencySelected(new Set());
              }}
            >
              {contractSources.map((source) => (
                <option key={source.id} value={source.id}>{source.name} · {String(source.count)} requests</option>
              ))}
            </Select>
          </Field>
          <Button
            icon="search"
            loading={dependencyBusy && !dependencyResult}
            disabled={dependencyBusy || !dependencySourceId}
            onClick={() => void analyzeDependencies()}
          >
            {dependencyBusy && !dependencyResult ? 'Analyzing…' : 'Analyze dependencies'}
          </Button>
        </div>

        {dependencyBusy && !dependencyResult ? (
          <div className="mt-3 rounded-md border border-line bg-panel-alt p-3" role="status" aria-live="polite">
            <div className="flex items-center gap-2 text-[11px] text-text-dim">
              <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-accent border-r-transparent" aria-hidden="true" />
              Comparing response fields with downstream request parameters…
            </div>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-line">
              <div className="h-full w-1/3 animate-pulse rounded-full bg-accent" />
            </div>
          </div>
        ) : null}

        {dependencyResult ? (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-wrap gap-1.5">
              <Badge tone="neutral">{String(dependencyResult.dependencies.length)} dependency links</Badge>
              <Badge tone="neutral">{String(dependencyResult.candidate_flows.length)} candidate flows</Badge>
              {dependencySelected.size ? <Badge tone="accent">{String(dependencySelected.size)} selected</Badge> : null}
            </div>
            {dependencyResult.dependencies.length ? (
              <details className="rounded-md border border-line bg-panel-alt px-3 py-2">
                <summary className="cursor-pointer text-[11px] font-semibold text-text">Dependency evidence</summary>
                <ul className="mt-2 flex flex-col gap-1.5">
                  {dependencyResult.dependencies.map((edge, index) => {
                    const producer = requests.find((item) => item.id === edge.from);
                    const consumer = requests.find((item) => item.id === edge.to);
                    return (
                      <li key={`${edge.from}-${edge.to}-${index}`} className="text-[10.5px] text-text-dim">
                        <span className="font-semibold">{producer?.method || 'API'} {producer?.name || edge.from}</span>
                        {' → '}
                        <span className="font-semibold">{consumer?.method || 'API'} {consumer?.name || edge.to}</span>
                        <span className="ml-1 text-text-mute">
                          {edge.evidence.map((item) => `${item.response_field || item.field_name || 'response'} → ${item.request_field || 'request'}`).join(', ')}
                          {edge.cyclic ? ' · cycle edge' : ''}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </details>
            ) : (
              <Notice tone="info">No response-to-request field dependencies were found for this contract.</Notice>
            )}

            {dependencyResult.candidate_flows.length ? (
              <div className="aa-scroll max-h-[30vh] overflow-y-auto rounded-md border border-line">
                {dependencyResult.candidate_flows.map((candidate) => {
                  const path = candidate.endpoint_ids.map((id) => {
                    const endpoint = requests.find((item) => item.id === id);
                    return endpoint ? `${endpoint.method} ${endpoint.name || endpoint.url}` : id;
                  });
                  return (
                    <label key={candidate.id} className="flex cursor-pointer items-start gap-2 border-b border-line-soft px-3 py-2 last:border-0 hover:bg-hover">
                      <Checkbox
                        checked={dependencySelected.has(candidate.id)}
                        aria-label={`Select flow path ${path.join(' then ')}`}
                        onChange={(event) => setDependencySelected((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(candidate.id);
                          else next.delete(candidate.id);
                          return next;
                        })}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[11px] font-semibold text-text">{path.join(' → ')}</span>
                        <span className="text-[10px] text-text-mute">{String(candidate.dependency_count)} linked request dependencies</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : null}

            <Field label="Business requirements (optional)" tooltip="Additional product behavior to guide flow names, steps, and assertions.">
              <Textarea
                rows={3}
                value={dependencyRequirements}
                placeholder="Describe business rules or expected outcomes for these flows."
                onChange={(event) => setDependencyRequirements(event.target.value)}
              />
            </Field>
          </div>
        ) : null}
      </Modal>

      {!project && !isLoading && !isLoadingProject ? (
        <EmptyState title="No project selected" body="Select a project in the sidebar, or create one there." />
      ) : !project ? (
        <PageLoadingSkeleton layout="workspace" />
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_21rem]">
          <div className="flex min-w-0 flex-col gap-3">
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-2 py-1">
                <div className="aa-scroll flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto">
                  {drafts.map((draft) => (
                    <DraftTab
                      key={draft.tabId}
                      draft={draft}
                      active={draft.tabId === active?.tabId}
                      onSelect={() => setActiveId(draft.tabId)}
                      onClose={() => closeDraft(draft.tabId)}
                      onDragStart={() => setDragTabId(draft.tabId)}
                      onDropOnTab={() => {
                        if (dragTabId) reorderTabs(dragTabId, draft.tabId);
                        setDragTabId(null);
                      }}
                    />
                  ))}
                  <Button small icon="plus" className="my-auto ml-1 shrink-0" onClick={() => createDraft()}>
                    New
                  </Button>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 pl-2">
                  <Select
                    value={(project.environments || []).find((e) => e.is_active)?.id || ''}
                    aria-label="Active environment"
                    title="Active environment whose {{variables}} override collection defaults."
                    className="h-7 w-36 text-[11px]"
                    onChange={(event) => void activateEnvironment(event.target.value)}
                  >
                    <option value="">No environment</option>
                    {(project.environments || []).map((env) => (
                      <option key={env.id} value={env.id}>{env.name}</option>
                    ))}
                  </Select>
                  <Button
                    small
                    icon="code"
                    title="Manage environments and variables"
                    onClick={() => setEnvModalOpen(true)}
                  >
                    Envs
                  </Button>
                </div>
              </div>

              {!active ? (
                <div className="p-6">
                  <EmptyState
                    title="No request selected"
                    body="Add a new request tab or import an OpenAPI/Postman collection or PDF/DOCX/Markdown documentation to start testing."
                    action={(
                      <div className="flex flex-wrap items-center gap-2">
                        <Button tone="primary" icon="plus" onClick={() => createDraft()}>
                          Add requests
                        </Button>
                        <Button icon="file" onClick={() => setImporting(true)}>
                          Import collection / docs
                        </Button>
                      </div>
                    )}
                  />
                </div>
              ) : (
                <div className="flex flex-col gap-2.5 p-3">
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto] sm:items-center">
                    <Select
                      value={active.method}
                      aria-label="Method"
                      title="HTTP method used for this request."
                      onChange={(event) => update({ method: event.target.value as HttpMethod })}
                    >
                      {METHODS.map((method) => (
                        <option key={method} value={method}>{method}</option>
                      ))}
                    </Select>
                    <VariableInput
                      value={active.url}
                      aria-label="Request URL"
                      title="Full request URL, or paste a cURL command to fill the request fields."
                      placeholder="https://api.example.com/resource or paste a cURL command"
                      project={project}
                      collectionId={active.collectionId}
                      onSaved={applyProjectVariableUpdate}
                      onSubmit={() => void send()}
                      onPaste={(event) => {
                        const pasted = event.clipboardData.getData('text/plain');
                        if (!/^\s*curl(?:\.exe)?(?:\s|$)/i.test(pasted)) return;
                        event.preventDefault();
                        parseCurlCommand(active.tabId, pasted);
                      }}
                      onChange={(url) => update({ url })}
                    />
                    <Button
                      tone="primary"
                      icon="send"
                      disabled={active.busy || busy || !active.url.trim()}
                      onClick={() => void send()}
                    >
                      {active.busy ? 'Sending' : 'Send'}
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(11rem,0.75fr)_auto] sm:items-center">
                    <Input
                      value={active.name}
                      aria-label="Request name"
                      title="Friendly name shown in collections, test cases, and execution history."
                      placeholder="Request name"
                      className="h-8 min-w-0"
                      onChange={(event) => update({ name: event.target.value })}
                    />
                    <Select
                      value={active.collectionId || ''}
                      aria-label="Collection"
                      title="Collection where this request is stored and grouped for selection."
                      className="h-8 min-w-0"
                      onChange={(event) => update({ collectionId: event.target.value || undefined })}
                    >
                      <option value="">No collection</option>
                      {collections.map((collection) => (
                        <option key={collection.id} value={collection.id}>{collection.name}</option>
                      ))}
                    </Select>
                    <span className="text-[10.5px] font-semibold text-text-mute sm:text-right">
                      {active.busy ? 'Working' : active.dirty ? 'Unsaved changes' : 'Saved'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      small
                      icon="save"
                      disabled={busy || !active.collectionId || !active.url.trim()}
                      onClick={() => void saveDraft()}
                    >
                      Save
                    </Button>
                    <Button small icon="check" disabled={active.busy} onClick={() => void runAssertions()}>
                      Run checks
                    </Button>
                    <Button
                      small
                      icon="copy"
                      onClick={() => void copyAsCurl({
                        method: active.method,
                        url: active.url,
                        headers: active.headers,
                        query_params: active.query,
                        body: active.body,
                        include_body: active.includeBody,
                      }, active.collectionId)}
                    >
                      Copy as cURL
                    </Button>
                    <div className="ml-auto flex items-center gap-1.5">
                      <Menu label={`Request settings (${sendMode === 'direct' ? 'Direct' : 'Proxy'})`} items={[
                        { label: (sendMode === 'direct' ? '✓ ' : '') + 'Direct (Browser)', icon: 'play', onSelect: () => setSendMode('direct') },
                        { label: (sendMode === 'proxy' ? '✓ ' : '') + 'Backend Proxy', icon: 'database', onSelect: () => setSendMode('proxy') },
                      ]} />
                    </div>
                  </div>

                  <p className="text-[10.5px] text-text-mute">
                    {/^\s*curl(\.exe)?\s/i.test(active.url)
                      ? 'cURL detected: parsing into these fields after 3 seconds of quiet.'
                      : 'Paste a cURL command into the URL field to fill this tab from it.'}
                  </p>

                  <Tabs
                    value={tab}
                    onChange={setTab}
                    tabs={[
                      { id: 'params', label: 'Params', badge: active.query.filter((row) => row.key).length },
                      { id: 'headers', label: 'Headers', badge: active.headers.filter((row) => row.key).length },
                      { id: 'body', label: 'Body', badge: active.includeBody ? 'on' : undefined },
                      { id: 'auth', label: 'Auth', badge: active.authType === 'none' ? undefined : active.authType },
                      { id: 'checks', label: 'Checks', badge: countEnabled(active.assertions) },
                    ]}
                  />

                  <div className="pt-1">
                    {tab === 'params' ? (
                      <div className="flex flex-col gap-2">
                        <p className="text-[10.5px] text-text-mute">
                          Query values are merged into the URL when the request is sent.
                        </p>
                        <RowEditor
                          rows={active.query}
                          onChange={(query) => update({ query })}
                          keyPlaceholder="Query key"
                          valuePlaceholder="Value"
                          project={project}
                          collectionId={active.collectionId}
                          onSaved={applyProjectVariableUpdate}
                          onSubmit={() => void send()}
                          showDescription
                        />
                      </div>
                    ) : null}

                    {tab === 'headers' ? (
                      <div className="flex flex-col gap-2">
                        <p className="text-[10.5px] text-text-mute">
                          An explicit Authorization row wins over the Auth tab.
                        </p>
                        <RowEditor
                          rows={active.headers}
                          onChange={(headers) => update({ headers })}
                          keyPlaceholder="Header"
                          valuePlaceholder="Value"
                          project={project}
                          collectionId={active.collectionId}
                          onSaved={applyProjectVariableUpdate}
                          onSubmit={() => void send()}
                          showDescription
                        />
                      </div>
                    ) : null}

                    {tab === 'body' ? (
                      <div className="flex flex-col gap-2">
                        <div className="flex min-w-0 flex-nowrap items-center gap-1.5">
                          <label className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[10.5px] font-semibold text-text-dim">
                            <Checkbox
                              checked={active.includeBody}
                              onChange={(event) => update({ includeBody: event.target.checked })}
                            />
                            Send a body
                          </label>
                          <Select
                            value={active.bodyType}
                            aria-label="Body type"
                            title="Choose JSON, text, XML, URL-encoded form, or multipart form data."
                            className="h-7 !w-[10rem] shrink-0 px-1 pr-5 text-[10.5px]"
                            style={{ width: '10rem' }}
                            disabled={!active.includeBody}
                            onChange={(event) => update({
                              bodyType: event.target.value as Draft['bodyType'],
                            })}
                          >
                            {BODY_TYPES.map((type) => (
                              <option key={type.value} value={type.value}>{type.label}</option>
                            ))}
                          </Select>
                          <Button
                            small
                            icon="code"
                            className="shrink-0 px-1.5"
                            disabled={!active.includeBody}
                            onClick={beautify}
                          >
                            Beautify
                          </Button>
                          <IconButton
                            icon="copy"
                            label="Copy request body"
                            className="ml-auto shrink-0"
                            disabled={!active.includeBody || !active.body}
                            onClick={() => void copyBody()}
                          />
                        </div>
                        {active.bodyType === 'json' && active.includeBody ? (
                          <span className={'text-[10.5px] font-semibold ' + (bodyJsonValid ? 'text-text-mute' : 'text-bad')}>
                            {bodyJsonValid ? 'valid JSON' : 'invalid JSON: sent as raw text'}
                          </span>
                        ) : null}
                        {active.bodyType === 'urlencoded' || active.bodyType === 'multipart' ? (
                          <div className="space-y-2" aria-label="Form body fields">
                            {active.bodyFields.map((field, index) => (
                              <div key={field.id} className="grid min-w-0 grid-cols-[auto_minmax(5rem,1fr)_minmax(6rem,1.4fr)_auto] items-center gap-1.5 rounded-md border border-line-soft p-1.5">
                                <Checkbox
                                  checked={field.enabled}
                                  aria-label={'Enable form field ' + String(index + 1)}
                                  disabled={!active.includeBody}
                                  onChange={(event) => update({ bodyFields: active.bodyFields.map((item) => item.id === field.id ? { ...item, enabled: event.target.checked } : item) })}
                                />
                                <Input
                                  value={field.key}
                                  aria-label="Form field name"
                                  placeholder="Key"
                                  className="h-7 min-w-0 text-xs"
                                  disabled={!active.includeBody}
                                  onChange={(event) => update({ bodyFields: active.bodyFields.map((item) => item.id === field.id ? { ...item, key: event.target.value } : item) })}
                                />
                                {active.bodyType === 'multipart' ? (
                                  <div className="flex min-w-0 items-center gap-1">
                                    <Select
                                      value={field.kind}
                                      aria-label="Multipart field type"
                                      className="h-7 w-[4.5rem] shrink-0 px-1 text-[10px]"
                                      disabled={!active.includeBody}
                                      onChange={(event) => update({ bodyFields: active.bodyFields.map((item) => item.id === field.id ? { ...item, kind: event.target.value as RequestBodyField['kind'] } : item) })}
                                    >
                                      <option value="text">Text</option>
                                      <option value="file">File</option>
                                    </Select>
                                    {field.kind === 'file' ? (
                                      <input
                                        key={field.id + ':' + String(active.bodyFiles[field.id]?.name || '')}
                                        type="file"
                                        aria-label={'Select file for ' + (field.key || 'multipart field')}
                                        className="min-w-0 flex-1 text-[10px] text-text-dim"
                                        disabled={!active.includeBody}
                                        onChange={(event) => {
                                          const file = event.target.files?.[0];
                                          if (!file) return;
                                          update({ bodyFiles: { ...active.bodyFiles, [field.id]: file } });
                                        }}
                                      />
                                    ) : (
                                      <VariableInput
                                        value={field.value}
                                        aria-label="Form field value"
                                        placeholder="Value"
                                        project={project}
                                        collectionId={active.collectionId}
                                        onSaved={applyProjectVariableUpdate}
                                        onChange={(value) => update({ bodyFields: active.bodyFields.map((item) => item.id === field.id ? { ...item, value } : item) })}
                                      />
                                    )}
                                  </div>
                                ) : (
                                  <VariableInput
                                    value={field.value}
                                    aria-label="Form field value"
                                    placeholder="Value"
                                    project={project}
                                    collectionId={active.collectionId}
                                    onSaved={applyProjectVariableUpdate}
                                    onChange={(value) => update({ bodyFields: active.bodyFields.map((item) => item.id === field.id ? { ...item, value } : item) })}
                                  />
                                )}
                                <IconButton
                                  icon="close"
                                  label="Remove form field"
                                  onClick={() => {
                                    update({
                                      bodyFields: active.bodyFields.filter((item) => item.id !== field.id),
                                      bodyFiles: Object.fromEntries(Object.entries(active.bodyFiles).filter(([id]) => id !== field.id)),
                                    });
                                  }}
                                />
                              </div>
                            ))}
                            <Button
                              small
                              icon="plus"
                              disabled={!active.includeBody}
                              onClick={() => update({ bodyFields: [...active.bodyFields, emptyBodyField()] })}
                            >
                              Add field
                            </Button>
                            {active.bodyType === 'multipart' ? (
                              <p className="text-[10px] text-text-mute">Files are selected for this request and are not saved with the request.</p>
                            ) : null}
                          </div>
                        ) : (
                          <VariableTextarea
                            rows={9}
                            aria-label="Request body"
                            title="Request payload. JSON is parsed before sending when JSON is selected."
                            placeholder='{"key": "value"}'
                            value={active.body}
                            disabled={!active.includeBody}
                            project={project}
                            collectionId={active.collectionId}
                            onSaved={applyProjectVariableUpdate}
                            onSubmit={() => void send()}
                            onChange={(body) => update({ body })}
                          />
                        )}
                      </div>
                    ) : null}

                    {tab === 'auth' ? (
                      <div className="flex flex-col gap-2">
                        <Select
                          value={active.authType}
                          aria-label="Auth type"
                          title="Choose request authentication or inherit it from the containing collection."
                          className="h-8 w-48"
                          onChange={(event) => update({
                            authType: event.target.value as Draft['authType'],
                          })}
                        >
                          <option value="inherit">Inherit from collection</option>
                          <option value="none">No auth</option>
                          <option value="bearer">Bearer token</option>
                          <option value="basic">Basic auth</option>
                          <option value="apiKey">API key</option>
                        </Select>

                        {active.authType === 'inherit' ? (
                          <p className="rounded border border-line-soft bg-panel-alt px-2 py-1.5 text-[10.5px] text-text-mute">
                            {activeCollection?.auth && activeCollection.auth.mode !== 'none'
                              ? `Using ${activeCollection.auth.mode} authentication from ${activeCollection.name}.`
                              : 'The containing collection has no authentication configured.'}
                            {' '}Configure it from the collection menu under Auth.
                          </p>
                        ) : null}

                        {active.authType === 'bearer' ? (
                          <VariableInput
                            value={active.token}
                            aria-label="Bearer token"
                            placeholder="Token"
                            project={project}
                            collectionId={active.collectionId}
                            onSaved={applyProjectVariableUpdate}
                            onSubmit={() => void send()}
                            onChange={(token) => update({ token })}
                          />
                        ) : null}

                        {active.authType === 'basic' ? (
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            <VariableInput
                              value={active.username}
                              aria-label="Basic username"
                              placeholder="Username"
                              project={project}
                              collectionId={active.collectionId}
                              onSaved={applyProjectVariableUpdate}
                              onSubmit={() => void send()}
                              onChange={(username) => update({ username })}
                            />
                            <Input
                              type="password"
                              value={active.password}
                              aria-label="Basic password"
                              placeholder="Password"
                              className="font-mono"
                              onChange={(event) => update({ password: event.target.value })}
                            />
                          </div>
                        ) : null}

                        {active.authType === 'apiKey' ? (
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            <VariableInput
                              value={active.apiKeyHeader}
                              aria-label="API key header"
                              placeholder="X-API-Key"
                              project={project}
                              collectionId={active.collectionId}
                              onSaved={applyProjectVariableUpdate}
                              onSubmit={() => void send()}
                              onChange={(apiKeyHeader) => update({ apiKeyHeader })}
                            />
                            <VariableInput
                              value={active.apiKey}
                              aria-label="API key"
                              placeholder="Key"
                              project={project}
                              collectionId={active.collectionId}
                              onSaved={applyProjectVariableUpdate}
                              onSubmit={() => void send()}
                              onChange={(apiKey) => update({ apiKey })}
                            />
                          </div>
                        ) : null}

                        <p className="aa-wrap-anywhere font-mono text-[10.5px] text-text-mute">
                          {auth
                            ? auth[0] + ': ' + (auth[0].toLowerCase() === 'authorization'
                              ? auth[1].slice(0, 12) + '...'
                              : '***')
                            : 'No auth header will be added.'}
                        </p>
                        <p className="text-[10.5px] text-text-mute">
                          Credentials stay in this browser session; only the resulting header is sent.
                        </p>
                      </div>
                    ) : null}

                    {tab === 'checks' ? (
                      <AssertionsEditor
                        value={active.assertions}
                        onChange={(assertions) => update({ assertions })}
                        hint="run against a fresh response"
                      />
                    ) : null}
                  </div>
                </div>
              )}
            </Card>

            <Card className="p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="text-[12.5px] font-bold text-text">Response</h2>
                {active?.response ? <Badge tone="neutral">{truncate(active.url, 46)}</Badge> : null}
              </div>
              <ResponsePanel
                result={active?.response}
                savedResponses={savedResponses}
                onSaveResponse={active?.response ? handleSaveResponseClick : undefined}
                onSelectSavedResponse={(resp) => {
                  update({
                    response: {
                      status: resp.status_code,
                      elapsed_ms: resp.elapsed_ms,
                      headers: resp.headers,
                      body: resp.body,
                    },
                  });
                }}
                onDeleteSavedResponse={(respId) => void deleteSavedResponse(respId)}
              />
            </Card>
          </div>

          <aside className="flex min-w-0 flex-col gap-3">
            <Card className="p-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[12.5px] font-bold text-text">Collections</h2>
                <Button small icon="plus" onClick={() => setCreating(true)}>New</Button>
              </div>

              <div className="mt-2 flex flex-col gap-1.5">
                <Input
                  value={search}
                  aria-label="Search collections and requests"
                  placeholder="Search collections and requests"
                  className="h-8"
                  onChange={(event) => setSearch(event.target.value)}
                />
                <Select
                  value={methodFilter}
                  aria-label="Method filter"
                  className="h-8"
                  onChange={(event) => setMethodFilter(event.target.value)}
                >
                  <option value="All">All methods</option>
                  {METHODS.map((method) => (
                    <option key={method} value={method}>{method}</option>
                  ))}
                </Select>
              </div>

              <div className="aa-scroll mt-3 flex max-h-[62vh] flex-col gap-2 overflow-y-auto">
                {filtered.map(({ collection, requests: visible }) => {
                  const total = (collection.requests || []).length;
                  const on = (collection.requests || []).filter(
                    (request) => request.include_for_generation ?? request.include,
                  ).length;
                  const collapsed = Boolean(collapsedCollections[collection.id]);
                  return (
                    <div key={collection.id} className="rounded-md border border-line bg-panel-alt">
                      <div className="flex items-center gap-1.5 border-b border-line px-2 py-1.5">
                        <Checkbox
                          checked={total > 0 && on === total}
                          aria-label={'Include all ' + collection.name + ' requests'}
                          onChange={(event) => void toggleCollection(collection, event.target.checked)}
                        />
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left text-[12px] font-semibold text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
                          aria-expanded={!collapsed}
                          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${collection.name} requests`}
                          onClick={() => setCollapsedCollections((current) => ({
                            ...current,
                            [collection.id]: !current[collection.id],
                          }))}
                        >
                          <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={12} className="shrink-0 text-text-mute" />
                          <span className="truncate">{collection.name}</span>
                        </button>
                        <span className="shrink-0 font-mono text-[10px] text-text-mute">
                          {String(on) + '/' + String(total)}
                        </span>
                        <Menu
                          label={'Actions for ' + collection.name}
                          items={[
                            { label: 'New request', icon: 'plus', onSelect: () => createDraft(collection.id) },
                            { label: 'New folder', icon: 'plus', onSelect: () => { setFolderNameInput(''); setFolderModal({ collectionId: collection.id }); } },
                            {
                              label: 'Variables',
                              icon: 'code',
                              onSelect: () => {
                                const existing = (collection.variables || []).map((v) => ({
                                  id: newId(),
                                  key: String(v.key || ''),
                                  value: String(v.value ?? ''),
                                  type: v.type,
                                  description: String(v.description || ''),
                                  enabled: v.enabled !== false,
                                }));
                                setColVarsRows(existing.length ? existing : [blankRow()]);
                                setColVarsModal({ id: collection.id, name: collection.name });
                              },
                            },
                            {
                              label: 'Auth',
                              icon: 'lock',
                              onSelect: () => {
                                setColAuthDraft({ mode: collection.auth?.mode || 'none', ...collection.auth });
                                setColAuthModal({ id: collection.id, name: collection.name });
                              },
                            },
                            { label: 'Rename', icon: 'edit', onSelect: () => setRenaming({ id: collection.id, name: collection.name }) },
                            { label: 'Export Postman', icon: 'download', onSelect: () => void exportCollection(collection.id, collection.name) },
                            { label: 'Delete', icon: 'trash', danger: true, onSelect: () => askDeleteCollection(collection) },
                          ]}
                        />
                      </div>

                      {!collapsed ? (
                        <div className="flex flex-col">
                          {(collection.folders || []).map((folder) => {
                            const folderReqs = visible.filter((r) => r.folder_id === folder.id);
                            const fCollapsed = Boolean(collapsedFolders[folder.id]);
                            return (
                              <div
                                key={folder.id}
                                onDragOver={(event) => event.preventDefault()}
                                onDrop={() => {
                                  if (dragEndpoint && dragEndpoint.collectionId === collection.id) {
                                    void moveEndpointToFolder(dragEndpoint.id, collection.id, folder.id);
                                  }
                                  setDragEndpoint(null);
                                }}
                                className="border-b border-line-soft last:border-0"
                              >
                                <div className="flex items-center gap-1.5 bg-panel px-2 py-1">
                                  <button
                                    type="button"
                                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-semibold text-text-dim hover:text-text"
                                    onClick={() => setCollapsedFolders((prev) => ({ ...prev, [folder.id]: !prev[folder.id] }))}
                                  >
                                    <Icon name={fCollapsed ? 'chevronRight' : 'chevronDown'} size={11} className="shrink-0 text-text-mute" />
                                    <Icon name="layers" size={11} className="shrink-0 text-accent" />
                                    <span className="truncate">{folder.name}</span>
                                    <span className="ml-auto font-mono text-[10px] text-text-mute">{folderReqs.length}</span>
                                  </button>
                                  <Menu
                                    label={'Actions for folder ' + folder.name}
                                    items={[
                                      { label: 'Rename', icon: 'edit', onSelect: () => { setFolderNameInput(folder.name); setFolderModal({ collectionId: collection.id, folder }); } },
                                      { label: 'Delete', icon: 'trash', danger: true, onSelect: () => askDeleteFolder(collection, folder) },
                                    ]}
                                  />
                                </div>
                                {!fCollapsed ? (
                                  <ul className="flex flex-col pl-3">
                                    {folderReqs.length === 0 ? (
                                      <li className="px-2 py-1 text-[10px] text-text-mute">Drop endpoints here</li>
                                    ) : folderReqs.map((request) => {
                                      const eligible = request.include_for_generation ?? request.include ?? false;
                                      return (
                                        <li
                                          key={request.id}
                                          draggable
                                          onDragStart={() => setDragEndpoint({ id: request.id, collectionId: collection.id })}
                                          className="flex cursor-grab items-center gap-1.5 border-b border-line-soft px-1.5 py-1 last:border-0 hover:bg-hover active:cursor-grabbing"
                                        >
                                          <Checkbox
                                            checked={Boolean(eligible)}
                                            aria-label={'Include ' + request.name + ' in generation'}
                                            onChange={(event) => void toggleEligible(request, event.target.checked)}
                                          />
                                          <MethodBadge method={request.method} />
                                          <button
                                            type="button"
                                            className="min-w-0 flex-1 truncate text-left text-[11.5px] text-text hover:text-accent"
                                            title={request.url}
                                            onClick={() => openSaved(request)}
                                          >
                                            {request.name || 'Untitled request'}
                                          </button>
                                          <Menu
                                            label={'Actions for ' + request.name}
                                            items={[
                                              { label: 'Open', icon: 'external', onSelect: () => openSaved(request) },
                                              { label: 'Copy as cURL', icon: 'copy', onSelect: () => void copyAsCurl(request, collection.id) },
                                              { label: 'Move to root', icon: 'layers', onSelect: () => void moveEndpointToFolder(request.id, collection.id, null) },
                                              { label: 'Duplicate', icon: 'copy', onSelect: () => void duplicateSaved(request) },
                                              { label: 'Delete', icon: 'trash', danger: true, onSelect: () => askDeleteEndpoint(request) },
                                            ]}
                                          />
                                        </li>
                                      );
                                    })}
                                  </ul>
                                ) : null}
                              </div>
                            );
                          })}
                          <ul
                            className="flex flex-col"
                            onDragOver={(event) => event.preventDefault()}
                            onDrop={() => {
                              if (dragEndpoint && dragEndpoint.collectionId === collection.id) {
                                void moveEndpointToFolder(dragEndpoint.id, collection.id, null);
                              }
                              setDragEndpoint(null);
                            }}
                          >
                            {visible.filter((r) => !r.folder_id).length === 0 && (collection.folders || []).length === 0 ? (
                              <li className="px-2 py-1.5 text-[10.5px] text-text-mute">No matching requests.</li>
                            ) : null}
                            {visible.filter((r) => !r.folder_id).map((request) => {
                              const eligible = request.include_for_generation ?? request.include ?? false;
                              return (
                                <li
                                  key={request.id}
                                  draggable
                                  onDragStart={() => setDragEndpoint({ id: request.id, collectionId: collection.id })}
                                  className="flex cursor-grab items-center gap-1.5 border-b border-line-soft px-1.5 py-1 last:border-0 hover:bg-hover active:cursor-grabbing"
                                >
                                  <Checkbox
                                    checked={Boolean(eligible)}
                                    aria-label={'Include ' + request.name + ' in generation'}
                                    onChange={(event) => void toggleEligible(request, event.target.checked)}
                                  />
                                  <MethodBadge method={request.method} />
                                  <button
                                    type="button"
                                    className="min-w-0 flex-1 truncate text-left text-[11.5px] text-text hover:text-accent"
                                    title={request.url}
                                    onClick={() => openSaved(request)}
                                  >
                                    {request.name || 'Untitled request'}
                                  </button>
                                  <Menu
                                    label={'Actions for ' + request.name}
                                    items={[
                                      { label: 'Open', icon: 'external', onSelect: () => openSaved(request) },
                                      { label: 'Copy as cURL', icon: 'copy', onSelect: () => void copyAsCurl(request, collection.id) },
                                      { label: 'Duplicate', icon: 'copy', onSelect: () => void duplicateSaved(request) },
                                      { label: 'Delete', icon: 'trash', danger: true, onSelect: () => askDeleteEndpoint(request) },
                                    ]}
                                  />
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </Card>
          </aside>
        </div>
      )}

      <Modal
        open={importing}
        title="Import API collection or docs"
        description="Upload OpenAPI/Swagger, Postman collections, PDF, DOCX, Markdown, or TXT documents—or paste a public documentation URL—to extract and import endpoints."
        onClose={() => { if (!busy) { setImporting(false); setCreatingImportCollection(false); } }}
        wide
        footer={importPreview ? (
          <>
            <span className="mr-auto text-[10.5px] text-text-mute">
              {String(importSelected.size)} of {String(importPreview.endpoints.length)} endpoints selected
            </span>
            <Button disabled={busy} onClick={() => setImportPreview(null)}>Back to source</Button>
            <Button tone="primary" icon="save" disabled={busy || importPreview.base_url_required || !importDestinationCollection || importSelected.size === 0} onClick={() => void saveImportedEndpoints()}>
              {busy ? 'Importing…' : 'Import selected'}
            </Button>
          </>
        ) : (
          <>
            <Button disabled={busy} onClick={() => setImporting(false)}>Cancel</Button>
            <Button tone="primary" icon="search" disabled={busy || (importSourceType === 'file' ? !importFile : !importContent.trim())} onClick={() => void previewContract()}>
              {busy ? 'Reading…' : 'Preview endpoints'}
            </Button>
          </>
        )}
      >
        {!importPreview ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Source" tooltip="Import a local OpenAPI, Postman, Markdown, text, PDF, or DOCX file; paste its contents; or fetch a public documentation URL.">
              <Select value={importSourceType} onChange={(event) => setImportSourceType(event.target.value as 'file' | 'text' | 'url')}>
                <option value="file">Upload file</option>
                <option value="text">Paste text</option>
                <option value="url">Public documentation URL</option>
              </Select>
            </Field>
            <Field label="Document format" tooltip="Auto-detect is recommended. Choose OpenAPI, Postman, or text when automatic detection is not suitable.">
              <Select value={importFormatHint} onChange={(event) => setImportFormatHint(event.target.value as typeof importFormatHint)}>
                <option value="auto">Auto detect</option><option value="openapi">OpenAPI / Swagger</option><option value="postman">Postman</option><option value="text">Markdown / prose</option>
              </Select>
            </Field>
            {importSourceType === 'file' ? (
              <Field label="API definition file" tooltip="Files are limited to 5 MB. PDF and DOCX are converted to text before endpoint extraction.">
                <Input type="file" accept=".json,.yaml,.yml,.md,.markdown,.txt,.pdf,.docx" onChange={(event) => setImportFile(event.target.files?.[0] || null)} />
              </Field>
            ) : importSourceType === 'url' ? (
              <Field label="Documentation URL" tooltip="The backend fetches this public URL and extracts request details from its content.">
                <Input type="url" value={importContent} placeholder="https://docs.example.com/api" onChange={(event) => setImportContent(event.target.value)} />
              </Field>
            ) : (
              <Field label="Document content" tooltip="Paste an OpenAPI/Swagger document, Postman collection, or endpoint documentation in Markdown or plain text.">
                <Textarea rows={8} value={importContent} placeholder="Paste API documentation here" onChange={(event) => setImportContent(event.target.value)} className="font-mono text-[11px]" />
              </Field>
            )}
            <Field label="API base URL" tooltip="Used to resolve relative paths such as /v1/orders. Leave blank when the source already has server URLs.">
              <Input value={importBaseUrl} placeholder="https://api.example.com" onChange={(event) => setImportBaseUrl(event.target.value)} />
            </Field>
            <Field label="Source name" tooltip="Optional label recorded with imported endpoint metadata.">
              <Input value={importSourceName} placeholder={importFile?.name || 'API documentation'} onChange={(event) => setImportSourceName(event.target.value)} />
            </Field>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {importPreview.base_url_required ? (
              <div className="grid gap-2 rounded-md border border-warn/40 bg-warn/10 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <Field
                  label="API base URL"
                  tooltip="Required to turn relative request paths into complete URLs. This value is applied to requests that do not already have a server URL."
                  hint="Example: https://api.example.com"
                >
                  <Input
                    type="url"
                    value={importBaseUrl}
                    placeholder="https://api.example.com"
                    onChange={(event) => setImportBaseUrl(event.target.value)}
                  />
                </Field>
                <Button
                  small
                  icon="refresh"
                  disabled={busy || !importBaseUrl.trim()}
                  onClick={() => void previewContract()}
                >
                  Apply and re-preview
                </Button>
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <Badge tone="neutral">{importPreview.source_format}</Badge>
              <span className="text-[11px] text-text-mute">Review and choose where to save the selected requests.</span>
            </div>
            <div className="grid gap-3 rounded-md border border-line bg-panel-alt p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <Field label="Destination collection" tooltip="All selected requests are saved to this collection.">
                <Select
                  value={importDestinationCollection}
                  onChange={(event) => setImportDestinationCollection(event.target.value)}
                  aria-label="Destination collection"
                >
                  <option value="">Choose a collection</option>
                  {collections.map((collection) => <option key={collection.id} value={collection.id}>{collection.name}</option>)}
                </Select>
              </Field>
              <Button
                small
                icon="plus"
                className="sm:mb-0.5"
                onClick={() => setCreatingImportCollection(true)}
              >
                New collection
              </Button>
            </div>
            {importDestinationCollection ? (
              <p className="-mt-1 text-[10.5px] text-text-mute">
                New requests will be added to {collections.find((item) => item.id === importDestinationCollection)?.name || 'the selected collection'}.
              </p>
            ) : null}
            <div className="aa-scroll max-h-[55vh] overflow-auto rounded-md border border-line">
              {importPreview.endpoints.map((endpoint, index) => {
                const id = String(endpoint.id || endpoint.source_id || index);
                return <label key={id} className="flex cursor-pointer items-center gap-2 border-b border-line-soft px-3 py-2 last:border-0 hover:bg-hover">
                  <Checkbox checked={importSelected.has(id)} aria-label={'Import ' + String(endpoint.name || endpoint.url || 'endpoint')} onChange={(event) => setImportSelected((old) => { const next = new Set(old); if (event.target.checked) next.add(id); else next.delete(id); return next; })} />
                  <Badge tone="neutral" dot={false}>{String(endpoint.method || 'GET')}</Badge>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11.5px] font-semibold text-text">{String(endpoint.name || 'Untitled request')}</span>
                    <span className="block truncate font-mono text-[10px] text-text-mute">{String(endpoint.url || '')}</span>
                  </span>
                  <span className="max-w-[15rem] truncate text-[10px] text-text-mute">{String(endpoint.description || '')}</span>
                </label>;
              })}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={creatingImportCollection}
        title="Create destination collection"
        description="Create a collection and use it as the destination for these imported requests."
        onClose={() => { if (!busy) setCreatingImportCollection(false); }}
        footer={(
          <>
            <Button disabled={busy} onClick={() => setCreatingImportCollection(false)}>Cancel</Button>
            <Button
              tone="primary"
              icon="plus"
              disabled={busy || !newImportCollection.trim()}
              onClick={() => void createImportCollection()}
            >
              {busy ? 'Creating…' : 'Create collection'}
            </Button>
          </>
        )}
      >
        <Field label="Collection name" tooltip="Use a name that identifies the API or service these requests belong to.">
          <Input
            autoFocus
            value={newImportCollection}
            aria-label="New collection name"
            placeholder="e.g. Orders API"
            onChange={(event) => setNewImportCollection(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && newImportCollection.trim() && !busy) {
                event.preventDefault();
                void createImportCollection();
              }
            }}
          />
        </Field>
      </Modal>

      <Modal
        open={creating}
        title="New collection"
        description="Collections group saved requests and are used to build flows."
        onClose={() => setCreating(false)}
        footer={
          <>
            <Button onClick={() => setCreating(false)}>Cancel</Button>
            <Button
              tone="primary"
              icon="plus"
              disabled={!newName.trim() || busy}
              onClick={() => {
                const name = newName.trim();
                setCreating(false);
                setNewName('');
                void createCollection(name);
              }}
            >
            Create
            </Button>
          </>
        }
      >
        <Input
          value={newName}
          aria-label="Collection name"
          placeholder="e.g. Authentication"
          onChange={(event) => setNewName(event.target.value)}
        />
      </Modal>

      <Modal
        open={Boolean(renaming)}
        title="Rename collection"
        onClose={() => setRenaming(null)}
        footer={
          <>
            <Button onClick={() => setRenaming(null)}>Cancel</Button>
            <Button
              tone="primary"
              icon="save"
              disabled={busy || !renaming?.name.trim()}
              onClick={() => void renameCollection()}
            >
              Rename
            </Button>
          </>
        }
      >
        <Input
          value={renaming?.name || ''}
          aria-label="Collection name"
          placeholder="Collection name"
          onChange={(event) => setRenaming((prev) => (
            prev ? { ...prev, name: event.target.value } : prev
          ))}
        />
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        title={deleteTarget ? `Delete ${deleteTarget.kind}` : 'Confirm deletion'}
        description={deleteTarget?.kind === 'folder'
          ? deleteTarget.requestIds.length
            ? `Delete folder “${deleteTarget.name}”? Its ${deleteTarget.requestIds.length} saved request${deleteTarget.requestIds.length === 1 ? '' : 's'} will also be permanently deleted.`
            : `Delete the empty folder “${deleteTarget.name}”?`
          : deleteTarget?.kind === 'collection'
            ? `Delete collection “${deleteTarget.name}”? Its ${deleteTarget.requestIds.length} saved request${deleteTarget.requestIds.length === 1 ? '' : 's'} will also be permanently deleted.`
            : deleteTarget?.kind === 'endpoint'
              ? `Delete saved request “${deleteTarget.name}”? This cannot be undone.`
              : undefined}
        onClose={() => { if (!busy) setDeleteTarget(null); }}
        footer={
          <>
            <Button disabled={busy} onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button tone="danger" icon="trash" disabled={busy || !deleteTarget} onClick={() => void confirmDelete()}>
              {deleteTarget ? `Delete ${deleteTarget.kind}` : 'Delete'}
            </Button>
          </>
        }
      >
        <p className="text-[12px] text-text-dim">Deleted items cannot be restored.</p>
      </Modal>

      <Modal
        open={confirmProject}
        title="Delete project"
        description={'This removes "' + (project?.name || '') + '" with every collection, request, case, and run.'}
        onClose={() => setConfirmProject(false)}
        footer={
          <>
            <Button onClick={() => setConfirmProject(false)}>Cancel</Button>
            <Button tone="danger" icon="trash" disabled={busy} onClick={() => void deleteProject()}>
              Delete project
            </Button>
          </>
        }
      >
        <p className="text-[12px] text-text-dim">This action cannot be undone.</p>
      </Modal>

      <Modal
        open={envModalOpen}
        title="Manage environments"
        description="Create environments with {{variable}} overrides. Active environment variables override collection variables."
        wide
        onClose={() => { setEnvModalOpen(false); setEnvEditing(null); }}
        footer={<Button onClick={() => { setEnvModalOpen(false); setEnvEditing(null); }}>Close</Button>}
      >
        <div className="grid gap-4 md:grid-cols-[14rem_minmax(0,1fr)]">
          <div className="flex flex-col gap-1.5 border-r border-line-soft pr-3">
            <Button
              small
              icon="plus"
              onClick={() => {
                setEnvEditing(null);
                setEnvDraftName('');
                setEnvRows([blankRow()]);
              }}
            >
              New environment
            </Button>
            {(project?.environments || []).map((env) => (
              <div key={env.id} className="flex items-center justify-between gap-1 rounded border border-line-soft px-2 py-1 text-[11.5px]">
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left font-medium text-text hover:text-accent"
                  onClick={() => {
                    setEnvEditing(env);
                    setEnvDraftName(env.name);
                    const rows = (env.variables || []).map((v) => ({
                      id: newId(),
                      key: String(v.key || ''),
                      value: String(v.value ?? ''),
                      type: v.type,
                      description: String(v.description || ''),
                      enabled: v.enabled !== false,
                    }));
                    setEnvRows(rows.length ? rows : [blankRow()]);
                  }}
                >
                  {env.name} {env.is_active ? '●' : ''}
                </button>
                <IconButton icon="trash" label={`Delete ${env.name}`} onClick={() => void deleteEnvironment(env.id)} />
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-2">
            <Field label={envEditing ? `Edit "${envEditing.name}"` : 'New environment name'}>
              <Input value={envDraftName} onChange={(e) => setEnvDraftName(e.target.value)} placeholder="e.g. Staging" />
            </Field>
            <RowEditor
              rows={envRows}
              onChange={setEnvRows}
              keyPlaceholder="Variable name"
              valuePlaceholder="Value"
            />
            <div className="flex justify-end">
              <Button tone="primary" small disabled={busy || !envDraftName.trim()} onClick={() => void saveEnvironment()}>
                {envEditing ? 'Update environment' : 'Create environment'}
              </Button>
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(colVarsModal)}
        title={`Collection variables — ${colVarsModal?.name || ''}`}
        description="Define {{variable}} defaults scoped to this collection."
        wide
        onClose={() => setColVarsModal(null)}
        footer={(
          <>
            <Button onClick={() => setColVarsModal(null)}>Cancel</Button>
            <Button tone="primary" icon="save" disabled={busy} onClick={() => void saveCollectionVars()}>
              Save variables
            </Button>
          </>
        )}
      >
        <RowEditor
          rows={colVarsRows}
          onChange={setColVarsRows}
          keyPlaceholder="Variable name"
          valuePlaceholder="Value"
        />
      </Modal>

      <Modal
        open={Boolean(colAuthModal)}
        title={`Collection authentication — ${colAuthModal?.name || ''}`}
        description="Requests set to Inherit from collection use this configuration at send time."
        wide
        onClose={() => setColAuthModal(null)}
        footer={(
          <>
            <Button onClick={() => setColAuthModal(null)}>Cancel</Button>
            <Button tone="primary" icon="save" disabled={busy} onClick={() => void saveCollectionAuth()}>
              Save authentication
            </Button>
          </>
        )}
      >
        <div className="flex flex-col gap-2">
          <Select
            value={colAuthDraft.mode}
            aria-label="Collection auth type"
            title="Authentication inherited by requests in this collection."
            className="h-8 w-48"
            onChange={(event) => setColAuthDraft((current) => ({
              ...current,
              mode: event.target.value as CollectionAuth['mode'],
            }))}
          >
            <option value="none">No auth</option>
            <option value="bearer">Bearer token</option>
            <option value="basic">Basic auth</option>
            <option value="apiKey">API key</option>
          </Select>

          {colAuthDraft.mode === 'bearer' ? (
            <VariableInput
              value={colAuthDraft.token || ''}
              aria-label="Collection bearer token"
              placeholder="Token"
              project={project}
              collectionId={colAuthModal?.id}
              onSaved={applyProjectVariableUpdate}
              onChange={(token) => setColAuthDraft((current) => ({ ...current, token }))}
            />
          ) : null}

          {colAuthDraft.mode === 'basic' ? (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <VariableInput
                value={colAuthDraft.username || ''}
                aria-label="Collection basic username"
                placeholder="Username"
                project={project}
                collectionId={colAuthModal?.id}
                onSaved={applyProjectVariableUpdate}
                onChange={(username) => setColAuthDraft((current) => ({ ...current, username }))}
              />
              <Input
                type="password"
                value={colAuthDraft.password || ''}
                aria-label="Collection basic password"
                placeholder="Password"
                className="font-mono"
                onChange={(event) => setColAuthDraft((current) => ({ ...current, password: event.target.value }))}
              />
            </div>
          ) : null}

          {colAuthDraft.mode === 'apiKey' ? (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <VariableInput
                value={colAuthDraft.apiKeyHeader || ''}
                aria-label="Collection API key header"
                placeholder="X-API-Key"
                project={project}
                collectionId={colAuthModal?.id}
                onSaved={applyProjectVariableUpdate}
                onChange={(apiKeyHeader) => setColAuthDraft((current) => ({ ...current, apiKeyHeader }))}
              />
              <VariableInput
                value={colAuthDraft.apiKey || ''}
                aria-label="Collection API key"
                placeholder="Key"
                project={project}
                collectionId={colAuthModal?.id}
                onSaved={applyProjectVariableUpdate}
                onChange={(apiKey) => setColAuthDraft((current) => ({ ...current, apiKey }))}
              />
            </div>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={Boolean(folderModal)}
        title={folderModal?.folder ? 'Rename folder' : 'New folder'}
        onClose={() => setFolderModal(null)}
        footer={(
          <>
            <Button onClick={() => setFolderModal(null)}>Cancel</Button>
            <Button tone="primary" icon="save" disabled={busy || !folderNameInput.trim()} onClick={() => void saveFolder()}>
              Save
            </Button>
          </>
        )}
      >
        <Input
          value={folderNameInput}
          aria-label="Folder name"
          placeholder="e.g. Auth endpoints"
          onChange={(e) => setFolderNameInput(e.target.value)}
        />
      </Modal>

      <Modal
        open={saveRespOpen}
        title="Save response example"
        onClose={() => setSaveRespOpen(false)}
        footer={(
          <>
            <Button onClick={() => setSaveRespOpen(false)}>Cancel</Button>
            <Button tone="primary" icon="save" disabled={busy} onClick={() => void confirmSaveResponse()}>
              Save response
            </Button>
          </>
        )}
      >
        <Field label="Response name">
          <Input
            value={saveRespName}
            onChange={(e) => setSaveRespName(e.target.value)}
            placeholder="e.g. 200 OK - Valid User"
          />
        </Field>
      </Modal>

      <Modal
        open={promptSaveFirstOpen}
        title="Save endpoint first"
        description="This request has not been saved to a collection yet. Save the endpoint before saving its response."
        onClose={() => setPromptSaveFirstOpen(false)}
        footer={(
          <>
            <Button onClick={() => setPromptSaveFirstOpen(false)}>Cancel</Button>
            <Button
              tone="primary"
              icon="save"
              disabled={!active?.collectionId || !active?.url.trim() || busy}
              onClick={async () => {
                setPromptSaveFirstOpen(false);
                await saveDraft();
              }}
            >
              Save endpoint now
            </Button>
          </>
        )}
      >
        <p className="text-[12px] text-text-dim">
          {!active?.collectionId
            ? 'Select a collection in the request header, then click Save endpoint now.'
            : 'Click "Save endpoint now" to persist this endpoint, then click Save response again.'}
        </p>
      </Modal>
      <LoadingModal
        open={Boolean(longTaskLabel) && progressVisible}
        title={longTaskLabel || 'Working'}
        description="This can take a moment. You can close this window and check the task status on this page."
        onClose={() => setProgressVisible(false)}
      />
      {longTaskLabel && !progressVisible ? (
        <TaskProgressStatus label={longTaskLabel + ' is in progress'} onClick={() => setProgressVisible(true)} />
      ) : null}
    </PageShell>
  );
}
