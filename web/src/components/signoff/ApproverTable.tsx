'use client';

import React from 'react';

import { Badge, Button, IconButton, Input, Select, Textarea } from '@/components/ui/primitives';
import { SIGNOFF_DECISIONS, newApprover, signoffStatus, type Approver } from '@/lib/releaseDocs';

/**
 * Edit the hand-filled sign-off block as a compact table: one row per
 * approver, with a comments line once a decision is recorded.
 *
 * @param props - Current rows, due date, and change handlers.
 * @returns Approver table element.
 */
export default function ApproverTable({ approvers, due, onDue, onChange }: {
  approvers: Approver[];
  due: string;
  onDue: (value: string) => void;
  onChange: (next: Approver[]) => void;
}) {
  /** Change one field of one approver row. */
  function set(index: number, patch: Partial<Approver>) {
    onChange(approvers.map((row, position) => (position === index ? { ...row, ...patch } : row)));
  }
  const status = signoffStatus(approvers);

  return (
    <div className="flex flex-col gap-2">
      <p className="text-micro text-text-mute">Record each decision as the approver gives it. The UAT report and sign-off mail use these rows as written.</p>
      {approvers.length ? (
        <div className="@container overflow-hidden rounded-md border border-line">
          {approvers.map((row, index) => (
            <div key={index} className="border-b border-line-soft p-2 last:border-b-0">
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2rem] items-center gap-1.5 @min-[40rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_11rem_8.5rem_2rem]">
                <Input className="!h-8 text-caption" value={row.name} onChange={(event) => set(index, { name: event.target.value })} placeholder="Approver name" aria-label={`Approver ${index + 1} name`} />
                <Input className="!h-8 text-caption" value={row.role} onChange={(event) => set(index, { role: event.target.value })} placeholder="Role, e.g. Product owner" aria-label={`Approver ${index + 1} role`} />
                <Select className="col-span-1 !h-8 text-caption @max-[40rem]:order-4" value={row.decision} onChange={(event) => set(index, { decision: event.target.value as Approver['decision'] })} aria-label={`Approver ${index + 1} decision`}>
                  {SIGNOFF_DECISIONS.map((decision) => <option key={decision}>{decision}</option>)}
                </Select>
                <Input className="!h-8 text-caption @max-[40rem]:order-5" type="date" value={row.date} onChange={(event) => set(index, { date: event.target.value })} aria-label={`Approver ${index + 1} decision date`} />
                <IconButton icon="close" label={`Remove approver ${index + 1}`} className="!h-8 !w-8 hover:text-bad @max-[40rem]:order-3" onClick={() => onChange(approvers.filter((_, position) => position !== index))} />
              </div>
              {row.decision !== 'Pending' ? (
                <Textarea
                  className="mt-1.5 min-h-[2.25rem] text-caption [field-sizing:content]"
                  value={row.comments}
                  onChange={(event) => set(index, { comments: event.target.value })}
                  placeholder={row.decision === 'Approved with conditions' ? 'Conditions to meet before release' : row.decision === 'Rejected' ? 'Reason for rejection' : 'Comments (optional)'}
                  aria-label={`Approver ${index + 1} comments`}
                />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button small icon="plus" onClick={() => onChange([...approvers, newApprover()])}>Add approver</Button>
        {status ? <Badge tone={status.tone}>{status.label}</Badge> : null}
        <label className="ml-auto flex items-center gap-2 whitespace-nowrap text-caption font-semibold text-text-dim">
          Sign-off due
          <Input className="!h-8 w-40 text-caption" type="date" value={due} onChange={(event) => onDue(event.target.value)} />
        </label>
      </div>
    </div>
  );
}
