'use client';

import React, { useMemo } from 'react';

import AssertionsEditor, { countEnabled } from '@/components/ui/AssertionsEditor';
import Icon from '@/components/ui/Icon';
import {
  Button, Checkbox, IconButton, Input, Menu, Select, Tabs, cx, type MenuItem,
} from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import VariableInput, { VariableTextarea } from '@/components/ui/VariableInput';
import { resolveVariableDetails } from '@/lib/http-client';
import type { Collection, HttpMethod, Project, RequestBodyField } from '@/types/api';

import { AUTH_LABELS, BODY_TYPES, METHODS, emptyBodyField, type Draft } from './draft';
import Popover, { POPOVER_ITEM } from './Popover';
import RowEditor, { type VariableSaver } from './RowEditor';
import ScriptEditor from './ScriptEditor';
import { collectRequestVariables, resolvedUrlParts } from './variables';
import VariablesPanel from './VariablesPanel';

/** Whether a variable has a value in the active environment or the collection. */
function hasValue(project: Project, collectionId: string | undefined, name: string): boolean {
  return resolveVariableDetails(project, collectionId, name).source !== 'unset';
}

/** How Send reaches the target API. */
export type SendMode = 'direct' | 'proxy';

const SEND_MODES: Array<{ id: SendMode; label: string; detail: string }> = [
  { id: 'direct', label: 'Direct (browser)', detail: 'Calls the API from this browser. Falls back to the proxy when CORS blocks it.' },
  { id: 'proxy', label: 'Backend proxy', detail: 'Calls the API from the server, for private networks and CORS-blocked APIs.' },
];

/** Classes for the borderless pickers and name field in the breadcrumb row. */
const CRUMB = cx(
  'h-7 min-w-0 rounded-md border border-transparent bg-transparent px-1.5 text-caption text-text-dim',
  'hover:border-line hover:bg-hover focus:border-accent focus:bg-panel-alt focus:outline-none focus:ring-2 focus:ring-accent/25',
);

/**
 * Render the editor for the active request tab.
 *
 * The top two rows hold where the request is saved (collection, folder,
 * name, state) and what it sends (method, URL, Send, Save). The tab content
 * below scrolls on its own.
 *
 * @param props - Draft, project context, handlers, and display state.
 * @returns Request editor element.
 */
