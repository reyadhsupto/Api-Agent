'use client';

import React, { useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Badge, Button, IconButton, Segmented, StatusPill, Tabs, cx } from '@/components/ui/primitives';
import ResponseTree, { beautifyXml } from '@/components/ui/ResponseTree';
import { showToast } from '@/components/ui/toast';
import { formatBytes, formatLatency, formatTimestamp, isJsonPayload, prettyPayload } from '@/lib/format';
import type { EndpointResponse, HttpResult } from '@/types/api';

import Popover, { POPOVER_ITEM } from './Popover';

/**
 * Render the response pane under the request editor.
 *
 * A status line (status, time, size, examples) sits above Body, Headers, and
 * Checks tabs; the active tab fills the pane and scrolls on its own.
 *
 * @param props - Result, send state, saved examples, and handlers.
 * @returns Response pane element.
 */
export default function ResponsePane({
  result,
  error,
  busy,
  savedResponses,
  canSaveExample,
  onSaveExample,
  onSelectExample,
  onDeleteExample,
  onRunChecks,
  maximized,
  onToggleMaximize,
  sendShortcut,
}: {
  result?: HttpResult;
  error?: string;
  busy: boolean;
  savedResponses: EndpointResponse[];
  canSaveExample: boolean;
  onSaveExample: () => void;
  onSelectExample: (example: EndpointResponse) => void;
  onDeleteExample: (exampleId: string) => void;
  onRunChecks: () => void;
  maximized: boolean;
  onToggleMaximize: () => void;
  sendShortcut: string;
}) {
  const [chosenTab, setTab] = useState('body');
  const [view, setView] = useState<'pretty' | 'raw'>('pretty');
  const [expandSignal, setExpandSignal] = useState(0);
  const [collapseSignal, setCollapseSignal] = useState(0);
  const [seenChecks, setSeenChecks] = useState<HttpResult | undefined>(undefined);

  // Show check results as soon as a check run returns them.
  if (result?.assertion_results && result !== seenChecks) {
    setSeenChecks(result);
    setTab('checks');
  }
  const tab = chosenTab === 'checks' && !result?.assertion_results ? 'body' : chosenTab;

  const text = result ? (typeof result.body === 'string' ? result.body : prettyPayload(result.body)) : '';
  const json = Boolean(result) && isJsonPayload(text);
  const xml = result && !json ? beautifyXml(text) : null;
  const raw = json ? prettyPayload(text) : (xml ?? text);
  const checks = result?.assertion_results || [];
  const passed = checks.filter((item) => item.passed).length;

  /** Copy the response body as received. */
  const copyBody = async () => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Response body copied.', 'success');
    } catch {
      showToast('Could not copy the response body.', 'error');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <h2 className="text-caption font-bold uppercase tracking-label text-text-mute">Response</h2>
        {result && !busy ? (
          <>
            <StatusPill status={result.status} />
            <span className="font-mono text-caption text-text-dim">{formatLatency(result.elapsed_ms)}</span>
            <span className="font-mono text-caption text-text-dim">{formatBytes(text)}</span>
            {checks.length ? (
              <Badge tone={result.assertions_passed ? 'ok' : 'bad'}>{String(passed)}/{String(checks.length)} checks</Badge>
            ) : null}
          </>
        ) : null}
        <span className="ml-auto flex items-center gap-1">
          <Popover
            label="Saved examples"
            width="w-72"
            trigger={(props) => (
              <Button small tone="ghost" {...props} disabled={savedResponses.length === 0} title="Saved response examples for this request">
                Examples{savedResponses.length ? ' ' + String(savedResponses.length) : ''}
                <Icon name="chevronDown" size={12} />
              </Button>
            )}
          >
            {(close) => savedResponses.map((example) => (
              <div key={example.id} className="flex items-center gap-1">
                <button
                  type="button"
                  role="menuitem"
                  title={formatTimestamp(example.created_at)}
                  className={cx(POPOVER_ITEM, 'min-w-0 flex-1')}
                  onClick={() => {
                    onSelectExample(example);
                    close();
                  }}
                >
                  <StatusPill status={example.status_code} />
                  <span className="truncate">{example.name}</span>
                </button>
                <IconButton
                  icon="trash"
                  label={'Delete example ' + example.name}
                  className="!h-7 !w-7 text-text-mute hover:text-bad"
                  onClick={() => onDeleteExample(example.id)}
                />
              </div>
            ))}
          </Popover>
          <Button small tone="ghost" icon="save" disabled={!canSaveExample} onClick={onSaveExample} title="Save this response as an example of the request">
            Save example
          </Button>
          <IconButton
            icon={maximized ? 'arrowDown' : 'arrowUp'}
            label={maximized ? 'Restore the split' : 'Expand the response'}
            onClick={onToggleMaximize}
          />
        </span>
      </div>

      {busy ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-body-sm text-text-dim" role="status">
          <span aria-hidden="true" className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-accent border-r-transparent" />
          Sending request…
        </div>
      ) : error && !result ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-4 text-center" role="alert">
          <Icon name="alert" size={20} className="text-bad" />
          <p className="text-body-sm font-semibold text-text">The request could not be sent</p>
          <p className="aa-wrap-anywhere max-w-xl text-caption text-text-dim">{error}</p>
        </div>
      ) : !result ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 p-4 text-center">
          <Icon name="send" size={20} className="text-text-mute" />
          <p className="text-body-sm text-text-dim">Send the request to see the response</p>
          <p className="text-caption text-text-mute">
            <kbd className="rounded border border-line px-1 font-mono">{sendShortcut}</kbd>
          </p>
        </div>
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-2 px-3">
            <Tabs
              value={tab}
              onChange={setTab}
              className="min-w-0 flex-1 !border-b-0"
              tabs={[
                { id: 'body', label: 'Body' },
                { id: 'headers', label: 'Headers', badge: Object.keys(result.headers || {}).length || undefined },
                ...(checks.length ? [{ id: 'checks', label: 'Checks', badge: `${passed}/${checks.length}` }] : []),
              ]}
            />
            {tab === 'body' ? (
              <span className="flex shrink-0 items-center gap-1">
                {view === 'pretty' && (json || xml) ? (
                  <>
                    <Button small tone="ghost" onClick={() => setExpandSignal((n) => n + 1)}>Expand all</Button>
                    <Button small tone="ghost" onClick={() => setCollapseSignal((n) => n + 1)}>Collapse all</Button>
                  </>
                ) : null}
                <Segmented
                  label="Body view"
                  value={view}
                  onChange={(id) => setView(id as 'pretty' | 'raw')}
                  items={[{ id: 'pretty', label: 'Pretty' }, { id: 'raw', label: 'Raw' }]}
                />
                <IconButton icon="copy" label="Copy response body" onClick={() => void copyBody()} />
              </span>
            ) : null}
          </div>
          {error ? (
            <p className="mx-3 mb-1 rounded-md border border-bad/40 bg-bad-soft px-2.5 py-1 text-caption text-text">
              Last send failed: {error}. Showing the previous response.
            </p>
          ) : null}
          <div className="min-h-0 flex-1 px-3 pb-3 pt-1">
            {tab === 'body' ? (
              view === 'pretty' ? (
                <ResponseTree fill text={text} expandAllSignal={expandSignal} collapseAllSignal={collapseSignal} />
              ) : (
                <pre className="aa-scroll aa-wrap-anywhere h-full overflow-auto rounded-lg border border-code-border bg-code-bg p-3 font-mono text-body-sm leading-relaxed text-text">
                  {raw || '(empty response body)'}
                </pre>
              )
            ) : null}

            {tab === 'headers' ? (
              <div className="aa-scroll h-full overflow-auto rounded-lg border border-line">
                <table className="w-full border-collapse text-body-sm">
                  <tbody>
                    {Object.entries(result.headers || {}).map(([key, value]) => (
                      <tr key={key} className="border-b border-line-soft last:border-0">
                        <td className="w-1/3 px-2.5 py-1 align-top font-mono font-semibold text-text-dim">{key}</td>
                        <td className="aa-wrap-anywhere px-2.5 py-1 align-top font-mono text-text">{value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {tab === 'checks' ? (
              <div className="aa-scroll flex h-full flex-col gap-1 overflow-auto">
                <div className="flex items-center gap-2 pb-1">
                  <span className={cx('text-body-sm font-semibold', result.assertions_passed ? 'text-ok' : 'text-bad')}>
                    {result.assertions_passed ? 'All checks passed' : `${checks.length - passed} of ${checks.length} checks failed`}
                  </span>
                  <Button small icon="refresh" className="ml-auto" onClick={onRunChecks}>Run again</Button>
                </div>
                {checks.map((item, index) => (
                  <div key={index} className="flex items-start gap-2 rounded-md border border-line-soft px-2.5 py-1.5 text-body-sm">
                    <Badge tone={item.passed ? 'ok' : 'bad'}>{item.passed ? 'Pass' : 'Fail'}</Badge>
                    <span className="aa-wrap-anywhere min-w-0 text-text-dim">{item.detail}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
