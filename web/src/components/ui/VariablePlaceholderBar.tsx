'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, Input, Select, cx } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { extractVariableNames, resolveVariableDetails } from '@/lib/http-client';
import type { Project, ValueRow } from '@/types/api';

interface VariablePlaceholderBarProps {
  texts: Array<string | null | undefined>;
  project: Project | null | undefined;
  collectionId?: string;
  onSaved: () => Promise<void> | void;
}

/**
 * Render interactive {{variable}} chips for a request field with a hover/focus
 * anchored editor to inspect resolved values and update environment/collection variables.
 */
export default function VariablePlaceholderBar({
  texts,
  project,
  collectionId,
  onSaved,
}: VariablePlaceholderBarProps) {
  const names = useMemo(() => extractVariableNames(...texts), [texts]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [draftValue, setDraftValue] = useState('');
  const [target, setTarget] = useState<'environment' | 'collection'>('environment');
  const [busy, setBusy] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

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
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpenKey(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenKey(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, []);

  if (names.length === 0) return null;

  const openEditorFor = (key: string) => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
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
    setOpenKey(key);
  };

  const scheduleClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpenKey(null), 180);
  };

  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const saveVariable = async (key: string) => {
    if (!project) return;
    setBusy(true);
    try {
      const upsert = (rows: ValueRow[] | undefined): ValueRow[] => {
        const list = [...(rows || [])];
        const idx = list.findIndex((r) => String(r.key || '').trim() === key);
        if (idx >= 0) {
          list[idx] = { ...list[idx], key, value: draftValue, enabled: true };
        } else {
          list.push({ key, value: draftValue, description: '', enabled: true });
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
      setOpenKey(null);
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not update variable.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={containerRef} className="flex flex-wrap items-center gap-1.5 pt-0.5">
      {names.map((key) => {
        const detail = resolveVariableDetails(project, collectionId, key);
        const isOpen = openKey === key;
        const resolved = detail.source !== 'unset';
        const canEditTarget = (target === 'environment' && Boolean(activeEnv)) || (target === 'collection' && Boolean(activeCol));

        return (
          <div
            key={key}
            className="relative"
            onMouseEnter={() => openEditorFor(key)}
            onMouseLeave={scheduleClose}
          >
            <button
              type="button"
              onFocus={() => openEditorFor(key)}
              onClick={() => (isOpen ? setOpenKey(null) : openEditorFor(key))}
              aria-expanded={isOpen}
              className={cx(
                'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10.5px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                resolved
                  ? 'border-ok/40 bg-ok/10 text-text hover:border-ok'
                  : 'border-warn/50 bg-warn/10 text-warn hover:border-warn',
              )}
              title={resolved ? `{{${key}}} = ${detail.value}` : `{{${key}}} is unset`}
            >
              <span className={cx('h-1.5 w-1.5 rounded-full', resolved ? 'bg-ok' : 'bg-warn')} />
              <span>{`{{${key}}}`}</span>
            </button>

            {isOpen ? (
              <div
                onMouseEnter={cancelClose}
                onMouseLeave={scheduleClose}
                className="absolute left-0 top-full z-50 mt-1 w-72 rounded-lg border border-line bg-elevated p-3 shadow-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-[11.5px] font-bold text-text">{`{{${key}}}`}</span>
                  <Badge tone={detail.source === 'environment' ? 'accent' : detail.source === 'collection' ? 'info' : 'warn'}>
                    {detail.source === 'environment'
                      ? `Env: ${detail.environmentName}`
                      : detail.source === 'collection'
                        ? `Col: ${detail.collectionName}`
                        : 'Unset'}
                  </Badge>
                </div>

                <div className="mt-2 rounded border border-line-soft bg-panel-alt px-2 py-1.5 font-mono text-[11px]">
                  <span className="text-[10px] uppercase tracking-wide text-text-mute">Resolved: </span>
                  <span className={resolved ? 'aa-wrap-anywhere text-text' : 'text-warn'}>
                    {resolved ? (detail.value || '(empty string)') : 'Unset'}
                  </span>
                </div>

                <div className="mt-2.5 flex flex-col gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10.5px] font-semibold text-text-mute">Save to:</span>
                    <Select
                      value={target}
                      aria-label={`Target scope for ${key}`}
                      className="h-7 flex-1 text-[11px]"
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
                    <div className="flex items-center gap-1.5">
                      <Input
                        value={draftValue}
                        aria-label={`Value for ${key}`}
                        placeholder="Variable value"
                        className="h-7 flex-1 font-mono text-[11px]"
                        onChange={(e) => setDraftValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void saveVariable(key);
                          }
                        }}
                      />
                      <Button
                        small
                        tone="primary"
                        disabled={busy}
                        onClick={() => void saveVariable(key)}
                      >
                        {busy ? '...' : 'Save'}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-[10.5px] text-text-mute">
                      Activate an environment or select a collection to save this variable.
                    </p>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
