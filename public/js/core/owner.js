import { cleanText } from './text.js';

// Owner-name filling happens locally, AFTER the AI step, so the AI never sees the name.
// It only fills owner cells that are empty or placeholders; names the user wrote are never overwritten.

const OWNER_HEADER = /\b(owner|owners|assignee|assigned to|responsible|accountable|point of contact|poc|dri)\b/i;
const EMPTYISH = /^(|-|\u2014|\u2013|tbd|tba|n\/a|na|none|unassigned|to be decided|to be assigned|\?+)$/i;

export function cleanOwnerName(value) {
  return typeof value === 'string' ? cleanText(value, 80).replace(/\s*\n+\s*/g, ' ').trim() : '';
}

export function applyOwner(doc, name) {
  if (!name) return { doc, filled: 0 };
  let filled = 0;
  const blocks = doc.blocks.map((b) => {
    if (b.type !== 'table') return b;
    const cols = b.headers.map((h, i) => (OWNER_HEADER.test(h) ? i : -1)).filter((i) => i >= 0);
    if (!cols.length) return b;
    const rows = b.rows.map((r) =>
      r.map((cell, i) => {
        if (cols.includes(i) && EMPTYISH.test(cell.trim())) {
          filled++;
          return name;
        }
        return cell;
      }),
    );
    return { ...b, rows };
  });
  const line = `Owner: ${name}`;
  const subtitle = doc.subtitle ? `${doc.subtitle.slice(0, Math.max(0, 195 - line.length))}  |  ${line}` : line;
  return { doc: { ...doc, blocks, subtitle }, filled };
}

const OWNER_WORD = /\b(owners?|ownership)\b/i;

// "Systems and owners" -> "Systems", "Owners" -> "" (the heading then goes away completely)
function withoutOwnerWords(text) {
  const t = text
    .replace(/\s*(?:,|&|\+|\/|\band\b|\bwith\b|\bby\b)?\s*\b(?:owners?|ownership)\b\s*(?:,|&|\+|\/|\band\b)?\s*/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// Used when the user chose to leave owners out of the PDF: no "Owner:" line, no empty owner column,
// no empty "Owners" section. Owner columns that hold real names the user wrote are kept, because we
// never delete the user's own content.
export function stripOwnerSection(doc) {
  let removed = 0;
  const out = [];
  for (const b of doc.blocks) {
    if (b.type !== 'table') {
      out.push(b);
      continue;
    }
    const drop = new Set(
      b.headers
        .map((h, i) => (OWNER_HEADER.test(h) && b.rows.every((r) => EMPTYISH.test((r[i] ?? '').trim())) ? i : -1))
        .filter((i) => i >= 0),
    );
    if (!drop.size) {
      out.push(b);
      continue;
    }
    removed += drop.size;
    const headers = b.headers.filter((_, i) => !drop.has(i));
    const prev = out[out.length - 1];
    const ownerHeading = prev?.type === 'heading' && OWNER_WORD.test(prev.text);
    // the table held nothing but owners (or one leftover column under an "Owners" heading): the whole section goes
    if (!headers.length || (headers.length === 1 && ownerHeading)) {
      if (ownerHeading) out.pop();
      continue;
    }
    if (ownerHeading) {
      const text = withoutOwnerWords(prev.text);
      if (text) out[out.length - 1] = { ...prev, text };
      else out.pop();
    }
    out.push({ ...b, headers, rows: b.rows.map((r) => r.filter((_, i) => !drop.has(i))) });
  }
  // an "Owners" heading left with nothing under it goes too
  const blocks = removed
    ? out.filter((b, i) => !(b.type === 'heading' && OWNER_WORD.test(b.text) && (i === out.length - 1 || out[i + 1].type === 'heading')))
    : out;
  return { doc: { ...doc, blocks }, removed };
}
