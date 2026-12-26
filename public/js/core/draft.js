// Rule-based formatter: turns lightly structured text into a document. Runs entirely on the device,
// so it works offline and sends nothing anywhere.
// Understands "# Heading", "- bullet", "1. step", "[ ] task" and "a | b | c" tables.

export function localDraft(prompt) {
  const lines = prompt.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let title = '';
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const first = (lines[i] ?? '').trim();
  if (first && lines.slice(i + 1).some((l) => l.trim()) && first.length <= 90) {
    title = first.replace(/^#+\s*/, '');
    i++;
  }

  const bullet = /^\s*[-*•]\s+(?!\[[ xX]\])/;
  const check = /^\s*(?:[-*]\s*)?\[[ xX]?\]\s+/;
  const num = /^\s*\d+[.)]\s+/;
  // A table starts with a line that has two or more filled cells. Inside a table, a row with just one
  // filled cell (an empty owner or date, say) is still a row, and "| a | b |" style lines work too.
  const cellsOf = (l) => {
    const cells = l.split('|').map((c) => c.trim());
    if (cells[0] === '') cells.shift();
    if (cells[cells.length - 1] === '') cells.pop();
    return cells;
  };
  const rowLike = (l) => l.includes('|') && l.split('|').filter((c) => c.trim()).length >= 2;
  const rowInTable = (l) => l.includes('|') && cellsOf(l).some(Boolean);
  let para = [];
  const flush = () => {
    if (para.length) blocks.push({ type: 'paragraph', text: para.join(' ') });
    para = [];
  };

  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (!t) {
      flush();
      i++;
    } else if (/^#{1,3}\s+/.test(t)) {
      flush();
      const level = t.match(/^#+/)[0].length;
      blocks.push({ type: 'heading', level, text: t.replace(/^#+\s*/, '') });
      i++;
    } else if (check.test(line)) {
      flush();
      const items = [];
      while (i < lines.length && check.test(lines[i])) items.push(lines[i++].replace(check, ''));
      blocks.push({ type: 'checklist', items });
    } else if (bullet.test(line)) {
      flush();
      const items = [];
      while (i < lines.length && bullet.test(lines[i])) items.push(lines[i++].replace(bullet, ''));
      blocks.push({ type: 'bullets', items });
    } else if (num.test(line)) {
      flush();
      const items = [];
      while (i < lines.length && num.test(lines[i])) items.push(lines[i++].replace(num, ''));
      blocks.push({ type: 'numbered', items });
    } else if (rowLike(line)) {
      flush();
      const rows = [];
      const startLine = t;
      while (i < lines.length && (rows.length ? rowInTable(lines[i]) : rowLike(lines[i]))) {
        const cells = cellsOf(lines[i++]);
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
      }
      // a lone line that merely contains a "|" is text, not a table
      if (rows.length > 1) blocks.push({ type: 'table', headers: rows[0], rows: rows.slice(1) });
      else if (rows.length) blocks.push({ type: 'paragraph', text: startLine });
    } else {
      para.push(t);
      i++;
    }
  }
  flush();
  return { title: title || 'Document', blocks };
}
