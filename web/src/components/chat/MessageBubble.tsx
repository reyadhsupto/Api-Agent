'use client';

import React, { useState } from 'react';

import { methodTextClass } from '@/components/api-workspace/draft';
import Icon from '@/components/ui/Icon';
import Markdown from '@/components/ui/Markdown';
import { cx } from '@/components/ui/primitives';
import { formatCount } from '@/lib/format';
import type { ChatMessage, ChatSource } from '@/types/api';

const LONG_MESSAGE = 1600;

/**
 * Format an ISO timestamp as local clock time.
 *
 * @param iso - Timestamp from the API.
 * @returns Time label, or empty text when the stamp is unusable.
 */
export function formatTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/**
 * Format an ISO timestamp as a local day label: Today, Yesterday, or a date.
 *
 * @param iso - Timestamp from the API.
 * @returns Day label, or an empty string when the stamp is unusable.
 */
export function formatDay(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((start(today) - start(date)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

/**
 * Read the knowledge records a message cited.
 *
 * @param message - Transcript message.
 * @returns Cited Hub pages and reviewed facts.
 */
function knowledgeSourcesOf(message: ChatMessage): ChatSource[] {
  return Array.isArray(message.knowledge_sources) ? message.knowledge_sources : [];
}

/**
 * Read the endpoints a message cited.
 *
 * Kept separate from knowledge sources on purpose: both lists can be populated
 * at once, so returning whichever exists first hides half of the evidence.
 *
 * @param message - Transcript message.
 * @returns Cited saved requests.
 */
function endpointSourcesOf(message: ChatMessage): ChatSource[] {
  return Array.isArray(message.endpoint_sources) ? message.endpoint_sources : [];
}

/** Title of one cited knowledge record. */
function knowledgeTitle(source: ChatSource): string {
  return String(source.title || source.name || source.id || 'record');
}

/** One-line summary of what a reply cited. */
function sourcesSummary(endpoints: number, knowledge: number): string {
  const parts = [endpoints ? formatCount(endpoints, 'endpoint') : '', knowledge ? formatCount(knowledge, 'knowledge page') : ''].filter(Boolean);
  return 'Used ' + parts.join(' · ');
}

/**
 * Render one transcript message.
 *
 * Your messages are right-aligned bubbles with the literal text you typed.
 * Assistant replies read as a document: Markdown at full column width, the
 * sources they used as an expandable line, and time, model, and Copy in a
 * footer that shows on hover or focus.
 *
 * @param props - Message to render and whether it is still being sent.
 * @returns Message row.
 */
export default function MessageBubble({ message, pending = false }: { message: ChatMessage; pending?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const isUser = message.role === 'user';
  const body = String(message.content || '');
  const clipped = body.length > LONG_MESSAGE;
  const knowledge = knowledgeSourcesOf(message);
  const endpoints = endpointSourcesOf(message);
  const created = typeof message.created_at === 'string' ? message.created_at : '';
  const metadata = (message.provider_metadata || {}) as Record<string, unknown>;
  const model = typeof metadata.model === 'string' ? metadata.model : '';
  const shown = clipped && !expanded ? body.slice(0, LONG_MESSAGE) + '…' : body;

  /** Copy the full message, not the clipped view. */
  async function copyMessage(): Promise<void> {
    try {
      await navigator.clipboard.writeText(body);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  const more = clipped ? (
    <button
      type="button"
      className="mt-1 text-caption font-semibold text-accent hover:underline"
      onClick={() => setExpanded(!expanded)}
    >
      {expanded ? 'Show less' : 'Show more'}
    </button>
  ) : null;

  if (isUser) {
    return (
      <div className="group flex w-full flex-col items-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md border border-line bg-panel-alt px-3.5 py-2">
          <p className="aa-wrap-anywhere whitespace-pre-wrap text-body-sm leading-relaxed text-text">{shown}</p>
          {more}
        </div>
        <span className={cx('mt-0.5 px-1 text-micro text-text-mute transition-opacity', pending ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}>
          {pending ? 'Sending…' : formatTime(created)}
        </span>
      </div>
    );
  }

  return (
    <div className="group flex w-full gap-2.5">
      <span aria-hidden="true" className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
        <Icon name="chat" size={13} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-body-sm leading-relaxed text-text">
          <Markdown content={shown} />
        </div>
        {more}

        {endpoints.length || knowledge.length ? (
          <div className="mt-1.5">
            <button
              type="button"
              aria-expanded={showSources}
              onClick={() => setShowSources(!showSources)}
              className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-caption text-text-mute hover:bg-hover hover:text-text-dim focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            >
              <Icon name="book" size={12} />
              {sourcesSummary(endpoints.length, knowledge.length)}
              <Icon name="chevronDown" size={12} className={cx('transition-transform', showSources && 'rotate-180')} />
            </button>
            {showSources ? (
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {endpoints.map((source, index) => (
                  <li
                    key={'e' + String(source.id || index)}
                    title={source.collection_name ? String(source.collection_name) : undefined}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-0.5 text-micro"
                  >
                    <span className={cx('font-mono font-bold', methodTextClass(String(source.method || 'GET')))}>{String(source.method || 'GET').toUpperCase()}</span>
                    <span className="truncate text-text-dim">{String(source.name || source.url || source.id || 'request')}</span>
                  </li>
                ))}
                {knowledge.map((source, index) => (
                  <li
                    key={'k' + String(source.id || index)}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-0.5 text-micro"
                  >
                    <Icon name="book" size={11} className="shrink-0 text-info" />
                    <span className="truncate text-text-dim">{knowledgeTitle(source)}</span>
                    {source.kind ? <span className="shrink-0 text-text-mute">{String(source.kind).replace(/_/g, ' ')}</span> : null}
                    {source.status ? <span className="shrink-0 font-mono text-text-mute">{String(source.status)}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <div className="mt-1 flex h-6 items-center gap-2 text-micro text-text-mute opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          <span>{formatTime(created)}</span>
          {model ? <span className="max-w-[16rem] truncate font-mono" title={model}>{model}</span> : null}
          <button
            type="button"
            onClick={() => void copyMessage()}
            aria-label={copied ? 'Copied' : 'Copy reply'}
            className="inline-flex h-6 items-center gap-1 rounded px-1 hover:bg-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <Icon name={copied ? 'check' : 'copy'} size={12} />
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
    </div>
  );
}
