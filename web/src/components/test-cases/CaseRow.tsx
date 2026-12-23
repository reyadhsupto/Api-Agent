'use client';

import React from 'react';

import Icon from '@/components/ui/Icon';
import { cx } from '@/components/ui/primitives';
import { relativeTime } from '@/lib/format';
import { outcomeTone } from '@/lib/testcases';
import type { TestCase } from '@/types/api';

import type { Density } from './useCaseFilters';
import { caseKind, splitCaseName } from './useTestCaseWorkspace';

const KIND_LABEL = { api: 'API', flow: 'Flow', manual: 'Manual' } as const;

const RESULT_LABEL: Record<string, string> = {
  passed: 'Passed', failed: 'Failed', error: 'Error', not_run: 'Not run',
};

const DOT_CLASS: Record<ReturnType<typeof outcomeTone>, string> = {
  ok: 'bg-ok',
  bad: 'bg-bad',
  warn: 'bg-warn',
  info: 'bg-info',
  neutral: 'border border-line-contrast bg-transparent',
};

const TYPE_CLASS: Record<string, string> = {
  positive: 'text-ok',
  negative: 'text-bad',
  edge: 'text-warn',
};

export interface CaseRowProps {
  testCase: TestCase;
  /** Normalised result: passed, failed, error, or not_run. */
  status: string;
  lastRunAt?: string;
  density: Density;
  /** Open in the detail panel. */
  active: boolean;
  /** Holds the roving tab stop. */
  focused: boolean;
  selected: boolean;
  historical: boolean;
  /** Created in this session. */
  isNew: boolean;
  running: boolean;
  onOpen: () => void;
  /** Toggle selection; `range` extends from the last toggled row. */
  onToggleSelect: (range: boolean) => void;
  onRun: () => void;
  onFocusRow: () => void;
}

/**
 * Render one compact case row: selection, result, code, name, kind, type, tags, and last run.
 *
 * Row actions are mouse shortcuts and stay out of the tab order; the list is
 * one tab stop and the open case's panel holds the full set of actions.
 *
 * @param props - Case, its state in the list, and handlers.
 * @returns Row element.
 */
const CaseRow = React.memo(function CaseRow({
  testCase, status, lastRunAt, density, active, focused, selected, historical, isNew, running,
  onOpen, onToggleSelect, onRun, onFocusRow,
}: CaseRowProps) {
  const { code, title } = splitCaseName(testCase.name);
  const kind = caseKind(testCase);
  const tags = [...(testCase.technique_tags || []), ...(testCase.requirement_refs || [])];
  const type = String(testCase.type || '').toLowerCase();
  const tone = outcomeTone(status === 'not_run' ? '' : status);
  const resultLabel = RESULT_LABEL[status] || status;
  const ran = relativeTime(lastRunAt);

  return (
    <div
      role="option"
      id={'case-row-' + testCase.id}
      data-case-id={testCase.id}
      aria-selected={selected}
      aria-current={active || undefined}
      aria-label={[code, title, KIND_LABEL[kind], resultLabel, ran ? 'ran ' + ran : ''].filter(Boolean).join(', ')}
      tabIndex={focused ? 0 : -1}
      onClick={(event) => {
        if (event.shiftKey || event.metaKey || event.ctrlKey) {
          event.preventDefault();
          onToggleSelect(event.shiftKey);
          return;
        }
        onOpen();
      }}
      onFocus={onFocusRow}
      className={cx(
        'group relative flex cursor-pointer select-none items-center gap-2.5 border-b border-line-soft pl-3 pr-2 outline-none',
        density === 'compact' ? 'min-h-9 py-1' : 'min-h-12 py-1.5',
        active ? 'bg-accent-soft' : selected ? 'bg-hover' : 'hover:bg-hover',
        'focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
      )}
    >
      {active ? <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 bg-accent" /> : null}
      <input
        type="checkbox"
        tabIndex={-1}
        checked={selected}
        aria-label={'Select ' + title}
        onClick={(event) => {
          // Keep the click off the row (which opens the case); the checked state follows the parent.
          event.stopPropagation();
          onToggleSelect(event.shiftKey);
        }}
        onChange={() => undefined}
        className="h-4 w-4 shrink-0 cursor-pointer accent-accent"
      />
      <span
        aria-hidden="true"
        title={'Latest result: ' + resultLabel + (ran ? ' · ' + ran : '')}
        className={cx('h-2 w-2 shrink-0 rounded-pill', DOT_CLASS[tone])}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          {code ? <span className="shrink-0 font-mono text-micro font-semibold text-text-mute">{code}</span> : null}
          <span className={cx('truncate text-body-sm text-text', active ? 'font-semibold' : 'font-medium')} title={title}>{title}</span>
          {isNew ? <span className="shrink-0 rounded-sm bg-accent-soft px-1 text-micro font-semibold text-accent">New</span> : null}
          {historical ? <span className="shrink-0 rounded-sm bg-chip-fill px-1 text-micro font-semibold text-text-dim">Historical</span> : null}
        </div>
        {density === 'comfortable' && testCase.description ? (
          <p className="mt-0.5 truncate text-caption text-text-mute">{testCase.description}</p>
        ) : null}
      </div>
      <span className="hidden w-14 shrink-0 text-micro font-semibold uppercase tracking-label text-text-dim @md:inline">
        {KIND_LABEL[kind]}
      </span>
      <span className={cx('hidden w-16 shrink-0 truncate text-caption capitalize @lg:inline', TYPE_CLASS[type] || 'text-text-dim')}>
        {type || '—'}
      </span>
      <span className="hidden w-40 shrink-0 items-center gap-1 overflow-hidden @3xl:flex">
        {tags.slice(0, 2).map((tag) => (
          <span key={tag} className="truncate rounded-sm border border-chip-line bg-chip-fill px-1 text-micro text-text-dim" title={tag}>{tag}</span>
        ))}
        {tags.length > 2 ? <span className="shrink-0 text-micro text-text-mute">{'+' + String(tags.length - 2)}</span> : null}
      </span>
      <span className="hidden w-16 shrink-0 text-right text-caption tabular-nums text-text-mute @lg:inline" title={lastRunAt || undefined}>
        {ran || '—'}
      </span>
      <span className="flex w-7 shrink-0 justify-end">
        {kind === 'manual' ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={'Record a result for ' + title}
            title="Record a result"
            onClick={(event) => { event.stopPropagation(); onOpen(); }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-mute opacity-0 transition-opacity hover:bg-panel hover:text-text group-hover:opacity-100 group-focus-visible:opacity-100"
          >
            <Icon name="check" size={14} />
          </button>
        ) : (
          <button
            type="button"
            tabIndex={-1}
            disabled={running}
            aria-label={'Run ' + title}
            title="Run"
            onClick={(event) => { event.stopPropagation(); onRun(); }}
            className={cx(
              'inline-flex h-7 w-7 items-center justify-center rounded-md text-text-mute transition-opacity hover:bg-panel hover:text-text',
              running ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
            )}
          >
            {running ? (
              <span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent" />
            ) : <Icon name="play" size={14} />}
          </button>
        )}
      </span>
    </div>
  );
});

export default CaseRow;
