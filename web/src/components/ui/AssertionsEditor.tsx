'use client';

import React from 'react';

import Icon from './Icon';
import { Button, Checkbox, IconButton, Input, Textarea, cx } from './primitives';
import {
  ASSERTION_ORDER as ORDER, emptyAssertions, groupOf, newAssertionId as newId, normalizeAssertionGroups,
} from '@/lib/assertions';
import type { AssertionConfig, Assertions } from '@/types/api';

export { emptyAssertions, normalizeAssertionGroups };

type AssertionType = keyof Assertions;

const LABELS: Record<AssertionType, string> = {
  status: 'Status code',
  body_contains: 'Body contains',
  body_contains_fields: 'Body contains fields',
  jsonpath: 'Field value',
  response_schema: 'Response schema',
};

/**
 * Create one assertion with the defaults for its type.
 *
 * @param type - Assertion group to create into.
 * @returns A fresh assertion configuration.
 */
export function makeAssertion(type: AssertionType): AssertionConfig {
  if (type === 'status') return { id: newId(), enabled: true, expected_status: 200 };
  if (type === 'body_contains') return { id: newId(), enabled: true, value: '' };
  if (type === 'body_contains_fields') return { id: newId(), enabled: true, fields: [] };
  if (type === 'jsonpath') return { id: newId(), enabled: true, path: '', expected_value: '' };
  return { id: newId(), enabled: true, schema: '{}' };
}

/**
 * Count enabled instances across every group.
 *
 * @param assertions - Assertion groups to inspect.
 * @returns Number of assertions that will run.
 */
export function countEnabled(assertions: Assertions): number {
  return ORDER.reduce((total, type) => total + groupOf(assertions, type).filter((item) => item.enabled).length, 0);
}

/**
 * Flatten enabled assertions into the payload the playground route accepts.
 *
 * @param assertions - Assertion groups to flatten.
 * @returns One record per enabled assertion, each tagged with its type.
 */
export function flattenAssertions(assertions: Assertions): Array<Record<string, unknown>> {
  return ORDER.flatMap((type) => groupOf(assertions, type)
    .filter((item) => item.enabled)
    .map((item) => ({ ...item, type })));
}

export interface AssertionsEditorProps {
  /** Current assertion groups. */
  value: Assertions;
  /** Replace the groups when any instance changes. */
  onChange: (next: Assertions) => void;
  /** Where these assertions run, shown after the count. */
  hint?: string;
  /** Render stored assertions without allowing edits. */
  readOnly?: boolean;
  /** Flow variables mapped from earlier steps, available in expected field values. */
  runtimeVariables?: string[];
}

/**
 * Render repeatable assertion groups.
 *
 * A group can hold several instances because one response often needs more than
 * one check of the same kind: two acceptable status codes, or several fields
 * that must carry specific values.
 */
