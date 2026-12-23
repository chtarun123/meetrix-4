import Meeting from '../models/Meeting.js';
import Task from '../models/Task.js';
import Workspace from '../models/Workspace.js';
import {
  detectPriority,
  extractDeadlineFromText,
  matchWorkspaceMember,
  parseDueDate
} from '../utils/taskHelpers.js';

function normalizeTaskStatus(raw) {
  if (raw === 'done' || raw === 'completed' || raw === 'finished') return 'done';
  if (raw === 'in_progress' || raw === 'in progress') return 'in_progress';
  return 'open';
}

export async function loadWorkspaceMembers(workspaceId) {
  if (!workspaceId) return [];
  const ws = await Workspace.findById(workspaceId).populate('members.userId', 'name email title').lean();
  return ws?.members || [];
}

/**
 * Syncs a meeting's report.actionItems into the indexed Task collection (idempotently).
 * Preserves existing task completion state/sign-off metadata when updating in place.
 */
export async function syncTasksForMeeting(meeting, populatedMembers = null) {
  if (!meeting?._id || !meeting.workspaceId) return [];
  const members = populatedMembers || (await loadWorkspaceMembers(meeting.workspaceId));
  const actionItems = Array.isArray(meeting.report?.actionItems) ? meeting.report.actionItems : [];
  const segById = new Map((meeting.segments || []).map(s => [s.id, s]));
  const refDate = meeting.createdAt ? new Date(meeting.createdAt) : new Date();

  const existingTasks = await Task.find({ meetingId: meeting._id });
  const existingByIndex = new Map();
  for (const t of existingTasks) {
    if (typeof t.actionIndex === 'number') existingByIndex.set(t.actionIndex, t);
  }

  const keptIds = new Set();
  const synced = [];

  for (let i = 0; i < actionItems.length; i++) {
    const item = actionItems[i];
    if (!item || typeof item !== 'object' || !String(item.task || '').trim()) continue;

    const evidenceSegs = Array.isArray(item.evidence_segment_ids)
      ? item.evidence_segment_ids.map(id => segById.get(id)).filter(Boolean)
      : [];
    const evidenceText = evidenceSegs.map(s => s.text).join(' ');

    const deadlineText =
      (typeof item.deadline === 'string' && item.deadline.trim() ? item.deadline.trim() : null) ||
      extractDeadlineFromText(evidenceText) ||
      null;
    const rawDue = item.due_date || item.dueDate || null;
    const parsedDue =
      (rawDue && !Number.isNaN(new Date(rawDue).getTime()) ? new Date(rawDue) : null) ||
      parseDueDate(deadlineText, refDate);

    const ownerSpeakerId = item.owner_speaker_id || null;
    const ownerName =
      (ownerSpeakerId && meeting.speakers?.[ownerSpeakerId]) ||
      (typeof item.owner === 'string' && item.owner.trim() ? item.owner.trim() : null);

    let assigneeUserId = item.assigneeUserId || null;
    if (!assigneeUserId && ownerName) {
      const matched = matchWorkspaceMember(ownerName, members);
      if (matched) assigneeUserId = matched.userId;
    }

    const priority = ['high', 'medium', 'low'].includes(item.priority)
      ? item.priority
      : detectPriority(item.task, deadlineText || '', evidenceText);

    const status = normalizeTaskStatus(item.status);
    const existing = existingByIndex.get(i);

    if (existing) {
      existing.workflowId = meeting.workflowId || null;
      existing.meetingTitle = meeting.title || 'Untitled meeting';
      existing.task = String(item.task).trim();
      existing.ownerName = ownerName;
      existing.ownerSpeakerId = ownerSpeakerId;
      existing.ownerConfidence = item.owner_confidence || (ownerName ? 'explicit' : 'unassigned');
      existing.ownerBasis = item.owner_basis || existing.ownerBasis || null;
      existing.assigneeUserId = assigneeUserId;
      existing.deadlineText = deadlineText;
      existing.dueDate = parsedDue;
      existing.priority = priority;
      // Preserve manager sign-off unless caller explicitly changed status to done/open
      if (item.status !== undefined) existing.status = status;
      existing.evidenceSegmentIds = Array.isArray(item.evidence_segment_ids) ? item.evidence_segment_ids : [];
      await existing.save();
      keptIds.add(String(existing._id));
      synced.push(existing);
    } else {
      const created = await Task.create({
        workspaceId: meeting.workspaceId,
        workflowId: meeting.workflowId || null,
        meetingId: meeting._id,
        meetingTitle: meeting.title || 'Untitled meeting',
        actionIndex: i,
        task: String(item.task).trim(),
        ownerName,
        ownerSpeakerId,
        ownerConfidence: item.owner_confidence || (ownerName ? 'explicit' : 'unassigned'),
        ownerBasis: item.owner_basis || null,
        assigneeUserId,
        deadlineText,
        dueDate: parsedDue,
        priority,
        status,
        evidenceSegmentIds: Array.isArray(item.evidence_segment_ids) ? item.evidence_segment_ids : [],
        createdBy: meeting.createdBy || null
      });
      keptIds.add(String(created._id));
      synced.push(created);
    }
  }

  // Remove stale tasks that were deleted from the report array
  const toDelete = existingTasks.filter(t => typeof t.actionIndex === 'number' && !keptIds.has(String(t._id)));
  if (toDelete.length > 0) {
    await Task.deleteMany({ _id: { $in: toDelete.map(t => t._id) } });
  }

  return synced;
}

