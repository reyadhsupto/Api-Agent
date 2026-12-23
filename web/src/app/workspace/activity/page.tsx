'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';

import ActivityDetail from '@/components/activity/ActivityDetail';
import ActivityList, { focusActivitySearch, stepActivityRow } from '@/components/activity/ActivityList';
import {
  EMPTY_FILTERS, listPath, readActivityUrl, rowTitle, writeActivityUrl,
  type ActivityFilters, type ActivityRow, type ActivityStream,
} from '@/components/activity/activityModel';
import MasterDetail, { useSplitLayout } from '@/components/collections/MasterDetail';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import { Button, EmptyState, Segmented } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';

const PAGE_SIZE = 50;

/** One list response, normalized across both routes. */
interface ListPage {
  rows: ActivityRow[];
  total: number;
  modes: string[];
}

/**
 * Normalize a list body from either activity route.
 *
 * @param payload - Decoded response body.
 * @param stream - Which route produced the body.
 * @returns Rows, the filtered total, and the recorded generation modes.
 */
function toPage(payload: unknown, stream: ActivityStream): ListPage {
  if (!payload || typeof payload !== 'object') return { rows: [], total: 0, modes: [] };
  const record = payload as Record<string, unknown>;
  const rows = Array.isArray(record[stream === 'generation' ? 'activities' : 'events'])
    ? (record[stream === 'generation' ? 'activities' : 'events'] as ActivityRow[])
    : [];
  return { rows, total: Number(record.total ?? rows.length), modes: Array.isArray(record.modes) ? record.modes.map(String) : [] };
}

/**
 * Activity Logs: generation and Knowledge Hub history as a filterable list
 * beside the selected record's detail.
 *
 * The stream, selection, and filters live in the URL, so reloads and shared
 * links reopen the same record.
 *
 * @returns Activity page element.
 */
