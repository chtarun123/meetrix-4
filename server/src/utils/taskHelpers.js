const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTH_NAMES = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11
};

const DEADLINE_PATTERNS = [
  /\b((?:by|before|due|on|until|no later than)\s+(?:next\s+|this\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\s+(?:morning|afternoon|evening|night|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?))?)/i,
  /\b((?:by|before|due|on|until)\s+(?:the\s+)?(?:\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?)(?:,?\s+\d{4})?)/i,
  /\b((?:by|before|due|until)\s+\d{4}-\d{2}-\d{2})/i,
  /\b((?:by|before|due|until)\s+\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)/i,
  /\b((?:by|before|due|until)\s+(?:end\s+of\s+(?:the\s+)?(?:day|week|month|sprint|quarter)|eod|eow|cob|today|tomorrow(?:\s+(?:morning|afternoon|evening|night))?|tonight|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|this\s+(?:week|friday|monday|tuesday|wednesday|thursday|evening|afternoon)|in\s+\d+\s+(?:hour|hours|day|days|week|weeks)|\d{1,2}(?::\d{2})?\s*(?:am|pm)))/i,
  /\b(end\s+of\s+(?:the\s+)?(?:day|week|month)|tomorrow(?:\s+(?:morning|afternoon|evening|night))?|tonight|today|eod|eow|next\s+week|this\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|within\s+\d+\s+(?:day|days|week|weeks))/i
];

export function extractDeadlineFromText(text) {
  if (!text || typeof text !== 'string') return null;
  for (const re of DEADLINE_PATTERNS) {
    const match = text.match(re);
    if (match && match[1]) {
      return match[1].trim().replace(/[.,;:!?]+$/, '');
    }
  }
  return null;
}

