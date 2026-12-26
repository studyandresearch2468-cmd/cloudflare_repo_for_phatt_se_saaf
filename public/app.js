import { buildDocument, LIMITS } from './js/engine.js';
import * as store from './js/store.js';

// For anyone reading the code: there are no cookies, no localStorage and no sessionStorage here.
// The only browser storage is IndexedDB (js/store.js), and only when a retention time is chosen.

// Launch-day welcome banner for Product Hunt visitors. After launch day, change true to false and upload the site again.
const SHOW_LAUNCH_BANNER = true;

const $ = (sel) => document.querySelector(sel);
const form = $('#form');
const IDS = [
  'prompt', 'promptLabel', 'count', 'pageSize', 'customRow', 'customNum', 'customUnit', 'retentionHint', 'protect',
  'burn', 'formError', 'go', 'privacyBadge', 'installBtn', 'engineSet', 'engineHint', 'formatTip', 'ownerRow',
  'ownerName', 'ownerAsk', 'askName', 'askYes', 'askNo', 'phBanner', 'phClose', 'empty', 'loading', 'result',
  'wiped', 'wipedTitle', 'wipedText', 'statusText', 'clock', 'fuse', 'fuseFill', 'engineNote', 'paper', 'notice',
  'dl', 'del', 'clear', 'saved', 'savedList', 'eraseAll', 'optShield', 'aiNote', 'aiFootText',
];
const el = Object.fromEntries(IDS.map((id) => [id, document.getElementById(id)]));
for (const [id, node] of Object.entries(el)) if (!node) console.error(`Missing element #${id}`);

const OWNER_RE = /\b(owner|owners|assignee|assignees|assigned|responsible|accountable|poc|point of contact)\b/i;

const SAMPLES = {
  sop: {
    ai: "Write a one-page SOP for revoking a departed employee's system access: numbered steps, a table of systems with owners and deadlines, and a final sign-off checklist.",
    local: `Employee Access Revocation SOP
## Purpose
Make sure a departed employee loses access to every company system on their last day.
## Steps
1. HR confirms the last working day
2. IT disables the email and single sign-on account
3. Team leads remove access to shared tools and folders
4. Collect the laptop and any access cards
## Systems and owners
System | Owner | Deadline
Email and SSO | | Last day
Shared drive | | Last day
Hardware return | | Within 2 days
## Sign-off checklist
[ ] All accounts disabled
[ ] Devices returned
[ ] Manager sign-off recorded`,
  },
  postmortem: {
    ai: 'Incident postmortem for a 40-minute payments API outage: short summary, timeline table, root cause, and an action-items checklist with owners.',
    local: `Incident Postmortem: Payments API Outage
## Summary
The payments API was unavailable for 40 minutes. No data was lost.
## Timeline
Time | Event
10:02 | Error-rate alarm fires
10:09 | On-call engineer starts investigating
10:31 | Faulty release rolled back
10:42 | Service fully recovered
## Root cause
A configuration change shipped with the release and used up the database connection pool.
## Action items
[ ] Add an alert for connection pool usage
[ ] Test configuration changes in staging first`,
  },
  brief: {
    ai: 'Client brief for a product launch: goals, target audience, deliverables table with owners and dates, key risks, and next steps.',
    local: `Product Launch Client Brief
## Goals
- Reach 1,000 sign-ups in the first month
- Collect early feedback from 50 users
## Audience
College students and early-career professionals.
## Deliverables
Item | Owner | Date
Landing page | | 10 Jan
Launch video | | 15 Jan
## Next steps
1. Approve the brief
2. Share the brand assets`,
  },
};

const WIPED = {
  expired: ['Time is up', 'Your file and this preview were erased from this device. A PDF you already downloaded is yours to keep or delete.'],
  expiredWithText: ['Time is up', 'Your file, this preview and the text you typed were erased from this device. A PDF you already downloaded is yours to keep or delete.'],
  gone: ['Already erased', 'This file was already erased (maybe from another tab). The preview has been cleared.'],
  deleted: ['Deleted', 'The saved copy and this preview were erased from this device.'],
  cleared: ['Cleared', 'The preview and your text are gone from this page. Any saved copy of this file was erased too.'],
};

let cfg = { ai: false, provider: null, plan: 'free', maxPromptChars: LIMITS.maxPromptChars };
let cur = null; // the document on screen: { id, stored, filename, blob, burn, doc, createdAt, expiresAt, totalMs }
let storageOk = false;
const registry = new Map(); // id -> { title, filename, createdAt, expiresAt } for files saved on this device

