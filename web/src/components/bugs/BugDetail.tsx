'use client';

import React, { useState } from 'react';
import Link from 'next/link';

import { Badge, Button, IconButton, Select, Textarea, cx } from '@/components/ui/primitives';
import {
  BUG_PRIORITIES, BUG_SEVERITIES, bugActions, bugStatusTone, isBugClosed, priorityTone, severityTone,
  type Bug, type BugAction, type BugHistoryEntry,
} from '@/lib/bugs';
import { formatTimestamp, relativeTime } from '@/lib/format';
import { outcomeTone } from '@/lib/testcases';
import type { TestCase } from '@/types/api';

const FIELD_LABEL: Record<string, string> = {
  title: 'title', description: 'description', steps_to_reproduce: 'steps', expected_result: 'expected result',
  actual_result: 'actual result', environment: 'environment',
};

/** One line saying what a history entry did. */
function describeEntry(entry: BugHistoryEntry): React.ReactNode {
  switch (entry.type) {
    case 'created':
      return 'reported this bug';
    case 'status':
      return <>moved it from <strong>{entry.from}</strong> to <strong>{entry.to}</strong></>;
    case 'change':
      if (entry.field === 'assignee') return entry.to ? <>assigned it to <strong>{entry.to}</strong></> : 'removed the assignee';
      return <>changed {entry.field} from <strong>{entry.from || 'none'}</strong> to <strong>{entry.to}</strong></>;
    case 'edit':
      return `edited the ${(entry.fields || []).map((field) => FIELD_LABEL[field] || field).join(', ')}`;
    case 'links': {
      const parts = [entry.added ? `linked ${entry.added} case${entry.added === 1 ? '' : 's'}` : '', entry.removed ? `unlinked ${entry.removed}` : ''].filter(Boolean);
      return parts.join(' and ') || 'changed the linked cases';
    }
    case 'comment':
      return 'commented';
    default:
      return 'updated it';
  }
}

/** A titled block of bug text, skipped when empty. */
function Section({ title, text }: { title: string; text?: string }) {
  if (!text?.trim()) return null;
  return (
    <div>
      <h4 className="text-micro font-semibold uppercase tracking-wide text-text-mute">{title}</h4>
      <p className="mt-0.5 whitespace-pre-wrap text-caption leading-5 text-text">{text}</p>
    </div>
  );
}

/**
 * The side panel for one bug: workflow actions, fields, linked cases with
 * their latest results, and the history with comments.
 *
 * @param props - The bug, lookups, and handlers for each change.
 * @returns Detail panel.
 */
