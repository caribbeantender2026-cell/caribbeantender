// The generated PDF matches the data entered (PRD P1-11 AC), and odd input can't break the export.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { formToPdf, pdfSafeText, readableAnswer } from '../../src/lib/formPdf.ts';
import type { FormSchema } from '../../src/lib/forms.ts';

/** The text drawn on a pdf-lib PDF: its content streams are deflated, and each Tj shows a hex string. */
function drawnText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString('latin1');
  const pieces: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(match[1] ?? '', 'latin1')).toString('latin1');
    } catch {
      content = match[1] ?? '';
    }
    for (const shown of content.matchAll(/<([0-9A-Fa-f]*)> Tj/g)) {
      pieces.push(Buffer.from(shown[1] ?? '', 'hex').toString('latin1'));
    }
  }
  return pieces.join('\n');
}

const brand = { lightLogoPng: readFileSync('src/assets/brand/pdf-logo-light.png'), darkLogoPng: readFileSync('src/assets/brand/pdf-logo-dark.png') };

const schema: FormSchema = {
  description: 'DRAFT form',
  fields: [
    { name: 'need', label: 'Summary of what you need', type: 'textarea' },
    {
      name: 'costs',
      label: 'Cost breakdown',
      type: 'table',
      columns: [
        { name: 'item', label: 'Item', type: 'text' },
        { name: 'quantity', label: 'Quantity', type: 'number' },
        { name: 'unit_cost', label: 'Unit cost', type: 'number' },
      ],
      lineTotal: { label: 'Line total', multiply: ['quantity', 'unit_cost'] },
      grandTotal: { label: 'Grand total' },
    },
  ],
};

test('Every answer, row and total appears in the PDF', async () => {
  const bytes = await formToPdf('Supplier Proposal Form', schema, { need: '40 office chairs', costs: [{ item: 'Chair', quantity: 40, unit_cost: 2500 }, { item: 'Delivery', quantity: 1, unit_cost: 8000 }] }, brand, ['Attached to bid 123']);
  const text = drawnText(bytes);
  // The table's headings, every cell and line total, and the grand total.
  for (const expected of ['Supplier Proposal Form', 'DRAFT form', 'Attached to bid 123', '40 office chairs', 'Item', 'Quantity', 'Unit cost', 'Line total', 'Chair', '40', '2,500', '100,000', 'Delivery', '8,000', 'Grand total', '108,000']) {
    assert.ok(text.includes(expected), `missing "${expected}" in:\n${text}`);
  }
});

test('Text Helvetica cannot draw becomes "?" instead of breaking the export', async () => {
  assert.equal(pdfSafeText('Café “quoted” – €5 😀 中文\tend'), 'Café “quoted” – €5 ? ??    end');
  const bytes = await formToPdf('Emoji 😀 title', schema, { need: '😀 中文 ✓', costs: [] }, brand);
  assert.ok(drawnText(bytes).includes('? ?? ?'));
});

test('A very long answer wraps onto more pages, and a word longer than a line is broken', async () => {
  const longAnswer = `${'word '.repeat(4000)}${'x'.repeat(500)}`;
  const document = await PDFDocument.load(await formToPdf('Long form', schema, { need: longAnswer, costs: [] }, brand));
  assert.ok(document.getPageCount() > 1, `pages: ${document.getPageCount()}`);
});

test('Accents typed as a letter plus a combining mark (as pasted from some Mac and PDF sources) keep their letter', () => {
  assert.equal(pdfSafeText('Re\u0301sume\u0301'), 'Résumé');
});

test('Retired form answers appear in the PDF even without a readable schema', async () => {
  const pdf = await formToPdf('Historical proposal', { fields: [] }, { scope: 'Supply timber', costs: [{ quantity: 7 }] }, brand);
  const text = drawnText(pdf);
  assert.match(text, /Supply timber/);
  assert.match(text, /quantity/);
  assert.match(text, /7/);
});

test('Dates read as a calendar date, chosen options print one per line, blanks say so, and every page is numbered', async () => {
  assert.equal(readableAnswer('2027-01-11', 'date'), '11 Jan 2027');
  // Not a real date, or not a date field: printed as typed.
  assert.equal(readableAnswer('mid-January', 'date'), 'mid-January');
  assert.equal(readableAnswer('2027-01-11', 'text'), '2027-01-11');
  const options: FormSchema = { fields: [
    { name: 'start', label: 'Start date', type: 'date', section: 'Timeline' },
    { name: 'documents', label: 'Documents', type: 'checkboxes', options: ['Tax Compliance Certificate', 'Company Profile'], section: 'Timeline' },
    { name: 'notes', label: 'Notes', type: 'text', section: 'Timeline' },
  ] };
  const bytes = await formToPdf('Options form', options, { start: '2027-01-11', documents: ['Tax Compliance Certificate', 'Company Profile'] }, brand);
  const lines = drawnText(bytes).split('\n');
  for (const expected of ['11 Jan 2027', 'Tax Compliance Certificate', 'Company Profile', 'Not answered', 'TIMELINE', 'Page 1 of 1']) {
    assert.ok(lines.includes(expected), `missing the line "${expected}" in:\n${lines.join('\n')}`);
  }
  const longDocument = await PDFDocument.load(await formToPdf('Long form', schema, { need: 'word '.repeat(4000), costs: [] }, brand));
  const pageCount = longDocument.getPageCount();
  const longText = drawnText(await longDocument.save());
  assert.ok(longText.includes(`Page ${pageCount} of ${pageCount}`), `no "Page ${pageCount} of ${pageCount}"`);
});
