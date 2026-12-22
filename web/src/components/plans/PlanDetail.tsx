'use client';

import React from 'react';

import OrderedCaseList from '@/components/collections/OrderedCaseList';
import OutcomeSummary, { countOutcomes } from '@/components/collections/OutcomeSummary';
import { Button, EmptyState, Input, Menu, Select, Tabs, Textarea, cx, type MenuItem } from '@/components/ui/primitives';
import type { RunRecord } from '@/lib/executionRuns';
import { formatCount, relativeTime } from '@/lib/format';
import type { ProjectRequirement, TestCase } from '@/types/api';

import { PLAN_STATUSES, formatPlanDate, type PlanDraft, type PlanStatus } from './planModel';
import PlanRequirements from './PlanRequirements';
import PlanRuns from './PlanRuns';

/** Label above an Overview field. */
function FieldLabel({ htmlFor, children, hint }: { htmlFor: string; children: React.ReactNode; hint?: string }) {
  return (
    <label htmlFor={htmlFor} className="flex items-baseline gap-2 text-caption font-semibold text-text-dim">
      {children}
      {hint ? <span className="font-normal text-text-mute">{hint}</span> : null}
    </label>
  );
}

/**
 * Show one test plan: header with status and progress, then Overview, Cases,
 * Requirements, and Runs tabs. Edits collect in the draft until Save.
 *
 * @param props - Draft, related records, display state, and handlers.
 * @returns Plan detail element.
 */
