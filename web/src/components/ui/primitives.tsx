'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';

import Icon, { type IconName } from './Icon';
import { showToast } from './toast';

/** Join class names, dropping falsy entries. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Render an animated placeholder while page data is loading. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={cx('aa-skel', className)} />;
}

/** Render a compact table-shaped loading placeholder. */
export function TableSkeleton({ rows = 4, columns = 4 }: { rows?: number; columns?: number }) {
  return (
    <div aria-label="Loading table" role="status" className="space-y-2">
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: columns }, (_, index) => <Skeleton key={`head-${index}`} className="h-3" />)}
      </div>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="grid gap-2 border-t border-line-soft pt-2" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }, (_, column) => (
            <Skeleton key={`${row}-${column}`} className={cx('h-7', column === 0 && 'w-4/5')} />
          ))}
        </div>
      ))}
      <span className="sr-only">Loading data</span>
    </div>
  );
}

/** Show a not-found state for missing or inaccessible workspace content. */
export function NotFoundState({ title = 'Page not found', body = 'This page may have moved, or you may not have access.' }: { title?: string; body?: string }) {
  return (
    <div className="aa-scene mx-auto flex min-h-[55vh] max-w-2xl flex-col items-center justify-center rounded-lg border border-line px-6 text-center">
      <p className="font-mono text-body-sm font-semibold text-text-mute">404</p>
      <h1 className="mt-2 text-xl font-bold tracking-tight text-text">{title}</h1>
      <p className="mt-2 text-body leading-relaxed text-text-dim">{body}</p>
      <Link href="/workspace" className="mt-5 inline-flex h-9 items-center rounded-md border border-line-strong bg-panel-alt px-3 text-body-sm font-semibold text-text transition-colors hover:border-line-accent hover:bg-hover">Go to workspace</Link>
    </div>
  );
}

const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

type Tone = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success' | 'dangerSolid';

const BUTTON_TONE: Record<Tone, string> = {
  primary: 'border border-accent-fill bg-accent-fill text-on-accent hover:border-accent-fill-hover hover:bg-accent-fill-hover active:bg-accent-fill-press',
  secondary: 'border border-line-strong bg-panel-alt text-text hover:border-line-accent hover:bg-hover',
  ghost: 'border border-transparent bg-transparent text-text-dim hover:bg-hover hover:text-text',
  danger: 'border border-bad/40 bg-bad-soft text-bad hover:bg-bad/20',
  success: 'border border-ok bg-ok text-on-status hover:bg-ok-strong',
  dangerSolid: 'border border-bad bg-bad text-on-status hover:bg-bad-strong',
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual weight. Defaults to secondary. */
  tone?: Tone;
  /** Compact height for toolbars. */
  small?: boolean;
  /** Optional leading glyph. */
  icon?: IconName;
  /** Show an animated indicator during a long-running action. */
  loading?: boolean;
}

/**
 * Render one workbench button.
 *
 * @param props - Tone, size, icon, and native button attributes.
 * @returns Button element.
 */
export function Button({ tone = 'secondary', small = false, icon, loading = false, className, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex select-none items-center justify-center gap-1.5 rounded-md font-semibold',
        'transition-colors duration-150',
        'disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45',
        small ? 'h-7 px-2.5 text-caption' : 'h-9 px-3.5 text-body-sm',
        BUTTON_TONE[tone],
        FOCUS,
        className,
      )}
      {...rest}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className={cx(
            'inline-block shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent',
            small ? 'h-3 w-3' : 'h-3.5 w-3.5',
          )}
        />
      ) : icon ? <Icon name={icon} size={small ? 13 : 15} /> : null}
      {children}
    </button>
  );
}

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Glyph to render. */
  icon: IconName;
  /** Accessible name; also used as the tooltip. */
  label: string;
  /** Visual weight. Defaults to ghost. */
  tone?: Tone;
}

/**
 * Render a square icon-only button with an accessible name.
 *
 * @param props - Glyph, label, tone, and native button attributes.
 * @returns Button element sized for dense rows.
 */
export function IconButton({ icon, label, tone = 'ghost', className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        BUTTON_TONE[tone],
        FOCUS,
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={15} />
    </button>
  );
}

