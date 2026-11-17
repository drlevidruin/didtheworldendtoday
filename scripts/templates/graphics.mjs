// The pictures: the favicon, the app icon and the 1200x630 share image. The share image is
// an SVG drawn here and turned into a PNG by resvg with the two TTFs in assets/fonts, so it
// looks the same on any machine: League Gothic for the big type, Newsreader Medium for the
// sentence. It has the question, DOOM SCORE with the number in red, ALMOST., a red rule, the
// first sentence of the day's headline (two lines at most, shrunk until it fits) and the site's
// address. In quiet mode there is no red anywhere. No emoji glyphs: neither font has any.
import path from 'node:path';
import resvg from '@resvg/resvg-js';
import { rowDate } from './copy.mjs';
import { esc, num } from './esc.mjs';
import { HOT, INK, MUTE, PAPER } from './palette.mjs';
import { firstSentence } from '../lib/text.mjs';

const { Resvg } = resvg;

// The family names resvg sees inside the two TTFs (the name tables of the font files).
export const DISPLAY = 'League Gothic';
export const BODY = 'Newsreader';
const BODY_WEIGHT = 500;

export const fontFilesIn = (assetsDir) => [path.join(assetsDir, 'fonts', 'LeagueGothic-Regular.ttf'), path.join(assetsDir, 'fonts', 'Newsreader-Medium.ttf')];

// ---- the icons ---------------------------------------------------------------------------
// The "A" and the period are the outlines of League Gothic Regular (1000 units to the em, y up),
// so the icons need no font. The A is ink and the period is red, on paper.
const GLYPH_A = 'M115 0H10L121 735H253L364 0H259L239 150H135ZM224 264 193 496 190 515H184L181 496L150 264Z';
const GLYPH_PERIOD = 'M26 0V111H131V0Z';
const A_ADVANCE = 374;

export function faviconSvg({ rounded = true } = {}) {
  const s = 44 / 735; // the letters are 44 of the 64 units tall
  const left = (64 - (A_ADVANCE + 131 - 10) * s) / 2 - 10 * s;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
<rect width="64" height="64"${rounded ? ' rx="10"' : ''} fill="${PAPER}"/>
<g transform="translate(${left.toFixed(2)} 54) scale(${s.toFixed(5)} ${(-s).toFixed(5)})">
<path d="${GLYPH_A}" fill="${INK}"/>
<path d="${GLYPH_PERIOD}" transform="translate(${A_ADVANCE} 0)" fill="${HOT}"/>
</g>
</svg>
`;
}

// ---- measuring text -------------------------------------------------------------------
// resvg can tell how wide a string is in the font it is drawn in. A string is measured once at
// 100px in its own family; every other size is that width scaled, so a line can be fitted
// without drawing it again and again. Each text is measured with the font it is drawn in.

const widths = new Map();

function widthAt100(text, family, fontFiles) {
  const key = `${family}\n${(fontFiles || []).join('|')}\n${text}`;
  if (widths.has(key)) return widths.get(key);
  let w = text.length * (family === DISPLAY ? 34 : 47); // a guess for when there are no fonts to ask
  if (fontFiles && fontFiles.length) {
    try {
      const weight = family === BODY ? ` font-weight="${BODY_WEIGHT}"` : '';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8000" height="300" viewBox="0 0 8000 300"><text x="0" y="200" font-family="${family}"${weight} font-size="100">${esc(text)}</text></svg>`;
      const box = new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: family } }).getBBox();
      if (box && Number.isFinite(box.width) && box.width > 0) w = box.width;
    } catch {
      /* keep the guess */
    }
  }
  widths.set(key, w);
  return w;
}

// spacing: letter spacing as a share of the font size
function widthOf(text, size, { family, fontFiles, spacing = 0 }) {
  return (widthAt100(text, family, fontFiles) * size) / 100 + text.length * size * spacing;
}

