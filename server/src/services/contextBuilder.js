import Meeting from '../models/Meeting.js';
import Task from '../models/Task.js';
import Workspace from '../models/Workspace.js';
import Workflow from '../models/Workflow.js';
import { callLLM } from './ai/llmClient.js';

const asArray = value => (Array.isArray(value) ? value : []);

function formatShortDate(dateValue) {
  if (!dateValue) return 'unknown date';
  return new Date(dateValue).toISOString().slice(0, 10);
}

/**
 * Builds automatic rolling context strictly scoped to a single workspace (personal DB or shared group DB).
 * Combines:
 *   1. Long-term rolling memory (`workspace.memorySummary`) — preserves facts from older meetings.
 *   2. Exact recent window — last N completed meetings, recent decisions, unresolved points, & participants.
 *   3. Live open tasks from the `tasks` collection — reflects manager Finish/Reopen actions immediately!
 */
export async function buildWorkspaceContext({
  workspaceId,
  workflowId = null,
  excludeMeetingId = null,
  maxMeetings = 5
}) {
  if (!workspaceId) return null;

  const workspace = await Workspace.findById(workspaceId).select('name type memorySummary memoryUpdatedAt').lean();
  let workflow = null;
  if (workflowId) {
    workflow = await Workflow.findOne({ _id: workflowId, workspaceId }).lean();
  }

  const baseFilter = { workspaceId, status: 'completed' };
  if (excludeMeetingId) baseFilter._id = { $ne: excludeMeetingId };

  let priorMeetings = [];
  if (workflow) {
    const sameWorkflow = await Meeting.find({ ...baseFilter, workflowId: workflow._id })
      .sort({ createdAt: -1 })
      .limit(maxMeetings)
      .select('title createdAt workflowId speakers report')
      .lean();
    priorMeetings = [...sameWorkflow];

    if (priorMeetings.length < maxMeetings) {
      const remaining = maxMeetings - priorMeetings.length;
      const seenIds = priorMeetings.map(m => m._id);
      const idFilter = { $nin: seenIds };
      if (excludeMeetingId) idFilter.$ne = excludeMeetingId;
      const otherMeetings = await Meeting.find({
        ...baseFilter,
        ...(seenIds.length ? { _id: idFilter } : {})
      })
        .sort({ createdAt: -1 })
        .limit(remaining)
        .select('title createdAt workflowId speakers report')
        .lean();
      priorMeetings.push(...otherMeetings);
    }
  } else {
    priorMeetings = await Meeting.find(baseFilter)
      .sort({ createdAt: -1 })
      .limit(maxMeetings)
      .select('title createdAt workflowId speakers report')
      .lean();
  }

  const knownParticipants = new Set();
  const recentMeetings = [];
  const priorDecisions = [];
  const unresolvedPoints = [];
  const fallbackOpenActions = [];

  for (const m of priorMeetings) {
    for (const name of Object.values(m.speakers || {})) {
      const clean = String(name || '').trim();
      if (clean && !/^speaker[\s_-]*\d+$/i.test(clean)) knownParticipants.add(clean);
    }
    const r = m.report || {};
    const meetingDate = formatShortDate(m.createdAt);
    recentMeetings.push({
      id: String(m._id),
      title: m.title,
      date: meetingDate,
      summary: typeof r.summary === 'string' ? r.summary.slice(0, 350) : ''
    });

    for (const a of asArray(r.actionItems)) {
      if (!a?.task) continue;
      if (a.status === 'done' || a.status === 'completed') continue;
      fallbackOpenActions.push({
        meetingId: String(m._id),
        meetingTitle: m.title,
        date: meetingDate,
        task: a.task,
        owner: a.owner || null,
        deadline: a.deadline || null
      });
    }

    for (const d of asArray(r.decisions)) {
      if (!d?.decision) continue;
      if (['confirmed', 'deferred', 'proposed'].includes(d.status)) {
        priorDecisions.push({
          meetingId: String(m._id),
          meetingTitle: m.title,
          date: meetingDate,
          decision: d.decision,
          status: d.status
        });
      }
    }

    for (const u of asArray(r.unresolvedPoints)) {
      if (!u?.point) continue;
      unresolvedPoints.push({
        meetingId: String(m._id),
        meetingTitle: m.title,
        date: meetingDate,
        point: u.point,
        reason: u.reason || null
      });
    }
  }

  // Pull LIVE open / in-progress tasks from the indexed `tasks` collection so finished tasks drop out automatically.
  const taskFilter = { workspaceId, status: { $in: ['open', 'in_progress'] } };
  if (excludeMeetingId) taskFilter.meetingId = { $ne: excludeMeetingId };
  const liveTasks = await Task.find(taskFilter)
    .sort({ dueDate: 1, createdAt: -1 })
    .limit(20)
    .select('meetingId meetingTitle task ownerName deadlineText dueDate status createdAt')
    .lean();

  const openActionItems = liveTasks.length > 0
    ? liveTasks.map(t => ({
        meetingId: t.meetingId ? String(t.meetingId) : null,
        meetingTitle: t.meetingTitle || 'Manual task',
        date: formatShortDate(t.createdAt),
        task: t.task,
        owner: t.ownerName || null,
        deadline: t.deadlineText || (t.dueDate ? formatShortDate(t.dueDate) : null),
        status: t.status
      }))
    : fallbackOpenActions.slice(0, 20);

  return {
    memorySummary: workspace?.memorySummary || '',
    memoryUpdatedAt: workspace?.memoryUpdatedAt || null,
    previousMeetingId: recentMeetings[0]?.id || null,
    previousMeetingTitle: recentMeetings[0]?.title || null,
    workflow: workflow
      ? {
          id: String(workflow._id),
          name: workflow.name,
          description: workflow.description || '',
          goals: asArray(workflow.goals),
          contextNotes: workflow.contextNotes || ''
        }
      : null,
    meetingCount: recentMeetings.length,
    recentMeetings,
    openActionItems,
    priorDecisions: priorDecisions.slice(0, 15),
    unresolvedPoints: unresolvedPoints.slice(0, 12),
    knownParticipants: [...knownParticipants].sort()
  };
}

