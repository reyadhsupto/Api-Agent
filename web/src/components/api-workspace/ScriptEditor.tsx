'use client';

import React, { useRef, useState } from 'react';

import { Button, Segmented, Textarea } from '@/components/ui/primitives';

import { SCRIPT_SNIPPETS } from './scripts';

/** Which script the editor shows. */
export type ScriptPhase = 'pre' | 'post';

const PLACEHOLDER: Record<ScriptPhase, string> = {
  pre: '// Runs before the request is sent.\n// ai.collectionVariables.set("requestId", Date.now().toString());',
  post: '// Runs after the response arrives.\n// const response = ai.response.json();\n// ai.collectionVariables.set("token", response.access_token);',
};

/**
 * Edit a pre-request and a post-response script, with snippets.
 *
 * Scripts use the `ai` object (`pm` also works): ai.response.json(),
 * ai.collectionVariables.set(...), ai.test(...), ai.expect(...) and
 * ai.sendRequest(...). Tab inserts two spaces instead of leaving the field.
 *
 * @param props - The two scripts, a change handler, and an optional note.
 * @returns Editor element.
 */
export default function ScriptEditor({
  preRequest,
  postResponse,
  onChange,
  note,
  rows = 12,
}: {
  preRequest: string;
  postResponse: string;
  onChange: (phase: ScriptPhase, value: string) => void;
  note?: React.ReactNode;
  rows?: number;
}) {
  const [phase, setPhase] = useState<ScriptPhase>(preRequest.trim() || !postResponse.trim() ? 'pre' : 'post');
  const area = useRef<HTMLTextAreaElement>(null);
  // Until the field has had focus its caret sits at 0, so snippets go at the end.
  const placed = useRef(false);
  const value = phase === 'pre' ? preRequest : postResponse;

  /** Replace the selection with text and keep the caret after it. */
  const insert = (text: string) => {
    const element = area.current;
    const start = element && placed.current ? element.selectionStart : value.length;
    const end = element && placed.current ? element.selectionEnd : value.length;
    const before = value.slice(0, start);
    const lead = text.includes('\n') && before && !before.endsWith('\n') ? '\n' : '';
    const next = before + lead + text + value.slice(end);
    onChange(phase, next);
    const caret = start + lead.length + text.length;
    window.requestAnimationFrame(() => {
      if (!area.current) return;
      area.current.focus();
      area.current.setSelectionRange(caret, caret);
    });
  };

  /** Indent with Tab; Shift+Tab and Escape still leave the field. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      insert('  ');
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="Script"
          value={phase}
          onChange={(id) => {
            placed.current = false;
            setPhase(id as ScriptPhase);
          }}
          items={[
            { id: 'pre', label: 'Pre-request', count: preRequest.trim() ? 1 : undefined },
            { id: 'post', label: 'Post-response', count: postResponse.trim() ? 1 : undefined },
          ]}
        />
        {note ? <p className="text-caption text-text-mute">{note}</p> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-2 lg:flex-row">
        <Textarea
          ref={area}
          aria-label={phase === 'pre' ? 'Pre-request script' : 'Post-response script'}
          value={value}
          rows={rows}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder={PLACEHOLDER[phase]}
          onChange={(event) => onChange(phase, event.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => { placed.current = true; }}
          className="min-h-48 min-w-0 flex-1 font-mono text-caption"
        />
        <div className="flex shrink-0 flex-col gap-1 lg:w-56" aria-label="Snippets">
          <p className="text-micro font-semibold uppercase tracking-label text-text-mute">Snippets</p>
          <div className="flex flex-wrap gap-1 lg:flex-col lg:items-stretch">
            {SCRIPT_SNIPPETS[phase].map((snippet) => (
              <Button
                key={snippet.label}
                small
                tone="ghost"
                className="justify-start text-left"
                onClick={() => insert(snippet.code)}
              >
                {snippet.label}
              </Button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
