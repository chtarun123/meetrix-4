import { callLLM } from './llmClient.js';
import {
  detectPriority,
  extractDeadlineFromText,
  fixNearestUpcomingYearInText,
  matchWorkspaceMember,
  parseDueDate
} from '../../utils/taskHelpers.js';

const transcriptText = (segments, speakerNames = {}) =>
  segments
    .map(s => {
      const start = Number.isFinite(s.start) ? s.start.toFixed(2) : '0.00';
      const end = Number.isFinite(s.end) ? s.end.toFixed(2) : '0.00';
      const speaker = (s.speaker && speakerNames?.[s.speaker]) || s.speaker || 'unknown';
      return `${s.id} | ${speaker} | ${start}-${end}s | ${s.text}`;
    })
    .join('\n');

const parseJSON = raw => {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('LLM returned an empty response.');
  }
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        throw new Error('LLM returned invalid JSON.');
      }
    }
    throw new Error('LLM returned invalid JSON.');
  }
};

const asArray = value => (Array.isArray(value) ? value : []);
const extractList = (settled, keys) => {
  if (!settled || settled.status !== 'fulfilled') return [];
  const val = settled.value;
  if (Array.isArray(val)) return val;
  for (const key of keys) {
    if (Array.isArray(val?.[key])) return val[key];
  }
  return [];
};
const TASK_CUE_RE =
  /\b(will|i['’]ll|we['’]ll|need(?:s)? to|have to|has to|must|should|please|send|share|prepare|submit|review|update|fix|build|create|write|schedule|book|email|call|check|follow up|assign|complete|finish|deliver|deadline|due|tomorrow|by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|eod|eow))\b/i;
const providerFor = role => (process.env[`${role.toUpperCase()}_PROVIDER`] || 'gemini').toLowerCase();
const evidenceRule =
  'Use only information supported by the transcript. Never invent names, dates, owners, or decisions. Use evidence_segment_ids referencing the supplied segment IDs. If unknown, use null. Return valid JSON only.';

async function run(role, system, segments, schemaHint, speakerNames = {}, extraContext = '') {
  const raw = await callLLM({
    provider: providerFor(role),
    system: `${system}\n${evidenceRule}`,
    prompt: `${extraContext ? `${extraContext}\n\n` : ''}TRANSCRIPT SEGMENTS:\n${transcriptText(segments, speakerNames)}\n\nReturn JSON matching this shape: ${schemaHint}`
  });
  return parseJSON(raw);
}

const SELF_COMMITMENT_RE =
  /\b(i['’]ll|i will|i can|i['’]m going to|i am going to|let me|i shall|i['’]m taking|i['’]ll take|i['’]ll handle|i['’]ll send|i['’]ll prepare|i['’]ll share|i['’]ll follow up|i['’]ll check)\b/i;

const PLACEHOLDER_OWNERS = new Set(['', 'null', 'none', 'n/a', 'na', 'tbd', 'unknown', 'unassigned', 'someone', 'team', 'everyone']);

