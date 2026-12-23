import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { connectDB } from './config/db.js';
import Workspace from './models/Workspace.js';
import { backfillWorkspaceTasks } from './services/taskService.js';
import meetingsRouter from './routes/meetings.js';
import authRouter from './routes/auth.js';
import workspacesRouter from './routes/workspaces.js';
import workflowsRouter from './routes/workflows.js';
import tasksRouter from './routes/tasks.js';

const app = express();
const allowedOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins
}));
app.use(express.json({ limit: '5mb' }));
app.use(morgan('dev'));
app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'Meetrix API' }));
app.use('/api/auth', authRouter);
app.use('/api/workspaces', workspacesRouter);
app.use('/api/workflows', workflowsRouter);
app.use('/api/tasks', tasksRouter);
app.use('/api/meetings', meetingsRouter);
app.use((err, _req, res, _next) => {
  console.error(err);
  let status = err.status || 500;
  let message = err.message || 'Internal server error.';
  if (err.code === 'LIMIT_FILE_SIZE') {
    status = 413;
    message = 'File is too large. Maximum upload size is 150 MB.';
  } else if (err.name === 'MulterError') {
    status = 400;
  }
  res.status(status).json({ message });
});

const port = process.env.PORT || 5000;
connectDB()
  .then(async () => {
    const wsIds = await Workspace.distinct('_id');
    await backfillWorkspaceTasks(wsIds).catch(err => console.warn('[Task backfill warning]', err.message));
    app.listen(port, () => console.log(`Meetrix API listening on http://localhost:${port}`));
  })
  .catch(error => {
    console.error('Startup failed:', error);
    process.exit(1);
  });
