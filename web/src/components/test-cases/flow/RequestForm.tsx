'use client';

import React, { useState } from 'react';

import RowEditor from '@/components/api-workspace/RowEditor';
import Icon from '@/components/ui/Icon';
import { METHODS, toRows, type Row } from '@/components/api-workspace/draft';
import {
  Button, Checkbox, IconButton, Input, Select, Tabs, Textarea, cx,
} from '@/components/ui/primitives';
import { newAssertionId } from '@/lib/assertions';
import type { RequestBodyField, RequestBodyType, ValueRow } from '@/types/api';

import ResolvedText, { VariableValues, type VariableScope } from './ResolvedText';
import {
  bodyToText, parseBodyText, pathParamsIn, placeholdersIn, requestCopyOf, type RequestCopy,
} from './stepModel';

type BodyMode = RequestBodyType | 'none';

const BODY_MODES: Array<{ value: BodyMode; label: string }> = [
  { value: 'none', label: 'No body' },
  { value: 'json', label: 'JSON' },
  { value: 'text', label: 'Text' },
  { value: 'xml', label: 'XML' },
  { value: 'urlencoded', label: 'Form (x-www-form-urlencoded)' },
  { value: 'multipart', label: 'Form data (multipart)' },
];

/** Which body editor a stored request opens with. */
function bodyModeOf(copy: RequestCopy): BodyMode {
  if (copy.body_type === 'urlencoded' || copy.body_type === 'multipart') return copy.body_type;
  if (copy.body === null || copy.body === undefined || copy.body === '') return 'none';
  return copy.body_type || 'json';
}

/** Editor rows back to stored rows, leaving out rows with no name. */
function storedRows(rows: Row[]): ValueRow[] {
  return rows
    .filter((row) => row.key.trim())
    .map((row) => ({ key: row.key.trim(), value: row.value, enabled: row.enabled, ...(row.description ? { description: row.description } : {}) }));
}

/** Stored rows to editor rows, with one blank row to type into. */
function editorRows(rows: ValueRow[]): Row[] {
  return toRows(rows.length ? rows : undefined);
}

export interface RequestFormProps {
  value: RequestCopy;
  onChange: (next: RequestCopy) => void;
  /** Reports the current blocking error, or null; Save stays disabled while one is set. */
  onErrorChange: (error: string | null) => void;
  readOnly?: boolean;
  /** Shown under the form. */
  note?: React.ReactNode;
  /** Where `{{variables}}` get their values, to show them filled in. */
  scope?: VariableScope;
}

/**
 * Edit one request copy: method, URL, query, headers and body, or the whole
 * request as JSON.
 *
 * Mount it with a key that changes when the request is replaced from outside
 * (a refresh from the saved request, a discard), so the editors start again
 * from the new value.
 *
 * @param props - Request copy, change and error handlers.
 * @returns Request editor.
 */
export default function RequestForm({ value, onChange, onErrorChange, readOnly = false, note, scope = {} }: RequestFormProps) {
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [bodyError, setBodyError] = useState<string | null>(() => (
    typeof value.body === 'string' && (value.body_type || 'json') === 'json' ? parseBodyText(value.body, 'json').error : null
  ));
  const [version, setVersion] = useState(0);

  /** Report the first blocking error to the parent. */
  const report = (nextJson: string | null, nextBody: string | null) => {
    onErrorChange(nextJson || nextBody);
  };

  /** Switch between the form and the JSON editor. */
  const toggleJson = () => {
    if (jsonMode) {
      if (jsonError) return;
      setJsonMode(false);
      setVersion((current) => current + 1);
      return;
    }
    setJsonText(JSON.stringify(value, null, 2));
    setJsonError(null);
    setJsonMode(true);
  };

  /** Apply JSON edits as soon as they parse into a request. */
  const editJson = (text: string) => {
    setJsonText(text);
    let error: string | null = null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) error = 'The request must be a JSON object.';
      else if (!String((parsed as Record<string, unknown>).url || '').trim()) error = 'The request needs a url.';
      else {
        const next = requestCopyOf(parsed);
        onChange(next);
        const parsedBody = (parsed as Record<string, unknown>).body;
        setBodyError(null);
        if (typeof parsedBody === 'string' && next.body_type === 'json') {
          const check = parseBodyText(parsedBody, 'json');
          if (check.error) setBodyError(check.error);
        }
      }
    } catch (caught) {
      error = 'The request is not valid JSON' + (caught instanceof Error ? ': ' + caught.message : '.');
    }
    setJsonError(error);
    report(error, null);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-end">
        <Button small tone="ghost" icon="code" disabled={jsonMode && Boolean(jsonError)} onClick={toggleJson}>
          {jsonMode ? 'Back to the form' : 'Edit as JSON'}
        </Button>
      </div>
      {jsonMode ? (
        <div className="flex flex-col gap-1.5">
          <Textarea
            rows={16}
            spellCheck={false}
            aria-label="Request JSON"
            className="font-mono text-caption"
            value={jsonText}
            readOnly={readOnly}
            onChange={(event) => editJson(event.target.value)}
          />
          {jsonError ? <p role="alert" className="text-caption text-bad">{jsonError} Fix it to go back to the form.</p> : null}
        </div>
      ) : (
        <RequestFields
          key={version}
          value={value}
          readOnly={readOnly}
          onChange={onChange}
          onBodyError={(error) => { setBodyError(error); report(null, error); }}
          bodyError={bodyError}
          scope={scope}
        />
      )}
      {note ? <p className="text-caption text-text-mute">{note}</p> : null}
    </div>
  );
}

