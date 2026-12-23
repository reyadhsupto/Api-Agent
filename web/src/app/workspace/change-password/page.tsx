'use client';

import React, { useState } from 'react';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import { Button, Card, Field, Input, Notice } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { signOut } from '@/lib/session';

/** Change the signed-in user's password; the backend then signs every session out. */
export default function ChangePasswordPage() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaved(false);

    if (!currentPassword || !newPassword || !confirmPassword) {
      setError('All password fields are required.');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setBusy(true);
    try {
      await api.post('/api/v1/auth/change-password', {
        current_password: currentPassword,
        new_password: newPassword,
        confirm_password: confirmPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSaved(true);
      // Changing the password ends every session, this one included.
      await signOut('Password changed. Sign in with your new password.');
    } catch (caught) {
      const msg = caught instanceof Error ? caught.message : 'Could not change password.';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Change Password"
        description="Update your account password. You will be signed out everywhere and asked to sign in again."
      />
      <Card className="max-w-md p-4">
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
          <Field label="Current password">
            <Input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              autoComplete="current-password"
              placeholder="Enter current password"
            />
          </Field>
          <Field label="New password">
            <Input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="Minimum 8 characters"
            />
          </Field>
          <Field label="Confirm new password">
            <Input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="Re-enter new password"
            />
          </Field>
          {error ? <Notice tone="bad">{error}</Notice> : null}
          {saved ? <Notice tone="ok">Your password has been changed. Signing you out…</Notice> : null}
          <div className="flex justify-end pt-1">
            <Button type="submit" tone="primary" icon="save" disabled={busy}>
              {busy ? 'Updating…' : 'Update password'}
            </Button>
          </div>
        </form>
      </Card>
    </PageShell>
  );
}
