import { Router } from 'express';
import mongoose from 'mongoose';
import Workflow from '../models/Workflow.js';
import Meeting from '../models/Meeting.js';
import { ROLE_PERMISSIONS, requireAuth, requireWorkspaceRole } from '../middleware/auth.js';

const router = Router();
router.use(requireAuth);

function cleanGoals(goals) {
  if (Array.isArray(goals)) return goals.map(g => String(g || '').trim()).filter(Boolean).slice(0, 12);
  if (typeof goals === 'string') {
    return goals.split(/\r?\n|,/).map(g => g.trim()).filter(Boolean).slice(0, 12);
  }
  return [];
}

router.get('/', requireWorkspaceRole(ROLE_PERMISSIONS.view), async (req, res, next) => {
  try {
    const workflows = await Workflow.find({ workspaceId: req.workspace._id }).sort({ updatedAt: -1 }).lean();
    const counts = await Meeting.aggregate([
      { $match: { workspaceId: req.workspace._id, workflowId: { $ne: null } } },
      { $group: { _id: '$workflowId', count: { $sum: 1 } } }
    ]);
    const countMap = Object.fromEntries(counts.map(c => [String(c._id), c.count]));
    return res.json(workflows.map(w => ({ ...w, meetingCount: countMap[String(w._id)] || 0 })));
  } catch (err) {
    return next(err);
  }
});

router.post('/', requireWorkspaceRole(ROLE_PERMISSIONS.manageWorkflows), async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    const contextNotes = String(req.body?.contextNotes || '').trim();
    if (!name || name.length < 2) {
      return res.status(400).json({ message: 'Workflow name is required (at least 2 characters).' });
    }
    const workflow = await Workflow.create({
      workspaceId: req.workspace._id,
      name,
      description,
      goals: cleanGoals(req.body?.goals),
      contextNotes,
      createdBy: req.user._id
    });
    return res.status(201).json({ ...workflow.toObject(), meetingCount: 0 });
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid workflow ID.' });
    }
    const existing = await Workflow.findById(req.params.id);
    if (!existing) return res.status(404).json({ message: 'Workflow not found.' });

    const { resolveWorkspace } = await import('../middleware/auth.js');
    const auth = await resolveWorkspace(existing.workspaceId, req.user._id, ROLE_PERMISSIONS.manageWorkflows);
    if (auth.error) return res.status(auth.error.status).json({ message: auth.error.message });

    if (typeof req.body?.name === 'string' && req.body.name.trim()) existing.name = req.body.name.trim();
    if (typeof req.body?.description === 'string') existing.description = req.body.description.trim();
    if (typeof req.body?.contextNotes === 'string') existing.contextNotes = req.body.contextNotes.trim();
    if (req.body?.goals !== undefined) existing.goals = cleanGoals(req.body.goals);
    await existing.save();

    const meetingCount = await Meeting.countDocuments({ workspaceId: existing.workspaceId, workflowId: existing._id });
    return res.json({ ...existing.toObject(), meetingCount });
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid workflow ID.' });
    }
    const existing = await Workflow.findById(req.params.id);
    if (!existing) return res.status(404).json({ message: 'Workflow not found.' });

    const { resolveWorkspace } = await import('../middleware/auth.js');
    const auth = await resolveWorkspace(existing.workspaceId, req.user._id, ROLE_PERMISSIONS.manageWorkflows);
    if (auth.error) return res.status(auth.error.status).json({ message: auth.error.message });

    await Meeting.updateMany({ workflowId: existing._id }, { $set: { workflowId: null } });
    await existing.deleteOne();
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
