'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import { Badge, Button, Card, Notice, Spinner } from '@/components/ui/primitives';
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
        <div className="flex items-center gap-2 py-8 text-[12px] text-text-dim">
          <Spinner /> Loading profile...
        </div>
      ) : error || !profile ? (
        <Notice tone="bad">{error || 'Profile unavailable.'}</Notice>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-4">
            <h2 className="text-[13.5px] font-bold text-text">Profile Info</h2>
            <dl className="mt-3 grid grid-cols-[8rem_1fr] gap-y-2 text-[12px]">
              <dt className="text-text-mute">Username</dt>
              <dd className="font-semibold text-text">{profile.username}</dd>
              <dt className="text-text-mute">User ID</dt>
              <dd className="font-mono text-[11px] text-text-dim">{profile.user_id || 'bootstrap'}</dd>
              <dt className="text-text-mute">Global Role</dt>
              <dd>
                <Badge tone={profile.role === 'super_admin' ? 'accent' : 'neutral'}>{profile.role}</Badge>
              </dd>
              <dt className="text-text-mute">Status</dt>
              <dd>
                <Badge tone={profile.is_active ? 'ok' : 'bad'}>{profile.is_active ? 'Active' : 'Disabled'}</Badge>
              </dd>
              <dt className="text-text-mute">Created</dt>
              <dd className="text-text-dim">{formatTimestamp(profile.created_at)}</dd>
              <dt className="text-text-mute">Last Updated</dt>
              <dd className="text-text-dim">{formatTimestamp(profile.updated_at)}</dd>
            </dl>
          </Card>

          <Card className="p-4">
            <h2 className="text-[13.5px] font-bold text-text">RBAC Capabilities</h2>
            <div className="mt-3 flex flex-col gap-2 text-[12px]">
              {[
                { label: 'Manage users & global roles', allowed: profile.capabilities.manage_users },
                { label: 'Assign project ACL memberships', allowed: profile.capabilities.manage_project_acls },
                { label: 'Configure DB-backed static HTML sidebar tools', allowed: profile.capabilities.manage_static_tools },
                { label: 'Create projects', allowed: profile.capabilities.create_projects },
              ].map((cap) => (
                <div key={cap.label} className="flex items-center justify-between rounded border border-line-soft px-3 py-2">
                  <span className="text-text-dim">{cap.label}</span>
                  <Badge tone={cap.allowed ? 'ok' : 'neutral'}>{cap.allowed ? 'Allowed' : 'Restricted'}</Badge>
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-4 lg:col-span-2">
            <h2 className="text-[13.5px] font-bold text-text">Project Access &amp; Permissions</h2>
            <div className="mt-3 divide-y divide-line-soft rounded-md border border-line-soft">
              {profile.project_permissions.length === 0 ? (
                <p className="px-3 py-4 text-center text-[11.5px] text-text-mute">
                  No project access assigned yet. Ask a Super Admin to grant access.
                </p>
              ) : profile.project_permissions.map((perm) => (
                <div key={perm.project_id} className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                  <div>
                    <span className="font-semibold text-text">{perm.project_name}</span>
                    <span className="ml-2 font-mono text-[10.5px] text-text-mute">{perm.project_id}</span>
                  </div>
                  <Badge tone={perm.role.includes('super_admin') || perm.role === 'owner' ? 'accent' : 'info'}>
                    {perm.role}
                  </Badge>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}
    </PageShell>
  );
}
