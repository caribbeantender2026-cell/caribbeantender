/**
 * Renders a filled-in form as a branded PDF at download time, from the saved data, so no PDF is ever stored
 * (PRD P1-11; OPEN_QUESTIONS.md, item 14). Loaded only when someone downloads a form.
 */
import { PDFDocument, StandardFonts, rgb, setCharacterSpacing, type PDFFont, type PDFImage, type PDFPage, type RGB } from 'pdf-lib';
import { displayValue, grandTotal, isShown, lineTotal, showsLineTotal, tableRows, type FormData, type FormField, type FormRow, type FormSchema } from './forms.ts';
import { formatJamaicaDateTime } from './time.ts';

// A4 in PDF points (1/72 inch).
const pageWidth = 595.28;
const pageHeight = 841.89;
const sideMarginPoints = 48;
const contentWidth = pageWidth - 2 * sideMarginPoints;
const columnGapPoints = 24;
const columnWidth = (contentWidth - columnGapPoints) / 2;
// Content stops above the footer's rule.
const footerRulePoints = 50;
const contentBottomPoints = 70;

const fontSizePoints = {
  band: 8.5, title: 26, note: 11, meta: 8.5, description: 9, section: 9, label: 7.5, value: 10,
  tableHeader: 7.5, tableBody: 8.5, total: 9, footer: 7, pageName: 8.5,
};
const lineHeightPoints = { band: 13, title: 30, note: 15, description: 13, label: 10, value: 14, tableHeader: 10, tableBody: 11 };
const spacingPoints = {
  bandHeight: 92, bandLogoHeight: 58, bandTextTop: 42, goldRule: 3, titleTop: 40, metaGap: 4, descriptionGap: 8,
  continuationTop: 40, pageLogoHeight: 20, continuationRuleGap: 10, continuationContentGap: 14,
  sectionGap: 22, sectionNumberWidth: 22, sectionRuleGap: 17, sectionContentGap: 14,
  labelGap: 4, fieldGap: 14, bulletSize: 4, bulletRaise: 2.5, listIndent: 12, tableCellPadding: 6, tableTextRaise: 1,
  tableRowTrim: 2, totalRowHeight: 24, footerText: 16,
};
const letterSpacingPoints = { section: 0.9, footer: 0.8 };
const lineThicknessPoints = { hairline: 0.6, tableRow: 0.5, total: 1.2 };
// A section heading moves to the next page unless its first answers fit under it.
const sectionKeepTogetherPoints = 70;
// A long answer starts on the next page unless its label and three lines fit.
const longAnswerMinimumLines = 3;
// Table columns share the width by these weights; a description gets the most room.
const columnWeights = { text: 1.8, description: 2.6, date: 1.2, number: 1.1, lineTotal: 1.5 };
const winAnsiExtras = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';

/** The site's navy and gold, with the greys of its pages. */
const colours: Record<'navy' | 'gold' | 'ink' | 'muted' | 'hairline' | 'tint' | 'white' | 'bandText', RGB> = {
  navy: rgb(0 / 255, 32 / 255, 79 / 255),
  gold: rgb(217 / 255, 158 / 255, 4 / 255),
  ink: rgb(26 / 255, 34 / 255, 51 / 255),
  muted: rgb(96 / 255, 106 / 255, 124 / 255),
  hairline: rgb(220 / 255, 225 / 255, 233 / 255),
  tint: rgb(245 / 255, 247 / 255, 250 / 255),
  white: rgb(1, 1, 1),
  bandText: rgb(200 / 255, 211 / 255, 228 / 255),
};

/** The logo as PNG bytes (the PDF can't embed WebP): the light one for the navy band, the dark one for later pages. */
export type BrandImages = { lightLogoPng: Uint8Array; darkLogoPng: Uint8Array };

/** Helvetica can only draw WinAnsi characters; anything else (emoji, most non-Latin scripts) becomes "?". */
export function pdfSafeText(text: string): string {
  // NFC first: "e" plus a combining accent becomes the single "é" Helvetica can draw.
  return Array.from(text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, '    '))
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      const isWinAnsi = (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || winAnsiExtras.includes(character);
      return character === '\n' || isWinAnsi ? character : '?';
    })
    .join('');
}

/** Splits text into lines that fit the width, breaking words that are longer than a line. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of pdfSafeText(text).split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      for (const character of word) {
        if (font.widthOfTextAtSize(line + character, size) > width) {
          lines.push(line);
          line = '';
        }
        line += character;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** A plain date answer ("2027-01-11") as "11 Jan 2027"; anything else as it reads on screen. */
