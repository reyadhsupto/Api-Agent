'use client';

import React, { useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Badge, Button, IconButton, Segmented, StatusPill, Tabs, cx } from '@/components/ui/primitives';
import ResponseTree, { beautifyXml } from '@/components/ui/ResponseTree';
import { showToast } from '@/components/ui/toast';
import { formatBytes, formatLatency, formatTimestamp, isJsonPayload, prettyPayload } from '@/lib/format';
import type { EndpointResponse, HttpResult, ScriptRun, ScriptTestResult } from '@/types/api';

import Popover, { POPOVER_ITEM } from './Popover';

/** Whether a response body is an HTML page that Preview can render. */
function isHtmlResponse(result: HttpResult | undefined, text: string): boolean {
  if (!result) return false;
  const type = Object.entries(result.headers || {}).find(([key]) => key.toLowerCase() === 'content-type')?.[1] || '';
  if (/html/i.test(type)) return true;
  return /^\s*(<!doctype html|<html[\s>])/i.test(text);
}

const PHASE_LABEL: Record<string, string> = { pre: 'Pre-request', post: 'Post-response' };

/** Return the "Pre-request · Collection" label of a script line. */
function scriptLabel(phase?: string, script?: string): string {
  return [phase ? PHASE_LABEL[phase] || phase : '', script || ''].filter(Boolean).join(' · ');
}

/**
 * List console lines and errors from a send's scripts.
 *
 * @param props - The script run.
 * @returns Console list element.
 */
