'use client';

import React, { useState } from 'react';

import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { Badge, Button, Field, IconButton, Input, Modal, Notice, cx } from '@/components/ui/primitives';
import type { ProjectEnvironment } from '@/types/api';

import { blankRow, variableRows, type Row } from '../draft';
import RowEditor from '../RowEditor';
import { reasonText } from './NameDialog';

/**
 * Create, edit, and delete environments and their {{variable}} values.
 *
 * The list sits on the left and the chosen environment's variables on the
 * right; the active environment is marked. Deleting asks first.
 *
 * @param props - Open state, environments, and save/delete handlers that throw on failure.
 * @returns Dialog element, or nothing while closed.
 */
export default function EnvironmentsDialog({
  open,
  onClose,
  environments,
  onSave,
  onDelete,
}: {
  open: boolean;
  onClose: () => void;
  environments: ProjectEnvironment[];
  onSave: (env: ProjectEnvironment | null, name: string, variables: Row[]) => Promise<void>;
  onDelete: (env: ProjectEnvironment) => Promise<void>;
}) {
  const [editing, setEditing] = useState<ProjectEnvironment | null>(null);
  const [name, setName] = useState('');
  const [rows, setRows] = useState<Row[]>([blankRow()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ProjectEnvironment | null>(null);

  /** Load one environment into the form, or clear it for a new one. */
  const edit = (env: ProjectEnvironment | null) => {
    setEditing(env);
    setName(env?.name || '');
    setRows(env ? variableRows(env.variables) : [blankRow()]);
    setError(null);
  };

  /** Save the form as a new or updated environment. */
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(editing, name.trim(), rows.filter((row) => row.key.trim()));
      if (!editing) edit(null);
    } catch (reason) {
      setError(reasonText(reason));
    } finally {
      setBusy(false);
    }
  };

  /** Close and forget the form. */
  const close = () => {
    edit(null);
    onClose();
  };

  return (
    <>
      <Modal
        open={open}
        title="Environments"
        description="Values for {{variables}}. The active environment overrides collection variables."
        wide
        onClose={() => { if (!busy && !deleting) close(); }}
        footer={<Button onClick={close}>Done</Button>}
      >
        <div className="grid gap-4 md:grid-cols-[13rem_minmax(0,1fr)]">
          <div className="flex flex-col gap-1 md:border-r md:border-line-soft md:pr-3">
            <Button small icon="plus" className="justify-start" onClick={() => edit(null)}>New environment</Button>
            {environments.length === 0 ? (
              <p className="px-1 py-2 text-caption text-text-mute">No environments yet.</p>
            ) : environments.map((env) => (
              <div
                key={env.id}
                className={cx(
                  'flex items-center gap-1 rounded-md pl-2 text-body-sm',
                  editing?.id === env.id ? 'bg-accent-soft' : 'hover:bg-hover',
                )}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate py-1.5 text-left font-medium text-text"
                  onClick={() => edit(env)}
                >
                  {env.name}
                </button>
                {env.is_active ? <Badge tone="accent">Active</Badge> : null}
                <IconButton icon="trash" label={'Delete ' + env.name} className="!h-7 !w-7" onClick={() => setDeleting(env)} />
              </div>
            ))}
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <Field label={editing ? 'Name' : 'New environment name'}>
              <Input value={name} placeholder="e.g. Staging" onChange={(event) => setName(event.target.value)} />
            </Field>
            <RowEditor rows={rows} onChange={setRows} keyPlaceholder="Variable name" valuePlaceholder="Value" />
            {error ? <Notice tone="bad" inline>{error}</Notice> : null}
            <div className="flex justify-end">
              <Button tone="primary" small loading={busy} disabled={busy || !name.trim()} onClick={() => void save()}>
                {editing ? 'Save environment' : 'Create environment'}
              </Button>
            </div>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete environment"
        subject={deleting?.name || ''}
        removes={['The environment and its variable values']}
        keeps={['Collections, requests, and collection variables']}
        confirmLabel="Delete environment"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          await onDelete(deleting);
          if (editing?.id === deleting.id) edit(null);
          setDeleting(null);
        }}
      />
    </>
  );
}