export default function RequestEditor({
  draft,
  project,
  collections,
  activeCollection,
  sendMode,
  onSendModeChange,
  onSend,
  onSave,
  onRunChecks,
  menuItems,
  update,
  onSaved,
  saving,
  curlPending,
  onPasteCurl,
  tab,
  onTabChange,
  bodyJsonValid,
  authPreview,
  onBeautify,
  onCopyBody,
  authNotice,
  onDismissAuthNotice,
  sendShortcut,
  saveShortcut,
}: {
  draft: Draft;
  project: Project;
  collections: Collection[];
  activeCollection?: Collection;
  sendMode: SendMode;
  onSendModeChange: (mode: SendMode) => void;
  onSend: () => void;
  onSave: () => void;
  onRunChecks: () => void;
  menuItems: MenuItem[];
  update: (patch: Partial<Draft>) => void;
  onSaved: VariableSaver;
  saving: boolean;
  curlPending: boolean;
  onPasteCurl: (text: string) => void;
  tab: string;
  onTabChange: (tab: string) => void;
  bodyJsonValid: boolean;
  authPreview: [string, string] | null;
  onBeautify: () => void;
  onCopyBody: () => void;
  authNotice: boolean;
  onDismissAuthNotice: () => void;
  sendShortcut: string;
  saveShortcut: string;
}) {
  const folders = activeCollection?.folders || [];
  const canSave = !saving && Boolean(draft.collectionId) && Boolean(draft.url.trim());
  const bodyLabel = BODY_TYPES.find((item) => item.value === draft.bodyType)?.short;
  const status = draft.busy ? 'Sending' : !draft.savedId ? 'Not saved' : draft.dirty ? 'Unsaved changes' : 'Saved';

  const usedVariables = useMemo(() => collectRequestVariables(draft, activeCollection), [draft, activeCollection]);
  const unsetCount = usedVariables.filter((item) => !hasValue(project, draft.collectionId, item.name)).length;
  const showPreview = /\{\{/.test(draft.url) || draft.query.some((row) => row.enabled && row.key.trim());
  const preview = useMemo(() => (showPreview ? resolvedUrlParts(draft, project) : null), [showPreview, draft, project]);

  /** Copy the URL Send will call, with variable values filled in. */
  const copyResolvedUrl = async () => {
    if (!preview) return;
    try {
      await navigator.clipboard.writeText(preview.text);
      showToast('Copied the resolved URL.', 'success');
    } catch {
      showToast('Could not copy the URL.', 'error');
    }
  };

  /** Patch one form-body field. */
  const patchField = (id: string, patch: Partial<RequestBodyField>) => {
    update({ bodyFields: draft.bodyFields.map((item) => (item.id === id ? { ...item, ...patch } : item)) });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex shrink-0 flex-col gap-1.5 px-3 pt-2">
        <div className="flex min-w-0 items-center gap-0.5">
          <select
            value={draft.collectionId || ''}
            aria-label="Collection"
            title="Collection the request is saved in."
            className={cx(CRUMB, 'max-w-[11rem] shrink cursor-pointer truncate font-semibold')}
            onChange={(event) => update({ collectionId: event.target.value || undefined, folderId: null })}
          >
            <option value="">Choose a collection</option>
            {collections.map((collection) => <option key={collection.id} value={collection.id}>{collection.name}</option>)}
          </select>
          {folders.length ? (
            <>
              <span aria-hidden="true" className="text-text-mute">/</span>
              <select
                value={draft.folderId || ''}
                aria-label="Folder"
                title="Folder inside the collection. Applied when you save."
                className={cx(CRUMB, 'max-w-[9rem] shrink cursor-pointer truncate')}
                onChange={(event) => update({ folderId: event.target.value || null })}
              >
                <option value="">No folder</option>
                {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
              </select>
            </>
          ) : null}
          <span aria-hidden="true" className="text-text-mute">/</span>
          <input
            value={draft.name}
            aria-label="Request name"
            title="Name shown in collections, test cases, and run history."
            placeholder="Request name"
            className={cx(CRUMB, 'min-w-[6rem] flex-1 text-body-sm font-semibold text-text')}
            onChange={(event) => update({ name: event.target.value })}
          />
          <span
            className={cx(
              'ml-2 inline-flex shrink-0 items-center gap-1.5 text-caption',
              draft.dirty || !draft.savedId ? 'text-text-dim' : 'text-text-mute',
            )}
          >
            {draft.dirty ? <span aria-hidden="true" className="h-1.5 w-1.5 rounded-pill bg-accent" /> : null}
            {status}
          </span>
          <Menu label="Request actions" items={menuItems} />
        </div>

        <div className="flex min-w-0 items-center gap-1.5">
          <div className="w-[6.5rem] shrink-0">
            <Select
              value={draft.method}
              aria-label="Method"
              title="HTTP method."
              className="font-mono font-bold"
              onChange={(event) => update({ method: event.target.value as HttpMethod })}
            >
              {METHODS.map((method) => <option key={method} value={method}>{method}</option>)}
            </Select>
          </div>
          <div className="min-w-0 flex-1">
            <VariableInput
              value={draft.url}
              aria-label="Request URL"
              title={'Request URL. Paste a cURL command to fill the whole request. ' + sendShortcut + ' sends.'}
              placeholder="https://api.example.com/resource, or paste a cURL command"
              project={project}
              collectionId={draft.collectionId}
              onSaved={onSaved}
              onSubmit={onSend}
              onPaste={(event) => {
                const pasted = event.clipboardData.getData('text/plain');
                if (!/^\s*curl(?:\.exe)?(?:\s|$)/i.test(pasted)) return;
                event.preventDefault();
                onPasteCurl(pasted);
              }}
              onChange={(url) => update({ url })}
            />
          </div>
          <div className="flex shrink-0 items-stretch">
            <Button
              tone="primary"
              icon="send"
              loading={draft.busy}
              disabled={draft.busy || !draft.url.trim()}
              title={'Send (' + sendShortcut + ')'}
              className="rounded-r-none"
              onClick={onSend}
            >
              Send
            </Button>
            <Popover
              label="Send mode"
              width="w-72"
              trigger={(props) => (
                <button
                  type="button"
                  {...props}
                  aria-label={'Send mode: ' + (sendMode === 'direct' ? 'Direct' : 'Proxy')}
                  title="Choose how Send reaches the API"
                  className="inline-flex h-9 items-center gap-1 rounded-r-md border border-accent-fill border-l-black/20 bg-accent-fill px-2 text-micro font-semibold text-on-accent hover:bg-accent-fill-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
                >
                  {sendMode === 'direct' ? 'Direct' : 'Proxy'}
                  <Icon name="chevronDown" size={12} />
                </button>
              )}
            >
              {(close) => SEND_MODES.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sendMode === mode.id}
                  className={cx(POPOVER_ITEM, 'items-start')}
                  onClick={() => {
                    onSendModeChange(mode.id);
                    close();
                  }}
                >
                  <span className="mt-0.5 w-3.5 shrink-0 text-accent">
                    {sendMode === mode.id ? <Icon name="check" size={13} /> : null}
                  </span>
                  <span className="min-w-0">
                    <span className="block font-semibold">{mode.label}</span>
                    <span className="block text-caption text-text-mute">{mode.detail}</span>
                  </span>
                </button>
              ))}
            </Popover>
          </div>
          <Button icon="save" disabled={!canSave} title={'Save (' + saveShortcut + ')' + (draft.collectionId ? '' : ': choose a collection first')} onClick={onSave}>
            Save
          </Button>
        </div>

        {preview && draft.url.trim() ? (
          <div className="flex min-w-0 items-center gap-1.5 pl-[6.875rem]" title="The URL Send will call, with the current variable values filled in.">
            <Icon name="route" size={12} className="shrink-0 text-text-mute" />
            <p className="min-w-0 truncate font-mono text-caption text-text-dim" aria-label="Resolved URL">
              {preview.parts.map((part, index) => (
                <span
                  key={index}
                  title={part.name ? `{{${part.name}}}` : undefined}
                  className={cx(
                    part.kind === 'value' && 'text-ok',
                    part.kind === 'masked' && 'text-ok tracking-tight',
                    part.kind === 'unset' && 'rounded-[3px] bg-warn/20 px-0.5 font-semibold text-warn',
                  )}
                >
                  {part.text}
                </span>
              ))}
            </p>
            {unsetCount ? (
              <button
                type="button"
                className="shrink-0 rounded px-1 text-caption font-semibold text-warn hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                onClick={() => onTabChange('variables')}
              >
                {unsetCount} not set
              </button>
            ) : null}
            <IconButton icon="copy" label="Copy resolved URL" className="!h-6 !w-6 shrink-0" onClick={() => void copyResolvedUrl()} />
          </div>
        ) : null}

        {curlPending ? (
          <p className="flex items-center gap-1.5 text-caption text-text-mute" role="status">
            <span aria-hidden="true" className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-accent border-r-transparent" />
            cURL detected. The fields fill in after a short pause.
          </p>
        ) : null}

        {authNotice ? (
          <div className="flex items-center gap-2 rounded-md border border-info/40 bg-info-soft px-2.5 py-1.5 text-caption text-text">
            <Icon name="lock" size={13} className="shrink-0 text-info" />
            <span className="min-w-0 flex-1">Re-enter auth for restored tabs. Credentials typed into a tab are not kept across reloads.</span>
            <IconButton icon="close" label="Dismiss" className="!h-6 !w-6" onClick={onDismissAuthNotice} />
          </div>
        ) : null}

        <Tabs
          value={tab}
          onChange={onTabChange}
          className="-mx-3 px-2"
          tabs={[
            { id: 'params', label: 'Params', badge: draft.query.filter((row) => row.key && row.enabled).length || undefined },
            { id: 'headers', label: 'Headers', badge: draft.headers.filter((row) => row.key && row.enabled).length || undefined },
            { id: 'body', label: 'Body', badge: draft.includeBody ? bodyLabel : undefined },
            { id: 'auth', label: 'Auth', badge: draft.authType === 'none' ? undefined : AUTH_LABELS[draft.authType] },
            { id: 'checks', label: 'Checks', badge: countEnabled(draft.assertions) || undefined },
            {
              id: 'scripts',
              label: 'Scripts',
              badge: [draft.preRequestScript, draft.postResponseScript].filter((code) => code.trim()).length || undefined,
            },
            {
              id: 'variables',
              label: 'Variables',
              badge: usedVariables.length
                ? (unsetCount ? <span className="font-semibold text-warn">{unsetCount} not set</span> : usedVariables.length)
                : undefined,
            },
          ]}
        />
      </div>

      <div className="aa-scroll min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {tab === 'params' ? (
          <RowEditor
            rows={draft.query}
            onChange={(query) => update({ query })}
            keyPlaceholder="Query key"
            valuePlaceholder="Value"
            project={project}
            collectionId={draft.collectionId}
            onSaved={onSaved}
            onSubmit={onSend}
            showDescription
            hint="Merged into the URL when sent."
          />
        ) : null}

        {tab === 'headers' ? (
          <RowEditor
            rows={draft.headers}
            onChange={(headers) => update({ headers })}
            keyPlaceholder="Header"
            valuePlaceholder="Value"
            project={project}
            collectionId={draft.collectionId}
            onSaved={onSaved}
            onSubmit={onSend}
            showDescription
            hint="An Authorization header here overrides the Auth tab."
          />
        ) : null}

        {tab === 'body' ? (
          <div className="flex flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <label className="inline-flex shrink-0 items-center gap-1.5 text-caption font-semibold text-text-dim">
                <Checkbox
                  checked={draft.includeBody}
                  onChange={(event) => update({ includeBody: event.target.checked })}
                />
                Send a body
              </label>
              <div className="w-48 shrink-0">
                <Select
                  value={draft.bodyType}
                  aria-label="Body type"
                  title="JSON, text, XML, URL-encoded form, or multipart form data."
                  className="!h-7 text-caption"
                  disabled={!draft.includeBody}
                  onChange={(event) => update({ bodyType: event.target.value as Draft['bodyType'] })}
                >
                  {BODY_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
                </Select>
              </div>
              {draft.bodyType === 'json' && draft.includeBody ? (
                <span className={cx('text-caption font-semibold', bodyJsonValid ? 'text-text-mute' : 'text-bad')}>
                  {bodyJsonValid ? 'Valid JSON' : 'Invalid JSON: sent as raw text'}
                </span>
              ) : null}
              <span className="ml-auto flex items-center gap-1">
                {draft.bodyType === 'json' ? (
                  <Button small tone="ghost" icon="code" disabled={!draft.includeBody} onClick={onBeautify}>Beautify</Button>
                ) : null}
                <IconButton icon="copy" label="Copy request body" disabled={!draft.includeBody || !draft.body} onClick={onCopyBody} />
              </span>
            </div>
            {draft.bodyType === 'urlencoded' || draft.bodyType === 'multipart' ? (
              <div className="flex flex-col gap-1" aria-label="Form body fields">
                {draft.bodyFields.map((field, index) => (
                  <div key={field.id} className="grid min-w-0 grid-cols-[auto_minmax(5rem,1fr)_minmax(6rem,1.4fr)_auto] items-center gap-1">
                    <Checkbox
                      checked={field.enabled}
                      aria-label={'Enable form field ' + String(index + 1)}
                      className="mx-1"
                      disabled={!draft.includeBody}
                      onChange={(event) => patchField(field.id, { enabled: event.target.checked })}
                    />
                    <Input
                      value={field.key}
                      aria-label="Form field name"
                      placeholder="Key"
                      className="!h-8 min-w-0 font-mono"
                      disabled={!draft.includeBody}
                      onChange={(event) => patchField(field.id, { key: event.target.value })}
                    />
                    {draft.bodyType === 'multipart' ? (
                      <div className="flex min-w-0 items-center gap-1">
                        <div className="w-[4.75rem] shrink-0">
                          <Select
                            value={field.kind}
                            aria-label="Multipart field type"
                            className="!h-8 px-1.5 text-caption"
                            disabled={!draft.includeBody}
                            onChange={(event) => patchField(field.id, { kind: event.target.value as RequestBodyField['kind'] })}
                          >
                            <option value="text">Text</option>
                            <option value="file">File</option>
                          </Select>
                        </div>
                        {field.kind === 'file' ? (
                          <input
                            key={field.id + ':' + String(draft.bodyFiles[field.id]?.name || '')}
                            type="file"
                            aria-label={'Select file for ' + (field.key || 'multipart field')}
                            className="min-w-0 flex-1 text-micro text-text-dim"
                            disabled={!draft.includeBody}
                            onChange={(event) => {
                              const file = event.target.files?.[0];
                              if (file) update({ bodyFiles: { ...draft.bodyFiles, [field.id]: file } });
                            }}
                          />
                        ) : (
                          <VariableInput
                            value={field.value}
                            heightClass="h-8"
                            aria-label="Form field value"
                            placeholder="Value"
                            project={project}
                            collectionId={draft.collectionId}
                            onSaved={onSaved}
                            onChange={(value) => patchField(field.id, { value })}
                          />
                        )}
                      </div>
                    ) : (
                      <VariableInput
                        value={field.value}
                        heightClass="h-8"
                        aria-label="Form field value"
                        placeholder="Value"
                        project={project}
                        collectionId={draft.collectionId}
                        onSaved={onSaved}
                        onChange={(value) => patchField(field.id, { value })}
                      />
                    )}
                    <IconButton
                      icon="close"
                      label="Remove form field"
                      onClick={() => update({
                        bodyFields: draft.bodyFields.filter((item) => item.id !== field.id),
                        bodyFiles: Object.fromEntries(Object.entries(draft.bodyFiles).filter(([id]) => id !== field.id)),
                      })}
                    />
                  </div>
                ))}
                <div className="mt-0.5 flex flex-wrap items-center gap-2">
                  <Button small tone="ghost" icon="plus" disabled={!draft.includeBody} onClick={() => update({ bodyFields: [...draft.bodyFields, emptyBodyField()] })}>
                    Add field
                  </Button>
                  {draft.bodyType === 'multipart' ? (
                    <span className="text-caption text-text-mute">Files are picked for each send and are not saved with the request.</span>
                  ) : null}
                </div>
              </div>
            ) : (
              <VariableTextarea
                rows={12}
                aria-label="Request body"
                title="Request payload. JSON is parsed before sending when JSON is selected."
                placeholder={draft.includeBody ? '{"key": "value"}' : 'Turn on "Send a body" to edit the payload.'}
                value={draft.body}
                disabled={!draft.includeBody}
                project={project}
                collectionId={draft.collectionId}
                onSaved={onSaved}
                onSubmit={onSend}
                onChange={(body) => update({ body })}
              />
            )}
          </div>
        ) : null}

        {tab === 'auth' ? (
          <div className="flex max-w-3xl flex-col gap-2">
            <div className="w-56">
              <Select
                value={draft.authType}
                aria-label="Auth type"
                title="Request authentication, or inherit it from the collection."
                className="!h-8"
                onChange={(event) => update({ authType: event.target.value as Draft['authType'] })}
              >
                <option value="inherit">Inherit from collection</option>
                <option value="none">No auth</option>
                <option value="bearer">Bearer token</option>
                <option value="basic">Basic auth</option>
                <option value="apiKey">API key</option>
              </Select>
            </div>

            {draft.authType === 'inherit' ? (
              <p className="rounded-md border border-line-soft bg-panel-alt px-2.5 py-1.5 text-caption text-text-dim">
                {activeCollection?.auth && activeCollection.auth.mode !== 'none'
                  ? `Using ${AUTH_LABELS[activeCollection.auth.mode] || activeCollection.auth.mode} auth from ${activeCollection.name}.`
                  : 'The collection has no auth configured.'}
                {' '}Set it under the collection menu, Variables, auth and scripts.
              </p>
            ) : null}

            {draft.authType === 'bearer' ? (
              <VariableInput
                value={draft.token}
                heightClass="h-8"
                aria-label="Bearer token"
                placeholder="Token"
                project={project}
                collectionId={draft.collectionId}
                onSaved={onSaved}
                onSubmit={onSend}
                onChange={(token) => update({ token })}
              />
            ) : null}

            {draft.authType === 'basic' ? (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <VariableInput
                  value={draft.username}
                  heightClass="h-8"
                  aria-label="Basic username"
                  placeholder="Username"
                  project={project}
                  collectionId={draft.collectionId}
                  onSaved={onSaved}
                  onSubmit={onSend}
                  onChange={(username) => update({ username })}
                />
                <Input
                  type="password"
                  value={draft.password}
                  aria-label="Basic password"
                  placeholder="Password"
                  className="!h-8 font-mono"
                  onChange={(event) => update({ password: event.target.value })}
                />
              </div>
            ) : null}

            {draft.authType === 'apiKey' ? (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <VariableInput
                  value={draft.apiKeyHeader}
                  heightClass="h-8"
                  aria-label="API key header"
                  placeholder="X-API-Key"
                  project={project}
                  collectionId={draft.collectionId}
                  onSaved={onSaved}
                  onSubmit={onSend}
                  onChange={(apiKeyHeader) => update({ apiKeyHeader })}
                />
                <VariableInput
                  value={draft.apiKey}
                  heightClass="h-8"
                  aria-label="API key"
                  placeholder="Key"
                  project={project}
                  collectionId={draft.collectionId}
                  onSaved={onSaved}
                  onSubmit={onSend}
                  onChange={(apiKey) => update({ apiKey })}
                />
              </div>
            ) : null}

            <p className="aa-wrap-anywhere font-mono text-caption text-text-mute">
              {authPreview
                ? authPreview[0] + ': ' + (authPreview[0].toLowerCase() === 'authorization' ? authPreview[1].slice(0, 12) + '...' : '***')
                : 'No auth header will be added.'}
            </p>
            <p className="text-caption text-text-mute">
              Credentials typed here stay in this browser tab; only the resulting header is sent.
            </p>
          </div>
        ) : null}

        {tab === 'variables' ? (
          <VariablesPanel
            variables={usedVariables}
            project={project}
            collection={activeCollection}
            onSaved={onSaved}
            onOpenTab={onTabChange}
          />
        ) : null}

        {tab === 'scripts' ? (
          <ScriptEditor
            preRequest={draft.preRequestScript}
            postResponse={draft.postResponseScript}
            onChange={(phase, value) => update(phase === 'pre' ? { preRequestScript: value } : { postResponseScript: value })}
            note={(activeCollection?.scripts?.pre_request?.trim() || activeCollection?.scripts?.post_response?.trim())
              ? 'Collection scripts run first. Scripts run in this browser when you click Send.'
              : 'Scripts run in this browser when you click Send.'}
          />
        ) : null}

        {tab === 'checks' ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button small icon="check" disabled={draft.busy || !draft.url.trim()} onClick={onRunChecks}>
                Run checks
              </Button>
              <span className="text-caption text-text-mute">Sends the request and evaluates the enabled checks.</span>
            </div>
            <AssertionsEditor
              value={draft.assertions}
              onChange={(assertions) => update({ assertions })}
              hint="run against a fresh response"
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
