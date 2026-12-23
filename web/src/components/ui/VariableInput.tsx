'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Icon from '@/components/ui/Icon';
import { Badge, Button, IconButton, Input, Segmented, cx } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { isSensitiveVariable, resolveVariableDetails, variableLayers } from '@/lib/http-client';
import type { Project, ValueRow } from '@/types/api';

/** Saves variables after a change, so the loaded project stays current. */
export type VariableSaveHandler = (scope: 'environment' | 'collection', scopeId: string, variables: ValueRow[]) => Promise<void> | void;

interface TokenSegment {
  text: string;
  varName?: string;
  start: number;
  end: number;
}

/** Split text into plain runs and {{variable}} placeholders, keeping offsets. */
function splitVariableSegments(text: string): TokenSegment[] {
  const segments: TokenSegment[] = [];
  const regex = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index), start: lastIndex, end: match.index });
    }
    segments.push({ text: match[0], varName: match[1], start: match.index, end: match.index + match[0].length });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), start: lastIndex, end: text.length });
  }
  return segments;
}

/** Show a value for display: masked for credentials unless revealed. */
export function displayVariableValue(key: string, value: unknown, revealed: boolean): string {
  const text = value === null ? 'null' : String(value ?? '');
  if (!text) return '(empty)';
  return isSensitiveVariable(key) && !revealed ? '•'.repeat(Math.min(12, Math.max(6, text.length))) : text;
}

/**
 * Create or update one variable in the active environment or a collection.
 *
 * @returns The scope id and the full variable list that was stored.
 * @throws When there is no target scope or the request fails.
 */
export async function saveProjectVariable(
  project: Project,
  scope: 'environment' | 'collection',
  collectionId: string | undefined,
  key: string,
  value: string,
): Promise<{ scopeId: string; variables: ValueRow[] }> {
  const upsert = (rows: ValueRow[] | undefined): ValueRow[] => {
    const list = [...(rows || [])];
    const index = list.findIndex((row) => String(row.key || '').trim() === key);
    if (index >= 0) list[index] = { ...list[index], key, value, enabled: true };
    else list.push({ key, value, description: '', enabled: true });
    return list;
  };
  if (scope === 'environment') {
    const env = (project.environments || []).find((item) => item.is_active);
    if (!env) throw new Error('Activate an environment first.');
    const variables = upsert(env.variables);
    await api.put(`/api/v1/projects/${project.id}/environments/${env.id}`, { name: env.name, variables });
    return { scopeId: env.id, variables };
  }
  const col = collectionId ? (project.collections || []).find((item) => item.id === collectionId) : undefined;
  if (!col) throw new Error('Choose a collection for this request first.');
  const variables = upsert(col.variables);
  await api.put(`/api/v1/projects/${project.id}/collections/${col.id}/variables`, { variables });
  return { scopeId: col.id, variables };
}

/** Where the variable card is shown and for which variable. */
interface CardState {
  key: string;
  left: number;
  top: number;
  /** Opened from the text cursor rather than the pointer. */
  fromCaret: boolean;
}

const CARD_WIDTH = 352;
const CARD_HEIGHT = 300;

