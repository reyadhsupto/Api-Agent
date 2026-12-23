'use client';

import React, { useEffect, useMemo, useState } from 'react';

import { Button, Checkbox, Field, Modal, Segmented, Select, cx } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import type { RunRecord } from '@/lib/executionRuns';
import { formatCount } from '@/lib/format';
import { exportCasesCsv } from '@/lib/testcases';

import { ALL_COLUMNS, EXPORT_COLUMNS, EXPORT_GROUPS, REPORT_COLUMNS } from './exportColumns';

/** Export choices remembered per project. */
interface SavedChoice {
  columns: string[];
  includeResults: boolean;
  /** "latest", or the ID of a test run. */
  source: string;
}

const DEFAULT_CHOICE: SavedChoice = { columns: REPORT_COLUMNS, includeResults: true, source: 'latest' };

/** Storage key for one project's export choices. */
function storageKey(projectId: string): string {
  return 'aa-csv-export:' + projectId;
}

/** Read a project's remembered choices, ignoring unknown columns. */
function readChoice(projectId: string): SavedChoice {
  try {
    const raw = JSON.parse(window.localStorage.getItem(storageKey(projectId)) || 'null') as Partial<SavedChoice> | null;
    if (!raw || !Array.isArray(raw.columns)) return DEFAULT_CHOICE;
    const columns = ALL_COLUMNS.filter((key) => raw.columns?.includes(key));
    return {
      columns: columns.length ? columns : REPORT_COLUMNS,
      includeResults: raw.includeResults !== false,
      source: typeof raw.source === 'string' && raw.source ? raw.source : 'latest',
    };
  } catch {
    return DEFAULT_CHOICE;
  }
}

/** Whether two column lists hold the same keys. */
function sameColumns(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((key) => right.includes(key));
}

