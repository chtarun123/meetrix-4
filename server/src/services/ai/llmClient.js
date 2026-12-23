function required(value, label) {
  if (!value) throw new Error(`${label} is not configured in server/.env`);
  return value;
}

export async function callLLM({ provider, system, prompt, json = true }) {
  if (provider === 'gemini') return callGemini({ system, prompt, json });
  if (provider === 'openai') return callOpenAI({ system, prompt, json });
  throw new Error(`Unsupported LLM provider: ${provider}`);
}

async function callOpenAI({ system, prompt, json }) {
  const key = required(process.env.OPENAI_API_KEY, 'OPENAI_API_KEY');
  const model = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt }
      ],
      ...(json ? { response_format: { type: 'json_object' } } : {})
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`OpenAI: ${data?.error?.message || `request failed (${response.status})`}`);
  }
  const text = data.choices?.[0]?.message?.content ?? '';
  if (!text.trim()) throw new Error('OpenAI returned an empty response.');
  return text;
}

async function callGemini({ system, prompt, json }) {
  const key = required(process.env.GEMINI_API_KEY, 'GEMINI_API_KEY');
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: json ? { responseMimeType: 'application/json' } : {}
      })
    }
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`Gemini: ${data?.error?.message || `request failed (${response.status})`}`);
  }
  const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') ?? '';
  if (!text.trim()) throw new Error('Gemini returned an empty response.');
  return text;
}