/** Place the card under a placeholder, or above it when there is no room below. */
function cardPosition(rect: DOMRect): { left: number; top: number } {
  const width = Math.min(CARD_WIDTH, window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const below = rect.bottom + 6;
  const top = below + CARD_HEIGHT <= window.innerHeight ? below : Math.max(8, rect.top - CARD_HEIGHT - 6);
  return { left, top };
}

/**
 * Track which placeholder's card is open, for the pointer and the text cursor.
 */
function useVariableCard() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [card, setCard] = useState<CardState | null>(null);

  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  useEffect(() => {
    if (!card) return;
    /** Whether an event started inside the field or the card. */
    const inside = (target: EventTarget | null) => {
      const node = target instanceof Node ? target : null;
      const element = node instanceof Element ? node : node?.parentElement || null;
      return Boolean(containerRef.current?.contains(node) || element?.closest('[data-variable-popover]'));
    };
    const onPointerDown = (event: MouseEvent) => {
      if (!inside(event.target)) setCard(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setCard(null);
    };
    const onScroll = (event: Event) => {
      if (!inside(event.target)) setCard(null);
    };
    const onResize = () => setCard(null);
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [card]);

  /** Keep the card open. */
  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  /** Close the card shortly, unless the pointer reaches it. */
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setCard((current) => (current?.fromCaret ? current : null)), 220);
  };

  /** Open the card for a placeholder span. */
  const openFor = (key: string, span: HTMLElement, fromCaret: boolean) => {
    cancelClose();
    const { left, top } = cardPosition(span.getBoundingClientRect());
    setCard((current) => (current?.key === key && current.fromCaret === fromCaret ? current : { key, left, top, fromCaret }));
  };

  /** Open the card for the placeholder under the pointer, if any. */
  const handlePointerMove = (clientX: number, clientY: number) => {
    const spans = mirrorRef.current?.querySelectorAll<HTMLElement>('[data-var]') || [];
    for (const span of spans) {
      const rect = span.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        openFor(span.dataset.var || '', span, false);
        return;
      }
    }
    if (card && !card.fromCaret) scheduleClose();
  };

  /** Open the card when the text cursor sits inside a placeholder, close it when it leaves. */
  const handleCaret = (field: HTMLInputElement | HTMLTextAreaElement) => {
    requestAnimationFrame(() => {
      const position = field.selectionStart === field.selectionEnd ? field.selectionStart : null;
      const segments = splitVariableSegments(field.value);
      const index = position === null ? -1 : segments.findIndex((seg) => seg.varName && position > seg.start && position < seg.end);
      if (index < 0) {
        setCard((current) => (current?.fromCaret ? null : current));
        return;
      }
      const span = mirrorRef.current?.querySelector<HTMLElement>(`[data-seg="${index}"]`);
      if (span) openFor(segments[index].varName || '', span, true);
    });
  };

  /** Close a cursor-opened card when focus leaves for somewhere other than the card. */
  const handleBlur = (event: React.FocusEvent) => {
    const next = event.relatedTarget as Element | null;
    if (next?.closest('[data-variable-popover]')) return;
    setCard((current) => (current?.fromCaret ? null : current));
  };

  return { containerRef, mirrorRef, card, setCard, cancelClose, scheduleClose, handlePointerMove, handleCaret, handleBlur };
}

/**
 * Show one variable's current value, where it comes from, what it overrides,
 * and a form to change it in the environment or the collection.
 */