export function resolveActionOwners(
  actionItems,
  segments,
  speakerNames = {},
  { workspaceMembers = [], referenceDate = new Date() } = {}
) {
  const segList = Array.isArray(segments) ? segments : [];
  const segById = new Map(segList.map(s => [s.id, s]));
  const segIndexById = new Map(segList.map((s, idx) => [s.id, idx]));
  const validSpeakerIds = new Set(segList.map(s => s.speaker).filter(Boolean));
  const distinctSpeakerCount = validSpeakerIds.size;
  const nameToSpeakerId = new Map();
  for (const [id, name] of Object.entries(speakerNames || {})) {
    const clean = String(name || '').trim().toLowerCase();
    if (clean && validSpeakerIds.has(id)) nameToSpeakerId.set(clean, id);
  }

  return asArray(actionItems)
    .filter(item => item && typeof item === 'object')
    .map(item => {
      const rawOwner = typeof item.owner === 'string' ? item.owner.trim() : '';
      let owner = PLACEHOLDER_OWNERS.has(rawOwner.toLowerCase()) ? null : rawOwner;
      let ownerSpeakerId =
        typeof item.owner_speaker_id === 'string' && validSpeakerIds.has(item.owner_speaker_id.trim())
          ? item.owner_speaker_id.trim()
          : null;

      if (!ownerSpeakerId && owner) {
        const spMatch = owner.match(/^speaker[\s_-]*(\d+)$/i);
        if (spMatch && validSpeakerIds.has(`speaker_${spMatch[1]}`)) {
          ownerSpeakerId = `speaker_${spMatch[1]}`;
        } else if (nameToSpeakerId.has(owner.toLowerCase())) {
          ownerSpeakerId = nameToSpeakerId.get(owner.toLowerCase());
        }
      }

      if (ownerSpeakerId && speakerNames?.[ownerSpeakerId]) {
        owner = speakerNames[ownerSpeakerId];
      } else if (!owner && ownerSpeakerId) {
        owner = ownerSpeakerId;
      }

      let confidence = ['explicit', 'inferred', 'unassigned'].includes(item.owner_confidence)
        ? item.owner_confidence
        : owner
          ? 'explicit'
          : 'unassigned';
      let basis = typeof item.owner_basis === 'string' && item.owner_basis.trim() ? item.owner_basis.trim() : null;

      const evidenceIds = asArray(item.evidence_segment_ids);
      const evidenceSegs = evidenceIds.map(id => segById.get(id)).filter(Boolean);

      // Guardrail: only fall back to the speaking turn's speaker ID on multi-speaker transcripts
      // so single-voice roleplay/narration clips don't falsely blame one voice for every action.
      if (!owner && !ownerSpeakerId && distinctSpeakerCount >= 2) {
        const committedSegs = evidenceSegs.filter(s => s.speaker && SELF_COMMITMENT_RE.test(s.text));
        const uniqueCommitted = [...new Set(committedSegs.map(s => s.speaker))];
        if (uniqueCommitted.length === 1) {
          ownerSpeakerId = uniqueCommitted[0];
          owner = speakerNames?.[ownerSpeakerId] || ownerSpeakerId;
          confidence = 'inferred';
          basis = basis || `Self-committed by ${owner.replace('speaker_', 'Speaker ')} in ${committedSegs[0].id}.`;
        }
      }

      // Deterministic deadline extraction fallback: check evidence segments and the immediately following segment.
      const adjacentSegs = [];
      for (const id of evidenceIds) {
        const idx = segIndexById.get(id);
        if (idx !== undefined && segList[idx + 1]) adjacentSegs.push(segList[idx + 1]);
      }
      const evidenceText = evidenceSegs.map(s => s.text).join(' ');
      const fallbackDeadlineText =
        extractDeadlineFromText(evidenceText) ||
        extractDeadlineFromText(adjacentSegs.map(s => s.text).join(' ')) ||
        null;

      const rawDeadline = typeof item.deadline === 'string' ? item.deadline.trim() : '';
      const deadline =
        rawDeadline && !/^(none|null|n\/a|na|tbd|not specified|unspecified|soon|later|eventually|sometime|as soon as possible)$/i.test(rawDeadline)
          ? rawDeadline
          : fallbackDeadlineText;

      const rawDueDate = typeof item.due_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.due_date.trim())
        ? item.due_date.trim()
        : null;
      const explicitYearInDeadline = Boolean(deadline && /\b(?:19|20)\d{2}\b/.test(deadline));
      const deterministicDue = parseDueDate(deadline, referenceDate);
      const llmDue = rawDueDate ? new Date(`${rawDueDate}T00:00:00.000Z`) : null;
      const refStart = new Date(Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth(), referenceDate.getUTCDate()));
      // Prefer nearest-upcoming deterministic date whenever the deadline text has no explicit year
      // or when the LLM accidentally picked a past year.
      let parsedDue = null;
      if (!explicitYearInDeadline && deterministicDue) {
        parsedDue = deterministicDue;
      } else if (llmDue && !Number.isNaN(llmDue.getTime())) {
        if (!explicitYearInDeadline && llmDue < refStart && deterministicDue) {
          parsedDue = deterministicDue;
        } else {
          parsedDue = llmDue;
        }
      } else {
        parsedDue = deterministicDue;
      }
      const dueDateIso = parsedDue && !Number.isNaN(parsedDue.getTime()) ? parsedDue.toISOString().slice(0, 10) : null;

      // Match owner name against real workspace/group members when available.
      let assigneeUserId = item.assigneeUserId || null;
      if (!assigneeUserId && owner && workspaceMembers.length > 0) {
        const matchedMember = matchWorkspaceMember(owner, workspaceMembers);
        if (matchedMember) {
          assigneeUserId = String(matchedMember.userId);
          // Prefer canonical member full name when confidence is explicit/inferred
          owner = matchedMember.name;
        }
      }

      const priority = ['high', 'medium', 'low'].includes(item.priority)
        ? item.priority
        : detectPriority(item.task || '', deadline || '', evidenceText);

      if (!owner) {
        confidence = 'unassigned';
        basis = basis || 'No specific person committed or was assigned in the transcript.';
      }

      const status =
        item.status === 'done' || item.status === 'completed' || item.status === 'finished'
          ? 'done'
          : item.status === 'in_progress' || item.status === 'in progress'
            ? 'in_progress'
            : 'open';

      return {
        ...item,
        owner,
        owner_speaker_id: ownerSpeakerId,
        owner_confidence: confidence,
        owner_basis: basis,
        assigneeUserId,
        deadline: deadline || null,
        due_date: dueDateIso,
        priority,
        status
      };
    });
}

