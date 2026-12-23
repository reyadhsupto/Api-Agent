'use client';

import React, { useState } from 'react';

import Popover from '@/components/api-workspace/Popover';
import Icon from '@/components/ui/Icon';
import { IconButton, Segmented, cx } from '@/components/ui/primitives';
import { relativeTime } from '@/lib/format';
import { DOC_KINDS, type ReleaseDocKind, type ReleaseDocument } from '@/lib/releaseDocs';

/**
 * List saved release drafts in a popover: open one, or delete it.
 *
 * @param props - Saved drafts, the open document, and handlers.
 * @returns Drafts button with its popover.
 */
export default function DraftsMenu({
  drafts,
  kind,
  openIds,
  onOpen,
  onDelete,
}: {
  drafts: ReleaseDocument[];
  kind: ReleaseDocKind;
  /** Draft IDs open in any document tab. */
  openIds: string[];
  onOpen: (draft: ReleaseDocument) => void;
  onDelete: (draft: ReleaseDocument) => void;
}) {
  const [scope, setScope] = useState<'kind' | 'all'>('kind');
  const kindOf = (draft: ReleaseDocument) => (draft.kind || 'release_mail') as ReleaseDocKind;
  const shown = scope === 'all' ? drafts : drafts.filter((draft) => kindOf(draft) === kind);
  const meta = DOC_KINDS.find((item) => item.id === kind) ?? DOC_KINDS[0];

  return (
    <Popover
      label="Saved drafts"
      role="dialog"
      width="w-[26rem]"
      trigger={(props) => (
        <button
          type="button"
          {...props}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-caption font-semibold text-text-dim hover:bg-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <Icon name="file" size={13} />
          Drafts
          <span className="rounded-pill bg-chip-fill px-1.5 font-mono text-micro text-text">{drafts.length}</span>
          <Icon name="chevronDown" size={12} />
        </button>
      )}
    >
      {(close) => (
        <div className="flex flex-col">
          <div className="flex items-center gap-2 border-b border-line-soft px-1.5 pb-1.5 pt-0.5">
            <Segmented
              label="Which drafts"
              value={scope}
              onChange={(value) => setScope(value as 'kind' | 'all')}
              items={[{ id: 'kind', label: meta.label, count: drafts.filter((draft) => kindOf(draft) === kind).length }, { id: 'all', label: 'All', count: drafts.length }]}
            />
          </div>
          {shown.length ? (
            <ul className="flex flex-col py-1">
              {shown.map((draft) => {
                const isOpen = Boolean(draft.id && openIds.includes(draft.id));
                const draftKind = DOC_KINDS.find((item) => item.id === kindOf(draft));
                return (
                  <li key={draft.id} className={cx('group flex items-start gap-1 rounded-md', isOpen && 'bg-active')}>
                    <button
                      type="button"
                      onClick={() => { close(); onOpen(draft); }}
                      className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                    >
                      <span className="flex items-center gap-1.5 text-caption font-semibold text-text">
                        <span className="min-w-0 truncate">{draft.release_name || draft.project_name || 'Untitled release'}</span>
                        {isOpen ? <span className="shrink-0 font-normal text-accent">open</span> : null}
                        <span className="ml-auto shrink-0 font-normal text-text-mute" title={draft.updated_at ? new Date(draft.updated_at).toLocaleString() : undefined}>{relativeTime(draft.updated_at)}</span>
                      </span>
                      <span className="block truncate text-micro text-text-mute">
                        {scope === 'all' ? `${draftKind?.label || 'Document'} · ` : ''}
                        {draft.kind === 'signoff_mail' && draft.signoff_purpose ? (draft.signoff_purpose === 'confirm' ? 'Confirmation · ' : 'Request · ') : ''}
                        {draft.content.split('\n').find((line) => line.trim()) || 'Empty draft'}
                      </span>
                    </button>
                    <IconButton
                      icon="trash"
                      label={'Delete draft ' + (draft.release_name || draft.project_name || '')}
                      className="mt-1 !h-7 !w-7 opacity-0 hover:text-bad group-hover:opacity-100 focus-visible:opacity-100"
                      onClick={() => { close(); onDelete(draft); }}
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-2.5 py-4 text-center text-caption text-text-mute">
              No saved {scope === 'all' ? 'drafts' : meta.noun + ' drafts'} yet. Saved drafts keep the details they were written from.
            </p>
          )}
        </div>
      )}
    </Popover>
  );
}
