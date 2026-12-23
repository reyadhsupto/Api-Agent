'use client';

import React, { useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Badge, Button, IconButton, Input, Segmented, cx } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { displayVariableValue, saveProjectVariable } from '@/components/ui/VariableInput';
import { isSensitiveVariable, resolveVariableDetails, variableLayers } from '@/lib/http-client';
import type { Collection, Project } from '@/types/api';

import type { VariableSaver } from './RowEditor';
import type { UsedVariable, VariablePlace } from './variables';

/** Request tab each place opens, so a chip can jump to where the variable is used. */
const PLACE_TAB: Record<VariablePlace, string | null> = {
  URL: null,
  Params: 'params',
  Headers: 'headers',
  Body: 'body',
  Auth: 'auth',
  'Collection auth': 'auth',
};

/**
 * Render one variable: its current value, where it comes from, where the
 * request uses it, and an inline form to change it.
 */
function VariableRow({
  variable,
  project,
  collectionId,
  onSaved,
  onOpenTab,
}: {
  variable: UsedVariable;
  project: Project;
  collectionId?: string;
  onSaved: VariableSaver;
  onOpenTab: (tab: string) => void;
}) {
  const { name } = variable;
  const detail = resolveVariableDetails(project, collectionId, name);
  const layers = variableLayers(project, collectionId, name);
  const activeEnv = (project.environments || []).find((env) => env.is_active) || null;
  const activeCol = collectionId ? (project.collections || []).find((col) => col.id === collectionId) || null : null;
  const sensitive = isSensitiveVariable(name);
  const unset = detail.source === 'unset';
  const [revealed, setRevealed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [scope, setScope] = useState<'environment' | 'collection'>('environment');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  /** Open the form on the scope the value comes from, or the environment when unset. */
  const startEdit = () => {
    const target = detail.source === 'collection' || !activeEnv ? 'collection' : 'environment';
    setScope(target);
    setDraft((target === 'environment' ? layers.environment?.value : layers.collection?.value) ?? '');
    setEditing(true);
  };

  /** Switch the scope being edited and load its value. */
  const chooseScope = (next: string) => {
    const target = next as 'environment' | 'collection';
    setScope(target);
    setDraft((target === 'environment' ? layers.environment?.value : layers.collection?.value) ?? '');
  };

  /** Store the value in the chosen scope. */
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await saveProjectVariable(project, scope, collectionId, name, draft);
      await onSaved(scope, result.scopeId, result.variables);
      showToast(`Saved {{${name}}} in ${scope === 'environment' ? activeEnv?.name : activeCol?.name}.`, 'success');
      setEditing(false);
    } catch (reason) {
      showToast(reason instanceof Error ? reason.message : 'Could not save the variable.', 'error');
    } finally {
      setBusy(false);
    }
  };

  /** Copy the current value. */
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(String(detail.value ?? ''));
      showToast(`Copied the value of {{${name}}}.`, 'success');
    } catch {
      showToast('Could not copy the value.', 'error');
    }
  };

  const scopeItems = [
    ...(activeEnv ? [{ id: 'environment', label: 'Env: ' + activeEnv.name }] : []),
    ...(activeCol ? [{ id: 'collection', label: 'Collection: ' + activeCol.name }] : []),
  ];
  const overridden = detail.source === 'environment' ? layers.collection : undefined;

  return (
    <li className={cx('border-b border-line-soft last:border-b-0', unset && 'bg-warn-soft/40')}>
      <div className="grid min-w-0 grid-cols-[minmax(7rem,1fr)_minmax(9rem,2fr)_5.75rem] items-center gap-x-3 gap-y-1 px-2.5 py-1.5 @3xl:grid-cols-[minmax(8rem,1fr)_minmax(10rem,2fr)_8.5rem_minmax(8rem,1fr)_5.75rem]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden="true" className={cx('h-1.5 w-1.5 shrink-0 rounded-pill', unset ? 'bg-warn' : 'bg-ok')} />
          <span className="truncate font-mono text-body-sm font-semibold text-text" title={`{{${name}}}`}>{name}</span>
        </div>

        <div className="flex min-w-0 flex-col">
          {unset ? (
            <span className="text-caption font-semibold text-warn">Not set: sent as {`{{${name}}}`}</span>
          ) : (
            <span
              className={cx('truncate font-mono text-body-sm', detail.value === '' ? 'text-text-mute' : 'text-text')}
              title={sensitive && !revealed ? 'Hidden. Use the eye button to show it.' : String(detail.value ?? '')}
            >
              {displayVariableValue(name, detail.value, revealed)}
            </span>
          )}
          {overridden ? (
            <span className="truncate text-micro text-text-mute">
              Overrides {overridden.scopeName}: <span className="font-mono">{displayVariableValue(name, overridden.value, revealed)}</span>
            </span>
          ) : null}
          <span className="truncate text-micro text-text-mute @3xl:hidden">
            {unset ? 'Not set' : detail.source === 'environment' ? `Environment ${detail.environmentName}` : `Collection ${detail.collectionName}`}
            {' · '}{variable.places.join(', ')}
          </span>
        </div>

        <div className="hidden min-w-0 @3xl:block">
          <Badge tone={detail.source === 'environment' ? 'accent' : detail.source === 'collection' ? 'info' : 'warn'} className="max-w-full">
            <span className="truncate">
              {detail.source === 'environment' ? detail.environmentName : detail.source === 'collection' ? detail.collectionName : 'Not set'}
            </span>
          </Badge>
        </div>

        <div className="hidden min-w-0 flex-wrap gap-1 @3xl:flex">
          {variable.places.map((place) => {
            const tab = PLACE_TAB[place];
            return tab ? (
              <button
                key={place}
                type="button"
                title={`Open the ${tab} tab`}
                className="rounded-pill bg-chip-fill px-1.5 py-0.5 text-micro text-text-dim hover:bg-active hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                onClick={() => onOpenTab(tab)}
              >
                {place}
              </button>
            ) : (
              <span key={place} className="rounded-pill bg-chip-fill px-1.5 py-0.5 text-micro text-text-dim">{place}</span>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-0.5">
          {sensitive && !unset ? (
            <IconButton icon="eye" label={revealed ? `Hide ${name}` : `Show ${name}`} className="!h-7 !w-7" onClick={() => setRevealed((value) => !value)} />
          ) : null}
          {!unset ? <IconButton icon="copy" label={`Copy ${name}`} className="!h-7 !w-7" onClick={() => void copy()} /> : null}
          {unset ? (
            <Button small tone="secondary" icon="plus" disabled={!scopeItems.length} onClick={startEdit}>Set</Button>
          ) : (
            <IconButton icon="edit" label={`Change ${name}`} className="!h-7 !w-7" onClick={() => (editing ? setEditing(false) : startEdit())} />
          )}
        </div>
      </div>

      {editing ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft bg-panel-alt px-2.5 py-2">
          <Segmented label={`Save ${name} in`} value={scope} onChange={chooseScope} items={scopeItems} />
          <Input
            autoFocus
            value={draft}
            type={sensitive && !revealed ? 'password' : 'text'}
            aria-label={`New value for ${name}`}
            placeholder="Value"
            className="!h-8 min-w-[10rem] flex-1 font-mono"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void save();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setEditing(false);
              }
            }}
          />
          <Button small tone="primary" loading={busy} disabled={busy} onClick={() => void save()}>Save</Button>
          <Button small tone="ghost" onClick={() => setEditing(false)}>Cancel</Button>
        </div>
      ) : null}
    </li>
  );
}

