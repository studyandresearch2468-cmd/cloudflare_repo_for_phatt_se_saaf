const PAGES = { A4: [595.28, 841.89], Letter: [612, 792] };

const THEMES = {
  clean: { margin: 56, body: 11, h: [22, 16, 13], gap: 4, accent: '#1f3a5f', bar: false, numbered: false },
  sop: { margin: 50, body: 10.5, h: [22, 14.5, 12], gap: 3, accent: '#0b6b4f', bar: true, numbered: true },
  compact: { margin: 34, body: 9.5, h: [16, 12, 10.5], gap: 1.5, accent: '#2b2b2b', bar: false, numbered: false },
};

const INK = '#1c1c1c';
const MUTED = '#5d6470';
const RULE = '#d5d9e0';
const TINT = '#f1f4f8';

/**
 * Renders a validated document to PDF bytes (a Uint8Array), entirely in memory.
 * `PDFDocument` is passed in so the same layout code runs in the browser (pdfkit.standalone.js)
 * and in Node (the pdfkit package).
 */
export function renderPdf(PDFDocument, doc, { preset = 'clean', pageSize = 'A4' } = {}) {
  const T = THEMES[preset] ?? THEMES.clean;
  const size = PAGES[pageSize] ?? PAGES.A4;

  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({
      size,
      margin: T.margin,
      bufferPages: true,
      compress: true,
      info: { Title: doc.title, Producer: 'Phatt Se Saaf', Creator: 'Phatt Se Saaf' },
    });
    const chunks = [];
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('error', reject);
    pdf.on('end', () => {
      let total = 0;
      for (const c of chunks) total += c.length;
      const out = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
        c.fill(0);
      }
      resolve(out);
    });

    const L = T.margin;
    const W = size[0] - 2 * T.margin;
    const BOTTOM = size[1] - T.margin;

    const font = (bold) => pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica');
    const measure = (text, width, { size: fs, bold = false, lineGap = T.gap }) => {
      font(bold).fontSize(fs);
      return pdf.heightOfString(text, { width, lineGap });
    };
    const put = (text, x, width, { size: fs, bold = false, color = INK, lineGap = T.gap, align = 'left' }) => {
      font(bold).fontSize(fs).fillColor(color).text(text, x, pdf.y, { width, lineGap, align });
    };
    const room = (h) => {
      if (pdf.y + h > BOTTOM) pdf.addPage();
    };

    // ---- title block
    if (T.bar) pdf.rect(0, 0, size[0], 8).fill(T.accent);
    put(doc.title, L, W, { size: T.h[0], bold: true, color: T.accent, lineGap: 2 });
    if (doc.subtitle) {
      pdf.moveDown(0.2);
      put(doc.subtitle, L, W, { size: T.body + 1, color: MUTED });
    }
    pdf.moveDown(0.5);
    const ruleY = pdf.y;
    pdf.moveTo(L, ruleY).lineTo(L + W, ruleY).lineWidth(1.2).strokeColor(T.accent).stroke();
    pdf.y = ruleY + 12;

    // ---- blocks
    let sectionNo = 0;

    const list = (items, kind) => {
      const indent = kind === 'numbered' ? 24 : 18;
      items.forEach((item, i) => {
        const h = measure(item, W - indent, { size: T.body });
        room(Math.min(h, T.body * 3));
        const y = pdf.y;
        if (kind === 'bullets') {
          pdf.circle(L + 7, y + T.body / 2 + 1, 1.7).fill(INK);
        } else if (kind === 'checklist') {
          pdf.rect(L + 2, y + 1, T.body - 2, T.body - 2).lineWidth(0.9).strokeColor(INK).stroke();
        } else {
          put(`${i + 1}.`, L, indent - 4, { size: T.body, bold: true, color: T.accent });
          pdf.y = y;
        }
        put(item, L + indent, W - indent, { size: T.body });
        pdf.y += 2;
      });
      pdf.y += 6;
    };

    const table = (b) => {
      const n = b.headers.length;
      const weights = b.headers.map((hd, i) =>
        Math.min(40, Math.max(8, hd.length, ...b.rows.map((r) => Math.min(40, (r[i] || '').length)))),
      );
      const total = weights.reduce((a, c) => a + c, 0);
      const colW = weights.map((w) => W * (0.5 / n + (0.5 * w) / total));
      const pad = 5;
      const fs = Math.max(8, T.body - 1);
      const rowH = (cells, bold) =>
        Math.max(...cells.map((c, i) => measure(c || ' ', colW[i] - 2 * pad, { size: fs, bold, lineGap: 1 }))) + 2 * pad;
      const drawRow = (cells, y, hgt, { head = false, zebra = false } = {}) => {
        if (head) pdf.rect(L, y, W, hgt).fill(T.accent);
        else if (zebra) pdf.rect(L, y, W, hgt).fill(TINT);
        let x = L;
        cells.forEach((c, i) => {
          font(head).fontSize(fs).fillColor(head ? '#ffffff' : INK).text(c, x + pad, y + pad, {
            width: colW[i] - 2 * pad,
            lineGap: 1,
          });
          x += colW[i];
        });
        pdf.moveTo(L, y + hgt).lineTo(L + W, y + hgt).lineWidth(0.5).strokeColor(RULE).stroke();
      };

      const headH = rowH(b.headers, true);
      room(headH + (b.rows[0] ? rowH(b.rows[0], false) : 0));
      let y = pdf.y;
      drawRow(b.headers, y, headH, { head: true });
      y += headH;
      b.rows.forEach((r, idx) => {
        const hg = rowH(r, false);
        if (y + hg > BOTTOM) {
          pdf.addPage();
          y = pdf.y;
          drawRow(b.headers, y, headH, { head: true });
          y += headH;
        }
        drawRow(r, y, hg, { zebra: idx % 2 === 1 });
        y += hg;
      });
      pdf.y = y + 12;
    };

    for (const b of doc.blocks) {
      switch (b.type) {
        case 'heading': {
          const fs = T.h[b.level] ?? T.h[1];
          let text = b.text;
          if (T.numbered && b.level === 2) text = `${++sectionNo}. ${text}`;
          const h = measure(text, W, { size: fs, bold: true });
          room(h + T.body * 3);
          pdf.y += b.level === 1 ? 10 : 6;
          put(text, L, W, { size: fs, bold: true, color: b.level === 3 ? INK : T.accent });
          pdf.y += 4;
          break;
        }
        case 'paragraph': {
          const h = measure(b.text, W, { size: T.body });
          room(Math.min(h, T.body * 3));
          put(b.text, L, W, { size: T.body });
          pdf.y += 8;
          break;
        }
        case 'callout': {
          const inner = W - 28;
          const h = measure(b.text, inner, { size: T.body }) + 18;
          room(h);
          const y = pdf.y;
          pdf.rect(L, y, W, h).fill(TINT);
          pdf.rect(L, y, 4, h).fill(T.accent);
          pdf.y = y + 9;
          put(b.text, L + 16, inner, { size: T.body });
          pdf.y = y + h + 10;
          break;
        }
        case 'bullets':
        case 'numbered':
        case 'checklist':
          list(b.items, b.type);
          break;
        case 'table':
          table(b);
          break;
        default:
          break;
      }
    }

    // ---- page footers (after content so we know the page count)
    const range = pdf.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      pdf.switchToPage(range.start + i);
      const mb = pdf.page.margins.bottom;
      pdf.page.margins.bottom = 0; // allow drawing inside the bottom margin without a page break
      font(false).fontSize(8).fillColor(MUTED).text(`Page ${i + 1} of ${range.count}`, L, size[1] - T.margin / 2 - 4, {
        width: W,
        align: 'center',
        lineBreak: false,
      });
      pdf.page.margins.bottom = mb;
    }
    pdf.end();
  });
}
