# Meetrix — AI-powered meeting intelligence

Meetrix turns a meeting recording or transcript into a structured, evidence-linked report: executive summary, decisions, action items, owners, deadlines, unresolved points, and speaker-labelled transcript segments.

## Current MVP scope

- MERN-style application: React + Vite frontend, Express/Node backend, MongoDB persistence.
- Direct audio/video upload (no FFmpeg required). Uploaded audio and common video containers (MP4, WebM, MOV, MKV, etc.) are sent directly to Deepgram Nova-3.
- Deepgram Nova-3 transcription with `diarize_model=latest`, utterances, punctuation, and smart formatting.
- Anonymous speaker labels (Speaker 0, Speaker 1, etc.) with manual name mapping in the UI.
- Multi-provider LLM orchestration: Gemini and OpenAI can be assigned by extraction role using environment variables. Summary, decisions, actions, and unresolved-point extraction run in parallel; a separate validation call flags possible unsupported claims.
- Evidence segment IDs are attached to extracted findings. The backend filters IDs against real transcript segments.
- MongoDB persistence, report viewing, partial-error visibility, and browser print-to-PDF.

**Important:** diarization separates voices; it does not identify a real person's identity. Users must map anonymous labels to names. Do not use voice recognition/biometric matching without explicit consent and an appropriate privacy/legal basis.

## Requirements

- Node.js 20 or newer (built-in `fetch` is used).
- MongoDB local or Atlas connection (required).
- Deepgram API key.
- At least one LLM API key: Gemini and/or OpenAI.

No FFmpeg installation is needed.

## Setup

From the project root:

```bash
npm install
```

Create environment files:

```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

Fill in `server/.env`. At minimum configure:

```env
PORT=5000
CLIENT_ORIGIN=http://localhost:5173
MONGODB_URI=mongodb://127.0.0.1:27017/meetrix
DEEPGRAM_API_KEY=your_deepgram_key
GEMINI_API_KEY=your_gemini_key
GEMINI_MODEL=gemini-2.5-flash
```

All five extraction roles default to `gemini` in `server/.env.example` so a single Gemini key works out of the box. You can optionally switch any role to `openai` (set `OPENAI_API_KEY` and optionally `OPENAI_MODEL`):

```env
SUMMARY_PROVIDER=gemini
DECISIONS_PROVIDER=gemini
ACTIONS_PROVIDER=openai
UNRESOLVED_PROVIDER=gemini
VALIDATOR_PROVIDER=openai
```

Start both apps:

```bash
npm run dev
```

- Frontend: http://localhost:5173
- Backend: http://localhost:5000
- Health check: http://localhost:5000/api/health

## API routes

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/health` | Health check |
| GET | `/api/meetings` | List meetings |
| GET | `/api/meetings/:id` | Get a meeting and report |
| POST | `/api/meetings/upload` | Upload audio/video directly to Deepgram, diarize, analyze |
| POST | `/api/meetings/transcript` | Analyze pasted transcript |
| PATCH | `/api/meetings/:id/speakers` | Save speaker-name mapping |
| PATCH | `/api/meetings/:id/report` | Save edited report JSON |

Upload route expects multipart form data with `file` and optional `title`. The upload limit is currently 150 MB.

## Repository layout

```text
meetrix/
├── client/
│   ├── vite.config.js
│   └── src/
│       ├── App.jsx
│       ├── styles.css
│       └── lib/api.js
├── server/
│   ├── nodemon.json
│   └── src/
│       ├── config/db.js
│       ├── models/Meeting.js
│       ├── routes/meetings.js
│       ├── services/deepgramService.js
│       ├── services/ai/llmClient.js
│       ├── services/ai/agents.js
│       └── utils/normalizeTranscript.js
└── README.md
```

## Data and AI design

Deepgram returns utterances with timestamps and speaker IDs. Meetrix normalizes these into:

```json
{
  "id": "SEG_001",
  "speaker": "speaker_0",
  "start": 10.2,
  "end": 13.5,
  "text": "Let's finalize the API design."
}
```

LLM agents are specialized extraction functions, not autonomous agents. They use the same transcript and return JSON. Role routing lets you use different model providers for different tasks. The validator is a second opinion, not a guarantee of correctness. Human review remains necessary.

## Known MVP limitations / next work

1. Upload processing is synchronous in the request. Without FFmpeg compression, very large raw video files can take longer to upload/transcribe and may hit hosting/proxy timeouts. For large recordings, prefer audio-only files (MP3/M4A/WAV) or compressed short clips; for deployment, move processing into a durable job queue.
2. The transcript-paste path treats each non-empty line as a segment and does not infer speaker identity. Use `Speaker 1: ...` in the pasted text for readability, or add a parser.
3. Speaker mapping currently saves labels for display; it does not rewrite the already-generated AI report's owner fields. Add a re-analysis or owner reconciliation step after mapping.
4. Report editing is exposed as an API endpoint (`PATCH /api/meetings/:id/report`) but the current UI does not yet provide a full editor.
5. There is no authentication, authorization, rate limiting, malware scanning, or production-grade file retention policy. Do not expose this MVP publicly with sensitive meeting recordings.
6. Diarization may confuse short interjections, overlapping voices, or similar-sounding speakers. Always review speaker assignments.
7. Video support transcribes the audio track only. Visual slide/frame understanding is not implemented.
8. PDF export uses browser print; choose “Save as PDF” in the print dialog.

## 16-hour build order

1. Get MongoDB and health endpoint running.
2. Verify Deepgram transcription and diarization with a short, multi-speaker recording.
3. Test transcript-only analysis while the API keys are being configured.
4. Wire upload → Deepgram → normalized segments → LLM report → MongoDB.
5. Verify speaker mapping and evidence snippets in the UI.
6. Test failure paths, file size limits, and missing API keys.
7. Polish the demo and use browser print for PDF output.

## Security notes

- Never commit `.env` files or expose provider keys in the browser.
- Get participant consent before recording/transcribing meetings and follow applicable privacy requirements.
- Treat generated summaries and ownership assignments as suggestions until reviewed by a person.
