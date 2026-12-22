'use client';

import Link from 'next/link';
import React, { useState } from 'react';

import Popover from '@/components/api-workspace/Popover';
import { countOutcomes } from '@/components/collections/OutcomeSummary';
import Icon from '@/components/ui/Icon';
import { Badge, Button, Checkbox, EmptyState, IconButton, Input, cx } from '@/components/ui/primitives';
import { formatCount } from '@/lib/format';
import type { ProjectRequirement } from '@/types/api';

/** Label a requirement as "KEY · Title". */
function requirementLabel(requirement: ProjectRequirement): string {
  return (requirement.key ? requirement.key + ' · ' : '') + requirement.title;
}

/**
 * List the requirements a plan covers and how well its cases cover them.
 *
 * For each linked requirement it shows how many of the requirement's cases
 * are in the plan, their latest results, and offers to add the missing ones.
 *
 * @param props - Linked IDs, all requirements, plan cases, statuses, and handlers.
 * @returns Requirements tab element.
 */
export default function PlanRequirements({
  requirementIds,
  requirements,
  caseIds,
  statuses,
  onChangeRequirements,
  onAddCases,
}: {
  requirementIds: string[];
  requirements: ProjectRequirement[];
  caseIds: string[];
  statuses: Record<string, string>;
  onChangeRequirements: (ids: string[]) => void;
  onAddCases: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const byId = new Map(requirements.map((item) => [item.id, item]));
  const linked = requirementIds.map((id) => byId.get(id)).filter((item): item is ProjectRequirement => Boolean(item));
  const inPlan = new Set(caseIds);
  const needle = search.trim().toLowerCase();
  const choices = requirements.filter((item) => !needle || requirementLabel(item).toLowerCase().includes(needle));
  const uncovered = linked.filter((item) => !(item.case_ids || []).some((id) => inPlan.has(id))).length;

  /** Link or unlink one requirement. */
  const toggle = (id: string) => onChangeRequirements(requirementIds.includes(id) ? requirementIds.filter((value) => value !== id) : [...requirementIds, id]);

  const picker = (
    <Popover
      label="Link requirements"
      role="dialog"
      align="start"
      width="w-[22rem]"
      trigger={(props) => (
        <Button small icon="plus" {...props}>Link requirements</Button>
      )}
    >
      {() => (
        <div className="flex flex-col gap-1.5 p-1">
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search requirements" aria-label="Search requirements" className="!h-8 text-caption" />
          <ul className="flex flex-col">
            {choices.map((item) => (
              <li key={item.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-caption text-text hover:bg-hover">
                  <Checkbox checked={requirementIds.includes(item.id)} onChange={() => toggle(item.id)} />
                  <span className="min-w-0 flex-1 truncate">{requirementLabel(item)}</span>
                  <span className="shrink-0 text-micro text-text-mute">{formatCount((item.case_ids || []).length, 'case')}</span>
                </label>
              </li>
            ))}
            {!choices.length ? (
              <li className="px-1.5 py-3 text-center text-caption text-text-mute">
                {requirements.length ? 'No requirements match.' : 'No requirements yet. Add them in Traceability.'}
              </li>
            ) : null}
          </ul>
        </div>
      )}
    </Popover>
  );

  if (!linked.length) {
    return (
      <EmptyState
        icon="route"
        title="No requirements linked"
        body="Link the requirements this plan verifies to see which ones its cases cover."
        action={<div className="flex items-center gap-2">{picker}<Link href="/workspace/rtm" className="text-caption font-semibold text-accent hover:underline">Open Traceability</Link></div>}
      />
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {picker}
        <span className="text-caption text-text-mute">
          {formatCount(linked.length, 'requirement')}
          {uncovered ? <span className="font-semibold text-warn">{' · ' + uncovered + ' without a case in this plan'}</span> : ' · all have cases in this plan'}
        </span>
        <Link href="/workspace/rtm" className="ml-auto text-caption font-semibold text-accent hover:underline">Open Traceability</Link>
      </div>
      <ul className="overflow-hidden rounded-md border border-line bg-panel">
        {linked.map((item) => {
          const reqCases = (item.case_ids || []).map(String);
          const covered = reqCases.filter((id) => inPlan.has(id));
          const missing = reqCases.filter((id) => !inPlan.has(id));
          const counts = countOutcomes(covered, statuses);
          const none = !covered.length;
          return (
            <li key={item.id} className={cx('flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-soft px-3 py-1.5 last:border-b-0', none && 'bg-warn-soft/40')}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-caption font-semibold text-text" title={requirementLabel(item)}>{requirementLabel(item)}</span>
                <span className={cx('block text-micro', none ? 'text-warn' : 'text-text-mute')}>
                  {reqCases.length
                    ? `${covered.length} of ${formatCount(reqCases.length, 'linked case')} in this plan`
                    : 'No cases linked to this requirement yet'}
                </span>
              </span>
              {covered.length ? (
                <span className="flex shrink-0 items-center gap-1">
                  {counts.passed ? <Badge tone="ok">{counts.passed} passed</Badge> : null}
                  {counts.failed ? <Badge tone="bad">{counts.failed} failed</Badge> : null}
                  {counts.attention ? <Badge tone="warn">{counts.attention} blocked</Badge> : null}
                  {counts.notRun ? <Badge tone="neutral" dot={false}>{counts.notRun} not run</Badge> : null}
                </span>
              ) : null}
              {missing.length ? (
                <Button small tone="ghost" icon="plus" onClick={() => onAddCases(missing)}>
                  Add {formatCount(missing.length, 'missing case')}
                </Button>
              ) : null}
              <IconButton icon="close" label={'Unlink ' + requirementLabel(item)} className="!h-7 !w-7" onClick={() => toggle(item.id)} />
            </li>
          );
        })}
      </ul>
      <p className="flex items-center gap-1.5 text-micro text-text-mute">
        <Icon name="info" size={12} />
        Requirement-to-case links are edited in Traceability; here you choose which requirements the plan verifies.
      </p>
    </div>
  );
}
