'use client';

import React, { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';

import { Button } from '@/components/ui/primitives';
import { AuthContext, type SessionIdentity } from '@/context/AuthContext';

/** Verify one workspace session and provide its identity to the application shell. */
export default function AuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'checking' | 'ready' | 'unavailable'>('checking');
  const [identity, setIdentity] = useState<SessionIdentity | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    let mounted = true;
    setStatus('checking');
    setError(null);

    fetch('/api/auth/session', { cache: 'no-store' }).then(async (response) => {
      if (!mounted) return;
      if (response.status === 401) {
        router.replace('/login?next=' + encodeURIComponent(pathnameRef.current || '/workspace'));
        return;
      }
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        setError(String(payload.detail || 'The authentication service is temporarily unavailable.'));
        setStatus('unavailable');
        return;
      }

      const payload = await response.json();
      setIdentity({
        username: String(payload.username || ''),
        role: String(payload.role || 'user'),
        user_id: payload.user_id ? String(payload.user_id) : undefined,
      });
      window.dispatchEvent(new Event('aa-authenticated'));
      setStatus('ready');
    }).catch(() => {
      if (mounted) {
        setError('Could not reach the authentication service. Check the backend and try again.');
        setStatus('unavailable');
      }
    });

    return () => { mounted = false; };
  }, [attempt, router]);

  const value = {
    identity,
    status,
    error,
    retry: () => setAttempt((value) => value + 1),
  } as const;

  return (
    <AuthContext.Provider value={value}>
      <div className="relative h-dvh w-full overflow-hidden">
        <div aria-hidden={status !== 'ready'} inert={status !== 'ready'} className="h-full">
          {children}
        </div>
        {status !== 'ready' ? (
          <div className="fixed inset-0 z-[100] flex items-center justify-center bg-canvas/90 p-4 backdrop-blur-sm" role="presentation">
            <div className="w-full max-w-sm rounded-xl border border-line-strong bg-panel p-6 text-center shadow-3" role="dialog" aria-modal="true" aria-labelledby="session-title">
              <span className="relative mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-line-accent bg-accent-soft">
                {status === 'checking' ? (
                  <span className="h-6 w-6 animate-spin rounded-full border-[3px] border-accent border-r-transparent" aria-hidden="true" />
                ) : (
                  <span className="text-xl font-bold text-warn" aria-hidden="true">!</span>
                )}
              </span>
              <h1 id="session-title" className="mt-4 text-base font-bold text-text">
                {status === 'checking' ? 'Checking your session' : 'Could not verify your session'}
              </h1>
              <p className="mt-1.5 text-[12px] leading-relaxed text-text-dim" role="status" aria-live="polite">
                {status === 'checking' ? 'Securing your workspace…' : error}
              </p>
              {status === 'unavailable' ? (
                <div className="mt-4 flex justify-center gap-2">
                  <Button tone="primary" onClick={value.retry}>Retry</Button>
                  <Button onClick={() => router.replace('/login')}>Sign in</Button>
                </div>
              ) : (
                <div className="mt-5 h-1 overflow-hidden rounded-full bg-line-soft" aria-hidden="true">
                  <div className="h-full w-1/3 animate-pulse rounded-full bg-accent" />
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </AuthContext.Provider>
  );
}