export function formatContextBrief(ctx) {
  if (!ctx) return '';
  const hasHistory =
    Boolean(ctx.memorySummary) ||
    Boolean(ctx.workflow) ||
    ctx.meetingCount > 0 ||
    ctx.openActionItems.length > 0 ||
    ctx.priorDecisions.length > 0 ||
    ctx.unresolvedPoints.length > 0 ||
    ctx.knownParticipants.length > 0;
  if (!hasHistory) return '';

  const lines = ['PREVIOUS WORKSPACE CONTEXT (automatically carried forward from earlier meetings in this database):'];

  if (ctx.memorySummary) {
    lines.push(`Long-term rolling memory:\n${ctx.memorySummary}`);
  }

  if (ctx.workflow) {
    lines.push(`Workflow: ${ctx.workflow.name}`);
    if (ctx.workflow.description) lines.push(`Workflow description: ${ctx.workflow.description}`);
    if (ctx.workflow.goals.length) lines.push(`Ongoing goals: ${ctx.workflow.goals.join(' | ')}`);
    if (ctx.workflow.contextNotes) lines.push(`Standing context notes: ${ctx.workflow.contextNotes}`);
  }

  if (ctx.knownParticipants.length) {
    lines.push(`Known team members / recurring participants: ${ctx.knownParticipants.join(', ')}`);
  }

  if (ctx.recentMeetings.length) {
    lines.push('Most recent meetings:');
    for (const m of ctx.recentMeetings) {
      lines.push(`- "${m.title}" (${m.date}): ${m.summary}`);
    }
  }

  if (ctx.openActionItems.length) {
    lines.push('Currently open / in-progress tasks from earlier meetings:');
    for (const a of ctx.openActionItems) {
      lines.push(
        `- [${a.meetingTitle}] ${a.task} (owner: ${a.owner || 'Unassigned'}, deadline: ${a.deadline || 'none'}${a.status === 'in_progress' ? ', in progress' : ''})`
      );
    }
  }

  if (ctx.priorDecisions.length) {
    lines.push('Previous decisions:');
    for (const d of ctx.priorDecisions) {
      lines.push(`- [${d.meetingTitle}] (${d.status}) ${d.decision}`);
    }
  }

  if (ctx.unresolvedPoints.length) {
    lines.push('Unresolved questions carried forward:');
    for (const u of ctx.unresolvedPoints) {
      lines.push(`- [${u.meetingTitle}] ${u.point}${u.reason ? ` (${u.reason})` : ''}`);
    }
  }

  return lines.join('\n');
}

