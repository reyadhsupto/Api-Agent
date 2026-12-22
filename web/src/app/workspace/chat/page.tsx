'use client';

import React, { useEffect, useRef, useState } from 'react';

import ChatComposer from '@/components/chat/ChatComposer';
import MessageBubble, { formatDay } from '@/components/chat/MessageBubble';
import ThreadRail, { focusThreadSearch } from '@/components/chat/ThreadRail';
import MasterDetail from '@/components/collections/MasterDetail';
import KnowledgeHubPanel from '@/components/hub/KnowledgeHubPanel';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Icon from '@/components/ui/Icon';
import { Badge, Button, EmptyState, Input, Menu, Segmented, Skeleton, cx } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { api, LLM_TIMEOUT_MS } from '@/lib/api';
import type { ChatMessage, ChatThread } from '@/types/api';

/** Prompts offered in an empty thread; picking one fills the composer. */
const STARTERS = [
  'Summarize the API endpoints in this project',
  'Which requirements have no test coverage?',
  'What changed in the latest test case revision?',
  'Suggest test ideas for the riskiest endpoint',
];

/** Match the conversation's layout while a thread loads. */
function ChatHistorySkeleton() {
  return (
    <div className="flex flex-col gap-5" role="status" aria-label="Loading conversation" aria-live="polite">
      <span className="sr-only">Loading conversation messages</span>
      <div className="flex justify-end"><Skeleton className="h-10 w-1/2 rounded-2xl" /></div>
      <div className="flex gap-2.5">
        <Skeleton className="h-6 w-6 shrink-0" />
        <div className="flex-1 space-y-2"><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-5/6" /><Skeleton className="h-3 w-2/3" /></div>
      </div>
      <div className="flex justify-end"><Skeleton className="h-10 w-2/5 rounded-2xl" /></div>
      <div className="flex gap-2.5">
        <Skeleton className="h-6 w-6 shrink-0" />
        <div className="flex-1 space-y-2"><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-3/4" /></div>
      </div>
    </div>
  );
}

