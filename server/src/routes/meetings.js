import { Router } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Meeting from '../models/Meeting.js';
import Workflow from '../models/Workflow.js';
import Task from '../models/Task.js';
import { transcribeWithDeepgram } from '../services/deepgramService.js';
import {
  getDiarizationMeta,
  normalizeDeepgramResponse,
  parsePastedTranscript,
  segmentsToTranscript
} from '../utils/normalizeTranscript.js';
import {
  buildDraftReport,
  extractTasksFromSegments,
  regenerateSummaryWithPrompt,
  resolveActionOwners,
  suggestSpeakerNames
} from '../services/ai/agents.js';
import { ROLE_PERMISSIONS, requireAuth, requireWorkspaceRole, resolveWorkspace } from '../middleware/auth.js';
import { buildWorkspaceContext, formatContextBrief, summarizeContextSnapshot, updateWorkspaceMemory } from '../services/contextBuilder.js';
import { loadWorkspaceMembers, syncTasksForMeeting } from '../services/taskService.js';

const router = Router();
router.use(requireAuth);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.resolve(__dirname, '../../uploads');
await fs.mkdir(uploadDir, { recursive: true });

const EXT_MIME_MAP = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.weba': 'audio/webm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg'
};

function inferMediaInfo(file) {
  const mime = (file.mimetype || '').toLowerCase();
  if (mime.startsWith('video/')) return { sourceType: 'video', mimeType: mime };
  if (mime.startsWith('audio/')) return { sourceType: 'audio', mimeType: mime };
  const ext = path.extname(file.originalname || '').toLowerCase();
  const mapped = EXT_MIME_MAP[ext];
  if (mapped) {
    return {
      sourceType: mapped.startsWith('video/') ? 'video' : 'audio',
      mimeType: mapped
    };
  }
  return null;
}

const storage = multer.diskStorage({
  destination: uploadDir,
  filename: (_req, file, cb) =>
    cb(null, `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`)
});

const upload = multer({
  storage,
  limits: { fileSize: 150 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (inferMediaInfo(file)) return cb(null, true);
    const err = new Error('Only audio and video files are supported.');
    err.status = 400;
    return cb(err, false);
  }
});

async function resolveWorkflowId(rawWorkflowId, workspaceId) {
  if (!rawWorkflowId || !mongoose.isValidObjectId(rawWorkflowId)) return null;
  const wf = await Workflow.findOne({ _id: rawWorkflowId, workspaceId }).select('_id').lean();
  return wf ? wf._id : null;
}

async function processTranscript({
  workspaceId,
  workflowId = null,
  createdBy = null,
  useContext = true,
  title,
  sourceType,
  segments,
  transcript,
  initialSpeakers = {},
  diarization = null
}) {
  const safeTitle = String(title || '').trim() || 'Untitled meeting';
  const meeting = await Meeting.create({
    workspaceId,
    workflowId,
    createdBy,
    title: safeTitle,
    sourceType,
    status: 'processing',
    transcript,
    segments,
    speakers: initialSpeakers,
    diarization
  });
  try {
    const workspaceMembers = await loadWorkspaceMembers(workspaceId);
    const context = useContext
      ? await buildWorkspaceContext({ workspaceId, workflowId, excludeMeetingId: meeting._id })
      : null;
    const contextBrief = formatContextBrief(context);
    meeting.contextSnapshot = summarizeContextSnapshot(context);

    // Store guessed names as pending suggestions so the user must approve before they are committed.
    const suggestions = await suggestSpeakerNames(segments, initialSpeakers, contextBrief);
    if (Object.keys(suggestions).length > 0) {
      meeting.speakerSuggestions = suggestions;
      meeting.markModified('speakerSuggestions');
    }
    meeting.report = await buildDraftReport(segments, initialSpeakers, contextBrief, {
      workspaceMembers,
      referenceDate: meeting.createdAt || new Date()
    });
    meeting.status = 'completed';
    await meeting.save();
    await syncTasksForMeeting(meeting, workspaceMembers);
    await updateWorkspaceMemory(workspaceId, meeting);
  } catch (error) {
    meeting.status = 'failed';
    meeting.error = error.message;
    await meeting.save();
  }
  return meeting;
}

