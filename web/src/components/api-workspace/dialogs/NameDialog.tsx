'use client';

import React, { useEffect, useState } from 'react';

import { Button, Field, Input, Modal, Notice } from '@/components/ui/primitives';

/** Turn a thrown value into a sentence for the dialog. */
export function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : 'The request failed.';
}

/**
 * Ask for one name: a new or renamed collection or folder, or a response example.
 *
 * Enter submits. A failure keeps the dialog open with the error inside it.
 *
 * @param props - Copy, initial value, and the submit handler, which throws on failure.
 * @returns Dialog element, or nothing while closed.
 */
export default function NameDialog({
  open,
  title,
  description,
  label,
  placeholder,
  initialName = '',
  confirmLabel,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  description?: string;
  label: string;
  placeholder?: string;
  initialName?: string;
  confirmLabel: string;
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setBusy(false);
    setError(null);
  }, [open, initialName]);

  /** Submit the trimmed name. */
  const submit = async () => {
    const value = name.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
    } catch (reason) {
      setError(reasonText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={title}
      description={description}
      onClose={() => { if (!busy) onClose(); }}
      footer={(
        <>
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button tone="primary" loading={busy} disabled={busy || !name.trim()} onClick={() => void submit()}>
            {confirmLabel}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <Field label={label}>
          <Input
            autoFocus
            value={name}
            aria-label={label}
            placeholder={placeholder}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void submit();
              }
            }}
          />
        </Field>
        {error ? <Notice tone="bad" inline>{error}</Notice> : null}
      </div>
    </Modal>
  );
}