function startOfDayUTC(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

export function parseDueDate(deadlineText, referenceDate = new Date()) {
  if (!deadlineText || typeof deadlineText !== 'string') return null;
  const raw = deadlineText.trim().toLowerCase();
  const base = startOfDayUTC(referenceDate instanceof Date && !Number.isNaN(referenceDate.getTime()) ? referenceDate : new Date());

  // ISO YYYY-MM-DD
  const iso = raw.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const d = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // Month Day (e.g. "Dec 30", "30th December 2026")
  const md = raw.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/);
  const dm = !md && raw.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:,?\s+(\d{4}))?\b/);
  if (md || dm) {
    const monthKey = md ? md[1] : dm[2];
    const day = Number(md ? md[2] : dm[1]);
    const explicitYear = md ? md[3] : dm[3];
    const month = MONTH_NAMES[monthKey];
    if (month !== undefined && day >= 1 && day <= 31) {
      let year = explicitYear ? Number(explicitYear) : base.getUTCFullYear();
      let candidate = new Date(Date.UTC(year, month, day));
      if (!explicitYear && candidate < base) {
        candidate = new Date(Date.UTC(year + 1, month, day));
      }
      return candidate;
    }
  }

  // Relative phrases
  if (/\b(today|tonight|eod|cob|end\s+of\s+(?:the\s+)?day)\b/.test(raw)) return base;
  if (/\btomorrow\b/.test(raw)) return addDays(base, 1);

  const inDays = raw.match(/\b(?:in|within)\s+(\d+)\s+(day|days|week|weeks)\b/);
  if (inDays) {
    const n = Number(inDays[1]);
    return addDays(base, inDays[2].startsWith('week') ? n * 7 : n);
  }

  if (/\b(eow|end\s+of\s+(?:the\s+)?week)\b/.test(raw)) {
    const current = base.getUTCDay();
    const diff = (5 - current + 7) % 7 || 7;
    return addDays(base, diff);
  }

  if (/\bnext\s+week\b/.test(raw)) return addDays(base, 7);

  if (/\b(end\s+of\s+(?:the\s+)?month)\b/.test(raw)) {
    return new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0));
  }

  const dayMatch = raw.match(/\b(next\s+|this\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (dayMatch) {
    const targetDay = DAY_NAMES.indexOf(dayMatch[2]);
    const currentDay = base.getUTCDay();
    let delta = (targetDay - currentDay + 7) % 7;
    if (dayMatch[1]?.trim() === 'next') {
      delta = delta === 0 ? 7 : delta + (delta <= 2 ? 7 : 0);
    } else if (delta === 0) {
      delta = 7;
    }
    return addDays(base, delta);
  }

  return null;
}

export function detectPriority(taskText = '', deadlineText = '', evidenceText = '') {
  const combined = `${taskText} ${deadlineText} ${evidenceText}`.toLowerCase();
  if (/\b(asap|urgent|urgently|critical|blocker|immediately|today|tonight|eod|p0|high priority|must be done)\b/.test(combined)) {
    return 'high';
  }
  if (/\b(low priority|whenever|eventually|nice to have|later|no rush|someday|p2)\b/.test(combined)) {
    return 'low';
  }
  return 'medium';
}

export function isTaskOverdue(task) {
  if (!task || task.status === 'done' || !task.dueDate) return false;
  const due = new Date(task.dueDate);
  if (Number.isNaN(due.getTime())) return false;
  const today = startOfDayUTC(new Date());
  return due < today;
}

const FULL_OR_SHORT_MONTH_RE =
  /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi;

/**
 * Corrects accidental past-year attachments in generated prose (e.g., LLM writing
 * "January 29, 2026" during a Dec 23, 2026 meeting when the transcript only said "January 29").
 * Leaves dates untouched if that exact month+day+year actually appeared in the transcript.
 */
export function fixNearestUpcomingYearInText(text, transcriptText = '', referenceDate = new Date()) {
  if (!text || typeof text !== 'string') return text;
  const base = startOfDayUTC(
    referenceDate instanceof Date && !Number.isNaN(referenceDate.getTime()) ? referenceDate : new Date()
  );
  const transcriptLower = String(transcriptText || '').toLowerCase();

  return text.replace(FULL_OR_SHORT_MONTH_RE, (full, monthStr, dayStr, yearStr) => {
    const monthIdx = MONTH_NAMES[monthStr.toLowerCase()];
    const day = Number(dayStr);
    const writtenYear = Number(yearStr);
    if (monthIdx === undefined || day < 1 || day > 31) return full;

    // Respect explicit years that actually appeared in the source transcript (Month-Day-Year, Day-Month-Year, or ISO).
    const explicitMDY = new RegExp(`\\b${monthStr}\\s+${day}(?:st|nd|rd|th)?,?\\s+${writtenYear}\\b`, 'i');
    const explicitDMY = new RegExp(`\\b${day}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${monthStr},?\\s+${writtenYear}\\b`, 'i');
    const isoStr = `${writtenYear}-${String(monthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (explicitMDY.test(transcriptLower) || explicitDMY.test(transcriptLower) || transcriptLower.includes(isoStr)) {
      return full;
    }

    const writtenDate = new Date(Date.UTC(writtenYear, monthIdx, day));
    if (Number.isNaN(writtenDate.getTime())) return full;

    // Only roll forward if the written date is strictly in the past (before meeting date).
    if (writtenDate < base) {
      const currentYearCandidate = new Date(Date.UTC(base.getUTCFullYear(), monthIdx, day));
      const nearestYear = currentYearCandidate < base
        ? base.getUTCFullYear() + 1
        : base.getUTCFullYear();
      if (nearestYear !== writtenYear) {
        return full.replace(yearStr, String(nearestYear));
      }
    }
    return full;
  });
}

/**
 * Matches a task owner name against workspace members (exact full name, email prefix,
 * or unambiguous unique first-name match).
 */
export function matchWorkspaceMember(ownerName, populatedMembers = []) {
  if (!ownerName || !Array.isArray(populatedMembers) || populatedMembers.length === 0) return null;
  const target = String(ownerName).trim().toLowerCase();
  if (!target || /^speaker[\s_-]*\d+$/i.test(target)) return null;

  const normalized = populatedMembers
    .map(m => {
      const u = m.userId && typeof m.userId === 'object' ? m.userId : null;
      if (!u?._id) return null;
      const fullName = String(u.name || '').trim().toLowerCase();
      const email = String(u.email || '').trim().toLowerCase();
      const firstName = fullName.split(/\s+/)[0] || '';
      const emailPrefix = email.split('@')[0] || '';
      return { userId: u._id, name: u.name, fullName, firstName, email, emailPrefix };
    })
    .filter(Boolean);

  // 1. Exact full name or exact email
  const exact = normalized.find(m => m.fullName === target || m.email === target);
  if (exact) return exact;

  // 2. Unique first-name match (e.g., "Rohit" -> "Rohit Sharma"); bail out if multiple members share that first name.
  const targetFirst = target.split(/\s+/)[0];
  if (targetFirst && targetFirst.length >= 2) {
    const byFirst = normalized.filter(m => m.firstName === targetFirst);
    if (byFirst.length === 1) return byFirst[0];
    if (byFirst.length > 1) return null;
  }

  // 3. Target matches email prefix (only if unique)
  const byEmailPrefix = normalized.filter(m => m.emailPrefix && m.emailPrefix === target);
  if (byEmailPrefix.length === 1) return byEmailPrefix[0];

  // 4. Full name starts with or contains target cleanly (unique)
  const byContains = normalized.filter(m => m.fullName && (m.fullName.includes(target) || target.includes(m.fullName)));
  if (byContains.length === 1) return byContains[0];

  return null;
}