const FIELD = cx(
  'w-full rounded-md border border-line-strong bg-panel-alt px-2.5 text-body-sm text-text',
  'placeholder:text-text-mute transition-colors hover:border-line-contrast',
  'focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25',
  'disabled:cursor-not-allowed disabled:opacity-50',
);

/** One labelled form control with optional hint text. */
export function Field({
  label,
  hint,
  tooltip,
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  tooltip?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-center gap-1 text-micro font-semibold uppercase tracking-eyebrow text-text-mute">
        {label}
        {tooltip ? <abbr title={tooltip} aria-label={tooltip} tabIndex={0} className="cursor-help no-underline text-accent">?</abbr> : null}
      </span>
      {children}
      {hint ? <span className="text-caption text-text-mute">{hint}</span> : null}
    </label>
  );
}

/** Native text input matching the workbench field style. */
export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const { className, ...rest } = props;
  return <input className={cx(FIELD, 'h-9', className)} {...rest} />;
}

/** Native textarea matching the workbench field style. */
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea(props, ref) {
    const { className, ...rest } = props;
    return <textarea ref={ref} className={cx(FIELD, 'resize-y py-2 leading-relaxed', className)} {...rest} />;
  },
);

/** Native select matching the workbench field style. */
export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const { className, ...rest } = props;
  return <select className={cx(FIELD, 'h-9 cursor-pointer pr-8', className)} {...rest} />;
}

/** Native checkbox with the accent colour. */
export function Checkbox(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const { className, ...rest } = props;
  return (
    <input
      type="checkbox"
      className={cx('h-4 w-4 shrink-0 cursor-pointer accent-accent', FOCUS, className)}
      {...rest}
    />
  );
}

const CARD_TONE = {
  plain: 'border-line bg-panel shadow-1',
  quiet: 'border-line-soft bg-panel-alt',
  inset: 'border-line-soft bg-canvas',
  raised: 'border-line-strong bg-elevated shadow-2',
};

/**
 * Surface recipe used by every card, row group, and dialog body.
 *
 * @param props - Surface tone, optional hover edge for clickable cards, and content.
 * @returns Card element.
 */
export function Card({
  tone = 'plain',
  interactive = false,
  className,
  children,
}: {
  tone?: keyof typeof CARD_TONE;
  /** Show a stronger edge on hover; use when the whole card is a link or button. */
  interactive?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cx(
        'rounded-lg border',
        CARD_TONE[tone],
        interactive && 'transition-colors duration-150 hover:border-line-strong hover:bg-hover',
        className,
      )}
    >
      {children}
    </div>
  );
}

export type BadgeTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'bad' | 'info';

const BADGE_TONE: Record<BadgeTone, string> = {
  neutral: 'border-chip-line bg-chip-fill',
  accent: 'border-line-accent bg-accent-soft',
  ok: 'border-ok/35 bg-ok-soft',
  warn: 'border-warn/35 bg-warn-soft',
  bad: 'border-bad/35 bg-bad-soft',
  info: 'border-info/35 bg-info-soft',
};

const DOT_TONE: Record<BadgeTone, string> = {
  neutral: 'bg-text-mute',
  accent: 'bg-accent',
  ok: 'bg-ok',
  warn: 'bg-warn',
  bad: 'bg-bad',
  info: 'bg-info',
};

/**
 * Render a compact status badge.
 *
 * Meaning is carried by the dot, the tinted fill, and the border, and the
 * label stays in the normal text colour, so contrast holds in both palettes.
 */
export function Badge({
  tone = 'neutral',
  dot = true,
  className,
  title,
  children,
}: {
  tone?: BadgeTone;
  dot?: boolean;
  className?: string;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      title={title}
      className={cx(
        'inline-flex items-center gap-1.5 rounded-pill border px-2 py-0.5',
        'text-micro font-semibold uppercase tracking-label text-text',
        BADGE_TONE[tone],
        className,
      )}
    >
      {dot ? <span className={cx('h-1.5 w-1.5 rounded-pill', DOT_TONE[tone])} /> : null}
      {children}
    </span>
  );
}

const METHOD_TONE: Record<string, string> = {
  GET: 'border-method-get/30 bg-method-get-fill text-method-get',
  POST: 'border-method-post/30 bg-method-post-fill text-method-post',
  PUT: 'border-method-put/30 bg-method-put-fill text-method-put',
  PATCH: 'border-method-patch/30 bg-method-patch-fill text-method-patch',
  DELETE: 'border-method-delete/30 bg-method-delete-fill text-method-delete',
};