export function ScriptConsole({ run }: { run: ScriptRun }) {
  if (!run.console.length) {
    return <p className="px-1 py-2 text-caption text-text-mute">The scripts wrote nothing to the console.</p>;
  }
  return (
    <ol className="flex flex-col font-mono text-caption" aria-label="Script console">
      {run.console.map((line, index) => (
        <li
          key={index}
          className={cx(
            'flex items-start gap-2 border-b border-line-soft px-2 py-1 last:border-0',
            line.level === 'error' ? 'bg-bad-soft text-bad' : line.level === 'warn' ? 'bg-warn-soft text-text' : 'text-text',
          )}
        >
          <span className="w-32 shrink-0 truncate text-micro uppercase tracking-label text-text-mute" title={scriptLabel(line.phase, line.script)}>
            {line.phase === 'pre' ? 'Pre' : 'Post'}{line.script ? ' · ' + line.script : ''}
          </span>
          <span className="aa-wrap-anywhere min-w-0 flex-1 whitespace-pre-wrap">{line.text}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * List script test results with a pass/fail summary line.
 *
 * @param props - The tests of one send or runner step.
 * @returns Tests list element.
 */
export function ScriptTests({ tests }: { tests: ScriptTestResult[] }) {
  if (!tests.length) return <p className="px-1 py-2 text-caption text-text-mute">No tests ran.</p>;
  const passed = tests.filter((item) => item.passed).length;
  return (
    <>
      <p className={cx('pb-1 text-body-sm font-semibold', passed === tests.length ? 'text-ok' : 'text-bad')}>
        {passed === tests.length ? 'All tests passed' : `${tests.length - passed} of ${tests.length} tests failed`}
      </p>
      {tests.map((item, index) => (
        <div key={index} className="flex items-start gap-2 rounded-md border border-line-soft px-2.5 py-1.5 text-body-sm">
          <Badge tone={item.skipped ? 'neutral' : item.passed ? 'ok' : 'bad'}>{item.skipped ? 'Skip' : item.passed ? 'Pass' : 'Fail'}</Badge>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="aa-wrap-anywhere font-semibold text-text">{item.name}</span>
            {item.error ? <span className="aa-wrap-anywhere font-mono text-caption text-bad">{item.error}</span> : null}
          </div>
          <span className="shrink-0 text-caption text-text-mute">{scriptLabel(item.phase, item.script)}</span>
        </div>
      ))}
    </>
  );
}

/**
 * Render the response pane under the request editor.
 *
 * A status line (status, time, size, script tests, examples) sits above Body,
 * Headers, Checks, Tests and Console tabs; the active tab fills the pane and
 * scrolls on its own. Body shows Pretty, Raw, or a Preview of HTML responses
 * in a frame that runs no scripts.
 *
 * @param props - Result, send state, saved examples, and handlers.
 * @returns Response pane element.
 */
export default function ResponsePane({
  result,
  scriptRun,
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
  scriptRun?: ScriptRun;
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
  const [view, setView] = useState<'pretty' | 'raw' | 'preview'>('pretty');
  const [expandSignal, setExpandSignal] = useState(0);
  const [collapseSignal, setCollapseSignal] = useState(0);
  const [seenChecks, setSeenChecks] = useState<HttpResult | undefined>(undefined);
  const [seenRun, setSeenRun] = useState<ScriptRun | undefined>(undefined);

  // Show check results as soon as a check run returns them.
  if (result?.assertion_results && result !== seenChecks) {
    setSeenChecks(result);
    setTab('checks');
  }
  // A script error is easy to miss in the body, so open the console.
  if (scriptRun && scriptRun !== seenRun) {
    setSeenRun(scriptRun);
    if (scriptRun.errors.length) setTab('console');
  }
  const tests = scriptRun?.tests || [];
  const testsPassed = tests.filter((item) => item.passed).length;
  const hasConsole = Boolean(scriptRun && (scriptRun.console.length || scriptRun.errors.length));
  const tab = (chosenTab === 'checks' && !result?.assertion_results)
    || (chosenTab === 'tests' && !tests.length)
    || (chosenTab === 'console' && !scriptRun)
    ? 'body' : chosenTab;

  const text = result ? (typeof result.body === 'string' ? result.body : prettyPayload(result.body)) : '';
  const json = Boolean(result) && isJsonPayload(text);
  const xml = result && !json ? beautifyXml(text) : null;
  const raw = json ? prettyPayload(text) : (xml ?? text);
  const checks = result?.assertion_results || [];
  const passed = checks.filter((item) => item.passed).length;
  const html = isHtmlResponse(result, text);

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
            {tests.length ? (
              <Badge tone={testsPassed === tests.length ? 'ok' : 'bad'}>{String(testsPassed)}/{String(tests.length)} tests</Badge>
            ) : null}
            {scriptRun?.errors.length ? <Badge tone="bad">Script error</Badge> : null}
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
          {scriptRun && hasConsole ? (
            <div className="aa-scroll mt-2 max-h-64 w-full max-w-3xl overflow-auto rounded-lg border border-line text-left">
              <ScriptConsole run={scriptRun} />
            </div>
          ) : null}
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
                ...(tests.length ? [{
                  id: 'tests',
                  label: 'Tests',
                  badge: <span className={testsPassed === tests.length ? 'text-ok' : 'text-bad'}>{testsPassed}/{tests.length}</span>,
                }] : []),
                ...(scriptRun ? [{
                  id: 'console',
                  label: 'Console',
                  badge: scriptRun.errors.length
                    ? <span className="text-bad">{scriptRun.errors.length} error{scriptRun.errors.length === 1 ? '' : 's'}</span>
                    : scriptRun.console.length || undefined,
                }] : []),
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
                  onChange={(id) => setView(id as 'pretty' | 'raw' | 'preview')}
                  items={[{ id: 'pretty', label: 'Pretty' }, { id: 'raw', label: 'Raw' }, { id: 'preview', label: 'Preview' }]}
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
              view === 'preview' ? (
                html ? (
                  // sandbox="" runs no scripts and gives the page an opaque origin.
                  <iframe
                    title="Response preview"
                    sandbox=""
                    referrerPolicy="no-referrer"
                    srcDoc={text}
                    className="h-full w-full rounded-lg border border-line bg-white"
                  />
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-1 rounded-lg border border-line-soft p-4 text-center">
                    <Icon name="eye" size={18} className="text-text-mute" />
                    <p className="text-body-sm text-text-dim">Preview is available for HTML responses.</p>
                    <p className="text-caption text-text-mute">Use Pretty or Raw for this body.</p>
                  </div>
                )
              ) : view === 'pretty' ? (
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

            {tab === 'tests' ? (
              <div className="aa-scroll flex h-full flex-col gap-1 overflow-auto">
                <ScriptTests tests={tests} />
              </div>
            ) : null}

            {tab === 'console' && scriptRun ? (
              <div className="aa-scroll h-full overflow-auto rounded-lg border border-line">
                <ScriptConsole run={scriptRun} />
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