/** The form half of the request editor. */
function RequestFields({
  value, onChange, readOnly, onBodyError, bodyError, scope,
}: {
  value: RequestCopy;
  onChange: (next: RequestCopy) => void;
  readOnly: boolean;
  onBodyError: (error: string | null) => void;
  bodyError: string | null;
  scope: VariableScope;
}) {
  const [section, setSection] = useState<'params' | 'headers' | 'body'>(() => (bodyModeOf(value) !== 'none' ? 'body' : 'params'));
  const [query, setQuery] = useState<Row[]>(() => editorRows(value.query_params));
  const [headers, setHeaders] = useState<Row[]>(() => editorRows(value.headers));
  const [mode, setMode] = useState<BodyMode>(() => bodyModeOf(value));
  const [bodyText, setBodyText] = useState(() => bodyToText(value.body));

  const placeholders = placeholdersIn(value);
  const pathParams = pathParamsIn(value.url);
  const enabledCount = (rows: ValueRow[]) => rows.filter((row) => row.enabled !== false).length;

  /** Apply a body text or mode change. */
  const applyBody = (text: string, nextMode: BodyMode) => {
    const parsed = parseBodyText(text, nextMode);
    const next: RequestCopy = { ...value };
    if (nextMode === 'none') {
      next.body = null;
      delete next.body_type;
    } else if (nextMode === 'urlencoded' || nextMode === 'multipart') {
      next.body = null;
      next.body_type = nextMode;
      next.body_fields = value.body_fields || [];
    } else {
      next.body = parsed.value;
      next.body_type = nextMode;
    }
    onBodyError(parsed.error);
    onChange(next);
  };

  /** Replace the form fields. */
  const setFields = (fields: RequestBodyField[]) => onChange({ ...value, body_fields: fields });

  const fields = value.body_fields || [];

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-1.5">
        <Select
          aria-label="Method"
          value={value.method}
          disabled={readOnly}
          className="!w-28 shrink-0 font-mono font-semibold"
          onChange={(event) => onChange({ ...value, method: event.target.value })}
        >
          {(METHODS as string[]).includes(value.method) ? null : <option value={value.method}>{value.method}</option>}
          {METHODS.map((method) => <option key={method} value={method}>{method}</option>)}
        </Select>
        <Input
          aria-label="URL"
          value={value.url}
          readOnly={readOnly}
          placeholder="{{base_url}}/path"
          className="font-mono"
          onChange={(event) => onChange({ ...value, url: event.target.value })}
        />
      </div>
      {value.url.includes('{{') ? (
        <p className="flex min-w-0 items-center gap-1.5 pl-1" title="The URL a run calls, with the current variable values filled in.">
          <Icon name="route" size={12} className="shrink-0 text-text-mute" />
          <ResolvedText text={value.url} scope={scope} label="Resolved URL" className="min-w-0 truncate font-mono text-caption text-text-dim" />
        </p>
      ) : null}
      <VariableValues names={placeholders} scope={scope} />
      {pathParams.length ? (
        <p className="flex flex-wrap items-center gap-1 text-caption text-text-mute">
          <span>Path parameters:</span>
          {pathParams.map((name) => (
            <code
              key={'p-' + name}
              className={cx('rounded px-1 font-mono text-micro', scope?.paths?.[name] ? 'bg-accent-soft text-accent' : 'bg-chip-fill text-text-dim')}
              title={scope?.paths?.[name] ? 'Filled from the response of ' + scope.paths[name] + ' when the flow runs.' : undefined}
            >
              {'{' + name + '}' + (scope?.paths?.[name] ? ' = from ' + scope.paths[name] : '')}
            </code>
          ))}
        </p>
      ) : null}

      <Tabs
        value={section}
        onChange={(next) => setSection(next as typeof section)}
        tabs={[
          { id: 'params', label: 'Params', badge: enabledCount(value.query_params) || undefined },
          { id: 'headers', label: 'Headers', badge: enabledCount(value.headers) || undefined },
          { id: 'body', label: 'Body', badge: mode === 'none' ? undefined : BODY_MODES.find((item) => item.value === mode)?.label.split(' ')[0] },
        ]}
      />

      <fieldset disabled={readOnly} className="min-w-0">
        {section === 'params' ? (
          <RowEditor
            rows={query}
            keyPlaceholder="Query key"
            valuePlaceholder="Value"
            onChange={(rows) => { setQuery(rows); onChange({ ...value, query_params: storedRows(rows) }); }}
          />
        ) : null}
        {section === 'headers' ? (
          <RowEditor
            rows={headers}
            keyPlaceholder="Header"
            valuePlaceholder="Value"
            onChange={(rows) => { setHeaders(rows); onChange({ ...value, headers: storedRows(rows) }); }}
          />
        ) : null}
        {section === 'body' ? (
          <div className="flex flex-col gap-1.5">
            <Select
              aria-label="Body type"
              value={mode}
              className="!w-64 max-w-full"
              onChange={(event) => {
                const next = event.target.value as BodyMode;
                setMode(next);
                applyBody(bodyText, next);
              }}
            >
              {BODY_MODES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </Select>
            {mode === 'none' ? <p className="text-caption text-text-mute">This request is sent without a body.</p> : null}
            {mode === 'json' || mode === 'text' || mode === 'xml' ? (
              <>
                <Textarea
                  rows={10}
                  spellCheck={false}
                  aria-label="Request body"
                  aria-invalid={Boolean(bodyError)}
                  className={cx('font-mono text-caption', bodyError && 'border-bad')}
                  value={bodyText}
                  placeholder={mode === 'json' ? '{\n  "name": "{{user_name}}"\n}' : ''}
                  onChange={(event) => { setBodyText(event.target.value); applyBody(event.target.value, mode); }}
                />
                {bodyError ? <p role="alert" className="text-caption text-bad">{bodyError}</p> : null}
              </>
            ) : null}
            {mode === 'urlencoded' || mode === 'multipart' ? (
              <FormFieldsEditor fields={fields} multipart={mode === 'multipart'} onChange={setFields} />
            ) : null}
          </div>
        ) : null}
      </fieldset>
    </div>
  );
}

