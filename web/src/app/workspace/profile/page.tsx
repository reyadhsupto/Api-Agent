'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import { Badge, Button, Card, Notice } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

interface ProfileResponse {
  user_id: string;
  username: string;
  role: string;
  is_active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
  capabilities: {
    manage_users: boolean;
    manage_project_acls: boolean;
    manage_static_tools: boolean;
    create_projects: boolean;
  };
  project_permissions: Array<{
    project_id: string;
    project_name: string;
    role: string;
  }>;
}

export default function ProfilePage() {
  const [profile, setProfile] = useState<ProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<ProfileResponse>('/api/v1/auth/profile')
      .then((data) => setProfile(data))
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load profile.'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <PageShell>
      <PageHeader
        title="Profile & Permissions"
        description="Inspect your account identity, RBAC capabilities, and project-level access."
        actions={(
          <Link href="/workspace/change-password">
            <Button small icon="edit">Change password</Button>
          </Link>
        )}
      />

      {loading ? (
        <PageLoadingSkeleton layout="editor" />
      ) : error || !profile ? (
        <Notice tone="bad">{error || 'Profile unavailable.'}</Notice>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <Card tone="quiet" className="p-3"><span className="block text-[9.5px] font-semibold uppercase tracking-[.08em] text-text-mute">Account</span><span className="mt-1 block truncate text-base font-bold text-text">{profile.username}</span><span className="mt-1 block"><Badge tone={profile.is_active ? 'ok' : 'bad'}>{profile.is_active ? 'Active' : 'Disabled'}</Badge></span></Card>
            <Card tone="quiet" className="p-3"><span className="block text-[9.5px] font-semibold uppercase tracking-[.08em] text-text-mute">Global role</span><span className="mt-2 block"><Badge tone={profile.role === 'super_admin' ? 'accent' : 'info'}>{profile.role}</Badge></span><span className="mt-1 block text-[10.5px] text-text-mute">User ID · <span className="font-mono">{profile.user_id || 'bootstrap'}</span></span></Card>
            <Card tone="quiet" className="p-3"><span className="block text-[9.5px] font-semibold uppercase tracking-[.08em] text-text-mute">Project access</span><span className="mt-1 block text-2xl font-bold leading-none text-text">{profile.project_permissions.length}</span><span className="mt-1 block text-[10.5px] text-text-mute">Assigned projects</span></Card>
          </div>

          <Card className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="text-[13.5px] font-bold text-text">Account details</h2><p className="mt-0.5 text-[11px] text-text-mute">Profile timestamps and administrative capabilities.</p></div><span className="text-[10.5px] text-text-mute">Updated {formatTimestamp(profile.updated_at)}</span></div>
            <div className="aa-scroll mt-3 overflow-x-auto rounded-md border border-line-soft">
              <table className="w-full min-w-[540px] text-left text-[11.5px]"><thead className="bg-panel-alt text-[9.5px] uppercase tracking-[.08em] text-text-mute"><tr><th className="px-3 py-2">Capability</th><th className="px-3 py-2">Access</th><th className="px-3 py-2">Account created</th></tr></thead>
                <tbody className="divide-y divide-line-soft">
                  {[
                    { label: 'Manage users and global roles', allowed: profile.capabilities.manage_users },
                    { label: 'Assign project ACL memberships', allowed: profile.capabilities.manage_project_acls },
                    { label: 'Configure sidebar tools', allowed: profile.capabilities.manage_static_tools },
                    { label: 'Create projects', allowed: profile.capabilities.create_projects },
                  ].map((cap, index) => <tr key={cap.label}><td className="px-3 py-2.5 text-text-dim">{cap.label}</td><td className="px-3 py-2.5"><Badge tone={cap.allowed ? 'ok' : 'neutral'}>{cap.allowed ? 'Allowed' : 'Restricted'}</Badge></td>{index === 0 ? <td rowSpan={4} className="px-3 py-2.5 align-top whitespace-nowrap text-text-mute">{formatTimestamp(profile.created_at)}</td> : null}</tr>)}
                </tbody>
              </table>
            </div>
          </Card>

          <Card className="p-4">
            <div><h2 className="text-[13.5px] font-bold text-text">Project access</h2><p className="mt-0.5 text-[11px] text-text-mute">Projects and the permissions granted to this account.</p></div>
            <div className="aa-scroll mt-3 overflow-x-auto rounded-md border border-line-soft">
              {profile.project_permissions.length === 0 ? (
                <p className="px-3 py-5 text-center text-[11.5px] text-text-mute">No project access assigned yet. Ask a Super Admin to grant access.</p>
              ) : (
                <table className="w-full min-w-[560px] text-left text-[11.5px]"><thead className="bg-panel-alt text-[9.5px] uppercase tracking-[.08em] text-text-mute"><tr><th className="px-3 py-2">Project</th><th className="px-3 py-2">Project ID</th><th className="px-3 py-2">Permission</th></tr></thead><tbody className="divide-y divide-line-soft">
                  {profile.project_permissions.map((perm) => <tr key={perm.project_id} className="hover:bg-hover/50"><td className="px-3 py-2.5 font-semibold text-text">{perm.project_name}</td><td className="px-3 py-2.5 font-mono text-[10px] text-text-mute">{perm.project_id}</td><td className="px-3 py-2.5"><Badge tone={perm.role.includes('super_admin') || perm.role === 'owner' ? 'accent' : 'info'}>{perm.role}</Badge></td></tr>)}
                </tbody></table>
              )}
            </div>
          </Card>
        </div>
      )}
    </PageShell>
  );
}