export default function AssertionsEditor({ value, onChange, hint, readOnly = false, runtimeVariables = [] }: AssertionsEditorProps) {
  const update = (type: AssertionType, instance: number, patch: Partial<AssertionConfig>) => {
    const next = (value[type] || []).map((item, index) => (
      index === instance ? { ...item, ...patch } : item
    ));
    onChange({ ...value, [type]: next });
  };

  const remove = (type: AssertionType, instance: number) => {
    const next = (value[type] || []).filter((_, index) => index !== instance);
    onChange({ ...value, [type]: next });
  };

  const add = (type: AssertionType) => {
    onChange({ ...value, [type]: [...(value[type] || []), makeAssertion(type)] });
  };

  const enabled = countEnabled(value);

  return (
    <div className="flex flex-col gap-2">
      <p className="text-caption text-text-mute">
        {enabled} enabled{hint ? ' - ' + hint : ''}
      </p>

      {ORDER.map((type) => {
        const group = value[type] || [];
        const active = group.some((item) => item.enabled);
        return (
          <details key={type} className="rounded-md border border-line bg-panel-alt">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-body-sm font-semibold text-text [&::-webkit-details-marker]:hidden">
              <span className="inline-flex items-center gap-2">
                <Icon name="chevronRight" size={12} className="text-text-mute" />
                {LABELS[type]}
              </span>
              <span
                className={cx(
                  'rounded-pill border px-1.5 py-0.5 text-micro',
                  active
                    ? 'border-line-accent bg-accent-soft text-text'
                    : 'border-chip-line bg-chip-fill text-text-mute',
                )}
              >
                {group.length}
              </span>
            </summary>

            <div className="flex flex-col gap-2 border-t border-line px-3 py-2">
              {group.length === 0 ? (
                <p className="text-caption text-text-mute">No checks in this group.</p>
              ) : null}

              {group.map((config, instance) => (
                <div
                  key={config.id || String(instance)}
                  className="rounded-md border border-line-soft bg-panel px-2 py-1.5"
                >
                  <div className="flex items-start gap-2">
                    <span className="pt-1">
                      <Checkbox
                        checked={config.enabled}
                        disabled={readOnly}
                        onChange={(event) => update(type, instance, { enabled: event.target.checked })}
                        aria-label={'Enable ' + LABELS[type] + ' ' + String(instance + 1)}
                      />
                    </span>

                    {type === 'status' ? (
                      <Input
                        type="number"
                        min={100}
                        max={599}
                        value={config.expected_status ?? 200}
                        disabled={readOnly || !config.enabled}
                        aria-label="Expected status code"
                        onChange={(event) => {
                          const raw = event.target.value;
                          update(type, instance, { expected_status: raw === '' ? '' : Number(raw) });
                        }}
                        className="h-8 w-28"
                      />
                    ) : null}

                    {type === 'body_contains' ? (
                      <Input
                        value={config.value || ''}
                        disabled={readOnly || !config.enabled}
                        placeholder="Text expected in the body"
                        aria-label="Expected body text"
                        onChange={(event) => update(type, instance, { value: event.target.value })}
                        className="h-8"
                      />
                    ) : null}

                    {type === 'jsonpath' ? (
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row">
                          <Input
                            value={config.path || ''}
                            disabled={readOnly || !config.enabled}
                            placeholder="$.token"
                            aria-label="JSONPath"
                            onChange={(event) => update(type, instance, { path: event.target.value })}
                            className="h-8 font-mono"
                          />
                          <Input
                            value={config.expected_value || ''}
                            disabled={readOnly || !config.enabled}
                            placeholder={runtimeVariables.length ? 'Expected value or {{variable}}' : 'Expected value'}
                            aria-label="Expected field value"
                            onChange={(event) => update(type, instance, {
                              expected_value: event.target.value,
                            })}
                            className="h-8"
                          />
                        </div>
                        {runtimeVariables.length && !readOnly ? (
                          <div className="flex flex-wrap items-center gap-1 text-micro text-text-mute">
                            <span>Insert earlier-step value:</span>
                            {runtimeVariables.map((name) => (
                              <button
                                key={name}
                                type="button"
                                disabled={readOnly || !config.enabled}
                                className="rounded border border-line px-1.5 py-0.5 font-mono text-text-dim hover:bg-panel-alt disabled:opacity-50"
                                onClick={() => update(type, instance, {
                                  expected_value: String(config.expected_value || '') + '{{' + name + '}}',
                                })}
                              >
                                {'{{' + name + '}}'}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {type === 'body_contains_fields' ? (
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-col gap-1.5">
                          {(config.fields || []).map((field, fieldIndex) => (
                            <div key={String(fieldIndex)} className="flex min-w-0 items-center gap-1.5">
                              <Input
                                value={field}
                                disabled={readOnly || !config.enabled}
                                aria-label={'Required JSON field path ' + String(fieldIndex + 1)}
                                placeholder="user.email"
                                onChange={(event) => {
                                  const fields = [...(config.fields || [])];
                                  fields[fieldIndex] = event.target.value;
                                  update(type, instance, { fields });
                                }}
                                className="h-8 min-w-0 flex-1 font-mono"
                              />
                              <IconButton
                                icon="trash"
                                label={'Remove field path ' + String(fieldIndex + 1)}
                                disabled={readOnly || !config.enabled}
                                onClick={() => update(type, instance, {
                                  fields: (config.fields || []).filter((_, index) => index !== fieldIndex),
                                })}
                              />
                            </div>
                          ))}
                          {!readOnly ? (
                            <Button
                              small
                              icon="plus"
                              disabled={!config.enabled}
                              onClick={() => update(type, instance, { fields: [...(config.fields || []), ''] })}
                              className="self-start"
                            >
                              Add field
                            </Button>
                          ) : null}
                        </div>
                        <p className="mt-1 text-micro text-text-mute">Every field path must exist in the JSON response.</p>
                      </div>
                    ) : null}

                    {type === 'response_schema' ? (
                      <Textarea
                        value={config.schema ?? ''}
                        disabled={readOnly || !config.enabled}
                        rows={4}
                        spellCheck={false}
                        aria-label="JSON Schema"
                        placeholder='{"type":"object","required":["id"]}'
                        onChange={(event) => update(type, instance, { schema: event.target.value })}
                        className="min-h-[5rem] font-mono text-body-sm"
                      />
                    ) : null}

                    <IconButton
                      icon="trash"
                      label={'Remove ' + LABELS[type] + ' check'}
                      onClick={() => remove(type, instance)}
                      disabled={readOnly}
                    />
                  </div>
                </div>
              ))}

              {!readOnly ? (
                <Button small icon="plus" onClick={() => add(type)} className="self-start">
                  Add {LABELS[type].toLowerCase()}
                </Button>
              ) : null}
            </div>
          </details>
        );
      })}
    </div>
  );
}