// ---------- small helpers
const pad = (n) => String(n).padStart(2, '0');

function duration(sec) {
  const units = [[86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
  const parts = [];
  for (const [size, name] of units) {
    if (sec >= size) {
      const n = Math.floor(sec / size);
      sec -= n * size;
      parts.push(`${n} ${name}${n > 1 ? 's' : ''}`);
    }
  }
  return parts.slice(0, 2).join(' ') || '0 seconds';
}

function clockText(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (d) return `${d}d ${pad(h)}h ${pad(m)}m`;
  if (h) return `${h}:${pad(m)}:${pad(r)}`;
  return `${pad(m)}:${pad(r)}`;
}

function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

function show(which) {
  for (const k of ['empty', 'loading', 'result', 'wiped']) el[k].hidden = k !== which;
}

// The Generate button is at the bottom of the form, so the preview may be above the screen (two columns)
// or below the button (phone). Bring it into view when it is not already near the top.
function revealResult() {
  const stage = document.getElementById('stage');
  const stacked = window.matchMedia('(max-width: 920px)').matches; // same breakpoint as the one-column layout in styles.css
  const top = stage.getBoundingClientRect().top;
  if (stacked || top < 0 || top > window.innerHeight * 0.6) stage.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function showError(msg) {
  el.formError.textContent = msg;
  el.formError.hidden = !msg;
}

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- choices
const engineChoice = () => (cfg.ai && form.elements.engine.value === 'ai' ? 'ai' : 'private');
const ownerChoice = () => form.elements.owner.value;

function selectedTtl() {
  const v = form.elements.retention.value;
  if (v !== 'custom') return Number(v);
  const n = Number(el.customNum.value);
  const mult = { s: 1, m: 60, h: 3600, d: 86400 }[el.customUnit.value];
  const total = Math.round(n * mult);
  if (!Number.isFinite(total) || total < 1 || total > LIMITS.maxTtlSeconds) return null;
  return total;
}

// ---------- which AI is behind this site, and what its owner says it does with what it receives
const PROVIDER_NAMES = { gemini: 'Google Gemini', cloudflare: 'Cloudflare AI', anthropic: 'Anthropic Claude' };
const providerName = () => PROVIDER_NAMES[cfg.provider] || 'an AI service';

// Shown next to the "AI writes it" choice. `warn` means the visitor should think before sending sensitive text.
function providerNote() {
  if (cfg.provider === 'gemini') {
    return cfg.plan === 'paid'
      ? { warn: false, text: "This site uses Google's paid Gemini plan. Google says it does not use prompts on that plan to improve its products, and keeps them only for a limited time to catch abuse." }
      : { warn: true, text: "This site uses Google's free Gemini plan. Google may use what you send to improve its products, and people at Google may read it. Keep sensitive details out, or use Shield or Redact." };
  }
  if (cfg.provider === 'cloudflare') return { warn: false, text: 'Cloudflare says it does not use this content to train its AI models.' };
  return { warn: true, text: 'The AI service has its own privacy terms. Keep sensitive details out, or use Shield or Redact.' };
}
const allowanceIsShared = () => cfg.provider === 'cloudflare' || (cfg.provider === 'gemini' && cfg.plan !== 'paid');

// ---------- keeping the form and the privacy badge honest
function syncRetentionUi() {
  el.customRow.hidden = form.elements.retention.value !== 'custom';
  const ttl = selectedTtl();
  const timed = ttl !== 0;
  el.burn.disabled = !timed || ttl === null;
  if (!timed) el.burn.checked = false;

  const ai = engineChoice() === 'ai';
  if (ttl === null) {
    el.privacyBadge.textContent = 'Enter 1 second to 7 days';
    el.privacyBadge.classList.add('timed');
    el.retentionHint.textContent = '';
  } else if (ttl === 0) {
    el.privacyBadge.textContent = ai ? `Prompt goes to ${providerName()} · this site saves nothing` : 'Nothing leaves your device · nothing is saved';
    el.privacyBadge.classList.remove('timed');
    el.retentionHint.textContent = ai
      ? 'The PDF is made right here in your browser and this site keeps nothing. Your prompt still goes to the AI service, so keep sensitive details out. Download the PDF before you clear or close the page.'
      : 'The PDF is made right here in your browser and nothing is kept. Download it before you clear or close the page.';
  } else {
    el.privacyBadge.textContent = ai ? `Prompt goes to ${providerName()} · your copy here erases after ${duration(ttl)}` : `Stays on this device only · erases after ${duration(ttl)}`;
    el.privacyBadge.classList.add('timed');
    el.retentionHint.textContent = `A copy stays in this browser for ${duration(ttl)}, then it is deleted automatically along with this preview and the text you typed (if you have not changed it). Reopen it from "Saved on this device" until then, or delete it sooner.`;
  }
}

function syncEngineUi() {
  const ai = engineChoice() === 'ai';
  el.engineSet.hidden = !cfg.ai;
  el.promptLabel.textContent = ai ? 'What should the document say?' : 'Paste or type your notes';
  el.prompt.placeholder = ai
    ? "e.g. A one-page SOP for revoking a departed employee's access, with steps, an owners table and a final checklist."
    : 'Start with a title line, then add sections:\n## Heading\n- a bullet\n1. a numbered step\n[ ] a checklist item\nItem | Owner | Date   (a table row)';
  el.formatTip.hidden = ai;
  el.engineHint.textContent = ai
    ? `Your prompt is sent to ${providerName()} to write the text. The PDF is then made here in your browser and this site stores nothing.${allowanceIsShared() ? ' The free AI allowance is shared by all visitors.' : ''}`
    : 'Nothing leaves this device. Your text is laid out as written: headings, lists, tables and checklists.';
  const note = providerNote();
  el.aiNote.textContent = note.text;
  el.aiNote.hidden = !(cfg.ai && ai);
  el.aiNote.classList.toggle('warn', note.warn);
  if (cfg.ai) {
    const who = providerName();
    el.aiFootText.textContent = `your prompt is sent to ${who} to write the text. This site does not store or log it, but ${who} receives it. ${note.text} The PDF is still made on your device. Use Shield or Redact for sensitive details.`;
  }
  el.optShield.hidden = !ai;
  el.optShield.disabled = !ai;
  if (!ai && el.protect.value === 'shield') el.protect.value = 'off';
  syncRetentionUi();
}

function syncOwnerUi() {
  el.ownerRow.hidden = ownerChoice() !== 'name';
  if (ownerChoice() !== 'ask') el.ownerAsk.hidden = true;
}

function updateCount() {
  el.count.textContent = `${el.prompt.value.length} / ${cfg.maxPromptChars}`;
}

// ---------- document preview (textContent only: no HTML is ever injected)
function renderDoc(doc) {
  const frag = document.createDocumentFragment();
  frag.append(node('h1', doc.title));
  if (doc.subtitle) frag.append(node('p', doc.subtitle, 'sub'));
  frag.append(document.createElement('hr'));
  for (const b of doc.blocks) {
    if (b.type === 'heading') frag.append(node(`h${Math.min(3, b.level + 1)}`, b.text));
    else if (b.type === 'paragraph') frag.append(node('p', b.text));
    else if (b.type === 'callout') frag.append(node('p', b.text, 'callout'));
    else if (b.type === 'bullets' || b.type === 'numbered' || b.type === 'checklist') {
      const list = node(b.type === 'numbered' ? 'ol' : 'ul', undefined, b.type === 'checklist' ? 'tasks' : '');
      for (const item of b.items) list.append(node('li', item));
      frag.append(list);
    } else if (b.type === 'table') {
      const t = document.createElement('table');
      const head = document.createElement('tr');
      for (const h of b.headers) head.append(node('th', h));
      t.append(head);
      for (const r of b.rows) {
        const tr = document.createElement('tr');
        for (const c of r) tr.append(node('td', c));
        t.append(tr);
      }
      frag.append(t);
    }
  }
  el.paper.replaceChildren(frag);
}

// ---------- the PDF engine is a 1 MB file, so it loads in the background instead of blocking the page
let pdfkitPromise = null;
function loadPdfkit() {
  if (window.PDFDocument) return Promise.resolve(window.PDFDocument);
  if (!pdfkitPromise) {
    pdfkitPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/pdfkit.standalone.js';
      s.onload = () => (window.PDFDocument ? resolve(window.PDFDocument) : reject(new Error('The PDF engine did not start. Please reload.')));
      s.onerror = () => {
        pdfkitPromise = null;
        reject(new Error('Could not load the PDF engine. Check your connection and retry.'));
      };
      document.head.append(s);
    });
  }
  return pdfkitPromise;
}

// ---------- optional AI (only when this site offers it)
async function fetchDraft({ prompt, preset, ownerMode }) {
  let res;
  try {
    res = await fetch('api/draft', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, preset, ownerMode }),
      cache: 'no-store',
    });
  } catch {
    throw Object.assign(new Error('Could not reach the AI. Check your connection, or choose "Just format my text".'), { friendly: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.error || 'The AI is unavailable right now. You can choose "Just format my text".'), { friendly: true });
  }
  return data.doc;
}

