'use client';

import React, { useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Button, IconButton, Input, Segmented, Select, cx } from '@/components/ui/primitives';
import { newAssertionId } from '@/lib/assertions';
import type { FlowStep, VariableMapping } from '@/types/api';

import {
  fieldWords, previewLines, requestSlots, sampleAt, sendModeOf, slotIdFor, suggestMappings, transformFor,
  type RequestSlot, type ResponseSample, type SendMode,
} from './dataFlow';
import {
  buildMappingSource, buildMappingTarget, parseMappingSource, parseMappingTarget, requestCopyOf, sourceStepOf, stepName,
  type MappingKind, type StepIssue,
} from './stepModel';

/** One value as the editor holds it. */
interface ValueRow {
  key: string;
  step: number;
  path: string;
  kind: MappingKind;
  name: string;
  mode: SendMode;
  /** Format text for the custom mode. */
  custom: string;
  /** Stored fields the editor does not show, such as mapping_id and description. */
  rest: Record<string, unknown>;
}

/** Read a stored mapping into an editor row. */
function rowOf(mapping: VariableMapping, position: number): ValueRow {
  const { path } = parseMappingSource(mapping.from);
  const target = parseMappingTarget(mapping.to);
  const { from: _from, to, transform, ...rest } = mapping;
  void _from;
  const mode = sendModeOf(transform);
  return {
    key: String(mapping.mapping_id || newAssertionId()),
    step: sourceStepOf(mapping, position),
    path,
    kind: target?.kind || 'header',
    name: target ? target.name : String(to || '').replace(/^headers\./, ''),
    mode,
    custom: mode === 'custom' ? String(transform || '') : '{value}',
    rest,
  };
}

/** Write an editor row back to the stored mapping shape. */
function mappingOf(row: ValueRow): VariableMapping {
  const mapping: VariableMapping = {
    ...row.rest,
    from: row.path.trim() ? buildMappingSource(row.step, row.path) : '',
    to: row.kind === 'body' ? 'request.body' : row.name.trim() ? buildMappingTarget({ kind: row.kind, name: row.name }) : '',
  };
  const transform = transformFor(row.mode, row.custom);
  if (transform.trim()) mapping.transform = transform;
  return mapping;
}

/** Whether a row has nothing filled in, which the backend skips. */
function isBlank(row: ValueRow): boolean {
  return !row.path.trim() && !(row.kind === 'body' || row.name.trim());
}

export interface MappingEditorProps {
  steps: FlowStep[];
  /** 1-based position of the step being edited. */
  position: number;
  onChange: (next: VariableMapping[]) => void;
  /** Validation messages for this step's values. */
  issues: StepIssue[];
  /** Sample responses of earlier steps, by 1-based step number. */
  samples: Record<number, ResponseSample>;
  /** The saved value of a `{{placeholder}}`, shown (masked) for display, if it has one. */
  savedValue?: (name: string) => string | undefined;
  readOnly?: boolean;
}

const SEND_MODES = [
  { id: 'value', label: 'The value' },
  { id: 'bearer', label: 'Bearer + value' },
  { id: 'custom', label: 'Custom format' },
];

/**
 * Pass values from earlier responses into this step's request, in three
 * choices per value: which field to take, where to use it, and how to send it,
 * with a preview of what the request will send.
 *
 * Fields are picked from a sample of the earlier step's response (the last
 * run, else a saved example, else the imported contract); places come from the
 * request itself. Mount it with a key that changes when steps move or are
 * removed, so the rows start again from the renumbered sources.
 *
 * @param props - Steps, position, samples, change handler and issues.
 * @returns Value editor.
 */
