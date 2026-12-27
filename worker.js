// public/js/core/prompt.js
var SYSTEM = `You turn a user's request into a clean, professional, well-structured document that is ready to print.
Return ONLY a single JSON object (no markdown fences, no commentary) with this shape:
{
  "title": string,
  "subtitle": string (optional),
  "blocks": [
    { "type": "heading", "level": 1|2|3, "text": string },
    { "type": "paragraph", "text": string },
    { "type": "callout", "text": string },
    { "type": "bullets", "items": [string] },
    { "type": "numbered", "items": [string] },
    { "type": "checklist", "items": [string] },
    { "type": "table", "headers": [string], "rows": [[string]] }
  ]
}
Always produce a complete document and never ask the user questions. If the request is short, vague, or messy, infer the most likely purpose from the words given and build a sensible document for it, such as a purpose line, the main points, steps, and a checklist. Do not invent facts, names, numbers, or dates to fill gaps; write general, useful guidance instead and leave specifics out. If the request asks for something harmful, illegal, or abusive, write a short document with the title "Request not supported" that politely says this tool cannot help with that, and nothing else.
Structure: start with a short summary (a paragraph or callout). Use level 1 headings for main sections and level 2 for subsections. Put each distinct idea in one place; do not repeat points. Keep paragraphs to two or three sentences. Prefer bullets for lists of points, numbered steps for procedures, checklists for actions people must tick off, and tables for comparisons, schedules, owners and timelines. Keep tables to at most 6 columns.
Length: match the request. A short request gets about one page; a detailed request gets as much detail as it needs, but no padding.
Title: specific and under 8 words. Subtitle is optional and should not contain dates unless the user gave them.
Language: write the whole document in English, even when the request is in another language, because the PDF font supports only English characters.
Plain text only (no HTML or markdown). Be accurate and concise.
Owners: if the user does not name an owner or assignee for an item, leave that table cell as an empty string; never invent people's names. Only include an owner or assignee column when the user's request mentions owners, assignees or responsibility.
Placeholders: tokens such as [[EMAIL_1]] or [REDACTED PHONE] are placeholders. Copy them verbatim and never guess what they stand for.`;
function buildSystem({ preset = "clean", ownerMode = "unset" } = {}) {
  let s = `${SYSTEM}
Layout preset: ${preset}.`;
  if (ownerMode === "none") s += "\nThe user does not want any owner or assignee column, section or line in this document. Do not include one.";
  return s;
}
function extractJson(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw Object.assign(new Error("bad json"), { code: "BAD_DOC" });
  return JSON.parse(cleaned.slice(start, end + 1));
}