// ---------- saved files list
const entryOf = (c) => ({ title: c.doc?.title || c.filename, filename: c.filename, createdAt: c.createdAt, expiresAt: c.expiresAt });

function renderSaved() {
  const rows = [...registry.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt);
  el.saved.hidden = rows.length === 0;
  const frag = document.createDocumentFragment();
  for (const [id, e] of rows) {
    const li = document.createElement('li');
    li.dataset.id = id;
    const info = node('div', undefined, 's-info');
    info.append(node('strong', e.title), node('span', '', 's-left'));
    const actions = node('div', undefined, 's-actions');
    for (const [act, label, cls] of [['open', 'Open', 'btn small'], ['download', 'Download', 'btn small'], ['delete', 'Delete', 'btn small danger']]) {
      const b = node('button', label, cls);
      b.type = 'button';
      b.dataset.act = act;
      actions.append(b);
    }
    li.append(info, actions);
    frag.append(li);
  }
  el.savedList.replaceChildren(frag);
  updateSavedClocks();
}

function updateSavedClocks() {
  const now = Date.now();
  for (const li of el.savedList.children) {
    const e = registry.get(li.dataset.id);
    const s = li.querySelector('.s-left');
    if (e && s) s.textContent = `erases in ${clockText(e.expiresAt - now)}`;
  }
}

