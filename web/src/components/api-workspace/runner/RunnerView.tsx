'use client';

import React, { useMemo, useRef, useState } from 'react';

import Icon from '@/components/ui/Icon';
import {
  Badge, Button, Checkbox, Field, IconButton, Input, Segmented, Select, Tabs, cx, type BadgeTone,
} from '@/components/ui/primitives';
import type { Collection, CollectionRunConfig, Project } from '@/types/api';

import { methodTextClass } from '../draft';
import type { SendMode } from '../RequestEditor';
import { DATA_FILE_MAX_ROWS, readDataFile } from './dataFile';
import RunHistory from './RunHistory';
import RunResults, { RunSummaryBar } from './RunResults';
import { summarize } from './serialize';
import {
  MAX_DELAY_MS, MAX_ITERATIONS, scopeRequests, type CollectionRunner, type RunStatus,
} from './useCollectionRunner';

const STATUS: Record<RunStatus, { label: string; tone: BadgeTone }> = {
  running: { label: 'Running', tone: 'info' },
  completed: { label: 'Completed', tone: 'ok' },
  stopped: { label: 'Stopped', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
};

/**
 * The Runner tab: run settings on the left; live results and run history on the right.
 *
 * @param props - The runner hook, the project, the send mode, and navigation handlers.
 * @returns Runner view element.
 */
export default function RunnerView({
  runner,
  project,
  collections,
  sendMode,
  onSendModeChange,
  onOpenRequest,
}: {
  runner: CollectionRunner;
  project: Project;
  collections: Collection[];
  sendMode: SendMode;
  onSendModeChange: (mode: SendMode) => void;
  onOpenRequest: (requestId: string) => void;
}) {
  const { settings, setSettings, run, running } = runner;
  const [view, setView] = useState<'results' | 'history'>('results');
  const [startError, setStartError] = useState<string | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const scope = settings.scope;
  const collection = collections.find((item) => item.id === scope?.collectionId);
  const requests = useMemo(() => {
    const byId = new Map(scopeRequests(project, scope).map((request) => [request.id, request]));
    return settings.order.map((id) => byId.get(id)).filter((request): request is NonNullable<typeof request> => Boolean(request));
  }, [project, scope, settings.order]);
  const selected = new Set(settings.selected);
  const environment = (project.environments || []).find((item) => item.is_active);
  const summary = run ? summarize(run.steps, run.iterationCount, run.iterationsDone, run.durationMs) : null;

  /** Choose the collection or folder to run. */
  const chooseScope = (collectionId: string, folderId: string | null) => {
    setStartError(null);
    runner.openScope({ collectionId, folderId });
  };

  /** Move a request up or down in the run order. */
  const move = (id: string, step: -1 | 1) => setSettings((current) => {
    const order = [...current.order];
    const index = order.indexOf(id);
    const target = index + step;
    if (index < 0 || target < 0 || target >= order.length) return current;
    [order[index], order[target]] = [order[target], order[index]];
    return { ...current, order };
  });

  /** Check or uncheck one request. */
  const toggle = (id: string) => setSettings((current) => ({
    ...current,
    selected: current.selected.includes(id) ? current.selected.filter((item) => item !== id) : [...current.selected, id],
  }));

  /** Read the chosen data file. */
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    setDataError(null);
    try {
      const data = await readDataFile(file);
      setSettings((current) => ({ ...current, data }));
    } catch (reason) {
      setDataError(reason instanceof Error ? reason.message : String(reason));
      setSettings((current) => ({ ...current, data: null }));
    } finally {
      setReading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  /** Start a run, or show why it cannot start. */
  const start = () => {
    const problem = runner.start();
    setStartError(problem);
    if (!problem) setView('results');
  };

  /** Load an earlier run's settings from history. */
  const runAgain = (config: CollectionRunConfig) => {
    runner.loadConfig(config);
    setStartError(config.data_file ? 'Choose the data file "' + config.data_file.name + '" again to use it.' : null);
    setView('results');
  };

  const settingsPanel = (
    <fieldset disabled={running} className="flex min-w-0 flex-col gap-3 disabled:opacity-70">
      <legend className="sr-only">Run settings</legend>
      <Field label="Collection">
        <Select
          value={scope?.collectionId || ''}
          onChange={(event) => (event.target.value ? chooseScope(event.target.value, null) : undefined)}
        >
          <option value="">Choose a collection</option>
          {collections.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
      </Field>
      {collection?.folders?.length ? (
        <Field label="Folder">
          <Select value={scope?.folderId || ''} onChange={(event) => chooseScope(collection.id, event.target.value || null)}>
            <option value="">Whole collection</option>
            {collection.folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </Select>
        </Field>
      ) : null}

      {scope ? (
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="flex-1 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">
              Requests {settings.selected.length}/{requests.length}
            </span>
            <Button small tone="ghost" onClick={() => setSettings((current) => ({ ...current, selected: [...current.order] }))}>All</Button>
            <Button small tone="ghost" onClick={() => setSettings((current) => ({ ...current, selected: [] }))}>None</Button>
          </div>
          {requests.length ? (
            <ol className="aa-scroll flex max-h-72 flex-col overflow-auto rounded-md border border-line" aria-label="Requests to run">
              {requests.map((request, index) => (
                <li key={request.id} className="flex items-center gap-2 border-b border-line-soft px-2 py-1 last:border-0">
                  <Checkbox
                    checked={selected.has(request.id)}
                    onChange={() => toggle(request.id)}
                    aria-label={'Run ' + (request.name || 'request')}
                  />
                  <span className={cx('w-12 shrink-0 font-mono text-micro font-semibold', methodTextClass(request.method))}>{request.method}</span>
                  <span className="min-w-0 flex-1 truncate text-body-sm text-text" title={request.url}>{request.name || 'Untitled request'}</span>
                  <IconButton icon="arrowUp" label={'Move ' + request.name + ' up'} disabled={index === 0} onClick={() => move(request.id, -1)} />
                  <IconButton icon="arrowDown" label={'Move ' + request.name + ' down'} disabled={index === requests.length - 1} onClick={() => move(request.id, 1)} />
                </li>
              ))}
            </ol>
          ) : <p className="text-caption text-text-mute">This {scope.folderId ? 'folder' : 'collection'} has no saved requests.</p>}
          <p className="text-caption text-text-mute">Runs the saved version of each request; unsaved edits in open tabs are not used.</p>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <Field label="Iterations" hint={settings.data ? 'One per data row.' : '1 to ' + MAX_ITERATIONS + '.'}>
          <Input
            type="number"
            min={1}
            max={MAX_ITERATIONS}
            value={settings.data ? settings.data.rows.length : settings.iterations}
            disabled={Boolean(settings.data)}
            onChange={(event) => setSettings((current) => ({ ...current, iterations: Math.min(MAX_ITERATIONS, Math.max(1, Number(event.target.value) || 1)) }))}
          />
        </Field>
        <Field label="Delay (ms)" hint="Between requests.">
          <Input
            type="number"
            min={0}
            max={MAX_DELAY_MS}
            step={100}
            value={settings.delayMs}
            onChange={(event) => setSettings((current) => ({ ...current, delayMs: Math.min(MAX_DELAY_MS, Math.max(0, Number(event.target.value) || 0)) }))}
          />
        </Field>
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Data file</span>
        <input
          ref={fileInput}
          type="file"
          accept=".csv,.json,text/csv,application/json"
          className="sr-only"
          aria-label="Choose a CSV or JSON data file"
          onChange={(event) => void onFile(event.target.files?.[0])}
        />
        {settings.data ? (
          <div className="flex flex-col gap-1.5 rounded-md border border-line bg-panel-alt p-2">
            <div className="flex items-center gap-2">
              <Icon name="file" size={14} className="shrink-0 text-text-mute" />
              <span className="min-w-0 flex-1 truncate text-body-sm font-semibold text-text">{settings.data.name}</span>
              <span className="text-caption text-text-dim">{settings.data.rows.length} rows</span>
              <IconButton icon="close" label="Remove the data file" onClick={() => setSettings((current) => ({ ...current, data: null }))} />
            </div>
            <div className="aa-scroll overflow-auto">
              <table className="w-full text-left font-mono text-micro">
                <thead>
                  <tr>{settings.data.columns.map((column) => <th key={column} className="border-b border-line px-1.5 py-1 text-text-dim">{column}</th>)}</tr>
                </thead>
                <tbody>
                  {settings.data.rows.slice(0, 5).map((row, index) => (
                    <tr key={index}>
                      {settings.data?.columns.map((column) => <td key={column} className="max-w-[10rem] truncate px-1.5 py-0.5 text-text">{row[column] ?? ''}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-caption text-text-mute">Use values as {'{{column}}'} or ai.iterationData.get(&quot;column&quot;).</p>
          </div>
        ) : (
          <Button small icon="file" loading={reading} className="self-start" onClick={() => fileInput.current?.click()}>Choose CSV or JSON</Button>
        )}
        {dataError ? <p role="alert" className="text-caption text-bad">{dataError}</p> : null}
        {!settings.data ? <p className="text-caption text-text-mute">Optional. A header row (CSV) or an array of objects (JSON); up to {DATA_FILE_MAX_ROWS} rows and 1 MB.</p> : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Send through</span>
        <Segmented
          label="Send through"
          value={sendMode}
          onChange={(id) => onSendModeChange(id as SendMode)}
          items={[{ id: 'direct', label: 'Browser' }, { id: 'proxy', label: 'Backend proxy' }]}
        />
        <p className="text-caption text-text-mute">
          Environment: {environment ? <span className="font-semibold text-text">{environment.name}</span> : 'none'}. Change it in the tab bar.
        </p>
      </div>

      <label className="flex items-start gap-2 text-body-sm text-text">
        <Checkbox
          checked={settings.persistVariables}
          onChange={(event) => setSettings((current) => ({ ...current, persistVariables: event.target.checked }))}
        />
        <span>Save variable changes<span className="block text-caption text-text-mute">Off: changes last only for this run.</span></span>
      </label>
      <label className="flex items-start gap-2 text-body-sm text-text">
        <Checkbox
          checked={settings.stopOnFailure}
          onChange={(event) => setSettings((current) => ({ ...current, stopOnFailure: event.target.checked }))}
        />
        <span>Stop on first failure<span className="block text-caption text-text-mute">A failed test, a script error, or a request that could not be sent.</span></span>
      </label>
    </fieldset>
  );

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row">
      <aside className="aa-scroll flex shrink-0 flex-col gap-3 overflow-y-auto border-b border-line p-3 lg:w-80 lg:border-b-0 lg:border-r">
        <h2 className="text-body font-bold text-text">Collection runner</h2>
        {settingsPanel}
        <div className="flex flex-col gap-1.5 border-t border-line pt-3">
          {running ? (
            <Button tone="danger" icon="pause" onClick={runner.stop}>Stop</Button>
          ) : (
            <Button tone="primary" icon="play" disabled={!scope || !settings.selected.length} onClick={start}>
              Run {settings.selected.length ? `${settings.selected.length} request${settings.selected.length === 1 ? '' : 's'}` : ''}
            </Button>
          )}
          {startError ? <p role="alert" className="text-caption text-bad">{startError}</p> : null}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Tabs
          className="px-3"
          value={view}
          onChange={(id) => setView(id as 'results' | 'history')}
          tabs={[{ id: 'results', label: 'Results' }, { id: 'history', label: 'Run history' }]}
        />
        <div className="aa-scroll min-h-0 flex-1 overflow-y-auto p-3">
          {view === 'history' ? (
            <RunHistory projectId={project.id} version={runner.historyVersion} onRunAgain={runAgain} onOpenRequest={onOpenRequest} />
          ) : run && summary ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={STATUS[run.status].tone}>{STATUS[run.status].label}</Badge>
                <h3 className="min-w-0 flex-1 truncate text-body font-bold text-text">{run.name}</h3>
                {run.status === 'running' && run.current ? (
                  <span className="truncate text-caption text-text-dim" aria-live="polite">Sending {run.current}…</span>
                ) : null}
              </div>
              {run.message ? <p className="text-body-sm text-text-dim">{run.message}</p> : null}
              {run.save.state === 'error' ? (
                <div role="alert" className="flex items-center gap-2 rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-body-sm text-text">
                  <span className="min-w-0 flex-1">Not saved to history: {run.save.error}</span>
                  <Button small icon="refresh" onClick={runner.retrySave}>Retry</Button>
                </div>
              ) : null}
              {run.save.state === 'saved' ? <p className="text-caption text-text-mute">Saved to run history.</p> : null}
              {run.save.state === 'saving' ? <p className="text-caption text-text-mute">Saving to run history…</p> : null}
              <RunSummaryBar summary={summary} iterationLabel={`${Math.min(run.iteration + 1, run.iterationCount)}/${run.iterationCount}`} />
              <RunResults steps={run.steps} iterationCount={run.iterationCount} onOpenRequest={onOpenRequest} />
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
              <Icon name="play" size={22} className="text-text-mute" />
              <p className="text-body font-semibold text-text">Run a collection</p>
              <p className="max-w-md text-body-sm text-text-dim">
                Choose a collection or folder, pick the requests and their order, and press Run. Each request runs with its
                collection and request scripts; tests and console output appear here, and finished runs are kept in Run history.
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
