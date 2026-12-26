// The whole document pipeline, with no page access: text in, PDF bytes out.
// It runs in the browser (and in Node for tests). The only thing that can touch the network is the
// optional `draft` callback, which is used only when the person picks "AI writes it".

import { shield, redact, restoreDeep } from './core/redact.js';
import { validateDoc } from './core/text.js';
import { applyOwner, cleanOwnerName, stripOwnerSection } from './core/owner.js';
import { localDraft } from './core/draft.js';
import { renderPdf } from './core/pdf.js';

export const LIMITS = Object.freeze({ maxPromptChars: 8000, maxTtlSeconds: 7 * 24 * 60 * 60 });
export const PRESETS = ['clean', 'sop', 'compact'];
export const PAGE_SIZES = ['A4', 'Letter'];
export const PROTECT_MODES = ['off', 'shield', 'redact'];
export const OWNER_MODES = ['name', 'none', 'unset'];
export const ENGINES = ['private', 'ai'];

export const slug = (s) =>
  (s || 'document')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'document';

/** An error whose message is safe and useful to show to the person as it is. */
const friendly = (message) => Object.assign(new Error(message), { friendly: true });

/**
 * Builds a document and its PDF.
 *  - engine "private": the text is laid out as written, entirely on this device.
 *  - engine "ai": `draft({ prompt, preset, ownerMode })` returns the document structure written by the AI.
 *  - protect "redact": sensitive values are removed for good before anything else happens.
 *  - protect "shield" (AI only): sensitive values are swapped for placeholders before the AI sees the text,
 *    then put back here.
 *  - ownerMode "name": blank owner cells and an "Owner:" line get `ownerName` (the AI never sees it).
 *  - ownerMode "none": the PDF gets no owner column, section or line.
 */
export async function buildDocument({
  prompt,
  preset = 'clean',
  pageSize = 'A4',
  protect = 'off',
  ownerMode = 'unset',
  ownerName = '',
  engine = 'private',
  draft,
  PDFDocument,
}) {
  const typed = typeof prompt === 'string' ? prompt.trim() : '';
  if (!typed) throw friendly('Please enter some text first.');
  if (typed.length > LIMITS.maxPromptChars) throw friendly(`That is too long (max ${LIMITS.maxPromptChars} characters).`);
  if (!PRESETS.includes(preset)) throw friendly('Unknown layout.');
  if (!PAGE_SIZES.includes(pageSize)) throw friendly('Unknown page size.');
  if (!PROTECT_MODES.includes(protect)) throw friendly('Unknown protection option.');
  if (!OWNER_MODES.includes(ownerMode)) throw friendly('Unknown owner option.');
  if (!ENGINES.includes(engine)) throw friendly('Unknown writing option.');
  const name = cleanOwnerName(ownerName);
  if (ownerMode === 'name' && !name) throw friendly('Please enter the owner name, or choose to leave it out.');
  if (engine === 'ai' && typeof draft !== 'function') throw friendly('AI writing is not available here.');
  if (typeof PDFDocument !== 'function') throw friendly('The PDF engine is not loaded yet. Please retry.');

  let text = typed;
  let map = null;
  let found = 0;
  if (protect === 'redact') ({ text, count: found } = redact(typed));
  else if (protect === 'shield' && engine === 'ai') ({ text, map, count: found } = shield(typed));

  const raw = engine === 'ai' ? await draft({ prompt: text, preset, ownerMode }) : localDraft(text);

  let doc;
  try {
    doc = validateDoc(raw);
  } catch (e) {
    if (e?.code === 'BAD_DOC') {
      throw friendly(
        engine === 'ai'
          ? 'The AI answered in a format we could not use. Please retry, or choose "Just format my text".'
          : 'There was nothing left to put in the document. Try adding some plain text.',
      );
    }
    throw e;
  }
  if (map) doc = restoreDeep(doc, map);

  let owner = null;
  if (ownerMode === 'name') {
    const r = applyOwner(doc, name);
    doc = r.doc;
    owner = { mode: 'name', name, filled: r.filled };
  } else if (ownerMode === 'none') {
    const r = stripOwnerSection(doc);
    doc = r.doc;
    owner = { mode: 'none', removed: r.removed };
    if (!doc.blocks.length) {
      throw friendly('Everything in your text was about owners, so nothing is left once owners are left out. Add some other content, or choose "Add a name".');
    }
  }

  const pdf = await renderPdf(PDFDocument, doc, { preset, pageSize });
  return { doc, pdf, filename: `${slug(doc.title)}.pdf`, engine, protect: { mode: protect, found }, owner };
}
