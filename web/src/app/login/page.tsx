'use client';

import React, { FormEvent, Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

import Icon from '@/components/ui/Icon';
import { Button, Input, Notice } from '@/components/ui/primitives';

/** Sign in to the Api-Agent QA workbench. */
function LoginForm() {
  const router = useRouter();
  const search = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      const sessionError = window.sessionStorage.getItem('aa-auth-error');
      if (sessionError) {
        setError(sessionError);
        window.sessionStorage.removeItem('aa-auth-error');
      }
    } catch {
      // Storage can be unavailable in private or restricted browser contexts.
    }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(payload.detail || 'Sign in failed. Check your credentials and try again.'));
      const destination = search.get('next') || '/workspace';
      router.replace(destination.startsWith('/') && !destination.startsWith('//') ? destination : '/workspace');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Sign in failed. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh bg-canvas lg:grid-cols-[minmax(0,1.08fr)_minmax(460px,0.92fr)]">
      <section className="relative hidden min-h-dvh overflow-hidden bg-[#111821] px-12 py-10 text-white lg:flex lg:flex-col lg:justify-between xl:px-20">
        <div className="pointer-events-none absolute inset-0 opacity-70" aria-hidden="true">
          <div className="absolute -left-40 -top-48 h-[34rem] w-[34rem] rounded-full bg-[#ff6c37]/20 blur-[110px]" />
          <div className="absolute -bottom-52 right-[-5rem] h-[32rem] w-[32rem] rounded-full bg-[#527dff]/20 blur-[120px]" />
          <svg className="absolute inset-0 h-full w-full" viewBox="0 0 900 1000" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <pattern id="login-grid" width="42" height="42" patternUnits="userSpaceOnUse">
                <circle cx="1" cy="1" r="1" fill="white" fillOpacity=".12" />
              </pattern>
              <linearGradient id="login-line" x1="120" y1="170" x2="760" y2="790" gradientUnits="userSpaceOnUse">
                <stop stopColor="#FF8A5B" />
                <stop offset="1" stopColor="#7897FF" />
              </linearGradient>
            </defs>
            <path fill="url(#login-grid)" d="M0 0h900v1000H0z" />
            <path d="M110 700 280 520l130 92 180-220 195 112" stroke="url(#login-line)" strokeWidth="3" strokeDasharray="8 12" />
            <circle cx="110" cy="700" r="9" fill="#FF8A5B" />
            <circle cx="280" cy="520" r="9" fill="#FF8A5B" />
            <circle cx="410" cy="612" r="9" fill="#FF8A5B" />
            <circle cx="590" cy="392" r="9" fill="#7897FF" />
            <circle cx="785" cy="504" r="9" fill="#7897FF" />
          </svg>
        </div>

        <div className="relative z-10 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#ff6c37] text-white shadow-lg shadow-[#ff6c37]/25">
            <Icon name="plug" size={21} />
          </span>
          <span className="text-lg font-bold tracking-tight">Api-Agent</span>
          <span className="ml-1 rounded-full border border-white/15 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[.18em] text-white/65">QA workbench</span>
        </div>

        <div className="relative z-10 mx-auto w-full max-w-2xl py-14">
          <div className="mb-7 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[.06] px-3 py-1.5 text-xs font-medium text-white/75 backdrop-blur">
            <span className="h-1.5 w-1.5 rounded-full bg-[#ff8a5b] shadow-[0_0_12px_#ff8a5b]" />
            Build confidence into every release
          </div>
          <h1 className="max-w-xl text-5xl font-semibold leading-[1.08] tracking-[-.045em] xl:text-6xl">
            Make every API change <span className="text-[#ff956e]">testable.</span>
          </h1>
          <p className="mt-6 max-w-lg text-base leading-7 text-white/65">
            Explore contracts, create independent test scenarios, run multi-step flows, and keep product knowledge close to your quality workflow.
          </p>

          <div className="relative mt-12 max-w-xl rounded-3xl border border-white/15 bg-[#18212c]/80 p-5 shadow-2xl shadow-black/20 backdrop-blur-md">
            <div className="mb-5 flex items-center justify-between">
              <div className="flex gap-1.5"><i className="h-2 w-2 rounded-full bg-[#ff6c37]" /><i className="h-2 w-2 rounded-full bg-white/25" /><i className="h-2 w-2 rounded-full bg-white/25" /></div>
              <span className="font-mono text-[10px] tracking-wide text-white/45">RELEASE CHECK · API</span>
            </div>
            <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[.04] p-3.5">
              <span className="rounded-md bg-emerald-400/10 px-2 py-1 font-mono text-[10px] font-bold text-emerald-300">GET</span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-white/75">/v1/orders/{'{orderId}'}/status</span>
              <span className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-300"><i className="h-1.5 w-1.5 rounded-full bg-emerald-300" />PASS</span>
            </div>
            <div className="mt-3 flex items-center gap-3 rounded-xl border border-white/10 bg-white/[.04] p-3.5">
              <span className="rounded-md bg-[#ff6c37]/15 px-2 py-1 font-mono text-[10px] font-bold text-[#ff9a78]">POST</span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-white/75">/v1/orders · boundary scenario</span>
              <span className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-300"><i className="h-1.5 w-1.5 rounded-full bg-emerald-300" />PASS</span>
            </div>
            <div className="absolute -right-5 -top-7 flex h-[4.25rem] w-[4.25rem] rotate-6 items-center justify-center rounded-2xl border border-white/15 bg-[#222f42] text-[#ff956e] shadow-xl shadow-black/25">
              <Icon name="sparkles" size={27} />
            </div>
          </div>
        </div>

        <p className="relative z-10 text-xs text-white/40">API quality, product context, and execution history in one workspace.</p>
      </section>

      <section className="flex min-h-dvh items-center justify-center px-5 py-10 sm:px-10 lg:px-12 xl:px-20">
        <div className="w-full max-w-md">
          <div className="mb-9 flex items-center gap-3 lg:hidden">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-white"><Icon name="plug" size={19} /></span>
            <span className="text-lg font-bold text-text">Api-Agent</span>
          </div>
          <div className="mb-8">
            <p className="mb-3 text-xs font-bold uppercase tracking-[.2em] text-accent">Welcome back</p>
            <h2 className="text-3xl font-semibold tracking-tight text-text">Sign in to your workspace</h2>
            <p className="mt-2 text-sm leading-6 text-text-dim">Use your Api-Agent account credentials to continue.</p>
          </div>

          <form className="flex flex-col gap-5" onSubmit={(event) => void submit(event)}>
            {error ? <Notice tone="bad">{error}</Notice> : null}
            <label className="flex flex-col gap-2 text-sm font-semibold text-text">
              Username
              <Input autoComplete="username" autoFocus value={username} onChange={(event) => setUsername(event.target.value)} placeholder="Enter your username" required />
            </label>
            <label className="flex flex-col gap-2 text-sm font-semibold text-text">
              Password
              <Input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" required />
            </label>
            <Button className="mt-1 w-full justify-center" type="submit" tone="primary" disabled={busy || !username || !password}>
              {busy ? <><span className="mr-2 inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/35 border-t-white" />Signing in…</> : <>Continue <span className="ml-2">→</span></>}
            </Button>
          </form>

          {/* <div className="mt-8 flex items-start gap-2.5 border-t border-line pt-5 text-xs leading-5 text-text-dim">
            <Icon name="lock" size={15} />
            <p>Your session is protected. Sign-in credentials are handled by the Api-Agent server and are not stored in browser JavaScript.</p>
          </div> */}
        </div>
      </section>
    </main>
  );
}

/** Keep search-param parsing within a Suspense boundary for App Router builds. */
export default function LoginPage() {
  return <Suspense fallback={<main className="flex min-h-dvh items-center justify-center bg-canvas text-sm text-text-dim">Loading sign in…</main>}><LoginForm /></Suspense>;
}
