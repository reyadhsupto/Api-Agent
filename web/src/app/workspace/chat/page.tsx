'use client';

import React, { useEffect, useRef, useState } from 'react';

import ChatComposer from '@/components/chat/ChatComposer';
import KnowledgeHubPanel from '@/components/hub/KnowledgeHubPanel';
import MessageBubble, { formatDay } from '@/components/chat/MessageBubble';
import ThreadRail from '@/components/chat/ThreadRail';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import LoadingModal, { TaskProgressStatus } from '@/components/layout/LoadingModal';
import { Badge, Button, Card, EmptyState, Modal, Notice, Skeleton, cx } from '@/components/ui/primitives';
import Icon from '@/components/ui/Icon';
import { useProject } from '@/context/ProjectContext';
import { api, LLM_TIMEOUT_MS } from '@/lib/api';
import type { ChatMessage, ChatThread } from '@/types/api';

/** Match the conversation's alternating message layout while a thread loads. */
function ChatHistorySkeleton() {
  const bubbles = [
    { align: 'justify-start', width: 'w-[72%]', lines: ['w-1/4', 'w-full', 'w-4/5'] },
    { align: 'justify-end', width: 'w-[58%]', lines: ['w-1/3', 'w-full'] },
    { align: 'justify-start', width: 'w-[66%]', lines: ['w-1/4', 'w-full', 'w-5/6', 'w-2/3'] },
    { align: 'justify-end', width: 'w-[48%]', lines: ['w-1/3', 'w-full', 'w-3/4'] },
  ];

  return (
    <div className="space-y-5 py-3" role="status" aria-label="Loading conversation" aria-live="polite">
      <span className="sr-only">Loading conversation messages</span>
      {bubbles.map((bubble, index) => (
        <div key={index} className={cx('flex', bubble.align)}>
          <div className={cx('space-y-3 rounded-xl border border-line-soft bg-panel-alt/60 px-4 py-3', bubble.width)}>
            <Skeleton className="h-2.5 w-14" />
            <div className="space-y-2">
              {bubble.lines.map((width, line) => <Skeleton key={line} className={cx('h-3', width)} />)}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Render the project chat surface.
 *
 * The layout is three flex children in a fixed height column: a scrolling rail,
 * a scrolling transcript, and a composer that never scrolls. The composer is
 * visible at any message count without `sticky` and without the transcript
 * owning the page scroll.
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
  const [progressVisible, setProgressVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [view, setView] = useState<'conversation' | 'briefs'>('conversation');
  const [pendingDelete, setPendingDelete] = useState<ChatThread | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pendingMessage, setPendingMessage] = useState<ChatMessage | null>(null);
  const [showLatestButton, setShowLatestButton] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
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
    nearBottomRef.current = true;
    setShowLatestButton(false);
    setOpening(Boolean(id));
    setActiveId(id);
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
    setError(null);
    api
      .get<ChatThread[]>('/api/v1/projects/' + projectId + '/chat/threads?include_archived=true')
      .then(
        (rows) => {
          if (!live) return;
          setThreads(rows);
          const nextId = rows.find((row) => !row.archived)?.id ?? rows[0]?.id ?? null;
          setThread(null);
          setOpening(Boolean(nextId));
          setActiveId(nextId);
        },
        (caught: unknown) => {
          if (live) {
            setOpening(false);
            setError(caught instanceof Error ? caught.message : 'Could not load threads');
          }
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
          if (live) {
            setError(caught instanceof Error ? caught.message : 'Could not load the thread');
          }
        },
      )
      .finally(() => {
        if (live) setOpening(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, activeId]);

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

  /**
   * Create a thread and select it.
   */
  async function createThread(): Promise<void> {
    setError(null);
    try {
      const created = await api.post<ChatThread>(
        '/api/v1/projects/' + projectId + '/chat/threads',
        { title: 'New project chat' },
      );
      setThreads((current) => [created, ...current]);
      selectThread(created.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the thread');
    }
  }

  /**
   * Rename a thread in the rail and in the open header.
   *
   * @param id - Thread to rename.
   * @param title - New title.
   */
  async function renameThread(id: string, title: string): Promise<void> {
    setError(null);
    try {
      await api.put('/api/v1/projects/' + projectId + '/chat/threads/' + id, { title });
      setThreads((current) => current.map((row) => (row.id === id ? { ...row, title } : row)));
      setThread((current) => (current && current.id === id ? { ...current, title } : current));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not rename the thread');
    }
  }

  /**
   * Archive or restore a thread.
   *
   * @param row - Thread whose archive state should flip.
   */
  async function archiveThread(row: ChatThread): Promise<void> {
    const archived = !row.archived;
    setError(null);
    try {
      await api.put('/api/v1/projects/' + projectId + '/chat/threads/' + row.id, { archived });
      setThreads((current) => current.map((entry) => (
        entry.id === row.id ? { ...entry, archived } : entry
      )));
      setThread((current) => (
        current && current.id === row.id ? { ...current, archived } : current
      ));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change the archive state');
    }
  }

  /**
   * Send the draft and adopt the thread the server returns.
   */
  async function send(): Promise<void> {
    const body = draft.trim();
    if (!body || !activeId || sending || thread?.archived) return;
    setSending(true);
    setProgressVisible(true);
    setError(null);
    setDraft('');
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
        row.id === result.thread.id
          ? { ...row, title: result.thread.title, updated_at: result.thread.updated_at }
          : row
      )));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The assistant could not answer');
      setPendingMessage(null);
      setDraft(body);
    } finally {
      setSending(false);
      setProgressVisible(false);
    }
  }

  /**
   * Delete a thread after the confirmation dialog accepts it.
   */
  async function confirmDelete(): Promise<void> {
    if (!pendingDelete) return;
    setDeleting(true);
    setError(null);
    try {
      await api.delete(
        '/api/v1/projects/' + projectId + '/chat/threads/' + pendingDelete.id,
      );
      const remaining = threads.filter((row) => row.id !== pendingDelete.id);
      setThreads(remaining);
      if (activeId === pendingDelete.id) {
        selectThread(remaining.find((row) => !row.archived)?.id ?? remaining[0]?.id ?? null);
      }
      setPendingDelete(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete the thread');
    } finally {
      setDeleting(false);
    }
  }

  const currentThread = thread?.id === activeId ? thread : null;
  const selectedThread = threads.find((row) => row.id === activeId) ?? null;
  const openingThread = Boolean(isLoading || isLoadingProject || !projectId || opening);
  const messages = currentThread?.messages ?? [];
  const visibleMessageCount = messages.length + (pendingMessage ? 1 : 0);

  if (!project && !isLoading && !isLoadingProject) {
    return (
      <PageShell>
        <PageHeader title="Project Chat" description="Discuss product behavior and review project knowledge." />
        <EmptyState title="No project selected" body="Select a project in the sidebar to open its chats." />
      </PageShell>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <div className="flex overflow-hidden rounded border border-line">
          {(['conversation', 'briefs'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={view === option}
              onClick={() => setView(option)}
              className={cx(
                'px-2.5 py-1 text-[10.5px] font-semibold',
                view === option
                  ? 'bg-accent-soft text-accent'
                  : 'bg-panel text-text-dim hover:bg-hover',
              )}
            >
              {option === 'conversation' ? 'Conversation' : 'Knowledge Hub'}
            </button>
          ))}
        </div>
        {view === 'conversation' && (currentThread || selectedThread) ? (
          <span className="truncate text-[10.5px] text-text-mute">{currentThread?.title || selectedThread?.title}</span>
        ) : null}
      </div>

      {view === 'briefs' ? (
        <div className="aa-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <KnowledgeHubPanel projectId={projectId} threads={threads} />
        </div>
      ) : (
    <div className="flex min-h-0 flex-1">
      <ThreadRail
        threads={threads}
        activeId={activeId}
        loading={loading || isLoading || isLoadingProject || !projectId}
        onSelect={selectThread}
        onCreate={() => void createThread()}
        onRename={(id, title) => void renameThread(id, title)}
        onArchive={(row) => void archiveThread(row)}
        onDelete={(row) => setPendingDelete(row)}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="shrink-0 px-4 pt-4">
          <PageHeader
            title={currentThread?.title || selectedThread?.title || 'New conversation'}
            description="Responses show which endpoints and approved knowledge informed them."
            actions={
              <>
                <Badge tone="neutral">{String(visibleMessageCount) + ' messages'}</Badge>
                {currentThread?.archived ? <Badge tone="warn">archived</Badge> : null}
              </>
            }
          />
          {error ? <div className="pb-2"><Notice tone="bad">{error}</Notice></div> : null}
        </div>

        <div className="relative min-h-0 flex-1">
        <div ref={transcriptRef} onScroll={updateTranscriptPosition} className="aa-scroll absolute inset-0 overflow-y-auto px-4 py-2">
          {openingThread ? <ChatHistorySkeleton /> : null}
          {!openingThread && currentThread && messages.length === 0 ? (
            <Card tone="quiet" className="p-4">
              <p className="text-[12px] text-text-dim">
                No messages yet. Ask about a requirement, an endpoint, or a gap in the Hub.
              </p>
            </Card>
          ) : null}
          <div className="flex flex-col gap-2">
            {!openingThread ? [...messages, ...(pendingMessage ? [pendingMessage] : [])].map((message, index, rows) => {
              const stamp = typeof rows[index ?? 0].created_at === 'string'
                ? String(rows[index ?? 0].created_at)
                : '';
              const day = formatDay(stamp);
              const previous = index > 0
                ? formatDay(String(rows[index - 1].created_at || ''))
                : '';
              return (
                <React.Fragment key={String(message.id || index)}>
                  {day && day !== previous ? (
                    <div className="my-2 text-center text-[9.5px] font-semibold uppercase tracking-[0.07em] text-text-mute">
                      {day}
                    </div>
                  ) : null}
                  <MessageBubble message={message} pending={message.id === pendingMessage?.id} />
                </React.Fragment>
              );
            }) : null}
            {sending ? (
              <div className="mr-auto max-w-[75%] rounded-lg border border-line bg-panel-alt px-3 py-2 text-[11.5px] text-text-dim" role="status" aria-live="polite">
                <div className="flex items-center gap-2">
                  <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-accent border-r-transparent" aria-hidden="true" />
                  <span>Working through the project context</span>
                  <span aria-hidden="true" className="inline-flex gap-0.5">
                    {[0, 1, 2].map((dot) => (
                      <span key={dot} className="animate-bounce font-bold text-accent" style={{ animationDelay: `${dot * 120}ms` }}>·</span>
                    ))}
                  </span>
                </div>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-line">
                  <div className="h-full w-1/3 animate-pulse rounded-full bg-accent" />
                </div>
              </div>
            ) : null}
            <div ref={endRef} />
          </div>
        </div>
        {view === 'conversation' && showLatestButton && !openingThread ? (
          <button
            type="button"
            onClick={scrollToLatest}
            aria-label="Go to latest message"
            title="Go to latest message"
            className="absolute bottom-3 right-5 z-10 inline-flex h-9 w-9 items-center justify-center rounded-full border border-line-strong bg-elevated text-text shadow-2 transition hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Icon name="arrowDown" size={17} />
          </button>
        ) : null}
        </div>

        <ChatComposer
          value={draft}
          onChange={setDraft}
          onSend={() => void send()}
          busy={sending}
          archived={Boolean(thread?.archived)}
          disabled={!activeId || openingThread}
          disabledReason={!activeId ? 'Create or select a thread first.' : openingThread ? 'Loading this conversation…' : undefined}
        />
      </div>

      <Modal
        open={Boolean(pendingDelete)}
        title="Delete thread"
        description="This removes the transcript permanently. Archiving keeps it instead."
        onClose={() => setPendingDelete(null)}
        footer={
          <>
            <Button small onClick={() => setPendingDelete(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button small tone="danger" onClick={() => void confirmDelete()} disabled={deleting}>
              {deleting ? 'Deleting' : 'Delete thread'}
            </Button>
          </>
        }
      >
        <p className="text-[12px] text-text-dim">
          {pendingDelete ? pendingDelete.title : ''}
        </p>
      </Modal>
      <LoadingModal
        open={sending && progressVisible}
        title="Preparing a project chat response"
        description="The assistant is using this thread and the selected project context."
        onClose={() => setProgressVisible(false)}
      />
      {sending && !progressVisible ? (
        <TaskProgressStatus label="Project chat is still working" onClick={() => setProgressVisible(true)} />
      ) : null}
    </div>
      )}
    </div>
  );
}
