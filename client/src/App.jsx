import { useEffect, useMemo, useState } from 'react';
import {
  AudioLines,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock3,
  FileAudio,
  FileText,
  GitCompareArrows,
  History,
  ListChecks,
  LoaderCircle,
  Lock,
  LogOut,
  Mic2,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Users,
  Video,
  X
} from 'lucide-react';
import {
  acceptSummary,
  analyzeTranscript,
  deleteMeeting,
  editSummary,
  extractMeetingTasks,
  getMe,
  getMeeting,
  getMeetings,
  getMyTasks,
  getSavedWorkspaceId,
  getToken,
  getWorkspaces,
  regenerateSummary,
  setSavedWorkspaceId,
  setToken,
  setUnauthorizedHandler,
  suggestSpeakers,
  updateReport,
  updateSpeakers,
  updateTask,
  uploadMeeting
} from './lib/api';
import AuthScreen from './components/AuthScreen';
import GroupPanel from './components/GroupPanel';
import TaskBoard from './components/TaskBoard';
import TimelinePanel from './components/TimelinePanel';

function formatDate(value) { return value ? new Date(value).toLocaleString() : 'Just now'; }
function speakerLabel(id, mapping = {}) { return mapping?.[id] || id?.replace('speaker_', 'Speaker ') || 'Unknown speaker'; }
function displayOwner(owner, mapping = {}) {
  if (!owner) return 'Unassigned';
  if (mapping?.[owner]) return mapping[owner];
  const m = String(owner).trim().match(/^speaker[\s_-]*(\d+)$/i);
  if (m) return mapping?.[`speaker_${m[1]}`] || `Speaker ${m[1]}`;
  return owner;
}
function formatTimestamp(seconds, sourceType) {
  if (!Number.isFinite(seconds)) return '—';
  if (sourceType === 'transcript' && seconds === 0) return '—';
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}
function initials(name = '') {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || 'MX';
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState('');
  const [view, setView] = useState('meetings'); // 'meetings' | 'tasks' | 'timeline' | 'groups'

  const [meetings, setMeetings] = useState([]);
  const [myTasksData, setMyTasksData] = useState({ tasks: [], counts: { total: 0, open: 0, inProgress: 0, overdue: 0, done: 0 } });
  const [selected, setSelected] = useState(null);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState('');
  const [transcript, setTranscript] = useState('');
  const [mode, setMode] = useState('file');
  const [multichannel, setMultichannel] = useState(false);
  const [useContext, setUseContext] = useState(true);
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [extractingTasks, setExtractingTasks] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const activeWorkspace = useMemo(
    () => workspaces.find(w => String(w._id) === String(activeWorkspaceId)) || null,
    [workspaces, activeWorkspaceId]
  );
  const myRole = activeWorkspace?.myRole || 'viewer';
  const canContribute = ['owner', 'manager', 'lead', 'employee'].includes(myRole);
  const canFinishTasks = ['owner', 'manager', 'lead'].includes(myRole);
  const canDelete = ['owner', 'manager', 'lead'].includes(myRole);

  function signOut(message = '') {
    setToken('');
    setSavedWorkspaceId('');
    setUser(null);
    setWorkspaces([]);
    setActiveWorkspaceId('');
    setMeetings([]);
    setSelected(null);
    setView('meetings');
    setNotice('');
    setError(message);
  }

  useEffect(() => {
    setUnauthorizedHandler(() => signOut('Your session expired. Please sign in again.'));
    if (!getToken()) { setAuthReady(true); return; }
    getMe()
      .then(({ user: me, workspaces: ws }) => {
        setUser(me);
        setWorkspaces(ws);
        const saved = getSavedWorkspaceId();
        const match = ws.find(w => String(w._id) === String(saved));
        const nextId = match ? match._id : (me.personalWorkspaceId || ws[0]?._id || '');
        setActiveWorkspaceId(nextId);
        setSavedWorkspaceId(nextId);
      })
      .catch(() => setToken(''))
      .finally(() => setAuthReady(true));
  }, []);

  async function refreshWorkspaces(preferId = '') {
    const ws = await getWorkspaces();
    setWorkspaces(ws);
    if (preferId && ws.some(w => String(w._id) === String(preferId))) {
      setActiveWorkspaceId(preferId);
      setSavedWorkspaceId(preferId);
    } else if (!ws.some(w => String(w._id) === String(activeWorkspaceId))) {
      const fallback = user?.personalWorkspaceId || ws[0]?._id || '';
      setActiveWorkspaceId(fallback);
      setSavedWorkspaceId(fallback);
    }
  }

  async function refreshMyTasks() {
    if (!getToken()) return;
    try {
      setMyTasksData(await getMyTasks());
    } catch { /* silent on initial */ }
  }

  async function refreshWorkspaceData(wsId = activeWorkspaceId) {
    if (!wsId) return;
    try {
      const mList = await getMeetings(wsId);
      setMeetings(mList);
      refreshMyTasks();
    } catch (e) { setError(e.message); }
  }

  useEffect(() => {
    if (!user || !activeWorkspaceId) return;
    setSelected(null);
    refreshWorkspaceData(activeWorkspaceId);
  }, [user?._id, activeWorkspaceId]);

  function handleAuthenticated({ token, user: me, workspaces: ws }) {
    setToken(token);
    setUser(me);
    setWorkspaces(ws);
    const nextId = me.personalWorkspaceId || ws[0]?._id || '';
    setActiveWorkspaceId(nextId);
    setSavedWorkspaceId(nextId);
    setView('meetings');
    setError('');
    setNotice(`Welcome, ${me.name}!`);
  }

  function switchWorkspace(wsId) {
    if (String(wsId) === String(activeWorkspaceId)) return;
    setActiveWorkspaceId(wsId);
    setSavedWorkspaceId(wsId);
    setSelected(null);
    setNotice('');
    setError('');
  }

  async function openMeeting(id) {
    try {
      setSelected(await getMeeting(id));
      setView('meetings');
      setNotice('');
    } catch (e) { setError(e.message); }
  }

  async function handleDeleteMeeting(id) {
    try {
      await deleteMeeting(id);
      setSelected(null);
      setNotice('Meeting deleted.');
      await refreshWorkspaceData();
    } catch (e) { setError(e.message); }
  }

  async function submit(e) {
    e.preventDefault();
    if (!canContribute) { setError('Your role is read-only in this group.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      let meeting;
      if (mode === 'file') {
        if (!file) throw new Error('Choose an audio or video file first.');
        const form = new FormData();
        form.append('file', file);
        form.append('title', title || file.name);
        form.append('workspaceId', activeWorkspaceId);
        form.append('useContext', String(useContext));
        if (multichannel) form.append('multichannel', 'true');
        meeting = await uploadMeeting(form);
      } else {
        if (!transcript.trim()) throw new Error('Paste a transcript first.');
        meeting = await analyzeTranscript({
          workspaceId: activeWorkspaceId,
          useContext,
          title: title || 'Pasted transcript',
          transcript
        });
      }
      setSelected(meeting);
      const taskCount = meeting.report?.actionItems?.length || 0;
      setNotice(taskCount > 0 ? `Meeting processed — auto-generated ${taskCount} task${taskCount === 1 ? '' : 's'}.` : 'Meeting processed and saved to this workspace database.');
      setFile(null); setTranscript(''); setTitle(''); setMultichannel(false);
      await refreshWorkspaceData();
    } catch (e) {
      setError(e.message);
      refreshWorkspaceData();
    } finally { setBusy(false); }
  }

  async function saveSpeakerNames(mapping, rejectedIds = []) {
    try {
      const updated = await updateSpeakers(selected._id, mapping, rejectedIds);
      setSelected(updated);
      const count = Object.keys(mapping || {}).length;
      if (count > 0) setNotice(`Approved ${count} speaker name${count > 1 ? 's' : ''} and synced action items.`);
      else if (rejectedIds.length > 0) setNotice('Suggestion dismissed. Enter the correct name manually.');
      await refreshWorkspaceData();
    } catch (e) { setError(e.message); }
  }

  async function runSuggestSpeakers() {
    if (!selected) return;
    setSuggesting(true); setError('');
    try {
      const updated = await suggestSpeakers(selected._id);
      setSelected(updated);
      const pending = Object.entries(updated.speakerSuggestions || {}).filter(([id, s]) => s?.status === 'pending' && !updated.speakers?.[id]);
      setNotice(pending.length ? `Found ${pending.length} speaker name suggestion${pending.length > 1 ? 's' : ''} to review.` : 'No new speaker name clues were found in the transcript.');
    } catch (e) { setError(e.message); }
    finally { setSuggesting(false); }
  }

  async function runExtractTasks() {
    if (!selected) return;
    setExtractingTasks(true); setError('');
    try {
      const { meeting, addedCount } = await extractMeetingTasks(selected._id);
      setSelected(meeting);
      await refreshMyTasks();
      setNotice(addedCount > 0 ? `Auto-generated ${addedCount} new task${addedCount === 1 ? '' : 's'} from this meeting.` : 'No additional missed tasks found in this meeting.');
    } catch (e) { setError(e.message); }
    finally { setExtractingTasks(false); }
  }

  async function handleMyTaskStatus(task, status) {
    try {
      await updateTask(task._id, { status });
      setNotice(status === 'done' ? 'Task marked as finished.' : status === 'in_progress' ? 'Task marked in progress.' : 'Task reopened.');
      await refreshMyTasks();
      if (selected && String(selected._id) === String(task.meetingId)) {
        setSelected(await getMeeting(selected._id));
      }
    } catch (e) { setError(e.message); }
  }

  async function handleAcceptSummary() {
    if (!selected) return;
    try {
      const updated = await acceptSummary(selected._id);
      setSelected(updated);
      setNotice('Summary accepted and saved to rolling workspace memory.');
    } catch (e) { setError(e.message); }
  }

  async function handleEditSummary(payload) {
    if (!selected) return false;
    try {
      const updated = await editSummary(selected._id, payload);
      setSelected(updated);
      setNotice('Summary updated, accepted, and synced to rolling memory.');
      return true;
    } catch (e) { setError(e.message); return false; }
  }

  async function handleRegenerateSummary(promptText) {
    if (!selected) return false;
    try {
      const updated = await regenerateSummary(selected._id, promptText);
      setSelected(updated);
      setNotice('Summary regenerated from your prompt. Review and click Accept if satisfied.');
      return true;
    } catch (e) { setError(e.message); return false; }
  }

  async function saveActionStatus(index, nextStatus) {
    try {
      const nextActions = (selected.report?.actionItems || []).map((item, i) =>
        i === index ? { ...item, status: nextStatus } : item
      );
      const updated = await updateReport(selected._id, { ...selected.report, actionItems: nextActions });
      setSelected(updated);
      setNotice(nextStatus === 'done' ? 'Action item marked as finished.' : 'Action item updated.');
      await refreshMyTasks();
    } catch (e) { setError(e.message); }
  }

  async function saveActionOwner(index, nextOwner, nextSpeakerId = null) {
    try {
      const nextActions = (selected.report?.actionItems || []).map((item, i) =>
        i === index
          ? {
              ...item,
              owner: nextOwner || null,
              owner_speaker_id: nextSpeakerId || null,
              assigneeUserId: null,
              owner_confidence: nextOwner ? 'explicit' : 'unassigned',
              owner_basis: nextOwner ? 'Manually assigned during review.' : 'Unassigned during review.'
            }
          : item
      );
      const nextReport = { ...selected.report, actionItems: nextActions };
      const updated = await updateReport(selected._id, nextReport);
      setSelected(updated);
      setNotice(nextOwner ? `Assigned owner to ${nextOwner}.` : 'Action item set to Unassigned.');
      await refreshMyTasks();
    } catch (e) {
      setError(e.message);
    }
  }

  const speakerIds = useMemo(() => [...new Set((selected?.segments || []).map(s => s.speaker).filter(Boolean))], [selected]);
  const speakerColors = useMemo(() => Object.fromEntries(speakerIds.map((id, i) => [id, i % 4])), [speakerIds]);
  const pendingSuggestions = useMemo(
    () =>
      speakerIds
        .map(id => [id, selected?.speakerSuggestions?.[id]])
        .filter(([id, s]) => s?.status === 'pending' && s?.name && !selected?.speakers?.[id]),
    [speakerIds, selected]
  );
  const hasUnmappedSpeakers = useMemo(() => speakerIds.some(id => !selected?.speakers?.[id]), [speakerIds, selected]);
  const stats = selected?.report;

  if (!authReady) {
    return <div className="auth-shell"><div className="loading-center"><LoaderCircle className="spin" size={26}/> Loading Meetrix...</div></div>;
  }
  if (!user) {
    return <AuthScreen onAuthenticated={handleAuthenticated}/>;
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-icon"><AudioLines size={22}/></div><div><b>Meetrix</b><small>MEETING INTELLIGENCE</small></div></div>

      <div className="side-label">ACTIVE DATABASE</div>
      <div className="ws-switcher">
        <select
          className="ws-select"
          value={activeWorkspaceId}
          onChange={e => switchWorkspace(e.target.value)}
          aria-label="Switch workspace database"
        >
          {workspaces.map(w => (
            <option key={w._id} value={w._id}>
              {w.type === 'personal' ? `🔒 ${w.name}` : `👥 ${w.name} (${w.myRole})`}
            </option>
          ))}
        </select>
        {activeWorkspace && (
          <div className="ws-meta">
            <span>{activeWorkspace.type === 'personal' ? <><Lock size={11}/> Private DB</> : <><Users size={11}/> Shared ({activeWorkspace.memberCount})</>}</span>
            <span className={`role-badge role-${myRole}`}>{myRole}</span>
          </div>
        )}
      </div>

      {canContribute && <button type="button" className="new-button" onClick={() => { setSelected(null); setView('meetings'); setError(''); setNotice(''); }}><Plus size={17}/> New meeting</button>}

      <div className="side-label">WORKSPACE</div>
      <button type="button" className={`side-link nav-btn ${view === 'meetings' ? 'active' : ''}`} onClick={() => setView('meetings')}><Sparkles size={16}/> Meetings</button>
      <button type="button" className={`side-link nav-btn ${view === 'tasks' ? 'active' : ''}`} onClick={() => setView('tasks')}>
        <ListChecks size={16}/> Tasks
        {(myTasksData.counts.open + myTasksData.counts.inProgress) > 0 && <span className="nav-count">{myTasksData.counts.open + myTasksData.counts.inProgress}</span>}
      </button>
      <button type="button" className={`side-link nav-btn ${view === 'timeline' ? 'active' : ''}`} onClick={() => setView('timeline')}><GitCompareArrows size={16}/> Timeline</button>
      <button type="button" className={`side-link nav-btn ${view === 'groups' ? 'active' : ''}`} onClick={() => setView('groups')}><Users size={16}/> Team & groups</button>

      <div className="side-label recent-label">RECENT MEETINGS</div>
      <div className="meeting-list">
        {meetings.map(m => (
          <button type="button" key={m._id} className={`meeting-link ${view === 'meetings' && selected?._id === m._id ? 'chosen' : ''}`} onClick={() => openMeeting(m._id)}>
            <span className="meeting-dot"/>
            <span className="meeting-link-text">{m.title}<small>{formatDate(m.createdAt)}</small></span>
          </button>
        ))}
        {meetings.length === 0 && <p className="empty-side">No meetings in this database yet.</p>}
      </div>

      <div className="sidebar-foot">
        <div className="avatar">{initials(user.name)}</div>
        <div className="user-foot-text"><b>{user.name}</b><small>{user.title || user.email}</small></div>
        <button type="button" className="icon-btn logout-btn" title="Sign out" onClick={() => signOut()}><LogOut size={15}/></button>
      </div>
    </aside>

    <main className="main-content">
      <header className="topbar">
        <div className="crumb">
          {activeWorkspace?.name || 'Workspace'} <ChevronRight size={14}/> <b>{view === 'groups' ? 'Team & groups' : view === 'tasks' ? 'Tasks' : view === 'timeline' ? 'Decision timeline' : selected ? 'Meeting report' : 'Overview'}</b>
        </div>
        <div className="top-status">
          <span className={`role-badge role-${myRole}`}>{myRole}</span>
          <span className="status-pulse"/> {activeWorkspace?.type === 'group' ? 'Shared DB' : 'Private DB'}
        </div>
      </header>

      <div className="page-wrap">
        {view === 'groups' ? (
          <GroupPanel
            workspace={activeWorkspace}
            currentUser={user}
            onWorkspacesChanged={refreshWorkspaces}
            onSelectWorkspace={switchWorkspace}
            onError={setError}
            onNotice={setNotice}
          />
        ) : view === 'tasks' ? (
          <TaskBoard
            workspace={activeWorkspace}
            currentUser={user}
            onOpenMeeting={openMeeting}
            onTasksChanged={refreshMyTasks}
            onError={setError}
            onNotice={setNotice}
          />
        ) : view === 'timeline' ? (
          <TimelinePanel
            workspace={activeWorkspace}
            onOpenMeeting={openMeeting}
            onError={setError}
          />
        ) : !selected ? <>
          <section className="hero"><div className="eyebrow"><Sparkles size={14}/> {activeWorkspace?.type === 'group' ? `SHARED GROUP · ${activeWorkspace.name.toUpperCase()}` : 'YOUR PRIVATE WORKSPACE'}</div><h1>Turn conversations<br/><span>into clear next steps.</span></h1><p>Upload a recording or paste a transcript. Meetrix stores every meeting in this database and carries forward context, workflows, and open actions into future meetings.</p></section>

          <section className="summary-card todo-home-card">
            <div className="card-heading">
              <div>
                <h2>My To-Do Tasks ({myTasksData.counts.open + myTasksData.counts.inProgress})</h2>
                <p>
                  {myTasksData.counts.overdue > 0 ? <span className="overdue-inline">{myTasksData.counts.overdue} overdue · </span> : null}
                  {myTasksData.counts.done} finished · Across your personal database & all meeting groups
                </p>
              </div>
              <button type="button" className="outline-button small-btn" onClick={() => setView('tasks')}><ListChecks size={13}/> Team task board</button>
            </div>
            {myTasksData.tasks.filter(t => t.status !== 'done').length === 0 ? (
              <p className="empty-report" style={{ marginTop: 12 }}>You have no pending assigned tasks right now.</p>
            ) : (
              <div className="todo-list">
                {myTasksData.tasks.filter(t => t.status !== 'done').slice(0, 8).map(t => (
                  <div className={`todo-row ${t.overdue ? 'is-overdue' : ''}`} key={t._id}>
                    <div className="todo-main">
                      <b>{t.task}</b>
                      <div className="todo-meta">
                        <span className={`prio-pill prio-${t.priority || 'medium'}`}>{t.priority || 'medium'}</span>
                        <span className={`status-pill status-${t.status}`}>{t.status === 'in_progress' ? 'in progress' : 'open'}</span>
                        {t.deadlineText && <span><CalendarDays size={11}/> {t.deadlineText}</span>}
                        {t.overdue && <span className="overdue-pill">Overdue</span>}
                        {t.workspaceName && <span className="ws-chip">{t.workspaceName}</span>}
                        {t.meetingId && <button type="button" className="link-btn" onClick={() => openMeeting(t.meetingId)}>{t.meetingTitle || 'Meeting'}</button>}
                      </div>
                    </div>
                    <div className="row-actions">
                      {t.status === 'open' && t.myRole !== 'viewer' && (
                        <button type="button" className="edit-btn" onClick={() => handleMyTaskStatus(t, 'in_progress')}><Play size={11}/> Start</button>
                      )}
                      {t.canFinish ? (
                        <button type="button" className="approve-btn" onClick={() => handleMyTaskStatus(t, 'done')}><Check size={12}/> Finish</button>
                      ) : (
                        <span className="muted-cell"><Clock3 size={10}/> Mgr sign-off</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
          {canContribute ? <section className="workspace-card">
            <div className="card-heading"><div><h2>Start with a meeting</h2><p>Audio, video or an existing transcript</p></div><div className="card-icon"><Mic2 size={20}/></div></div>
            <div className="mode-tabs"><button type="button" className={mode === 'file' ? 'selected' : ''} onClick={() => setMode('file')}><FileAudio size={16}/> Audio / video</button><button type="button" className={mode === 'text' ? 'selected' : ''} onClick={() => setMode('text')}><FileText size={16}/> Paste transcript</button></div>
            <form onSubmit={submit}>
              <div>
                <label className="field-label">MEETING TITLE <span>OPTIONAL</span></label>
                <input className="text-input" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Product planning — Sprint 04"/>
              </div>
              {mode === 'file' ? <>
                <label className="dropzone"><input type="file" accept="audio/*,video/*" onChange={e => setFile(e.target.files?.[0] || null)}/><div className="upload-icon"><Video size={22}/></div><b>{file ? file.name : 'Choose a recording to upload'}</b><span>{file ? `${(file.size / (1024 * 1024)).toFixed(1)} MB · Ready to process` : 'MP3, WAV, M4A, MP4, MOV and other common formats'}</span><em>Browse files</em></label>
                <label className="channel-toggle"><input type="checkbox" checked={multichannel} onChange={e => setMultichannel(e.target.checked)}/><span><b>Separate speaker per channel (stereo)</b><small>Enable only if each person is recorded on their own audio channel (e.g., left/right split calls).</small></span></label>
              </> : <textarea className="transcript-input" style={{ marginTop: 14 }} value={transcript} onChange={e => setTranscript(e.target.value)} placeholder={'Speaker 1: We should launch the beta next week.\nSpeaker 2: I can prepare the release checklist.'}/>}
              <label className="channel-toggle"><input type="checkbox" checked={useContext} onChange={e => setUseContext(e.target.checked)}/><span><b>Continue context from previous meetings automatically</b><small>Carries forward rolling memory, live open tasks, decisions, unresolved points, and known participants from this database ({meetings.length} prior meeting{meetings.length === 1 ? '' : 's'}).</small></span></label>
              <div className="form-bottom"><span><Clock3 size={14}/> Processing time depends on recording length</span><button type="submit" className="primary-button" disabled={busy}>{busy ? <><LoaderCircle className="spin" size={16}/> Processing...</> : <><Sparkles size={16}/> Generate meeting report</>}</button></div>
            </form>
          </section> : <div className="warning-item"><b>Read-only access</b><p>Your role in this group is <strong>viewer</strong>. You can read all shared meetings, reports, and workflow context, but only employees, leads, and managers can add new meetings.</p></div>}
          <div className="feature-grid"><Feature icon={<Users/>} title="Shared group context" text="Managers, leads, and employees in a group share one database and memory."/><Feature icon={<History/>} title="Cross-meeting continuity" text="Track completed actions, revisited questions, and workflow goals over time."/><Feature icon={<Check/>} title="Evidence-linked" text="Trace every finding and suggested speaker name back to timestamps."/></div>
        </> : <>
          <div className="report-head">
            <div>
              <div className="eyebrow"><Sparkles size={14}/> MEETING INTELLIGENCE REPORT</div>
              <h1>{selected.title}</h1>
              <div className="report-meta">
                <span><CalendarDays size={14}/>{formatDate(selected.createdAt)}</span>
                <span><Clock3 size={14}/>{selected.sourceType}</span>
                {selected.contextSnapshot?.meetingCount > 0 && <span className="ctx-pill"><History size={12}/>Continued from {selected.contextSnapshot.previousMeetingId ? <button type="button" className="link-btn" onClick={() => openMeeting(selected.contextSnapshot.previousMeetingId)}>{selected.contextSnapshot.previousMeetingTitle || 'previous meeting'}</button> : `${selected.contextSnapshot.meetingCount} prior meeting${selected.contextSnapshot.meetingCount === 1 ? '' : 's'}`}{selected.contextSnapshot.meetingCount > 1 ? ` (+${selected.contextSnapshot.meetingCount - 1} earlier)` : ''}</span>}
                <span className="complete-pill"><Check size={13}/>{selected.status}</span>
              </div>
            </div>
            <div className="head-actions">
              {canDelete && <button type="button" className="reject-btn" onClick={() => handleDeleteMeeting(selected._id)}><Trash2 size={13}/> Delete</button>}
              <button type="button" className="outline-button" onClick={() => window.print()}>Export / Print</button>
            </div>
          </div>
          {selected.status === 'failed' && <div className="alert"><CircleAlert size={17}/>{selected.error || 'Processing failed.'}</div>}
          {selected.status === 'completed' && stats && <>
            {stats.extractionErrors?.length > 0 && <div className="warning-item"><b>Partial extraction issues</b>{stats.extractionErrors.map((err, i) => <p key={i}>{err.section}: {err.message}</p>)}</div>}
            {stats.validationNote && <div className="warning-item"><b>Validation note</b><p>{stats.validationNote}</p></div>}
            <SummaryReviewCard
              key={selected._id}
              report={stats}
              canReview={canFinishTasks}
              onAccept={handleAcceptSummary}
              onEdit={handleEditSummary}
              onRegenerate={handleRegenerateSummary}
            />

            {stats.followUps?.length > 0 && <section className="report-section">
              <SectionTitle icon={<History/>} title="Follow-ups from previous meetings" count={stats.followUps.length}/>
              {stats.followUps.map((f, i) => <div className="finding" key={i}>
                <div className="finding-top"><b>{f.item}</b><span className={`tag followup-${f.status}`}>{String(f.status || '').replace('_', ' ')}</span></div>
                <p>{f.update}</p>
                {f.source_meeting_title && <small className="owner-basis">From previous meeting: {f.source_meeting_title}</small>}
                <Evidence ids={f.evidence_segment_ids} segments={selected.segments} speakers={selected.speakers}/>
              </div>)}
            </section>}

            <section className="report-section">
              <div className="section-head-row">
                <SectionTitle icon={<Users/>} title="Speakers" count={speakerIds.length}/>
                {canContribute && hasUnmappedSpeakers && <button type="button" className="outline-button small-btn" disabled={suggesting} onClick={runSuggestSpeakers}>{suggesting ? <><LoaderCircle className="spin" size={13}/> Guessing...</> : <><Sparkles size={13}/> Guess names</>}</button>}
              </div>
              <p className="section-description">AI guesses are never saved automatically—review and approve each suggested name before it updates the transcript and action items.{selected.diarization && <span className="diarize-badge">{selected.diarization.mode === 'multichannel' ? 'Multichannel' : `Diarization ${selected.diarization.diarizeArch || 'latest'}`} · {selected.diarization.speakerCount} voice{selected.diarization.speakerCount === 1 ? '' : 's'} detected</span>}</p>
              {selected.diarization?.warning && <div className="warning-item"><b>Speaker detection note</b><p>{selected.diarization.warning}</p></div>}
              {canContribute && pendingSuggestions.length > 0 && <div className="suggestion-banner">
                <div>
                  <b>{pendingSuggestions.length} suggested speaker name{pendingSuggestions.length > 1 ? 's' : ''} — please confirm</b>
                  <p>Check each guess below against the transcript evidence. Click Approve if correct, Edit to fix, or Not right to enter manually.</p>
                </div>
                {pendingSuggestions.length > 1 && <button type="button" className="approve-btn" onClick={() => saveSpeakerNames(Object.fromEntries(pendingSuggestions.map(([id, s]) => [id, s.name])))}><Check size={14}/> Approve all</button>}
              </div>}
              <div className="speaker-grid">{speakerIds.map((id,i)=><SpeakerEditor key={`${selected._id}-${id}`} id={id} initial={selected.speakers?.[id] || ''} suggestion={selected.speakerSuggestions?.[id]} segments={selected.segments} speakers={selected.speakers} colorIndex={i} readOnly={!canContribute} onSave={name => saveSpeakerNames({ [id]: name })} onReject={() => saveSpeakerNames({}, [id])}/>)}</div>
              {speakerIds.length === 0 && <Empty text="No individual speaker tags were detected for this meeting."/>}
            </section>
            <section className="report-section"><SectionTitle icon={<Check/>} title="Decisions" count={stats.decisions?.length || 0}/>{stats.decisions?.length ? stats.decisions.map((d,i)=><div className="finding" key={i}><div className="finding-top"><b>{d.decision}</b><span className={`tag ${d.status}`}>{d.status}</span></div><Evidence ids={d.evidence_segment_ids} segments={selected.segments} speakers={selected.speakers}/></div>) : <Empty text="No decisions were confidently extracted."/>}</section>
            <section className="report-section"><div className="section-head-row"><SectionTitle icon={<ListChecks/>} title="Action items" count={stats.actionItems?.length || 0}/>{canContribute && <button type="button" className="outline-button small-btn" disabled={extractingTasks} onClick={runExtractTasks}>{extractingTasks ? <><LoaderCircle className="spin" size={13}/> Scanning...</> : <><Sparkles size={13}/> Auto-generate tasks</>}</button>}</div>{stats.actionItems?.length ? <div className="table-wrap"><table><thead><tr><th>TASK</th><th>OWNER</th><th>DEADLINE</th><th>PRIORITY</th><th>STATUS</th></tr></thead><tbody>{stats.actionItems.map((a,i)=><tr key={i} className={a.status === 'done' ? 'task-row-done' : ''}><td><b className={a.status === 'done' ? 'strike' : ''}>{a.task}</b><Evidence ids={a.evidence_segment_ids} segments={selected.segments} speakers={selected.speakers}/></td><td><ActionOwnerCell item={a} speakerIds={speakerIds} speakers={selected.speakers} readOnly={!canContribute} onAssign={(owner, spId)=>saveActionOwner(i, owner, spId)}/></td><td><div className="deadline-cell">{a.deadline ? <><span><CalendarDays size={11}/> {a.deadline}</span>{a.due_date && <small className="muted-cell">{a.due_date}</small>}</> : <span className="muted-cell">Not disclosed</span>}</div></td><td><span className={`prio-pill prio-${a.priority || 'medium'}`}>{a.priority || 'medium'}</span></td><td><div className="row-actions"><span className={`status-pill status-${a.status || 'open'}`}>{a.status === 'in_progress' ? 'in progress' : a.status === 'done' ? 'finished' : 'open'}</span>{canFinishTasks ? (a.status === 'done' ? <button type="button" className="outline-button tiny-btn" onClick={() => saveActionStatus(i, 'open')}><RotateCcw size={11}/> Reopen</button> : <button type="button" className="approve-btn" onClick={() => saveActionStatus(i, 'done')}><Check size={12}/> Finish</button>) : a.status === 'done' ? <CheckCircle2 size={13} className="done-check"/> : canContribute && a.status !== 'in_progress' ? <button type="button" className="edit-btn" onClick={() => saveActionStatus(i, 'in_progress')}><Play size={11}/> Start</button> : null}</div></td></tr>)}</tbody></table></div> : <Empty text="No clear action items were found."/>}</section>
            <section className="report-section"><SectionTitle icon={<CircleAlert/>} title="Unresolved points" count={stats.unresolvedPoints?.length || 0}/>{stats.unresolvedPoints?.length ? stats.unresolvedPoints.map((p,i)=><div className="finding" key={i}><b>{p.point}</b>{p.reason && <p>{p.reason}</p>}<Evidence ids={p.evidence_segment_ids} segments={selected.segments} speakers={selected.speakers}/></div>) : <Empty text="No unresolved points were identified."/>}</section>
            {stats.validationWarnings?.length > 0 && <section className="report-section"><SectionTitle icon={<CircleAlert/>} title="Validation warnings" count={stats.validationWarnings.length}/>{stats.validationWarnings.map((w,i)=><div className="warning-item" key={i}><b>{w.section}: {w.claim}</b><p>{w.reason}</p></div>)}</section>}
            <section className="report-section"><SectionTitle icon={<AudioLines/>} title="Transcript" count={selected.segments?.length || 0}/><div className="transcript-list">{selected.segments?.map(s=>{const cIdx = s.speaker != null && speakerColors[s.speaker] != null ? speakerColors[s.speaker] : null; return <div className="transcript-row" key={s.id}><div className="transcript-time">{formatTimestamp(s.start, selected.sourceType)}</div><div><span className={`speaker-pill ${cIdx != null ? `color-${cIdx}` : 'color-unknown'}`}>{speakerLabel(s.speaker, selected.speakers)}</span><p>{s.text}</p></div></div>;})}</div></section>
          </>}
        </>}
        {error && <div className="toast error"><X size={15}/>{error}<button type="button" onClick={() => setError('')}>Dismiss</button></div>}
        {notice && <div className="toast success"><Check size={15}/>{notice}<button type="button" onClick={() => setNotice('')}>Dismiss</button></div>}
        <footer className="page-footer">Meetrix <span>·</span> AI-assisted meeting intelligence. Always review AI-generated findings before sharing.</footer>
      </div>
    </main>
  </div>;
}

function Feature({icon,title,text}) { return <div className="feature"><div>{icon}</div><b>{title}</b><p>{text}</p></div>; }
const SUMMARY_QUICK_PROMPTS = [
  'Make it more concise (3 sentences max)',
  'Focus on decisions, deadlines, and owners',
  'Rewrite as short executive bullet points',
  'Highlight key risks, blockers, and scope changes'
];
function SummaryReviewCard({report,canReview,onAccept,onEdit,onRegenerate}) {
  const review = report?.summaryReview || {};
  const status = review.status || 'pending';
  const [editing,setEditing] = useState(false);
  const [promptOpen,setPromptOpen] = useState(false);
  const [draftSummary,setDraftSummary] = useState(report?.summary || '');
  const [draftObjective,setDraftObjective] = useState(report?.objective || '');
  const [draftTopics,setDraftTopics] = useState((report?.keyTopics || []).join(', '));
  const [promptText,setPromptText] = useState('');
  const [busy,setBusy] = useState(false);

  useEffect(() => {
    setDraftSummary(report?.summary || '');
    setDraftObjective(report?.objective || '');
    setDraftTopics((report?.keyTopics || []).join(', '));
  }, [report?.summary, report?.objective, report?.keyTopics]);

  async function submitEdit(e) {
    e.preventDefault();
    if (!draftSummary.trim()) return;
    setBusy(true);
    const ok = await onEdit({
      summary: draftSummary.trim(),
      objective: draftObjective.trim() || null,
      keyTopics: draftTopics
    });
    setBusy(false);
    if (ok) setEditing(false);
  }

  async function submitPrompt(e) {
    e.preventDefault();
    if (!promptText.trim()) return;
    setBusy(true);
    const ok = await onRegenerate(promptText.trim());
    setBusy(false);
    if (ok) { setPromptText(''); setPromptOpen(false); }
  }

  return <section className={`summary-card ${status === 'pending' && canReview ? 'summary-pending' : ''}`}>
    <div className="summary-top">
      <div className="summary-title-group">
        <div className="section-kicker">EXECUTIVE SUMMARY</div>
        <span className={`summary-status status-${status === 'pending' ? 'pending' : 'accepted'}`}>
          {status === 'accepted' ? 'Accepted' : status === 'edited' ? 'Edited & accepted' : 'Pending review'}
        </span>
        {review.acceptedBy && <small className="muted-cell">by {review.acceptedBy}</small>}
      </div>
      {canReview && !editing && <div className="row-actions">
        {status === 'pending' && <button type="button" className="approve-btn" disabled={busy} onClick={onAccept}><Check size={12}/> Accept</button>}
        <button type="button" className="edit-btn" disabled={busy} onClick={() => { setEditing(true); setPromptOpen(false); }}>Edit</button>
        <button type="button" className="outline-button tiny-btn" disabled={busy} onClick={() => setPromptOpen(v => !v)}><Sparkles size={11}/> {promptOpen ? 'Close prompt' : 'Refine with prompt'}</button>
      </div>}
    </div>

    {editing ? <form className="stack-form" onSubmit={submitEdit}>
      <label className="field-label">SUMMARY</label>
      <textarea className="transcript-input compact-area" style={{ minHeight: 110 }} value={draftSummary} onChange={e => setDraftSummary(e.target.value)} required/>
      <label className="field-label">OBJECTIVE <span>OPTIONAL</span></label>
      <input className="text-input" value={draftObjective} onChange={e => setDraftObjective(e.target.value)} placeholder="Meeting objective"/>
      <label className="field-label">KEY TOPICS <span>COMMA-SEPARATED</span></label>
      <input className="text-input" value={draftTopics} onChange={e => setDraftTopics(e.target.value)} placeholder="e.g. Beta date, SSO, Billing"/>
      <div className="row-actions">
        <button type="submit" className="approve-btn" disabled={busy || !draftSummary.trim()}><Check size={12}/> Save & accept</button>
        <button type="button" className="outline-button tiny-btn" onClick={() => setEditing(false)}>Cancel</button>
      </div>
    </form> : <>
      <p className="summary-text">{report.summary}</p>
      {report.objective && <div className="objective"><b>Objective</b><span>{report.objective}</span></div>}
      {report.keyTopics?.length > 0 && <div className="topic-row">{report.keyTopics.map((t,i)=><span key={i}>{t}</span>)}</div>}
      {review.lastPrompt && <small className="owner-basis" style={{ display: 'block', marginTop: 10 }}>Last revision prompt: “{review.lastPrompt}”</small>}
    </>}

    {canReview && promptOpen && !editing && <form className="summary-prompt-box" onSubmit={submitPrompt}>
      <div className="section-kicker"><Sparkles size={12}/> REFINE SUMMARY WITH AI</div>
      <div className="quick-chips">
        {SUMMARY_QUICK_PROMPTS.map(q => <button type="button" key={q} className="chip-btn" onClick={() => setPromptText(q)}>{q}</button>)}
      </div>
      <textarea
        className="transcript-input compact-area"
        value={promptText}
        onChange={e => setPromptText(e.target.value)}
        placeholder="Tell the AI what to change (e.g. Emphasize the SSO scope change and list deadlines clearly)..."
        required
      />
      <div className="row-actions">
        <button type="submit" className="primary-button small-primary" disabled={busy || promptText.trim().length < 3}>
          {busy ? <><LoaderCircle className="spin" size={13}/> Regenerating...</> : <><Sparkles size={13}/> Regenerate summary</>}
        </button>
        <button type="button" className="outline-button tiny-btn" onClick={() => setPromptOpen(false)}>Cancel</button>
      </div>
    </form>}
  </section>;
}
function SectionTitle({icon,title,count}) { return <div className="section-title"><div className="section-icon">{icon}</div><h2>{title}</h2><span>{count}</span></div>; }
function Empty({text}) { return <p className="empty-report">{text}</p>; }
function Evidence({ids=[],segments=[],speakers={}}) {
  const [expanded,setExpanded] = useState(false);
  const safeIds = Array.isArray(ids) ? ids : [];
  const matches = segments.filter(s => safeIds.includes(s.id));
  if (!matches.length) return null;
  return <div className="evidence"><button type="button" onClick={()=>setExpanded(!expanded)}>{expanded ? 'Hide' : 'View'} evidence · {matches.length} segment{matches.length>1?'s':''}</button>{expanded && matches.map(s=><p key={s.id}><small>{s.id} · {speakerLabel(s.speaker,speakers)} · {Number.isFinite(s.start) ? `${s.start.toFixed(1)}s` : '—'}</small>{s.text}</p>)}</div>;
}
function ActionOwnerCell({item,speakerIds=[],speakers={},readOnly=false,onAssign}) {
  const [customMode,setCustomMode] = useState(false);
  const [customName,setCustomName] = useState('');
  const resolvedLabel = item.owner_speaker_id ? speakerLabel(item.owner_speaker_id, speakers) : displayOwner(item.owner, speakers);
  const isUnassigned = !item.owner && !item.owner_speaker_id;
  const confidence = isUnassigned ? 'unassigned' : (item.owner_confidence || 'explicit');
  const currentValue = item.owner_speaker_id
    ? `id:${item.owner_speaker_id}`
    : item.owner
      ? `custom:${item.owner}`
      : '';
  const hasExternalOwner = Boolean(item.owner && !item.owner_speaker_id);

  function handleSelect(e) {
    const val = e.target.value;
    if (val === '__custom__') { setCustomName(item.owner || ''); setCustomMode(true); return; }
    setCustomMode(false);
    if (!val) { onAssign(null, null); return; }
    if (val.startsWith('id:')) {
      const spId = val.slice(3);
      onAssign(speakers?.[spId] || spId, spId);
      return;
    }
    if (val.startsWith('custom:')) { onAssign(val.slice(7), null); }
  }

  function submitCustom() {
    const clean = customName.trim();
    if (!clean) return;
    onAssign(clean, null);
    setCustomMode(false);
  }

  if (readOnly) {
    return <div className="owner-cell">
      <div className="owner-select-row"><b>{isUnassigned ? 'Unassigned' : resolvedLabel}</b><span className={`owner-conf ${confidence}`}>{confidence}</span></div>
      {item.owner_basis && <small className="owner-basis">{item.owner_basis}</small>}
    </div>;
  }

  return <div className="owner-cell">
    {customMode ? <div className="owner-custom">
      <input value={customName} onChange={e=>setCustomName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();submitCustom();}if(e.key==='Escape')setCustomMode(false);}} placeholder="Owner name" autoFocus/>
      <button type="button" disabled={!customName.trim()} onClick={submitCustom}>Save</button>
      <button type="button" className="ghost" onClick={()=>setCustomMode(false)}>Cancel</button>
    </div> : <div className="owner-select-row">
      <select className={`owner-select ${isUnassigned ? 'is-unassigned' : ''}`} value={currentValue} onChange={handleSelect} aria-label={`Owner for ${item.task}`}>
        <option value="">Unassigned</option>
        {speakerIds.map(id=><option key={id} value={`id:${id}`}>{speakerLabel(id, speakers)}</option>)}
        {hasExternalOwner && <option value={`custom:${item.owner}`}>{resolvedLabel}</option>}
        <option value="__custom__">+ Custom name...</option>
      </select>
      <span className={`owner-conf ${confidence}`}>{confidence}</span>
    </div>}
    {item.owner_basis && <small className="owner-basis">{item.owner_basis}</small>}
  </div>;
}
function SpeakerEditor({id,initial,suggestion,segments=[],speakers={},colorIndex,readOnly=false,onSave,onReject}) {
  const isPending = Boolean(!initial && suggestion?.status === 'pending' && suggestion?.name);
  const [name,setName] = useState(initial || (isPending ? suggestion.name : ''));
  const [editing,setEditing] = useState(!initial && !isPending);
  useEffect(() => {
    const nextPending = Boolean(!initial && suggestion?.status === 'pending' && suggestion?.name);
    setName(initial || (nextPending ? suggestion.name : ''));
    setEditing(!initial && !nextPending);
  }, [initial, suggestion?.status, suggestion?.name]);
  const avatarText = (id.split('_')[1] ?? id.slice(0, 1)).toUpperCase();
  const displayId = id.replace('speaker_','Speaker ');
  return <div className={`speaker-card ${!readOnly && isPending ? 'has-suggestion' : ''}`}>
    <div className={`speaker-avatar color-${colorIndex%4}`}>{avatarText}</div>
    <div className="speaker-fields">
      <div className="speaker-card-top">
        <b>{displayId}</b>
        {isPending && <span className={`owner-conf ${suggestion.confidence === 'high' ? 'explicit' : suggestion.confidence === 'medium' ? 'inferred' : 'unassigned'}`}>{suggestion.confidence} match</span>}
      </div>
      {readOnly ? <div className="speaker-named">{initial || (isPending ? `Unconfirmed: ${suggestion.name}` : displayId)}</div> : isPending && !editing ? <div className="suggestion-body">
        <div className="suggestion-guess">Is this <strong>{suggestion.name}</strong>?</div>
        {suggestion.reason && <small className="owner-basis">{suggestion.reason}</small>}
        <Evidence ids={suggestion.evidence_segment_ids} segments={segments} speakers={speakers}/>
        <div className="suggestion-actions">
          <button type="button" className="approve-btn" onClick={() => onSave(suggestion.name)}><Check size={12}/> Approve</button>
          <button type="button" className="edit-btn" onClick={() => { setName(suggestion.name); setEditing(true); }}>Edit</button>
          <button type="button" className="reject-btn" onClick={() => { onReject?.(); setName(''); setEditing(true); }}>Not right</button>
        </div>
      </div> : editing ? <div className="speaker-edit">
        <input value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&name.trim()){e.preventDefault();onSave(name.trim());setEditing(false);}}} placeholder="Participant name"/>
        <button type="button" disabled={!name.trim()} onClick={()=>{onSave(name.trim());setEditing(false);}}>Save</button>
      </div> : <div className="speaker-named">{name}<button type="button" onClick={()=>setEditing(true)}>Edit</button></div>}
    </div>
  </div>;
}
