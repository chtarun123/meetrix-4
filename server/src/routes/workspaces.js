import { Router } from 'express';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Workspace, { GROUP_ROLES, generateJoinCode } from '../models/Workspace.js';
import Workflow from '../models/Workflow.js';
import Meeting from '../models/Meeting.js';
import Task from '../models/Task.js';
import { ROLE_PERMISSIONS, requireAuth, requireWorkspaceRole } from '../middleware/auth.js';
import { buildWorkspaceContext } from '../services/contextBuilder.js';
import { buildDecisionTimeline } from '../utils/timelineBuilder.js';

const router = Router();
router.use(requireAuth);

function serializeWorkspace(workspace, userId) {
  const myRole = workspace.getMemberRole(userId);
  const canSeeCode = ['owner', 'manager'].includes(myRole);
  return {
    _id: workspace._id,
    name: workspace.name,
    description: workspace.description,
    type: workspace.type,
    ownerId: workspace.ownerId,
    myRole,
    joinCode: canSeeCode ? workspace.joinCode || null : null,
    members: (workspace.members || []).map(m => {
      const u = m.userId && typeof m.userId === 'object' ? m.userId : null;
      return {
        userId: u ? u._id : m.userId,
        name: u?.name || 'Unknown user',
        email: u?.email || '',
        title: u?.title || '',
        role: m.role,
        addedAt: m.addedAt
      };
    }),
    memberCount: (workspace.members || []).length,
    createdAt: workspace.createdAt
  };
}

// List all databases/workspaces accessible to the current user (personal + shared meeting groups)
router.get('/', async (req, res, next) => {
  try {
    const workspaces = await Workspace.find({ 'members.userId': req.user._id }).sort({ type: 1, createdAt: 1 });
    return res.json(workspaces.map(w => serializeWorkspace(w, req.user._id)));
  } catch (err) {
    return next(err);
  }
});

// Create a shared meeting group (shared database + shared context for all members)
router.post('/', async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    if (!name || name.length < 2) {
      return res.status(400).json({ message: 'Group name is required (at least 2 characters).' });
    }
    const workspace = await Workspace.create({
      name,
      description,
      type: 'group',
      ownerId: req.user._id,
      joinCode: generateJoinCode(),
      members: [{ userId: req.user._id, role: 'manager' }]
    });
    await workspace.populate('members.userId', 'name email title');
    return res.status(201).json(serializeWorkspace(workspace, req.user._id));
  } catch (err) {
    return next(err);
  }
});

// Join an existing meeting group using its invite code (joins as "employee" by default)
router.post('/join', async (req, res, next) => {
  try {
    const code = String(req.body?.joinCode || '').trim().toUpperCase();
    if (!code) return res.status(400).json({ message: 'Invite code is required.' });
    const workspace = await Workspace.findOne({ type: 'group', joinCode: code });
    if (!workspace) return res.status(404).json({ message: 'No meeting group matched that invite code.' });

    if (!workspace.getMemberRole(req.user._id)) {
      workspace.members.push({ userId: req.user._id, role: 'employee' });
      await workspace.save();
    }
    await workspace.populate('members.userId', 'name email title');
    return res.json(serializeWorkspace(workspace, req.user._id));
  } catch (err) {
    return next(err);
  }
});

// Get workspace details + members list
router.get('/:workspaceId', requireWorkspaceRole(ROLE_PERMISSIONS.view), async (req, res, next) => {
  try {
    await req.workspace.populate('members.userId', 'name email title');
    return res.json(serializeWorkspace(req.workspace, req.user._id));
  } catch (err) {
    return next(err);
  }
});

// Update group name / description (any manager in this group; strictly scoped to this group)
router.patch(
  '/:workspaceId',
  requireWorkspaceRole(ROLE_PERMISSIONS.manageMembers),
  async (req, res, next) => {
    try {
      if (typeof req.body?.name === 'string') {
        const cleanName = req.body.name.trim();
        if (cleanName.length < 2) {
          return res.status(400).json({ message: 'Workspace name must be at least 2 characters.' });
        }
        req.workspace.name = cleanName;
      }
      if (typeof req.body?.description === 'string') {
        req.workspace.description = req.body.description.trim();
      }
      await req.workspace.save();
      await req.workspace.populate('members.userId', 'name email title');
      return res.json(serializeWorkspace(req.workspace, req.user._id));
    } catch (err) {
      return next(err);
    }
  }
);

