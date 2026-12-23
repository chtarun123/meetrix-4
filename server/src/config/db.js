import mongoose from 'mongoose';

export async function connectDB() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is required. Configure MongoDB in server/.env before starting the API.');
  }
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('MongoDB connected');
}
