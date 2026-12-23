import mongoose from 'mongoose';

const workflowSchema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: '', trim: true, maxlength: 300 },
    goals: { type: [String], default: [] },
    contextNotes: { type: String, default: '', trim: true, maxlength: 2000 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

workflowSchema.index({ workspaceId: 1, updatedAt: -1 });

export default mongoose.models.Workflow || mongoose.model('Workflow', workflowSchema);
