import mongoose from 'mongoose';

const segmentSchema = new mongoose.Schema({
  id: String,
  speaker: { type: String, default: null },
  start: Number,
  end: Number,
  text: String
}, { _id: false });

const meetingSchema = new mongoose.Schema({
  workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', default: null, index: true },
  workflowId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workflow', default: null, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  title: { type: String, default: 'Untitled meeting' },
  sourceType: { type: String, enum: ['transcript', 'audio', 'video'], required: true },
  status: { type: String, enum: ['processing', 'completed', 'failed'], default: 'processing' },
  transcript: { type: String, default: '' },
  segments: { type: [segmentSchema], default: [] },
  speakers: { type: mongoose.Schema.Types.Mixed, default: {} },
  speakerSuggestions: { type: mongoose.Schema.Types.Mixed, default: {} },
  diarization: { type: mongoose.Schema.Types.Mixed, default: null },
  contextSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  report: { type: mongoose.Schema.Types.Mixed, default: null },
  error: { type: String, default: null }
}, { timestamps: true });

meetingSchema.index({ workspaceId: 1, createdAt: -1 });

export default mongoose.models.Meeting || mongoose.model('Meeting', meetingSchema);
