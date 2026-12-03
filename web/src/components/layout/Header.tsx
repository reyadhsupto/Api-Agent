'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

import Icon, { type IconName } from '@/components/ui/Icon';
import { Badge, cx } from '@/components/ui/primitives';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import ThemeToggle from './ThemeToggle';

const LINKS: { href: string; label: string; icon: IconName }[] = [
  { href: '/workspace/api', label: 'API Workspace', icon: 'plug' },
  { href: '/workspace/test-cases', label: 'Test Cases', icon: 'flask' },
  { href: '/workspace/chat', label: 'Project Chat', icon: 'chat' },
  { href: '/workspace/activity', label: 'Activity', icon: 'pulse' },
];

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
  const [me, setMe] = useState<{ username: string; role?: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api.get<{ username: string; role?: string }>('/api/v1/auth/me')
      .then((data) => setMe(data || null))
      .catch(() => undefined);
  }, []);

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
          : 'Workspace';

  const signOut = async () => {
    setMenuOpen(false);
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.replace('/login');
  };

  return (
    <header className="shrink-0 border-b border-line bg-rail">
      <div className="flex h-12 items-center gap-2 px-4">
        <span className="text-[12.5px] font-bold tracking-[-0.01em] text-text">Api-Agent</span>
        <Icon name="chevronRight" size={12} className="text-text-mute" />
        <span className="truncate text-[12px] font-medium text-text-dim">{title}</span>
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden min-w-0 items-center gap-1.5 sm:flex">
            <Icon name="database" size={12} className="text-text-mute" />
            <span className="truncate font-mono text-[10.5px] text-text-mute">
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
              className="flex items-center gap-2 rounded-full border border-line bg-panel py-1 pl-1 pr-2.5 text-[11.5px] font-semibold text-text transition-colors hover:border-line-accent hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-soft text-[10px] font-bold text-accent">
                {userInitials(me?.username || 'U')}
              </span>
              <span className="hidden max-w-[8rem] truncate sm:inline">{me?.username || 'Account'}</span>
              <Icon name="chevronDown" size={11} className="text-text-mute" />
            </button>

            {menuOpen ? (
              <div
                role="menu"
                className="absolute right-0 top-full z-50 w-56 pt-1"
              >
                <div className="overflow-hidden rounded-lg border border-line bg-elevated shadow-3">
                  <div className="border-b border-line-soft px-3 py-2">
                    <p className="truncate text-[12px] font-bold text-text">{me?.username || 'Account'}</p>
                    <Badge tone={me?.role === 'super_admin' ? 'accent' : 'neutral'} className="mt-1">
                      {me?.role || 'user'}
                    </Badge>
                  </div>
                  <div className="flex flex-col p-1">
                    <Link
                      href="/workspace/profile"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[12px] text-text-dim hover:bg-hover hover:text-text"
                    >
                      <Icon name="info" size={13} />
                      Profile &amp; Permissions
                    </Link>
                    <Link
                      href="/workspace/change-password"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[12px] text-text-dim hover:bg-hover hover:text-text"
                    >
                      <Icon name="edit" size={13} />
                      Change Password
                    </Link>
                    <div className="my-1 border-t border-line-soft" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void signOut()}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-bad hover:bg-hover"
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
                'inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-semibold',
                active ? 'bg-accent-soft text-text' : 'text-text-dim hover:bg-hover hover:text-text',
              )}
            >
              <Icon name={link.icon} size={13} />
              {link.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
