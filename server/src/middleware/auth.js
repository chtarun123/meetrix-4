import mongoose from 'mongoose';
import User from '../models/User.js';
import Workspace from '../models/Workspace.js';
import { verifyToken } from '../utils/auth.js';

export const ROLE_PERMISSIONS = {
  view: ['owner', 'manager', 'lead', 'employee', 'viewer'],
  contribute: ['owner', 'manager', 'lead', 'employee'],
  finishTasks: ['owner', 'manager', 'lead'],
  manageWorkflows: ['owner', 'manager', 'lead'],
  manageMembers: ['owner', 'manager'],
  deleteMeetings: ['owner', 'manager', 'lead']
};

export async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ message: 'Sign in is required.' });
    }
    const payload = verifyToken(token);
    if (!payload?.sub || !mongoose.isValidObjectId(payload.sub)) {
      return res.status(401).json({ message: 'Your session expired. Please sign in again.' });
    }
    const user = await User.findById(payload.sub);
    if (!user) {
      return res.status(401).json({ message: 'Account not found. Please sign in again.' });
    }
    req.user = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

export async function resolveWorkspace(workspaceId, userId, allowedRoles = ROLE_PERMISSIONS.view) {
  if (!workspaceId || !mongoose.isValidObjectId(workspaceId)) {
    return { error: { status: 400, message: 'Valid workspaceId is required.' } };
  }
  const workspace = await Workspace.findById(workspaceId);
  if (!workspace) {
    return { error: { status: 404, message: 'Workspace not found.' } };
  }
  const memberRole = workspace.getMemberRole(userId);
  if (!memberRole) {
    return { error: { status: 403, message: 'You do not have access to this workspace.' } };
  }
  if (!allowedRoles.includes(memberRole)) {
    return {
      error: {
        status: 403,
        message: `Your role (${memberRole}) does not have permission for this action.`
      }
    };
  }
  return { workspace, memberRole };
}

export function requireWorkspaceRole(allowedRoles = ROLE_PERMISSIONS.view, paramKey = 'workspaceId') {
  return async (req, res, next) => {
    try {
      const workspaceId =
        req.params?.[paramKey] ||
        req.headers['x-workspace-id'] ||
        req.query?.workspaceId ||
        req.body?.workspaceId ||
        req.user?.personalWorkspaceId;
      const result = await resolveWorkspace(workspaceId, req.user._id, allowedRoles);
      if (result.error) {
        return res.status(result.error.status).json({ message: result.error.message });
      }
      req.workspace = result.workspace;
      req.memberRole = result.memberRole;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
