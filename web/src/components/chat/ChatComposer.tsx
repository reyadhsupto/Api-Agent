'use client';

import React, { useLayoutEffect, useRef, useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Button, cx } from '@/components/ui/primitives';

const MAX_HEIGHT = 216;

/**
 * Render the message field with its Send button inside it.
 *
 * The field grows with the text up to about nine lines, then scrolls. Enter
 * sends and Shift+Enter starts a new line; the hint shows while the field has
 * focus. An archived thread shows a read-only bar with Restore instead.
 *
 * @param props - Draft text, handlers, and state.
 * @returns Composer element.
 */
export default function ChatComposer({
  value,
  onChange,
  onSend,
  disabled = false,
  busy = false,
  archived = false,
  onRestore,
  disabledReason,
  inputRef,
}: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  disabled?: boolean;
  busy?: boolean;
  archived?: boolean;
  onRestore?: () => void;
  disabledReason?: string;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = inputRef || ownRef;
  const [focused, setFocused] = useState(false);

  // Grow with wrapped lines until the cap; longer drafts scroll in the field.
  useLayoutEffect(() => {
    const input = textareaRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, MAX_HEIGHT) + 'px';
    input.style.overflowY = input.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden';
  }, [value, textareaRef]);

  /** Send on Enter; Shift+Enter keeps the newline. */
  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!disabled && !busy && value.trim()) onSend();
  }

  if (archived) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-warn/40 bg-warn-soft px-3 py-2 text-caption text-text">
        <Icon name="lock" size={13} className="shrink-0 text-warn" />
        <span className="min-w-0 flex-1">This thread is archived and read only.</span>
        {onRestore ? <Button small onClick={onRestore}>Restore</Button> : null}
      </div>
    );
  }

  const canSend = !disabled && !busy && Boolean(value.trim());
  return (
    <div>
      <div
        className={cx(
          'flex items-end gap-1.5 rounded-xl border bg-panel py-1.5 pl-3 pr-1.5 shadow-1 transition-colors',
          focused ? 'border-accent ring-2 ring-accent/20' : 'border-line-strong',
          disabled && 'opacity-60',
        )}
      >
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          rows={1}
          placeholder={disabledReason || 'Ask about requirements, endpoints, coverage, or test ideas'}
          aria-label="Message"
          disabled={disabled}
          className="max-h-[13.5rem] min-h-7 flex-1 resize-none bg-transparent py-1 text-body-sm leading-relaxed text-text placeholder:text-text-mute focus:outline-none focus-visible:!outline-none disabled:cursor-not-allowed"
        />
        <button
          type="button"
          onClick={onSend}
          disabled={!canSend}
          aria-label={busy ? 'Waiting for the reply' : 'Send message'}
          title={busy ? 'Waiting for the reply' : 'Send (Enter)'}
          className={cx(
            'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50',
            canSend ? 'bg-accent-fill text-on-accent hover:bg-accent-fill-hover' : 'bg-chip-fill text-text-mute',
          )}
        >
          {busy
            ? <span aria-hidden="true" className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
            : <Icon name="send" size={14} />}
        </button>
      </div>
      <p className={cx('mt-1 h-4 px-1 text-micro text-text-mute transition-opacity', focused ? 'opacity-100' : 'opacity-0')}>
        Enter to send · Shift+Enter for a new line
      </p>
    </div>
  );
}