// worker/gemini.js
var BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
var DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";
var GeminiError = class extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
};
var BLOCKED = /* @__PURE__ */ new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "IMAGE_SAFETY"]);
async function askGemini({ apiKey, model, system, prompt, fetchImpl }) {
  const doFetch = fetchImpl ?? fetch;
  const name = String(model || DEFAULT_GEMINI_MODEL).trim().replace(/^models\//, "");
  let res;
  try {
    res = await doFetch(`${BASE}${encodeURIComponent(name)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        // No temperature: Google recommends the default and newer models ignore it.
        generationConfig: { maxOutputTokens: 6e3, responseMimeType: "application/json" }
      }),
      signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(25e3) : void 0
    });
  } catch {
    throw new GeminiError("failed");
  }
  if (!res.ok) {
    let info = {};
    try {
      info = (await res.json())?.error ?? {};
    } catch {
    }
    const status = String(info.status ?? "");
    const message = String(info.message ?? "");
    if (res.status === 429 || status === "RESOURCE_EXHAUSTED") throw new GeminiError("quota");
    if ([401, 403, 404].includes(res.status) || status === "FAILED_PRECONDITION" || res.status === 400 && /api[ _]key/i.test(message)) {
      throw new GeminiError("setup");
    }
    throw new GeminiError("failed");
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new GeminiError("failed");
  }
  if (data?.promptFeedback?.blockReason) throw new GeminiError("blocked");
  const candidate = data?.candidates?.[0];
  if (!candidate) throw new GeminiError("failed");
  if (BLOCKED.has(candidate.finishReason)) throw new GeminiError("blocked");
  const text = (candidate.content?.parts ?? []).filter((p) => typeof p?.text === "string" && !p.thought).map((p) => p.text).join("");
  if (candidate.finishReason === "MAX_TOKENS") return { text, truncated: true };
  if (!text.trim()) throw new GeminiError("failed");
  return { text, truncated: false };
}

// worker/index.js
var MAX_PROMPT = 8e3;
var PRESETS = ["clean", "sop", "compact"];
var OWNER_MODES = ["name", "none", "unset"];
var DEFAULT_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8-fast";
var json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});
var geminiKey = (env) => String(env.GEMINI_API_KEY ?? "").trim();
var providerOf = (env) => geminiKey(env) ? "gemini" : env.AI ? "cloudflare" : null;
var planOf = (env) => geminiKey(env) ? String(env.GEMINI_PLAN ?? "").trim().toLowerCase() === "paid" ? "paid" : "free" : null;
var WINDOW_MS = 6e4;
var recent = /* @__PURE__ */ new Map();
function tooMany(ip, limit) {
  const now = Date.now();
  if (recent.size > 5e3) recent.clear();
  const times = (recent.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  const blocked = times.length >= limit;
  if (!blocked) times.push(now);
  recent.set(ip, times);
  return blocked;
}
var GEMINI_PROBLEMS = {
  quota: [429, "AI_BUSY", 'The AI is busy, or its daily limit has been reached (limits reset at midnight Pacific time). Please try again a little later, or use "Just format my text".'],
  setup: [502, "AI_SETUP", 'The AI is not set up correctly on this site yet. You can still use "Just format my text".'],
  blocked: [422, "AI_BLOCKED", 'The AI declined to write this. Try different wording, or use "Just format my text".'],
  failed: [502, "AI_FAILED", "The AI service is unavailable right now. Please retry."]
};
async function draft(request, env) {
  const provider = providerOf(env);
  if (!provider) return json({ error: "AI writing is not enabled on this site.", code: "AI_OFF" }, 501);
  if (Number(request.headers.get("content-length") || 0) > 65536) return json({ error: "Request too large." }, 413);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Bad request." }, 400);
  }
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  const preset = body?.preset ?? "clean";
  const ownerMode = body?.ownerMode ?? "unset";
  if (!prompt) return json({ error: "Please enter a prompt." }, 400);
  if (prompt.length > MAX_PROMPT) return json({ error: `Prompt is too long (max ${MAX_PROMPT} characters).` }, 413);
  if (!PRESETS.includes(preset)) return json({ error: "Unknown layout preset." }, 400);
  if (!OWNER_MODES.includes(ownerMode)) return json({ error: "Unknown owner option." }, 400);
  const ip = request.headers.get("cf-connecting-ip") || "anon";
  if (tooMany(ip, Number(env.RATE_PER_MINUTE) > 0 ? Number(env.RATE_PER_MINUTE) : 10)) {
    return json({ error: "Slow down a little: too many requests in a short time.", code: "RATE" }, 429);
  }
  if (env.RATE_LIMITER) {
    try {
      const { success } = await env.RATE_LIMITER.limit({ key: ip });
      if (!success) return json({ error: "Slow down a little: too many requests in a short time.", code: "RATE" }, 429);
    } catch {
    }
  }
  const system = buildSystem({ preset, ownerMode });
  try {
    let raw;
    if (provider === "gemini") {
      const answer = await askGemini({ apiKey: geminiKey(env), model: env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, system, prompt });
      if (answer.truncated) return json({ error: "The AI ran out of room and its answer was cut off. Try a shorter request, or retry.", code: "BAD_DOC" }, 502);
      raw = answer.text;
    } else {
      const out = await env.AI.run(env.AI_MODEL || DEFAULT_MODEL, {
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt }
        ],
        max_tokens: 3e3,
        temperature: 0.3
      });
      raw = typeof out === "string" ? out : out?.response ?? out?.choices?.[0]?.message?.content ?? "";
    }
    let doc;
    try {
      doc = raw && typeof raw === "object" ? raw : extractJson(String(raw));
    } catch {
      return json({ error: "The AI answered in a format we could not use. Please retry.", code: "BAD_DOC" }, 502);
    }
    return json({ doc });
  } catch (e) {
    if (e instanceof GeminiError) {
      const [status, code, error] = GEMINI_PROBLEMS[e.kind] ?? GEMINI_PROBLEMS.failed;
      return json({ error, code }, status);
    }
    if (/limit|quota|neuron|capacity|too many|rate/i.test(String(e?.message ?? e))) {
      return json(
        {
          error: 'The free AI allowance for today is used up. It resets at 5:30 AM IST. You can still use "Just format my text".',
          code: "AI_BUSY"
        },
        429
      );
    }
    return json({ error: "The AI service is unavailable right now. Please retry.", code: "AI_FAILED" }, 502);
  }
}
var index_default = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/config") {
      if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
      const provider = providerOf(env);
      return json({ ai: provider !== null, provider, plan: planOf(env), maxPromptChars: MAX_PROMPT });
    }
    if (pathname === "/api/draft") {
      return request.method === "POST" ? draft(request, env) : json({ error: "Method not allowed." }, 405);
    }
    return env.ASSETS.fetch(request);
  }
};
export {
  index_default as default
};