/**
 * Guesses real names for anonymous speaker IDs (speaker_0, speaker_1, ...) using explicit
 * and contextual cues in the transcript. Returns PENDING suggestions for human approval —
 * callers must NOT silently treat these as confirmed speaker identities.
 */
export async function suggestSpeakerNames(segments, existingSpeakers = {}, contextBrief = '') {
  const unmappedIds = [...new Set(segments.map(s => s.speaker).filter(id => id && !existingSpeakers?.[id]))];
  if (unmappedIds.length === 0) return {};

  const fullTextLower = segments.map(s => s.text).join(' ').toLowerCase();
  const validIds = new Set(segments.map(s => s.id));
  const escapeRegExp = str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  try {
    const raw = await callLLM({
      provider: providerFor('summary'),
      system: [
        'You propose likely participant names for anonymous speaker IDs so a human reviewer can approve or reject each guess.',
        'Use ONLY names that appear in the transcript. Never invent a name that is not in the text.',
        'If prior workspace context lists known team members, use that ONLY to confirm spelling or recognize a participant whose name actually appears in the current transcript.',
        'Assign confidence carefully:',
        '- "high": direct self-introduction (e.g., "Hi, I am Priya" or "I\'m Carol Fletcher").',
        '- "medium": unambiguous direct address followed by that speaker replying (e.g., "Mike, could you update us?" followed by the next speaker answering).',
        '- "low": weaker contextual clue where a reviewer must double-check.',
        'Omit any speaker ID that has no plausible clue in the transcript.',
        'In "reason", briefly explain the clue (1 short sentence).',
        'Return valid JSON only.'
      ].join('\n'),
      prompt: `${contextBrief ? `${contextBrief}\n\n` : ''}UNMAPPED SPEAKER IDs: ${JSON.stringify(unmappedIds)}\n\nTRANSCRIPT SEGMENTS:\n${transcriptText(segments, existingSpeakers)}\n\nReturn JSON matching this shape: {"suggestions":[{"speaker_id":"speaker_0","name":"string","confidence":"high|medium|low","reason":"string","evidence_segment_ids":["SEG_001"]}]}`
    });
    const parsed = parseJSON(raw);
    const items = Array.isArray(parsed) ? parsed : asArray(parsed?.suggestions ?? parsed?.mappings);
    const suggestions = {};

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const speakerId = String(item.speaker_id || '').trim();
      const name = String(item.name || '').trim();
      const evidenceIds = asArray(item.evidence_segment_ids).filter(id => validIds.has(id));
      if (!unmappedIds.includes(speakerId)) continue;
      if (!name || name.length > 40 || /^speaker[\s_-]*\d+$/i.test(name) || /^unknown/i.test(name)) continue;
      if (evidenceIds.length === 0) continue;

      // Guardrail: at least the first token of the guessed name must appear verbatim in the transcript.
      const firstToken = name.split(/\s+/)[0];
      if (!firstToken || firstToken.length < 2) continue;
      const namePattern = new RegExp(`\\b${escapeRegExp(firstToken.toLowerCase())}\\b`, 'i');
      if (!namePattern.test(fullTextLower)) continue;

      const confidence = ['high', 'medium', 'low'].includes(item.confidence) ? item.confidence : 'low';
      const reason =
        typeof item.reason === 'string' && item.reason.trim()
          ? item.reason.trim()
          : `Name "${name}" was referenced around ${evidenceIds[0]}.`;

      suggestions[speakerId] = {
        name,
        confidence,
        reason,
        evidence_segment_ids: evidenceIds,
        status: 'pending'
      };
    }

    return suggestions;
  } catch (error) {
    console.warn('[Speaker suggestion skipped]', error.message);
    return {};
  }
}