export function summarizeContextSnapshot(ctx) {
  if (!ctx) return null;
  if (!ctx.memorySummary && !ctx.workflow && ctx.meetingCount === 0 && ctx.openActionItems.length === 0) return null;
  return {
    previousMeetingId: ctx.previousMeetingId || null,
    previousMeetingTitle: ctx.previousMeetingTitle || null,
    workflowId: ctx.workflow?.id || null,
    workflowName: ctx.workflow?.name || null,
    meetingCount: ctx.meetingCount,
    hasRollingMemory: Boolean(ctx.memorySummary),
    priorMeetingTitles: ctx.recentMeetings.map(m => ({ id: m.id, title: m.title, date: m.date })),
    openActionItemsCount: ctx.openActionItems.length,
    priorDecisionsCount: ctx.priorDecisions.length,
    unresolvedPointsCount: ctx.unresolvedPoints.length,
    knownParticipants: ctx.knownParticipants
  };
}

/**
 * Updates the workspace's condensed long-term `memorySummary` after each meeting completes,
 * so older meetings' key facts stay available without overflowing future prompts.
 */
export async function updateWorkspaceMemory(workspaceId, completedMeeting) {
  if (!workspaceId || !completedMeeting?.report) return null;
  try {
    const workspace = await Workspace.findById(workspaceId);
    if (!workspace) return null;

    const r = completedMeeting.report;
    const decisions = asArray(r.decisions)
      .filter(d => d?.decision && ['confirmed', 'deferred'].includes(d.status))
      .map(d => `- (${d.status}) ${d.decision}`)
      .join('\n');
    const unresolved = asArray(r.unresolvedPoints)
      .filter(u => u?.point)
      .map(u => `- ${u.point}`)
      .join('\n');

    const newDigest = [
      `Meeting: "${completedMeeting.title}" (${formatShortDate(completedMeeting.createdAt)})`,
      `Summary: ${r.summary || ''}`,
      decisions ? `Decisions:\n${decisions}` : '',
      unresolved ? `Unresolved:\n${unresolved}` : ''
    ].filter(Boolean).join('\n');

    const provider = (process.env.SUMMARY_PROVIDER || 'gemini').toLowerCase();
    const updated = await callLLM({
      provider,
      json: false,
      system:
        'You maintain a concise, factual rolling memory brief (max 200 words, plain bullet points) for a team\'s ongoing meetings. Merge the latest meeting into the previous memory. Preserve key goals, confirmed decisions, ongoing blockers, and recurring context. Never invent facts.',
      prompt: `PREVIOUS MEMORY:\n${workspace.memorySummary || '(none yet)'}\n\nLATEST MEETING:\n${newDigest}\n\nReturn the updated concise rolling memory brief (plain text, max 200 words).`
    });

    if (typeof updated === 'string' && updated.trim()) {
      workspace.memorySummary = updated.trim().slice(0, 2000);
      workspace.memoryUpdatedAt = new Date();
      await workspace.save();
    }
    return workspace.memorySummary;
  } catch (err) {
    console.warn('[Rolling memory update skipped]', err.message);
    return null;
  }
}
