'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

import Icon from '@/components/ui/Icon';
import { Badge, cx } from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { useSession } from '@/context/AuthContext';
import ThemeToggle from './ThemeToggle';
import { WORKSPACE_MODULES } from '@/lib/navigation';

const LINKS = WORKSPACE_MODULES;

/**
 * Derive up to two avatar initials from a username.
 *
 * @param username - Account name, possibly with separators.
 * @returns Uppercase initials, or "U" when the name is blank.
 */
function userInitials(username: string): string {
  const clean = username.trim();
  if (!clean) return 'U';
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

/**
 * Render the workspace breadcrumb, user avatar menu, and narrow-screen navigation strip.
 *
 * @returns Header element.
 */
export default function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const { project } = useProject();
  const { identity } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const current = LINKS.find((link) => pathname === link.href || pathname.startsWith(link.href + '/'));
  const title = current
    ? current.label
    : pathname === '/workspace/profile'
      ? 'Profile & Permissions'
      : pathname === '/workspace/change-password'
        ? 'Change Password'
        : pathname === '/workspace/admin'
          ? 'Admin'
          : pathname.startsWith('/workspace/test-plans')
            ? 'Test Plans'
            : pathname.startsWith('/workspace/bugs')
              ? 'Bug Reports'
            : pathname.startsWith('/workspace/runs')
              ? 'Test Runs'
              : pathname.startsWith('/workspace/rtm')
                ? 'Requirements Traceability'
          : 'Workspace';

  const signOut = async () => {
    setMenuOpen(false);
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.replace('/login');
  };

  return (
    <header className="relative z-20 shrink-0 border-b border-line bg-rail">
      <div className="flex h-12 items-center gap-2 px-4">
        <span className="text-body-sm font-bold tracking-[-0.01em] text-text">Api-Agent</span>
        <Icon name="chevronRight" size={12} className="text-text-mute" />
        {current ? <Icon name={current.icon} size={14} className="text-text-mute" /> : null}
        <span className="truncate text-body-sm font-semibold text-text">{title}</span>
        <div className="ml-auto flex items-center gap-3">
          <span
            title="Selected project"
            className="hidden min-w-0 max-w-[16rem] items-center gap-1.5 rounded-pill border border-line bg-panel-alt px-2.5 py-1 sm:flex"
          >
            <span aria-hidden="true" className={cx('h-1.5 w-1.5 shrink-0 rounded-pill', project ? 'bg-ok' : 'bg-text-mute')} />
            <span className="truncate text-caption font-medium text-text-dim">
              {project ? project.name : 'No project selected'}
            </span>
          </span>
          <span className="md:hidden">
            <ThemeToggle compact className="border-0 bg-transparent" />
          </span>

          <div
            ref={menuRef}
            className="relative"
            onMouseEnter={() => setMenuOpen(true)}
            onMouseLeave={() => setMenuOpen(false)}
          >
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="User menu"
              onClick={() => setMenuOpen((prev) => !prev)}
              className="flex items-center gap-2 rounded-full border border-line bg-panel py-1 pl-1 pr-2.5 text-body-sm font-semibold text-text transition-colors hover:border-line-accent hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-active text-micro font-bold text-text">
                {userInitials(identity?.username || 'U')}
              </span>
              <span className="hidden max-w-[8rem] truncate sm:inline">{identity?.username || 'Account'}</span>
              <Icon name="chevronDown" size={11} className="text-text-mute" />
            </button>

            {menuOpen ? (
              <div
                role="menu"
                className="absolute right-0 top-full z-50 w-56 pt-1"
              >
                <div className="overflow-hidden rounded-lg border border-line bg-elevated shadow-3">
                  <div className="border-b border-line-soft px-3 py-2">
                    <p className="truncate text-body-sm font-bold text-text">{identity?.username || 'Account'}</p>
                    <Badge tone={identity?.role === 'super_admin' ? 'accent' : 'neutral'} className="mt-1">
                      {identity?.role || 'user'}
                    </Badge>
                  </div>
                  <div className="flex flex-col p-1">
                    <Link
                      href="/workspace/profile"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-body-sm text-text-dim hover:bg-hover hover:text-text"
                    >
                      <Icon name="info" size={13} />
                      Profile &amp; Permissions
                    </Link>
                    <Link
                      href="/workspace/change-password"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-body-sm text-text-dim hover:bg-hover hover:text-text"
                    >
                      <Icon name="edit" size={13} />
                      Change Password
                    </Link>
                    <div className="my-1 border-t border-line-soft" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void signOut()}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-body-sm text-bad hover:bg-hover"
                    >
                      <Icon name="close" size={13} />
                      Sign out
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <nav className="aa-scroll flex items-center gap-1 overflow-x-auto border-t border-line px-2 py-1.5 md:hidden">
        {LINKS.map((link) => {
          const active = pathname === link.href || pathname.startsWith(link.href + '/');
          return (
            <Link
              key={link.href}
              href={link.href}
              className={cx(
                'inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-body-sm font-semibold',
                active ? 'bg-accent-soft text-text' : 'text-text-dim hover:bg-hover hover:text-text',
              )}
            >
              <Icon name={link.icon} size={13} className="text-text-mute" />
              {link.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
