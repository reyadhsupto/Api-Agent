'use client';

import React, { useCallback, useEffect, useState } from 'react';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import {
  Badge, Button, Card, Checkbox, Field, Input, NotFoundState, Notice, Select, Textarea,
} from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { useSession } from '@/context/AuthContext';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

interface UserRecord {
  id: string;
  username: string;
  role: 'super_admin' | 'user';
  is_active: boolean;
  created_at?: string;
}

interface ProjectMemberRecord {
  project_id: string;
  user_id: string;
  username: string;
  global_role: string;
  role: 'owner' | 'editor' | 'viewer';
  created_at?: string;
}

interface StaticPageConfig {
  id: string;
  slug: string;
  title: string;
  hint: string;
  icon: string;
  serial_order: number;
  html_content?: string;
  enabled: boolean;
  project_ids: string[];
}

const TOOL_ICONS = ['file', 'code', 'layers', 'database', 'plug', 'flask', 'pulse', 'info', 'home', 'chat'];

export default function AdminPage() {
  const { projects, selectedProjectId } = useProject();
  const { identity, status: sessionStatus } = useSession();
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [members, setMembers] = useState<ProjectMemberRecord[]>([]);
  const [aclProjectId, setAclProjectId] = useState<string>(selectedProjectId || '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'user' | 'super_admin'>('user');
  const [busy, setBusy] = useState(false);

  const [assignUserId, setAssignUserId] = useState('');
  const [assignRole, setAssignRole] = useState<'owner' | 'editor' | 'viewer'>('editor');
  const [staticPages, setStaticPages] = useState<StaticPageConfig[]>([]);
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [pageSerial, setPageSerial] = useState('1');
  const [pageTitle, setPageTitle] = useState('');
  const [pageSlug, setPageSlug] = useState('');
  const [pageIcon, setPageIcon] = useState('file');
  const [pageHint, setPageHint] = useState('');
  const [pageHtml, setPageHtml] = useState('');
  const [pageEnabled, setPageEnabled] = useState(true);
  const [pageProjectIds, setPageProjectIds] = useState<string[]>([]);

  useEffect(() => {
    if (!aclProjectId && selectedProjectId) setAclProjectId(selectedProjectId);
  }, [aclProjectId, selectedProjectId]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, pages] = await Promise.all([
        api.get<UserRecord[]>('/api/v1/admin/users'),
        api.get<StaticPageConfig[]>('/api/v1/admin/static-pages').catch(() => []),
      ]);
      setUsers(Array.isArray(list) ? list : []);
      setStaticPages(Array.isArray(pages) ? pages : []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Admin access required.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMembers = useCallback(async (projectId: string) => {
    if (!projectId) {
      setMembers([]);
      return;
    }
    try {
      const list = await api.get<ProjectMemberRecord[]>(`/api/v1/admin/projects/${encodeURIComponent(projectId)}/members`);
      setMembers(Array.isArray(list) ? list : []);
    } catch {
      setMembers([]);
    }
  }, []);

  useEffect(() => {
    if (sessionStatus === 'ready' && identity?.role === 'super_admin') void loadUsers();
  }, [identity?.role, loadUsers, sessionStatus]);

  useEffect(() => {
    if (sessionStatus === 'ready' && identity?.role === 'super_admin' && aclProjectId) void loadMembers(aclProjectId);
  }, [aclProjectId, identity?.role, loadMembers, sessionStatus]);

  if (sessionStatus === 'ready' && identity?.role !== 'super_admin') {
    return <PageShell><NotFoundState /></PageShell>;
  }

  const createUser = async () => {
    if (!newUsername.trim() || newPassword.length < 6) {
      showToast('Username and a password of at least 6 characters are required.', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.post('/api/v1/admin/users', {
        username: newUsername.trim(),
        password: newPassword,
        role: newRole,
      });
      setNewUsername('');
      setNewPassword('');
      await loadUsers();
      showToast('User created.', 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not create user.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (user: UserRecord) => {
    try {
      await api.put(`/api/v1/admin/users/${user.id}`, { is_active: !user.is_active });
      await loadUsers();
      showToast(`${user.username} ${user.is_active ? 'disabled' : 'enabled'}.`, 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Update failed.', 'error');
    }
  };

  const changeUserRole = async (user: UserRecord, role: 'user' | 'super_admin') => {
    try {
      await api.put(`/api/v1/admin/users/${user.id}`, { role });
      await loadUsers();
      showToast(`Updated ${user.username} role to ${role}.`, 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Role update failed.', 'error');
    }
  };

  const assignMember = async () => {
    if (!aclProjectId || !assignUserId) return;
    try {
      await api.put(`/api/v1/admin/projects/${encodeURIComponent(aclProjectId)}/members`, {
        user_id: assignUserId,
        role: assignRole,
      });
      await loadMembers(aclProjectId);
      showToast('Project access updated.', 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not assign member.', 'error');
    }
  };

  const removeMember = async (userId: string) => {
    if (!aclProjectId) return;
    try {
      await api.delete(`/api/v1/admin/projects/${encodeURIComponent(aclProjectId)}/members/${encodeURIComponent(userId)}`);
      await loadMembers(aclProjectId);
      showToast('Project access removed.', 'success');
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not remove member.', 'error');
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Admin & Project ACL"
        description="Manage RBAC user accounts and project-level access control."
      />
      {loading ? (
        <PageLoadingSkeleton layout="dashboard" />
      ) : error ? (
        <Notice tone="bad">{error}</Notice>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { label: 'Accounts', value: users.length, detail: 'All registered users' },
              { label: 'Active', value: users.filter((user) => user.is_active).length, detail: 'Can sign in' },
              { label: 'Super admins', value: users.filter((user) => user.role === 'super_admin').length, detail: 'Global administrators' },
              { label: 'Project memberships', value: members.length, detail: aclProjectId ? 'Selected project' : 'No project selected' },
            ].map((stat) => (
              <Card key={stat.label} tone="quiet" className="relative overflow-hidden p-3">
                <span className="absolute inset-y-0 left-0 w-1 bg-accent" aria-hidden="true" />
                <span className="block text-[10px] font-semibold uppercase tracking-[0.08em] text-text-mute">{stat.label}</span>
                <span className="mt-1 block text-2xl font-bold leading-none text-text">{stat.value}</span>
                <span className="mt-1 block text-[10.5px] text-text-dim">{stat.detail}</span>
              </Card>
            ))}
          </div>
          <div className="grid gap-4 xl:grid-cols-[1.1fr_.9fr]">
          <Card className="p-4">
            <h2 className="text-[13.5px] font-bold text-text">Users</h2>
            <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto] items-end">
              <Field label="Username">
                <Input value={newUsername} onChange={(e) => setNewUsername(e.target.value)} placeholder="qa_engineer" />
              </Field>
              <Field label="Password">
                <Input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Min 6 chars" />
              </Field>
              <Field label="Role">
                <Select value={newRole} onChange={(e) => setNewRole(e.target.value as 'user' | 'super_admin')}>
                  <option value="user">User</option>
                  <option value="super_admin">Super Admin</option>
                </Select>
              </Field>
              <Button tone="primary" small disabled={busy} onClick={() => void createUser()}>Add user</Button>
            </div>
            <div className="aa-scroll mt-4 overflow-x-auto rounded-md border border-line-soft">
              <table className="w-full min-w-[640px] text-left text-[11.5px]">
                <thead className="bg-panel-alt text-[9.5px] uppercase tracking-[0.08em] text-text-mute">
                  <tr><th className="px-3 py-2">Account</th><th className="px-3 py-2">Role</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Created</th><th className="px-3 py-2 text-right">Actions</th></tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {users.map((u) => (
                    <tr key={u.id} className="hover:bg-hover/50">
                      <td className="px-3 py-2.5 font-semibold text-text">{u.username}</td>
                      <td className="px-3 py-2.5">
                        <Select aria-label={`Role for ${u.username}`} value={u.role} onChange={(e) => void changeUserRole(u, e.target.value as 'user' | 'super_admin')} className="h-7 w-32 text-[10.5px]">
                          <option value="user">User</option><option value="super_admin">Super Admin</option>
                        </Select>
                      </td>
                      <td className="px-3 py-2.5"><Badge tone={u.is_active ? 'ok' : 'bad'}>{u.is_active ? 'Active' : 'Disabled'}</Badge></td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-text-mute">{formatTimestamp(u.created_at)}</td>
                      <td className="px-3 py-2.5 text-right"><Button small onClick={() => void toggleActive(u)}>{u.is_active ? 'Disable' : 'Enable'}</Button></td>
                    </tr>
                  ))}
                  {users.length === 0 ? <tr><td colSpan={5} className="px-3 py-8 text-center text-text-mute">No user accounts yet.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </Card>

          <Card className="p-4">
            <h2 className="text-[13.5px] font-bold text-text">Project Access Control (ACL)</h2>
            <p className="mt-1 text-[11px] text-text-mute">
              Super Admins always have full access. Assign regular users as Owner, Editor, or Viewer per project.
            </p>
            <div className="mt-3">
              <Field label="Project">
                <Select value={aclProjectId} onChange={(e) => setAclProjectId(e.target.value)}>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto_auto] items-end">
              <Field label="User">
                <Select value={assignUserId} onChange={(e) => setAssignUserId(e.target.value)}>
                  <option value="">Select user...</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>{u.username} ({u.role})</option>
                  ))}
                </Select>
              </Field>
              <Field label="Project Role">
                <Select value={assignRole} onChange={(e) => setAssignRole(e.target.value as 'owner' | 'editor' | 'viewer')}>
                  <option value="owner">Owner</option>
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                </Select>
              </Field>
              <Button tone="primary" small disabled={!assignUserId || !aclProjectId} onClick={() => void assignMember()}>
                Grant access
              </Button>
            </div>
            <div className="aa-scroll mt-4 overflow-x-auto rounded-md border border-line-soft">
              {members.length === 0 ? (
                <p className="px-3 py-4 text-center text-[11px] text-text-mute">No explicit project members assigned.</p>
              ) : (
                <table className="w-full min-w-[520px] text-left text-[11.5px]">
                  <thead className="bg-panel-alt text-[9.5px] uppercase tracking-[0.08em] text-text-mute"><tr><th className="px-3 py-2">User</th><th className="px-3 py-2">Global role</th><th className="px-3 py-2">Project role</th><th className="px-3 py-2">Granted</th><th className="px-3 py-2 text-right">Action</th></tr></thead>
                  <tbody className="divide-y divide-line-soft">
                    {members.map((m) => (
                      <tr key={m.user_id} className="hover:bg-hover/50">
                        <td className="px-3 py-2.5 font-semibold text-text">{m.username}</td>
                        <td className="px-3 py-2.5 text-text-dim">{m.global_role}</td>
                        <td className="px-3 py-2.5"><Badge tone={m.role === 'owner' ? 'accent' : m.role === 'editor' ? 'info' : 'neutral'}>{m.role}</Badge></td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-text-mute">{formatTimestamp(m.created_at)}</td>
                        <td className="px-3 py-2.5 text-right"><Button small tone="danger" onClick={() => void removeMember(m.user_id)}>Remove</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </Card>
          </div>

          <Card className="p-4 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[13.5px] font-bold text-text">Dynamic Sidebar Tools (DB-Backed HTML Pages)</h2>
                <p className="mt-0.5 text-[11px] text-text-mute">
                  Upload or paste standalone HTML pages stored in PostgreSQL, set their serial order, name, icon, and associate them with projects (only users with access to those projects can view them).
                </p>
              </div>
              {editingPageId ? (
                <Button
                  small
                  onClick={() => {
                    setEditingPageId(null);
                    setPageSerial(String(staticPages.length + 1));
                    setPageTitle('');
                    setPageSlug('');
                    setPageIcon('file');
                    setPageHint('');
                    setPageHtml('');
                    setPageEnabled(true);
                    setPageProjectIds([]);
                  }}
                >
                  Cancel edit
                </Button>
              ) : null}
            </div>

            <div className="mt-3 grid gap-2.5 rounded-md border border-line-soft bg-panel-alt p-3">
              <div className="grid gap-2 sm:grid-cols-[5.5rem_1fr_1fr_8rem_auto]">
                <Field label="Serial #">
                  <Input
                    type="number"
                    value={pageSerial}
                    onChange={(e) => setPageSerial(e.target.value)}
                    placeholder="1"
                  />
                </Field>
                <Field label="Name / Title">
                  <Input
                    value={pageTitle}
                    onChange={(e) => setPageTitle(e.target.value)}
                    placeholder="e.g. Food Calculator"
                  />
                </Field>
                <Field label="Slug (optional)">
                  <Input
                    value={pageSlug}
                    onChange={(e) => setPageSlug(e.target.value)}
                    placeholder="food-calculator"
                  />
                </Field>
                <Field label="Sidebar Icon">
                  <Select value={pageIcon} onChange={(e) => setPageIcon(e.target.value)}>
                    {TOOL_ICONS.map((iconName) => (
                      <option key={iconName} value={iconName}>{iconName}</option>
                    ))}
                  </Select>
                </Field>
                <div className="flex items-end pb-1.5">
                  <label className="inline-flex items-center gap-1.5 text-[11.5px] text-text">
                    <Checkbox checked={pageEnabled} onChange={(e) => setPageEnabled(e.target.checked)} />
                    Enabled
                  </label>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                <Field label="Description / Hint">
                  <Input
                    value={pageHint}
                    onChange={(e) => setPageHint(e.target.value)}
                    placeholder="Short subtitle shown in the sidebar"
                  />
                </Field>
                <Field label="Upload .html file">
                  <input
                    type="file"
                    accept=".html,.htm,text/html"
                    className="block h-9 text-[11.5px] text-text-dim file:mr-2 file:rounded file:border file:border-line file:bg-panel file:px-2.5 file:py-1 file:text-[11px] file:font-semibold file:text-text"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const text = await file.text();
                      setPageHtml(text);
                      if (!pageTitle.trim()) {
                        setPageTitle(file.name.replace(/\.html?$/i, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));
                      }
                      if (!pageSlug.trim()) {
                        setPageSlug(file.name.replace(/\.html?$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-'));
                      }
                    }}
                  />
                </Field>
              </div>

              <Field label="HTML Content (paste or loaded from file)">
                <Textarea
                  rows={6}
                  spellCheck={false}
                  className="font-mono text-[11px]"
                  value={pageHtml}
                  onChange={(e) => setPageHtml(e.target.value)}
                  placeholder="<!doctype html><html><body>...</body></html>"
                />
              </Field>

              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-[11px] font-semibold text-text-mute">Associate with projects:</span>
                {projects.map((proj) => {
                  const checked = pageProjectIds.includes(proj.id);
                  return (
                    <label key={proj.id} className="inline-flex items-center gap-1 text-[11.5px] text-text-dim">
                      <Checkbox
                        checked={checked}
                        onChange={(e) => {
                          setPageProjectIds((prev) => (
                            e.target.checked ? [...prev, proj.id] : prev.filter((id) => id !== proj.id)
                          ));
                        }}
                      />
                      {proj.name}
                    </label>
                  );
                })}
                {pageProjectIds.length === 0 ? <Badge tone="neutral">All projects</Badge> : null}
                <Button
                  tone="primary"
                  small
                  className="ml-auto"
                  disabled={busy || !pageTitle.trim() || !pageHtml.trim()}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const payload = {
                        serial_order: Number(pageSerial) || 100,
                        title: pageTitle.trim(),
                        slug: pageSlug.trim() || pageTitle.trim(),
                        icon: pageIcon,
                        hint: pageHint.trim(),
                        html_content: pageHtml,
                        enabled: pageEnabled,
                        project_ids: pageProjectIds,
                      };
                      if (editingPageId) {
                        await api.put(`/api/v1/admin/static-pages/${encodeURIComponent(editingPageId)}`, payload);
                        showToast('Static HTML page updated.', 'success');
                      } else {
                        await api.post('/api/v1/admin/static-pages', payload);
                        showToast('Static HTML page created.', 'success');
                      }
                      setEditingPageId(null);
                      setPageSerial(String(staticPages.length + 2));
                      setPageTitle('');
                      setPageSlug('');
                      setPageIcon('file');
                      setPageHint('');
                      setPageHtml('');
                      setPageEnabled(true);
                      setPageProjectIds([]);
                      await loadUsers();
                    } catch (caught) {
                      showToast(caught instanceof Error ? caught.message : 'Could not save static HTML page.', 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {editingPageId ? 'Update HTML page' : 'Save HTML page'}
                </Button>
              </div>
            </div>

            {staticPages.length === 0 ? (
              <p className="mt-3 rounded-md border border-line-soft px-3 py-4 text-center text-[11.5px] text-text-mute">
                No DB-backed static HTML pages configured yet.
              </p>
            ) : (
              <div className="mt-3 divide-y divide-line-soft rounded-md border border-line-soft">
                {staticPages.map((page) => (
                  <div key={page.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="neutral">#{page.serial_order}</Badge>
                        <span className="font-semibold text-text">{page.title}</span>
                        <span className="font-mono text-[10.5px] text-text-mute">/{page.slug}</span>
                        <Badge tone="info">{page.icon}</Badge>
                        <Badge tone={page.enabled ? 'ok' : 'bad'}>{page.enabled ? 'Enabled' : 'Disabled'}</Badge>
                      </div>
                      <p className="mt-0.5 text-[11px] text-text-dim">
                        {page.hint || 'No description'} · Projects:{' '}
                        {page.project_ids.length === 0
                          ? 'All'
                          : page.project_ids.map((pid) => projects.find((p) => p.id === pid)?.name || pid.slice(0, 8)).join(', ')}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        small
                        onClick={() => {
                          setEditingPageId(page.id);
                          setPageSerial(String(page.serial_order));
                          setPageTitle(page.title);
                          setPageSlug(page.slug);
                          setPageIcon(page.icon || 'file');
                          setPageHint(page.hint || '');
                          setPageHtml(page.html_content || '');
                          setPageEnabled(page.enabled);
                          setPageProjectIds(page.project_ids || []);
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        small
                        tone="danger"
                        onClick={async () => {
                          try {
                            await api.delete(`/api/v1/admin/static-pages/${encodeURIComponent(page.id)}`);
                            await loadUsers();
                            showToast('Static HTML page deleted.', 'success');
                          } catch (caught) {
                            showToast(caught instanceof Error ? caught.message : 'Delete failed.', 'error');
                          }
                        }}
                      >
                        Delete
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
    </PageShell>
  );
}