/** Render one HTTP method pill in the method colour family. */
export function MethodBadge({ method, className }: { method?: string; className?: string }) {
  const value = String(method || 'GET').toUpperCase();
  return (
    <span
      className={cx(
        'inline-flex min-w-[3.2rem] justify-center rounded-sm border px-1.5 py-0.5',
        'font-mono text-micro font-bold uppercase tracking-label',
        METHOD_TONE[value] || 'border-line-strong bg-chip-fill text-text-dim',
        className,
      )}
    >
      {value}
    </span>
  );
}

/** Render an HTTP status pill; unknown codes stay neutral. */
export function StatusPill({ status, className }: { status?: number | null; className?: string }) {
  const code = Number(status);
  const known = Number.isFinite(code) && code > 0;
  const tone = !known ? 'neutral'
    : code >= 500 ? 'bad'
    : code >= 400 ? 'bad'
    : code >= 300 ? 'warn'
    : code >= 200 ? 'ok'
    : 'neutral';
  return (
    <Badge tone={tone} className={className}>
      {known ? String(code) : 'No status'}
    </Badge>
  );
}

/**
 * Render a label on hover.
 *
 * Uses a simple CSS-based approach. The label is hidden by default
 * and shown when the parent is hovered.
 */
export function Tooltip({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <div className="group relative flex items-center">
      {children}
      <span
        className={cx(
          'pointer-events-none absolute bottom-full mb-2 w-max max-w-xs rounded bg-text px-2 py-1 text-micro text-canvas shadow-2 opacity-0 transition-opacity group-hover:opacity-100',
          'z-50 text-center whitespace-nowrap'
        )}
      >
        {label}
      </span>
    </div>
  );
}

/** Render a small spinner with a label. */
export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-body-sm text-text-mute">
      <svg className="h-3.5 w-3.5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.25" />
        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
      {label}
    </span>
  );
}

/**
 * Render an empty state with an optional icon and one primary action.
 *
 * @param props - Title, body, optional icon, and an action element.
 * @returns Empty-state element.
 */
export function EmptyState({
  title,
  body,
  action,
  icon = 'layers',
}: {
  title: string;
  body?: React.ReactNode;
  action?: React.ReactNode;
  icon?: IconName;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 aa-scene rounded-lg border border-dashed border-line-strong px-6 py-10 text-center">
      <span aria-hidden="true" className="mb-1 text-text-mute"><Icon name={icon} size={22} /></span>
      <p className="text-body font-semibold text-text">{title}</p>
      {body ? <p className="max-w-md text-body-sm text-text-dim">{body}</p> : null}
      {action ? <div className="pt-2">{action}</div> : null}
    </div>
  );
}

const NOTICE_TONE = {
  ok: 'border-ok/40 bg-ok-soft text-text',
  warn: 'border-warn/40 bg-warn-soft text-text',
  bad: 'border-bad/40 bg-bad-soft text-text',
  info: 'border-info/40 bg-info-soft text-text',
};

/** Render one inline notice with a tone-matched border. */
export function Notice({
  tone = 'info',
  children,
  inline = false,
}: {
  tone?: keyof typeof NOTICE_TONE;
  children: React.ReactNode;
  /** Keep status content in place instead of converting it to a global toast. */
  inline?: boolean;
}) {
  const message = React.Children.toArray(children)
    .map((child) => typeof child === 'string' || typeof child === 'number' ? String(child) : '')
    .filter(Boolean)
    .join(' ')
    .trim();
  const transient = !inline && (tone === 'ok' || tone === 'bad');

  useEffect(() => {
    if (transient && message) showToast(message, tone === 'ok' ? 'success' : 'error');
  }, [message, tone, transient]);

  if (transient) return null;
  return <div className={cx('rounded-md border px-3 py-2 text-body-sm', NOTICE_TONE[tone])}>{children}</div>;
}

