import mongoose from 'mongoose';

const taskSchema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
    workflowId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workflow', default: null },
    meetingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Meeting', default: null, index: true },
    meetingTitle: { type: String, default: '' },
    actionIndex: { type: Number, default: null },
    task: { type: String, required: true, trim: true, maxlength: 500 },
    ownerName: { type: String, default: null, trim: true, maxlength: 100 },
    ownerSpeakerId: { type: String, default: null },
    ownerConfidence: { type: String, enum: ['explicit', 'inferred', 'unassigned'], default: 'unassigned' },
    ownerBasis: { type: String, default: null },
    assigneeUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    deadlineText: { type: String, default: null, trim: true, maxlength: 120 },
    dueDate: { type: Date, default: null },
    priority: { type: String, enum: ['high', 'medium', 'low'], default: 'medium' },
    status: { type: String, enum: ['open', 'in_progress', 'done'], default: 'open', index: true },
    completedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    completedByName: { type: String, default: null },
    completedAt: { type: Date, default: null },
    evidenceSegmentIds: { type: [String], default: [] },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

taskSchema.index({ workspaceId: 1, status: 1, dueDate: 1 });
taskSchema.index({ assigneeUserId: 1, status: 1, dueDate: 1 });

export default mongoose.models.Task || mongoose.model('Task', taskSchema);
