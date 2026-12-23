import crypto from 'node:crypto';
import mongoose from 'mongoose';

export const MEMBER_ROLES = ['owner', 'manager', 'lead', 'employee', 'viewer'];
export const GROUP_ROLES = ['manager', 'lead', 'employee', 'viewer'];

const memberSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, enum: MEMBER_ROLES, default: 'employee' },
    addedAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

export function generateJoinCode() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

const workspaceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: '', trim: true, maxlength: 300 },
    type: { type: String, enum: ['personal', 'group'], required: true },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    joinCode: { type: String, unique: true, sparse: true },
    members: { type: [memberSchema], default: [] },
    memorySummary: { type: String, default: '' },
    memoryUpdatedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

workspaceSchema.index({ 'members.userId': 1 });

workspaceSchema.methods.getMemberRole = function getMemberRole(userId) {
  const target = String(userId);
  const member = (this.members || []).find(m => String(m.userId?._id || m.userId) === target);
  return member ? member.role : null;
};

export default mongoose.models.Workspace || mongoose.model('Workspace', workspaceSchema);