/** One action inside a Menu. */
export interface MenuItem {
  label: string;
  icon?: IconName;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/**
 * Render a kebab menu that closes itself after a selection.
 *
 * Uses the native details element so open/close state is not another React
 * subscription and Escape returns focus without extra wiring.
 */
export function Menu({
  items,
  label = 'Actions',
  className,
}: {
  items: MenuItem[];
  label?: string;
  className?: string;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, right: 8 });
  const close = () => setOpen(false);

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    const rect = trigger.current?.getBoundingClientRect();
    if (rect) {
      const estimatedHeight = Math.min(items.length * 34 + 8, 260);
      setPosition({
        top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - estimatedHeight - 8)),
        right: Math.max(8, window.innerWidth - rect.right),
      });
    }
    setOpen(true);
  };

  useEffect(() => {
    const element = holder.current;
    if (!open || !element) return undefined;
    const dismissOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!element.contains(event.target) && !menu.current?.contains(event.target)) close();
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Mark the key as handled so an enclosing drawer stays open.
        event.preventDefault();
        close();
        trigger.current?.focus();
      }
    };
    const dismissOnViewportChange = () => close();
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('keydown', dismissEscape, true);
    window.addEventListener('resize', dismissOnViewportChange);
    window.addEventListener('scroll', dismissOnViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('keydown', dismissEscape, true);
      window.removeEventListener('resize', dismissOnViewportChange);
      window.removeEventListener('scroll', dismissOnViewportChange, true);
    };
  }, [open]);

  return (
    <div ref={holder} className={cx('relative', className)}>
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={toggle}
        className={cx(
          'flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-md text-text-dim',
          'transition-colors hover:bg-hover hover:text-text [&::-webkit-details-marker]:hidden',
          FOCUS,
        )}
      >
        <Icon name="more" size={15} />
      </button>
      {open ? createPortal(
        <div
          ref={menu}
          style={{ top: position.top, right: position.right }}
          className="fixed z-[100] max-h-[min(16rem,calc(100dvh-1rem))] w-52 overflow-y-auto rounded-lg border border-line-strong bg-elevated p-1 shadow-3"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                close();
                item.onSelect();
              }}
              className={cx(
                'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-body-sm transition-colors',
                'hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40',
                item.danger ? 'text-bad' : 'text-text',
              )}
            >
              {item.icon ? <Icon name={item.icon} size={13} /> : null}
              {item.label}
            </button>
          ))}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

/**
 * Render a modal dialog over the whole viewport.
 *
 * Locks body scroll and closes on Escape or a backdrop click; with dialogs
 * stacked, Escape closes only the top one. Focus moves into the dialog on
 * mount through the first focusable control.
 */
export function Modal({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  wide = false,
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}) {
  const [mounted, setMounted] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Only the topmost dialog closes, so a confirmation stacked on a dialog leaves it open.
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      if (dialogs.length && dialogs[dialogs.length - 1] !== dialogRef.current) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  if (!open || !mounted) return null;

  return createPortal(
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 sm:p-8"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cx(
          'relative my-auto w-full overflow-hidden rounded-lg border border-line-strong bg-elevated shadow-3',
          wide ? 'max-w-4xl' : 'max-w-xl',
        )}
      >
        <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-title font-bold text-text">{title}</h2>
            {description ? <p className="mt-1 text-body-sm text-text-dim">{description}</p> : null}
          </div>
          <IconButton icon="close" label={'Close ' + title} onClick={onClose} />
        </header>
        <div className="aa-scroll max-h-[70vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <footer className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * Render a side sheet over the page, from the right by default.
 *
 * Moves focus into the sheet when it opens and back to the control that opened
 * it when it closes, keeps Tab inside the sheet, locks body scroll, and closes
 * on Escape or a backdrop click. Escape pressed inside a dialog stacked above
 * the sheet (a confirmation, for example) is left to that dialog.
 *
 * @param props - Open state, heading, close handler, body, optional footer and width.
 * @returns Portal with the sheet, or null when closed.
 */