export default function ActivityPage() {
  const { project, isLoading, isLoadingProject, isLoadingTestCases } = useProject();
  const projectId = project?.id || '';
  const split = useSplitLayout();
  const [ready, setReady] = useState(false);
  const [stream, setStream] = useState<ActivityStream>('generation');
  const [filters, setFilters] = useState<ActivityFilters>(EMPTY_FILTERS);
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [total, setTotal] = useState(0);
  const [modes, setModes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const cache = useRef(new Map<string, Record<string, unknown>>());
  // A deep-linked ?id= may be older than the first page, so the first load keeps it.
  const keepLinkedSelection = useRef(true);
  const caseById = useMemo(() => new Map((project?.test_cases || []).map((item) => [item.id, item])), [project?.test_cases]);

  // Restore the view from the URL once, before the first request.
  useEffect(() => {
    const saved = readActivityUrl();
    setStream(saved.stream);
    setFilters(saved.filters);
    setQuery(saved.filters.q);
    setSelectedId(saved.id);
    setReady(true);
  }, []);

  // Search waits for a pause in typing.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(filters.q), 300);
    return () => window.clearTimeout(timer);
  }, [filters.q]);

  useEffect(() => {
    if (ready) writeActivityUrl(stream, selectedId, filters);
  }, [ready, stream, selectedId, filters]);

  // Load the first page whenever the stream or a filter changes.
  useEffect(() => {
    if (!ready || !projectId) return undefined;
    let live = true;
    setLoading(true);
    const applied = { status: filters.status, type: filters.type, q: query };
    api.get<unknown>('/api/v1/projects/' + projectId + listPath(stream, applied, PAGE_SIZE, 0))
      .then((payload) => {
        if (!live) return;
        const page = toPage(payload, stream);
        setRows(page.rows);
        setTotal(page.total);
        if (stream === 'generation') setModes(page.modes);
        const keep = keepLinkedSelection.current;
        keepLinkedSelection.current = false;
        const first = split && page.rows[0] ? String(page.rows[0].id) : null;
        setSelectedId((current) => {
          if (current && (keep || page.rows.some((row) => String(row.id) === current))) return current;
          return first;
        });
      })
      .catch((caught: unknown) => { if (live) showToast(caught instanceof Error ? caught.message : 'Could not load activity', 'error'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [ready, projectId, stream, filters.status, filters.type, query, split]);

  // Load the full record of the selection; list rows are summaries.
  useEffect(() => {
    if (!projectId || !selectedId) {
      setDetail(null);
      return undefined;
    }
    const key = stream + ':' + selectedId;
    const cached = cache.current.get(key);
    if (cached) {
      setDetail(cached);
      setDetailLoading(false);
      return undefined;
    }
    let live = true;
    setDetailLoading(true);
    const route = stream === 'generation' ? '/generation-activity/' : '/knowledge/activity/';
    api.get<Record<string, unknown>>('/api/v1/projects/' + projectId + route + encodeURIComponent(selectedId))
      .then((payload) => {
        if (!live) return;
        cache.current.set(key, payload);
        setDetail(payload);
      })
      .catch((caught: unknown) => {
        if (!live) return;
        setDetail(null);
        showToast(caught instanceof Error ? caught.message : 'Could not load the record', 'error');
      })
      .finally(() => { if (live) setDetailLoading(false); });
    return () => { live = false; };
  }, [projectId, stream, selectedId]);

  /** Append the next page of records. */
  async function loadMore() {
    if (!projectId || loadingMore) return;
    setLoadingMore(true);
    try {
      const payload = await api.get<unknown>('/api/v1/projects/' + projectId + listPath(stream, { ...filters, q: query }, PAGE_SIZE, rows.length));
      const page = toPage(payload, stream);
      setRows((current) => [...current, ...page.rows.filter((row) => !current.some((item) => item.id === row.id))]);
      setTotal(page.total);
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not load more activity', 'error');
    } finally {
      setLoadingMore(false);
    }
  }

  /** Switch between the generation and knowledge streams. */
  function changeStream(next: ActivityStream) {
    if (next === stream) return;
    setStream(next);
    setFilters(EMPTY_FILTERS);
    setQuery('');
    setSelectedId(null);
    setRows([]);
    setTotal(0);
  }

  /** Change filters; the list reloads from the start. */
  function changeFilters(patch: Partial<ActivityFilters>) {
    setFilters((current) => ({ ...current, ...patch }));
    if (patch.q === '') setQuery('');
  }

  /** Select a record and close the list drawer on narrow screens. */
  function select(id: string) {
    setSelectedId(id);
    setListOpen(false);
  }

  const selectRef = useRef(select);
  useEffect(() => {
    selectRef.current = select;
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (event.key === '/') {
        event.preventDefault();
        focusActivitySearch();
        return;
      }
      if ((event.key === 'j' || event.key === 'k') && !target?.closest('[data-activity-row]')) {
        event.preventDefault();
        const id = stepActivityRow(event.key === 'j' ? 1 : -1);
        if (id) selectRef.current(id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!project && !isLoading && !isLoadingProject) {
    return (
      <PageShell>
        <PageHeader title="Activity Logs" description="Generation and Knowledge Hub history." />
        <EmptyState title="No project selected" body="Select a project in the sidebar to inspect its history." />
      </PageShell>
    );
  }

  const listLoading = loading || !ready || isLoading || isLoadingProject;
  const filtered = Boolean(filters.status || filters.type || filters.q);
  const selectedRow = rows.find((row) => String(row.id) === selectedId);

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
        <h1 className="shrink-0 text-body font-bold text-text">Activity Logs</h1>
        <Segmented
          label="Activity stream"
          value={stream}
          onChange={(value) => changeStream(value as ActivityStream)}
          items={[{ id: 'generation', label: 'Generation' }, { id: 'knowledge', label: 'Knowledge Hub' }]}
        />
        <span className="ml-auto hidden whitespace-nowrap text-caption text-text-mute xl:inline">
          Prompts, responses, and outcomes are kept for every record. <kbd className="rounded border border-line px-1 font-mono text-micro">j</kbd>{' '}
          <kbd className="rounded border border-line px-1 font-mono text-micro">k</kbd> to move.
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <MasterDetail
          storageKey="aa-activity-list-width"
          listLabel="Activity"
          listOpen={listOpen}
          onListOpenChange={setListOpen}
          currentLabel={selectedRow ? rowTitle(stream, selectedRow) : undefined}
          list={(
            <ActivityList
              stream={stream}
              rows={rows}
              total={total}
              loading={listLoading}
              loadingMore={loadingMore}
              filters={filters}
              modes={modes}
              selectedId={selectedId}
              onFilters={changeFilters}
              onSelect={select}
              onLoadMore={() => void loadMore()}
            />
          )}
          detail={selectedId ? (
            <ActivityDetail stream={stream} row={detail} loading={detailLoading || (!detail && Boolean(selectedId))} caseById={isLoadingTestCases ? null : caseById} />
          ) : (
            <div className="flex flex-1 items-center justify-center p-6">
              <EmptyState
                icon="pulse"
                title={listLoading ? 'Loading activity' : rows.length ? 'Select a record' : filtered ? 'No records match' : 'No activity yet'}
                body={stream === 'generation'
                  ? 'Each test generation records its requirements, the endpoints and Hub pages it used, the prompt, the raw model response, and the cases it created.'
                  : 'Knowledge Hub drafts, saved versions, restores, and page links are recorded here with their prompts and responses.'}
                action={!split && !listLoading ? <Button onClick={() => setListOpen(true)}>{rows.length ? 'Browse records' : 'Open filters'}</Button> : undefined}
              />
            </div>
          )}
        />
      </div>
    </div>
  );
}
