'use client';

import React, { useEffect, useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Button, Menu, Segmented } from '@/components/ui/primitives';
import { DOC_KINDS, type ReleaseDocKind, type SignoffPurpose } from '@/lib/releaseDocs';

/**
 * Show that a draft is being written, with the seconds since it started.
 *
 * @param props - Document noun for the message.
 * @returns Progress row.
 */
function GeneratingRow({ noun }: { noun: string }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div role="status" className="flex items-center gap-2 border-b border-line bg-accent-soft/40 px-4 py-2 text-caption text-text-dim">
      <span className="h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden="true" />
      Drafting the {noun} from the release details
      <span className="font-mono tabular-nums text-text-mute">{seconds}s</span>
    </div>
  );
}

/**
 * The document pane: generate, copy, and save the open document, and edit its
 * text in a field that fills the pane.
 *
 * @param props - Document kind and text, save state, and handlers.
 * @returns Document pane element.
 */
export default function DocumentPane({
  kind,
  content,
  draftId,
  dirty,
  busy,
  purpose,
  model,
  saveShortcut,
  onPurpose,
  onContent,
  onGenerate,
  onCopy,
  onSave,
}: {
  kind: ReleaseDocKind;
  content: string;
  /** Saved draft open in this pane, if any. */
  draftId?: string;
  dirty: boolean;
  busy: '' | 'generate' | 'save' | 'prefill';
  purpose: SignoffPurpose;
  /** "provider · model" that drafted the text, if known. */
  model: string;
  saveShortcut: string;
  onPurpose: (value: SignoffPurpose) => void;
  onContent: (value: string) => void;
  onGenerate: () => void;
  onCopy: () => void;
  onSave: (asNew: boolean) => void;
}) {
  const meta = DOC_KINDS.find((item) => item.id === kind) ?? DOC_KINDS[0];
  const hasText = Boolean(content.trim());

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <Button small tone="primary" icon="refresh" loading={busy === 'generate'} disabled={Boolean(busy)} onClick={onGenerate}>
          {hasText ? 'Regenerate' : meta.generate}
        </Button>
        {kind === 'signoff_mail' ? (
          <Segmented
            label="Sign-off mail purpose"
            value={purpose}
            onChange={(value) => onPurpose(value as SignoffPurpose)}
            items={[{ id: 'request', label: 'Request sign-off' }, { id: 'confirm', label: 'Confirm sign-off' }]}
          />
        ) : null}
        <span className="ml-auto flex items-center gap-1.5">
          {dirty ? (
            <span className="mr-1 flex items-center gap-1.5 text-caption text-text-mute">
              <span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />
              Unsaved
            </span>
          ) : draftId ? (
            <span className="mr-1 flex items-center gap-1 text-caption text-text-mute"><Icon name="check" size={11} className="text-ok" />Saved</span>
          ) : null}
          <Button small icon="copy" disabled={!hasText} onClick={onCopy}>Copy for Gmail</Button>
          <Button
            small
            icon="save"
            disabled={!hasText || Boolean(busy) || (Boolean(draftId) && !dirty)}
            loading={busy === 'save'}
            title={`${draftId ? 'Update this draft' : 'Save as a draft'} (${saveShortcut})`}
            onClick={() => onSave(!draftId)}
          >
            {draftId ? 'Update draft' : 'Save draft'}
          </Button>
          {draftId ? (
            <Menu
              label="More save options"
              items={[{ label: 'Save as new draft', icon: 'plus', disabled: !hasText || Boolean(busy), onSelect: () => onSave(true) }]}
            />
          ) : null}
        </span>
      </div>
      {busy === 'generate' ? <GeneratingRow noun={meta.noun} /> : null}
      <textarea
        className="aa-scroll min-h-0 flex-1 resize-none whitespace-pre-wrap bg-panel px-5 py-4 font-sans text-body leading-6 text-text placeholder:text-text-mute focus:outline-none focus-visible:!outline-none"
        value={content}
        onChange={(event) => onContent(event.target.value)}
        placeholder={`Generate the ${meta.noun} from the release details, or write it here. Plain text keeps numbering and spacing when pasted into Gmail.`}
        aria-label={`${meta.label} text`}
      />
      <div className="flex h-7 shrink-0 items-center gap-2 border-t border-line-soft px-4 text-micro text-text-mute">
        <span className="min-w-0 truncate">{meta.note}</span>
        {model ? <span className="ml-auto shrink-0">Drafted with {model}</span> : null}
      </div>
    </div>
  );
}
