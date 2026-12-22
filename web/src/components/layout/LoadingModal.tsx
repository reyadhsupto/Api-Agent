'use client';

import React from 'react';

import { Button, Modal } from '@/components/ui/primitives';
import Icon from '@/components/ui/Icon';

/** Show progress for a long action while allowing the action to continue behind the page. */
export default function LoadingModal({
  open,
  title,
  description,
  onClose,
}: {
  open: boolean;
  title: string;
  description: string;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      title={title}
      description={description}
      onClose={onClose}
      footer={<Button onClick={onClose}>Continue in background</Button>}
    >
      <div className="flex items-center gap-3 rounded-lg border border-line-soft bg-panel-alt p-4" role="status" aria-live="polite">
        <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-accent border-r-transparent" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-body-sm font-semibold text-text">Working on your request</span>
          <span className="mt-0.5 block text-caption text-text-mute">You can close this window; progress stays visible on this page.</span>
        </span>
      </div>
    </Modal>
  );
}

/** Keep task progress reachable after the modal is dismissed. */
export function TaskProgressStatus({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="fixed bottom-4 right-4 z-40 inline-flex max-w-[min(24rem,calc(100vw-2rem))] items-center gap-2 rounded-full border border-line-strong bg-elevated px-3 py-2 text-left text-caption font-semibold text-text shadow-3 hover:border-line-accent"
      aria-label={label + '. Reopen progress'}
    >
      <span className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-accent border-r-transparent" aria-hidden="true" />
      <span className="truncate">{label}</span>
      <Icon name="external" size={12} className="shrink-0 text-text-mute" />
    </button>
  );
}