function sendMeetingResult(res, meeting) {
  if (meeting.status === 'completed') return res.status(201).json(meeting);
  return res.status(502).json({
    ...meeting.toObject(),
    message: meeting.error || 'Processing failed.'
  });
}

function assertValidObjectId(id, res) {
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ message: 'Invalid meeting ID.' });
    return false;
  }
  return true;
}

async function authorizeMeeting(meetingId, userId, res, allowedRoles = ROLE_PERMISSIONS.view) {
  if (!assertValidObjectId(meetingId, res)) return null;
  const meeting = await Meeting.findById(meetingId);
  if (!meeting) {
    res.status(404).json({ message: 'Meeting not found.' });
    return null;
  }
  const auth = await resolveWorkspace(meeting.workspaceId, userId, allowedRoles);
  if (auth.error) {
    res.status(auth.error.status).json({ message: auth.error.message });
    return null;
  }
  return { meeting, workspace: auth.workspace, memberRole: auth.memberRole };
}

router.post('/transcript', requireWorkspaceRole(ROLE_PERMISSIONS.contribute), async (req, res, next) => {
  try {
    const { title, transcript, workflowId: rawWorkflowId, useContext } = req.body || {};
    if (typeof transcript !== 'string' || !transcript.trim()) {
      return res.status(400).json({ message: 'Transcript is required.' });
    }
    const workflowId = await resolveWorkflowId(rawWorkflowId, req.workspace._id);
    const { segments, speakers: initialSpeakers } = parsePastedTranscript(transcript);
    const meeting = await processTranscript({
      workspaceId: req.workspace._id,
      workflowId,
      createdBy: req.user._id,
      useContext: useContext !== false && useContext !== 'false',
      title,
      sourceType: 'transcript',
      segments,
      transcript: transcript.trim(),
      initialSpeakers
    });
    return sendMeetingResult(res, meeting);
  } catch (error) {
    return next(error);
  }
});

router.post('/upload', upload.single('file'), requireWorkspaceRole(ROLE_PERMISSIONS.contribute), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'Choose an audio or video file.' });
    const mediaInfo = inferMediaInfo(req.file);
    if (!mediaInfo) {
      const err = new Error('Only audio and video files are supported.');
      err.status = 400;
      throw err;
    }

    // Audio and supported video containers are sent directly to Deepgram (no FFmpeg needed).
    const multichannel = req.body?.multichannel === 'true' || req.body?.multichannel === true;
    const useContext = req.body?.useContext !== 'false' && req.body?.useContext !== false;
    const workflowId = await resolveWorkflowId(req.body?.workflowId, req.workspace._id);
    const dgResponse = await transcribeWithDeepgram(req.file.path, mediaInfo.mimeType, { multichannel });
    const segments = normalizeDeepgramResponse(dgResponse, { multichannel });
    if (!segments.length) throw new Error('No speech segments were returned by Deepgram.');

    const diarization = getDiarizationMeta(dgResponse, segments, { multichannel });
    if (diarization.warning) {
      console.warn('[Diarization warning]', diarization.warning);
    }

    const transcript = segmentsToTranscript(segments);
    const meeting = await processTranscript({
      workspaceId: req.workspace._id,
      workflowId,
      createdBy: req.user._id,
      useContext,
      title: req.body.title?.trim() || req.file.originalname,
      sourceType: mediaInfo.sourceType,
      segments,
      transcript,
      diarization
    });
    return sendMeetingResult(res, meeting);
  } catch (error) {
    return next(error);
  } finally {
    if (req.file?.path) await fs.unlink(req.file.path).catch(() => {});
  }
});