export const inferSpeakerNames = suggestSpeakerNames;

function buildActionContext(segments, speakerNames = {}, workspaceMembers = [], contextBrief = '', referenceDate = new Date()) {
  const distinctSpeakers = [...new Set(segments.map(s => s.speaker).filter(Boolean))];
  const speakerRoster =
    distinctSpeakers.length > 0
      ? `SPEAKER ROSTER: ${distinctSpeakers.map(id => `${id}${speakerNames?.[id] ? ` = ${speakerNames[id]}` : ''}`).join(', ')}`
      : 'SPEAKER ROSTER: none detected';

  const memberNames = workspaceMembers
    .map(m => {
      const u = m.userId && typeof m.userId === 'object' ? m.userId : null;
      return u?.name ? `${u.name}${m.role ? ` (${m.role})` : ''}` : null;
    })
    .filter(Boolean);
  const memberRoster = memberNames.length > 0
    ? `TEAM MEMBERS (match owner names to these exact names when unambiguous): ${memberNames.join(', ')}`
    : '';
  const refDateIso = (referenceDate instanceof Date && !Number.isNaN(referenceDate.getTime()) ? referenceDate : new Date())
    .toISOString()
    .slice(0, 10);

  return {
    refDateIso,
    actionHeader: [`MEETING DATE: ${refDateIso}`, speakerRoster, memberRoster, contextBrief].filter(Boolean).join('\n\n')
  };
}

function buildActionSystem(refDateIso, extraStrict = false) {
  const lines = [
    'Thoroughly extract EVERY concrete, actionable task, follow-up, deliverable, review, request, or commitment discussed in the transcript.',
    'Do NOT miss small or casual tasks (e.g., sending an email, sharing a deck/number/link, booking a call, updating docs, reviewing a PR, purchasing an item, escalating an issue, preparing a report, calling a client).',
    'Even if a task has no explicit deadline or no explicit owner yet, STILL extract it so the manager can assign it.',
    'Determine the OWNER carefully:',
    '1. Self-commitment (owner_confidence="explicit"): If a speaker says "I will / I\'ll / I can / Let me / I\'m going to / I\'ll take care of <task>", assign that speaker (use their real name from the speaker/team roster, or their speaker ID like speaker_1). Set owner_speaker_id accordingly.',
    '2. Direct assignment (owner_confidence="explicit"): If someone assigns a task by name ("Peter, please prepare the quote", "Rohit, handle the API"), assign that named person (use exact TEAM MEMBERS spelling if it matches).',
    '3. Delegated request + acceptance (owner_confidence="inferred"): If speaker A asks "Can you send the slides?" and speaker B replies "Sure / Yes / Okay / On it", assign speaker B (and set owner_speaker_id to B\'s speaker ID).',
    '4. Speaker IDs may swap between meetings: NEVER assume speaker_0/speaker_1/speaker_2 refers to the same person as in earlier meetings unless confirmed in the current SPEAKER ROSTER or current transcript!',
    '5. Single-speaker warning: If the transcript has only 1 speaker ID reading BOTH sides of a dialogue, do NOT blindly assign every task to that single speaker ID — only assign a real name if explicitly stated in the text, otherwise leave owner as null.',
    '6. Group / ambiguous ("We should review this", "Someone needs to check"): set owner=null, owner_speaker_id=null, owner_confidence="unassigned".',
    'Determine the DEADLINE carefully for every task:',
    '- Always capture the EXACT disclosed deadline wording in "deadline" (e.g., "by Friday", "tomorrow morning", "before next Monday", "EOD", "Dec 30", "within 2 days", "this week"). Do NOT omit any mentioned timeframe!',
    `- Resolve "due_date" to YYYY-MM-DD using the NEAREST UPCOMING occurrence on or after MEETING DATE (${refDateIso}). Example: if MEETING DATE is 2026-12-23, "January 29" MUST resolve to 2027-01-29 (NOT 2026-01-29), and "Dec 30" resolves to 2026-12-30.`,
    '- Assign "priority": "high" (urgent/ASAP/critical/blocker/today/EOD), "low" (no rush/nice to have/later), or "medium" (default).',
    'Always explain briefly in "owner_basis" why the owner was chosen or left unassigned.'
  ];
  if (extraStrict) {
    lines.push('IMPORTANT: Look line-by-line for ANY implied next step, promise, request, or follow-up that could become a to-do item.');
  }
  return lines.join('\n');
}

