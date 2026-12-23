import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 160 },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['admin', 'member'], default: 'member' },
    title: { type: String, default: '', trim: true, maxlength: 80 },
    personalWorkspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', default: null }
  },
  { timestamps: true }
);

userSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    _id: this._id,
    name: this.name,
    email: this.email,
    role: this.role,
    title: this.title,
    personalWorkspaceId: this.personalWorkspaceId,
    createdAt: this.createdAt
  };
};

export default mongoose.models.User || mongoose.model('User', userSchema);
