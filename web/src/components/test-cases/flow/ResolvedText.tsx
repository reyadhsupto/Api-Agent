'use client';

import React from 'react';

import { cx } from '@/components/ui/primitives';
import type { Project } from '@/types/api';

import { templateParts, variableValues, type RuntimeValues, type ValueKind } from './resolve';

const KIND_CLASS: Record<ValueKind, string> = {
  value: 'text-ok',
  masked: 'text-ok tracking-tight',
  unset: 'rounded-[3px] bg-warn/20 px-0.5 font-semibold text-warn',
  runtime: 'rounded-[3px] bg-accent-soft px-0.5 font-semibold text-accent',
};

/** Scope a request's placeholders are resolved in. */
export interface VariableScope {
  project?: Project | null;
  collectionId?: string;
  runtime?: RuntimeValues;
  /** URL path parts (`{id}`) filled from earlier responses. */
  paths?: RuntimeValues;
}

/**
 * Render text with `{{variables}}` replaced by their current values.
 *
 * Values are green, credentials are masked, unset placeholders are marked,
 * and values filled from an earlier flow step keep their placeholder. Each
 * filled part's tooltip names the placeholder and where its value comes from.
 *
 * @param props - Text, scope, and classes.
 * @returns Inline text.
 */
export default function ResolvedText({
  text, scope, className, label,
}: { text: string; scope: VariableScope; className?: string; label?: string }) {
  const parts = templateParts(text, scope.project, scope.collectionId, scope.runtime);
  return (
    <span className={className} aria-label={label} title={text}>
      {parts.map((part, index) => (
        part.kind === 'text' ? <React.Fragment key={index}>{part.text}</React.Fragment> : (
          <span key={index} className={KIND_CLASS[part.kind]} title={'{{' + part.name + '}}: ' + part.note}>{part.text}</span>
        )
      ))}
    </span>
  );
}

/**
 * List the variables a request uses with their values, such as
 * `base_url = https://api.test`.
 *
 * @param props - Variable names and scope.
 * @returns Chip list, or nothing when there are no variables.
 */
export function VariableValues({ names, scope }: { names: string[]; scope: VariableScope }) {
  if (!names.length) return null;
  const values = variableValues(names, scope.project, scope.collectionId, scope.runtime);
  return (
    <ul className="flex flex-wrap items-center gap-1 text-caption" aria-label="Variables used by this request">
      {values.map((item) => (
        <li
          key={item.name}
          title={item.note}
          className="inline-flex max-w-full items-center gap-1 rounded border border-chip-line bg-chip-fill px-1.5 py-0.5 font-mono text-micro"
        >
          <span className="text-text-dim">{item.name}</span>
          <span className="text-text-mute">=</span>
          <span className={cx('truncate', item.kind === 'value' || item.kind === 'masked' ? 'text-ok' : item.kind === 'unset' ? 'font-sans font-semibold text-warn' : 'font-sans text-accent')}>
            {item.kind === 'unset' ? 'not set' : item.kind === 'runtime' ? item.note.replace(/^Filled from the response of /, 'from ').replace(/ when the flow runs\.$/, '') : item.display || '(empty)'}
          </span>
        </li>
      ))}
    </ul>
  );
}