router.get('/', requireWorkspaceRole(ROLE_PERMISSIONS.view), async (req, res, next) => {
  try {
    const filter = { workspaceId: req.workspace._id };
    if (req.query?.workflowId && mongoose.isValidObjectId(req.query.workflowId)) {
      filter.workflowId = req.query.workflowId;
    }
    const meetings = await Meeting.find(filter).sort({ createdAt: -1 }).select('-segments -transcript');
    return res.json(meetings);
  } catch (e) {
    return next(e);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const found = await authorizeMeeting(req.params.id, req.user._id, res, ROLE_PERMISSIONS.view);
    if (!found) return;
    return res.json(found.meeting);
  } catch (e) {
    return next(e);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const found = await authorizeMeeting(req.params.id, req.user._id, res, ROLE_PERMISSIONS.deleteMeetings);
    if (!found) return;
    await Task.deleteMany({ meetingId: found.meeting._id });
    await found.meeting.deleteOne();
    return res.json({ ok: true });
  } catch (e) {
    return next(e);
  }
});

router.post('/:id/speakers/suggest', async (req, res, next) => {
  try {
    const found = await authorizeMeeting(req.params.id, req.user._id, res, ROLE_PERMISSIONS.contribute);
    if (!found) return;
    const { meeting } = found;
    const context = await buildWorkspaceContext({
      workspaceId: meeting.workspaceId,
      workflowId: meeting.workflowId,
      excludeMeetingId: meeting._id
    });
    const suggestions = await suggestSpeakerNames(
      meeting.segments || [],
      meeting.speakers || {},
      formatContextBrief(context)
    );
    meeting.speakerSuggestions = { ...(meeting.speakerSuggestions || {}), ...suggestions };
    meeting.markModified('speakerSuggestions');
    await meeting.save();
    return res.json(meeting);
  } catch (e) {
    return next(e);
  }
});

router.patch('/:id/speakers', async (req, res, next) => {
  try {
    const found = await authorizeMeeting(req.params.id, req.user._id, res, ROLE_PERMISSIONS.contribute);
    if (!found) return;
    const { meeting } = found;
    const mapping = req.body?.mapping && typeof req.body.mapping === 'object' && !Array.isArray(req.body.mapping)
      ? req.body.mapping
      : {};
    const rejectedIds = Array.isArray(req.body?.rejectedIds) ? req.body.rejectedIds.filter(id => typeof id === 'string') : [];
    if (Object.keys(mapping).length === 0 && rejectedIds.length === 0) {
      return res.status(400).json({ message: 'Provide mapping object or rejectedIds array.' });
    }

    const nextSuggestions = { ...(meeting.speakerSuggestions || {}) };
    const cleanMapping = {};
    for (const [id, rawName] of Object.entries(mapping)) {
      const name = String(rawName || '').trim();
      if (!name) continue;
      cleanMapping[id] = name;
      if (nextSuggestions[id]) {
        nextSuggestions[id] = { ...nextSuggestions[id], name, status: 'approved' };
      }
    }
    for (const id of rejectedIds) {
      if (nextSuggestions[id]) {
        nextSuggestions[id] = { ...nextSuggestions[id], status: 'rejected' };
      }
    }

    if (Object.keys(cleanMapping).length > 0) {
      meeting.speakers = { ...(meeting.speakers || {}), ...cleanMapping };
      meeting.markModified('speakers');
    }
    if (Object.keys(nextSuggestions).length > 0) {
      meeting.speakerSuggestions = nextSuggestions;
      meeting.markModified('speakerSuggestions');
    }
    if (meeting.sourceType !== 'transcript' && Array.isArray(meeting.segments) && meeting.segments.length > 0) {
      meeting.transcript = segmentsToTranscript(meeting.segments, meeting.speakers);
    }
    if (meeting.report && Array.isArray(meeting.report.actionItems)) {
      const workspaceMembers = await loadWorkspaceMembers(meeting.workspaceId);
      meeting.report.actionItems = resolveActionOwners(
        meeting.report.actionItems,
        meeting.segments || [],
        meeting.speakers,
        { workspaceMembers, referenceDate: meeting.createdAt || new Date() }
      );
      meeting.markModified('report');
    }
    await meeting.save();
    if (meeting.status === 'completed') {
      await syncTasksForMeeting(meeting);
    }
    return res.json(meeting);
  } catch (e) {
    return next(e);
  }
});