/** Show that the assistant is working, with the seconds elapsed. */
function ThinkingRow({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  return (
    <div className="flex gap-2.5" role="status" aria-live="polite">
      <span aria-hidden="true" className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
        <Icon name="chat" size={13} />
      </span>
      <div className="flex items-center gap-2 py-1 text-body-sm text-text-dim">
        <span aria-hidden="true" className="inline-flex gap-1">
          {[0, 1, 2].map((dot) => (
            <span key={dot} className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent" style={{ animationDelay: `${dot * 140}ms` }} />
          ))}
        </span>
        Reading the project context{seconds >= 3 ? ` · ${seconds}s` : ''}
      </div>
    </div>
  );
}

/**
 * Render Project Chat: a thread rail beside a centred conversation, with the
 * Knowledge Hub as a second view under the same header.
 *
 * @returns Chat page element.
 */
export default function ChatPage() {
  const { project, isLoading, isLoadingProject } = useProject();
  const projectId = project?.id || '';

  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [thread, setThread] = useState<ChatThread | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(true);
  const [sending, setSending] = useState(false);
  const [sendStartedAt, setSendStartedAt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [view, setView] = useState<'conversation' | 'briefs'>('conversation');
  const [pendingDelete, setPendingDelete] = useState<ChatThread | null>(null);
  const [pendingMessage, setPendingMessage] = useState<ChatMessage | null>(null);
  const [showLatestButton, setShowLatestButton] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const transcriptRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const nearBottomRef = useRef(true);
  const focusComposerRef = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);

  // A Hub draft can send the user through sign-in and back to this page.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('resumeHubDraft') !== '1') return;
    setView('briefs');
    window.history.replaceState({}, '', '/workspace/chat');
  }, []);

  /** Switch transcripts immediately and show the loading skeleton for the target. */
  function selectThread(id: string | null): void {
    setThread(null);
    setPendingMessage(null);
    setFailure(null);
    nearBottomRef.current = true;
    setShowLatestButton(false);
    setOpening(Boolean(id));
    setActiveId(id);
    setRailOpen(false);
    setTitleEditing(false);
  }

  // Load the rail whenever the project changes.
  useEffect(() => {
    if (!projectId) {
      setThreads([]);
      setThread(null);
      setPendingMessage(null);
      setActiveId(null);
      setOpening(false);
      return undefined;
    }
    let live = true;
    setLoading(true);
    setThread(null);
    setPendingMessage(null);
    setActiveId(null);
    setOpening(true);
    api
      .get<ChatThread[]>('/api/v1/projects/' + projectId + '/chat/threads?include_archived=true')
      .then(
        (rows) => {
          if (!live) return;
          setThreads(rows);
          const nextId = rows.find((row) => !row.archived)?.id ?? null;
          setOpening(Boolean(nextId));
          setActiveId(nextId);
        },
        (caught: unknown) => {
          if (!live) return;
          setOpening(false);
          showToast(caught instanceof Error ? caught.message : 'Could not load threads', 'error');
        },
      )
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [projectId]);

  // Load the transcript of the selected thread.
  useEffect(() => {
    if (!projectId || !activeId) {
      setThread(null);
      setOpening(false);
      return undefined;
    }
    let live = true;
    setOpening(true);
    api
      .get<ChatThread>('/api/v1/projects/' + projectId + '/chat/threads/' + activeId)
      .then(
        (data) => {
          if (live) setThread(data);
        },
        (caught: unknown) => {
          if (live) showToast(caught instanceof Error ? caught.message : 'Could not load the thread', 'error');
        },
      )
      .finally(() => {
        if (live) setOpening(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, activeId]);

  // A new chat puts the cursor in the composer once its thread has loaded.
  useEffect(() => {
    if (opening || !thread || !focusComposerRef.current) return;
    focusComposerRef.current = false;
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [opening, thread]);

  // Follow new messages only when the reader is already near the bottom.
  useEffect(() => {
    if (nearBottomRef.current) endRef.current?.scrollIntoView({ block: 'end' });
  }, [thread?.messages?.length, pendingMessage?.id, sending]);

  /** Keep the latest-message shortcut visible only when the reader is away from the end. */
  function updateTranscriptPosition(): void {
    const element = transcriptRef.current;
    if (!element) return;
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 120;
    nearBottomRef.current = nearBottom;
    setShowLatestButton(!nearBottom);
  }

  /** Return to the newest conversation message. */
  function scrollToLatest(): void {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    nearBottomRef.current = true;
    setShowLatestButton(false);
  }

  /** Create a thread, select it, and put the cursor in the composer. */
  async function createThread(): Promise<void> {
    if (!projectId) return;
    try {
      const created = await api.post<ChatThread>('/api/v1/projects/' + projectId + '/chat/threads', { title: 'New project chat' });
      setThreads((current) => [created, ...current]);
      focusComposerRef.current = true;
      selectThread(created.id);
      setView('conversation');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not create the thread', 'error');
    }
  }

  /**
   * Rename a thread in the rail and in the header.
   *
   * @param id - Thread to rename.
   * @param title - New title.
   */
  async function renameThread(id: string, title: string): Promise<void> {
    try {
      await api.put('/api/v1/projects/' + projectId + '/chat/threads/' + id, { title });
      setThreads((current) => current.map((row) => (row.id === id ? { ...row, title } : row)));
      setThread((current) => (current && current.id === id ? { ...current, title } : current));
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not rename the thread', 'error');
    }
  }

  /**
   * Archive or restore a thread.
   *
   * @param row - Thread whose archive state should flip.
   */
  async function archiveThread(row: ChatThread): Promise<void> {
    const archived = !row.archived;
    try {
      await api.put('/api/v1/projects/' + projectId + '/chat/threads/' + row.id, { archived });
      setThreads((current) => current.map((entry) => (entry.id === row.id ? { ...entry, archived } : entry)));
      setThread((current) => (current && current.id === row.id ? { ...current, archived } : current));
      showToast(archived ? 'Thread archived. Find it under Archived.' : 'Thread restored.', 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not change the archive state', 'error');
    }
  }

  /** Send the draft and adopt the thread the server returns; keep the draft on failure. */
  async function send(): Promise<void> {
    const body = draft.trim();
    if (!body || !activeId || sending || thread?.archived) return;
    setSending(true);
    setSendStartedAt(Date.now());
    setFailure(null);
    setDraft('');
    nearBottomRef.current = true;
    setPendingMessage({
      id: 'pending-' + String(Date.now()),
      role: 'user',
      content: body,
      ordinal: (thread?.messages?.length || 0) + 1,
      created_at: new Date().toISOString(),
    });
    try {
      const result = await api.post<{ thread: ChatThread }>(
        '/api/v1/projects/' + projectId + '/chat/threads/' + activeId + '/messages',
        { content: body },
        { timeoutMs: LLM_TIMEOUT_MS },
      );
      setPendingMessage(null);
      setThread(result.thread);
      setThreads((current) => current.map((row) => (
        row.id === result.thread.id ? { ...row, title: result.thread.title, updated_at: result.thread.updated_at } : row
      )));
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : 'The assistant could not answer.');
      setPendingMessage(null);
      setDraft(body);
    } finally {
      setSending(false);
    }
  }

  /** Delete the thread awaiting confirmation; a failure shows in the dialog. */
  async function confirmDelete(): Promise<void> {
    if (!pendingDelete) return;
    await api.delete('/api/v1/projects/' + projectId + '/chat/threads/' + pendingDelete.id);
    const remaining = threads.filter((row) => row.id !== pendingDelete.id);
    setThreads(remaining);
    if (activeId === pendingDelete.id) selectThread(remaining.find((row) => !row.archived)?.id ?? null);
    setPendingDelete(null);
    showToast('Thread deleted.', 'success');
  }

  const createRef = useRef(createThread);
  useEffect(() => {
    createRef.current = createThread;
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (event.altKey && event.code === 'KeyN') {
        event.preventDefault();
        void createRef.current();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.key === '/') {
        event.preventDefault();
        setView('conversation');
        requestAnimationFrame(focusThreadSearch);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const currentThread = thread?.id === activeId ? thread : null;
  const selectedThread = threads.find((row) => row.id === activeId) ?? null;
  const shownThread = currentThread || selectedThread;
  const openingThread = Boolean(isLoading || isLoadingProject || !projectId || opening);
  const messages = currentThread?.messages ?? [];
  const rows = [...messages, ...(pendingMessage ? [pendingMessage] : [])];

  if (!project && !isLoading && !isLoadingProject) {
    return (
      <PageShell>
        <PageHeader title="Project Chat" description="Discuss product behavior and review project knowledge." />
        <EmptyState title="No project selected" body="Select a project in the sidebar to open its chats." />
      </PageShell>
    );
  }

  /** Save or cancel the header title edit. */
  const finishTitle = (save: boolean) => {
    const title = titleDraft.trim();
    if (save && shownThread && title && title !== shownThread.title) void renameThread(shownThread.id, title);
    setTitleEditing(false);
  };

  const threadMenu = shownThread ? (
    <Menu
      label="Thread actions"
      items={[
        { label: 'Rename', icon: 'edit', onSelect: () => { setTitleDraft(shownThread.title); setTitleEditing(true); } },
        { label: shownThread.archived ? 'Restore' : 'Archive', icon: 'download', onSelect: () => void archiveThread(shownThread) },
        { label: 'Delete…', icon: 'trash', danger: true, onSelect: () => setPendingDelete(shownThread) },
      ]}
    />
  ) : null;

  const transcript = !loading && !threads.length && !activeId ? (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <div className="w-full max-w-lg">
        <EmptyState
          icon="chat"
          title="Start a project chat"
          body="Ask about requirements, endpoints, coverage gaps, or test ideas. Answers use this project's saved requests and approved Knowledge Hub pages, and show what they used."
          action={<Button tone="primary" icon="plus" onClick={() => void createThread()}>New chat</Button>}
        />
      </div>
    </div>
  ) : (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div ref={transcriptRef} onScroll={updateTranscriptPosition} className="aa-scroll absolute inset-0 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-5">
            {openingThread ? <ChatHistorySkeleton /> : null}
            {!openingThread && !activeId ? (
              <p className="py-10 text-center text-body-sm text-text-mute">Choose a thread, or start a new chat.</p>
            ) : null}
            {!openingThread && currentThread && !rows.length && currentThread.archived ? (
              <p className="py-10 text-center text-body-sm text-text-mute">This archived thread has no messages.</p>
            ) : null}
            {!openingThread && currentThread && !rows.length && !currentThread.archived ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <span aria-hidden="true" className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
                  <Icon name="chat" size={20} />
                </span>
                <div>
                  <p className="text-body font-semibold text-text">Ask about this project</p>
                  <p className="mx-auto mt-1 max-w-md text-body-sm text-text-dim">
                    Answers draw on the saved requests and approved Knowledge Hub pages, and list the sources they used.
                  </p>
                </div>
                <div className="grid w-full max-w-xl gap-2 sm:grid-cols-2">
                  {STARTERS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => { setDraft(prompt); requestAnimationFrame(() => composerRef.current?.focus()); }}
                      className="rounded-lg border border-line bg-panel px-3 py-2 text-left text-caption text-text-dim transition-colors hover:border-line-accent hover:bg-accent-soft hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {!openingThread ? rows.map((message, index) => {
              const day = formatDay(String(message.created_at || ''));
              const previous = index > 0 ? formatDay(String(rows[index - 1].created_at || '')) : '';
              return (
                <React.Fragment key={String(message.id || index)}>
                  {day && day !== previous ? (
                    <div className="flex items-center gap-3 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">
                      <span className="h-px flex-1 bg-line-soft" />
                      {day}
                      <span className="h-px flex-1 bg-line-soft" />
                    </div>
                  ) : null}
                  <MessageBubble message={message} pending={message.id === pendingMessage?.id} />
                </React.Fragment>
              );
            }) : null}
            {sending && !openingThread ? <ThinkingRow startedAt={sendStartedAt} /> : null}
            <div ref={endRef} />
          </div>
        </div>
        {showLatestButton && !openingThread ? (
          <button
            type="button"
            onClick={scrollToLatest}
            aria-label="Go to latest message"
            title="Go to latest message"
            className="absolute bottom-3 left-1/2 z-10 inline-flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-pill border border-line-strong bg-elevated px-3 text-caption font-semibold text-text shadow-2 transition hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
          >
            <Icon name="arrowDown" size={13} />
            Latest
          </button>
        ) : null}
      </div>

      <div className="shrink-0 bg-canvas">
        <div className="mx-auto w-full max-w-3xl px-4 pb-2 pt-1">
          {failure ? (
            <div role="alert" className="mb-2 flex items-center gap-2 rounded-lg border border-bad/40 bg-bad-soft px-3 py-1.5 text-caption text-text">
              <Icon name="alert" size={13} className="shrink-0 text-bad" />
              <span className="min-w-0 flex-1">No reply: {failure} Your message is back in the box.</span>
              <Button small onClick={() => void send()} disabled={!draft.trim() || sending}>Retry</Button>
              <button type="button" aria-label="Dismiss" className="text-text-mute hover:text-text" onClick={() => setFailure(null)}>
                <Icon name="close" size={13} />
              </button>
            </div>
          ) : null}
          <ChatComposer
            value={draft}
            onChange={setDraft}
            onSend={() => void send()}
            busy={sending}
            archived={Boolean(currentThread?.archived)}
            onRestore={currentThread ? () => void archiveThread(currentThread) : undefined}
            disabled={!activeId || openingThread}
            disabledReason={!activeId ? 'Create or select a thread first' : openingThread ? 'Loading this conversation…' : undefined}
            inputRef={composerRef}
          />
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
        <h1 className="shrink-0 text-body font-bold text-text">Project Chat</h1>
        <Segmented
          label="Chat view"
          value={view}
          onChange={(value) => setView(value as 'conversation' | 'briefs')}
          items={[{ id: 'conversation', label: 'Conversation' }, { id: 'briefs', label: 'Knowledge Hub' }]}
        />
        {view === 'conversation' && shownThread ? (
          <div className="ml-auto flex min-w-0 items-center gap-1.5">
            {titleEditing ? (
              <Input
                autoFocus
                value={titleDraft}
                aria-label="Thread title"
                className="!h-8 w-72 max-w-full text-caption"
                onChange={(event) => setTitleDraft(event.target.value)}
                onBlur={() => finishTitle(true)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.preventDefault(); finishTitle(true); }
                  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finishTitle(false); }
                }}
              />
            ) : (
              <button
                type="button"
                title="Rename thread"
                onClick={() => { setTitleDraft(shownThread.title); setTitleEditing(true); }}
                className={cx(
                  'group inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-caption text-text-dim hover:bg-hover hover:text-text',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                )}
              >
                <span className="truncate font-semibold">{shownThread.title}</span>
                <Icon name="edit" size={12} className="shrink-0 opacity-0 group-hover:opacity-100" />
              </button>
            )}
            {shownThread.archived ? <Badge tone="warn">Archived</Badge> : null}
            {threadMenu}
          </div>
        ) : null}
      </div>

      {view === 'briefs' ? (
        <div className="aa-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <KnowledgeHubPanel projectId={projectId} threads={threads} />
        </div>
      ) : (
        <div className="min-h-0 flex-1">
          <MasterDetail
            storageKey="aa-chat-rail-width"
            listLabel="Threads"
            listOpen={railOpen}
            onListOpenChange={setRailOpen}
            currentLabel={shownThread?.title}
            list={(
              <ThreadRail
                threads={threads}
                activeId={activeId}
                loading={loading || isLoading || isLoadingProject || !projectId}
                renamingId={renamingId}
                onRenamingChange={setRenamingId}
                onSelect={selectThread}
                onCreate={() => void createThread()}
                onRename={(id, title) => void renameThread(id, title)}
                onArchive={(row) => void archiveThread(row)}
                onDelete={(row) => setPendingDelete(row)}
              />
            )}
            detail={transcript}
          />
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Delete thread"
        subject={pendingDelete?.title || ''}
        removes={['The whole conversation and its message history.']}
        keeps={['Knowledge Hub pages and project data are not changed.', 'To keep the transcript out of the way instead, archive the thread.']}
        confirmLabel="Delete thread"
        onConfirm={confirmDelete}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}