// Delete a shared meeting group and its meetings, workflows, and tasks (any manager in this group)
router.delete(
  '/:workspaceId',
  requireWorkspaceRole(ROLE_PERMISSIONS.manageMembers),
  async (req, res, next) => {
    try {
      if (req.workspace.type !== 'group') {
        return res.status(400).json({ message: 'Your personal workspace cannot be deleted.' });
      }
      await Promise.all([
        Meeting.deleteMany({ workspaceId: req.workspace._id }),
        Workflow.deleteMany({ workspaceId: req.workspace._id }),
        Task.deleteMany({ workspaceId: req.workspace._id })
      ]);
      await req.workspace.deleteOne();
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  }
);

// Regenerate invite code (manager only)
router.post(
  '/:workspaceId/rotate-code',
  requireWorkspaceRole(ROLE_PERMISSIONS.manageMembers),
  async (req, res, next) => {
    try {
      if (req.workspace.type !== 'group') {
        return res.status(400).json({ message: 'Personal workspaces do not have invite codes.' });
      }
      req.workspace.joinCode = generateJoinCode();
      await req.workspace.save();
      await req.workspace.populate('members.userId', 'name email title');
      return res.json(serializeWorkspace(req.workspace, req.user._id));
    } catch (err) {
      return next(err);
    }
  }
);

// Add a member to a shared meeting group by email with a team role (manager only)
router.post(
  '/:workspaceId/members',
  requireWorkspaceRole(ROLE_PERMISSIONS.manageMembers),
  async (req, res, next) => {
    try {
      if (req.workspace.type !== 'group') {
        return res.status(400).json({ message: 'Cannot add members to a private personal workspace.' });
      }
      const email = String(req.body?.email || '').trim().toLowerCase();
      const role = String(req.body?.role || 'employee').trim().toLowerCase();
      if (!email) return res.status(400).json({ message: 'Member email is required.' });
      if (!GROUP_ROLES.includes(role)) {
        return res.status(400).json({ message: `Role must be one of: ${GROUP_ROLES.join(', ')}.` });
      }

      const targetUser = await User.findOne({ email });
      if (!targetUser) {
        return res.status(404).json({ message: 'No registered user found with that email. Ask them to sign up first or share the invite code.' });
      }

      const existing = req.workspace.members.find(m => String(m.userId) === String(targetUser._id));
      if (existing) {
        existing.role = role;
      } else {
        req.workspace.members.push({ userId: targetUser._id, role });
      }
      await req.workspace.save();
      await req.workspace.populate('members.userId', 'name email title');
      return res.status(201).json(serializeWorkspace(req.workspace, req.user._id));
    } catch (err) {
      return next(err);
    }
  }
);

// Update a member's team role (manager only)
router.patch(
  '/:workspaceId/members/:userId',
  requireWorkspaceRole(ROLE_PERMISSIONS.manageMembers),
  async (req, res, next) => {
    try {
      if (req.workspace.type !== 'group') {
        return res.status(400).json({ message: 'Cannot change roles in a personal workspace.' });
      }
      if (!mongoose.isValidObjectId(req.params.userId)) {
        return res.status(400).json({ message: 'Invalid user ID.' });
      }
      const role = String(req.body?.role || '').trim().toLowerCase();
      if (!GROUP_ROLES.includes(role)) {
        return res.status(400).json({ message: `Role must be one of: ${GROUP_ROLES.join(', ')}.` });
      }
      const member = req.workspace.members.find(m => String(m.userId) === String(req.params.userId));
      if (!member) return res.status(404).json({ message: 'Member not found in this group.' });

      if (member.role === 'manager' && role !== 'manager') {
        const managerCount = req.workspace.members.filter(m => m.role === 'manager').length;
        if (managerCount <= 1) {
          return res.status(400).json({ message: 'A meeting group must have at least one manager.' });
        }
      }

      member.role = role;
      await req.workspace.save();
      await req.workspace.populate('members.userId', 'name email title');
      return res.json(serializeWorkspace(req.workspace, req.user._id));
    } catch (err) {
      return next(err);
    }
  }
);

// Remove a member (manager can remove anyone; a member can leave a group themselves)
router.delete(
  '/:workspaceId/members/:userId',
  requireWorkspaceRole(ROLE_PERMISSIONS.view),
  async (req, res, next) => {
    try {
      if (req.workspace.type !== 'group') {
        return res.status(400).json({ message: 'Cannot remove yourself from your personal workspace.' });
      }
      const isSelf = String(req.params.userId) === String(req.user._id);
      if (!isSelf && !ROLE_PERMISSIONS.manageMembers.includes(req.memberRole)) {
        return res.status(403).json({ message: 'Only a manager can remove other members.' });
      }
      const member = req.workspace.members.find(m => String(m.userId) === String(req.params.userId));
      if (!member) return res.status(404).json({ message: 'Member not found.' });

      if (member.role === 'manager') {
        const managerCount = req.workspace.members.filter(m => m.role === 'manager').length;
        if (managerCount <= 1) {
          return res.status(400).json({ message: 'Assign another manager before removing the last manager.' });
        }
      }

      req.workspace.members = req.workspace.members.filter(m => String(m.userId) !== String(req.params.userId));
      await req.workspace.save();
      await req.workspace.populate('members.userId', 'name email title');
      return res.json(serializeWorkspace(req.workspace, req.user._id));
    } catch (err) {
      return next(err);
    }
  }
);

// Shared workspace memory & context dashboard (all members read the same shared database!)
router.get(
  '/:workspaceId/context',
  requireWorkspaceRole(ROLE_PERMISSIONS.view),
  async (req, res, next) => {
    try {
      const workflowId = req.query?.workflowId && mongoose.isValidObjectId(req.query.workflowId)
        ? req.query.workflowId
        : null;
      const context = await buildWorkspaceContext({
        workspaceId: req.workspace._id,
        workflowId,
        maxMeetings: 10
      });
      const workflows = await Workflow.find({ workspaceId: req.workspace._id }).sort({ updatedAt: -1 }).lean();
      const totalMeetings = await Meeting.countDocuments({ workspaceId: req.workspace._id });
      return res.json({
        workspaceId: req.workspace._id,
        workspaceName: req.workspace.name,
        workspaceType: req.workspace.type,
        totalMeetings,
        workflows,
        context
      });
    } catch (err) {
      return next(err);
    }
  }
);

// Decision & Scope-Change Timeline across all completed meetings in this workspace/group
router.get(
  '/:workspaceId/timeline',
  requireWorkspaceRole(ROLE_PERMISSIONS.view),
  async (req, res, next) => {
    try {
      const meetings = await Meeting.find({
        workspaceId: req.workspace._id,
        status: 'completed'
      })
        .sort({ createdAt: 1 })
        .select('title sourceType createdAt contextSnapshot report.summary report.decisions report.followUps')
        .lean();
      const timeline = buildDecisionTimeline(meetings);
      return res.json({
        workspaceId: req.workspace._id,
        workspaceName: req.workspace.name,
        workspaceType: req.workspace.type,
        ...timeline
      });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