router.post('/:id/tasks/extract', async (req, res, next) => {
  try {
    const found = await authorizeMeeting(req.params.id, req.user._id, res, ROLE_PERMISSIONS.contribute);
    if (!found) return;
    const { meeting } = found;
    const segments = Array.isArray(meeting.segments) && meeting.segments.length > 0
      ? meeting.segments
      : meeting.transcript
        ? meeting.transcript.split(/\r?\n+/).map(t => t.trim()).filter(Boolean).map((text, i) => ({
            id: `SEG_${String(i + 1).padStart(3, '0')}`,
            speaker: null,
            start: 0,
            end: 0,
            text
          }))
        : [];
    if (segments.length === 0) {
      return res.status(400).json({ message: 'No transcript segments found to extract tasks from.' });
    }

    const workspaceMembers = await loadWorkspaceMembers(meeting.workspaceId);
    const context = await buildWorkspaceContext({
      workspaceId: meeting.workspaceId,
      workflowId: meeting.workflowId,
      excludeMeetingId: meeting._id
    });
    const extracted = await extractTasksFromSegments(
      segments,
      meeting.speakers || {},
      formatContextBrief(context),
      { workspaceMembers, referenceDate: meeting.createdAt || new Date() }
    );

    const existing = Array.isArray(meeting.report?.actionItems) ? meeting.report.actionItems : [];
    const seen = new Set(existing.map(i => String(i?.task || '').trim().toLowerCase()));
    const added = extracted.filter(item => {
      const key = String(item?.task || '').trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    if (!meeting.report) meeting.report = { summary: '', objective: null, keyTopics: [], decisions: [], actionItems: [], unresolvedPoints: [], followUps: [] };
    meeting.report.actionItems = [...existing, ...added];
    meeting.markModified('report');
    await meeting.save();
    await syncTasksForMeeting(meeting, workspaceMembers);
    return res.json({ meeting, addedCount: added.length, totalCount: meeting.report.actionItems.length });
  } catch (e) {
    return next(e);
  }
});

router.post('/:id/summary/accept', async (req, res, next) => {
  try {
    const found = await authorizeMeeting(req.params.id, req.user._id, res, ROLE_PERMISSIONS.finishTasks);
    if (!found) return;
    const { meeting } = found;
    if (!meeting.report) return res.status(400).json({ message: 'No summary available to accept.' });

    const prev = meeting.report.summaryReview || {};
    meeting.report.summaryReview = {
      ...prev,
      status: 'accepted',
      acceptedBy: req.user.name,
      acceptedAt: new Date().toISOString()
    };
    meeting.markModified('report');
    await meeting.save();
    await updateWorkspaceMemory(meeting.workspaceId, meeting);
    return res.json(meeting);
  } catch (e) {
    return next(e);
  }
});

router.patch('/:id/summary', async (req, res, next) => {
  try {
    const found = await authorizeMeeting(req.params.id, req.user._id, res, ROLE_PERMISSIONS.finishTasks);
    if (!found) return;
    const { meeting } = found;
    if (!meeting.report) return res.status(400).json({ message: 'No report available to edit.' });

    const summary = String(req.body?.summary ?? '').trim();
    if (!summary) return res.status(400).json({ message: 'Summary text cannot be empty.' });

    meeting.report.summary = summary;
    if (req.body?.objective !== undefined) {
      meeting.report.objective = String(req.body.objective || '').trim() || null;
    }
    if (req.body?.keyTopics !== undefined) {
      meeting.report.keyTopics = Array.isArray(req.body.keyTopics)
        ? req.body.keyTopics.map(t => String(t || '').trim()).filter(Boolean).slice(0, 12)
        : String(req.body.keyTopics || '')
            .split(',')
            .map(t => t.trim())
            .filter(Boolean)
            .slice(0, 12);
    }

    const prev = meeting.report.summaryReview || {};
    meeting.report.summaryReview = {
      ...prev,
      status: 'edited',
      acceptedBy: req.user.name,
      acceptedAt: new Date().toISOString(),
      revisionCount: (prev.revisionCount || 0) + 1
    };
    meeting.markModified('report');
    await meeting.save();
    await updateWorkspaceMemory(meeting.workspaceId, meeting);
    return res.json(meeting);
  } catch (e) {
    return next(e);
  }
});

router.post('/:id/summary/regenerate', async (req, res, next) => {
  try {
    const found = await authorizeMeeting(req.params.id, req.user._id, res, ROLE_PERMISSIONS.finishTasks);
    if (!found) return;
    const { meeting } = found;
    if (!meeting.report) return res.status(400).json({ message: 'No report available to refine.' });

    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt || prompt.length < 3) {
      return res.status(400).json({ message: 'Enter an instruction for how to improve the summary.' });
    }

    const segments = Array.isArray(meeting.segments) && meeting.segments.length > 0
      ? meeting.segments
      : meeting.transcript
        ? meeting.transcript.split(/\r?\n+/).map(t => t.trim()).filter(Boolean).map((text, i) => ({
            id: `SEG_${String(i + 1).padStart(3, '0')}`,
            speaker: null,
            start: 0,
            end: 0,
            text
          }))
        : [];
    if (segments.length === 0) {
      return res.status(400).json({ message: 'No transcript segments available to regenerate the summary.' });
    }

    const context = await buildWorkspaceContext({
      workspaceId: meeting.workspaceId,
      workflowId: meeting.workflowId,
      excludeMeetingId: meeting._id
    });
    const revised = await regenerateSummaryWithPrompt({
      segments,
      speakerNames: meeting.speakers || {},
      currentReport: meeting.report,
      userPrompt: prompt,
      contextBrief: formatContextBrief(context)
    });

    const prev = meeting.report.summaryReview || {};
    meeting.report.summary = revised.summary;
    meeting.report.objective = revised.objective;
    meeting.report.keyTopics = revised.keyTopics;
    meeting.report.summaryReview = {
      ...prev,
      status: 'pending',
      acceptedBy: null,
      acceptedAt: null,
      lastPrompt: prompt,
      revisionCount: (prev.revisionCount || 0) + 1
    };
    meeting.markModified('report');
    await meeting.save();
    return res.json(meeting);
  } catch (e) {
    return next(e);
  }
});

router.patch('/:id/report', async (req, res, next) => {
  try {
    const found = await authorizeMeeting(req.params.id, req.user._id, res, ROLE_PERMISSIONS.contribute);
    if (!found) return;
    const report = req.body?.report;
    if (!report || typeof report !== 'object' || Array.isArray(report)) {
      return res.status(400).json({ message: 'report object is required.' });
    }
    const canFinish = ROLE_PERMISSIONS.finishTasks.includes(found.memberRole);
    if (!canFinish && found.meeting.report) {
      // Only managers/leads/owners may modify summary text or its review status.
      report.summary = found.meeting.report.summary;
      report.objective = found.meeting.report.objective;
      report.keyTopics = found.meeting.report.keyTopics;
      report.summaryReview = found.meeting.report.summaryReview;
    }
    if (!canFinish && Array.isArray(report.actionItems) && Array.isArray(found.meeting.report?.actionItems)) {
      const prevItems = found.meeting.report.actionItems;
      report.actionItems = report.actionItems.map((item, idx) => {
        const prev = prevItems[idx];
        if (!prev) return item;
        if (item?.status === 'done' && prev.status !== 'done') {
          return { ...item, status: prev.status || 'open' };
        }
        if (prev.status === 'done' && item?.status !== 'done') {
          return { ...item, status: 'done' };
        }
        return item;
      });
    }
    found.meeting.report = report;
    found.meeting.markModified('report');
    await found.meeting.save();
    if (found.meeting.status === 'completed') {
      await syncTasksForMeeting(found.meeting);
    }
    return res.json(found.meeting);
  } catch (e) {
    return next(e);
  }
});

export default router;