/** Short date for the run picker. */
function shortDate(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Readable run status, such as "In progress". */
function statusLabel(status: string): string {
  const text = String(status || '').replace(/_/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : 'Unknown';
}

/** Trigger a browser download of a blob. */
function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Choose the columns of a test case CSV and whether it carries execution
 * results, from each case's latest result or from one test run.
 *
 * @param props - Open state, project, the cases to export (null for all) and the total.
 * @returns Dialog element.
 */
export default function ExportCsvDialog({
  open,
  onClose,
  projectId,
  caseIds,
  totalCases,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  /** Cases to export in order; null exports every case. */
  caseIds: string[] | null;
  totalCases: number;
}) {
  const [columns, setColumns] = useState<string[]>(REPORT_COLUMNS);
  const [includeResults, setIncludeResults] = useState(true);
  const [source, setSource] = useState('latest');
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    const saved = readChoice(projectId);
    setColumns(saved.columns);
    setIncludeResults(saved.includeResults);
    setSource(saved.source);
    let live = true;
    setRuns(null);
    api.get<RunRecord[]>(`/api/v1/projects/${encodeURIComponent(projectId)}/test-execution-runs`)
      .then((rows) => {
        if (!live) return;
        const sorted = [...(rows || [])].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
        setRuns(sorted);
        if (saved.source !== 'latest' && !sorted.some((run) => run.id === saved.source)) setSource('latest');
      })
      .catch(() => { if (live) setRuns([]); });
    return () => { live = false; };
  }, [open, projectId]);

  const count = caseIds ? caseIds.length : totalCases;
  const preset = sameColumns(columns, REPORT_COLUMNS) ? 'report' : sameColumns(columns, ALL_COLUMNS) ? 'full' : 'custom';
  const written = useMemo(
    () => EXPORT_COLUMNS.filter((column) => columns.includes(column.key) && (includeResults || column.group !== 'results')),
    [columns, includeResults],
  );
  const selectedRun = runs?.find((run) => run.id === source) || null;

  /** Add or remove one column. */
  const toggle = (key: string, on: boolean) => setColumns((current) => (
    on ? ALL_COLUMNS.filter((item) => item === key || current.includes(item)) : current.filter((item) => item !== key)
  ));

  /** Add or remove every column of a group. */
  const toggleGroup = (keys: string[], on: boolean) => setColumns((current) => (
    on ? ALL_COLUMNS.filter((item) => keys.includes(item) || current.includes(item)) : current.filter((item) => !keys.includes(item))
  ));

  /** Download the CSV and remember the choices. */
  const runExport = async () => {
    if (!written.length || busy) return;
    setBusy(true);
    try {
      const results = !includeResults ? 'none' : source === 'latest' ? 'latest' : 'run';
      const { blob, filename } = await exportCasesCsv(projectId, {
        caseIds, columns: written.map((column) => column.key), results, runId: results === 'run' ? source : null,
      });
      downloadBlob(blob, filename);
      window.localStorage.setItem(storageKey(projectId), JSON.stringify({ columns, includeResults, source }));
      showToast('Exported ' + formatCount(count, 'case') + ' (' + formatCount(written.length, 'column') + ').', 'success');
      onClose();
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Export failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Export CSV"
      description={caseIds ? 'Export ' + formatCount(count, 'selected case') + '.' : 'Export all ' + formatCount(count, 'case') + '.'}
      onClose={() => { if (!busy) onClose(); }}
      wide
      footer={(
        <>
          <span className="mr-auto text-caption text-text-mute">{formatCount(written.length, 'column')}</span>
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button tone="primary" icon="download" loading={busy} disabled={busy || !written.length || count === 0} onClick={() => void runExport()}>
            Export
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        <section className="grid gap-3 rounded-md border border-line p-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-end">
          <label className="inline-flex items-center gap-2 pb-2 text-body-sm font-semibold text-text">
            <Checkbox checked={includeResults} onChange={(event) => setIncludeResults(event.target.checked)} />
            Include execution results
          </label>
          <Field
            label="Results from"
            hint={!includeResults
              ? 'Results columns are left out.'
              : selectedRun
                ? 'Tester verdicts in this run, else its automated result. Cases outside the run show "Not in run".'
                : 'The newest automated result, manual pass or fail, or tester verdict in any run.'}
          >
            <Select
              value={source}
              disabled={!includeResults}
              aria-label="Results source"
              onChange={(event) => setSource(event.target.value)}
            >
              <option value="latest">Latest result for each case</option>
              {runs === null ? <option disabled>Loading test runs…</option> : null}
              {(runs || []).map((run) => (
                <option key={run.id} value={run.id}>
                  {'Run: ' + run.name + ' · ' + statusLabel(run.status) + (shortDate(run.created_at) ? ' · ' + shortDate(run.created_at) : '')}
                </option>
              ))}
            </Select>
          </Field>
        </section>

        <div className="flex flex-wrap items-center gap-3">
          <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">Columns</span>
          <Segmented
            label="Column preset"
            value={preset}
            onChange={(id) => {
              if (id === 'report') setColumns(REPORT_COLUMNS);
              if (id === 'full') setColumns(ALL_COLUMNS);
            }}
            items={[
              { id: 'report', label: 'Report' },
              { id: 'full', label: 'Full' },
              ...(preset === 'custom' ? [{ id: 'custom', label: 'Custom' }] : []),
            ]}
          />
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          {EXPORT_GROUPS.map((group) => {
            const keys = EXPORT_COLUMNS.filter((column) => column.group === group.id).map((column) => column.key);
            const on = keys.filter((key) => columns.includes(key)).length;
            const disabled = group.id === 'results' && !includeResults;
            return (
              <fieldset
                key={group.id}
                disabled={disabled}
                className={cx('rounded-md border border-line p-3', disabled && 'opacity-55', group.id === 'technical' && 'md:col-span-2')}
              >
                <legend className="sr-only">{group.label}</legend>
                <label className="mb-1 flex items-center gap-2 text-caption font-semibold text-text-dim">
                  <Checkbox
                    checked={on === keys.length}
                    aria-label={'All ' + group.label + ' columns'}
                    onChange={(event) => toggleGroup(keys, event.target.checked)}
                  />
                  {group.label}
                  <span className="ml-auto font-normal text-micro text-text-mute">{String(on) + ' of ' + String(keys.length)}</span>
                </label>
                <p className="mb-2 text-micro text-text-mute">{disabled ? 'Turn on execution results to export these.' : group.hint}</p>
                <div className={cx('grid gap-x-3 gap-y-1', group.id === 'technical' ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2')}>
                  {EXPORT_COLUMNS.filter((column) => column.group === group.id).map((column) => (
                    <label key={column.key} className="flex min-w-0 items-center gap-2 text-body-sm text-text">
                      <Checkbox checked={columns.includes(column.key)} onChange={(event) => toggle(column.key, event.target.checked)} />
                      <span className={cx('truncate', group.id === 'technical' && 'font-mono text-caption')}>{column.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
