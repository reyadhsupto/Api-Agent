'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Badge, Button, Input, Select, cx } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { resolveVariableDetails } from '@/lib/http-client';
import type { Project, ValueRow, VariableType } from '@/types/api';

interface TokenSegment {
  text: string;
  varName?: string;
}

function splitVariableSegments(text: string): TokenSegment[] {
  const segments: TokenSegment[] = [];
  const regex = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index) });
    }
    segments.push({ text: match[0], varName: match[1] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex) });
  }
  return segments;
}

function useVariableEditorState(
  project: Project | null | undefined,
  collectionId: string | undefined,
  onSaved: () => Promise<void> | void,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [openState, setOpenState] = useState<{ key: string; left: number; top?: number } | null>(null);
  const [draftValue, setDraftValue] = useState('');
  const [draftType, setDraftType] = useState<VariableType>('string');
  const [target, setTarget] = useState<'environment' | 'collection'>('environment');
  const [busy, setBusy] = useState(false);

  const activeEnv = useMemo(
    () => (project?.environments || []).find((e) => e.is_active) || null,
    [project?.environments],
  );
  const activeCol = useMemo(
    () => (collectionId ? (project?.collections || []).find((c) => c.id === collectionId) || null : null),
    [project?.collections, collectionId],
  );

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (containerRef.current?.contains(target) || target?.closest('[data-variable-popover]')) return;
      setOpenState(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenState(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, []);

  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpenState(null), 220);
  };

  const openForKey = (key: string, leftPx: number, topPx?: number) => {
    cancelClose();
    if (openState?.key === key) return;
    const detail = resolveVariableDetails(project, collectionId, key);
    const defaultTarget: 'environment' | 'collection' =
      detail.source === 'environment'
        ? 'environment'
        : detail.source === 'collection'
          ? 'collection'
          : activeEnv
            ? 'environment'
            : 'collection';
    setTarget(defaultTarget);
    setDraftValue(detail.value === null || detail.value === undefined ? '' : String(detail.value));
    setDraftType(detail.type || 'string');
    setOpenState({ key, left: leftPx, top: topPx });
  };

  const handlePointerMove = (clientX: number, clientY: number) => {
    const mirror = mirrorRef.current;
    const container = containerRef.current;
    if (!mirror || !container) return;
    const popoverWidth = Math.min(384, window.innerWidth - 16);
    const popoverHeight = Math.min(320, window.innerHeight - 16);
    const spans = mirror.querySelectorAll<HTMLElement>('[data-var]');
    for (const span of spans) {
      const rect = span.getBoundingClientRect();
      if (
        clientX >= rect.left
        && clientX <= rect.right
        && clientY >= rect.top
        && clientY <= rect.bottom
      ) {
        const key = span.dataset.var || '';
        if (key) {
          const left = Math.max(8, Math.min(rect.left, window.innerWidth - popoverWidth - 8));
          const below = rect.bottom + 8;
          const top = below + popoverHeight <= window.innerHeight
            ? below
            : Math.max(8, rect.top - popoverHeight - 8);
          openForKey(key, left, top);
          return;
        }
      }
    }
    if (openState) scheduleClose();
  };

  const saveVariable = async (key: string) => {
    if (!project) return;
    setBusy(true);
    try {
      const upsert = (rows: ValueRow[] | undefined): ValueRow[] => {
        const list = [...(rows || [])];
        const idx = list.findIndex((r) => String(r.key || '').trim() === key);
        if (idx >= 0) {
          list[idx] = { ...list[idx], key, value: draftValue, type: draftType, enabled: true };
        } else {
          list.push({ key, value: draftValue, type: draftType, description: '', enabled: true });
        }
        return list;
      };

      if (target === 'environment' && activeEnv) {
        await api.put(`/api/v1/projects/${project.id}/environments/${activeEnv.id}`, {
          name: activeEnv.name,
          variables: upsert(activeEnv.variables),
        });
        showToast(`Updated {{${key}}} in environment "${activeEnv.name}".`, 'success');
      } else if (target === 'collection' && activeCol) {
        await api.put(`/api/v1/projects/${project.id}/collections/${activeCol.id}/variables`, {
          variables: upsert(activeCol.variables),
        });
        showToast(`Updated {{${key}}} in collection "${activeCol.name}".`, 'success');
      } else {
        showToast('Select a collection or activate an environment first.', 'error');
        setBusy(false);
        return;
      }

      await onSaved();
      setOpenState(null);
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not update variable.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return {
    containerRef,
    mirrorRef,
    openState,
    draftValue,
    setDraftValue,
    draftType,
    setDraftType,
    target,
    setTarget,
    busy,
    activeEnv,
    activeCol,
    cancelClose,
    scheduleClose,
    handlePointerMove,
    saveVariable,
  };
}

function VariablePopover({
  openState,
  project,
  collectionId,
  activeEnv,
  activeCol,
  target,
  setTarget,
  draftValue,
  setDraftValue,
  draftType,
  setDraftType,
  busy,
  onSave,
  onMouseEnter,
  onMouseLeave,
}: {
  openState: { key: string; left: number; top?: number };
  project: Project | null | undefined;
  collectionId?: string;
  activeEnv: { id: string; name: string } | null;
  activeCol: { id: string; name: string } | null;
  target: 'environment' | 'collection';
  setTarget: (next: 'environment' | 'collection') => void;
  draftValue: string;
  setDraftValue: (next: string) => void;
  draftType: VariableType;
  setDraftType: (next: VariableType) => void;
  busy: boolean;
  onSave: (key: string) => Promise<void>;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const detail = resolveVariableDetails(project, collectionId, openState.key);
  const resolved = detail.source !== 'unset';
  const canEditTarget = (target === 'environment' && Boolean(activeEnv)) || (target === 'collection' && Boolean(activeCol));

  return (
    <div
      style={{
        left: `${openState.left}px`,
        top: `${openState.top ?? 8}px`,
      }}
      data-variable-popover="true"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={cx(
        'fixed z-[100] w-96 max-w-[calc(100vw-1rem)] rounded-lg border border-line bg-elevated p-3.5 shadow-3',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-[12px] font-bold text-text">{`{{${openState.key}}}`}</span>
        <Badge tone={detail.source === 'environment' ? 'accent' : detail.source === 'collection' ? 'info' : 'warn'}>
          {detail.source === 'environment'
            ? `Environment: ${detail.environmentName}`
            : detail.source === 'collection'
              ? `Collection: ${detail.collectionName}`
              : 'Unset'}
        </Badge>
      </div>

      <div className="mt-2 rounded border border-line-soft bg-panel-alt px-2.5 py-2 font-mono text-[11.5px]">
        <span className="text-[10px] uppercase tracking-wide text-text-mute">Resolved value: </span>
        <span className={resolved ? 'aa-wrap-anywhere text-text' : 'text-warn'}>
          {resolved ? (detail.value === '' ? '(empty string)' : String(detail.value)) : 'Unset'}
        </span>
      </div>

        {canEditTarget ? (
          <div className="mt-2 flex items-center gap-2">
            <span className="shrink-0 text-[11px] font-semibold text-text-mute">Type:</span>
            <Select
              value={draftType}
              aria-label={`Type for ${openState.key}`}
              className="h-7 flex-1 text-[11.5px]"
              onChange={(e) => setDraftType(e.target.value as VariableType)}
            >
              <option value="string">String</option>
              <option value="integer">Integer</option>
              <option value="float">Float</option>
              <option value="boolean">Boolean</option>
            </Select>
          </div>
        ) : null}

      <div className="mt-3 flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-[11px] font-semibold text-text-mute">Save to:</span>
          <Select
            value={target}
            aria-label={`Target scope for ${openState.key}`}
            className="h-7 flex-1 text-[11.5px]"
            onChange={(e) => setTarget(e.target.value as 'environment' | 'collection')}
          >
            {activeEnv ? (
              <option value="environment">Environment ({activeEnv.name})</option>
            ) : (
              <option value="environment" disabled>No active environment</option>
            )}
            {activeCol ? (
              <option value="collection">Collection ({activeCol.name})</option>
            ) : (
              <option value="collection" disabled>No collection selected</option>
            )}
          </Select>
        </div>

        {canEditTarget ? (
          <div className="flex items-center gap-2">
            <Input
              value={draftValue}
              aria-label={`Value for ${openState.key}`}
              placeholder="Variable value"
              className="h-8 flex-1 font-mono text-[11.5px]"
              onChange={(e) => setDraftValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void onSave(openState.key);
                }
              }}
            />
            <Button
              small
              tone="primary"
              disabled={busy}
              onClick={() => void onSave(openState.key)}
            >
              {busy ? '...' : 'Save'}
            </Button>
          </div>
        ) : (
          <p className="text-[11px] text-text-mute">
            Activate an environment or select a collection to save this variable.
          </p>
        )}
      </div>
    </div>
  );
}

interface VariableInputProps {
  value: string;
  onChange: (value: string) => void;
  project: Project | null | undefined;
  collectionId?: string;
  onSaved: () => Promise<void> | void;
  placeholder?: string;
  'aria-label'?: string;
  title?: string;
  heightClass?: string;
  className?: string;
  onSubmit?: () => void;
}

/**
 * Single-line mono input that highlights {{variable}} placeholders inline and opens
 * an anchored editor popover when hovering over a placeholder inside the field.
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
}: VariableInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const {
    containerRef,
    mirrorRef,
    openState,
    draftValue,
    setDraftValue,
    draftType,
    setDraftType,
    target,
    setTarget,
    busy,
    activeEnv,
    activeCol,
    cancelClose,
    scheduleClose,
    handlePointerMove,
    saveVariable,
  } = useVariableEditorState(project, collectionId, onSaved);
  const segments = useMemo(() => splitVariableSegments(value), [value]);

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
          className="pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre px-2.5 font-mono text-[12.5px] leading-none"
        >
          {segments.map((seg, i) => {
            if (!seg.varName) {
              return <span key={i} className="text-text">{seg.text}</span>;
            }
            const detail = resolveVariableDetails(project, collectionId, seg.varName);
            const resolved = detail.source !== 'unset';
            return (
              <span
                key={i}
                data-var={seg.varName}
                className={cx('rounded-[3px]', resolved ? 'bg-ok/20 text-ok' : 'bg-warn/20 text-warn')}
              >
                {seg.text}
              </span>
            );
          })}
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
          onMouseMove={(e) => handlePointerMove(e.clientX, e.clientY)}
          onMouseLeave={scheduleClose}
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
            'relative z-10 h-full w-full bg-transparent px-2.5 font-mono text-[12.5px] text-transparent caret-text',
            'placeholder:text-text-mute focus:outline-none selection:bg-accent/30',
            className,
          )}
        />
      </div>

      {openState && typeof document !== 'undefined' ? createPortal(
        <VariablePopover
          openState={openState}
          project={project}
          collectionId={collectionId}
          activeEnv={activeEnv}
          activeCol={activeCol}
          target={target}
          setTarget={setTarget}
          draftValue={draftValue}
          setDraftValue={setDraftValue}
          draftType={draftType}
          setDraftType={setDraftType}
          busy={busy}
          onSave={saveVariable}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        />
      , document.body) : null}
    </div>
  );
}

interface VariableTextareaProps {
  value: string;
  onChange: (value: string) => void;
  project: Project | null | undefined;
  collectionId?: string;
  onSaved: () => Promise<void> | void;
  rows?: number;
  disabled?: boolean;
  placeholder?: string;
  'aria-label'?: string;
  title?: string;
  className?: string;
  onSubmit?: () => void;
}

/**
 * Multi-line mono textarea that highlights {{variable}} placeholders inline and opens
 * an anchored editor popover when hovering over a placeholder inside the payload.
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
  const {
    containerRef,
    mirrorRef,
    openState,
    draftValue,
    setDraftValue,
    draftType,
    setDraftType,
    target,
    setTarget,
    busy,
    activeEnv,
    activeCol,
    cancelClose,
    scheduleClose,
    handlePointerMove,
    saveVariable,
  } = useVariableEditorState(project, collectionId, onSaved);
  const segments = useMemo(() => splitVariableSegments(value), [value]);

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
          className="aa-scroll pointer-events-none absolute inset-0 overflow-auto whitespace-pre-wrap break-words px-2.5 py-2 font-mono text-[11.5px] leading-relaxed"
        >
          {segments.map((seg, i) => {
            if (!seg.varName) {
              return <span key={i} className="text-text">{seg.text}</span>;
            }
            const detail = resolveVariableDetails(project, collectionId, seg.varName);
            const resolved = detail.source !== 'unset';
            return (
              <span
                key={i}
                data-var={seg.varName}
                className={cx('rounded-[3px]', resolved ? 'bg-ok/20 text-ok' : 'bg-warn/20 text-warn')}
              >
                {seg.text}
              </span>
            );
          })}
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
            'aa-scroll relative z-10 block w-full resize-y bg-transparent px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-transparent caret-text',
            'placeholder:text-text-mute focus:outline-none disabled:cursor-not-allowed selection:bg-accent/30',
            className,
          )}
        />
      </div>

      {openState && typeof document !== 'undefined' ? createPortal(
        <VariablePopover
          openState={openState}
          project={project}
          collectionId={collectionId}
          activeEnv={activeEnv}
          activeCol={activeCol}
          target={target}
          setTarget={setTarget}
          draftValue={draftValue}
          setDraftValue={setDraftValue}
          draftType={draftType}
          setDraftType={setDraftType}
          busy={busy}
          onSave={saveVariable}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        />
      , document.body) : null}
    </div>
  );
}
