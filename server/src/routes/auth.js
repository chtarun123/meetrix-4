import { Router } from 'express';
import User from '../models/User.js';
import Workspace from '../models/Workspace.js';
import Meeting from '../models/Meeting.js';
import { hashPassword, signToken, verifyPassword } from '../utils/auth.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

function formatWorkspacesForUser(workspaces, userId) {
  return workspaces.map(w => ({
    _id: w._id,
    name: w.name,
    description: w.description,
    type: w.type,
    ownerId: w.ownerId,
    myRole: w.getMemberRole(userId),
    joinCode: ['owner', 'manager'].includes(w.getMemberRole(userId)) ? w.joinCode || null : null,
    memberCount: (w.members || []).length,
    createdAt: w.createdAt
  }));
}

async function listUserWorkspaces(userId) {
  const workspaces = await Workspace.find({ 'members.userId': userId }).sort({ type: 1, createdAt: 1 });
  return formatWorkspacesForUser(workspaces, userId);
}

router.post('/register', async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const title = String(req.body?.title || '').trim();

    if (!name || name.length < 2) {
      return res.status(400).json({ message: 'Name is required (at least 2 characters).' });
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ message: 'Valid email is required.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }

    const existing = await User.findOne({ email });
    if (existing) {
      return res.status(409).json({ message: 'An account with this email already exists.' });
    }

    const isFirstUser = (await User.countDocuments()) === 0;
    const user = await User.create({
      name,
      email,
      passwordHash: hashPassword(password),
      role: isFirstUser ? 'admin' : 'member',
      title
    });

    // Every user gets their own isolated personal database/workspace.
    const personal = await Workspace.create({
      name: `${name}'s Workspace`,
      description: 'Private personal meeting database and workflow context.',
      type: 'personal',
      ownerId: user._id,
      members: [{ userId: user._id, role: 'owner' }]
    });

    user.personalWorkspaceId = personal._id;
    await user.save();

    // Preserve any legacy pre-auth meetings by assigning them to the first registered user's workspace.
    if (isFirstUser) {
      await Meeting.updateMany(
        { $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }] },
        { $set: { workspaceId: personal._id, createdBy: user._id } }
      );
    }

    const token = signToken({ sub: String(user._id), role: user.role });
    const workspaces = await listUserWorkspaces(user._id);
    return res.status(201).json({ token, user: user.toSafeJSON(), workspaces });
  } catch (err) {
    return next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required.' });
    }

    const user = await User.findOne({ email }).select('+passwordHash');
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    // Ensure legacy users somehow missing a personal workspace always get one.
    if (!user.personalWorkspaceId) {
      const personal = await Workspace.create({
        name: `${user.name}'s Workspace`,
        description: 'Private personal meeting database and workflow context.',
        type: 'personal',
        ownerId: user._id,
        members: [{ userId: user._id, role: 'owner' }]
      });
      user.personalWorkspaceId = personal._id;
      await user.save();
    }

    const token = signToken({ sub: String(user._id), role: user.role });
    const workspaces = await listUserWorkspaces(user._id);
    return res.json({ token, user: user.toSafeJSON(), workspaces });
  } catch (err) {
    return next(err);
  }
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const workspaces = await listUserWorkspaces(req.user._id);
    return res.json({ user: req.user.toSafeJSON(), workspaces });
  } catch (err) {
    return next(err);
  }
});

export default router;
