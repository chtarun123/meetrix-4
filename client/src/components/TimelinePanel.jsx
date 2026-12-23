import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowRight,
  CalendarDays,
  Check,
  Clock3,
  GitCompareArrows,
  History,
  LoaderCircle
} from 'lucide-react';
import { getWorkspaceTimeline } from '../lib/api';

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function prettyStatus(status = '') {
  return String(status || '').replace(/_/g, ' ');
}

export default function TimelinePanel({ workspace, onOpenMeeting, onError }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('all'); // 'all' | 'conflicts' | 'confirmed' | 'deferred' | 'proposed' | 'rejected' | 'followups'
  const [newestFirst, setNewestFirst] = useState(false);

  useEffect(() => {
    if (!workspace?._id) return;
    setLoading(true);
    getWorkspaceTimeline(workspace._id)
      .then(setData)
      .catch(err => onError(err.message))
      .finally(() => setLoading(false));
  }, [workspace?._id]);

  const stats = data?.stats || {
    totalMeetings: 0,
    totalDecisions: 0,
    confirmed: 0,
    proposed: 0,
    rejected: 0,
    deferred: 0,
    conflicts: 0,
    revisited: 0,
    completed: 0
  };

  const filteredThreads = useMemo(() => {
    const list = data?.threads || [];
    if (filter === 'all' || filter === 'followups') return list;
    if (filter === 'conflicts') return list.filter(t => t.changeStatus === 'conflict' || t.changeStatus === 'revisited');
    return [];
  }, [data, filter]);

  const filteredEvents = useMemo(() => {
    const events = [...(data?.events || [])];
    if (newestFirst) events.reverse();

    return events
      .map(ev => {
        if (filter === 'all') return ev;
        if (filter === 'conflicts') {
          const f = ev.followUps.filter(x => x.status === 'conflict' || x.status === 'revisited');
          const d = ev.decisions.filter(x => x.status === 'rejected' || x.status === 'deferred');
          if (!f.length && !d.length) return null;
          return { ...ev, decisions: d, followUps: f };
        }
        if (filter === 'followups') {
          if (!ev.followUps.length) return null;
          return { ...ev, decisions: [] };
        }
        const d = ev.decisions.filter(x => x.status === filter);
        if (!d.length) return null;
        return { ...ev, decisions: d, followUps: [] };
      })
      .filter(Boolean);
  }, [data, filter, newestFirst]);

  if (loading && !data) {
    return <div className="loading-center" style={{ padding: 40 }}><LoaderCircle className="spin" size={20}/> Loading decision timeline...</div>;
  }

  return <div className="panel-stack">
    <div className="report-head compact">
      <div>
        <div className="eyebrow"><GitCompareArrows size={14}/> DECISION & SCOPE-CHANGE TIMELINE</div>
        <h1>{workspace?.name} — Evolution</h1>
        <p className="panel-lead">
          Track how decisions, deadlines, and scope evolved across meetings in this database — highlighting conflicts, reversals, revisited items, and completed follow-ups.
        </p>
      </div>
      <button type="button" className="outline-button small-btn" onClick={() => setNewestFirst(v => !v)}>
        <ArrowDownUp size={13}/> {newestFirst ? 'Newest → Oldest' : 'Oldest → Newest'}
      </button>
    </div>

    <div className="tl-kpis">
      <div className="tl-kpi"><b>{stats.totalMeetings}</b><span>Meetings</span></div>
      <div className="tl-kpi"><b>{stats.totalDecisions}</b><span>Decisions</span></div>
      <div className={`tl-kpi ${stats.conflicts > 0 ? 'kpi-conflict' : ''}`}><b>{stats.conflicts}</b><span>Scope conflicts</span></div>
      <div className="tl-kpi kpi-revisit"><b>{stats.revisited + stats.deferred}</b><span>Revisited / Deferred</span></div>
      <div className="tl-kpi kpi-done"><b>{stats.completed}</b><span>Completed follow-ups</span></div>
    </div>

    <div className="task-filters">
      {[
        ['all', 'All', stats.totalMeetings],
        ['conflicts', 'Conflicts & changes', stats.conflicts + stats.revisited + stats.rejected + stats.deferred],
        ['confirmed', 'Confirmed', stats.confirmed],
        ['deferred', 'Deferred', stats.deferred],
        ['proposed', 'Proposed', stats.proposed],
        ['rejected', 'Rejected', stats.rejected],
        ['followups', 'All follow-ups', (data?.threads || []).length]
      ].map(([key, label, count]) => (
        <button key={key} type="button" className={`filter-pill ${filter === key ? 'active' : ''} ${key === 'conflicts' && stats.conflicts > 0 ? 'has-overdue' : ''}`} onClick={() => setFilter(key)}>
          {label} <span>{count}</span>
        </button>
      ))}
    </div>

    {filteredThreads.length > 0 && (
      <section className="summary-card">
        <div className="section-kicker"><GitCompareArrows size={13}/> BEFORE → AFTER EVOLUTION CHAINS</div>
        <div className="thread-grid">
          {filteredThreads.map(th => (
            <div key={th.id} className={`thread-card thread-${th.changeStatus}`}>
              <div className="thread-head">
                <b>{th.topic}</b>
                <span className={`tag followup-${th.changeStatus}`}>{prettyStatus(th.changeStatus)}</span>
              </div>
              <div className="thread-compare">
                <div className="thread-side">
                  <small>
                    {th.origin?.meetingId ? (
                      <button type="button" className="link-btn" onClick={() => onOpenMeeting(th.origin.meetingId)}>{th.origin.meetingTitle}</button>
                    ) : (
                      <span>{th.origin?.meetingTitle || 'Earlier meeting'}</span>
                    )}
                    {th.origin?.date ? ` · ${fmtDate(th.origin.date)}` : ''}
                  </small>
                  <p>{th.origin?.text || 'Previously discussed in an earlier meeting.'}</p>
                </div>
                <div className="thread-arrow"><ArrowRight size={15}/></div>
                <div className="thread-side thread-latest">
                  <small>
                    <button type="button" className="link-btn" onClick={() => onOpenMeeting(th.latest.meetingId)}>{th.latest.meetingTitle}</button>
                    {th.latest?.date ? ` · ${fmtDate(th.latest.date)}` : ''}
                  </small>
                  <p>{th.latest.text}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>
    )}

    <section className="summary-card">
      <div className="section-kicker"><History size={13}/> CHRONOLOGICAL MEETING TIMELINE</div>
      {filteredEvents.length === 0 ? (
        <p className="empty-report" style={{ marginTop: 12 }}>
          {stats.totalMeetings === 0
            ? 'No completed meetings yet. Upload or paste meetings to see your decision timeline build automatically.'
            : 'No decisions or scope changes match this filter.'}
        </p>
      ) : (
        <div className="tl-rail">
          {filteredEvents.map((ev, idx) => (
            <div className={`tl-node ${ev.hasConflict ? 'is-conflict' : ''}`} key={ev.meetingId}>
              <div className="tl-marker-col">
                <span className={`tl-dot ${ev.hasConflict ? 'dot-conflict' : ev.decisions.some(d => d.status === 'confirmed') ? 'dot-confirmed' : ''}`}/>
                {idx < filteredEvents.length - 1 && <span className="tl-line"/>}
              </div>
              <div className="tl-card">
                <div className="tl-card-head">
                  <div>
                    <button type="button" className="tl-title-btn" onClick={() => onOpenMeeting(ev.meetingId)}>{ev.title}</button>
                    <div className="tl-meta">
                      <span><CalendarDays size={11}/> {fmtDate(ev.date)}</span>
                      <span><Clock3 size={11}/> {ev.sourceType}</span>
                      {ev.previousMeetingTitle && <span>Continued from {ev.previousMeetingTitle}</span>}
                    </div>
                  </div>
                  {ev.hasConflict && <span className="overdue-pill"><AlertTriangle size={10}/> Scope change</span>}
                </div>

                {ev.summary && filter === 'all' && <p className="tl-summary">{ev.summary}</p>}

                {ev.decisions.length > 0 && (
                  <div className="tl-block">
                    <small className="tl-label">DECISIONS</small>
                    {ev.decisions.map((d, i) => (
                      <div className="tl-row" key={i}>
                        <span className={`tag ${d.status}`}>{prettyStatus(d.status)}</span>
                        <span>{d.decision}</span>
                      </div>
                    ))}
                  </div>
                )}

                {ev.followUps.length > 0 && (
                  <div className="tl-block">
                    <small className="tl-label">CONTINUITY & CHANGES</small>
                    {ev.followUps.map((f, i) => (
                      <div className="tl-row" key={i}>
                        <span className={`tag followup-${f.status}`}>
                          {f.status === 'completed' ? <Check size={10}/> : f.status === 'conflict' ? <AlertTriangle size={10}/> : null} {prettyStatus(f.status)}
                        </span>
                        <div>
                          <b>{f.item}</b>
                          {f.update && <div className="muted-cell">{f.update}</div>}
                          {f.source_meeting_title && <div className="muted-cell">Origin: {f.source_meeting_title}</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  </div>;
}