export default function MappingEditor({
  steps, position, onChange, issues, samples, savedValue, readOnly = false,
}: MappingEditorProps) {
  const step = steps[position - 1];
  const [rows, setRows] = useState<ValueRow[]>(() => (step?.variable_mappings || []).map((mapping) => rowOf(mapping, position)));
  const [picking, setPicking] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  if (position <= 1 || !step) {
    return (
      <p className="text-caption text-text-mute">
        This is the first step, so there is no earlier response to take values from. Later steps can use what this step returns.
      </p>
    );
  }

  const copy = requestCopyOf(step.endpoint);
  const slots = requestSlots(copy, savedValue);
  const earlier = steps.slice(0, position - 1);
  const suggestions = readOnly ? [] : suggestMappings(steps, position, samples)
    .filter((item) => !rows.some((row) => !isBlank(row) && mappingOf(row).to === item.mapping.to));

  /** Store new rows and report the mappings. */
  const commit = (next: ValueRow[]) => {
    setRows(next);
    onChange(next.map(mappingOf));
  };

  /** Patch one row. */
  const patch = (index: number, next: Partial<ValueRow>) => {
    commit(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
  };

  /** Choose where a value goes. */
  const chooseSlot = (index: number, slot: RequestSlot | undefined) => {
    if (!slot) return;
    patch(index, { kind: slot.target.kind, name: slot.custom ? '' : slot.target.name });
  };

  // Issues count only non-blank rows, so map them back to row positions.
  const blanks = rows.map(isBlank);
  const rowIssues = rows.map((_, index) => {
    if (blanks[index]) return [];
    const number = blanks.slice(0, index + 1).filter((blank) => !blank).length;
    return issues.filter((issue) => issue.mapping === number).map((issue) => {
      const text = issue.message.replace(/^Step \d+, value \d+:? ?/, '');
      return text.charAt(0).toUpperCase() + text.slice(1);
    });
  });

  const groups = [...new Set(slots.map((slot) => slot.group))];

  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-caption text-text-dim">
        Take a value from an earlier step&apos;s response, such as a token or a new id, and use it in this request.
      </p>

      {suggestions.length ? (
        <section className="rounded-md border border-line-accent bg-accent-soft px-2.5 py-2" aria-label="Suggested values">
          <p className="mb-1 flex items-center gap-1.5 text-caption font-semibold text-text">
            <Icon name="info" size={12} className="text-accent" />
            Suggested from earlier responses
          </p>
          <ul className="flex flex-col gap-1">
            {suggestions.map((item) => (
              <li key={item.mapping.to} className="flex flex-wrap items-center gap-2 text-caption text-text">
                <span className="min-w-0 flex-1">
                  {item.text}
                  {item.sample ? <span className="ml-1 font-mono text-micro text-text-mute">{'(' + item.sample + ')'}</span> : null}
                </span>
                <Button
                  small
                  tone="primary"
                  icon="plus"
                  onClick={() => commit([...rows.filter((row) => !isBlank(row)), rowOf(item.mapping, position)])}
                >
                  Use it
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed border-line px-3 py-2.5 text-caption text-text-mute">
          This step uses no values from earlier responses yet.
        </p>
      ) : null}

      {rows.map((row, index) => {
        const sample = samples[row.step];
        const known = sampleAt(sample, row.path);
        const slotId = slotIdFor(slots, { kind: row.kind, name: row.name });
        const slot = slots.find((item) => item.id === slotId);
        const isCustomSlot = slotId.startsWith('new:');
        const target = row.kind === 'body' || row.name.trim() ? { kind: row.kind, name: row.name } : null;
        const stand = known?.raw ? known.sample : '‹' + fieldWords(row.path || '$') + ' from step ' + String(row.step) + '›';
        const preview = previewLines(copy, target, transformFor(row.mode, row.custom), stand);
        const query = filter.trim().toLowerCase();
        const fields = (sample?.fields || []).filter((field) => !query || field.path.toLowerCase().includes(query) || field.sample.toLowerCase().includes(query));
        const problems = rowIssues[index];
        return (
          <div key={row.key} className={cx('rounded-md border bg-panel px-3 py-2.5', problems.length ? 'border-bad/60' : 'border-line')}>
            <div className="mb-2 flex items-center gap-2">
              <span className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">{'Value ' + String(index + 1)}</span>
              <IconButton icon="trash" label={'Remove value ' + String(index + 1)} disabled={readOnly} className="ml-auto" onClick={() => commit(rows.filter((_, at) => at !== index))} />
            </div>

            <ol className="flex flex-col gap-2.5">
              <li className="grid gap-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
                <span className="pt-1.5 text-caption font-semibold text-text"><span className="text-accent">1</span> Take</span>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Select
                      aria-label="Step to take the value from"
                      value={String(row.step)}
                      disabled={readOnly}
                      className="!h-8 !w-auto min-w-[10rem] max-w-full"
                      onChange={(event) => patch(index, { step: Number(event.target.value) })}
                    >
                      {row.step < 1 ? <option value={String(row.step)}>Choose a step</option> : row.step >= position ? <option value={String(row.step)}>{'Step ' + String(row.step) + ' (not earlier)'}</option> : null}
                      {earlier.map((item, at) => (
                        <option key={String(item.step_id || at)} value={String(at + 1)}>{'From step ' + String(at + 1) + ' · ' + stepName(item, at + 1)}</option>
                      ))}
                    </Select>
                    <Input
                      aria-label="Field in the response"
                      value={row.path}
                      readOnly={readOnly}
                      placeholder="$.access_token"
                      className="!h-8 !w-56 max-w-full font-mono"
                      onChange={(event) => patch(index, { path: event.target.value })}
                    />
                    {!readOnly ? (
                      <Button small tone={picking === row.key ? 'secondary' : 'ghost'} icon="search" onClick={() => { setFilter(''); setPicking(picking === row.key ? null : row.key); }}>
                        {picking === row.key ? 'Close' : 'Choose a field'}
                      </Button>
                    ) : null}
                  </div>
                  {known?.raw ? (
                    <p className="text-caption text-text-mute">
                      {'Value in ' + (sample?.source || 'the sample') + ': '}
                      <span className="font-mono text-ok">{known.sample}</span>
                    </p>
                  ) : null}
                  {picking === row.key ? (
                    <div className="rounded-md border border-line bg-panel-alt p-2">
                      {sample?.fields.length ? (
                        <>
                          <p className="mb-1.5 text-caption text-text-mute">{'Fields in ' + sample.source + '. Choose the one to pass on.'}</p>
                          {sample.fields.length > 8 ? (
                            <Input aria-label="Filter fields" placeholder="Filter fields" value={filter} className="!h-8 mb-1.5" onChange={(event) => setFilter(event.target.value)} />
                          ) : null}
                          <ul className="aa-scroll flex max-h-56 flex-col overflow-y-auto">
                            {fields.map((field) => (
                              <li key={field.path}>
                                <button
                                  type="button"
                                  onClick={() => { patch(index, { path: field.path }); setPicking(null); }}
                                  className={cx(
                                    'flex w-full min-w-0 items-center gap-3 rounded px-2 py-1 text-left hover:bg-hover',
                                    field.path === row.path && 'bg-accent-soft',
                                  )}
                                >
                                  <span className="min-w-0 flex-1 truncate font-mono text-caption text-text">{fieldWords(field.path)}</span>
                                  <span className="max-w-[45%] truncate font-mono text-micro text-text-mute">{field.sample}</span>
                                </button>
                              </li>
                            ))}
                            {fields.length === 0 ? <li className="px-2 py-1 text-caption text-text-mute">No field matches.</li> : null}
                          </ul>
                        </>
                      ) : (
                        <p className="text-caption text-text-mute">
                          {'No response from step ' + String(row.step) + ' to choose from yet. Run the case once, or save a response example for its request in API Workspace. You can also type the path, for example $.access_token or $.data.id.'}
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>
              </li>

              <li className="grid gap-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
                <span className="pt-1.5 text-caption font-semibold text-text"><span className="text-accent">2</span> Use it for</span>
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Select
                      aria-label="Where to use the value"
                      value={slotId}
                      disabled={readOnly}
                      className="!h-8 !w-auto min-w-[14rem] max-w-full"
                      onChange={(event) => chooseSlot(index, slots.find((item) => item.id === event.target.value))}
                    >
                      {!slot ? <option value={slotId}>{'{' + row.name + '} (not in the URL any more)'}</option> : null}
                      {groups.map((group) => (
                        <optgroup key={group} label={group}>
                          {slots.filter((item) => item.group === group).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                        </optgroup>
                      ))}
                    </Select>
                    {isCustomSlot ? (
                      <Input
                        aria-label="Name"
                        value={row.name}
                        readOnly={readOnly}
                        placeholder={row.kind === 'header' ? 'Header name' : row.kind === 'bodyField' ? 'Field, e.g. user.id' : row.kind === 'variable' ? 'Name, e.g. token' : 'Name'}
                        className="!h-8 !w-48 max-w-full font-mono"
                        onChange={(event) => patch(index, { name: event.target.value })}
                      />
                    ) : null}
                  </div>
                  {slot ? <p className="text-caption text-text-mute">{slot.detail}</p> : null}
                </div>
              </li>

              <li className="grid gap-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
                <span className="pt-1.5 text-caption font-semibold text-text"><span className="text-accent">3</span> Send it as</span>
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Segmented
                    label="How to send the value"
                    items={SEND_MODES}
                    value={row.mode}
                    onChange={(mode) => { if (!readOnly) patch(index, { mode: mode as SendMode }); }}
                  />
                  {row.mode === 'custom' ? (
                    <Input
                      aria-label="Custom format"
                      value={row.custom}
                      readOnly={readOnly}
                      placeholder="Token {value}"
                      className="!h-8 !w-56 max-w-full font-mono"
                      onChange={(event) => patch(index, { custom: event.target.value })}
                    />
                  ) : null}
                  {row.mode === 'custom' ? <span className="text-caption text-text-mute">{'{value} is replaced by the value.'}</span> : null}
                </div>
              </li>
            </ol>

            {preview.length ? (
              <div className="mt-2.5 rounded-md border border-code-border bg-code-bg px-2.5 py-1.5" aria-label="What this step will send">
                <p className="text-micro font-semibold uppercase tracking-eyebrow text-text-mute">This step will send</p>
                {preview.map((line) => <p key={line} className="aa-wrap-anywhere font-mono text-caption text-text">{line}</p>)}
              </div>
            ) : null}

            {problems.length ? (
              <ul className="mt-2 text-caption text-bad" role="alert">
                {problems.map((message) => <li key={message}>{message}</li>)}
              </ul>
            ) : null}
          </div>
        );
      })}

      {!readOnly ? (
        <Button
          small
          icon="plus"
          className="self-start"
          onClick={() => {
            // Start with a {{placeholder}} that has no saved value, else a new header.
            const first = slots.find((item) => item.target.kind === 'variable' && !item.custom && !item.saved);
            commit([...rows, {
              key: newAssertionId(), step: position - 1, path: '', kind: first?.target.kind || 'header', name: first?.target.name || '',
              mode: 'value', custom: '{value}', rest: {},
            }]);
          }}
        >
          Add a value from an earlier step
        </Button>
      ) : null}
    </div>
  );
}