async function eraseStored(id) {
  registry.delete(id);
  await store.remove(id);
  if (cur?.id === id) cur.stored = false;
  renderSaved();
}

async function syncFromStore() {
  if (!storageOk) return;
  await store.purgeExpired();
  const items = await store.list();
  registry.clear();
  for (const it of items) registry.set(it.id, { title: it.doc?.title || it.filename, filename: it.filename, createdAt: it.createdAt, expiresAt: it.expiresAt });
  if (cur?.stored && !registry.has(cur.id)) wipeScreen('gone');
  else renderSaved();
}

// ---------- the document on screen
function showTimedStatus() {
  el.clock.hidden = false;
  el.fuse.hidden = false;
  el.del.hidden = false;
  el.statusText.textContent = cur.burn ? 'Erases from this device after your first download, or when the timer runs out.' : 'Erases from this device when the timer runs out.';
  el.notice.textContent = cur.stored
    ? cur.burn
      ? 'The saved copy is erased as soon as you download it.'
      : 'Reopen it any time from "Saved on this device" until the timer ends.'
    : 'This browser would not let us keep a copy, so it only exists on this page until the timer ends.';
}

function detachCurrent() {
  cur = null;
  el.paper.replaceChildren();
  el.notice.textContent = '';
}

async function wipeScreen(reason) {
  const gone = cur;
  detachCurrent();
  // When the timer ends, the text that made this file goes too (unless the person has already changed it).
  let key = reason;
  if (reason === 'expired' && gone?.source && el.prompt.value.trim() === gone.source) {
    el.prompt.value = '';
    updateCount();
    key = 'expiredWithText';
  }
  if (gone?.id) {
    registry.delete(gone.id);
    await store.remove(gone.id);
  }
  renderSaved();
  if (!reason) return show('empty');
  const [title, text] = WIPED[key];
  el.wipedTitle.textContent = title;
  el.wipedText.textContent = text;
  show('wiped');
}

function tick() {
  const now = Date.now();
  let changed = false;
  for (const [id, e] of registry) {
    if (e.expiresAt <= now) {
      registry.delete(id);
      store.remove(id);
      changed = true;
    }
  }
  if (cur?.expiresAt && cur.expiresAt <= now) wipeScreen('expired');
  else if (cur?.expiresAt) {
    const left = cur.expiresAt - now;
    el.clock.textContent = clockText(left);
    el.fuseFill.style.width = `${Math.max(0, (left / cur.totalMs) * 100)}%`;
  }
  if (changed) renderSaved();
  else if (!el.saved.hidden) updateSavedClocks();
}

