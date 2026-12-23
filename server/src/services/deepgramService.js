import fs from 'node:fs/promises';

const DEEPGRAM_URL = 'https://api.deepgram.com/v1/listen';

export async function transcribeWithDeepgram(filePath, mimeType, options = {}) {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) throw new Error('DEEPGRAM_API_KEY is missing. Add it to server/.env.');

  const { multichannel = false } = options;
  const audio = await fs.readFile(filePath);
  const params = new URLSearchParams({
    model: 'nova-3',
    smart_format: 'true',
    punctuate: 'true',
    utterances: 'true',
    detect_language: 'true'
  });

  if (multichannel) {
    // Separate audio channels already isolate each participant; do not combine with diarize_model.
    params.set('multichannel', 'true');
  } else {
    // Pre-recorded batch diarization v2 (do not send legacy diarize=true alongside diarize_model).
    params.set('diarize_model', 'latest');
  }

  const response = await fetch(`${DEEPGRAM_URL}?${params}`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${apiKey}`,
      'Content-Type': mimeType || 'application/octet-stream'
    },
    body: audio
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.err_msg || payload?.message || `Deepgram request failed (${response.status})`;
    throw new Error(message);
  }

  const hasUtterances = Array.isArray(payload?.results?.utterances) && payload.results.utterances.length > 0;
  const hasWords = (payload?.results?.channels || []).some(
    ch => Array.isArray(ch?.alternatives?.[0]?.words) && ch.alternatives[0].words.length > 0
  );
  if (!hasUtterances && !hasWords) {
    throw new Error('Deepgram returned no speech segments. Check that the audio contains clear speech.');
  }

  const diarizeInfo = payload?.metadata?.diarize_info || payload?.results?.diarize_info || null;
  const speakerSet = new Set();
  for (const u of payload?.results?.utterances || []) {
    if (Number.isInteger(u?.speaker)) speakerSet.add(u.speaker);
  }
  for (const ch of payload?.results?.channels || []) {
    for (const w of ch?.alternatives?.[0]?.words || []) {
      if (Number.isInteger(w?.speaker)) speakerSet.add(w.speaker);
    }
  }
  console.log('[Deepgram]', {
    mode: multichannel ? 'multichannel' : 'diarize',
    channels: payload?.metadata?.channels ?? payload?.results?.channels?.length ?? null,
    duration: payload?.metadata?.duration ?? null,
    diarizeInfo,
    utterances: payload?.results?.utterances?.length ?? 0,
    speakersDetected: [...speakerSet].sort((a, b) => a - b)
  });

  return payload;
}
