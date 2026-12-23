'use client';

import React from 'react';

import OrderedCaseList from '@/components/collections/OrderedCaseList';
import OutcomeSummary, { countOutcomes } from '@/components/collections/OutcomeSummary';
import { Badge, Button, Drawer, EmptyState, IconButton, Menu, Textarea, cx, type MenuItem } from '@/components/ui/primitives';
import { formatCount } from '@/lib/format';
import type { TestCase } from '@/types/api';

import { STATE_LABEL, STATE_TONE, requirementState, type RequirementDraft } from './rtmModel';

/**
 * Edit one requirement in a side panel: key, title, details, and linked cases.
 *
 * Edits collect in the draft until Save, so linking several cases is one save.
 *
 * @param props - Draft, lookups, state, and handlers.
 * @returns Requirement panel element.
 */
export default function RequirementPanel({
  open,
  draft,
  dirty,
  saving,
  plans,
  caseById,
  statuses,
  menuItems,
  saveShortcut,
  onChange,
  onSave,
  onDiscard,
  onClose,
  onAddCases,
}: {
  open: boolean;
  draft: RequirementDraft | null;
  dirty: boolean;
  saving: boolean;
  /** Names of the plans that list this requirement. */
  plans: string[];
  caseById: Map<string, TestCase>;
  statuses: Record<string, string>;
  menuItems: MenuItem[];
  saveShortcut: string;
  onChange: (patch: Partial<RequirementDraft>) => void;
  onSave: () => void;
  onDiscard: () => void;
  onClose: () => void;
  onAddCases: () => void;
}) {
  const isNew = !draft?.id;
  const linked = (draft?.case_ids || []).filter((id) => caseById.has(id));
  const counts = countOutcomes(linked, statuses);
  const state = requirementState(linked, counts);
  const canSave = Boolean(draft?.title.trim()) && !saving && (dirty || isNew);
  const fieldClass = cx(
    'rounded-md border border-transparent bg-transparent px-1.5 text-text placeholder:text-text-mute',
    'hover:border-line focus:border-accent focus:bg-panel-alt focus:outline-none focus-visible:!outline-none focus:ring-2 focus:ring-accent/25',
  );

  return (
    <Drawer
      open={open && Boolean(draft)}
      title={draft ? (isNew ? 'New requirement' : draft.title || 'Requirement') : 'Requirement'}
      hideHeader
      width="max-w-[38rem]"
      onClose={onClose}
      footer={draft && (dirty || isNew) ? (
        <div className="flex w-full items-center gap-2">
          <span className="mr-auto flex items-center gap-1.5 text-caption text-text-mute">
            <span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />
            {isNew ? 'Not saved yet' : 'Unsaved changes'}
          </span>
          <Button small tone="ghost" onClick={isNew ? onClose : onDiscard}>{isNew ? 'Cancel' : 'Discard'}</Button>
          <Button small tone="primary" icon="save" disabled={!canSave} loading={saving} title={'Save (' + saveShortcut + ')'} onClick={onSave}>
            {isNew ? 'Create requirement' : 'Save'}
          </Button>
        </div>
      ) : undefined}
    >
      {draft ? (
        <div className="flex flex-col">
          <header className="sticky top-0 z-10 border-b border-line bg-elevated px-4 pb-3 pt-3">
            <div className="flex items-center gap-2">
              <input
                data-autofocus={isNew ? true : undefined}
                value={draft.key}
                onChange={(event) => onChange({ key: event.target.value })}
                placeholder="KEY-1"
                aria-label="Requirement key"
                className={cx(fieldClass, 'h-8 w-28 shrink-0 font-mono text-caption font-semibold')}
              />
              <Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge>
              <span className="ml-auto flex items-center gap-1">
                {isNew ? null : <Menu label="Requirement actions" items={menuItems} />}
                <IconButton icon="close" label="Close panel" onClick={onClose} />
              </span>
            </div>
            <input
              value={draft.title}
              onChange={(event) => onChange({ title: event.target.value })}
              placeholder="Requirement title"
              aria-label="Requirement title"
              className={cx(fieldClass, 'mt-1 h-9 w-full text-title font-bold')}
            />
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-1.5 text-caption text-text-mute">
              <span>{formatCount(linked.length, 'linked case')}</span>
              <span title={plans.join(', ') || undefined}>{plans.length ? `In ${formatCount(plans.length, 'plan')}` : 'Not in a plan'}</span>
              {linked.length ? <OutcomeSummary counts={counts} /> : null}
            </div>
          </header>

          <section className="px-4 pt-3" aria-label="Requirement details">
            <label className="block text-caption font-semibold text-text-dim" htmlFor="requirement-details">Details</label>
            <Textarea
              id="requirement-details"
              className="mt-1 min-h-[5.5rem]"
              value={draft.description}
              onChange={(event) => onChange({ description: event.target.value })}
              placeholder="Acceptance criteria, rules, or a link to the story"
            />
          </section>

          <section className="px-4 pb-4 pt-4" aria-label="Linked cases">
            <div className="mb-2 flex items-center gap-2">
              <h3 className="text-caption font-bold text-text">Linked cases</h3>
              <span className="min-w-0 truncate text-caption text-text-mute">A requirement is covered when at least one case is linked.</span>
              <Button small icon="plus" className="ml-auto shrink-0 whitespace-nowrap" onClick={onAddCases}>Add cases</Button>
            </div>
            <OrderedCaseList
              label="Linked cases"
              ordered={false}
              caseIds={linked}
              caseById={caseById}
              statuses={statuses}
              onChange={(ids) => onChange({ case_ids: ids })}
              empty={(
                <EmptyState
                  icon="flask"
                  title="No linked cases"
                  body="Link the cases that verify this requirement. Their latest results show here and in the matrix."
                  action={<Button tone="primary" icon="plus" onClick={onAddCases}>Add cases</Button>}
                />
              )}
            />
          </section>
        </div>
      ) : null}
    </Drawer>
  );
}