const ACTION_SCHEMA_HINT =
  '{"actionItems":[{"task":"string","owner":"string|null","owner_speaker_id":"speaker_0|null","owner_confidence":"explicit|inferred|unassigned","owner_basis":"string","deadline":"string|null","due_date":"YYYY-MM-DD|null","priority":"high|medium|low","status":"open","evidence_segment_ids":["SEG_001"]}]}';

export async function extractTasksFromSegments(
  segments,
  speakerNames = {},
  contextBrief = '',
  { workspaceMembers = [], referenceDate = new Date() } = {}
) {
  const { refDateIso, actionHeader } = buildActionContext(segments, speakerNames, workspaceMembers, contextBrief, referenceDate);
  const parsed = await run(
    'actions',
    buildActionSystem(refDateIso, true),
    segments,
    ACTION_SCHEMA_HINT,
    speakerNames,
    actionHeader
  );
  const list = Array.isArray(parsed)
    ? parsed
    : asArray(parsed?.actionItems ?? parsed?.tasks ?? parsed?.items ?? parsed?.action_items);
  const validIds = new Set(segments.map(s => s.id));
  const cleaned = list
    .filter(i => i && typeof i === 'object' && String(i.task || '').trim())
    .map(i => ({ ...i, evidence_segment_ids: asArray(i.evidence_segment_ids).filter(id => validIds.has(id)) }));
  return resolveActionOwners(cleaned, segments, speakerNames, { workspaceMembers, referenceDate });
}

export async function regenerateSummaryWithPrompt({
  segments = [],
  speakerNames = {},
  currentReport = {},
  userPrompt,
  contextBrief = ''
}) {
  const cleanPrompt = String(userPrompt || '').trim();
  if (!cleanPrompt) throw new Error('Revision prompt is required.');

  const header = [
    contextBrief,
    `CURRENT SUMMARY:\n${currentReport?.summary || '(empty)'}`,
    currentReport?.objective ? `CURRENT OBJECTIVE:\n${currentReport.objective}` : '',
    Array.isArray(currentReport?.keyTopics) && currentReport.keyTopics.length
      ? `CURRENT KEY TOPICS: ${currentReport.keyTopics.join(', ')}`
      : '',
    `MANAGER REVISION INSTRUCTION:\n${cleanPrompt}`
  ]
    .filter(Boolean)
    .join('\n\n');

  const parsed = await run(
    'summary',
    [
      'You are revising a meeting executive summary, objective, and key topics according to the manager\'s instruction.',
      'Follow the manager\'s style, length, focus, or formatting instruction closely.',
      'Stay strictly factual to the transcript and supplied context. Never invent names, dates, decisions, or tasks that were not discussed.'
    ].join('\n'),
    segments,
    '{"summary":"string","objective":"string|null","keyTopics":["string"]}',
    speakerNames,
    header
  );

  const summary =
    typeof parsed?.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim()
      : currentReport?.summary || '';
  if (!summary) throw new Error('AI returned an empty summary.');

  return {
    summary,
    objective:
      typeof parsed?.objective === 'string'
        ? parsed.objective.trim() || null
        : parsed?.objective === null
          ? null
          : currentReport?.objective ?? null,
    keyTopics: Array.isArray(parsed?.keyTopics)
      ? parsed.keyTopics.map(t => String(t || '').trim()).filter(Boolean).slice(0, 12)
      : asArray(currentReport?.keyTopics)
  };
}

