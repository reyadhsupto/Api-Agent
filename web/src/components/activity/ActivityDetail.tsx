'use client';

import Link from 'next/link';
import React, { useState } from 'react';

import DiffView from '@/components/ui/DiffView';
import Markdown from '@/components/ui/Markdown';
import { Badge, Button, Menu, Notice, Skeleton, Tabs, cx, type MenuItem } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { formatTimestamp, prettyPayload } from '@/lib/format';
import type { SectionDiff, TestCase } from '@/types/api';

import { listOf, recordOf, rowStatus, rowTitle, type ActivityStream } from './activityModel';

export type { ActivityStream } from './activityModel';

type DetailTab = 'overview' | 'prompt' | 'response' | 'context' | 'raw';

/** Describe a case count for the facts grid; empty when there are none. */
function caseCount(count: number): string {
  if (!count) return '';
  return count === 1 ? '1 case' : `${count} cases`;
}

/**
 * Read a stored value as trimmed text.
 *
 * @param value - Stored scalar or payload.
 * @returns Text, or an empty string when there is nothing.
 */
function textOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value.trim() : prettyPayload(value).trim();
}

/**
 * Render a titled block of the overview.
 *
 * @param props - Title, optional count, and content.
 * @returns Section element.
 */
function Block({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="flex items-center gap-1.5 text-micro font-bold uppercase tracking-eyebrow text-text-mute">
        {title}
        {count !== undefined ? <span className="rounded-pill bg-chip-fill px-1.5 font-mono normal-case tracking-normal text-text-dim">{count}</span> : null}
      </h3>
      {children}
    </section>
  );
}

/**
 * Render label and value pairs in a compact grid, skipping empty values.
 *
 * @param props - Pairs to show.
 * @returns Facts grid.
 */
