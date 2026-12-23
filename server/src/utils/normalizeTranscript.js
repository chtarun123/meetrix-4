const toNum = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
const wordText = word => String(word?.punctuated_word ?? word?.word ?? '').trim();

function formatSegmentList(rawSegments) {
  return rawSegments
    .map(seg => ({
      speaker: seg.speaker || null,
      start: toNum(seg.start),
      end: toNum(seg.end),
      text: String(seg.text ?? '').trim()
    }))
    .filter(seg => seg.text)
    .map((seg, index) => ({
      id: `SEG_${String(index + 1).padStart(3, '0')}`,
      ...seg
    }));
}

function groupWordsBySpeaker(words, forcedSpeaker = null, fallbackSpeaker = null) {
  const turns = [];
  for (const w of words) {
    const token = wordText(w);
    if (!token) continue;

    const start = toNum(w.start);
    const end = toNum(w.end);
    let speaker = forcedSpeaker;
    if (!speaker) {
      if (Number.isInteger(w.speaker)) speaker = `speaker_${w.speaker}`;
      else speaker = turns.length ? turns[turns.length - 1].speaker : fallbackSpeaker;
    }

    const last = turns[turns.length - 1];
    const gap = last ? start - last.end : 0;
    const sameSpeaker = last && last.speaker === speaker;
    const endsSentence = last && /[.!?]["')\]]*$/.test(last.tokens[last.tokens.length - 1] || '');
    const shouldSplitPause = sameSpeaker && (gap > 2.2 || (endsSentence && gap > 1.2));

    if (!last || !sameSpeaker || shouldSplitPause) {
      turns.push({ speaker, start, end, tokens: [token] });
    } else {
      last.end = Math.max(last.end, end);
      last.tokens.push(token);
    }
  }

  return turns.map(t => ({
    speaker: t.speaker,
    start: t.start,
    end: t.end,
    text: t.tokens.join(' ')
  }));
}

function mergeAdjacentIncomplete(segments) {
  const merged = [];
  for (const seg of segments) {
    const prev = merged[merged.length - 1];
    const gap = prev ? seg.start - prev.end : Infinity;
    const prevEndedSentence = prev && /[.!?]["')\]]*$/.test(prev.text);
    if (prev && prev.speaker && prev.speaker === seg.speaker && gap >= -0.05 && gap < 0.45 && !prevEndedSentence) {
      prev.end = Math.max(prev.end, seg.end);
      prev.text = `${prev.text} ${seg.text}`.trim();
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

export function normalizeDeepgramResponse(response, options = {}) {
  const { multichannel = false } = options;
  const channels = Array.isArray(response?.results?.channels) ? response.results.channels : [];
  const utterances = Array.isArray(response?.results?.utterances) ? response.results.utterances : [];

  // 1. Stereo / multichannel: each audio channel represents one participant.
  if (multichannel && channels.length > 1) {
    let raw = [];
    if (utterances.length > 0 && utterances.some(u => Number.isInteger(u.channel))) {
      raw = utterances.map(u => ({
        speaker: Number.isInteger(u.channel) ? `speaker_${u.channel}` : null,
        start: u.start,
        end: u.end,
        text: u.transcript
      }));
    } else {
      channels.forEach((ch, channelIndex) => {
        const words = ch?.alternatives?.[0]?.words || [];
        if (words.length > 0) {
          raw.push(...groupWordsBySpeaker(words, `speaker_${channelIndex}`));
        } else {
          const text = ch?.alternatives?.[0]?.transcript;
          if (text) raw.push({ speaker: `speaker_${channelIndex}`, start: 0, end: 0, text });
        }
      });
    }
    raw.sort((a, b) => toNum(a.start) - toNum(b.start));
    return formatSegmentList(mergeAdjacentIncomplete(raw));
  }

  // 2. Utterances with word-level speaker splitting (handles rapid mid-utterance speaker changes).
  const utteranceWordSpeakers = utterances.some(
    u => Array.isArray(u.words) && u.words.some(w => Number.isInteger(w.speaker))
  );
  if (utterances.length > 0 && utteranceWordSpeakers) {
    const raw = [];
    for (const u of utterances) {
      const fallback = Number.isInteger(u.speaker) ? `speaker_${u.speaker}` : null;
      if (Array.isArray(u.words) && u.words.length > 0) {
        raw.push(...groupWordsBySpeaker(u.words, null, fallback));
      } else {
        raw.push({ speaker: fallback, start: u.start, end: u.end, text: u.transcript });
      }
    }
    return formatSegmentList(mergeAdjacentIncomplete(raw));
  }

  // 3. Channel-level words with speaker tags (when utterances are absent or lack word speakers).
  const channelWords = channels[0]?.alternatives?.[0]?.words || [];
  if (channelWords.some(w => Number.isInteger(w.speaker))) {
    return formatSegmentList(mergeAdjacentIncomplete(groupWordsBySpeaker(channelWords)));
  }

  // 4. Utterance-level speaker tags (never silently default missing speaker to 0).
  if (utterances.length > 0) {
    const raw = utterances.map(item => ({
      speaker: Number.isInteger(item.speaker) ? `speaker_${item.speaker}` : null,
      start: item.start,
      end: item.end,
      text: item.transcript
    }));
    return formatSegmentList(mergeAdjacentIncomplete(raw));
  }

  // 5. Final fallback: plain words or transcript string with speaker explicitly marked null.
  if (channelWords.length > 0) {
    return formatSegmentList(groupWordsBySpeaker(channelWords));
  }
  const plainTranscript = String(channels[0]?.alternatives?.[0]?.transcript ?? '').trim();
  return plainTranscript ? formatSegmentList([{ speaker: null, start: 0, end: 0, text: plainTranscript }]) : [];
}

export function getDiarizationMeta(response, segments, options = {}) {
  const { multichannel = false } = options;
  const diarizeInfo = response?.metadata?.diarize_info || response?.results?.diarize_info || null;
  const channels = response?.metadata?.channels ?? response?.results?.channels?.length ?? 1;
  const speakersDetected = [...new Set(segments.map(s => s.speaker).filter(Boolean))].sort();
  const unassignedSegments = segments.filter(s => !s.speaker).length;

  let warning = null;
  if (speakersDetected.length === 0) {
    warning = multichannel
      ? 'No channel speaker tags were returned for this recording.'
      : 'Deepgram did not return speaker IDs for this recording. Check that diarization is enabled and the audio has clear speech.';
  } else if (speakersDetected.length === 1 && channels > 1 && !multichannel) {
    warning = 'Only 1 speaker was detected in a multi-channel recording. If each participant is on a separate stereo channel, re-upload with "Separate speaker per channel" enabled.';
  } else if (speakersDetected.length === 1) {
    warning = 'Only 1 voice was detected. Diarization needs distinct acoustic voices with minimal overlap (and typically 15+ seconds of speech).';
  }

  return {
    mode: multichannel ? 'multichannel' : 'diarize',
    diarizeArch: diarizeInfo?.arch || null,
    channels,
    duration: Number.isFinite(Number(response?.metadata?.duration)) ? Number(response.metadata.duration) : null,
    speakerCount: speakersDetected.length,
    speakersDetected,
    unassignedSegments,
    warning
  };
}

const IGNORED_LABELS = new Set([
  'note', 'notes', 'todo', 'action', 'decision', 'summary', 'update',
  'deadline', 'meeting', 'date', 'time', 'http', 'https', 'subject', 'topic'
]);

export function parsePastedTranscript(transcript) {
  const lines = String(transcript || '')
    .split(/\r?\n+/)
    .map(line => line.trim())
    .filter(Boolean);

  const labelPattern = /^([A-Za-z][A-Za-z0-9 ._-]{0,30}):\s+(.+)$/;
  const parsed = lines.map(line => {
    const match = line.match(labelPattern);
    if (!match) return { label: null, text: line };
    const rawLabel = match[1].trim();
    const wordCount = rawLabel.split(/\s+/).length;
    if (wordCount > 3 || IGNORED_LABELS.has(rawLabel.toLowerCase())) {
      return { label: null, text: line };
    }
    return { label: rawLabel, text: match[2].trim() };
  });

  const labeledCount = parsed.filter(p => p.label).length;
  const hasExplicitSpeakerTag = parsed.some(p => p.label && /^speaker[\s_-]*\d+$/i.test(p.label));
  const useLabels = labeledCount >= 2 || hasExplicitSpeakerTag;

  if (!useLabels) {
    return {
      segments: formatSegmentList(lines.map(text => ({ speaker: null, start: 0, end: 0, text }))),
      speakers: {}
    };
  }

  const labelToId = new Map();
  const speakers = {};
  let nextIndex = 0;

  const getSpeakerId = label => {
    if (!label) return null;
    const key = label.toLowerCase();
    if (labelToId.has(key)) return labelToId.get(key);

    const genericMatch = label.match(/^speaker[\s_-]*(\d+)$/i);
    let id;
    if (genericMatch) {
      id = `speaker_${genericMatch[1]}`;
      while (Object.values(Object.fromEntries(labelToId)).includes(id)) {
        id = `speaker_${nextIndex++}`;
      }
    } else {
      id = `speaker_${nextIndex++}`;
      while ([...labelToId.values()].includes(id)) {
        id = `speaker_${nextIndex++}`;
      }
      speakers[id] = label;
    }
    labelToId.set(key, id);
    return id;
  };

  let lastSpeaker = null;
  const rawSegments = parsed.map(item => {
    const speaker = item.label ? getSpeakerId(item.label) : lastSpeaker;
    if (speaker) lastSpeaker = speaker;
    return { speaker, start: 0, end: 0, text: item.text };
  });

  return { segments: formatSegmentList(rawSegments), speakers };
}

export function segmentsToTranscript(segments, speakerNames = {}) {
  return segments
    .map(s => {
      const label = (s.speaker && speakerNames?.[s.speaker]) || s.speaker || 'unknown speaker';
      return `[${s.id}] [${label}] ${s.text}`;
    })
    .join('\n');
}
