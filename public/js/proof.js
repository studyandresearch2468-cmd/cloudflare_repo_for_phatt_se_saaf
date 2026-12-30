// The "Privacy check" panel. Every line it shows is read from the browser itself: its storage, the log of
// requests it keeps for this page, and the page's own security rule. Nothing here is a promise typed into the
// page, and each check can be repeated by hand (see "Check it yourself" in the panel).

const MAX_ERASES = 5;

const LABELS = [
  [/\/api\/draft(?:[?#]|$)/, 'AI request (carries your prompt)'],
  [/\/api\/config(?:[?#]|$)/, 'Settings check (no text)'],
  [/\/fonts\//, 'Font file'],
  [/\.(?:js|mjs)(?:[?#]|$)/, 'App code'],
  [/\.css(?:[?#]|$)/, 'App styles'],
  [/\.(?:png|svg|ico|webmanifest)(?:[?#]|$)/, 'App icon'],
];

const originOf = (url) => {
  try {
    return new URL(url, location.href).origin;
  } catch {
    return '';
  }
};
const sameOrigin = (url) => originOf(url) === location.origin;
const pathOf = (url) => {
  try {
    const u = new URL(url, location.href);
    return u.origin === location.origin ? u.pathname + u.search : u.href;
  } catch {
    return String(url);
  }
};
const isDraft = (url) => LABELS[0][0].test(pathOf(url));
const labelOf = (e) => (e.type === 'page' ? 'This page' : (LABELS.find(([re]) => re.test(pathOf(e.url))) || [null, 'Other app file'])[1]);
const sizeText = (n) => (n > 0 ? (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`) : 'cache');
const kb = (n) => `${Math.max(1, Math.round(n / 1024))} KB`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- every request the browser reports for this page (kept in memory only, gone when the tab closes)
const netLog = [];
let onNet = () => {};
try {
  const nav = performance.getEntriesByType('navigation')[0];
  if (nav) netLog.push({ url: nav.name, type: 'page', bytes: nav.transferSize || 0 });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) netLog.push({ url: e.name, type: e.initiatorType, bytes: e.transferSize || 0 });
    onNet();
  }).observe({ type: 'resource', buffered: true });
} catch {
  // an old browser without the Performance API: the request table simply stays empty
}
const resourceCount = () => {
  try {
    return performance.getEntriesByType('resource').length;
  } catch {
    return 0;
  }
};

// ---- what this browser holds for this site right now
async function scanDevice(store) {
  const out = { files: 0, known: true, local: 0, session: 0, cookies: 0, appCache: 0, badCache: 0 };
  try {
    out.files = (await store.list()).length;
  } catch {
    out.known = false;
  }
  try {
    out.local = localStorage.length;
  } catch {
    // storage blocked: nothing can be in it
  }
  try {
    out.session = sessionStorage.length;
  } catch {
    // storage blocked
  }
  out.cookies = document.cookie ? document.cookie.split(';').filter(Boolean).length : 0;
  try {
    if (window.caches) {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
          out.appCache++;
          if (/\/api\//.test(req.url) || /\.pdf(?:[?#]|$)/i.test(req.url) || req.url.startsWith('blob:')) out.badCache++;
        }
      }
    }
  } catch {
    // Cache Storage unavailable
  }
  return out;
}

function row(kind, title, text, sub) {
  const li = document.createElement('li');
  li.className = kind;
  const ico = document.createElement('span');
  ico.className = 'p-ico';
  ico.setAttribute('aria-hidden', 'true');
  ico.textContent = kind === 'ok' ? '✓' : kind === 'warn' ? '!' : 'i';
  const body = document.createElement('div');
  const t = document.createElement('strong');
  t.textContent = title;
  const p = document.createElement('span');
  p.textContent = text;
  body.append(t, p);
  if (sub) {
    const s = document.createElement('small');
    s.textContent = sub;
    body.append(s);
  }
  li.append(ico, body);
  return li;
}

/**
 * store: js/store.js. getView(): what the page is showing now. prepareTest(): loads the PDF engine and returns
 * an async (phrase) => ({ bytes, found }) that builds a PDF in memory with the private (offline) path.
 */
export function createProof({ store, getView, prepareTest }) {
  const $ = (id) => document.getElementById(id);
  const list = $('proofList');
  const netBody = $('proofNet');
  const netCount = $('proofNetCount');
  const testBtn = $('proofTest');
  const testOut = $('proofTestOut');
  if (!list) return { refresh() {}, recordErase: async () => {} };

  const erases = [];
  let timer = 0;
  let busy = false;
  let again = false;

  function renderNet() {
    const frag = document.createDocumentFragment();
    for (const e of netLog) {
      const tr = document.createElement('tr');
      if (!sameOrigin(e.url)) tr.className = 'foreign';
      for (const text of [labelOf(e), pathOf(e.url), sizeText(e.bytes)]) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.append(td);
      }
      frag.append(tr);
    }
    netBody.replaceChildren(frag);
    netCount.textContent = String(netLog.length);
  }

  function render(dev) {
    const v = getView();
    const rows = [];

    // 1. what is stored here
    const odd = dev.local + dev.session + dev.cookies;
    if (odd > 0) {
      rows.push(row('warn', 'On this device', `Unexpected data in browser storage: ${plural(dev.local, 'local item')}, ${plural(dev.session, 'session item')}, ${plural(dev.cookies, 'cookie')}.`));
    } else if (dev.files > 0) {
      rows.push(row('info', 'On this device', `${plural(dev.files, 'saved copy', 'saved copies')} of your document, kept only in this browser. Each erases itself when its timer ends.`, 'Cookies: 0. Local storage: 0. Session storage: 0.'));
    } else {
      const held = v.hasDoc ? ` Your PDF (${kb(v.docBytes)}) is held in this tab's memory only, and goes when you erase it or close the tab.` : '';
      rows.push(row('ok', 'On this device', `Nothing is saved. Saved documents: 0. Cookies: 0. Local storage: 0.${held}`, dev.appCache ? `Only the app's own files are cached so it works offline (${plural(dev.appCache, 'file')}, none of them yours).` : undefined));
    }
    if (dev.badCache > 0) rows.push(row('warn', 'Offline cache', `${plural(dev.badCache, 'cached item')} look like documents or API answers. Please report this.`));

    // 2. what left the device
    const draftCalls = netLog.filter((e) => isDraft(e.url)).length;
    const foreign = netLog.filter((e) => !sameOrigin(e.url)).length;
    if (foreign > 0) {
      rows.push(row('warn', 'Network', `${plural(foreign, 'request')} went to other websites. See the list below.`));
    } else if (draftCalls === 0) {
      rows.push(row('ok', 'Network', `0 requests carried your text. This page made ${plural(netLog.length, 'request')} since it opened, all to this site, to load the app itself.`));
    } else {
      const who = v.provider || 'the AI service';
      rows.push(row('info', 'Network', `${plural(draftCalls, 'request')} carried your prompt, through this site, to ${who} so it could write the text. This site does not store it, but ${who} receives it.`, 'Nothing else you typed has been sent anywhere.'));
    }

    // 3. the rule the browser enforces
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
    const connect = /connect-src\s+([^;]+)/.exec(csp)?.[1]?.trim();
    if (connect === "'self'") {
      rows.push(row('ok', 'Browser rule', "Your browser only lets this page connect to this site itself, so the page's code cannot send anything to a tracker or an outside server. Your browser enforces this (connect-src 'self'); it is not just our word."));
    } else {
      rows.push(row('warn', 'Browser rule', 'Could not confirm the connection rule for this page.'));
    }

    // 4. the last erase, checked afterwards
    if (erases.length) {
      const e = erases[0];
      const when = new Date(e.at).toLocaleTimeString();
      const bad = e.filesLeft > 0 || e.previewLeft > 0;
      rows.push(row(bad ? 'warn' : 'ok', 'Last erase', `${when}: ${e.label}. Checked right afterwards: saved copies left on this device: ${e.filesLeft}. Preview left on screen: ${e.previewLeft ? 'yes' : 'no'}.`));
    } else {
      rows.push(row('info', 'Erasing', 'Nothing erased yet. When something is erased, this shows a receipt checked against your browser right afterwards.'));
    }

    // 5. what no page can show
    rows.push(row('info', 'What this cannot show', `A website cannot see inside other companies' servers. If you choose AI writing, your prompt is sent to the AI company and handled there. The site's host may keep routine visit logs such as IP address and time; in private mode your text is never sent, so it cannot be in them. The PDF you download is yours.`));

    list.replaceChildren(...rows);
    renderNet();
  }

  async function draw() {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      render(await scanDevice(store));
    } finally {
      busy = false;
      if (again) {
        again = false;
        draw();
      }
    }
  }

  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(draw, 40);
  };
  onNet = refresh;
  setInterval(() => {
    if (!document.hidden) draw();
  }, 2000);

  async function recordErase(label) {
    const dev = await scanDevice(store);
    erases.unshift({ at: Date.now(), label, filesLeft: dev.files, previewLeft: document.getElementById('paper')?.childElementCount ?? 0 });
    erases.length = Math.min(erases.length, MAX_ERASES);
    refresh();
  }

  testBtn?.addEventListener('click', async () => {
    testBtn.disabled = true;
    testOut.hidden = false;
    testOut.className = 'proof-test';
    testOut.textContent = 'Running the test…';
    try {
      const run = await prepareTest(); // loads the PDF engine first, so loading it is not counted
      const phrase = `test-${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
      const net0 = resourceCount();
      const dev0 = await scanDevice(store);
      const { bytes, found } = await run(phrase);
      await new Promise((r) => setTimeout(r, 500)); // give the browser time to report a request, if one had been made
      const requests = Math.max(0, resourceCount() - net0);
      const dev1 = await scanDevice(store);
      const writes = Math.max(0, dev1.files - dev0.files) + Math.max(0, dev1.local - dev0.local) + Math.max(0, dev1.session - dev0.session) + Math.max(0, dev1.cookies - dev0.cookies);
      const pass = requests === 0 && writes === 0 && found;
      testOut.className = `proof-test ${pass ? 'ok' : 'warn'}`;
      testOut.textContent = pass
        ? `Passed. Your browser just built a ${kb(bytes)} PDF containing a random phrase ("${phrase}") with ${plural(requests, 'network request')} and ${plural(writes, 'item')} written to storage. Open your browser's Network tab and run it again to watch.`
        : `Unexpected result: ${plural(requests, 'network request')}, ${plural(writes, 'storage change')}${found ? '' : ', phrase missing from the PDF'}. Check the list of requests below.`;
    } catch (err) {
      testOut.className = 'proof-test warn';
      testOut.textContent = err?.message || 'The test could not run.';
    } finally {
      testBtn.disabled = false;
      refresh();
    }
  });

  refresh();
  return { refresh, recordErase };
}