async function present(result, ttl, source) {
  const blob = new Blob([result.pdf], { type: 'application/pdf' });
  result.pdf.fill(0); // the bytes now live only inside the Blob
  cur = { id: null, stored: false, filename: result.filename, blob, burn: false, doc: result.doc, source, createdAt: 0, expiresAt: 0, totalMs: 0 };
  renderDoc(result.doc);

  const notes = [];
  if (result.engine === 'ai') notes.push(`Written by AI (${providerName()}) from your prompt.`);
  if (result.protect.mode === 'shield') notes.push(`${result.protect.found} sensitive item(s) hidden from the AI and restored here.`);
  if (result.protect.mode === 'redact') notes.push(`${result.protect.found} sensitive item(s) redacted.`);
  if (result.owner?.mode === 'name') {
    notes.push(result.owner.filled ? `Owner name added to ${result.owner.filled} table cell(s) and under the title.` : 'Owner name added under the title (no blank owner cells were found).');
  }
  if (result.owner?.mode === 'none') notes.push(result.owner.removed ? 'Owner section left out, as you asked.' : 'No owner section added, as you asked.');
  el.engineNote.textContent = notes.join(' ');
  el.engineNote.hidden = notes.length === 0;

  if (ttl === 0) {
    el.clock.hidden = true;
    el.fuse.hidden = true;
    el.del.hidden = true;
    el.statusText.textContent = result.engine === 'ai' ? 'Instant mode: this site saved nothing.' : 'Instant mode: nothing was saved anywhere.';
    el.notice.textContent = 'This preview lives only in this tab. Use "Clear everything" when you are done.';
  } else {
    const now = Date.now();
    Object.assign(cur, { id: newId(), createdAt: now, expiresAt: now + ttl * 1000, totalMs: ttl * 1000, burn: el.burn.checked });
    if (storageOk) {
      cur.stored = await store.save({ id: cur.id, createdAt: cur.createdAt, expiresAt: cur.expiresAt, filename: cur.filename, doc: cur.doc, pdf: blob, burn: cur.burn });
      if (cur.stored) registry.set(cur.id, entryOf(cur));
    }
    showTimedStatus();
    tick();
  }
  show('result');
  renderSaved();
  el.paper.focus({ preventScroll: true });
  revealResult();
}

async function openSaved(id) {
  const item = await store.get(id);
  if (!item || !(item.expiresAt > Date.now())) {
    await eraseStored(id);
    return showError('That file has already been erased.');
  }
  showError('');
  detachCurrent();
  cur = {
    id, stored: true, filename: item.filename, blob: item.pdf, burn: Boolean(item.burn), doc: item.doc,
    createdAt: item.createdAt, expiresAt: item.expiresAt, totalMs: Math.max(1, item.expiresAt - item.createdAt),
  };
  renderDoc(item.doc);
  el.engineNote.hidden = true;
  showTimedStatus();
  tick();
  show('result');
  el.paper.focus({ preventScroll: true });
  revealResult();
}

async function downloadSaved(id) {
  const item = await store.get(id);
  if (!item || !(item.expiresAt > Date.now())) {
    await eraseStored(id);
    return showError('That file has already been erased.');
  }
  saveBlob(item.pdf, item.filename);
  if (item.burn) await eraseStored(id);
}

async function deleteSaved(id) {
  const wasCurrent = cur?.id === id;
  await eraseStored(id);
  if (wasCurrent) wipeScreen('deleted');
}

// ---------- making the document
async function generate(ev) {
  ev?.preventDefault();
  showError('');
  const prompt = el.prompt.value.trim();
  if (!prompt) return showError('Please enter some text first.');
  const ttl = selectedTtl();
  if (ttl === null) return showError('Custom time must be between 1 second and 7 days.');

  el.ownerAsk.hidden = true;
  if (ownerChoice() === 'ask' && OWNER_RE.test(prompt)) {
    el.ownerAsk.hidden = false;
    el.askName.focus();
    return;
  }
  if (ownerChoice() === 'name' && !el.ownerName.value.trim()) return showError('Type the name to show as owner, or choose "Leave it out".');

  detachCurrent();
  show('loading');
  el.go.disabled = true;
  try {
    const PDFDocument = await loadPdfkit();
    const owner = ownerChoice();
    const result = await buildDocument({
      prompt,
      preset: form.elements.preset.value,
      pageSize: el.pageSize.value,
      protect: el.protect.value,
      ownerMode: owner === 'ask' ? 'unset' : owner,
      ownerName: owner === 'name' ? el.ownerName.value : '',
      engine: engineChoice(),
      draft: fetchDraft,
      PDFDocument,
    });
    await present(result, ttl, prompt);
  } catch (err) {
    show('empty');
    showError(err?.friendly ? err.message : err?.message || 'Something went wrong. Please retry.');
  } finally {
    el.go.disabled = false;
  }
}