function VariableCard({
  card,
  project,
  collectionId,
  onSaved,
  onMouseEnter,
  onMouseLeave,
  onClose,
}: {
  card: CardState;
  project: Project | null | undefined;
  collectionId?: string;
  onSaved: VariableSaveHandler;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onClose: () => void;
}) {
  const detail = resolveVariableDetails(project, collectionId, card.key);
  const layers = variableLayers(project, collectionId, card.key);
  const activeEnv = (project?.environments || []).find((env) => env.is_active) || null;
  const activeCol = collectionId ? (project?.collections || []).find((col) => col.id === collectionId) || null : null;
  const [revealed, setRevealed] = useState(false);
  const [editing, setEditing] = useState(detail.source === 'unset');
  const [focusInput, setFocusInput] = useState(false);
  const [scope, setScope] = useState<'environment' | 'collection'>(
    detail.source === 'collection' || (!activeEnv && activeCol) ? 'collection' : 'environment',
  );
  const current = scope === 'environment' ? layers.environment?.value : layers.collection?.value;
  const [draft, setDraft] = useState(current ?? '');
  const [busy, setBusy] = useState(false);
  const sensitive = isSensitiveVariable(card.key);
  const set = detail.source !== 'unset';
  const overridden = detail.source === 'environment' ? layers.collection : undefined;

  /** Switch the scope being edited and load its value. */
  const chooseScope = (next: string) => {
    const target = next as 'environment' | 'collection';
    setScope(target);
    setDraft((target === 'environment' ? layers.environment?.value : layers.collection?.value) ?? '');
  };

  /** Store the edited value in the chosen scope. */
  const save = async () => {
    if (!project || busy) return;
    setBusy(true);
    try {
      const result = await saveProjectVariable(project, scope, collectionId, card.key, draft);
      await onSaved(scope, result.scopeId, result.variables);
      showToast(`Saved {{${card.key}}} in ${scope === 'environment' ? activeEnv?.name : activeCol?.name}.`, 'success');
      setEditing(false);
    } catch (reason) {
      showToast(reason instanceof Error ? reason.message : 'Could not save the variable.', 'error');
    } finally {
      setBusy(false);
    }
  };

  /** Copy the resolved value. */
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(String(detail.value ?? ''));
      showToast(`Copied the value of {{${card.key}}}.`, 'success');
    } catch {
      showToast('Could not copy the value.', 'error');
    }
  };

  const scopeItems = [
    ...(activeEnv ? [{ id: 'environment', label: 'Env: ' + activeEnv.name }] : []),
    ...(activeCol ? [{ id: 'collection', label: 'Collection: ' + activeCol.name }] : []),
  ];

  return (
    <div
      role="dialog"
      aria-label={`Variable ${card.key}`}
      style={{ left: card.left, top: card.top, width: CARD_WIDTH }}
      data-variable-popover="true"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="fixed z-[100] max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg border border-line-strong bg-elevated shadow-3"
    >
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-body-sm font-bold text-text">{`{{${card.key}}}`}</span>
        <Badge tone={detail.source === 'environment' ? 'accent' : detail.source === 'collection' ? 'info' : 'warn'}>
          {detail.source === 'environment' ? 'Environment' : detail.source === 'collection' ? 'Collection' : 'Not set'}
        </Badge>
        <IconButton icon="close" label="Close" className="!h-6 !w-6" onClick={onClose} />
      </div>

      <div className="flex flex-col gap-2 px-3 py-2.5">
        {set ? (
          <>
            <div className="text-micro font-semibold uppercase tracking-label text-text-mute">
              Current value
              <span className="ml-1 font-normal normal-case tracking-normal">
                from {detail.source === 'environment' ? detail.environmentName : detail.collectionName}
              </span>
            </div>
            <div className="flex items-start gap-1 rounded-md border border-line bg-panel-alt py-1 pl-2.5 pr-1">
              <code className="aa-scroll aa-wrap-anywhere max-h-24 min-w-0 flex-1 overflow-y-auto py-0.5 font-mono text-body-sm text-text">
                {displayVariableValue(card.key, detail.value, revealed)}
              </code>
              {sensitive ? (
                <IconButton icon="eye" label={revealed ? 'Hide value' : 'Show value'} className="!h-6 !w-6" onClick={() => setRevealed((value) => !value)} />
              ) : null}
              <IconButton icon="copy" label="Copy value" className="!h-6 !w-6" onClick={() => void copy()} />
            </div>
            {overridden ? (
              <p className="text-caption text-text-mute">
                Overrides the collection value{' '}
                <code className="font-mono text-text-dim">{displayVariableValue(card.key, overridden.value, revealed)}</code>
                {' '}from {overridden.scopeName}.
              </p>
            ) : null}
          </>
        ) : (
          <p className="flex items-start gap-1.5 text-caption text-text-dim">
            <Icon name="alert" size={13} className="mt-0.5 shrink-0 text-warn" />
            <span>
              Not defined in {activeEnv ? `environment ${activeEnv.name}` : 'an active environment'}
              {activeCol ? ` or collection ${activeCol.name}` : ''}. It is sent as the literal text {`{{${card.key}}}`}.
            </span>
          </p>
        )}

        {editing ? (
          scopeItems.length ? (
            <div className="flex flex-col gap-1.5 border-t border-line-soft pt-2">
              <Segmented label="Save in" value={scope} onChange={chooseScope} items={scopeItems} className="self-start" />
              <div className="flex items-center gap-1.5">
                <Input
                  autoFocus={focusInput}
                  value={draft}
                  type={sensitive && !revealed ? 'password' : 'text'}
                  aria-label={`Value for ${card.key}`}
                  placeholder="Value"
                  className="!h-8 min-w-0 flex-1 font-mono"
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void save();
                    }
                  }}
                />
                <Button small tone="primary" loading={busy} disabled={busy} onClick={() => void save()}>Save</Button>
              </div>
            </div>
          ) : (
            <p className="text-caption text-text-mute">Activate an environment or choose a collection to set this variable.</p>
          )
        ) : (
          <Button small tone="ghost" icon="edit" className="self-start" onClick={() => { setEditing(true); setFocusInput(true); }}>Change value</Button>
        )}
      </div>
    </div>
  );
}

/**
 * Render the highlighted copy of the text that sits under the transparent field.
 * Each placeholder carries its name and segment index so the card can anchor to it.
 */
