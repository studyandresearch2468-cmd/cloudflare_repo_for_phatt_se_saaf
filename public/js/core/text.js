// Text hygiene shared by the browser app, the Cloudflare worker and the optional Node server.
// The PDF is drawn from validated JSON, never from raw HTML, so markup can't reach the renderer.
// Plain JavaScript with no dependencies: it runs unchanged in browsers and Node.

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const WINANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');

// Elements removed together with everything inside them.
const WITH_CONTENT = /<\s*(script|style|textarea|option|noscript|template)\b[\s\S]*?<\s*\/\s*\1\s*>/gi;
// Opening or closing tags of those elements that are left over (for example an unclosed <script>).
const STRAY = /<\s*\/?\s*(?:script|style|textarea|option|noscript|template)\b[^>]*>/gi;
const COMMENT = /<!--[\s\S]*?-->/g;
const ANY_TAG = /<\/?[a-zA-Z][^>]*>/g;

function stripMarkup(s) {
  return s.replace(WITH_CONTENT, '').replace(STRAY, '').replace(COMMENT, '').replace(ANY_TAG, '');
}

function decodeEntities(s) {
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (m, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? m;
    const cp = dec ? Number(dec) : parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : m;
  });
}

/** Plain text only: no markup, no control or bidi-override characters, bounded length. */
export function cleanText(input, max = 2000, { unicode = false } = {}) {
  if (typeof input !== 'string') return '';
  let s = decodeEntities(stripMarkup(input));
  s = s
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    // control chars, zero-width space, bidi override/isolate controls
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');
  if (!unicode) {
    // The built-in PDF fonts cover Western/Latin text only; anything else would print as garbage.
    s = Array.from(s)
      .map((ch) => {
        const c = ch.codePointAt(0);
        return c <= 0xff || ch === '\n' || WINANSI_EXTRA.has(ch) ? ch : '?';
      })
      .join('');
  }
  return s.trim().slice(0, max);
}

const LIMIT = { title: 140, subtitle: 200, heading: 160, para: 3000, item: 500, cell: 300, callout: 1200 };

function badDoc() {
  const e = new Error('The document could not be built from that input.');
  e.code = 'BAD_DOC';
  return e;
}

/** Checks the shape of a document and cleans every string in it. Throws code BAD_DOC when nothing usable is left. */
export function validateDoc(raw, opts = {}) {
  if (!raw || typeof raw !== 'object') throw badDoc();
  const t = (s, max) => cleanText(typeof s === 'number' ? String(s) : s, max, opts);
  const doc = {
    title: t(raw.title, LIMIT.title) || 'Untitled document',
    subtitle: t(raw.subtitle, LIMIT.subtitle),
    blocks: [],
  };
  const blocks = Array.isArray(raw.blocks) ? raw.blocks.slice(0, 200) : [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    switch (b.type) {
      case 'heading': {
        const text = t(b.text, LIMIT.heading);
        if (text) doc.blocks.push({ type: 'heading', level: [1, 2, 3].includes(b.level) ? b.level : 2, text });
        break;
      }
      case 'paragraph':
      case 'callout': {
        const text = t(b.text, b.type === 'callout' ? LIMIT.callout : LIMIT.para);
        if (text) doc.blocks.push({ type: b.type, text });
        break;
      }
      case 'bullets':
      case 'numbered':
      case 'checklist': {
        const items = (Array.isArray(b.items) ? b.items : [])
          .slice(0, 80)
          .map((x) => t(typeof x === 'string' ? x : x?.text, LIMIT.item))
          .filter(Boolean);
        if (items.length) doc.blocks.push({ type: b.type, items });
        break;
      }
      case 'table': {
        const headers = (Array.isArray(b.headers) ? b.headers : []).slice(0, 8).map((h) => t(h, 80));
        if (!headers.length || !headers.some(Boolean)) break;
        const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 150).map((r) => {
          const cells = (Array.isArray(r) ? r : []).slice(0, headers.length).map((c) => t(c ?? '', LIMIT.cell));
          while (cells.length < headers.length) cells.push('');
          return cells;
        });
        doc.blocks.push({ type: 'table', headers, rows });
        break;
      }
      default:
        break;
    }
  }
  if (!doc.blocks.length) throw badDoc();
  return doc;
}