export function Drawer({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  headerActions,
  width = 'max-w-[34rem]',
  hideHeader = false,
  side = 'right',
}: {
  open: boolean;
  title: React.ReactNode;
  description?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Extra controls placed before the close button. */
  headerActions?: React.ReactNode;
  /** Max-width utility for the sheet. */
  width?: string;
  /** Leave the header out when the content brings its own; the title still labels the sheet. */
  hideHeader?: boolean;
  /** Edge the sheet slides from. */
  side?: 'left' | 'right';
}) {
  const [mounted, setMounted] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = React.useId();

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open || !mounted) return undefined;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = panel.current?.querySelector<HTMLElement>('[data-autofocus]') || panel.current;
    first?.focus({ preventScroll: true });
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
      const target = opener.current;
      if (target && document.contains(target)) target.focus({ preventScroll: true });
    };
  }, [open, mounted]);

  /** Close on Escape and keep Tab inside the sheet. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const root = panel.current;
    if (!root || !(event.target instanceof Node) || !root.contains(event.target)) return;
    if (event.key === 'Escape') {
      if (event.defaultPrevented) return;
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.offsetParent !== null);
    if (items.length === 0) return;
    const firstItem = items[0];
    const lastItem = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === firstItem || document.activeElement === root)) {
      event.preventDefault();
      lastItem.focus();
    } else if (!event.shiftKey && document.activeElement === lastItem) {
      event.preventDefault();
      firstItem.focus();
    }
  };

  if (!open || !mounted) return null;

  return createPortal(
    <div
      role="presentation"
      className={cx('fixed inset-0 z-50 flex bg-black/45', side === 'left' ? 'justify-start' : 'justify-end')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={cx(
          'flex h-full w-full flex-col border-line-strong bg-elevated shadow-3 focus:outline-none focus-visible:!outline-none',
          side === 'left' ? 'border-r' : 'border-l',
          width,
        )}
      >
        {hideHeader ? (
          <h2 id={titleId} className="sr-only">{title}</h2>
        ) : (
          <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
            <div className="min-w-0">
              <h2 id={titleId} className="truncate text-body font-bold text-text">{title}</h2>
              {description ? <p className="mt-0.5 text-caption text-text-dim">{description}</p> : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {headerActions}
              <IconButton icon="close" label="Close panel" onClick={onClose} />
            </div>
          </header>
        )}
        <div className="aa-scroll min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer ? (
          <footer className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">{footer}</footer>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

/** One option of a segmented control. */
export interface SegmentItem {
  id: string;
  label: React.ReactNode;
  /** Optional trailing count. */
  count?: number;
  /** Colour of the leading dot; no dot when omitted. */
  tone?: BadgeTone;
  /** Accessible name when the label is not plain text. */
  ariaLabel?: string;
}

/**
 * Render a row of mutually exclusive options that read as one control.
 *
 * @param props - Options, the selected id, change handler, and accessible group label.
 * @returns Radio group element.
 */
export function Segmented({
  items,
  value,
  onChange,
  label,
  className,
}: {
  items: SegmentItem[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  className?: string;
}) {
  /** Move the choice with the arrow keys, as a radio group does. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const index = items.findIndex((item) => item.id === value);
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = items[(index + step + items.length) % items.length];
    onChange(next.id);
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    buttons[(index + step + items.length) % items.length]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cx('inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-md border border-line bg-panel-alt p-0.5', className)}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={item.ariaLabel}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.id)}
            className={cx(
              'inline-flex h-7 shrink-0 items-center gap-1.5 rounded px-2.5 text-caption font-semibold transition-colors',
              active ? 'bg-panel text-text shadow-1' : 'text-text-dim hover:bg-hover hover:text-text',
              FOCUS,
            )}
          >
            {item.tone ? <span aria-hidden="true" className={cx('h-1.5 w-1.5 rounded-pill', DOT_TONE[item.tone])} /> : null}
            {item.label}
            {item.count !== undefined ? (
              <span className={cx('tabular-nums', active ? 'text-text-dim' : 'text-text-mute')}>{String(item.count)}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** One tab descriptor. */
export interface TabItem {
  id: string;
  label: string;
  badge?: React.ReactNode;
}

/** Render an accessible tab strip; the active panel is owned by the caller. */
export function Tabs({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: TabItem[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  return (
    <div role="tablist" className={cx('flex items-center gap-0.5 overflow-x-auto border-b border-line', className)}>
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={cx(
              'inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2 text-body-sm font-semibold transition-colors',
              active ? 'border-accent text-text' : 'border-transparent text-text-dim hover:border-line-strong hover:text-text',
            )}
          >
            {tab.label}
            {tab.badge ? (
              <span className={cx('rounded-pill px-1.5 py-0.5 text-micro', active ? 'bg-accent-soft text-accent' : 'bg-chip-fill text-text-dim')}>{tab.badge}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