function MirrorSegments({ segments, project, collectionId }: { segments: TokenSegment[]; project: Project | null | undefined; collectionId?: string }) {
  return (
    <>
      {segments.map((seg, i) => {
        if (!seg.varName) {
          return <span key={i} className="text-text">{seg.text}</span>;
        }
        const resolved = resolveVariableDetails(project, collectionId, seg.varName).source !== 'unset';
        return (
          <span
            key={i}
            data-var={seg.varName}
            data-seg={i}
            className={cx('rounded-[3px]', resolved ? 'bg-ok/20 text-ok' : 'bg-warn/20 text-warn')}
          >
            {seg.text}
          </span>
        );
      })}
    </>
  );
}

/** Render the open card in a portal, keyed so it starts fresh for each variable. */
function CardPortal({
  state,
  project,
  collectionId,
  onSaved,
}: {
  state: ReturnType<typeof useVariableCard>;
  project: Project | null | undefined;
  collectionId?: string;
  onSaved: VariableSaveHandler;
}) {
  if (!state.card || typeof document === 'undefined') return null;
  return createPortal(
    <VariableCard
      key={state.card.key}
      card={state.card}
      project={project}
      collectionId={collectionId}
      onSaved={onSaved}
      onMouseEnter={state.cancelClose}
      onMouseLeave={state.scheduleClose}
      onClose={() => state.setCard(null)}
    />,
    document.body,
  );
}

interface VariableInputProps {
  value: string;
  onChange: (value: string) => void;
  project: Project | null | undefined;
  collectionId?: string;
  onSaved: VariableSaveHandler;
  placeholder?: string;
  'aria-label'?: string;
  title?: string;
  heightClass?: string;
  className?: string;
  onSubmit?: () => void;
  onPaste?: (event: React.ClipboardEvent<HTMLInputElement>) => void;
}

/**
 * Single-line mono input that highlights {{variable}} placeholders inline. A card
 * with the variable's current value opens when the pointer rests on a placeholder
 * or the text cursor moves into one.
 */
export default function VariableInput({
  value,
  onChange,
  project,
  collectionId,
  onSaved,
  placeholder,
  'aria-label': ariaLabel,
  title,
  heightClass = 'h-9',
  className,
  onSubmit,
  onPaste,
}: VariableInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cardState = useVariableCard();
  const { containerRef, mirrorRef, scheduleClose, handlePointerMove, handleCaret, handleBlur } = cardState;
  const segments = useMemo(() => splitVariableSegments(value), [value]);

  /** Keep the highlight layer aligned with the field's horizontal scroll. */
  const syncScroll = () => {
    const mirror = mirrorRef.current;
    const input = inputRef.current;
    if (mirror && input) {
      mirror.scrollLeft = input.scrollLeft;
    }
  };

  return (
    <div ref={containerRef} className="relative min-w-0 w-full">
      <div className={cx(
        'relative w-full rounded-md border border-line-strong bg-panel-alt transition-colors hover:border-line-contrast focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25',
        heightClass,
      )}>
        <div
          ref={mirrorRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre px-2.5 font-mono text-body-sm leading-none"
        >
          <MirrorSegments segments={segments} project={project} collectionId={collectionId} />
        </div>

        <input
          ref={inputRef}
          type="text"
          value={value}
          aria-label={ariaLabel}
          title={title}
          placeholder={placeholder}
          spellCheck={false}
          onScroll={syncScroll}
          onPaste={onPaste}
          onMouseMove={(e) => handlePointerMove(e.clientX, e.clientY)}
          onMouseLeave={scheduleClose}
          onSelect={(event) => {
            syncScroll();
            handleCaret(event.currentTarget);
          }}
          onBlur={handleBlur}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              onSubmit?.();
            }
          }}
          onChange={(event) => {
            onChange(event.target.value);
            syncScroll();
          }}
          className={cx(
            'relative z-10 h-full w-full bg-transparent px-2.5 font-mono text-body-sm text-transparent caret-text',
            'placeholder:text-text-mute focus:outline-none selection:bg-accent/30',
            className,
          )}
        />
      </div>

      <CardPortal state={cardState} project={project} collectionId={collectionId} onSaved={onSaved} />
    </div>
  );
}

