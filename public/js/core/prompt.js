// Instructions given to the AI. Shared by the Node server and the Cloudflare worker.
// Plain JavaScript, no dependencies.

export const SYSTEM = `You turn a user's request into a clean, professional, well-structured document.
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
Rules: plain text only (no HTML or markdown). Use tables for comparisons, schedules, owners and timelines; checklists for actionable steps. Keep tables to at most 6 columns. Be accurate and concise; do not invent facts, names, numbers or dates the user did not provide. If the user does not name an owner or assignee for an item, leave that table cell as an empty string; never invent people's names. Only include an owner or assignee column when the user's request mentions owners, assignees or responsibility. Tokens such as [[EMAIL_1]] or [REDACTED PHONE] are placeholders: copy them verbatim and never guess what they stand for.`;

/** Full system prompt for one request. */
export function buildSystem({ preset = 'clean', ownerMode = 'unset' } = {}) {
  let s = `${SYSTEM}\nLayout preset: ${preset}.`;
  if (ownerMode === 'none') s += '\nThe user does not want any owner or assignee column, section or line in this document. Do not include one.';
  return s;
}

/** Pulls the first JSON object out of a model reply (tolerates code fences and chatter). */
export function extractJson(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw Object.assign(new Error('bad json'), { code: 'BAD_DOC' });
  return JSON.parse(cleaned.slice(start, end + 1));
}
