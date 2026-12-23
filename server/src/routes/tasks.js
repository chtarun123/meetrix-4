import { Router } from 'express';
import mongoose from 'mongoose';
import Task from '../models/Task.js';
import Workspace from '../models/Workspace.js';
import { ROLE_PERMISSIONS, requireAuth, requireWorkspaceRole, resolveWorkspace } from '../middleware/auth.js';
import { isTaskOverdue, matchWorkspaceMember, parseDueDate } from '../utils/taskHelpers.js';
import { backfillWorkspaceTasks, loadWorkspaceMembers, mirrorTaskToMeeting } from '../services/taskService.js';

const router = Router();
router.use(requireAuth);

function serializeTask(taskDoc, wsMap = {}) {
  const obj = taskDoc.toObject ? taskDoc.toObject() : taskDoc;
  const ws = wsMap[String(obj.workspaceId)];
  return {
    ...obj,
    workspaceName: ws?.name || null,
    workspaceType: ws?.type || null,
    myRole: ws?.myRole || null,
    canFinish: ws ? ROLE_PERMISSIONS.finishTasks.includes(ws.myRole) : false,
    overdue: isTaskOverdue(obj)
  };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Home-screen personal To-Do list: every task assigned to the current user across ALL their workspaces & groups!
router.get('/my', async (req, res, next) => {
  try {
    const workspaces = await Workspace.find({ 'members.userId': req.user._id }).lean();
    const wsIds = workspaces.map(w => w._id);
    const wsMap = {};
    for (const w of workspaces) {
      const m = (w.members || []).find(mem => String(mem.userId) === String(req.user._id));
      wsMap[String(w._id)] = { name: w.name, type: w.type, myRole: m?.role || 'viewer' };
    }

    await backfillWorkspaceTasks(wsIds);

    const firstName = String(req.user.name || '').trim().split(/\s+/)[0];
    const nameMatchClauses = [{ assigneeUserId: req.user._id }];
    if (req.user.name?.trim()) {
      nameMatchClauses.push({
        assigneeUserId: null,
        ownerName: { $regex: `^${escapeRegExp(req.user.name.trim())}$`, $options: 'i' }
      });
    }
    if (firstName && firstName.length >= 2) {
      nameMatchClauses.push({
        assigneeUserId: null,
        ownerName: { $regex: `^${escapeRegExp(firstName)}$`, $options: 'i' }
      });
    }

    const tasks = await Task.find({
      workspaceId: { $in: wsIds },
      $or: nameMatchClauses
    })
      .sort({ status: 1, dueDate: 1, createdAt: -1 })
      .lean();

    // Sort open tasks first (overdue/earliest deadline first), then in_progress, then done
    const rank = { open: 0, in_progress: 1, done: 2 };
    tasks.sort((a, b) => {
      if ((rank[a.status] ?? 9) !== (rank[b.status] ?? 9)) return (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
      const ad = a.dueDate ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
      const bd = b.dueDate ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
      if (ad !== bd) return ad - bd;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    const serialized = tasks.map(t => serializeTask(t, wsMap));
    return res.json({
      tasks: serialized,
      counts: {
        total: serialized.length,
        open: serialized.filter(t => t.status === 'open').length,
        inProgress: serialized.filter(t => t.status === 'in_progress').length,
        overdue: serialized.filter(t => t.overdue).length,
        done: serialized.filter(t => t.status === 'done').length
      }
    });
  } catch (err) {
    return next(err);
  }
});

// Full task board for a specific workspace or shared meeting group
router.get('/', requireWorkspaceRole(ROLE_PERMISSIONS.view), async (req, res, next) => {
  try {
    await backfillWorkspaceTasks([req.workspace._id]);
    const filter = { workspaceId: req.workspace._id };
    if (req.query?.status && ['open', 'in_progress', 'done'].includes(req.query.status)) {
      filter.status = req.query.status;
    }
    if (req.query?.assigneeUserId && mongoose.isValidObjectId(req.query.assigneeUserId)) {
      filter.assigneeUserId = req.query.assigneeUserId;
    }
    const tasks = await Task.find(filter).sort({ dueDate: 1, createdAt: -1 }).lean();
    const wsMap = {
      [String(req.workspace._id)]: {
        name: req.workspace.name,
        type: req.workspace.type,
        myRole: req.memberRole
      }
    };
    const rank = { open: 0, in_progress: 1, done: 2 };
    tasks.sort((a, b) => {
      if ((rank[a.status] ?? 9) !== (rank[b.status] ?? 9)) return (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
      const ad = a.dueDate ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
      const bd = b.dueDate ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
      return ad - bd;
    });
    return res.json(tasks.map(t => serializeTask(t, wsMap)));
  } catch (err) {
    return next(err);
  }
});

// Manually create a task inside the active workspace / group
router.post('/', requireWorkspaceRole(ROLE_PERMISSIONS.contribute), async (req, res, next) => {
  try {
    const taskText = String(req.body?.task || '').trim();
    if (!taskText) return res.status(400).json({ message: 'Task description is required.' });

    const members = await loadWorkspaceMembers(req.workspace._id);
    let assigneeUserId = req.body?.assigneeUserId && mongoose.isValidObjectId(req.body.assigneeUserId)
      ? req.body.assigneeUserId
      : null;
    let ownerName = typeof req.body?.ownerName === 'string' && req.body.ownerName.trim()
      ? req.body.ownerName.trim()
      : null;

    if (assigneeUserId) {
      const m = members.find(mem => String(mem.userId?._id || mem.userId) === String(assigneeUserId));
      if (m?.userId?.name) ownerName = m.userId.name;
    } else if (ownerName) {
      const matched = matchWorkspaceMember(ownerName, members);
      if (matched) {
        assigneeUserId = matched.userId;
        ownerName = matched.name;
      }
    }

    const deadlineText = typeof req.body?.deadlineText === 'string' && req.body.deadlineText.trim()
      ? req.body.deadlineText.trim()
      : null;
    const rawDue = req.body?.dueDate || null;
    const dueDate =
      (rawDue && !Number.isNaN(new Date(rawDue).getTime()) ? new Date(rawDue) : null) ||
      parseDueDate(deadlineText);
    const priority = ['high', 'medium', 'low'].includes(req.body?.priority) ? req.body.priority : 'medium';

    const created = await Task.create({
      workspaceId: req.workspace._id,
      workflowId: req.body?.workflowId && mongoose.isValidObjectId(req.body.workflowId) ? req.body.workflowId : null,
      meetingId: req.body?.meetingId && mongoose.isValidObjectId(req.body.meetingId) ? req.body.meetingId : null,
      meetingTitle: String(req.body?.meetingTitle || '').trim(),
      task: taskText,
      ownerName,
      ownerConfidence: ownerName ? 'explicit' : 'unassigned',
      ownerBasis: ownerName ? `Assigned manually by ${req.user.name}.` : 'Created unassigned.',
      assigneeUserId,
      deadlineText,
      dueDate,
      priority,
      status: 'open',
      createdBy: req.user._id
    });

    const wsMap = {
      [String(req.workspace._id)]: {
        name: req.workspace.name,
        type: req.workspace.type,
        myRole: req.memberRole
      }
    };
    return res.status(201).json(serializeTask(created, wsMap));
  } catch (err) {
    return next(err);
  }
});

// Update a task (employees can move their own tasks to in_progress; ONLY managers/leads/owners can mark Finished!)
router.patch('/:id', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid task ID.' });
    }
    const taskDoc = await Task.findById(req.params.id);
    if (!taskDoc) return res.status(404).json({ message: 'Task not found.' });

    const auth = await resolveWorkspace(taskDoc.workspaceId, req.user._id, ROLE_PERMISSIONS.contribute);
    if (auth.error) return res.status(auth.error.status).json({ message: auth.error.message });

    const canFinish = ROLE_PERMISSIONS.finishTasks.includes(auth.memberRole);

    if (req.body?.status !== undefined) {
      const nextStatus = String(req.body.status).trim().toLowerCase();
      if (!['open', 'in_progress', 'done'].includes(nextStatus)) {
        return res.status(400).json({ message: 'Status must be open, in_progress, or done.' });
      }
      if ((nextStatus === 'done' || taskDoc.status === 'done') && !canFinish) {
        return res.status(403).json({ message: 'Only a manager or lead can mark a task as finished or reopen it.' });
      }
      taskDoc.status = nextStatus;
      if (nextStatus === 'done') {
        taskDoc.completedBy = req.user._id;
        taskDoc.completedByName = req.user.name;
        taskDoc.completedAt = new Date();
      } else {
        taskDoc.completedBy = null;
        taskDoc.completedByName = null;
        taskDoc.completedAt = null;
      }
    }

    if (typeof req.body?.task === 'string' && req.body.task.trim()) {
      taskDoc.task = req.body.task.trim();
    }
    if (['high', 'medium', 'low'].includes(req.body?.priority)) {
      taskDoc.priority = req.body.priority;
    }
    if (req.body?.deadlineText !== undefined) {
      taskDoc.deadlineText = req.body.deadlineText ? String(req.body.deadlineText).trim() : null;
      if (req.body?.dueDate === undefined) {
        taskDoc.dueDate = parseDueDate(taskDoc.deadlineText);
      }
    }
    if (req.body?.dueDate !== undefined) {
      taskDoc.dueDate = req.body.dueDate && !Number.isNaN(new Date(req.body.dueDate).getTime())
        ? new Date(req.body.dueDate)
        : null;
    }

    if (req.body?.assigneeUserId !== undefined || req.body?.ownerName !== undefined) {
      const members = await loadWorkspaceMembers(taskDoc.workspaceId);
      if (req.body.assigneeUserId && mongoose.isValidObjectId(req.body.assigneeUserId)) {
        const mem = members.find(m => String(m.userId?._id || m.userId) === String(req.body.assigneeUserId));
        taskDoc.assigneeUserId = req.body.assigneeUserId;
        taskDoc.ownerName = mem?.userId?.name || req.body.ownerName || taskDoc.ownerName;
        taskDoc.ownerSpeakerId = null;
        taskDoc.ownerConfidence = 'explicit';
        taskDoc.ownerBasis = `Assigned to ${taskDoc.ownerName} by ${req.user.name}.`;
      } else if (req.body.ownerName === null || req.body.ownerName === '') {
        taskDoc.assigneeUserId = null;
        taskDoc.ownerName = null;
        taskDoc.ownerSpeakerId = null;
        taskDoc.ownerConfidence = 'unassigned';
        taskDoc.ownerBasis = `Unassigned by ${req.user.name}.`;
      } else if (typeof req.body.ownerName === 'string' && req.body.ownerName.trim()) {
        const cleanName = req.body.ownerName.trim();
        const matched = matchWorkspaceMember(cleanName, members);
        taskDoc.ownerName = matched ? matched.name : cleanName;
        taskDoc.assigneeUserId = matched ? matched.userId : null;
        taskDoc.ownerConfidence = 'explicit';
        taskDoc.ownerBasis = `Assigned to ${taskDoc.ownerName} by ${req.user.name}.`;
      }
    }

    await taskDoc.save();
    await mirrorTaskToMeeting(taskDoc);

    const wsMap = {
      [String(auth.workspace._id)]: {
        name: auth.workspace.name,
        type: auth.workspace.type,
        myRole: auth.memberRole
      }
    };
    return res.json(serializeTask(taskDoc, wsMap));
  } catch (err) {
    return next(err);
  }
});

// Delete a task (manager / lead / owner only)
router.delete('/:id', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid task ID.' });
    }
    const taskDoc = await Task.findById(req.params.id);
    if (!taskDoc) return res.status(404).json({ message: 'Task not found.' });

    const auth = await resolveWorkspace(taskDoc.workspaceId, req.user._id, ROLE_PERMISSIONS.finishTasks);
    if (auth.error) return res.status(auth.error.status).json({ message: auth.error.message });

    await taskDoc.deleteOne();
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