interface VariableTextareaProps {
  value: string;
  onChange: (value: string) => void;
  project: Project | null | undefined;
  collectionId?: string;
  onSaved: VariableSaveHandler;
  rows?: number;
  disabled?: boolean;
  placeholder?: string;
  'aria-label'?: string;
  title?: string;
  className?: string;
  onSubmit?: () => void;
}

/**
 * Multi-line mono textarea that highlights {{variable}} placeholders inline. A card
 * with the variable's current value opens when the pointer rests on a placeholder
 * or the text cursor moves into one.
 */
export function VariableTextarea({
  value,
  onChange,
  project,
  collectionId,
  onSaved,
  rows = 9,
  disabled,
  placeholder,
  'aria-label': ariaLabel,
  title,
  className,
  onSubmit,
}: VariableTextareaProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const cardState = useVariableCard();
  const { containerRef, mirrorRef, scheduleClose, handlePointerMove, handleCaret, handleBlur } = cardState;
  const segments = useMemo(() => splitVariableSegments(value), [value]);

  /** Keep the highlight layer aligned with the field's scroll position. */
  const syncScroll = () => {
    const mirror = mirrorRef.current;
    const textarea = textareaRef.current;
    if (mirror && textarea) {
      mirror.scrollTop = textarea.scrollTop;
      mirror.scrollLeft = textarea.scrollLeft;
    }
  };

  return (
    <div ref={containerRef} className="relative min-w-0 w-full">
      <div className={cx(
        'relative w-full rounded-md border border-line-strong bg-panel-alt transition-colors hover:border-line-contrast focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25',
        disabled && 'opacity-50',
      )}>
        <div
          ref={mirrorRef}
          aria-hidden="true"
          className="aa-scroll pointer-events-none absolute inset-0 overflow-auto whitespace-pre-wrap break-words px-2.5 py-2 font-mono text-body-sm leading-relaxed"
        >
          <MirrorSegments segments={segments} project={project} collectionId={collectionId} />
          {value.endsWith('\n') ? '\n' : null}
        </div>

        <textarea
          ref={textareaRef}
          rows={rows}
          value={value}
          disabled={disabled}
          aria-label={ariaLabel}
          title={title}
          placeholder={placeholder}
          spellCheck={false}
          onScroll={syncScroll}
          onMouseMove={(e) => {
            if (!disabled) handlePointerMove(e.clientX, e.clientY);
          }}
          onMouseLeave={scheduleClose}
          onSelect={(event) => {
            if (!disabled) handleCaret(event.currentTarget);
          }}
          onBlur={handleBlur}
          onKeyDown={(event) => {
            const textarea = event.currentTarget;
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              onSubmit?.();
              return;
            }
            if (event.key === 'Tab') {
              event.preventDefault();
              const start = textarea.selectionStart;
              const end = textarea.selectionEnd;
              const next = value.slice(0, start) + '  ' + value.slice(end);
              onChange(next);
              requestAnimationFrame(() => textarea.setSelectionRange(start + 2, start + 2));
              return;
            }
            if (event.key === '}' || event.key === ']' || event.key === ')' || event.key === '"' || event.key === "'") {
              const start = textarea.selectionStart;
              if (textarea.selectionStart === textarea.selectionEnd && value[start] === event.key) {
                event.preventDefault();
                requestAnimationFrame(() => textarea.setSelectionRange(start + 1, start + 1));
                return;
              }
            }
            const pairs: Record<string, string> = { '{': '}', '[': ']', '(': ')', '"': '"', "'": "'" };
            const closing = pairs[event.key];
            if (closing) {
              event.preventDefault();
              const start = textarea.selectionStart;
              const end = textarea.selectionEnd;
              const next = value.slice(0, start) + event.key + value.slice(start, end) + closing + value.slice(end);
              onChange(next);
              requestAnimationFrame(() => textarea.setSelectionRange(start + 1, end + 1));
            }
          }}
          onChange={(event) => {
            onChange(event.target.value);
            syncScroll();
          }}
          className={cx(
            'aa-scroll relative z-10 block w-full resize-y bg-transparent px-2.5 py-2 font-mono text-body-sm leading-relaxed text-transparent caret-text',
            'placeholder:text-text-mute focus:outline-none disabled:cursor-not-allowed selection:bg-accent/30',
            className,
          )}
        />
      </div>

      <CardPortal state={cardState} project={project} collectionId={collectionId} onSaved={onSaved} />
    </div>
  );
}