/**
 * List the variables the request uses with their current values.
 *
 * @param props - Variables found in the request, project context, and handlers.
 * @returns Variables panel element.
 */
export default function VariablesPanel({
  variables,
  project,
  collection,
  onSaved,
  onOpenTab,
}: {
  variables: UsedVariable[];
  project: Project;
  collection?: Collection;
  onSaved: VariableSaver;
  onOpenTab: (tab: string) => void;
}) {
  const activeEnv = (project.environments || []).find((env) => env.is_active);
  const unset = variables.filter((item) => resolveVariableDetails(project, collection?.id, item.name).source === 'unset').length;

  if (!variables.length) {
    return (
      <div className="flex max-w-xl flex-col gap-1 rounded-md border border-dashed border-line px-3 py-4 text-caption text-text-dim">
        <span className="font-semibold text-text">This request uses no variables.</span>
        <span>
          Type <code className="font-mono text-text">{'{{name}}'}</code> in the URL, params, headers, body or auth to use a value
          from {activeEnv ? `environment ${activeEnv.name}` : 'the active environment'} or the collection.
        </span>
      </div>
    );
  }

  return (
    <div className="@container flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-dim">
        <span>
          <span className="font-semibold text-text">{variables.length}</span> {variables.length === 1 ? 'variable' : 'variables'}
        </span>
        {unset ? (
          <span className="inline-flex items-center gap-1 font-semibold text-warn">
            <Icon name="alert" size={12} />
            {unset} not set
          </span>
        ) : null}
        <span className="text-text-mute">
          {activeEnv ? `Environment ${activeEnv.name}` : 'No active environment'}
          {collection ? ` · Collection ${collection.name}` : ''}. Environment values override collection values.
        </span>
      </div>

      <div className="overflow-hidden rounded-md border border-line">
        <div className="hidden grid-cols-[minmax(8rem,1fr)_minmax(10rem,2fr)_8.5rem_minmax(8rem,1fr)_5.75rem] gap-x-3 border-b border-line bg-panel-alt px-2.5 py-1 text-micro font-semibold uppercase tracking-label text-text-mute @3xl:grid">
          <span>Variable</span>
          <span>Current value</span>
          <span>Source</span>
          <span>Used in</span>
          <span aria-hidden="true" />
        </div>
        <ul aria-label="Variables used by this request">
          {variables.map((variable) => (
            <VariableRow
              key={variable.name}
              variable={variable}
              project={project}
              collectionId={collection?.id}
              onSaved={onSaved}
              onOpenTab={onOpenTab}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}