export function readableAnswer(value: unknown, type: string): string {
  if (type !== 'date' || typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return displayValue(value);
  const [year = 0, month = 1, day = 1] = value.split('-').map(Number);
  // UTC, so the calendar date never shifts with the reader's time zone.
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)));
}

/** One printed line of an answer; a chosen checkbox option starts with a gold bullet. */
type AnswerLine = { text: string; startsItem: boolean };
/** A table column as printed: its heading, how wide, which side it lines up on, and what each row shows. */
type PrintedColumn = { label: string; weight: number; isNumber: boolean; cellText: (row: FormRow) => string };

/**
 * The form as a branded PDF: a navy letterhead with the logo, numbered sections, short answers two to a row,
 * tables as real tables, and the brand and page number on every page.
 */
export async function formToPdf(title: string, schema: FormSchema, data: FormData, brand: BrandImages, notes: string[] = [], downloadedAt = new Date()): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  document.setTitle(pdfSafeText(title));
  document.setAuthor('Caribbean Tender');
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const serif = await document.embedFont(StandardFonts.TimesRoman);
  const lightLogo = await document.embedPng(brand.lightLogoPng);
  const darkLogo = await document.embedPng(brand.darkLogoPng);
  let page: PDFPage = document.addPage([pageWidth, pageHeight]);
  let cursor = pageHeight;

  const draw = (target: PDFPage, value: string, x: number, y: number, size: number, font: PDFFont, color: RGB, letterSpacing = 0) => {
    if (letterSpacing) target.pushOperators(setCharacterSpacing(letterSpacing));
    target.drawText(pdfSafeText(value), { x, y, size, font, color });
    if (letterSpacing) target.pushOperators(setCharacterSpacing(0));
  };
  const drawRightAligned = (target: PDFPage, value: string, right: number, y: number, size: number, font: PDFFont, color: RGB) =>
    draw(target, value, right - font.widthOfTextAtSize(pdfSafeText(value), size), y, size, font, color);
  const drawRule = (target: PDFPage, y: number, thickness: number, color: RGB) =>
    target.drawLine({ start: { x: sideMarginPoints, y }, end: { x: pageWidth - sideMarginPoints, y }, thickness, color });
  const widthAtHeight = (logo: PDFImage, height: number) => (logo.width / logo.height) * height;

  /** Later pages: the dark logo and the form's name above a hairline. */
  const startContinuationPage = () => {
    page = document.addPage([pageWidth, pageHeight]);
    const top = pageHeight - spacingPoints.continuationTop;
    page.drawImage(darkLogo, { x: sideMarginPoints, y: top - spacingPoints.pageLogoHeight, width: widthAtHeight(darkLogo, spacingPoints.pageLogoHeight), height: spacingPoints.pageLogoHeight });
    // Level with the middle of the logo.
    drawRightAligned(page, title, pageWidth - sideMarginPoints, top - (spacingPoints.pageLogoHeight + fontSizePoints.pageName) / 2, fontSizePoints.pageName, regular, colours.muted);
    const ruleY = top - spacingPoints.pageLogoHeight - spacingPoints.continuationRuleGap;
    drawRule(page, ruleY, lineThicknessPoints.hairline, colours.hairline);
    cursor = ruleY - spacingPoints.continuationContentGap;
  };
  /** Starts a new page when the next block wouldn't fit above the footer. */
  const ensureSpace = (height: number) => {
    if (cursor - height < contentBottomPoints) startContinuationPage();
  };
  /** Draws wrapped lines across the full width from the cursor down, carrying on over pages. */
  const drawLines = (text: string, font: PDFFont, size: number, lineHeight: number, color: RGB) => {
    for (const line of wrap(text, font, size, contentWidth)) {
      ensureSpace(lineHeight);
      draw(page, line, sideMarginPoints, cursor - size, size, font, color);
      cursor -= lineHeight;
    }
  };

  // The letterhead: a navy band with the logo and contact details, then a gold rule, as on the site's footer.
  const bandBottom = pageHeight - spacingPoints.bandHeight;
  page.drawRectangle({ x: 0, y: bandBottom, width: pageWidth, height: spacingPoints.bandHeight, color: colours.navy });
  page.drawImage(lightLogo, {
    x: sideMarginPoints,
    y: bandBottom + (spacingPoints.bandHeight - spacingPoints.bandLogoHeight) / 2,
    width: widthAtHeight(lightLogo, spacingPoints.bandLogoHeight),
    height: spacingPoints.bandLogoHeight,
  });
  for (const [index, line] of ['caribbeantender.com', 'info@caribbeantender.com'].entries()) {
    drawRightAligned(page, line, pageWidth - sideMarginPoints, pageHeight - spacingPoints.bandTextTop - index * lineHeightPoints.band, fontSizePoints.band, regular, colours.bandText);
  }
  page.drawRectangle({ x: 0, y: bandBottom - spacingPoints.goldRule, width: pageWidth, height: spacingPoints.goldRule, color: colours.gold });
  cursor = bandBottom - spacingPoints.goldRule - spacingPoints.titleTop;

  // The title block: the form's name, what it belongs to, when it was downloaded, and the form's own note.
  drawLines(title, serif, fontSizePoints.title, lineHeightPoints.title, colours.navy);
  for (const note of notes) drawLines(note, regular, fontSizePoints.note, lineHeightPoints.note, colours.ink);
  cursor -= spacingPoints.metaGap;
  drawLines(`Downloaded ${formatJamaicaDateTime(downloadedAt)} Jamaica time`, regular, fontSizePoints.meta, lineHeightPoints.description, colours.muted);
  if (schema.description) {
    cursor -= spacingPoints.descriptionGap;
    drawLines(schema.description, regular, fontSizePoints.description, lineHeightPoints.description, colours.muted);
  }

  let sectionNumber = 0;
  /** A numbered section heading in gold and navy over a hairline, kept with the answers under it. */
  const drawSection = (name: string) => {
    ensureSpace(spacingPoints.sectionGap + spacingPoints.sectionRuleGap + spacingPoints.sectionContentGap + sectionKeepTogetherPoints);
    cursor -= spacingPoints.sectionGap;
    sectionNumber += 1;
    const baseline = cursor - fontSizePoints.section;
    draw(page, String(sectionNumber).padStart(2, '0'), sideMarginPoints, baseline, fontSizePoints.section, bold, colours.gold);
    draw(page, name.toUpperCase(), sideMarginPoints + spacingPoints.sectionNumberWidth, baseline, fontSizePoints.section, bold, colours.navy, letterSpacingPoints.section);
    cursor -= spacingPoints.sectionRuleGap;
    drawRule(page, cursor, lineThicknessPoints.hairline, colours.hairline);
    cursor -= spacingPoints.sectionContentGap;
  };

  /** An answer's printed lines at a width: one item per chosen option for checkboxes, "Not answered" when empty. */
  const answerLines = (field: FormField, width: number): { lines: AnswerLine[]; isEmpty: boolean } => {
    const value = data[field.name];
    if (field.type === 'checkboxes' && Array.isArray(value) && value.length > 0) {
      const lines = value.flatMap((option) =>
        wrap(String(option), regular, fontSizePoints.value, width - spacingPoints.listIndent).map((text, index) => ({ text, startsItem: index === 0 })));
      return { lines, isEmpty: false };
    }
    const shown = field.type === 'checkboxes' ? '' : readableAnswer(value, field.type);
    if (!shown) return { lines: [{ text: 'Not answered', startsItem: false }], isEmpty: true };
    return { lines: wrap(shown, regular, fontSizePoints.value, width).map((text) => ({ text, startsItem: false })), isEmpty: false };
  };
  const fieldHeight = (field: FormField, width: number) =>
    wrap(field.label, regular, fontSizePoints.label, width).length * lineHeightPoints.label + spacingPoints.labelGap + answerLines(field, width).lines.length * lineHeightPoints.value;

  /** Draws one answer under its label at x and returns where it ends; a long answer may carry on over pages. */
  const drawField = (field: FormField, x: number, width: number, top: number, canBreakPage: boolean): number => {
    let y = top;
    for (const line of wrap(field.label, regular, fontSizePoints.label, width)) {
      draw(page, line, x, y - fontSizePoints.label, fontSizePoints.label, regular, colours.muted);
      y -= lineHeightPoints.label;
    }
    y -= spacingPoints.labelGap;
    const answer = answerLines(field, width);
    const isList = field.type === 'checkboxes' && !answer.isEmpty;
    for (const line of answer.lines) {
      if (canBreakPage && y - lineHeightPoints.value < contentBottomPoints) {
        startContinuationPage();
        y = cursor;
      }
      if (line.startsItem) {
        page.drawRectangle({ x, y: y - fontSizePoints.value + spacingPoints.bulletRaise, width: spacingPoints.bulletSize, height: spacingPoints.bulletSize, color: colours.gold });
      }
      draw(page, line.text, x + (isList ? spacingPoints.listIndent : 0), y - fontSizePoints.value, fontSizePoints.value, regular, answer.isEmpty ? colours.muted : colours.ink);
      y -= lineHeightPoints.value;
    }
    return y;
  };

  /** A long answer across the full width, starting on a new page unless its first lines fit. */
  const drawFullWidthField = (field: FormField) => {
    const firstLinesHeight = lineHeightPoints.label + spacingPoints.labelGap + longAnswerMinimumLines * lineHeightPoints.value;
    ensureSpace(Math.min(fieldHeight(field, contentWidth), firstLinesHeight));
    cursor = drawField(field, sideMarginPoints, contentWidth, cursor, true) - spacingPoints.fieldGap;
  };

  // Short answers wait here to be drawn two to a row.
  let pendingRow: FormField[] = [];
  const flushRow = () => {
    if (pendingRow.length === 0) return;
    const height = Math.max(...pendingRow.map((field) => fieldHeight(field, columnWidth)));
    ensureSpace(height);
    pendingRow.forEach((field, index) => drawField(field, sideMarginPoints + index * (columnWidth + columnGapPoints), columnWidth, cursor, false));
    cursor -= height + spacingPoints.fieldGap;
    pendingRow = [];
  };

  /** A table answer as a real table: a navy heading row, banded rows, numbers on the right, the total under a gold rule. */
  const drawTable = (field: FormField) => {
    const columns: PrintedColumn[] = (field.columns ?? []).map((column) => ({
      label: column.label,
      weight: column.type === 'text' ? (column.name === 'description' ? columnWeights.description : columnWeights.text) : columnWeights[column.type],
      isNumber: column.type === 'number',
      cellText: (row) => readableAnswer(row[column.name], column.type) || '—',
    }));
    const totalRule = field.lineTotal;
    if (totalRule && showsLineTotal(totalRule)) {
      columns.push({ label: totalRule.label, weight: columnWeights.lineTotal, isNumber: true, cellText: (row) => displayValue(lineTotal(row, totalRule)) });
    }
    const weightSum = columns.reduce((sum, column) => sum + column.weight, 0);
    const widths = columns.map((column) => (column.weight / weightSum) * contentWidth);
    const starts = widths.map((_, index) => sideMarginPoints + widths.slice(0, index).reduce((sum, width) => sum + width, 0));
    const padding = spacingPoints.tableCellPadding;
    const cellX = (index: number, text: string, font: PDFFont, size: number) =>
      columns[index]?.isNumber ? (starts[index] ?? 0) + (widths[index] ?? 0) - padding - font.widthOfTextAtSize(text, size) : (starts[index] ?? 0) + padding;
    const headingLines = columns.map((column, index) => wrap(column.label, bold, fontSizePoints.tableHeader, (widths[index] ?? 0) - 2 * padding));
    const headingHeight = Math.max(...headingLines.map((lines) => lines.length)) * lineHeightPoints.tableHeader + 2 * padding;
    const drawHeadingRow = () => {
      page.drawRectangle({ x: sideMarginPoints, y: cursor - headingHeight, width: contentWidth, height: headingHeight, color: colours.navy });
      headingLines.forEach((lines, index) => lines.forEach((line, lineIndex) => {
        draw(page, line, cellX(index, line, bold, fontSizePoints.tableHeader), cursor - padding - fontSizePoints.tableHeader - lineIndex * lineHeightPoints.tableHeader, fontSizePoints.tableHeader, bold, colours.white);
      }));
      cursor -= headingHeight;
    };

    // A table named like its section ("Pricing schedule") doesn't repeat the name.
    const labelLines = field.label === field.section ? [] : wrap(field.label, regular, fontSizePoints.label, contentWidth);
    const rows = tableRows(data[field.name]);
    ensureSpace(labelLines.length * lineHeightPoints.label + spacingPoints.labelGap + headingHeight + lineHeightPoints.tableBody + 2 * padding);
    for (const line of labelLines) {
      draw(page, line, sideMarginPoints, cursor - fontSizePoints.label, fontSizePoints.label, regular, colours.muted);
      cursor -= lineHeightPoints.label;
    }
    cursor -= spacingPoints.labelGap;
    if (rows.length === 0 || columns.length === 0) {
      draw(page, 'Not answered', sideMarginPoints, cursor - fontSizePoints.value, fontSizePoints.value, regular, colours.muted);
      cursor -= lineHeightPoints.value + spacingPoints.fieldGap;
      return;
    }
    drawHeadingRow();
    rows.forEach((row, rowIndex) => {
      const cells = columns.map((column, index) => wrap(column.cellText(row), regular, fontSizePoints.tableBody, (widths[index] ?? 0) - 2 * padding));
      const rowHeight = Math.max(...cells.map((lines) => lines.length)) * lineHeightPoints.tableBody + 2 * padding - spacingPoints.tableRowTrim;
      if (cursor - rowHeight < contentBottomPoints) {
        startContinuationPage();
        drawHeadingRow();
      }
      // Every other row is tinted, so a wide row is easy to follow across.
      if (rowIndex % 2 === 1) page.drawRectangle({ x: sideMarginPoints, y: cursor - rowHeight, width: contentWidth, height: rowHeight, color: colours.tint });
      cells.forEach((lines, index) => lines.forEach((line, lineIndex) => {
        draw(page, line, cellX(index, line, regular, fontSizePoints.tableBody), cursor - padding - fontSizePoints.tableBody + spacingPoints.tableTextRaise - lineIndex * lineHeightPoints.tableBody, fontSizePoints.tableBody, regular, colours.ink);
      }));
      cursor -= rowHeight;
      drawRule(page, cursor, lineThicknessPoints.tableRow, colours.hairline);
    });
    if (totalRule && field.grandTotal) {
      ensureSpace(spacingPoints.totalRowHeight);
      drawRule(page, cursor, lineThicknessPoints.total, colours.gold);
      // Centred in the total row.
      const baseline = cursor - (spacingPoints.totalRowHeight + fontSizePoints.total) / 2;
      draw(page, field.grandTotal.label, sideMarginPoints + padding, baseline, fontSizePoints.total, bold, colours.navy);
      drawRightAligned(page, displayValue(grandTotal(rows, totalRule)), pageWidth - sideMarginPoints - padding, baseline, fontSizePoints.total, bold, colours.navy);
      cursor -= spacingPoints.totalRowHeight;
    }
    cursor -= spacingPoints.fieldGap;
  };

  for (const [index, field] of schema.fields.entries()) {
    if (!isShown(field, data)) continue;
    if (field.section && field.section !== schema.fields[index - 1]?.section) {
      flushRow();
      drawSection(field.section);
    }
    if (field.type === 'table') {
      flushRow();
      drawTable(field);
    } else if (field.type === 'textarea' || field.type === 'checkboxes') {
      flushRow();
      drawFullWidthField(field);
    } else {
      pendingRow.push(field);
      if (pendingRow.length === 2) flushRow();
    }
  }
  flushRow();

  // Answers the form no longer has a field for (a retired version) are still printed, as saved.
  const knownFields = new Set(schema.fields.map((field) => field.name));
  const otherAnswers = Object.entries(data).filter(([name]) => !knownFields.has(name));
  if (otherAnswers.length > 0) drawSection('Other answers');
  for (const [name, answer] of otherAnswers) {
    const shown = typeof answer === 'object' && answer !== null ? JSON.stringify(answer) : displayValue(answer);
    ensureSpace(lineHeightPoints.label + spacingPoints.labelGap + lineHeightPoints.value);
    drawLines(name, regular, fontSizePoints.label, lineHeightPoints.label, colours.muted);
    cursor -= spacingPoints.labelGap;
    drawLines(shown || 'Not answered', regular, fontSizePoints.value, lineHeightPoints.value, shown ? colours.ink : colours.muted);
    cursor -= spacingPoints.fieldGap;
  }

  // The footer, once the page count is known.
  const pages = document.getPages();
  pages.forEach((target, index) => {
    drawRule(target, footerRulePoints, lineThicknessPoints.hairline, colours.hairline);
    const baseline = footerRulePoints - spacingPoints.footerText;
    const brandName = 'CARIBBEAN TENDER';
    draw(target, brandName, sideMarginPoints, baseline, fontSizePoints.footer, bold, colours.navy, letterSpacingPoints.footer);
    const brandWidth = bold.widthOfTextAtSize(brandName, fontSizePoints.footer) + letterSpacingPoints.footer * (brandName.length - 1);
    draw(target, '  ·  Private Procurement Platform  ·  caribbeantender.com', sideMarginPoints + brandWidth, baseline, fontSizePoints.footer, regular, colours.muted);
    drawRightAligned(target, `Page ${index + 1} of ${pages.length}`, pageWidth - sideMarginPoints, baseline, fontSizePoints.footer, regular, colours.muted);
  });
  return document.save();
}