// Neither font has emoji; anything but letters, numbers, punctuation, currency and math signs and spaces is left out.
function drawable(text) {
  return String(text ?? '')
    .replace(/[^\p{L}\p{N}\p{P}\p{Sc}\p{Sm}\p{Zs}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---- the sentence ---------------------------------------------------------------------
// Sentence case, two lines at most. It starts at 64px and shrinks two pixels at a time until it
// fits on one line or on two balanced ones; below 44px it goes to three lines at 40px instead.
const SENTENCE = { max: 64, min: 44, threeLines: 40, lead: 1.2, capHeight: 0.67 };
const RULE = { y: 378, height: 3, gap: 36 }; // the red rule under ALMOST., and the space before the sentence

export function fitSentence(text, { width = 1072, fontFiles = [] } = {}) {
  const line = drawable(text);
  const font = { family: BODY, fontFiles };
  if (!line) return { size: SENTENCE.max, lines: [] };
  const words = line.split(' ');
  for (let size = SENTENCE.max; size >= SENTENCE.min; size -= 2) {
    if (widthOf(line, size, font) <= width) return { size, lines: [line] };
    let best = null;
    for (let k = 1; k < words.length; k += 1) {
      const a = words.slice(0, k).join(' ');
      const b = words.slice(k).join(' ');
      const wide = Math.max(widthOf(a, size, font), widthOf(b, size, font));
      if (!best || wide < best.wide) best = { wide, lines: [a, b] };
    }
    if (best && best.wide <= width) return { size, lines: best.lines };
  }
  // Three lines at 40px, filled from the top. What would not fit on the third line is left out.
  const size = SENTENCE.threeLines;
  const lines = [];
  let current = '';
  let cut = false;
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (!current || widthOf(next, size, font) <= width) {
      current = next;
    } else if (lines.length < 2) {
      lines.push(current);
      current = word;
    } else {
      cut = true;
      break;
    }
  }
  lines.push(cut ? `${current}…` : current);
  return { size, lines };
}

// ---- the top line ---------------------------------------------------------------------
// The question in the top left and DOOM SCORE with the number in the top right. A past day names its
// date, which makes the question longer, so it shrinks one step at a time until it fits beside the
// score with room to spare. It never runs into it.
const QUESTION = { max: 56, min: 34, spacing: 0.03, gap: 56 };
const SCORE_LABEL = { text: 'DOOM SCORE', size: 44, spacing: 0.03 };

export function questionText(date, live) {
  const day = String(rowDate(date) || '').toUpperCase();
  return live || !day ? 'DID THE WORLD END TODAY?' : `DID THE WORLD END ON ${day}?`;
}

export function fitQuestion(text, { width = 1072, fontFiles = [], score = '' } = {}) {
  const label = widthOf(`${SCORE_LABEL.text} ${score}`, SCORE_LABEL.size, { family: DISPLAY, fontFiles, spacing: SCORE_LABEL.spacing });
  const room = width - label - QUESTION.gap;
  for (let size = QUESTION.max; size >= QUESTION.min; size -= 2) if (widthOf(text, size, { family: DISPLAY, fontFiles, spacing: QUESTION.spacing }) <= room) return size;
  return QUESTION.min;
}

// date, score: the day's own numbers. headline: the day's headline (or the quiet line); the card shows its
// first sentence. live: the day is today, so the card asks about today; a past day asks about its own date.
// quiet: the whole site is in quiet mode, so nothing on the card is red.
// fontFiles: the two TTFs; they measure the text, and without them the fit is a guess.
export function ogSvg({ date, score, host, headline = '', fontFiles = [], live = true, quiet = false }) {
  const s = Math.round(num(score));
  const hot = quiet ? INK : HOT;
  const question = questionText(date, live);
  const qSize = fitQuestion(question, { fontFiles, score: String(s) });
  const fit = fitSentence(firstSentence(headline), { width: 1072, fontFiles });
  const lead = Math.round(fit.size * SENTENCE.lead);
  const top = RULE.y + RULE.height + RULE.gap + Math.round(fit.size * SENTENCE.capHeight); // the first baseline
  const lines = fit.lines
    .map((l, i) => `<text x="64" y="${top + i * lead}" font-family="${BODY}" font-weight="${BODY_WEIGHT}" font-size="${fit.size}" fill="${INK}">${esc(l)}</text>`)
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="${PAPER}"/>
<text x="64" y="104" font-family="${DISPLAY}" font-size="${qSize}" letter-spacing="${(qSize * QUESTION.spacing).toFixed(1)}" fill="${INK}">${esc(question)}</text>
<text x="${1200 - 64}" y="104" text-anchor="end" font-family="${DISPLAY}" font-size="${SCORE_LABEL.size}" letter-spacing="${(SCORE_LABEL.size * SCORE_LABEL.spacing).toFixed(1)}" fill="${INK}">${SCORE_LABEL.text} <tspan fill="${hot}">${s}</tspan></text>
<text x="61" y="360" font-family="${DISPLAY}" font-size="300" fill="${INK}">ALMOST.</text>
<rect x="64" y="${RULE.y}" width="1072" height="${RULE.height}" fill="${hot}"/>
${lines}
<text x="64" y="598" font-family="${BODY}" font-weight="${BODY_WEIGHT}" font-size="26" fill="${MUTE}">${esc(String(host || ''))}</text>
</svg>
`;
}

export function renderPng(svg, { fontFiles = [], width }) {
  const r = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { fontFiles, loadSystemFonts: false, defaultFontFamily: DISPLAY },
  });
  return r.render().asPng();
}
