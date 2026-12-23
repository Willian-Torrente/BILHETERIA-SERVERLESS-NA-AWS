import { formatPeriod, formatDay } from './format.js';

// Gerador de PDF mínimo, sem dependências: uma página A4 deitada com as fontes padrão do PDF
// (Helvetica e Helvetica-Bold). Basta para um certificado e evita levar uma biblioteca para a Lambda.

const D = (n) => Array(10).fill(n); // larguras dos dígitos 0-9
// Larguras (em milésimos do tamanho da fonte) dos caracteres 32 a 126, das métricas oficiais da Adobe.
export const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, ...D(556),
  278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500,
  278, 556, 500, 722, 500, 500, 500,
  334, 260, 334, 584,
];
export const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, ...D(556),
  333, 333, 584, 584, 584, 611, 975,
  722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611,
  333, 278, 333, 584, 556, 333,
  556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556,
  333, 611, 556, 778, 556, 556, 500,
  389, 280, 389, 584,
];

function charWidth(ch, bold) {
  const widths = bold ? HELVETICA_BOLD : HELVETICA;
  let code = ch.charCodeAt(0);
  if (code >= 32 && code <= 126) return widths[code - 32];
  // Letra acentuada: mesma largura da letra base (á -> a, ç -> c).
  code = ch.normalize('NFD').charCodeAt(0);
  if (code >= 32 && code <= 126) return widths[code - 32];
  return 556;
}

export function textWidth(str, size, bold = false) {
  let total = 0;
  for (const ch of str) total += charWidth(ch, bold);
  return (total * size) / 1000;
}

// As fontes padrão usam WinAnsiEncoding (Latin-1 e alguns sinais): o português cabe inteiro.
const REPLACEMENTS = { '–': '-', '—': '-', '“': '"', '”': '"', '‘': "'", '’': "'", '…': '...', '•': '-' };
function toWinAnsi(str) {
  let out = '';
  for (const ch of String(str ?? '')) {
    for (const c of REPLACEMENTS[ch] ?? ch) {
      const code = c.charCodeAt(0);
      out += code < 32 ? ' ' : code <= 255 ? c : '?';
    }
  }
  return out;
}

const escapePdf = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

function wrap(str, size, bold, maxWidth) {
  const lines = [];
  let current = '';
  for (const word of str.split(/\s+/).filter(Boolean)) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && textWidth(candidate, size, bold) > maxWidth) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function text(ops, value, { x, y, size, bold = false, align = 'left', color = [0.12, 0.12, 0.14] }) {
  const s = toWinAnsi(value);
  const w = textWidth(s, size, bold);
  const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  ops.push(
    `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color.join(' ')} rg ${left.toFixed(2)} ${y.toFixed(2)} Td (${escapePdf(s)}) Tj ET`,
  );
}

function assemble(content, title) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    `<< /Title (${escapePdf(toWinAnsi(title))}) /Producer (Bilheteria Serverless) >>`,
  ];
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/** Certificado de participação em PDF (Buffer). */
export function certificatePdf(cert, validationUrl) {
  const W = 842;
  const cx = W / 2;
  const blue = [0.11, 0.3, 0.65];
  const grey = [0.35, 0.35, 0.4];
  const ops = [];

  ops.push('0.97 0.975 1 rg 0 0 842 595 re f');
  ops.push(`${blue.join(' ')} RG 6 w 24 24 794 547 re S`);
  ops.push(`${blue.join(' ')} RG 1 w 38 38 766 519 re S`);

  text(ops, 'CERTIFICADO DE PARTICIPAÇÃO', { x: cx, y: 482, size: 30, bold: true, align: 'center', color: blue });
  text(ops, 'Certificamos que', { x: cx, y: 425, size: 15, align: 'center' });

  const name = toWinAnsi(cert.holderName);
  let nameSize = 28;
  while (nameSize > 14 && textWidth(name, nameSize, true) > 700) nameSize -= 1;
  text(ops, name, { x: cx, y: 386, size: nameSize, bold: true, align: 'center' });

  text(ops, 'participou do evento', { x: cx, y: 346, size: 15, align: 'center' });
  let y = 312;
  for (const line of wrap(toWinAnsi(cert.eventTitle), 20, true, 700).slice(0, 2)) {
    text(ops, line, { x: cx, y, size: 20, bold: true, align: 'center' });
    y -= 26;
  }

  const hours = Number(cert.workloadHours) || 0;
  const workload = hours > 0 ? `, com carga horária de ${hours} ${hours === 1 ? 'hora' : 'horas'}` : '';
  // Um dia: "realizado em 22 de dezembro de 2026"; vários dias: "realizado de 22 ... a 23 ...".
  const period = formatPeriod(cert.eventStartsAt, cert.eventEndsAt);
  const when = period.startsWith('de ') ? period : `em ${period}`;
  text(ops, `realizado ${when}${workload}.`, {
    x: cx,
    y: y - 12,
    size: 14,
    align: 'center',
  });

  ops.push('0.45 0.45 0.5 RG 0.8 w 291 150 m 551 150 l S');
  text(ops, cert.organizerName || 'Organização do evento', { x: cx, y: 133, size: 12, align: 'center' });

  text(ops, `Código de validação: ${cert.code}`, { x: 60, y: 74, size: 10, color: grey });
  text(ops, `Confira a autenticidade em ${validationUrl}`, { x: 60, y: 59, size: 9, color: grey });
  text(ops, `Emitido em ${formatDay(cert.issuedAt)}`, { x: 782, y: 74, size: 10, align: 'right', color: grey });

  return assemble(ops.join('\n'), `Certificado - ${cert.eventTitle}`);
}
