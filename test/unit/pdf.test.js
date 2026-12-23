import { test } from 'node:test';
import assert from 'node:assert/strict';
import { certificatePdf, HELVETICA, HELVETICA_BOLD, textWidth } from '../../services/lib/pdf.js';

const cert = {
  code: 'ABCDEFGHJKMNPQRS',
  holderName: 'Conceição Araújo (Ção)',
  eventTitle: 'Computação em Nuvem: da primeira VM ao deploy contínuo — turma \\ especial',
  eventStartsAt: '2026-12-21T11:00:00Z',
  eventEndsAt: '2026-12-21T21:00:00Z',
  workloadHours: 8,
  organizerName: 'Faculdade',
  issuedAt: '2026-12-22T10:00:00Z',
};

test('tabelas de largura cobrem os caracteres 32 a 126', () => {
  assert.equal(HELVETICA.length, 95);
  assert.equal(HELVETICA_BOLD.length, 95);
  assert.ok(textWidth('Ação', 10) > 0);
});

test('PDF bem formado: cabeçalho, objetos e tabela xref com posições corretas', () => {
  const pdf = certificatePdf(cert, 'https://exemplo.com/#/certificado/ABCDEFGHJKMNPQRS');
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));

  const startxref = Number(/startxref\n(\d+)\n/.exec(text)[1]);
  assert.ok(text.slice(startxref).startsWith('xref\n0 8\n'));
  const entries = text.slice(startxref).split('\n').slice(3, 10);
  entries.forEach((line, i) => {
    const offset = Number(line.slice(0, 10));
    assert.ok(text.slice(offset).startsWith(`${i + 1} 0 obj`), `objeto ${i + 1} fora do lugar`);
  });

  const length = Number(/\/Length (\d+)/.exec(text)[1]);
  const start = text.indexOf('stream\n') + 'stream\n'.length;
  const end = text.indexOf('\nendstream');
  assert.equal(end - start, length);

  // acentos em Latin-1, parênteses e barra escapados
  assert.ok(text.includes('Concei\xE7\xE3o Ara\xFAjo \\(\xC7\xE3o\\)'));
  assert.ok(text.includes('\\\\'));
});
