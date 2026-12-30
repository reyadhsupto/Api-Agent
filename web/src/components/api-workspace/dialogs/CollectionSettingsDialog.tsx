'use client';

import React, { useState } from 'react';

import { Button, Input, Modal, Notice, Select, Tabs } from '@/components/ui/primitives';
import VariableInput from '@/components/ui/VariableInput';
import type { Collection, CollectionAuth, Project, RequestScripts } from '@/types/api';

import { AUTH_LABELS, variableRows, type Row } from '../draft';
import RowEditor, { type VariableSaver } from '../RowEditor';
import ScriptEditor from '../ScriptEditor';
import { reasonText } from './NameDialog';

/** Settings of one collection as edited in the dialog. */
interface SettingsForm {
  rows: Row[];
  auth: CollectionAuth;
  scripts: { pre_request: string; post_response: string };
}

/** Load a collection's variables and auth into the form. */
function formFor(collection: Collection): SettingsForm {
  return {
    rows: variableRows(collection.variables),
    auth: { mode: collection.auth?.mode || 'none', ...collection.auth },
    scripts: {
      pre_request: String(collection.scripts?.pre_request || ''),
      post_response: String(collection.scripts?.post_response || ''),
    },
  };
}

/** Drop empty credential fields so only what was entered is stored. */
function cleanAuth(auth: CollectionAuth): CollectionAuth {
  return {
    mode: auth.mode,
    ...(auth.token ? { token: auth.token } : {}),
    ...(auth.username ? { username: auth.username } : {}),
    ...(auth.password ? { password: auth.password } : {}),
    ...(auth.apiKeyHeader ? { apiKeyHeader: auth.apiKeyHeader } : {}),
    ...(auth.apiKey ? { apiKey: auth.apiKey } : {}),
  };
}

/**
 * Edit one collection's {{variable}} defaults, the auth its requests
 * inherit, and the scripts that run around each of its requests, in tabs
 * saved together.
 *
 * @param props - The collection being edited (or null when closed), project, and save handlers that throw on failure.
 * @returns Dialog element, or nothing while closed.
 */
