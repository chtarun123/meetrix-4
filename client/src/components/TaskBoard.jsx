import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Check, CheckCircle2, Clock3, ListChecks, Play, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { createTask, deleteTask, getTasks, getWorkspace, updateTask } from '../lib/api';

function fmtDue(dateVal) {
  if (!dateVal) return null;
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export default function TaskBoard({ workspace, currentUser, onOpenMeeting, onTasksChanged, onError, onNotice }) {
  const [tasks, setTasks] = useState([]);
  const [members, setMembers] = useState([]);
  const [filter, setFilter] = useState('all'); // 'all' | 'mine' | 'open' | 'in_progress' | 'overdue' | 'unassigned' | 'done'
  const [newTask, setNewTask] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [deadlineText, setDeadlineText] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState('medium');
  const [busy, setBusy] = useState(false);

  const canContribute = ['owner', 'manager', 'lead', 'employee'].includes(workspace?.myRole);
  const canFinish = ['owner', 'manager', 'lead'].includes(workspace?.myRole);

  async function load() {
    if (!workspace?._id) return;
    try {
      const [taskList, wsDetails] = await Promise.all([getTasks(workspace._id), getWorkspace(workspace._id)]);
      setTasks(taskList);
      setMembers(wsDetails.members || []);
    } catch (err) {
      onError(err.message);
    }
  }

  useEffect(() => { load(); }, [workspace?._id]);

  const counts = useMemo(() => {
    const uid = String(currentUser?._id || '');
    return {
      all: tasks.length,
      mine: tasks.filter(t => String(t.assigneeUserId || '') === uid || (t.ownerName && currentUser?.name && t.ownerName.toLowerCase() === currentUser.name.toLowerCase())).length,
      open: tasks.filter(t => t.status === 'open').length,
      in_progress: tasks.filter(t => t.status === 'in_progress').length,
      overdue: tasks.filter(t => t.overdue).length,
      unassigned: tasks.filter(t => !t.ownerName && !t.assigneeUserId).length,
      done: tasks.filter(t => t.status === 'done').length
    };
  }, [tasks, currentUser]);

  const filtered = useMemo(() => {
    const uid = String(currentUser?._id || '');
    return tasks.filter(t => {
      if (filter === 'mine') return String(t.assigneeUserId || '') === uid || (t.ownerName && currentUser?.name && t.ownerName.toLowerCase() === currentUser.name.toLowerCase());
      if (filter === 'open') return t.status === 'open';
      if (filter === 'in_progress') return t.status === 'in_progress';
      if (filter === 'overdue') return t.overdue;
      if (filter === 'unassigned') return !t.ownerName && !t.assigneeUserId;
      if (filter === 'done') return t.status === 'done';
      return true;
    });
  }, [tasks, filter, currentUser]);

  async function handleCreate(e) {
    e.preventDefault();
    if (!newTask.trim()) return;
    setBusy(true);
    try {
      await createTask({
        workspaceId: workspace._id,
        task: newTask.trim(),
        assigneeUserId: assigneeId || null,
        deadlineText: deadlineText.trim() || null,
        dueDate: dueDate || null,
        priority
      });
      setNewTask('');
      setAssigneeId('');
      setDeadlineText('');
      setDueDate('');
      setPriority('medium');
      onNotice('Task created.');
      await load();
      await onTasksChanged?.();
    } catch (err) {
      onError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleStatus(task, status) {
    try {
      await updateTask(task._id, { status });
      onNotice(status === 'done' ? 'Task marked as finished.' : status === 'in_progress' ? 'Task marked in progress.' : 'Task reopened.');
      await load();
      await onTasksChanged?.();
    } catch (err) {
      onError(err.message);
    }
  }

  async function handleAssign(task, val) {
    try {
      if (!val) await updateTask(task._id, { assigneeUserId: null, ownerName: null });
      else if (val.startsWith('u:')) await updateTask(task._id, { assigneeUserId: val.slice(2) });
      onNotice('Task assignee updated.');
      await load();
      await onTasksChanged?.();
    } catch (err) {
      onError(err.message);
    }
  }

  async function handleDelete(id) {
    try {
      await deleteTask(id);
      onNotice('Task deleted.');
      await load();
      await onTasksChanged?.();
    } catch (err) {
      onError(err.message);
    }
  }

  return <div className="panel-stack">
    <div className="report-head compact">
      <div>
        <div className="eyebrow"><ListChecks size={14}/> {workspace?.type === 'group' ? 'TEAM TASK BOARD' : 'MY WORKSPACE TASKS'}</div>
        <h1>{workspace?.name} — Tasks</h1>
        <p className="panel-lead">
          {canFinish
            ? 'Review all assigned tasks, deadlines, and overdue items. As a manager/lead, you can mark tasks as finished once completed.'
            : 'Track assigned tasks and deadlines. Employees can mark tasks in progress; managers mark tasks as finished once verified.'}
        </p>
      </div>
    </div>

    <div className="task-filters">
      {[
        ['all', 'All'],
        ['mine', 'My tasks'],
        ['open', 'Open'],
        ['in_progress', 'In progress'],
        ['overdue', 'Overdue'],
        ['unassigned', 'Unassigned'],
        ['done', 'Finished']
      ].map(([key, label]) => (
        <button key={key} type="button" className={`filter-pill ${filter === key ? 'active' : ''} ${key === 'overdue' && counts.overdue > 0 ? 'has-overdue' : ''}`} onClick={() => setFilter(key)}>
          {label} <span>{counts[key]}</span>
        </button>
      ))}
    </div>

    {canContribute && <section className="summary-card">
      <div className="section-kicker"><Plus size={13}/> ADD TASK</div>
      <form className="task-create-form" onSubmit={handleCreate}>
        <input className="text-input" value={newTask} onChange={e => setNewTask(e.target.value)} placeholder="Task description (e.g. Finalize API docs)" required/>
        <select className="text-input" value={assigneeId} onChange={e => setAssigneeId(e.target.value)}>
          <option value="">Unassigned</option>
          {members.map(m => <option key={m.userId} value={m.userId}>{m.name} ({m.role})</option>)}
        </select>
        <input className="text-input" value={deadlineText} onChange={e => setDeadlineText(e.target.value)} placeholder="Deadline text (e.g. by Friday)"/>
        <input className="text-input" type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} title="Due date"/>
        <select className="text-input" value={priority} onChange={e => setPriority(e.target.value)}>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <button type="submit" className="primary-button small-primary" disabled={busy}><Plus size={14}/> Add</button>
      </form>
    </section>}

    <section className="summary-card">
      {filtered.length === 0 ? (
        <p className="empty-report">No tasks match this filter yet.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>TASK</th><th>ASSIGNEE</th><th>DEADLINE</th><th>PRIORITY</th><th>STATUS</th><th>ACTIONS</th></tr></thead>
            <tbody>
              {filtered.map(t => (
                <tr key={t._id} className={t.status === 'done' ? 'task-row-done' : ''}>
                  <td>
                    <b className={t.status === 'done' ? 'strike' : ''}>{t.task}</b>
                    {t.meetingId && <div className="muted-cell">From: <button type="button" className="link-btn" onClick={() => onOpenMeeting(t.meetingId)}>{t.meetingTitle || 'Meeting'}</button></div>}
                    {t.ownerBasis && <div className="muted-cell">{t.ownerBasis}</div>}
                  </td>
                  <td>
                    {canContribute ? (
                      <select
                        className={`owner-select ${!t.assigneeUserId && !t.ownerName ? 'is-unassigned' : ''}`}
                        value={t.assigneeUserId ? `u:${t.assigneeUserId}` : ''}
                        onChange={e => handleAssign(t, e.target.value)}
                      >
                        <option value="">{t.ownerName ? `${t.ownerName} (unlinked)` : 'Unassigned'}</option>
                        {members.map(m => <option key={m.userId} value={`u:${m.userId}`}>{m.name}</option>)}
                      </select>
                    ) : (
                      <span>{t.ownerName || 'Unassigned'}</span>
                    )}
                  </td>
                  <td>
                    <div className="deadline-cell">
                      {t.deadlineText || t.dueDate ? (
                        <>
                          <span><CalendarDays size={11}/> {t.deadlineText || fmtDue(t.dueDate)}</span>
                          {t.deadlineText && t.dueDate && <small className="muted-cell">{fmtDue(t.dueDate)}</small>}
                          {t.overdue && <span className="overdue-pill">Overdue</span>}
                        </>
                      ) : (
                        <span className="muted-cell">Not disclosed</span>
                      )}
                    </div>
                  </td>
                  <td><span className={`prio-pill prio-${t.priority || 'medium'}`}>{t.priority || 'medium'}</span></td>
                  <td>
                    <span className={`status-pill status-${t.status}`}>{t.status === 'in_progress' ? 'in progress' : t.status === 'done' ? 'finished' : 'open'}</span>
                    {t.completedByName && <div className="muted-cell">By {t.completedByName}</div>}
                  </td>
                  <td>
                    <div className="row-actions">
                      {t.status !== 'done' && canContribute && t.status !== 'in_progress' && (
                        <button type="button" className="edit-btn" title="Mark in progress" onClick={() => handleStatus(t, 'in_progress')}><Play size={11}/> Start</button>
                      )}
                      {canFinish ? (
                        t.status === 'done' ? (
                          <button type="button" className="outline-button tiny-btn" onClick={() => handleStatus(t, 'open')}><RotateCcw size={11}/> Reopen</button>
                        ) : (
                          <button type="button" className="approve-btn" onClick={() => handleStatus(t, 'done')}><Check size={12}/> Finish</button>
                        )
                      ) : t.status !== 'done' ? (
                        <span className="muted-cell"><Clock3 size={10}/> Mgr sign-off</span>
                      ) : (
                        <span className="done-check"><CheckCircle2 size={13}/></span>
                      )}
                      {canFinish && (
                        <button type="button" className="reject-btn" title="Delete task" onClick={() => handleDelete(t._id)}><Trash2 size={11}/></button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  </div>;
}
