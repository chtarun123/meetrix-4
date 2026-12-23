import { useEffect, useState } from 'react';
import { Copy, KeyRound, Plus, RefreshCw, Shield, Trash2, UserPlus, Users } from 'lucide-react';
import {
  addMember,
  createWorkspace,
  deleteWorkspace,
  getWorkspace,
  joinWorkspace,
  removeMember,
  rotateJoinCode,
  updateMemberRole,
  updateWorkspace
} from '../lib/api';

const GROUP_ROLES = ['manager', 'lead', 'employee', 'viewer'];
const ROLE_INFO = [
  { role: 'manager', desc: 'Full authority inside this group only: edit/delete group, manage members & roles, invite code, workflows, meetings, reports & finish tasks.' },
  { role: 'lead', desc: 'Manage workflows, upload/delete meetings, approve speakers, edit reports & finish tasks within this group.' },
  { role: 'employee', desc: 'Upload meetings, approve speakers, start/assign tasks & use shared group context.' },
  { role: 'viewer', desc: 'Read-only access to this group\'s meetings, reports, tasks & workflow context.' }
];

export default function GroupPanel({ workspace, currentUser, onWorkspacesChanged, onSelectWorkspace, onError, onNotice }) {
  const [details, setDetails] = useState(null);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupDesc, setNewGroupDesc] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState('employee');
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editingGroup, setEditingGroup] = useState(false);
  const [busy, setBusy] = useState(false);

  const isGroup = workspace?.type === 'group';
  const canManage = ['owner', 'manager'].includes(workspace?.myRole);

  async function loadDetails() {
    if (!workspace?._id) return;
    try {
      setDetails(await getWorkspace(workspace._id));
    } catch (e) {
      onError(e.message);
    }
  }

  useEffect(() => { loadDetails(); }, [workspace?._id]);

  async function handleCreateGroup(e) {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setBusy(true);
    try {
      const created = await createWorkspace({ name: newGroupName.trim(), description: newGroupDesc.trim() });
      setNewGroupName('');
      setNewGroupDesc('');
      onNotice(`Created meeting group "${created.name}".`);
      await onWorkspacesChanged(created._id);
      onSelectWorkspace(created._id);
    } catch (err) {
      onError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleJoinGroup(e) {
    e.preventDefault();
    if (!joinCode.trim()) return;
    setBusy(true);
    try {
      const joined = await joinWorkspace(joinCode.trim());
      setJoinCode('');
      onNotice(`Joined "${joined.name}" as ${joined.myRole}.`);
      await onWorkspacesChanged(joined._id);
      onSelectWorkspace(joined._id);
    } catch (err) {
      onError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMember(e) {
    e.preventDefault();
    if (!memberEmail.trim()) return;
    setBusy(true);
    try {
      const updated = await addMember(workspace._id, memberEmail.trim(), memberRole);
      setDetails(updated);
      setMemberEmail('');
      onNotice(`Added member with role "${memberRole}".`);
      await onWorkspacesChanged(workspace._id);
    } catch (err) {
      onError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRoleChange(userId, role) {
    try {
      const updated = await updateMemberRole(workspace._id, userId, role);
      setDetails(updated);
      onNotice(`Updated member role to "${role}".`);
      await onWorkspacesChanged(workspace._id);
    } catch (err) {
      onError(err.message);
    }
  }

  async function handleRemove(userId, isSelf) {
    try {
      const updated = await removeMember(workspace._id, userId);
      if (isSelf) {
        onNotice(`Left "${workspace.name}".`);
        await onWorkspacesChanged(currentUser.personalWorkspaceId);
        onSelectWorkspace(currentUser.personalWorkspaceId);
      } else {
        setDetails(updated);
        onNotice('Member removed from group.');
        await onWorkspacesChanged(workspace._id);
      }
    } catch (err) {
      onError(err.message);
    }
  }

  async function handleRotateCode() {
    try {
      const updated = await rotateJoinCode(workspace._id);
      setDetails(updated);
      onNotice('Generated a new invite code.');
    } catch (err) {
      onError(err.message);
    }
  }

  async function handleSaveGroup(e) {
    e.preventDefault();
    if (!editName.trim()) return;
    setBusy(true);
    try {
      const updated = await updateWorkspace(workspace._id, { name: editName.trim(), description: editDesc.trim() });
      setDetails(updated);
      setEditingGroup(false);
      onNotice('Group details updated.');
      await onWorkspacesChanged(workspace._id);
    } catch (err) {
      onError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteGroup() {
    if (!window.confirm(`Delete "${workspace.name}" and all its meetings, workflows, and tasks?`)) return;
    setBusy(true);
    try {
      await deleteWorkspace(workspace._id);
      onNotice(`Deleted meeting group "${workspace.name}".`);
      await onWorkspacesChanged(currentUser.personalWorkspaceId);
      onSelectWorkspace(currentUser.personalWorkspaceId);
    } catch (err) {
      onError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function copyCode() {
    if (!details?.joinCode) return;
    navigator.clipboard?.writeText(details.joinCode).then(
      () => onNotice(`Copied invite code ${details.joinCode}.`),
      () => onError('Could not copy invite code.')
    );
  }

  return <div className="panel-stack">
    <div className="report-head compact">
      <div>
        <div className="eyebrow"><Users size={14}/> {isGroup ? 'SHARED MEETING GROUP' : 'TEAM & MEETING GROUPS'}</div>
        <h1>{isGroup ? workspace.name : 'Collaborate in shared databases'}</h1>
        <p className="panel-lead">
          {isGroup
            ? 'All members in this group share the exact same meeting database, workflows, and cross-meeting context.'
            : 'Your personal workspace is private. Create a meeting group or join one with an invite code so your team shares one database and context.'}
        </p>
      </div>
    </div>

    {isGroup && details && <>
      <section className="summary-card">
        <div className="card-heading">
          <div>
            <h2>Group members ({details.members.length})</h2>
            <p>Your role: <span className={`role-badge role-${details.myRole}`}>{details.myRole}</span></p>
          </div>
          {canManage && details.joinCode && <div className="invite-box">
            <span><KeyRound size={12}/> Invite code: <b>{details.joinCode}</b></span>
            <button type="button" className="icon-btn" title="Copy invite code" onClick={copyCode}><Copy size={13}/></button>
            <button type="button" className="icon-btn" title="Rotate invite code" onClick={handleRotateCode}><RefreshCw size={13}/></button>
          </div>}
        </div>

        {canManage && <form className="inline-form" onSubmit={handleAddMember}>
          <input className="text-input" type="email" value={memberEmail} onChange={e => setMemberEmail(e.target.value)} placeholder="Teammate email (must have an account)" required/>
          <select className="owner-select role-select" value={memberRole} onChange={e => setMemberRole(e.target.value)}>
            {GROUP_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
          <button type="submit" className="primary-button small-primary" disabled={busy}><UserPlus size={14}/> Add member</button>
        </form>}

        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table>
            <thead><tr><th>MEMBER</th><th>TITLE</th><th>ROLE</th><th>ACTION</th></tr></thead>
            <tbody>
              {details.members.map(m => {
                const isSelf = String(m.userId) === String(currentUser._id);
                return <tr key={m.userId}>
                  <td><b>{m.name}{isSelf ? ' (you)' : ''}</b><div className="muted-cell">{m.email}</div></td>
                  <td>{m.title || '—'}</td>
                  <td>
                    {canManage ? <select className="owner-select" value={m.role} onChange={e => handleRoleChange(m.userId, e.target.value)}>
                      {GROUP_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
                    </select> : <span className={`role-badge role-${m.role}`}>{m.role}</span>}
                  </td>
                  <td>
                    {(canManage || isSelf) && <button type="button" className="reject-btn" onClick={() => handleRemove(m.userId, isSelf)}>
                      <Trash2 size={12}/> {isSelf ? 'Leave' : 'Remove'}
                    </button>}
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="summary-card">
        <div className="section-kicker"><Shield size={13}/> ROLE PERMISSIONS</div>
        <div className="role-grid">
          {ROLE_INFO.map(info => <div className="role-card" key={info.role}>
            <span className={`role-badge role-${info.role}`}>{info.role}</span>
            <p>{info.desc}</p>
          </div>)}
        </div>
      </section>

      {canManage && <section className="summary-card">
        <div className="card-heading">
          <div>
            <h2>Group settings</h2>
            <p>Every manager in this group shares full authority here—never in other groups.</p>
          </div>
          {!editingGroup && <div className="row-actions">
            <button type="button" className="edit-btn" onClick={() => { setEditName(details.name || ''); setEditDesc(details.description || ''); setEditingGroup(true); }}>Edit details</button>
            <button type="button" className="reject-btn" disabled={busy} onClick={handleDeleteGroup}><Trash2 size={12}/> Delete group</button>
          </div>}
        </div>
        {editingGroup && <form className="stack-form" onSubmit={handleSaveGroup}>
          <input className="text-input" value={editName} onChange={e => setEditName(e.target.value)} placeholder="Group name" required/>
          <input className="text-input" value={editDesc} onChange={e => setEditDesc(e.target.value)} placeholder="Group description"/>
          <div className="row-actions">
            <button type="submit" className="primary-button small-primary" disabled={busy}>Save changes</button>
            <button type="button" className="outline-button" onClick={() => setEditingGroup(false)}>Cancel</button>
          </div>
        </form>}
      </section>}
    </>}

    <div className="two-col-grid">
      <section className="summary-card">
        <div className="card-heading"><div><h2>Create meeting group</h2><p>Starts a new shared database for your team</p></div></div>
        <form onSubmit={handleCreateGroup} className="stack-form">
          <input className="text-input" value={newGroupName} onChange={e => setNewGroupName(e.target.value)} placeholder="e.g. Product Engineering Team" required/>
          <input className="text-input" value={newGroupDesc} onChange={e => setNewGroupDesc(e.target.value)} placeholder="Optional description (e.g. Sprint planning & reviews)"/>
          <button type="submit" className="primary-button small-primary" disabled={busy}><Plus size={14}/> Create group</button>
        </form>
      </section>

      <section className="summary-card">
        <div className="card-heading"><div><h2>Join group by invite code</h2><p>Joins as an employee sharing the group database</p></div></div>
        <form onSubmit={handleJoinGroup} className="stack-form">
          <input className="text-input" value={joinCode} onChange={e => setJoinCode(e.target.value.toUpperCase())} placeholder="e.g. A1B2C3D4" required/>
          <button type="submit" className="outline-button" disabled={busy}><KeyRound size={14}/> Join meeting group</button>
        </form>
      </section>
    </div>
  </div>;
}