export default function CollectionSettingsDialog({
  collection,
  initialTab = 'variables',
  project,
  onSaved,
  onSaveVariables,
  onSaveAuth,
  onSaveScripts,
  onClose,
}: {
  collection: Collection | null;
  initialTab?: 'variables' | 'auth' | 'scripts';
  project: Project;
  onSaved: VariableSaver;
  onSaveVariables: (collectionId: string, rows: Row[]) => Promise<void>;
  onSaveAuth: (collectionId: string, auth: CollectionAuth) => Promise<void>;
  onSaveScripts: (collectionId: string, scripts: RequestScripts) => Promise<void>;
  onClose: () => void;
}) {
  const [shownFor, setShownFor] = useState<string | null>(null);
  const [tab, setTab] = useState<string>(initialTab);
  const [form, setForm] = useState<SettingsForm>({ rows: [], auth: { mode: 'none' }, scripts: { pre_request: '', post_response: '' } });
  const [initial, setInitial] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the collection each time the dialog opens for one.
  const openId = collection?.id ?? null;
  if (openId !== shownFor) {
    setShownFor(openId);
    if (collection) {
      const loaded = formFor(collection);
      setForm(loaded);
      setInitial(JSON.stringify({ rows: loaded.rows.filter((row) => row.key.trim()), auth: cleanAuth(loaded.auth), scripts: loaded.scripts }));
      setTab(initialTab);
      setError(null);
    }
  }

  const rows = form.rows.filter((row) => row.key.trim());
  const auth = cleanAuth(form.auth);
  const before = initial ? JSON.parse(initial) as { rows: Row[]; auth: CollectionAuth; scripts: SettingsForm['scripts'] } : null;
  const varsChanged = Boolean(before) && JSON.stringify(rows) !== JSON.stringify(before?.rows);
  const authChanged = Boolean(before) && JSON.stringify(auth) !== JSON.stringify(before?.auth);
  const scriptsChanged = Boolean(before) && JSON.stringify(form.scripts) !== JSON.stringify(before?.scripts);
  const scriptCount = [form.scripts.pre_request, form.scripts.post_response].filter((code) => code.trim()).length;

  /** Save whichever parts changed. */
  const save = async () => {
    if (!collection || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (varsChanged) await onSaveVariables(collection.id, rows);
      if (authChanged) await onSaveAuth(collection.id, auth);
      if (scriptsChanged) await onSaveScripts(collection.id, form.scripts);
      onClose();
    } catch (reason) {
      setError(reasonText(reason));
    } finally {
      setBusy(false);
    }
  };

  /** Patch the auth form. */
  const patchAuth = (patch: Partial<CollectionAuth>) => setForm((current) => ({ ...current, auth: { ...current.auth, ...patch } }));

  return (
    <Modal
      open={Boolean(collection)}
      title={'Collection settings: ' + (collection?.name || '')}
      description="Defaults shared by every request in this collection."
      wide
      onClose={() => { if (!busy) onClose(); }}
      footer={(
        <>
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button tone="primary" icon="save" loading={busy} disabled={busy || (!varsChanged && !authChanged && !scriptsChanged)} onClick={() => void save()}>
            Save changes
          </Button>
        </>
      )}
    >
      <Tabs
        value={tab}
        onChange={setTab}
        className="mb-3"
        tabs={[
          { id: 'variables', label: 'Variables', badge: rows.length || undefined },
          { id: 'auth', label: 'Auth', badge: form.auth.mode === 'none' ? undefined : AUTH_LABELS[form.auth.mode] },
          { id: 'scripts', label: 'Scripts', badge: scriptCount || undefined },
        ]}
      />
      {tab === 'variables' ? (
        <div className="flex flex-col gap-2">
          <p className="text-caption text-text-mute">{'Used by {{name}} placeholders. An active environment overrides these values.'}</p>
          <RowEditor
            rows={form.rows}
            onChange={(next) => setForm((current) => ({ ...current, rows: next }))}
            keyPlaceholder="Variable name"
            valuePlaceholder="Value"
          />
        </div>
      ) : tab === 'scripts' ? (
        <ScriptEditor
          preRequest={form.scripts.pre_request}
          postResponse={form.scripts.post_response}
          rows={14}
          onChange={(phase, value) => setForm((current) => ({
            ...current,
            scripts: { ...current.scripts, [phase === 'pre' ? 'pre_request' : 'post_response']: value },
          }))}
          note="Runs before or after every request in this collection, ahead of the request's own script."
        />
      ) : (
        <div className="flex max-w-2xl flex-col gap-2">
          <p className="text-caption text-text-mute">Requests whose auth is set to Inherit use this at send time.</p>
          <div className="w-56">
            <Select
              value={form.auth.mode}
              aria-label="Collection auth type"
              className="!h-8"
              onChange={(event) => patchAuth({ mode: event.target.value as CollectionAuth['mode'] })}
            >
              <option value="none">No auth</option>
              <option value="bearer">Bearer token</option>
              <option value="basic">Basic auth</option>
              <option value="apiKey">API key</option>
            </Select>
          </div>
          {form.auth.mode === 'bearer' ? (
            <VariableInput
              value={form.auth.token || ''}
              heightClass="h-8"
              aria-label="Collection bearer token"
              placeholder="Token"
              project={project}
              collectionId={collection?.id}
              onSaved={onSaved}
              onChange={(token) => patchAuth({ token })}
            />
          ) : null}
          {form.auth.mode === 'basic' ? (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <VariableInput
                value={form.auth.username || ''}
                heightClass="h-8"
                aria-label="Collection basic username"
                placeholder="Username"
                project={project}
                collectionId={collection?.id}
                onSaved={onSaved}
                onChange={(username) => patchAuth({ username })}
              />
              <Input
                type="password"
                value={form.auth.password || ''}
                aria-label="Collection basic password"
                placeholder="Password"
                className="!h-8 font-mono"
                onChange={(event) => patchAuth({ password: event.target.value })}
              />
            </div>
          ) : null}
          {form.auth.mode === 'apiKey' ? (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <VariableInput
                value={form.auth.apiKeyHeader || ''}
                heightClass="h-8"
                aria-label="Collection API key header"
                placeholder="X-API-Key"
                project={project}
                collectionId={collection?.id}
                onSaved={onSaved}
                onChange={(apiKeyHeader) => patchAuth({ apiKeyHeader })}
              />
              <VariableInput
                value={form.auth.apiKey || ''}
                heightClass="h-8"
                aria-label="Collection API key"
                placeholder="Key"
                project={project}
                collectionId={collection?.id}
                onSaved={onSaved}
                onChange={(apiKey) => patchAuth({ apiKey })}
              />
            </div>
          ) : null}
        </div>
      )}
      {error ? <div className="mt-3"><Notice tone="bad" inline>{error}</Notice></div> : null}
    </Modal>
  );
}