/** Edit urlencoded or multipart form fields. */
function FormFieldsEditor({
  fields, multipart, onChange,
}: {
  fields: RequestBodyField[];
  multipart: boolean;
  onChange: (next: RequestBodyField[]) => void;
}) {
  /** Replace one field with a patched copy. */
  const patch = (index: number, next: Partial<RequestBodyField>) => {
    onChange(fields.map((field, position) => (position === index ? { ...field, ...next } : field)));
  };
  return (
    <div className="flex flex-col gap-1">
      {fields.map((field, index) => (
        <div key={field.id || String(index)} className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1.4fr)_auto_auto] items-center gap-1">
          <Checkbox
            checked={field.enabled}
            aria-label={'Enable field ' + String(index + 1)}
            className="mx-1"
            onChange={(event) => patch(index, { enabled: event.target.checked })}
          />
          <Input value={field.key} placeholder="Field" aria-label={'Field name ' + String(index + 1)} className="!h-8 font-mono" onChange={(event) => patch(index, { key: event.target.value })} />
          {field.kind === 'file' ? (
            <span className="truncate px-1 text-caption text-text-mute">File chosen at run time</span>
          ) : (
            <Input value={field.value} placeholder="Value" aria-label={'Field value ' + String(index + 1)} className="!h-8 font-mono" onChange={(event) => patch(index, { value: event.target.value })} />
          )}
          {multipart ? (
            <Select
              aria-label={'Field kind ' + String(index + 1)}
              value={field.kind}
              className="!h-8 !w-20"
              onChange={(event) => patch(index, { kind: event.target.value as RequestBodyField['kind'] })}
            >
              <option value="text">Text</option>
              <option value="file">File</option>
            </Select>
          ) : <span />}
          <IconButton icon="close" label={'Remove field ' + String(index + 1)} onClick={() => onChange(fields.filter((_, position) => position !== index))} />
        </div>
      ))}
      <Button
        small
        tone="ghost"
        icon="plus"
        className="self-start"
        onClick={() => onChange([...fields, { id: newAssertionId(), key: '', value: '', enabled: true, kind: 'text' }])}
      >
        Add field
      </Button>
    </div>
  );
}