function Facts({ items }: { items: Array<[string, unknown]> }) {
  const shown = items.filter(([, value]) => textOf(value));
  if (!shown.length) return null;
  return (
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-md border border-line bg-panel-alt px-3 py-2 text-caption sm:grid-cols-[max-content_minmax(0,1fr)_max-content_minmax(0,1fr)]">
      {shown.map(([label, value]) => (
        <React.Fragment key={label}>
          <dt className="text-text-mute">{label}</dt>
          <dd className="aa-wrap-anywhere min-w-0 text-text">{textOf(value)}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/**
 * Show a long prompt, response, or payload with copy and wrap controls.
 *
 * @param props - Text and what it is.
 * @returns Code block element.
 */
function CodeBlock({ text, label }: { text: string; label: string }) {
  const [wrap, setWrap] = useState(true);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 pb-2 text-micro text-text-mute">
        <span>{text.length.toLocaleString()} characters</span>
        <span className="ml-auto flex items-center gap-1.5">
          <Button small tone="ghost" onClick={() => setWrap((value) => !value)} aria-pressed={wrap}>{wrap ? 'No wrap' : 'Wrap'}</Button>
          <Button
            small
            icon="copy"
            onClick={() => void navigator.clipboard.writeText(text).then(() => showToast(`${label} copied.`, 'success'))}
          >
            Copy
          </Button>
        </span>
      </div>
      <pre className={cx(
        'aa-scroll min-h-0 flex-1 overflow-auto rounded-md border border-line-soft bg-code-bg p-3 font-mono text-micro leading-relaxed text-text',
        wrap ? 'aa-wrap-anywhere whitespace-pre-wrap' : 'whitespace-pre',
      )}
      >
        {text}
      </pre>
    </div>
  );
}

/**
 * Overview of a generation record: requirements, cases, endpoints, coverage, and clarifications.
 *
 * @param props - Full record and a case lookup.
 * @returns Overview content.
 */
function GenerationOverview({ record, caseById }: { record: Record<string, unknown>; caseById: Map<string, TestCase> | null }) {
  const business = textOf(record.business_requirements);
  const run = textOf(record.run_business_requirements);
  const generation = textOf(record.generation_requirements);
  const cases = listOf(record.generated_case_ids).map(String);
  const endpoints = listOf(record.endpoints).map(recordOf);
  const requirements = listOf(recordOf(record.coverage_summary).requirements).map(recordOf);
  const questions = listOf(record.clarification_questions);
  const answers = recordOf(record.clarification_answers);

  return (
    <div className="flex flex-col gap-4">
      {business ? <Block title="Business requirements"><div className="rounded-md border border-line px-3 py-2"><Markdown content={business} /></div></Block> : null}
      {run && run !== business ? <Block title="Run requirements"><div className="rounded-md border border-line px-3 py-2"><Markdown content={run} /></div></Block> : null}
      {generation && generation !== business ? <Block title="Generation requirements"><div className="rounded-md border border-line px-3 py-2"><Markdown content={generation} /></div></Block> : null}

      {cases.length ? (
        <Block title="Generated cases" count={cases.length}>
          <ul className="divide-y divide-line-soft overflow-hidden rounded-md border border-line">
            {cases.slice(0, 50).map((id) => {
              const item = caseById?.get(id);
              return (
                <li key={id}>
                  <Link
                    href={'/workspace/test-cases?case=' + encodeURIComponent(id)}
                    className="flex items-center gap-2 px-3 py-1.5 text-caption hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                  >
                    <span className={cx('min-w-0 flex-1 truncate', item ? 'font-semibold text-text' : 'font-mono text-text-mute')}>{item?.name || id}</span>
                    {item || !caseById ? null : <span className="shrink-0 text-micro text-text-mute">archived or deleted</span>}
                  </Link>
                </li>
              );
            })}
            {cases.length > 50 ? <li className="px-3 py-1.5 text-micro text-text-mute">{cases.length - 50} more</li> : null}
          </ul>
        </Block>
      ) : null}

      {endpoints.length ? (
        <Block title="Endpoints used" count={endpoints.length}>
          <ul className="divide-y divide-line-soft overflow-hidden rounded-md border border-line">
            {endpoints.map((endpoint, index) => (
              <li key={String(endpoint.id || index)} className="flex items-center gap-2 px-3 py-1.5 text-caption">
                <span className="w-14 shrink-0 font-mono text-micro font-bold text-accent">{String(endpoint.method || 'GET')}</span>
                <span className="min-w-0 flex-1 truncate text-text">{String(endpoint.name || endpoint.url || 'Request')}</span>
                {endpoint.url && endpoint.name ? <span className="min-w-0 max-w-[45%] truncate font-mono text-micro text-text-mute">{String(endpoint.url)}</span> : null}
              </li>
            ))}
          </ul>
        </Block>
      ) : null}

      {requirements.length ? (
        <Block title="Requirement coverage" count={requirements.length}>
          <ul className="divide-y divide-line-soft overflow-hidden rounded-md border border-line">
            {requirements.map((item, index) => {
              const statusRaw = String(item.status || (item.covered ? 'covered' : 'gap')).toLowerCase();
              const covered = item.covered === true || statusRaw === 'covered';
              return (
                <li key={String(index)} className="px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <Badge tone={covered ? 'ok' : statusRaw === 'partial' ? 'info' : 'warn'} dot={false}>{statusRaw}</Badge>
                    {item.ref || item.requirement_id ? <span className="font-mono text-micro text-text-mute">{String(item.ref || item.requirement_id)}</span> : null}
                  </div>
                  <p className="mt-1 text-caption text-text">{textOf(item.statement || item.requirement || item.description)}</p>
                  {textOf(item.note) ? <p className="mt-0.5 text-micro text-text-dim">{covered ? 'Evidence: ' : 'Gap: '}{textOf(item.note)}</p> : null}
                </li>
              );
            })}
          </ul>
        </Block>
      ) : null}

      {questions.length ? (
        <Block title="Clarifications" count={questions.length}>
          <ul className="divide-y divide-line-soft overflow-hidden rounded-md border border-line">
            {questions.map((entry, index) => {
              const question = typeof entry === 'string' ? { question: entry } : recordOf(entry);
              const id = String(question.id || 'question_' + String(index));
              const answer = typeof answers[id] === 'string' ? String(answers[id]).trim() : '';
              return (
                <li key={id} className="px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-micro text-text-mute">Q{index + 1}</span>
                    <Badge tone={answer ? 'info' : 'warn'} dot={false}>{answer ? 'Answered' : 'Open'}</Badge>
                  </div>
                  <p className="mt-1 text-caption font-semibold text-text">{textOf(question.question || question.text)}</p>
                  {textOf(question.why) ? <p className="mt-0.5 text-micro text-text-dim">{textOf(question.why)}</p> : null}
                  {answer ? <p className="mt-1 border-l-2 border-ok pl-2 text-caption text-text-dim">{answer}</p> : null}
                </li>
              );
            })}
          </ul>
        </Block>
      ) : null}

      {!business && !cases.length && !endpoints.length && !requirements.length && !questions.length ? (
        <p className="text-caption text-text-mute">This record has no requirements, cases, or endpoints. The prompt and response tabs show what was sent.</p>
      ) : null}
    </div>
  );
}

/**
 * Overview of a knowledge event: source, page drafts, proposals, and submission.
 *
 * @param props - Full record.
 * @returns Overview content.
 */
function KnowledgeOverview({ record }: { record: Record<string, unknown> }) {
  const payload = recordOf(record.payload);
  const merged = Object.keys(payload).length ? payload : record;
  const summary = recordOf(record.summary);
  const submission = recordOf(record.submission);
  const pages = (listOf(summary.pages).length ? listOf(summary.pages) : listOf(merged.pages)).map(recordOf);
  const proposals = (listOf(summary.proposals).length ? listOf(summary.proposals) : listOf(merged.proposals)).map(recordOf);
  const source = textOf(merged.source_excerpt || merged.source_text || merged.original_source);

  return (
    <div className="flex flex-col gap-4">
      {source ? <Block title="Source"><div className="rounded-md border border-line px-3 py-2"><Markdown content={source} /></div></Block> : null}
      {pages.length ? (
        <Block title="Pages" count={pages.length}>
          <div className="flex flex-col gap-2">
            {pages.map((page, index) => {
              const diffs = listOf(page.section_diffs) as SectionDiff[];
              return (
                <div key={String(index)} className="rounded-md border border-line p-2.5">
                  <div className="flex items-center gap-1.5">
                    <Badge tone="neutral" dot={false}>{String(page.scope_type || 'page')}</Badge>
                    <span className="min-w-0 flex-1 truncate text-body-sm font-semibold text-text">{String(page.scope_name || page.name || 'Untitled page')}</span>
                    {page.error ? <Badge tone="bad" dot={false}>failed</Badge> : null}
                  </div>
                  {page.error ? <p className="aa-wrap-anywhere mt-1 text-caption text-bad">{String(page.error)}</p> : null}
                  {diffs.length ? <div className="mt-2"><DiffView sections={diffs} /></div> : null}
                  {page.draft && !diffs.length ? <div className="mt-2"><Markdown content={String(page.draft)} /></div> : null}
                </div>
              );
            })}
          </div>
        </Block>
      ) : null}
      {proposals.length ? (
        <Block title="Fact proposals" count={proposals.length}>
          <ul className="divide-y divide-line-soft overflow-hidden rounded-md border border-line">
            {proposals.map((proposal, index) => (
              <li key={String(index)} className="px-3 py-2">
                <div className="flex items-center gap-1.5">
                  {proposal.category ? <Badge tone="info" dot={false}>{String(proposal.category)}</Badge> : null}
                  {proposal.scope_name ? <span className="text-micro text-text-mute">{String(proposal.scope_name)}</span> : null}
                </div>
                <p className="mt-1 text-caption text-text">{String(proposal.statement || proposal.title || proposal.content || '')}</p>
                {proposal.source_quote ? <p className="aa-wrap-anywhere mt-1 border-l-2 border-line-accent pl-2 text-micro text-text-mute">{String(proposal.source_quote)}</p> : null}
              </li>
            ))}
          </ul>
        </Block>
      ) : null}
      {Object.keys(submission).length ? (
        <Block title="Retained submission">
          <pre className="aa-scroll aa-wrap-anywhere max-h-80 overflow-auto whitespace-pre-wrap rounded-md border border-line-soft bg-code-bg p-3 font-mono text-micro text-text">{prettyPayload(submission)}</pre>
        </Block>
      ) : null}
      {!source && !pages.length && !proposals.length && !Object.keys(submission).length ? (
        <p className="text-caption text-text-mute">This event recorded no source text, pages, or proposals.</p>
      ) : null}
    </div>
  );
}

/**
 * Context a generation used: Knowledge Hub page versions, the effective
 * context text, and the endpoint snapshot.
 *
 * @param props - Full record.
 * @returns Context content, or null when the record has none.
 */
function GenerationContext({ record }: { record: Record<string, unknown> }) {
  const hub = recordOf(record.knowledge_hub_context || record.project_brief_context);
  const versions = listOf(hub.versions).map(recordOf);
  const effective = textOf(record.effective_generation_context);
  const snapshot = record.endpoint_snapshot;
  return (
    <div className="flex flex-col gap-4">
      <Block title="Knowledge Hub pages used" count={versions.length}>
        {versions.length ? (
          <ul className="divide-y divide-line-soft overflow-hidden rounded-md border border-line">
            {versions.map((version, index) => (
              <li key={String(version.version_id || index)} className="flex items-center gap-2 px-3 py-1.5 text-caption">
                <Badge tone="neutral" dot={false}>{String(version.scope_type || 'page')}</Badge>
                <span className="min-w-0 flex-1 truncate text-text">{String(version.scope_name || 'Page')}</span>
                {version.version_number ? <span className="shrink-0 font-mono text-micro text-text-mute">v{String(version.version_number)}</span> : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-caption text-text-mute">No Hub pages were selected for this generation.</p>}
      </Block>
      {effective ? (
        <Block title="Effective generation context">
          <pre className="aa-scroll aa-wrap-anywhere max-h-80 overflow-auto whitespace-pre-wrap rounded-md border border-line-soft bg-code-bg p-3 font-mono text-micro text-text">{effective}</pre>
        </Block>
      ) : null}
      {snapshot ? (
        <Block title="Endpoint snapshot">
          <pre className="aa-scroll aa-wrap-anywhere max-h-96 overflow-auto whitespace-pre-wrap rounded-md border border-line-soft bg-code-bg p-3 font-mono text-micro text-text">{prettyPayload(snapshot)}</pre>
        </Block>
      ) : null}
    </div>
  );
}

/**
 * Show one activity record in the detail pane: a header with its status and
 * model, then Overview, Prompt, Response, Context, and Raw tabs. Tabs with
 * nothing to show are left out.
 *
 * @param props - Stream, full record (null while loading), and case lookup.
 * @returns Detail pane element.
 */
export default function ActivityDetail({
  stream,
  row,
  loading,
  caseById,
}: {
  stream: ActivityStream;
  row: Record<string, unknown> | null;
  loading: boolean;
  caseById: Map<string, TestCase> | null;
}) {
  const [tab, setTab] = useState<DetailTab>('overview');
  const [shownId, setShownId] = useState<unknown>(row?.id);

  // A different record opens on its overview.
  if (row?.id !== shownId) {
    setShownId(row?.id);
    setTab('overview');
  }

  if (loading || !row) {
    return (
      <div className="flex flex-col gap-3 p-5" role="status" aria-label="Loading record">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  const payload = recordOf(row.payload);
  const merged = stream === 'knowledge' && Object.keys(payload).length ? payload : row;
  const summary = recordOf(row.summary);
  const provider = recordOf(merged.provider_metadata);
  const providerName = textOf(merged.provider || provider.provider);
  const modelName = textOf(merged.model || provider.model);
  const finish = textOf(merged.finish_reason || provider.finish_reason);
  const prompt = textOf(merged.prompt_messages ?? merged.prompt ?? merged.request_prompt);
  const response = textOf(merged.raw_response ?? merged.response_text ?? merged.llm_response ?? merged.response);
  const error = textOf(merged.error || summary.error);
  const status = rowStatus(stream, stream === 'generation' ? merged : row);
  const created = String(row.created_at || row.timestamp || '');
  const hasContext = stream === 'generation' && Boolean(
    listOf(recordOf(merged.knowledge_hub_context || merged.project_brief_context).versions).length
    || textOf(merged.effective_generation_context) || merged.endpoint_snapshot,
  );

  const tabs: Array<{ id: DetailTab; label: string }> = [
    { id: 'overview', label: 'Overview' },
    ...(prompt ? [{ id: 'prompt' as const, label: 'Prompt' }] : []),
    ...(response ? [{ id: 'response' as const, label: 'Response' }] : []),
    ...(hasContext ? [{ id: 'context' as const, label: 'Context' }] : []),
    { id: 'raw', label: 'Raw JSON' },
  ];
  const activeTab = tabs.some((item) => item.id === tab) ? tab : 'overview';

  const menuItems: MenuItem[] = [
    { label: 'Copy record ID', icon: 'copy', onSelect: () => void navigator.clipboard.writeText(String(row.id)).then(() => showToast('Record ID copied.', 'success')) },
    { label: 'Copy link', icon: 'copy', onSelect: () => void navigator.clipboard.writeText(window.location.href).then(() => showToast('Link copied.', 'success')) },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-line bg-panel px-5 pt-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-title font-bold text-text">{rowTitle(stream, merged === row ? row : { ...row, ...merged })}</h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-mute">
              <Badge tone={status.tone}>{status.label}</Badge>
              <span title={created}>{formatTimestamp(created)}</span>
              {providerName || modelName ? <span className="whitespace-nowrap">{[providerName, modelName].filter(Boolean).join(' · ')}</span> : null}
              {stream === 'knowledge' && row.source_name ? <span className="min-w-0 truncate">{String(row.source_name)}</span> : null}
            </p>
          </div>
          <Menu label="Record actions" items={menuItems} />
        </div>
        <Tabs value={activeTab} onChange={(next) => setTab(next as DetailTab)} className="-mx-5 mt-2 border-b-0 px-4" tabs={tabs} />
      </header>

      <div className={cx('aa-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4', (activeTab === 'prompt' || activeTab === 'response' || activeTab === 'raw') && 'flex flex-col')}>
        {activeTab === 'overview' ? (
          <div className="flex flex-col gap-4">
            {error ? <Notice tone="bad" inline>{error}</Notice> : null}
            {finish === 'length' || finish === 'max_tokens' ? (
              <Notice tone="warn" inline>The provider stopped at its output-token limit, so the response is truncated.</Notice>
            ) : null}
            {stream === 'generation' ? (
              <Facts items={[
                ['Mode', merged.mode || merged.action],
                ['Project', merged.project_name],
                ['Release', merged.release_label || merged.revision_label],
                ['Finish', finish],
                ['Generated', caseCount(listOf(merged.generated_case_ids).length)],
                ['Archived', caseCount(listOf(merged.archived_case_ids).length)],
                ['Replaced by', merged.superseded_by_activity_id],
              ]}
              />
            ) : (
              <Facts items={[
                ['Event', String(row.event_type || '').replace(/_/g, ' ')],
                ['Source', row.source_name],
                ['Source type', row.source_type],
                ['Pages', summary.page_count],
                ['Proposals', summary.proposal_count],
                ['Finish', finish],
              ]}
              />
            )}
            {stream === 'generation' ? <GenerationOverview record={merged} caseById={caseById} /> : <KnowledgeOverview record={row} />}
          </div>
        ) : null}
        {activeTab === 'prompt' ? <CodeBlock text={prompt} label="Prompt" /> : null}
        {activeTab === 'response' ? <CodeBlock text={response} label="Response" /> : null}
        {activeTab === 'context' ? <GenerationContext record={merged} /> : null}
        {activeTab === 'raw' ? <CodeBlock text={prettyPayload(row)} label="Record" /> : null}
      </div>
    </div>
  );
}