export async function buildDraftReport(
  segments,
  speakerNames = {},
  contextBrief = '',
  { workspaceMembers = [], referenceDate = new Date() } = {}
) {
  const roleNames = ['summary', 'decisions', 'actions', 'unresolved'];
  const { refDateIso, actionHeader } = buildActionContext(segments, speakerNames, workspaceMembers, contextBrief, referenceDate);
  const actionSystem = buildActionSystem(refDateIso, false);

  const dateRule = `DATE RULE: MEETING DATE is ${refDateIso}. Whenever a date or deadline omits a year (e.g., "January 15", "January 29", "Dec 30", "Wednesday", "next Tuesday"), ALWAYS use the NEAREST UPCOMING occurrence on or after ${refDateIso} (for example, from 2026-12-23, "January 29" is January 29, 2027 — never 2026).`;
  const summaryContext = [dateRule, contextBrief].filter(Boolean).join('\n\n');

  const tasks = [
    run(
      'summary',
      'You are a concise meeting analyst. Extract an accurate executive summary, meeting objective, and key topics. When prior context is supplied, briefly tie progress back to previous meetings without inventing facts.',
      segments,
      '{"summary":"string","objective":"string|null","keyTopics":["string"]}',
      speakerNames,
      summaryContext
    ),
    run(
      'decisions',
      'Extract decisions. Distinguish confirmed, proposed, rejected, deferred, and unclear decisions.',
      segments,
      '{"decisions":[{"decision":"string","status":"confirmed|proposed|rejected|deferred|unclear","evidence_segment_ids":["SEG_001"]}]}',
      speakerNames,
      summaryContext
    ),
    run(
      'actions',
      actionSystem,
      segments,
      ACTION_SCHEMA_HINT,
      speakerNames,
      actionHeader
    ),
    run(
      'unresolved',
      'Identify unresolved questions, disagreements, risks, and topics explicitly deferred.',
      segments,
      '{"unresolvedPoints":[{"point":"string","reason":"string|null","evidence_segment_ids":["SEG_001"]}]}',
      speakerNames,
      summaryContext
    )
  ];

  if (contextBrief) {
    roleNames.push('continuity');
    tasks.push(
      run(
        'summary',
        'Compare the CURRENT transcript against PREVIOUS WORKSPACE CONTEXT. Identify only items explicitly referenced or updated in the current meeting (completed tasks, progressed tasks, still open tasks, revisited unresolved points, or conflicts with previous decisions). Do not invent updates.',
        segments,
        '{"followUps":[{"item":"string","status":"completed|progressed|still_open|revisited|conflict","source_meeting_title":"string","update":"string","evidence_segment_ids":["SEG_001"]}]}',
        speakerNames,
        summaryContext
      )
    );
  }

  const results = await Promise.allSettled(tasks);
  const extractionErrors = results
    .map((r, i) =>
      r.status === 'rejected'
        ? { section: roleNames[i], message: r.reason?.message || 'Unknown error' }
        : null
    )
    .filter(Boolean);

  // If every extraction call failed, mark the whole meeting failed instead of saving a fake completed report.
  if (extractionErrors.length === results.length) {
    const details = extractionErrors.map(e => `${e.section}: ${e.message}`).join(' | ');
    throw new Error(`All AI extraction steps failed. ${details}`);
  }

  const [summary, decisions, actions, unresolved, continuity] = results;
  let actionItems = extractList(actions, ['actionItems', 'tasks', 'items', 'action_items']);

  // Second-pass sweep: if the first pass returned 0 tasks but the transcript clearly mentions commitments/actions,
  // re-run a focused line-by-line task extraction so spoken tasks are never silently missed.
  const fullText = segments.map(s => s.text || '').join(' ');
  if (actionItems.length === 0 && TASK_CUE_RE.test(fullText)) {
    try {
      const retryItems = await extractTasksFromSegments(segments, speakerNames, contextBrief, {
        workspaceMembers,
        referenceDate
      });
      if (retryItems.length > 0) actionItems = retryItems;
    } catch (err) {
      console.warn('[Task sweep retry skipped]', err.message);
    }
  }

  const report = {
    summary:
      summary.status === 'fulfilled' && typeof summary.value?.summary === 'string'
        ? summary.value.summary
        : 'Summary extraction failed.',
    objective: summary.status === 'fulfilled' ? summary.value?.objective ?? null : null,
    keyTopics: summary.status === 'fulfilled' ? asArray(summary.value?.keyTopics) : [],
    decisions: extractList(decisions, ['decisions', 'items']),
    actionItems,
    unresolvedPoints: extractList(unresolved, ['unresolvedPoints', 'unresolved', 'points', 'items']),
    followUps: extractList(continuity, ['followUps', 'follow_ups', 'updates', 'items']),
    extractionErrors
  };
  return validateReport(report, segments, speakerNames, { workspaceMembers, referenceDate, contextBrief });
}