export default function BugDetail({
  bug, caseById, latestStatus, members, onAction, onField, onEdit, onManageLinks, onDelete, onComment, onClose,
}: {
  bug: Bug;
  caseById: Map<string, TestCase>;
  latestStatus: Record<string, string>;
  members: string[];
  onAction: (action: BugAction) => void;
  onField: (field: 'severity' | 'priority' | 'assignee', value: string) => void;
  onEdit: () => void;
  onManageLinks: () => void;
  onDelete: () => void;
  onComment: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [comment, setComment] = useState('');
  const [posting, setPosting] = useState(false);
  const closed = isBugClosed(bug.status);
  const retest = bug.status === 'Fixed' || bug.status === 'Ready for retest';
  const history = [...bug.history].reverse();
  const select = 'h-8 text-caption';

  /** Post the comment, keeping the text if it fails. */
  async function post() {
    if (!comment.trim()) return;
    setPosting(true);
    try {
      await onComment(comment.trim());
      setComment('');
    } catch {
      // The tracker shows the error; keep the text so it can be sent again.
    } finally {
      setPosting(false);
    }
  }

  return (
    <aside className="flex min-h-0 flex-col rounded-lg border border-line bg-panel shadow-1" aria-label={`Bug ${bug.key}`}>
      <header className="border-b border-line-soft px-4 py-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-caption font-semibold text-text-mute">{bug.key}</span>
              <Badge tone={bugStatusTone(bug.status)} dot>{bug.status}</Badge>
              {bug.reopen_count ? <span className="text-micro text-text-mute">reopened {bug.reopen_count}x</span> : null}
            </div>
            <h2 className="mt-1 text-body font-bold leading-snug text-text">{bug.title}</h2>
            <p className="mt-0.5 text-micro text-text-mute">
              Reported by {bug.reporter || 'someone'} {relativeTime(bug.created_at)}
              {bug.run_id ? (
                <> · from run {bug.run_deleted_at
                  ? <span>{bug.run_name || 'run'} (deleted)</span>
                  : <Link href={`/workspace/runs/${encodeURIComponent(bug.run_id)}`} className="font-semibold text-accent hover:underline">{bug.run_name || 'run'}</Link>}</>
              ) : null}
            </p>
          </div>
          <IconButton icon="edit" label="Edit bug" onClick={onEdit} />
          <IconButton icon="trash" label="Delete bug" onClick={onDelete} />
          <IconButton icon="close" label="Close panel" onClick={onClose} />
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {bugActions(bug.status).map((action) => (
            <Button key={action.to + action.label} small tone={action.primary ? 'primary' : 'secondary'} onClick={() => onAction(action)}>{action.label}</Button>
          ))}
        </div>
      </header>

      <div className="aa-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
        <div className="grid grid-cols-3 gap-2">
          <label className="text-micro font-semibold text-text-mute"><span className="mb-1 flex items-center gap-1.5">Severity <span className={cx('h-1.5 w-1.5 rounded-full', severityTone(bug.severity) === 'bad' ? 'bg-bad' : severityTone(bug.severity) === 'warn' ? 'bg-warn' : 'bg-text-mute')} /></span>
            <Select className={select} value={bug.severity} onChange={(event) => onField('severity', event.target.value)}>{BUG_SEVERITIES.map((item) => <option key={item}>{item}</option>)}</Select>
          </label>
          <label className="text-micro font-semibold text-text-mute"><span className="mb-1 flex items-center gap-1.5">Priority <span className={cx('h-1.5 w-1.5 rounded-full', priorityTone(bug.priority) === 'bad' ? 'bg-bad' : priorityTone(bug.priority) === 'warn' ? 'bg-warn' : 'bg-text-mute')} /></span>
            <Select className={select} value={bug.priority} onChange={(event) => onField('priority', event.target.value)}>{BUG_PRIORITIES.map((item) => <option key={item}>{item}</option>)}</Select>
          </label>
          <label className="text-micro font-semibold text-text-mute"><span className="mb-1 block">Assignee</span>
            <Select className={select} value={bug.assignee || ''} onChange={(event) => onField('assignee', event.target.value)}>
              <option value="">Unassigned</option>
              {[...new Set([...members, bug.assignee].filter(Boolean))].map((item) => <option key={item} value={item}>{item}</option>)}
            </Select>
          </label>
        </div>

        {closed && (bug.resolution || bug.duplicate_of) ? (
          <div className="rounded-md border border-line-soft bg-panel-alt px-3 py-2 text-caption">
            <p className="font-semibold text-text">{bug.status === 'Duplicate' ? 'Duplicate' : bug.status === 'Closed' ? 'Resolution' : "Won't fix"}
              <span className="font-normal text-text-mute"> · {bug.closed_by || 'someone'}, {formatTimestamp(bug.closed_at)}</span></p>
            {bug.duplicate_of ? (
              <p className="mt-0.5 text-text-dim">Duplicate of <span className="font-mono font-semibold">{bug.duplicate_of.key}</span> {bug.duplicate_of.title}</p>
            ) : null}
            {bug.resolution ? <p className="mt-0.5 whitespace-pre-wrap text-text-dim">{bug.resolution}</p> : null}
          </div>
        ) : null}

        {retest && bug.case_ids.length ? (
          <p className="rounded-md border border-info/35 bg-info-soft px-3 py-2 text-caption text-text">
            Retest the linked cases, then close the bug or reopen it with what still fails.
          </p>
        ) : null}

        <div className="space-y-3">
          <Section title="Description" text={bug.description} />
          <Section title="Steps to reproduce" text={bug.steps_to_reproduce} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Section title="Expected" text={bug.expected_result} />
            <Section title="Actual" text={bug.actual_result} />
          </div>
          <Section title="Environment" text={bug.environment} />
          {!bug.description && !bug.steps_to_reproduce && !bug.expected_result && !bug.actual_result ? (
            <p className="text-caption text-text-mute">No details yet. <button type="button" className="font-semibold text-accent hover:underline" onClick={onEdit}>Add steps and results</button>.</p>
          ) : null}
        </div>

        <section>
          <div className="mb-1.5 flex items-center justify-between">
            <h3 className="text-caption font-bold text-text">Linked cases <span className="font-normal text-text-mute">({bug.case_ids.length})</span></h3>
            <Button small tone="ghost" icon="edit" onClick={onManageLinks}>Manage links</Button>
          </div>
          {bug.case_ids.length ? (
            <ul className="divide-y divide-line-soft rounded-md border border-line">
              {bug.case_ids.map((id) => {
                const testCase = caseById.get(id);
                const status = latestStatus[id];
                return (
                  <li key={id} className="flex items-center gap-2 px-3 py-1.5 text-caption">
                    <span className={cx('min-w-0 flex-1 truncate', testCase ? 'text-text' : 'text-text-mute')}>{testCase?.name || 'Case no longer saved'}</span>
                    {status ? <Badge tone={outcomeTone(status)}>{status.replace(/_/g, ' ')}</Badge> : <span className="text-micro text-text-mute">not run</span>}
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-caption text-text-mute">No cases linked.</p>}
          {bug.deleted_cases?.length ? (
            <p className="mt-1.5 text-micro text-text-mute">Deleted cases: {bug.deleted_cases.map((item) => item.name || 'Unnamed case').join(', ')}</p>
          ) : null}
        </section>

        <section>
          <h3 className="mb-2 text-caption font-bold text-text">Activity</h3>
          <div className="mb-3 space-y-1.5">
            <Textarea rows={2} value={comment} maxLength={4000} onChange={(event) => setComment(event.target.value)} placeholder="Add a comment" aria-label="Comment"
              onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void post(); }} />
            <div className="flex justify-end"><Button small loading={posting} disabled={!comment.trim() || posting} onClick={() => void post()}>Comment</Button></div>
          </div>
          <ol className="relative space-y-3 border-l border-line pl-4">
            {history.map((entry) => (
              <li key={entry.id} className="relative">
                <span className={cx('absolute -left-[21px] top-1.5 h-2 w-2 rounded-full border-2 border-panel', entry.type === 'status' ? 'bg-accent' : entry.type === 'comment' ? 'bg-info' : 'bg-text-mute')} />
                <p className="text-caption text-text-dim"><strong className="text-text">{entry.by || 'someone'}</strong> {describeEntry(entry)}
                  <span className="text-micro text-text-mute" title={formatTimestamp(entry.at)}> · {relativeTime(entry.at)}</span></p>
                {entry.type === 'comment' && entry.text ? (
                  <p className="mt-1 whitespace-pre-wrap rounded-md border border-line-soft bg-panel-alt px-2.5 py-1.5 text-caption text-text">{entry.text}</p>
                ) : entry.note ? <p className="mt-0.5 whitespace-pre-wrap text-caption text-text-mute">{entry.note}</p> : null}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </aside>
  );
}
