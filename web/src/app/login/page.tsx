'use client';

import React, { FormEvent, Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

import WorkflowSketch from '@/components/login/WorkflowSketch';
import { Button, Input, Notice } from '@/components/ui/primitives';

/** A sign-in failure: what went wrong, and what the user can do about it. */
interface SignInProblem {
  message: string;
  hint?: string;
}

const ADMIN_HINT = 'Forgot your username or password? Contact your administrator to reset it.';

/**
 * Explain a failed sign-in in plain words.
 *
 * @param status - HTTP status from the login route.
 * @param detail - The backend's message, when it sent one.
 * @param retryAfter - Seconds to wait, from the Retry-After header.
 * @returns The message and an optional next step.
 */
function signInProblem(status: number, detail: string, retryAfter: number): SignInProblem {
  if (status === 401) {
    return { message: 'The username or password is incorrect.', hint: 'Check for typos and Caps Lock. ' + ADMIN_HINT };
  }
  if (status === 403) {
    return { message: 'This account is disabled.', hint: 'Contact your administrator to turn it back on.' };
  }
  if (status === 429) {
    const minutes = Math.max(1, Math.ceil(retryAfter / 60));
    return {
      message: retryAfter
        ? `Too many failed attempts. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`
        : 'Too many failed attempts. Try again later.',
      hint: ADMIN_HINT,
    };
  }
  if (status >= 500) {
    return { message: detail || 'The sign-in service is unavailable right now. Try again in a moment.' };
  }
  return { message: detail || 'Sign in failed. Please try again.' };
}

/** Sign in to the Api-Agent QA workbench. */
function LoginForm() {
  const router = useRouter();
  const search = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<SignInProblem | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      const sessionError = window.sessionStorage.getItem('aa-auth-error');
      if (sessionError) {
        setError({ message: sessionError });
        window.sessionStorage.removeItem('aa-auth-error');
      }
      const sessionNotice = window.sessionStorage.getItem('aa-auth-notice');
      if (sessionNotice) {
        setNotice(sessionNotice);
        window.sessionStorage.removeItem('aa-auth-notice');
      }
    } catch {
      // Storage can be unavailable in private or restricted browser contexts.
    }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = typeof payload.detail === 'string' ? payload.detail : '';
        setError(signInProblem(response.status, detail, Number(response.headers.get('retry-after')) || 0));
        return;
      }
      const destination = search.get('next') || '/workspace';
      router.replace(destination.startsWith('/') && !destination.startsWith('//') ? destination : '/workspace');
    } catch {
      setError({ message: 'Could not reach the sign-in service. Check your connection and try again.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh bg-canvas lg:grid-cols-[minmax(0,1.15fr)_minmax(420px,0.85fr)]">
      <section className="hidden min-h-dvh flex-col justify-between aa-scene border-r border-line px-10 py-9 lg:flex xl:px-16">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-md bg-accent-fill font-mono text-caption font-bold text-on-accent">AA</span>
          <span className="text-body font-bold text-text">Api-Agent</span>
        </div>

        <div className="mx-auto w-full max-w-[600px]">
          <h1 className="text-display font-semibold tracking-[-0.02em] text-text">From the first request to the release mail.</h1>
          <p className="mt-2 max-w-lg text-body text-text-dim">
            Bring in your API, turn it into test cases you review, run them as suites, and send the release note from the results.
          </p>
          <WorkflowSketch className="mt-8 w-full" />
        </div>

        <p className="text-caption text-text-mute">Requests · test cases · runs · bugs · UAT sign-off · release mail</p>
      </section>

      <section className="flex min-h-dvh items-center justify-center px-5 py-10 sm:px-10">
        <div className="w-full max-w-sm">
          <div className="mb-6 flex items-center gap-2.5 lg:hidden">
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-accent-fill font-mono text-caption font-bold text-on-accent">AA</span>
            <span className="text-body font-bold text-text">Api-Agent</span>
          </div>

          <div className="rounded-lg border border-line bg-panel p-6 shadow-1">
            <h2 className="text-title font-semibold text-text">Sign in</h2>
            <p className="mt-1 text-body-sm text-text-dim">Use the account your administrator created for you.</p>

            <form className="mt-5 flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
              {notice && !error ? <Notice tone="ok" inline>{notice}</Notice> : null}
              {error ? (
                <div role="alert">
                  <Notice tone="bad" inline>
                    <p className="font-semibold">{error.message}</p>
                    {error.hint ? <p className="mt-1">{error.hint}</p> : null}
                  </Notice>
                </div>
              ) : null}
              <label className="flex flex-col gap-1.5 text-body-sm font-semibold text-text">
                Username
                <Input autoComplete="username" autoFocus value={username} onChange={(event) => setUsername(event.target.value)} required />
              </label>
              <label className="flex flex-col gap-1.5 text-body-sm font-semibold text-text">
                Password
                <Input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
              </label>
              <Button className="mt-1 w-full justify-center" type="submit" tone="primary" loading={busy} disabled={busy || !username || !password}>
                {busy ? 'Signing in…' : 'Sign in'}
              </Button>
            </form>
          </div>

          <p className="mt-4 text-caption leading-5 text-text-mute lg:hidden">
            Api-Agent keeps a project&apos;s API requests, test cases, runs, and release notes in one workspace.
          </p>
        </div>
      </section>
    </main>
  );
}

/** Keep search-param parsing within a Suspense boundary for App Router builds. */
export default function LoginPage() {
  return <Suspense fallback={<main className="flex min-h-dvh items-center justify-center bg-canvas text-body text-text-dim">Loading sign in…</main>}><LoginForm /></Suspense>;
}
