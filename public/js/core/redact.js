// Sensitive-data protection.
//   shield: swap sensitive values for placeholders BEFORE the prompt reaches the AI,
//           then put the real values back locally when building the PDF.
//   redact: swap them for [REDACTED KIND] permanently (the PDF never contains them).
// Pattern matching is best-effort; it is a safety net, not a guarantee.

const luhn = (digits) => {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
};

const RULES = [
  {
    kind: 'KEY',
    re: /\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[A-Za-z0-9-]{10,})/g,
  },
  { kind: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  {
    kind: 'CARD',
    re: /\b(?:\d[ -]?){12,18}\d\b/g,
    test: (m) => {
      const d = m.replace(/\D/g, '');
      return d.length >= 13 && d.length <= 19 && luhn(d);
    },
  },
  { kind: 'AADHAAR', re: /\b[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}\b/g },
  { kind: 'PAN', re: /\b[A-Z]{5}\d{4}[A-Z]\b/g },
  { kind: 'SSN', re: /\b\d{3}-\d{2}-\d{4}\b/g },
  { kind: 'PHONE', re: /(?:\+\d{1,3}[ -]?)?\b[6-9]\d{4}[ -]?\d{5}\b|\+\d{1,3}[ -]?\d{6,12}\b/g },
];

function transform(text, replacer) {
  let count = 0;
  for (const rule of RULES) {
    text = text.replace(rule.re, (m) => {
      if (rule.test && !rule.test(m)) return m;
      count++;
      return replacer(rule.kind, m);
    });
  }
  return { text, count };
}

export function shield(text) {
  const map = new Map();
  const counters = {};
  const out = transform(text, (kind, match) => {
    counters[kind] = (counters[kind] || 0) + 1;
    const token = `${kind}_${counters[kind]}`;
    map.set(token, match);
    return `[[${token}]]`;
  });
  return { text: out.text, map, count: out.count };
}

export function redact(text) {
  const out = transform(text, (kind) => `[REDACTED ${kind}]`);
  return { text: out.text, count: out.count };
}

export function restoreDeep(value, map) {
  if (typeof value === 'string') {
    return value.replace(/\[\[([A-Z]+_\d+)\]\]/g, (_, token) => map.get(token) ?? '');
  }
  if (Array.isArray(value)) return value.map((v) => restoreDeep(v, map));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = restoreDeep(v, map);
    return out;
  }
  return value;
}
