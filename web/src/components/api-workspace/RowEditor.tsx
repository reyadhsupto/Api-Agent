'use client';

import React from 'react';

import { Button, Checkbox, IconButton, Input, cx } from '@/components/ui/primitives';
import VariableInput from '@/components/ui/VariableInput';
import type { Project, ValueRow } from '@/types/api';

import { blankRow, type Row } from './draft';

/** Saves a variable created from a {{placeholder}} popover. */
export type VariableSaver = (scope: 'environment' | 'collection', scopeId: string, variables: ValueRow[]) => Promise<void> | void;

/**
 * Render editable key/value rows with per-row enable toggles.
 *
 * Rows are 32px high. The optional remark column only shows when the editor
 * is at least 48rem wide, so narrow panes keep the key and value readable.
 *
 * @param props - Rows, change handler, placeholders, and variable context.
 * @returns Row list with an Add row button.
 */
export default function RowEditor({
  rows,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
  project,
  collectionId,
  onSaved,
  onSubmit,
  showDescription = false,
  hint,
}: {
  rows: Row[];
  onChange: (next: Row[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
  project?: Project | null;
  collectionId?: string;
  onSaved?: VariableSaver;
  onSubmit?: () => void;
  showDescription?: boolean;
  /** Short note shown beside the Add row button. */
  hint?: React.ReactNode;
}) {
  /** Replace one row with a patched copy. */
  const patch = (index: number, next: Partial<Row>) => {
    onChange(rows.map((row, position) => (position === index ? { ...row, ...next } : row)));
  };
  const keyTitle = keyPlaceholder === 'Header'
    ? 'HTTP header name, for example Accept or Authorization.'
    : keyPlaceholder === 'Query key' ? 'Query parameter name added to the request URL.' : keyPlaceholder;

  return (
    <div className="@container flex flex-col gap-1">
      {rows.map((row, index) => (
        <div
          key={String(index)}
          className={cx(
            'grid items-center gap-1',
            showDescription
              ? 'grid-cols-[auto_minmax(0,1fr)_minmax(0,1.4fr)_auto] @3xl:grid-cols-[auto_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)_auto]'
              : 'grid-cols-[auto_minmax(0,1fr)_minmax(0,1.4fr)_auto]',
          )}
        >
          <Checkbox
            checked={row.enabled}
            aria-label={'Enable row ' + String(index + 1)}
            className="mx-1"
            onChange={(event) => patch(index, { enabled: event.target.checked })}
          />
          {project && onSaved ? (
            <VariableInput
              value={row.key}
              heightClass="h-8"
              placeholder={keyPlaceholder}
              aria-label={'Key ' + String(index + 1)}
              title={keyTitle}
              project={project}
              collectionId={collectionId}
              onSaved={onSaved}
              onSubmit={onSubmit}
              onChange={(key) => patch(index, { key })}
            />
          ) : (
            <Input
              value={row.key}
              placeholder={keyPlaceholder}
              aria-label={'Key ' + String(index + 1)}
              title={keyTitle}
              className="!h-8 font-mono"
              onChange={(event) => patch(index, { key: event.target.value })}
            />
          )}
          {project && onSaved ? (
            <VariableInput
              value={row.value}
              heightClass="h-8"
              placeholder={valuePlaceholder}
              aria-label={'Value ' + String(index + 1)}
              title="Value paired with this name."
              project={project}
              collectionId={collectionId}
              onSaved={onSaved}
              onSubmit={onSubmit}
              onChange={(value) => patch(index, { value })}
            />
          ) : (
            <Input
              value={row.value}
              placeholder={valuePlaceholder}
              aria-label={'Value ' + String(index + 1)}
              title="Value paired with this name."
              className="!h-8 font-mono"
              onChange={(event) => patch(index, { value: event.target.value })}
            />
          )}
          {showDescription ? (
            <div className="hidden min-w-0 @3xl:block">
              <Input
                value={row.description}
                placeholder="Remark"
                aria-label={'Remark ' + String(index + 1)}
                title="Optional note describing this row."
                className="!h-8 min-w-0"
                onChange={(event) => patch(index, { description: event.target.value })}
              />
            </div>
          ) : null}
          <IconButton
            icon="close"
            label={'Remove row ' + String(index + 1)}
            onClick={() => onChange(rows.filter((_, position) => position !== index))}
          />
        </div>
      ))}
      <div className="mt-0.5 flex flex-wrap items-center gap-2">
        <Button small tone="ghost" icon="plus" onClick={() => onChange([...rows, blankRow()])}>
          Add row
        </Button>
        {hint ? <span className="text-caption text-text-mute">{hint}</span> : null}
      </div>
    </div>
  );
}