// ---------- buttons
el.dl.addEventListener('click', async () => {
  if (!cur) return;
  if (cur.expiresAt && Date.now() >= cur.expiresAt) return wipeScreen('expired');
  saveBlob(cur.blob, cur.filename);
  if (cur.burn && cur.id && cur.stored) {
    await eraseStored(cur.id);
    cur.burn = false;
    el.statusText.textContent = 'Downloaded. The saved copy is already erased; this preview clears when the timer runs out.';
    el.notice.textContent = '';
  }
});

el.del.addEventListener('click', () => wipeScreen('deleted'));

el.clear.addEventListener('click', async () => {
  await wipeScreen('cleared');
  el.prompt.value = '';
  updateCount();
  showError('');
});

el.eraseAll.addEventListener('click', async () => {
  await store.removeAll();
  registry.clear();
  if (cur?.stored) await wipeScreen('deleted');
  else renderSaved();
});

el.savedList.addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-act]');
  const id = btn?.closest('li')?.dataset.id;
  if (!btn || !id) return;
  if (btn.dataset.act === 'open') openSaved(id);
  else if (btn.dataset.act === 'download') downloadSaved(id);
  else if (btn.dataset.act === 'delete') deleteSaved(id);
});

document.querySelectorAll('[data-sample]').forEach((b) =>
  b.addEventListener('click', () => {
    const s = SAMPLES[b.dataset.sample];
    el.prompt.value = engineChoice() === 'ai' ? s.ai : s.local;
    updateCount();
    el.prompt.focus();
  }),
);

el.askYes.addEventListener('click', () => {
  const name = el.askName.value.trim();
  if (!name) return el.askName.focus();
  form.elements.owner.value = 'name';
  el.ownerName.value = name;
  syncOwnerUi();
  generate();
});
el.askName.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    el.askYes.click();
  }
});
el.askNo.addEventListener('click', () => {
  form.elements.owner.value = 'none';
  syncOwnerUi();
  generate();
});
el.phClose.addEventListener('click', () => {
  el.phBanner.hidden = true;
});

form.addEventListener('submit', generate);
form.addEventListener('change', () => {
  syncEngineUi();
  syncOwnerUi();
});
el.customNum.addEventListener('input', syncRetentionUi);
el.prompt.addEventListener('input', updateCount);
el.prompt.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) generate(e);
});

// Another tab may have deleted something, and time passes while a tab sleeps: re-check when we come back.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) syncFromStore();
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) syncFromStore();
});

// ---------- install as an app
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  el.installBtn.hidden = false;
});
el.installBtn.addEventListener('click', async () => {
  if (!installEvent) return;
  installEvent.prompt();
  try {
    await installEvent.userChoice;
  } catch {
    // dismissed
  }
  installEvent = null;
  el.installBtn.hidden = true;
});
window.addEventListener('appinstalled', () => {
  el.installBtn.hidden = true;
});

// ---------- start
async function loadConfig() {
  try {
    const r = await fetch('api/config', { cache: 'no-store' });
    const c = r.ok ? await r.json().catch(() => null) : null;
    if (c && typeof c === 'object') {
      cfg = {
        ...cfg,
        ai: c.ai === true,
        provider: Object.hasOwn(PROVIDER_NAMES, c.provider) ? c.provider : null,
        plan: c.plan === 'paid' ? 'paid' : 'free',
        maxPromptChars: Number(c.maxPromptChars) || cfg.maxPromptChars,
      };
      el.prompt.maxLength = cfg.maxPromptChars;
      // On a free Gemini key Google may read what is sent, so the private choice is the one pre-selected there.
      if (cfg.ai && cfg.provider === 'gemini' && cfg.plan !== 'paid') form.elements.engine.value = 'private';
    }
  } catch {
    // no AI here (a static site, or offline): the private formatter still works
  }
}

async function boot() {
  el.phBanner.hidden = !SHOW_LAUNCH_BANNER;
  syncEngineUi();
  syncOwnerUi();
  updateCount();
  show('empty');
  setInterval(tick, 250);
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => {});
  storageOk = await store.available();
  await Promise.all([syncFromStore(), loadConfig()]);
  syncEngineUi();
  updateCount();
  // warm up the PDF engine while the person is still typing
  const warm = () => loadPdfkit().catch(() => {});
  if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 3000 });
  else setTimeout(warm, 1500);
}
boot();
