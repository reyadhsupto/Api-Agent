'use client';

import React from 'react';

import OrderedCaseList from '@/components/collections/OrderedCaseList';
import OutcomeSummary, { countOutcomes } from '@/components/collections/OutcomeSummary';
import { Button, EmptyState, Menu, cx, type MenuItem } from '@/components/ui/primitives';
import { formatCount, relativeTime } from '@/lib/format';
import type { TestCase } from '@/types/api';

/** A suite being viewed or edited. */
export interface SuiteDraft {
  /** Saved ID; missing for a new suite. */
  id?: string;
  name: string;
  caseIds: string[];
}

/**
 * Show one suite: its name, latest outcomes, ordered cases, and actions.
 *
 * Edits collect in the draft until Save; Start run uses the saved suite.
 *
 * @param props - Draft, saved timestamps, case lookup, and handlers.
 * @returns Suite detail element.
 */
export default function SuiteDetail({
  draft,
  updatedAt,
  dirty,
  saving,
  caseById,
  statuses,
  onChange,
  onSave,
  onDiscard,
  onAddCases,
  onStartRun,
  menuItems,
  saveShortcut,
  nameRef,
}: {
  draft: SuiteDraft;
  updatedAt?: string;
  dirty: boolean;
  saving: boolean;
  caseById: Map<string, TestCase>;
  statuses: Record<string, string>;
  onChange: (patch: Partial<SuiteDraft>) => void;
  onSave: () => void;
  onDiscard: () => void;
  onAddCases: () => void;
  onStartRun: () => void;
  menuItems: MenuItem[];
  saveShortcut: string;
  nameRef?: React.Ref<HTMLInputElement>;
}) {
  const isNew = !draft.id;
  const canSave = Boolean(draft.name.trim()) && draft.caseIds.length > 0 && !saving;
  const counts = countOutcomes(draft.caseIds, statuses);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-line bg-panel px-4 pb-2.5 pt-3">
        <div className="flex min-w-0 items-center gap-2">
          <input
            ref={nameRef}
            value={draft.name}
            onChange={(event) => onChange({ name: event.target.value })}
            placeholder="Suite name"
            aria-label="Suite name"
            className={cx(
              'h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-title font-bold text-text',
              'hover:border-line focus:border-accent focus:bg-panel-alt focus:outline-none focus-visible:!outline-none focus:ring-2 focus:ring-accent/25',
            )}
          />
          <Button
            tone={dirty || isNew ? 'secondary' : 'primary'}
            icon="play"
            disabled={isNew || dirty || !draft.caseIds.length}
            title={isNew || dirty ? 'Save the suite first' : 'Start a test run with this suite'}
            onClick={onStartRun}
          >
            Start run
          </Button>
          {isNew ? null : <Menu label="Suite actions" items={menuItems} />}
        </div>
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 px-1.5">
          <span className="text-caption text-text-mute">
            {formatCount(draft.caseIds.length, 'case')}
            {isNew ? ' · not saved yet' : updatedAt ? ' · updated ' + relativeTime(updatedAt) : ''}
          </span>
          {draft.caseIds.length ? <OutcomeSummary counts={counts} /> : null}
        </div>
      </header>

      <div className="aa-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <div className="mb-2 flex items-center gap-2">
          <Button small icon="plus" className="shrink-0 whitespace-nowrap" onClick={onAddCases}>Add cases</Button>
          <span className="min-w-0 truncate text-caption text-text-mute" title="Order here is the run order. Suite edits never change the cases themselves.">Order here is the run order. Suite edits never change the cases themselves.</span>
        </div>
        <OrderedCaseList
          label="Cases in this suite"
          caseIds={draft.caseIds}
          caseById={caseById}
          statuses={statuses}
          onChange={(caseIds) => onChange({ caseIds })}
          empty={(
            <EmptyState
              icon="layers"
              title="No cases in this suite"
              body="Add cases from all current cases, a revision, a collection, another suite, or a past run."
              action={<Button tone="primary" icon="plus" onClick={onAddCases}>Add cases</Button>}
            />
          )}
        />
      </div>

      {dirty || isNew ? (
        <footer className="flex shrink-0 items-center gap-2 border-t border-line bg-panel px-4 py-2">
          <span className="inline-flex items-center gap-1.5 text-caption text-text-dim">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-pill bg-accent" />
            {isNew ? 'New suite' : 'Unsaved changes'}
            {!draft.name.trim() ? ' · name it to save' : !draft.caseIds.length ? ' · add at least one case' : ''}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <Button small tone="ghost" disabled={saving} onClick={onDiscard}>{isNew ? 'Cancel' : 'Discard'}</Button>
            <Button small tone="primary" icon="save" loading={saving} disabled={!canSave} title={'Save (' + saveShortcut + 'S)'} onClick={onSave}>
              {isNew ? 'Create suite' : 'Save'}
            </Button>
          </span>
        </footer>
      ) : null}
    </div>
  );
}