async function validateReport(report, segments, speakerNames = {}, ownerOptions = {}) {
  const validIds = new Set(segments.map(s => s.id));
  const referenceDate = ownerOptions.referenceDate instanceof Date && !Number.isNaN(ownerOptions.referenceDate.getTime())
    ? ownerOptions.referenceDate
    : new Date();
  const refDateIso = referenceDate.toISOString().slice(0, 10);
  const fullTranscript = segments.map(s => s.text || '').join(' ');
  const contextBrief = ownerOptions.contextBrief || '';

  const cleanEvidence = item => ({
    ...item,
    evidence_segment_ids: asArray(item.evidence_segment_ids).filter(id => validIds.has(id))
  });

  // Normalize accidental past-year attachments (e.g., "January 29, 2026" during a Dec 2026 meeting -> "January 29, 2027").
  const fixDate = str => (typeof str === 'string' ? fixNearestUpcomingYearInText(str, fullTranscript, referenceDate) : str);
  report.summary = fixDate(report.summary);
  report.objective = fixDate(report.objective);

  report.decisions = report.decisions
    .filter(i => i && typeof i === 'object')
    .map(i => cleanEvidence({ ...i, decision: fixDate(i.decision) }));
  report.actionItems = resolveActionOwners(
    report.actionItems.filter(i => i && typeof i === 'object').map(cleanEvidence),
    segments,
    speakerNames,
    ownerOptions
  );
  report.unresolvedPoints = report.unresolvedPoints
    .filter(i => i && typeof i === 'object')
    .map(i => cleanEvidence({ ...i, point: fixDate(i.point), reason: fixDate(i.reason) }));
  report.followUps = asArray(report.followUps)
    .filter(i => i && typeof i === 'object')
    .map(i => cleanEvidence({ ...i, item: fixDate(i.item), update: fixDate(i.update) }));

  // A second provider can independently flag unsupported claims. This is a review aid, not a guarantee.
  const provider = providerFor('validator');
  try {
    const raw = await callLLM({
      provider,
      system: [
        'You are a strict fact checker. Flag only genuinely unsupported or contradicted claims.',
        `MEETING DATE is ${refDateIso}. Resolving relative or year-less dates ("next Tuesday", "Wednesday", "Dec 30", "January 15", "January 29") to the NEAREST UPCOMING date/year on or after ${refDateIso} is EXPECTED and VALID — do NOT flag those as unsupported!`,
        'Only flag a date if it resolves to the WRONG year (e.g., a past year) or contradicts the transcript.',
        'Claims in "followUps" are allowed to cite items from PREVIOUS WORKSPACE CONTEXT when provided — do NOT flag them merely for referencing prior meetings.',
        'Do NOT rewrite the report.'
      ].join('\n'),
      prompt: `${contextBrief ? `${contextBrief}\n\n` : ''}TRANSCRIPT:\n${transcriptText(segments, speakerNames)}\n\nREPORT:\n${JSON.stringify(report)}\n\nReturn JSON: {"warnings":[{"section":"string","claim":"string","reason":"string"}]}`
    });
    const parsed = parseJSON(raw);
    report.validationWarnings = asArray(parsed?.warnings);
  } catch (error) {
    report.validationWarnings = [];
    report.validationNote = `Independent validation unavailable: ${error.message}`;
  }
  return report;
}