/**
 * Mirrors a single updated Task document back into its source Meeting's report.actionItems.
 */
export async function mirrorTaskToMeeting(taskDoc) {
  if (!taskDoc?.meetingId || typeof taskDoc.actionIndex !== 'number') return;
  const meeting = await Meeting.findById(taskDoc.meetingId);
  if (!meeting?.report || !Array.isArray(meeting.report.actionItems)) return;
  const item = meeting.report.actionItems[taskDoc.actionIndex];
  if (!item) return;

  meeting.report.actionItems[taskDoc.actionIndex] = {
    ...item,
    task: taskDoc.task,
    owner: taskDoc.ownerName || null,
    owner_speaker_id: taskDoc.ownerSpeakerId || null,
    owner_confidence: taskDoc.ownerConfidence || (taskDoc.ownerName ? 'explicit' : 'unassigned'),
    owner_basis: taskDoc.ownerBasis || item.owner_basis || null,
    assigneeUserId: taskDoc.assigneeUserId || null,
    deadline: taskDoc.deadlineText || null,
    due_date: taskDoc.dueDate ? new Date(taskDoc.dueDate).toISOString().slice(0, 10) : null,
    priority: taskDoc.priority || 'medium',
    status: taskDoc.status,
    completedByName: taskDoc.completedByName || null,
    completedAt: taskDoc.completedAt || null
  };
  meeting.markModified('report');
  await meeting.save();
}

/**
 * Idempotently creates Task documents for any completed meetings in the given workspace(s)
 * that have actionItems in report JSON but no Task documents yet (legacy backfill).
 */
export async function backfillWorkspaceTasks(workspaceIds) {
  const ids = (Array.isArray(workspaceIds) ? workspaceIds : [workspaceIds]).filter(Boolean);
  if (ids.length === 0) return;

  for (const wsId of ids) {
    const meetings = await Meeting.find({
      workspaceId: wsId,
      status: 'completed',
      'report.actionItems.0': { $exists: true }
    }).select('_id workspaceId workflowId title createdAt createdBy segments speakers report');
    if (meetings.length === 0) continue;

    const existingMeetingIds = new Set(
      (await Task.distinct('meetingId', { workspaceId: wsId, meetingId: { $ne: null } })).map(String)
    );
    const missing = meetings.filter(m => !existingMeetingIds.has(String(m._id)));
    if (missing.length === 0) continue;

    const members = await loadWorkspaceMembers(wsId);
    for (const m of missing) {
      await syncTasksForMeeting(m, members);
    }
  }
}