export default function PlanDetail({
  draft,
  updatedAt,
  dirty,
  saving,
  tab,
  onTabChange,
  caseById,
  statuses,
  requirements,
  runs,
  onChange,
  onSave,
  onDiscard,
  onAddCases,
  onStartRun,
  menuItems,
  saveShortcut,
  nameRef,
}: {
  draft: PlanDraft;
  updatedAt?: string;
  dirty: boolean;
  saving: boolean;
  tab: string;
  onTabChange: (tab: string) => void;
  caseById: Map<string, TestCase>;
  statuses: Record<string, string>;
  requirements: ProjectRequirement[];
  runs: RunRecord[];
  onChange: (patch: Partial<PlanDraft>) => void;
  onSave: () => void;
  onDiscard: () => void;
  onAddCases: () => void;
  onStartRun: () => void;
  menuItems: MenuItem[];
  saveShortcut: string;
  nameRef?: React.Ref<HTMLInputElement>;
}) {
  const isNew = !draft.id;
  const counts = countOutcomes(draft.case_ids, statuses);
  const canStart = !isNew && !dirty && draft.case_ids.length > 0;
  const meta = [
    draft.environment ? draft.environment : null,
    draft.target_date ? 'target ' + formatPlanDate(draft.target_date) : null,
    formatCount(draft.case_ids.length, 'case'),
    formatCount(draft.requirement_ids.length, 'requirement'),
    isNew ? 'not saved yet' : updatedAt ? 'updated ' + relativeTime(updatedAt) : null,
  ].filter(Boolean).join(' · ');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-line bg-panel px-4 pt-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <input
            ref={nameRef}
            value={draft.name}
            onChange={(event) => onChange({ name: event.target.value })}
            placeholder="Plan name, such as Release 4.2 regression"
            aria-label="Plan name"
            className={cx(
              'h-8 min-w-[12rem] flex-[1_1_16rem] rounded-md border border-transparent bg-transparent px-1.5 text-title font-bold text-text',
              'hover:border-line focus:border-accent focus:bg-panel-alt focus:outline-none focus-visible:!outline-none focus:ring-2 focus:ring-accent/25',
            )}
          />
          <div className="ml-auto flex shrink-0 items-center gap-2">
          <div className="w-32 shrink-0">
            <Select
              value={draft.status}
              aria-label="Plan status"
              className="!h-8 text-caption font-semibold"
              onChange={(event) => onChange({ status: event.target.value as PlanStatus })}
            >
              {PLAN_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
            </Select>
          </div>
          <Button
            tone={canStart ? 'primary' : 'secondary'}
            icon="play"
            disabled={!canStart}
            title={isNew || dirty ? 'Save the plan first' : !draft.case_ids.length ? 'Add cases first' : 'Start a test run with this plan'}
            onClick={onStartRun}
          >
            Start run
          </Button>
          {isNew ? null : <Menu label="Plan actions" items={menuItems} />}
          </div>
        </div>
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 px-1.5">
          <span className="text-caption text-text-mute">{meta}</span>
          {draft.case_ids.length ? <OutcomeSummary counts={counts} /> : null}
        </div>
        <Tabs
          value={tab}
          onChange={onTabChange}
          className="-mx-4 mt-2 border-b-0 px-3"
          tabs={[
            { id: 'overview', label: 'Overview' },
            { id: 'cases', label: 'Cases', badge: draft.case_ids.length || undefined },
            { id: 'requirements', label: 'Requirements', badge: draft.requirement_ids.length || undefined },
            { id: 'runs', label: 'Runs', badge: runs.length || undefined },
          ]}
        />
      </header>

      <div className="aa-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {tab === 'overview' ? (
          <div className="grid max-w-4xl gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-1">
              <FieldLabel htmlFor="plan-env">Environment</FieldLabel>
              <Input id="plan-env" value={draft.environment} placeholder="UAT, Staging, Production" onChange={(event) => onChange({ environment: event.target.value })} />
            </div>
            <div className="flex flex-col gap-1">
              <FieldLabel htmlFor="plan-date">Target date</FieldLabel>
              <Input id="plan-date" type="date" value={draft.target_date} onChange={(event) => onChange({ target_date: event.target.value })} />
            </div>
            <div className="flex flex-col gap-1 md:col-span-2">
              <FieldLabel htmlFor="plan-scope" hint="Release Sign-off uses this as the in-scope text.">Scope and strategy</FieldLabel>
              <Textarea
                id="plan-scope"
                rows={6}
                value={draft.description}
                placeholder="What is in and out of scope, the test approach, and any risks."
                onChange={(event) => onChange({ description: event.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1 md:col-span-2">
              <FieldLabel htmlFor="plan-exit">Exit criteria</FieldLabel>
              <Textarea
                id="plan-exit"
                rows={4}
                value={draft.exit_criteria}
                placeholder="For example: all critical cases pass, no open blocker bugs, pass rate at least 95%."
                onChange={(event) => onChange({ exit_criteria: event.target.value })}
              />
            </div>
          </div>
        ) : null}

        {tab === 'cases' ? (
          <>
            <div className="mb-2 flex items-center gap-2">
              <Button small icon="plus" className="shrink-0 whitespace-nowrap" onClick={onAddCases}>Add cases</Button>
              <span className="min-w-0 truncate text-caption text-text-mute" title="Runs started from this plan execute these cases in this order.">Runs started from this plan execute these cases in this order.</span>
            </div>
            <OrderedCaseList
              label="Cases in this plan"
              caseIds={draft.case_ids}
              caseById={caseById}
              statuses={statuses}
              onChange={(case_ids) => onChange({ case_ids })}
              empty={(
                <EmptyState
                  icon="layers"
                  title="No cases planned"
                  body="Add cases from a revision, a collection, a suite, a past run, or pick them one by one."
                  action={<Button tone="primary" icon="plus" onClick={onAddCases}>Add cases</Button>}
                />
              )}
            />
          </>
        ) : null}

        {tab === 'requirements' ? (
          <PlanRequirements
            requirementIds={draft.requirement_ids}
            requirements={requirements}
            caseIds={draft.case_ids}
            statuses={statuses}
            onChangeRequirements={(requirement_ids) => onChange({ requirement_ids })}
            onAddCases={(ids) => onChange({ case_ids: [...draft.case_ids, ...ids.filter((id) => !draft.case_ids.includes(id))] })}
          />
        ) : null}

        {tab === 'runs' ? <PlanRuns runs={runs} canStart={canStart} onStartRun={onStartRun} /> : null}
      </div>

      {dirty || isNew ? (
        <footer className="flex shrink-0 items-center gap-2 border-t border-line bg-panel px-4 py-2">
          <span className="inline-flex items-center gap-1.5 text-caption text-text-dim">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-pill bg-accent" />
            {isNew ? 'New plan' : 'Unsaved changes'}
            {!draft.name.trim() ? ' · name it to save' : ''}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <Button small tone="ghost" disabled={saving} onClick={onDiscard}>{isNew ? 'Cancel' : 'Discard'}</Button>
            <Button small tone="primary" icon="save" loading={saving} disabled={saving || !draft.name.trim()} title={'Save (' + saveShortcut + 'S)'} onClick={onSave}>
              {isNew ? 'Create plan' : 'Save'}
            </Button>
          </span>
        </footer>
      ) : null}
    </div>
  );
}
