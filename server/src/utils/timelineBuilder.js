const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'after', 'before',
  'have', 'has', 'had', 'will', 'would', 'could', 'should', 'were', 'was', 'are', 'been',
  'being', 'they', 'them', 'their', 'there', 'then', 'than', 'when', 'what', 'which',
  'while', 'over', 'under', 'also', 'just', 'still', 'more', 'most', 'some', 'only',
  'very', 'our', 'your', 'not', 'but', 'can', 'may', 'yet', 'per', 'all', 'any', 'out',
  'now', 'new', 'old', 'plan', 'team', 'meeting', 'decision', 'confirmed', 'item', 'beta',
  'scope', 'moved', 'keep', 'stay', 'back', 'make', 'made', 'done', 'open', 'closed'
]);

function tokenize(text = '') {
  return new Set(
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length >= 3 && !STOPWORDS.has(w))
  );
}

function overlapScore(aSet, bSet) {
  if (!aSet.size || !bSet.size) return 0;
  let shared = 0;
  for (const token of aSet) {
    if (bSet.has(token)) shared++;
  }
  return shared / Math.min(aSet.size, bSet.size);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Builds chronological meeting timeline events and linked "Before -> After" decision/scope-change
 * evolution chains strictly from completed meetings inside one workspace/group.
 */
export function buildDecisionTimeline(meetings = []) {
  const ordered = [...meetings].sort(
    (a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
  );

  const stats = {
    totalMeetings: ordered.length,
    totalDecisions: 0,
    confirmed: 0,
    proposed: 0,
    rejected: 0,
    deferred: 0,
    unclear: 0,
    conflicts: 0,
    revisited: 0,
    progressed: 0,
    completed: 0,
    stillOpen: 0,
    scopeChanges: 0
  };

  const events = [];
  const priorItems = []; // searchable history for linking followUps back to original decisions/points

  for (const m of ordered) {
    const meetingId = String(m._id);
    const title = m.title || 'Untitled meeting';
    const date = m.createdAt ? new Date(m.createdAt).toISOString() : null;
    const report = m.report || {};

    const decisions = asArray(report.decisions)
      .filter(d => d && typeof d === 'object' && d.decision)
      .map(d => {
        const status = ['confirmed', 'proposed', 'rejected', 'deferred', 'unclear'].includes(d.status)
          ? d.status
          : 'unclear';
        stats.totalDecisions++;
        stats[status]++;
        const entry = {
          decision: String(d.decision).trim(),
          status,
          evidence_segment_ids: asArray(d.evidence_segment_ids)
        };
        priorItems.push({
          meetingId,
          meetingTitle: title,
          date,
          kind: 'decision',
          status,
          text: entry.decision,
          tokens: tokenize(entry.decision)
        });
        return entry;
      });

    const followUps = asArray(report.followUps)
      .filter(f => f && typeof f === 'object' && (f.item || f.update))
      .map(f => {
        const status = ['completed', 'progressed', 'still_open', 'revisited', 'conflict'].includes(f.status)
          ? f.status
          : 'revisited';
        if (status === 'conflict') stats.conflicts++;
        else if (status === 'revisited') stats.revisited++;
        else if (status === 'progressed') stats.progressed++;
        else if (status === 'completed') stats.completed++;
        else if (status === 'still_open') stats.stillOpen++;
        return {
          item: String(f.item || '').trim(),
          status,
          source_meeting_title: String(f.source_meeting_title || '').trim() || null,
          update: String(f.update || '').trim(),
          evidence_segment_ids: asArray(f.evidence_segment_ids)
        };
      });

    const hasConflict = followUps.some(f => f.status === 'conflict');
    const hasScopeChange =
      hasConflict ||
      decisions.some(d => d.status === 'rejected' || d.status === 'deferred') ||
      followUps.some(f => f.status === 'revisited');
    if (hasConflict) stats.scopeChanges += followUps.filter(f => f.status === 'conflict').length;

    events.push({
      meetingId,
      title,
      date,
      sourceType: m.sourceType || 'transcript',
      previousMeetingId: m.contextSnapshot?.previousMeetingId || null,
      previousMeetingTitle: m.contextSnapshot?.previousMeetingTitle || null,
      summary: typeof report.summary === 'string' ? report.summary.slice(0, 260) : '',
      decisions,
      followUps,
      hasConflict,
      hasScopeChange
    });
  }

  // Link follow-ups back to their origin decision/meeting to build visual evolution chains.
  const threads = [];
  for (const ev of events) {
    for (const f of ev.followUps) {
      const fTokens = tokenize(`${f.item} ${f.update}`);
      const sourceTitleLower = (f.source_meeting_title || '').toLowerCase();

      let bestOrigin = null;
      let bestScore = 0;
      for (const p of priorItems) {
        if (p.meetingId === ev.meetingId) continue;
        // Only consider meetings strictly earlier than the current event
        if (p.date && ev.date && new Date(p.date) > new Date(ev.date)) continue;

        let score = overlapScore(fTokens, p.tokens);
        if (sourceTitleLower && p.meetingTitle.toLowerCase().includes(sourceTitleLower)) {
          score += 0.45;
        } else if (sourceTitleLower && sourceTitleLower.includes(p.meetingTitle.toLowerCase())) {
          score += 0.45;
        }
        if (score > bestScore) {
          bestScore = score;
          bestOrigin = p;
        }
      }

      const sourceMeeting = f.source_meeting_title
        ? events.find(e => e.meetingId !== ev.meetingId && e.title.toLowerCase().includes(sourceTitleLower))
        : null;

      threads.push({
        id: `${ev.meetingId}:${threads.length}`,
        topic: f.item || f.update.slice(0, 80),
        changeStatus: f.status,
        origin: bestOrigin && bestScore >= 0.45
          ? {
              meetingId: bestOrigin.meetingId,
              meetingTitle: bestOrigin.meetingTitle,
              date: bestOrigin.date,
              status: bestOrigin.status,
              text: bestOrigin.text
            }
          : f.source_meeting_title
            ? {
                meetingId: sourceMeeting?.meetingId || null,
                meetingTitle: f.source_meeting_title,
                date: sourceMeeting?.date || null,
                status: 'prior',
                text: f.item || 'Referenced from earlier meeting'
              }
            : null,
        latest: {
          meetingId: ev.meetingId,
          meetingTitle: ev.title,
          date: ev.date,
          status: f.status,
          text: f.update || f.item
        }
      });
    }
  }

  // Sort evolution chains so conflicts and revisited scope changes appear first.
  const priorityRank = { conflict: 0, revisited: 1, progressed: 2, still_open: 3, completed: 4 };
  threads.sort((a, b) => (priorityRank[a.changeStatus] ?? 9) - (priorityRank[b.changeStatus] ?? 9));

  return { stats, events, threads };
}
