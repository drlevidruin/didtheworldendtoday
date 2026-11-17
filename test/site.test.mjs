// The site: what `npm run build` writes into dist/ from data and editions, checked
// against SPEC sections 8, 9 and 10 and the day-by-day design. Everything runs
// offline on data made in a temp folder. The committed data is only read, never written.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import resvg from '@resvg/resvg-js';
import { config } from '../scripts/config.mjs';
import { build, publicCopy } from '../scripts/build.mjs';
import { runUpdate } from '../scripts/update.mjs';
import { createServer, resolveStatic, SUBFOLDER } from '../scripts/serve.mjs';
import * as copy from '../scripts/templates/copy.mjs';
import { almanacRows, headline as headlineRow, headlines as headlineRows, row as dayRow, rows as dayRows } from '../scripts/templates/parts.mjs';
import { CSP } from '../scripts/templates/layout.mjs';
import { feedXml } from '../scripts/templates/feed.mjs';
import { esc, num, url } from '../scripts/templates/esc.mjs';
import { capFirst, firstSentence, joinNames } from '../scripts/lib/text.mjs';
import { headlineLink, isUsPlace, quietCard } from '../scripts/lib/quietcards.mjs';
import { validateEdition } from '../scripts/lib/editions.mjs';
import { createGatekeeper } from '../scripts/lib/pipeline.mjs';
import { BODY, DISPLAY, faviconSvg, fitQuestion, fitSentence, fontFilesIn, ogSvg, questionText, renderPng } from '../scripts/templates/graphics.mjs';
import { HOT, INK, LINE, MUTE, PAPER } from '../scripts/templates/palette.mjs';
import { css, css404 } from '../scripts/templates/css.mjs';
import * as usgs from '../scripts/sources/usgs.mjs';
import * as faa from '../scripts/sources/faa.mjs';
import * as jpl from '../scripts/sources/jpl.mjs';
import { fakeSource, fixture, fixtureJson, newsItem, readJson, REPO, tmpRoot } from './helpers.mjs';

const cfg = config();
// The fixture has a day before the real first edition, so it builds with an earlier floor.
const EARLY = { ...cfg, firstEdition: '2026-11-14' };
const SITE = 'https://didtheworldendtoday.com';
const BUILD_AT = '2026-11-16T22:30:00Z';
const EM = String.fromCharCode(0x2014);
const EN = String.fromCharCode(0x2013);

// ---- data made the way the pipeline makes it -----------------------------------------

const T = {
  flights: ['Flights grounded at Newark after system glitch', 'Southwest flights delayed by a major IT outage', 'Airlines recover after nationwide FAA ground stop'],
  hacks: ['Hackers breach customer database at retailer', 'Data breach exposes millions of customer records', 'Ransomware attack takes city systems offline'],
  internet: ['Cloudflare outage knocks thousands of sites offline', 'Major AWS outage disrupts popular apps', 'Slack is down for users across the US'],
  grid: ['Rolling blackouts hit regional grid as demand spikes', 'Power outage leaves 50,000 customers in the dark', 'Blackout hits city after substation failure'],
  markets: ['Stocks plunge in sudden flash crash', 'Trading halted as Nasdaq selloff deepens', 'Bitcoin crashes below 60,000 in wild swing'],
};
const PUBS = ['Pub A', 'Pub B', 'Pub C'];
const cat3 = (cat, at) => T[cat].map((title, i) => newsItem({ cat, title, source: PUBS[i], url: `https://pub${i}.example/${cat}/${i}`, publishedAt: Date.parse(at) }));
const feed = (items, id = 'google') => fakeSource(id, { count: items.length, items });

async function seedRoot() {
  const root = tmpRoot('dtwet-site-');
  const run = (now, sources) => runUpdate({ root, now, env: {}, sources, config: EARLY });
  await run('2026-11-15T23:00:00Z', [feed(cat3('grid', '2026-11-15T15:00:00Z'))]);
  const at = new Date(BUILD_AT);
  const quake = usgs.parseUsgs(fixtureJson('usgs.json'), { minMag: 6 });
  const stop = faa.parseFaa(fixture('faa-stops.xml'), cfg.faa);
  const rock = jpl.parseCad(fixtureJson('jpl.json'), at, cfg.signals);
  const news = ['flights', 'hacks', 'internet', 'markets'].flatMap((c) => cat3(c, '2026-11-16T20:00:00Z'));
  const pages = [
    { id: 'github', name: 'GitHub', indicator: 'none', description: 'All Systems Operational' },
    { id: 'cloudflare', name: 'Cloudflare', indicator: 'minor', description: 'Minor Service Outage' },
    { id: 'claude', name: 'Claude', indicator: 'minor', description: 'Minor Service Outage' },
  ];
  await run(BUILD_AT, [
    feed(news),
    fakeSource('usgs', { count: 1, vital: { quake: quake.vital }, signals: quake.signals }),
    fakeSource('faa', { count: 2, vital: { faa: faa.faaVital(stop) }, signals: faa.faaSignals(stop, at.getTime()) }),
    fakeSource('jpl', { count: 1, vital: { asteroid: rock.vital }, signals: rock.signals }),
    fakeSource('swpc', { count: 1, vital: { kp: { value: 3.3, time: '2026-11-16T21:00:00.000Z', max24: 4 } } }),
    fakeSource('status', { count: 2, vital: { status: { worst: 'minor', pages, unreachable: 0 } } }),
  ]);
  return root;
}

// Stories no pipeline would let through. The page must still be safe if one ever
// gets into the data by another road.
const HOSTILE = [
  {
    id: 'hostile:1',
    kind: 'news',
    cat: 'internet',
    title: '<img src=x onerror=alert(1)>',
    url: 'javascript:alert(1)',
    source: '<script>alert(2)</script>',
    publishedAt: '2026-11-16T21:00:00.000Z',
    firstSeenAt: '2026-11-16T21:00:00.000Z',
    outlets: 2,
    outletNames: ['<b>x</b>', 'y'],
    score: 40,
  },
  {
    id: 'hostile:2',
    kind: 'news',
    cat: 'hacks',
    title: '" onmouseover="alert(3)" x="',
    url: 'https://example.com/?q="><script>alert(4)</script>',
    source: "O'Reilly & <Sons>",
    publishedAt: '2026-11-16T20:50:00.000Z',
    firstSeenAt: '2026-11-16T20:50:00.000Z',
    outlets: 1,
    outletNames: ["O'Reilly & <Sons>"],
    score: 39,
  },
];

const latestFile = (root) => path.join(root, 'data', 'latest.json');
const dayFile = (root, d) => path.join(root, 'data', 'days', `${d}.json`);
const edit = (file, fn) => {
  const json = readJson(file);
  fn(json);
  fs.writeFileSync(file, JSON.stringify(json));
};

function plant(root) {
  edit(latestFile(root), (l) => l.stories.splice(3, 0, ...HOSTILE));
  edit(dayFile(root, '2026-11-16'), (d) => d.stories.splice(3, 0, ...HOSTILE));
}

function copyRoot(root) {
  const next = tmpRoot('dtwet-site-copy-');
  fs.cpSync(path.join(root, 'data'), path.join(next, 'data'), { recursive: true });
  return next;
}

const root = await seedRoot();
plant(root);
const result = build(root, { siteUrl: SITE, config: EARLY });
const dist = result.dist;
const latest = readJson(latestFile(root));
const read = (rel, base = dist) => fs.readFileSync(path.join(base, rel), 'utf8');
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#96;/g, '`').replace(/&amp;/g, '&');
const attr = (html, name) => {
  const m = html.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? unesc(m[1]) : null;
};

function listDist(base) {
  const map = new Map();
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else map.set(path.relative(base, full).split(path.sep).join('/'), full);
    }
  })(base);
  return map;
}

const TEXT = /\.(html|json|xml|txt|svg|js|webmanifest)$/;
const has = (html, needle) => assert.ok(html.includes(needle), `missing: ${String(needle).slice(0, 90)}`);

function pngSize(file) {
  const b = fs.readFileSync(file);
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file} is a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

// ---- the checks every build must pass (SPEC section 10) ------------------------------
//
// Two kinds of check, kept apart on purpose.
//  - Structure: every page and file exists, JSON and XML parse, every internal link lands on a
//    file, the pictures are the right size, nothing runs inline, and nothing our own templates
//    print says undefined, NaN or [object.
//  - Our words: no long dash, no repository link, no javascript: link, no real name.
// A fixture build holds only text we wrote, so it gets both. A live build holds whatever
// publishers sent, and one odd headline must never block a deploy, so it gets structure only,
// with the publishers' own text taken out of what is scanned (`live` is the list of those
// strings, see thirdPartyStrings). Our own static pages are still held to the words.

// The three web fonts the pages use: League Gothic for the big type, Newsreader 400 and 500 for the rest.
const WEB_FONTS = ['leaguegothic.woff2', 'newsreader-400.woff2', 'newsreader-500.woff2'];
const TOKENS = ['undefined', 'NaN', '[object'];
// Words and hooks of features that were cut. They are ours, so no page may say them.
const CUT_WORDS = ['Doom Bingo', 'Vital signs', 'The receipts', 'Check again', 'Closest call today', 'Your first check'];
const CUT_HOOKS = ['id="bingo"', 'id="vitals"', 'id="receipts"', 'id="lead"', 'id="almanac"', 'id="streak"', 'class="cell', 'class="btns"', 'class="chips"', 'class="chip'];
const OWN_FILES = new Set(['about/index.html', '404.html', 'assets/app.js', 'robots.txt', 'site.webmanifest', 'favicon.svg']);
const xmlEsc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

// Every string a publisher or an instrument sent, in the shapes it takes on a page, in JSON and in the feed.
function thirdPartyStrings(dataRoot) {
  const found = new Set();
  const walk = (value, min) => {
    if (typeof value === 'string') {
      if (value.length >= min) found.add(value);
    } else if (Array.isArray(value)) value.forEach((v) => walk(v, min));
    else if (value && typeof value === 'object') Object.values(value).forEach((v) => walk(v, min));
  };
  const dir = path.join(dataRoot, 'data');
  const files = [path.join(dir, 'latest.json')];
  const days = path.join(dir, 'days');
  if (fs.existsSync(days)) for (const name of fs.readdirSync(days)) files.push(path.join(days, name));
  for (const file of files) {
    let json = null;
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    for (const story of json && Array.isArray(json.stories) ? json.stories : []) {
      if (story && typeof story === 'object') walk([story.title, story.source, story.url, story.outletNames], 3);
    }
    walk(json && json.vital, 8);
  }
  // The editor writes the edition files at run time, so their headline and lines are live text too: the audit checks the page's
  // structure, never a model's words, and a line it wrote can never fail a deploy.
  const editions = path.join(dir, 'editions');
  if (fs.existsSync(editions)) {
    for (const name of fs.readdirSync(editions)) {
      let edition = null;
      try {
        edition = JSON.parse(fs.readFileSync(path.join(editions, name), 'utf8'));
      } catch {
        continue;
      }
      if (!edition || typeof edition !== 'object') continue;
      walk(edition.headline, 3);
      for (const item of Array.isArray(edition.items) ? edition.items : []) {
        if (item && typeof item === 'object') walk([item.line, item.title, item.source, item.url], 3);
      }
    }
  }
  const shapes = new Set();
  for (const text of found) for (const shape of [text, esc(text), xmlEsc(text), xmlEsc(esc(text)), JSON.stringify(text).slice(1, -1), url(text)]) if (shape.length >= 3) shapes.add(shape);
  return [...shapes].sort((a, b) => b.length - a.length);
}

const without = (text, strings) => strings.reduce((rest, one) => (rest.includes(one) ? rest.split(one).join(' ') : rest), text);

function isInternal(ref) {
  return ref.trim() !== '' && !/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(ref);
}

function refsIn(html) {
  const out = [];
  for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) out.push(unesc(m[1]));
  for (const m of html.matchAll(/url\(([^)]+)\)/g)) out.push(m[1].replace(/^["']|["']$/g, ''));
  return out;
}

function auditSite(base, { label = 'site', needDay = true, live = null } = {}) {
  const files = listDist(base);
  const strings = live || [];
  const tokens = live ? TOKENS.filter((t) => !strings.some((one) => one.includes(t))) : TOKENS;
  const ownWords = (rel) => !live || OWN_FILES.has(rel);
  const ours = (text) => (live ? without(text, strings) : text);
  const pages = [...files.keys()].filter((r) => r.endsWith('.html'));
  for (const need of ['index.html', 'about/index.html', 'almanac/index.html', '404.html', 'feed.xml', 'api/today.json', 'og/latest.png', 'robots.txt', 'sitemap.xml', 'favicon.svg', 'apple-touch-icon.png', 'site.webmanifest', 'assets/app.js', ...WEB_FONTS.map((f) => `assets/${f}`)]) {
    assert.ok(files.has(need), `${label}: ${need} exists`);
  }
  assert.ok(!files.has('CNAME') && !files.has('.nojekyll'), `${label}: no CNAME and no .nojekyll`);
  if (needDay) assert.ok(pages.some((p) => p.startsWith('day/')), `${label}: at least one day page`);

  for (const [rel, full] of files) {
    if (rel.endsWith('.png')) {
      const [w, h] = pngSize(full);
      if (rel.startsWith('og/')) assert.deepEqual([w, h], [1200, 630], `${label}: ${rel} is 1200x630`);
      if (rel === 'apple-touch-icon.png') assert.deepEqual([w, h], [180, 180], `${label}: apple-touch-icon is 180x180`);
      continue;
    }
    if (!TEXT.test(rel)) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const t of tokens) assert.ok(!ours(text).includes(t), `${label}: ${rel} contains ${t}`);
    if (ownWords(rel)) {
      for (const d of [EM, EN]) assert.ok(!text.includes(d), `${label}: ${rel} contains a long dash`);
      assert.ok(!/github\.com/i.test(text), `${label}: ${rel} links the repository`);
      assert.ok(!/drlevidruin|levidruin/i.test(text), `${label}: ${rel} names a person`);
    }
    if (rel.endsWith('.json') || rel.endsWith('.webmanifest')) JSON.parse(text);
    if (rel.endsWith('.xml')) assert.equal(XMLValidator.validate(text), true, `${label}: ${rel} is valid XML`);
  }

  const sized = (rel) => fs.statSync(files.get(rel)).size;
  assert.ok(sized('index.html') < 100 * 1000, `${label}: index.html is ${sized('index.html')} bytes`);
  assert.ok(sized('assets/app.js') < 15 * 1000, `${label}: app.js is ${sized('assets/app.js')} bytes`);
  for (const font of WEB_FONTS) assert.ok(sized(`assets/${font}`) < 50 * 1000, `${label}: ${font} is ${sized(`assets/${font}`)} bytes`);
  assert.ok(!files.has('assets/anton.woff2'), `${label}: the old display font is gone`);
  assert.deepEqual([...files.keys()].filter((f) => /\.(?:ttf|otf|woff)$/.test(f)), [], `${label}: no font file but the three woff2 ships`);

  for (const rel of pages) {
    const raw = fs.readFileSync(files.get(rel), 'utf8');
    const html = ours(raw);
    const where = `${label}: ${rel}`;
    assert.ok(raw.startsWith(`<!doctype html>\n<!-- ${copy.COMMENT} -->\n<html lang="en"`) || rel === '404.html', `${where} opens with the comment`);
    if (rel === '404.html') assert.ok(raw.includes(`<!-- ${copy.COMMENT} -->`), `${where} has the comment`);
    assert.ok(raw.includes(`<meta http-equiv="Content-Security-Policy" content="${esc(CSP)}">`), `${where} has the policy`);
    for (const word of CUT_WORDS) assert.ok(!html.includes(word), `${where} still says "${word}"`);
    for (const hook of CUT_HOOKS) assert.ok(!raw.includes(hook), `${where} still has ${hook}`);
    // "chip" is a word a publisher's headline can use, so only a build of text we wrote is held to it
    if (!live) assert.ok(!/\bchips?\b/i.test(raw), `${where} mentions a chip`);
    assert.ok(/<title>[^<]+<\/title>/.test(raw), `${where} has a title`);
    for (const tag of ['og:title', 'og:description', 'og:image', 'og:url']) assert.ok(raw.includes(`property="${tag}"`), `${where} has ${tag}`);
    assert.ok(raw.includes('name="twitter:card" content="summary_large_image"') && raw.includes('name="twitter:image"'), `${where} has the twitter card`);
    assert.ok(raw.includes('<meta name="twitter:site" content="@thelpdrive">'), `${where} names the account on the twitter card`);
    const image = raw.match(/property="og:image" content="([^"]+)"/)[1];
    assert.ok(image.startsWith(`${SITE}/og/`) && image.endsWith('.png'), `${where} points the share image at this site`);
    assert.ok(files.has(image.slice(SITE.length + 1)), `${where}: ${image} exists`);

    // nothing runs inline, nothing loads from elsewhere
    const scripts = [...raw.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
    for (const one of scripts) assert.ok(/\ssrc="[^"]*assets\/app\.js"/.test(one) && !/https?:/.test(one), `${where}: only the one local script`);
    assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(html), `${where} has an inline event handler`);
    assert.ok(!/<[a-z][^>]*\sstyle\s*=/i.test(html), `${where} has an inline style attribute`);
    assert.ok(!/href="\s*javascript:/i.test(raw), `${where} has a javascript: link`);
    if (ownWords(rel)) assert.ok(!/javascript:/i.test(raw), `${where} says javascript:`);
    for (const m of raw.matchAll(/<(?:script|img|iframe|link)\b[^>]*>/gi)) {
      const tag = m[0];
      if (/rel="(?:canonical|alternate)"/.test(tag)) continue;
      const target = tag.match(/\s(?:src|href)="([^"]*)"/);
      if (target) assert.ok(!/^(?:https?:)?\/\//i.test(target[1]), `${where} loads ${target[1]} from elsewhere`);
    }
    for (const m of raw.matchAll(/<a\b[^>]*\shref="(https?:[^"]*)"[^>]*>/g)) {
      if (m[1].startsWith(SITE)) continue;
      assert.ok(/target="_blank"/.test(m[0]) && /rel="noopener"/.test(m[0]), `${where}: ${m[1]} opens in a new tab with noopener`);
    }

    // every relative reference lands on a file, from the root and from a subfolder.
    // Read from `html`, the page without the publishers' words: a headline that says "url(x)" is text, not a reference.
    const pagePath = `/${rel.replace(/index\.html$/, '')}`;
    for (const ref of refsIn(html).filter(isInternal)) {
      assert.ok(!ref.startsWith('/'), `${where}: ${ref} is root-absolute`);
      for (const prefix of ['', SUBFOLDER]) {
        const target = new URL(ref, `http://example.test${prefix}${pagePath}`);
        if (prefix) assert.ok(target.pathname.startsWith(`${prefix}/`), `${where}: ${ref} escapes the subfolder`);
        const hit = resolveStatic(base, target.pathname, { prefix });
        assert.equal(hit.status, 200, `${where}: ${ref} (${prefix || 'root'}) is ${hit.status}`);
        assert.ok(fs.existsSync(hit.file), `${where}: ${ref} is a file`);
      }
    }
  }

  // the sitemap and the feed name pages that exist
  for (const doc of ['sitemap.xml', 'feed.xml']) {
    const text = fs.readFileSync(files.get(doc), 'utf8');
    for (const m of text.matchAll(/<(?:loc|link)>([^<]+)<\/(?:loc|link)>/g)) {
      if (!m[1].startsWith(SITE)) continue;
      const hit = resolveStatic(base, new URL(m[1]).pathname, { prefix: '' });
      assert.equal(hit.status, 200, `${label}: ${doc} lists ${m[1]}`);
    }
  }
  const manifest = JSON.parse(fs.readFileSync(files.get('site.webmanifest'), 'utf8'));
  for (const icon of manifest.icons) assert.ok(files.has(icon.src), `${label}: manifest icon ${icon.src}`);
  return { files, pages };
}

// ---- the build, as a whole ---------------------------------------------------------------

test('the build writes every page and file the spec names, and the pipeline data passes every check', () => {
  assert.equal(result.hasData, true);
  assert.deepEqual(result.days, ['2026-11-16', '2026-11-15']);
  for (const rel of ['day/2026-11-15/index.html', 'day/2026-11-16/index.html', 'og/2026-11-15.png', 'og/2026-11-16.png']) assert.ok(fs.existsSync(path.join(dist, rel)), rel);
  const { pages } = auditSite(dist, { label: 'fixture' });
  assert.deepEqual(pages.sort(), ['404.html', 'about/index.html', 'almanac/index.html', 'day/2026-11-15/index.html', 'day/2026-11-16/index.html', 'index.html']);
});

test('the committed data builds into a sound site too, whatever the world sent', () => {
  const real = tmpRoot('dtwet-real-');
  fs.cpSync(path.join(REPO, 'data'), path.join(real, 'data'), { recursive: true });
  const out = build(real, { siteUrl: SITE });
  assert.equal(out.hasData, true, 'data/latest.json is committed');
  // Live data is whatever publishers sent, so only the structure is audited, never their words.
  auditSite(out.dist, { label: 'committed data', live: thirdPartyStrings(real) });
  const stored = readJson(path.join(REPO, 'data', 'latest.json'));
  assert.ok(stored.score >= 0 && stored.score <= 99);
  assert.ok(read('index.html', out.dist).includes('ALMOST.'));
});

test('an edition the editor wrote can use words we cut from our own pages and the audit still passes: model text never fails a deploy', () => {
  const real = tmpRoot('dtwet-model-');
  fs.cpSync(path.join(REPO, 'data'), path.join(real, 'data'), { recursive: true });
  const day = readJson(path.join(real, 'data', 'latest.json')).etDate;
  const lines = [
    "Doom Bingo is back, and so are The receipts. Check again later, it's fine.",
    'The Nvidia chips went down & up again.',
    'Your first check found nothing. Vital signs look fine.',
  ];
  const edition = {
    date: day,
    by: 'editor',
    writtenAt: `${day}T15:00:00.000Z`,
    headline: 'Check again tomorrow for more of this news. Doom Bingo is not coming back. Still here.',
    items: lines.map((line, i) => ({
      emoji: '\u{1F527}',
      line,
      ids: [`model:${i}`],
      best: i === 0,
      quiet: false,
      cat: 'internet',
      title: `Model title ${i}`,
      url: `https://example.com/model/${i}`,
      source: 'Example',
      outlets: 2,
    })),
  };
  fs.mkdirSync(path.join(real, 'data', 'editions'), { recursive: true });
  fs.writeFileSync(path.join(real, 'data', 'editions', `${day}.json`), JSON.stringify(edition));
  const out = build(real, { siteUrl: SITE });
  const home = read('index.html', out.dist);
  for (const line of lines) assert.ok(home.includes(esc(line)), `the page carries the model's line: ${line}`);
  assert.ok(home.includes('Check again tomorrow for more of this news. Doom Bingo is not coming back. Still here.'), 'and its headline');
  auditSite(out.dist, { label: 'model text', live: thirdPartyStrings(real) });
});

test('a live headline that links github.com, says javascript: or holds a long dash does not fail the audit', () => {
  const r = copyRoot(root);
  const odd = {
    id: 'live:odd',
    kind: 'news',
    cat: 'internet',
    title: `GitHub Actions delayed, javascript:void(0) ${EM} status page says github.com is investigating`,
    url: 'https://github.com/example/status/issues/1',
    source: 'github.com',
    publishedAt: '2026-11-16T21:30:00.000Z',
    firstSeenAt: '2026-11-16T21:30:00.000Z',
    outlets: 3,
    outletNames: ['github.com', 'Pub B', 'Pub C'],
    score: 90,
  };
  edit(latestFile(r), (l) => l.stories.unshift(odd));
  edit(dayFile(r, '2026-11-16'), (d) => d.stories.unshift(odd));
  const out = build(r, { siteUrl: SITE, config: EARLY });
  const home = read('index.html', out.dist);
  assert.ok(home.includes('https://github.com/example/status/issues/1') && home.includes('javascript:void(0)') && home.includes(EM), 'the page really carries the odd headline');
  const strings = thirdPartyStrings(r);
  assert.ok(strings.includes(odd.title) && strings.includes(odd.url), 'its text is what gets left out of the scan');
  // The live audit passes: it checks the structure and our own words, not the headline.
  auditSite(out.dist, { label: 'live', live: strings });
  // The word rules are for a build of text we wrote. Held against this build they do refuse it, which proves the two are kept apart.
  assert.throws(() => auditSite(out.dist, { label: 'words' }), /long dash|repository|javascript/);
});

test('a live headline that says url(x) is text, not a reference, so it cannot block a deploy', () => {
  const r = copyRoot(root);
  const odd = {
    id: 'live:css',
    kind: 'news',
    cat: 'internet',
    title: 'Outage hits video sites as error page shows url(x) and url( ) in the banner',
    url: 'https://example.test/status/css',
    source: 'example.test',
    publishedAt: '2026-11-16T21:30:00.000Z',
    firstSeenAt: '2026-11-16T21:30:00.000Z',
    outlets: 3,
    outletNames: ['example.test', 'Pub B', 'Pub C'],
    score: 90,
  };
  edit(latestFile(r), (l) => l.stories.unshift(odd));
  edit(dayFile(r, '2026-11-16'), (d) => d.stories.unshift(odd));
  const out = build(r, { siteUrl: SITE, config: EARLY });
  const home = read('index.html', out.dist);
  assert.ok(home.includes('url(x)') && home.includes('url( )'), 'the page really carries the headline');
  // The live audit reads the page with the publishers' words taken out, so the headline is not a reference.
  auditSite(out.dist, { label: 'live url(x)', live: thirdPartyStrings(r) });
  // Held against the whole page, the same words would read as a missing file, which is what the live audit must not do.
  assert.throws(() => auditSite(out.dist, { label: 'words' }), /url|is 404|is a file/);
});

test('with no data at all the build still writes a whole site that says ALMOST.', () => {
  const none = tmpRoot('dtwet-none-');
  const out = build(none, { siteUrl: SITE, now: BUILD_AT });
  assert.equal(out.hasData, false);
  auditSite(out.dist, { label: 'no data', needDay: false });
  assert.ok(read('index.html', out.dist).includes('>ALMOST.<'));
});

test('ragged data never prints undefined, NaN or [object]', () => {
  const rag = tmpRoot('dtwet-ragged-');
  fs.mkdirSync(path.join(rag, 'data', 'days'), { recursive: true });
  const ragged = {
    schema: 1,
    etDate: '2026-11-16',
    buildTime: BUILD_AT,
    score: '74',
    fired: ['flights', 'nope'],
    bumps: [{ key: 'x', points: 'lots' }, null],
    headlinesRead: 'many',
    lastSuccessAt: null,
    change: 'up',
    record: { date: 'someday', score: 'high' },
    stories: [
      {},
      { id: 'b', cat: 'zzz', title: null, url: 42, source: undefined, publishedAt: 'garbage', outlets: 'many', score: 'x' },
      { id: 'c', cat: 'flights', title: 'A real one', url: 'https://example.com/c', source: 'Example', publishedAt: '2026-11-16T20:00:00Z', outlets: -3 },
    ],
    vital: { quake: {}, kp: { value: 'high' }, asteroid: { ld: 'close', at: 'soon' }, faa: { groundStops: 'many' }, status: { pages: 'none', worst: 7 }, clock: {} },
    quiet: { quiet: 'yes' },
  };
  fs.writeFileSync(path.join(rag, 'data', 'latest.json'), JSON.stringify(ragged));
  fs.writeFileSync(path.join(rag, 'data', 'days', '2026-11-16.json'), JSON.stringify({ date: '2026-11-16', score: 'abc', stories: [{}, { title: 7 }, 'text', null] }));
  fs.writeFileSync(path.join(rag, 'data', 'days', 'not-a-date.json'), '{}');
  const out = build(rag, { siteUrl: SITE });
  auditSite(out.dist, { label: 'ragged' });
});

test('a very busy day stays under 100 KB: the day page leaves its lowest headlines off, and the data file keeps every story', () => {
  const busy = tmpRoot('dtwet-busy-');
  fs.mkdirSync(path.join(busy, 'data', 'days'), { recursive: true });
  const cats = cfg.categories.map((c) => c.id);
  const stories = Array.from({ length: 200 }, (_, i) => ({
    id: `s${i}`,
    kind: 'news',
    cat: cats[i % cats.length],
    title: `Story number ${i} with a long headline that goes on and on to take up room on the page and then some more`,
    url: `https://news${i}.example.com/${'section/'.repeat(40)}story-${i}?utm_source=${'x'.repeat(200)}`,
    source: `Publisher ${i}`,
    publishedAt: '2026-11-16T20:00:00.000Z',
    firstSeenAt: '2026-11-16T20:00:00.000Z',
    outlets: 3,
    outletNames: ['a', 'b', 'c'],
    score: 200 - i,
  }));
  fs.writeFileSync(path.join(busy, 'data', 'latest.json'), JSON.stringify({ ...latest, stories }));
  fs.writeFileSync(path.join(busy, 'data', 'days', '2026-11-16.json'), JSON.stringify({ date: '2026-11-16', score: latest.score, fired: latest.fired, bumps: [], stories, updatedAt: BUILD_AT }));
  const out = build(busy, { siteUrl: SITE, config: EARLY });
  const home = read('index.html', out.dist);
  assert.ok(Buffer.byteLength(home) < 100 * 1000, `index.html is ${Buffer.byteLength(home)} bytes`);
  assert.equal((home.match(/<li class="row/g) || []).length, cfg.edition.fallbackRows, 'the homepage shows a handful of rows, not the day');
  assert.ok(home.includes(`Plus ${200 - cfg.edition.fallbackRows} more headlines`), 'and says how many it left to the day page');
  const day = read('day/2026-11-16/index.html', out.dist);
  assert.ok(Buffer.byteLength(day) < 100 * 1000, `the day page is ${Buffer.byteLength(day)} bytes`);
  const shown = (day.match(/<li class="hd/g) || []).length;
  assert.ok(shown >= 30 && shown < 200, `${shown} headlines shown`);
  assert.ok(day.includes('Story number 0 '), 'the top story stays');
  assert.equal(readJson(path.join(out.dist, 'api', 'today.json')).stories.length, 200, 'the data file keeps every story');
  const small = build(busy, { siteUrl: SITE, config: EARLY, pageBudget: 50 * 1000 });
  assert.ok(fs.statSync(path.join(small.dist, 'day', '2026-11-16', 'index.html')).size <= 50 * 1000, 'a smaller budget trims the day page further');
  assert.ok(fs.statSync(path.join(small.dist, 'index.html')).size <= 50 * 1000, 'and the homepage stays inside it');
});


// ---- the editions these tests write ---------------------------------------------------------
//
// The seeded site has no editions, so every day shows its plain headlines. The edition
// site is the same data with two hand-written editions next to it, one per day.

const gk = createGatekeeper(EARLY);
const stored15 = readJson(dayFile(root, '2026-11-15'));
const stored16 = readJson(dayFile(root, '2026-11-16'));
const storyOf = (day, start) => {
  const hit = day.stories.find((s) => s.title.startsWith(start));
  assert.ok(hit, `fixture story "${start}"`);
  return hit;
};
const itemOf = (s, emoji, line, over = {}) => ({ emoji, line, ids: [s.id], quiet: false, cat: s.cat, title: s.title, url: s.url, source: s.source, outlets: s.outlets, ...over });

const AIRLINES = storyOf(stored16, 'Airlines recover');
const AWS = storyOf(stored16, 'Major AWS outage');
const BREACH = storyOf(stored16, 'Data breach exposes');
const NASDAQ = storyOf(stored16, 'Trading halted');
const ROCK = storyOf(stored16, 'Asteroid 2026 WA');
const QUAKE = storyOf(stored16, 'M 6.6');
const SUBSTATION = storyOf(stored15, 'Blackout hits city');
const FIFTY = storyOf(stored15, 'Power outage leaves');
const ROLLING = storyOf(stored15, 'Rolling blackouts');

const ED16 = {
  date: '2026-11-16',
  by: 'hand',
  writtenAt: '2026-11-17T09:16:00.000Z',
  headline: 'A nationwide ground stop kept planes on the tarmac for hours. A big AWS outage knocked your favorite apps offline. Still here.',
  items: [
    itemOf(AIRLINES, '✈️', 'Airlines are digging out after a nationwide ground stop. Your bag is probably fine.'),
    itemOf(AWS, '🖥️', 'A big AWS outage knocked a bunch of your favorite apps offline for a while.'),
    itemOf(BREACH, '🔓', 'A retailer lost millions of customer records. Good day to change a password.'),
    itemOf(NASDAQ, '📉', 'Trading got halted as the Nasdaq slid. It usually comes back.'),
    itemOf(ROCK, '☄️', "An asteroid the size of a bus passed us at a third of the moon's distance. It kept going."),
    itemOf(QUAKE, '🌋', 'A magnitude 6.6 quake hit near Tual, Indonesia.'),
  ],
};
const ED15 = {
  date: '2026-11-15',
  by: 'hand',
  writtenAt: '2026-11-16T04:00:00.000Z',
  headline: 'A substation failure left a whole city in the dark for a while. Fifty thousand customers sat without power until it came back. Still here.',
  items: [
    itemOf(SUBSTATION, '⚡', 'A substation failed and a whole city lost power for a while.'),
    itemOf(FIFTY, '🔌', 'Fifty thousand customers sat in the dark. The lights came back.'),
    itemOf(ROLLING, '🌡️', 'Demand spiked and the regional grid rolled some blackouts. Nobody panicked.'),
  ],
};
const EDITIONS = { '2026-11-15': ED15, '2026-11-16': ED16 };

function writeEditions(r, editions = EDITIONS) {
  fs.mkdirSync(path.join(r, 'data', 'editions'), { recursive: true });
  for (const [date, raw] of Object.entries(editions)) fs.writeFileSync(path.join(r, 'data', 'editions', `${date}.json`), typeof raw === 'string' ? raw : JSON.stringify(raw));
}
const buildAt = (r, config = EARLY) => build(r, { siteUrl: SITE, config });
// A copy of the seeded site with these editions beside its days, built.
function withEditions(editions = EDITIONS, tweak = null) {
  const r = copyRoot(root);
  writeEditions(r, editions);
  if (tweak) tweak(r);
  return { root: r, ...buildAt(r) };
}

const edRoot = copyRoot(root);
writeEditions(edRoot);
const edDist = buildAt(edRoot).dist;

// ---- reading a page the way a person does --------------------------------------------------------

const heroOf = (html) => html.slice(html.indexOf('<section class="hero"'), html.indexOf('</section>', html.indexOf('<section class="hero"')) + '</section>'.length);
// The day blocks of a homepage, top to bottom.
const blocksOf = (html) => html.split('<section class="day"').slice(1).map((c) => `<section class="day"${c.slice(0, c.indexOf('</section>') + '</section>'.length)}`);
const rowsOf = (html) => html.split('<li class="row').slice(1).map((c) => `<li class="row${c.slice(0, c.indexOf('</li>') + '</li>'.length)}`);
const headsOf = (html) => html.split('<li class="hd').slice(1).map((c) => `<li class="hd${c.slice(0, c.indexOf('</li>') + '</li>'.length)}`);
function rowFacts(html) {
  const get = (re) => {
    const m = html.match(re);
    return m ? unesc(m[1]) : null;
  };
  return {
    best: /^<li class="row[^"]*\bbest\b/.test(html),
    quiet: /^<li class="row[^"]*\bquiet\b/.test(html),
    tag: get(/<p class="tag">([^<]*)<\/p>/),
    rank: get(/<span class="rn" aria-hidden="true">([^<]*)<\/span>/),
    text: get(/<span class="txt">([^<]*)<\/span>/),
    // the source line: the news site, how many news sites told it when more than one did, and "Read it"
    src: get(/<span class="src">([^<]*)<\/span>/),
    href: get(/<a class="card" href="([^"]*)"/),
    cap: get(/<span class="cap">([\s\S]*?)<\/span>/),
    help: get(/<a class="help" href="([^"]*)"/),
    helpText: get(/<a class="help"[^>]*>([^<]*)<\/a>/),
  };
}
const factsIn = (html) => rowsOf(html).map(rowFacts);
// every caption on a page: a row's is inside its card, a headline's is a line of its own under it
const capsIn = (html) => [...html.matchAll(/<(?:p|span) class="cap">([^<]*)/g)].map((m) => m[1]);
const headlineOf = (html) => unesc((heroOf(html).match(/<p class="deck">([^<]*)<\/p>/) || [])[1] || '');
const lineCount = (html) => (html.match(/<li class="row/g) || []).length;
const wordOf = (n) => (n === 1 ? 'headline' : 'headlines');

test('the editions this file writes pass the same check the build and the editor use, so no test below passes by falling back', () => {
  for (const raw of [ED15, ED16]) {
    const byId = new Map([...stored15.stories, ...stored16.stories].map((s) => [s.id, s]));
    const checked = validateEdition(raw, { date: raw.date, byId, excluder: gk.excluder });
    assert.equal(checked.ok, true, `${raw.date}: ${checked.reason}`);
    assert.deepEqual(checked.dropped, [], `${raw.date} drops nothing`);
    assert.equal(checked.edition.items.length, raw.items.length);
  }
  assert.ok(ED16.headline.length <= cfg.edition.headlineMax && ED16.headline.endsWith('Still here.'));
  assert.equal(ED16.items.length, cfg.edition.maxItems, 'the closest call and five more');
  // The two builds really differ: one reads the editions, one reads the plain headlines.
  assert.equal(headlineOf(read('index.html', edDist)), ED16.headline);
  assert.equal(headlineOf(read('index.html')), copy.subline(latest.score));
});

// ---- the homepage ------------------------------------------------------------------------------------

test('the first screen reads top to bottom: the question, the date, ALMOST., the headline, the Doom Score, the line over the rows, the first row and its source', () => {
  for (const [label, base, head] of [
    ['editions', edDist, ED16.headline],
    ['plain headlines', dist, copy.subline(latest.score)],
  ]) {
    const home = read('index.html', base);
    const marks = ['<main', 'class="hero"', 'class="q"', 'class="when"', 'data-act="check"', 'id="verdict"', 'class="deck"', 'class="doom"', 'class="meter"', 'class="scale"', 'id="today"', 'class="sec"', '<li class="row best"', 'class="src"', 'data-act="share"', 'class="end"', '<footer>'].map((m) => home.indexOf(m));
    assert.ok(marks.every((n) => n > 0), `${label}: ${marks}`);
    assert.deepEqual(marks, [...marks].sort((a, b) => a - b), `${label}: in this order`);
    const hero = heroOf(home);
    has(hero, '<h1 class="q">Did the world end today?</h1>');
    has(hero, '<p class="when">Mon, Nov 16 · Updated 5:30 PM ET</p>');
    assert.ok(!/ago|checked/.test(hero.match(/<p class="when">[^<]*<\/p>/)[0]), `${label}: no ticking relative time`);
    has(hero, '<button class="vbox" type="button" data-act="check"><span class="verdict" id="verdict">ALMOST.</span><span class="check" id="check" aria-hidden="true"></span></button>');
    has(hero, `<p class="deck">${esc(head)}</p>`);
    assert.ok(hero.indexOf('id="verdict"') < hero.indexOf('class="deck"'), `${label}: the headline is under ALMOST.`);
    const doom = hero.match(/<p class="doom">[\s\S]*?<\/p>/)[0];
    assert.equal(doom, `<p class="doom">Doom Score <b class="n">${latest.score}</b> of 99</p>`, `${label}: the score line`);
    assert.ok(!/[↑↓→]/.test(doom), `${label}: no arrow in the Doom line`);
    assert.ok(hero.includes(`<progress class="meter" max="99" value="${latest.score}"`), `${label}: the meter`);
    has(hero, '<p class="scale">0 is a quiet day. 99 is the end.</p>');
    assert.ok(hero.indexOf('class="doom"') < hero.indexOf('class="meter"') && hero.indexOf('class="meter"') < hero.indexOf('class="scale"'), `${label}: the meter and the scale sit under the score`);
    assert.ok(!hero.includes(copy.TAGLINE), `${label}: the tagline is for the footer`);
    // the old first screen is gone: no URL-and-handle line, no big button, no share button, no pulsing dot
    for (const gone of ['class="mast"', 'class="go"', 'class="sh"', 'class="hl ', 'class="upd"', 'didtheworldendtoday.com', '@thelpdrive', 'Share', 'See what almost got us']) assert.ok(!hero.includes(gone), `${label}: the hero has no ${gone}`);
    assert.equal((hero.match(/<button\b/g) || []).length, 1, `${label}: ALMOST. is the one button in the hero`);
    assert.equal((home.match(/id="today"/g) || []).length, 1, `${label}: today's block is there once`);
    // the share button comes once, after today's rows, and nothing else on the page says share
    assert.equal((home.match(/data-act="share"/g) || []).length, 1, `${label}: one share button`);
    assert.equal((blocksOf(home)[0].match(/<button\b/g) || []).length, 1, `${label}: and it is in today's block`);
    // the footer closes it
    assert.ok(home.indexOf('<p class="tagline">') > home.indexOf('<footer>'), `${label}: the tagline is in the footer`);
    for (const line of copy.FOOTER_LINES) assert.ok(home.includes(line), `${label}: ${line}`);
    // the words themselves, not only whatever the constant says
    for (const line of ['Checked every 15 minutes by a robot with low standards.', 'Headlines belong to their publishers. The jokes are ours.', 'Satire. Not financial, medical, or end-of-the-world advice.']) has(home, `<p>${line}</p>`);
    has(home, '<a href="https://x.com/thelpdrive" target="_blank" rel="noopener">@thelpdrive</a>');
    for (const link of ['href="./about/">About</a>', 'href="./feed.xml">RSS</a>']) has(home, link);
  }
  // one control is filled: the ink share button. Nothing is filled with the red.
  const sheet = read('index.html', edDist).match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(sheet, /\.btn\{[^}]*background:var\(--ink\)/, 'the share button is ink');
  assert.ok(!/\.btn\{[^}]*var\(--hot\)/.test(sheet), 'and it is not red');
});

test('today and yesterday are day blocks: today has the line over its rows and the one share button, yesterday has a label, its headline and its score', () => {
  for (const [label, base, ranked] of [['editions', edDist, true], ['plain headlines', dist, false]]) {
    const home = read('index.html', base);
    const [today, yesterday, ...more] = blocksOf(home);
    assert.equal(more.length, 0, `${label}: two days, two blocks`);
    // today
    assert.match(today, /^<section class="day" id="today" data-share-text=/);
    has(today, `<h2 class="sec">${ranked ? 'TODAY’S NEAR MISSES, WORST FIRST' : 'TODAY’S TOP STORIES'}</h2>`);
    assert.ok(today.indexOf('class="sec"') < today.indexOf('class="rows"'), `${label}: the line sits above the rows`);
    assert.ok(!today.includes('class="dl"') && !today.includes('class="dh"') && !today.includes('class="ds"'), `${label}: today's label, headline and score are already in the hero`);
    assert.ok(!today.includes('Ranked from') && !home.includes('class="rank"'), `${label}: no separate note about the order`);
    has(today, '<button class="btn" type="button" data-act="share">Share today</button>');
    assert.ok(today.indexOf('class="rows"') < today.indexOf('data-act="share"'), `${label}: the share button comes right after the rows`);
    // yesterday: a label, a headline, a score, the rows, and no share button of its own
    assert.match(yesterday, /^<section class="day">/);
    has(yesterday, '<h2 class="dl">YESTERDAY &middot; SUNDAY, NOV 15</h2>');
    has(yesterday, '<p class="ds">Doom Score 11 of 99</p>');
    assert.ok(yesterday.indexOf('class="dl"') < yesterday.indexOf('class="dh"') && yesterday.indexOf('class="dh"') < yesterday.indexOf('class="ds"') && yesterday.indexOf('class="ds"') < yesterday.indexOf('class="rows"'), `${label}: label, headline, score, rows`);
    assert.ok(!yesterday.includes('id="today"') && !yesterday.includes('class="sec"') && !yesterday.includes('data-act="share"'), `${label}: only today's block has the line over its rows and the share button`);
    // the first row of a block is the closest call, and only the first
    for (const block of [today, yesterday]) {
      const facts = rowsOf(block).map(rowFacts);
      assert.ok(facts.length >= 2, `${label}: ${facts.length} rows`);
      assert.deepEqual(facts.map((f) => f.best), facts.map((_, i) => i === 0), `${label}: only the first row is best`);
      assert.deepEqual(facts.map((f) => f.tag).filter(Boolean), ['CLOSEST CALL'], `${label}: one tag`);
      assert.equal(facts[0].tag, 'CLOSEST CALL');
      assert.deepEqual(facts.map((f) => f.rank), facts.map((_, i) => String(i + 1)), `${label}: the rank is the place in the list, 1 first`);
    }
  }
});

test('an edition is what its day says: the headline, the lines in order, no emoji drawn, and one link to the story behind each', () => {
  const home = read('index.html', edDist);
  const [today, yesterday] = blocksOf(home);
  assert.ok(!yesterday.includes(`<p class="dh">${esc(ED16.headline)}</p>`), "today's headline is the hero's, not repeated");
  has(yesterday, `<p class="dh">${esc(ED15.headline)}</p>`);
  for (const [block, ed] of [[today, ED16], [yesterday, ED15]]) {
    const facts = rowsOf(block).map(rowFacts);
    assert.deepEqual(facts.map((f) => f.text), ed.items.map((i) => i.line), `${ed.date}: every line, in the order the edition gave`);
    // the emoji stay in the data and the share text; a row draws none
    assert.ok(!/\p{Extended_Pictographic}/u.test(rowsOf(block).join('')), `${ed.date}: no emoji is drawn in a row`);
    assert.ok(!block.includes('class="em"'), `${ed.date}: and no place for one`);
    facts.forEach((f, i) => {
      assert.equal(f.href, ed.items[i].url, `${ed.date} row ${i}: its own story`);
      // "NASA/JPL · Read it", or "WSB-TV · 2 news sites · Read it": the news site, how many carried it, and what the row does
      assert.equal(f.src, copy.headlineMeta(ed.items[i].outlets, ed.items[i].source, true), `${ed.date} row ${i}: the source line`);
      assert.ok(f.src.endsWith(' · Read it'), `${ed.date} row ${i}: what the row says it does`);
    });
    for (const m of block.matchAll(/<a class="card" ([^>]*)>/g)) assert.match(m[1], /target="_blank" rel="noopener"/);
  }
  has(today, esc(ED16.items.map((i) => i.emoji).join('')));
  // the lines are ours: no joke is added, no headline is swapped in
  assert.ok(!today.includes(esc(AIRLINES.title)), "the edition's line stands in for the publisher's headline");
  // "Plus N more": the day's stories minus the rows shown, and nothing at all when that is zero
  const more = stored16.stories.length - ED16.items.length;
  assert.ok(more > 0);
  has(today, `<a class="plus" href="./day/2026-11-16/">Plus ${more} more ${wordOf(more)} we read so you don&#39;t have to →</a>`);
  assert.equal(stored15.stories.length, ED15.items.length, 'yesterday: three stories, three lines');
  assert.ok(!yesterday.includes('class="plus"'), 'nothing left to read, so no link');
});

test('a day with no edition shows its plain headlines: up to five, two a category at most, each as its publisher wrote it', () => {
  const home = read('index.html');
  const [today, yesterday] = blocksOf(home);
  const facts = rowsOf(today).map(rowFacts);
  assert.equal(facts.length, cfg.edition.fallbackRows, 'five rows');
  const catOf = new Map(stored16.stories.map((s) => [s.title, s.cat]));
  const storyOfTitle = new Map(stored16.stories.map((s) => [s.title, s]));
  const per = new Map();
  for (const f of facts) {
    assert.ok(catOf.has(f.text), `"${f.text}" is one of the day's own headlines`);
    per.set(catOf.get(f.text), (per.get(catOf.get(f.text)) || 0) + 1);
    const story = storyOfTitle.get(f.text);
    assert.equal(f.src, copy.headlineMeta(story.outlets, story.source, Boolean(url(story.url))), `"${f.text}": the source line`);
  }
  assert.ok([...per.values()].every((n) => n <= cfg.edition.fallbackPerCategory), `no category twice over: ${[...per]}`);
  assert.ok(!/\p{Extended_Pictographic}/u.test(rowsOf(today).join('')), 'no emoji is drawn in a row');
  assert.equal(facts[0].tag, 'CLOSEST CALL');
  assert.deepEqual(factsIn(yesterday).map((f) => f.text), ['Blackout hits city after substation failure', 'Power outage leaves 50,000 customers in the dark'], 'two grid stories at most, in the usual order');
  has(yesterday, '<a class="plus" href="./day/2026-11-15/">Plus 1 more headline we read so you don&#39;t have to →</a>');
  assert.ok(home.includes(`<p class="dh">${copy.subline(11)}</p>`), "yesterday's headline is the ladder line for its score");
  // no joke anywhere: the only caption on the page is the plain line of a quiet story
  const captions = capsIn(home);
  assert.ok(captions.length >= 1 && captions.every((c) => c.startsWith('No jokes on this one.')), `captions: ${captions}`);
});

test('an edition that breaks a rule is not used: its day shows plain headlines and the other days are untouched', () => {
  const homeOf = (editions) => withEditions(editions).dist;
  const bad = (change) => ({ ...ED16, ...change });
  const plainRows = factsIn(blocksOf(read('index.html'))[0]).map((f) => f.text);
  const two = 'A nationwide ground stop kept planes on the tarmac for hours. A big AWS outage knocked your favorite apps offline.';
  const cases = {
    'no "Still here." at the end': bad({ headline: two }),
    'a headline with a dash in it': bad({ headline: `A nationwide ground stop kept planes on the tarmac ${EM} for hours. A big AWS outage knocked apps offline. Still here.` }),
    'a headline with an exclamation mark': bad({ headline: 'A nationwide ground stop kept planes on the tarmac for hours. A big AWS outage knocked apps offline! Still here.' }),
    'a headline that is too long': bad({ headline: `${'Everything is fine and nothing is wrong at all today. '.repeat(4)}Still here.` }),
    'a headline that is one sentence and "Still here."': bad({ headline: 'A nationwide ground stop kept planes on the tarmac for hours today. Still here.' }),
    'a first sentence of three words': bad({ headline: 'Planes stopped today. A big AWS outage knocked your favorite apps offline for a while. Still here.' }),
    'only two usable lines': bad({ items: ED16.items.slice(0, 2) }),
    'the wrong date': bad({ date: '2026-11-17' }),
    'no items': bad({ items: 'six' }),
    'every link bad': bad({ items: ED16.items.map((i) => ({ ...i, url: 'javascript:alert(1)' })) }),
    'lines with a semicolon': bad({ items: ED16.items.map((i) => ({ ...i, line: `${i.line.replace('.', ';')}` })) }),
  };
  for (const [name, raw] of Object.entries(cases)) {
    const dist16 = homeOf({ ...EDITIONS, '2026-11-16': raw });
    const home = read('index.html', dist16);
    assert.equal(headlineOf(home), copy.subline(latest.score), `${name}: the ladder line stands in`);
    assert.deepEqual(factsIn(blocksOf(home)[0]).map((f) => f.text), plainRows, `${name}: the plain headlines stand in`);
    has(blocksOf(home)[1], `<p class="dh">${esc(ED15.headline)}</p>`);
    assert.ok(!home.includes(ED16.items[0].line), `${name}: none of the lines`);
  }
  assert.ok(two.length <= cfg.edition.headlineMax, 'the first case fails for its missing ending, not for its length');
  // a file that is not JSON at all counts as no edition
  const junk = withEditions({ ...EDITIONS, '2026-11-16': '{"headline": "Oops. Still here.", ' });
  assert.equal(headlineOf(read('index.html', junk.dist)), copy.subline(latest.score));
  auditSite(junk.dist, { label: 'broken edition file' });
});

test('one bad line is dropped and the rest stay: the closest call is then the first line that is left', () => {
  const bad = { ...ED16, items: ED16.items.map((i, n) => (n === 0 ? { ...i, line: 'Airlines are back! Mostly.' } : i)) };
  const { dist: out } = withEditions({ ...EDITIONS, '2026-11-16': bad });
  const home = read('index.html', out);
  assert.equal(headlineOf(home), ED16.headline, 'the edition still stands');
  const facts = factsIn(blocksOf(home)[0]);
  assert.deepEqual(facts.map((f) => f.text), ED16.items.slice(1).map((i) => i.line));
  assert.equal(facts[0].tag, 'CLOSEST CALL');
  assert.deepEqual(facts.map((f) => f.best), [true, false, false, false, false]);
  has(blocksOf(home)[0], `Plus ${stored16.stories.length - 5} more headlines`);
});

// ---- a story is told once -----------------------------------------------------------------------------
//
// A story can sit in two days' files, because the pipeline keeps the last three days in view.
// Once an earlier day's edition has told it, no later edition and no later plain headline tells it again.

const SHARED = { id: 'shared:1', kind: 'news', cat: 'internet', title: 'Slack outage drags on past midnight for thousands of users', url: 'https://pub0.example/shared/1', source: 'Pub A', publishedAt: '2026-11-15T23:30:00.000Z', firstSeenAt: '2026-11-15T23:30:00.000Z', outlets: 3, outletNames: PUBS, score: 50 };
const SHARED_15 = 'Slack went down late Sunday and was still wobbling at midnight.';
const SHARED_16 = 'Slack was still down on Monday morning.';
const ED15_SHARED = { ...ED15, items: [...ED15.items, itemOf(SHARED, '💬', SHARED_15)] };
const ED16_SHARED = { ...ED16, items: [ED16.items[0], itemOf(SHARED, '💬', SHARED_16), ...ED16.items.slice(1)] };

function sharedSite(editions) {
  const r = copyRoot(root);
  edit(dayFile(r, '2026-11-15'), (d) => d.stories.unshift(SHARED));
  edit(dayFile(r, '2026-11-16'), (d) => d.stories.unshift(SHARED));
  edit(latestFile(r), (l) => l.stories.unshift(SHARED));
  writeEditions(r, editions);
  return buildAt(r).dist;
}

test('a story told by an earlier day\'s edition is left out of every later edition and every later plain headline list', () => {
  // The 15th tells the story, the 16th tries to: its line is dropped and the other six stand.
  const both = sharedSite({ '2026-11-15': ED15_SHARED, '2026-11-16': ED16_SHARED });
  const home = read('index.html', both);
  const [today, yesterday] = blocksOf(home);
  assert.deepEqual(factsIn(yesterday).map((f) => f.text), [...ED15.items.map((i) => i.line), SHARED_15], 'the 15th tells it');
  assert.deepEqual(factsIn(today).map((f) => f.text), ED16.items.map((i) => i.line), 'the 16th does not');
  assert.equal(headlineOf(home), ED16.headline, 'and its edition still stands');
  assert.ok(!home.includes(SHARED_16));
  const day16 = read('day/2026-11-16/index.html', both);
  assert.ok(!rowsOf(day16).some((r) => r.includes(SHARED_16)), 'not in the day page rows either');
  assert.ok(headsOf(day16).some((h) => h.includes(esc(SHARED.title))), 'but "every headline we read that day" still lists it');

  // The 15th tells it and the 16th has no edition: the plain headlines skip it, though it is the day's biggest story.
  const plain16 = sharedSite({ '2026-11-15': ED15_SHARED });
  const plain = factsIn(blocksOf(read('index.html', plain16))[0]).map((f) => f.text);
  assert.ok(plain.length === cfg.edition.fallbackRows && !plain.includes(SHARED.title), `plain headlines: ${plain}`);
  assert.ok(headsOf(read('day/2026-11-16/index.html', plain16)).some((h) => h.includes(esc(SHARED.title))), 'still on the day page list');

  // An earlier day with no usable edition told nothing, so the story is still free the next day.
  const free = sharedSite({ '2026-11-15': { ...ED15_SHARED, headline: 'The grid blinked three times.' } });
  const first = factsIn(blocksOf(read('index.html', free))[0])[0];
  assert.equal(first.text, SHARED.title, 'its own score makes it the first plain headline');
});

test('a day shows a story once: a second line about an id an earlier line took is dropped', () => {
  const twice = { ...ED16, items: [ED16.items[0], itemOf(AIRLINES, '🧳', 'Same story, second line.'), ...ED16.items.slice(1)] };
  const { dist: out } = withEditions({ ...EDITIONS, '2026-11-16': twice });
  const facts = factsIn(blocksOf(read('index.html', out))[0]);
  assert.deepEqual(facts.map((f) => f.text), ED16.items.map((i) => i.line));
});

// ---- the words that went with the cut features -----------------------------------------------------------

test('no page says chip, Doom Bingo, Vital signs, The receipts or Check again, and none has the markup that went with them', () => {
  const pages = (base) => [...listDist(base).keys()].filter((r) => r.endsWith('.html'));
  for (const [label, base] of [['plain headlines', dist], ['editions', edDist]]) {
    assert.ok(pages(base).length >= 6, label);
    for (const rel of pages(base)) {
      const raw = read(rel, base);
      for (const word of ['Doom Bingo', 'Vital signs', 'The receipts', 'Check again', 'Closest call today']) assert.ok(!raw.includes(word), `${label} ${rel}: ${word}`);
      assert.ok(!/\bchips?\b/i.test(raw), `${label} ${rel}: chip`);
      for (const hook of ['id="bingo"', 'id="vitals"', 'id="receipts"', 'id="lead"', 'class="cell', 'class="chip', 'class="btns"']) assert.ok(!raw.includes(hook), `${label} ${rel}: ${hook}`);
    }
  }
  const code = read('assets/app.js');
  for (const word of ['Check again', 'bingo', 'vitals', 'receipts', 'streak-line']) assert.ok(!code.includes(word), `app.js: ${word}`);
});

// ---- the share text -----------------------------------------------------------------------------------------

test('the share text is the verdict, the day\'s headline, its emoji, the date and score, and the day address', () => {
  const home = read('index.html', edDist);
  const full = attr(home, 'data-share-full').split('\n');
  assert.deepEqual(full, [
    'Did the world end today? ALMOST.',
    ED16.headline,
    ED16.items.map((i) => i.emoji).join(''),
    `Mon, Nov 16 · Doom Score ${latest.score} of 99`,
    'didtheworldendtoday.com/day/2026-11-16/',
  ]);
  assert.deepEqual(attr(home, 'data-share-text').split('\n'), full.slice(0, -1), 'the share sheet gets the same text and takes the link on its own');
  assert.equal(attr(home, 'data-share-url'), `${SITE}/day/2026-11-16/`);
  const [today, yesterday] = blocksOf(home);
  assert.equal(attr(today, 'data-share-full'), attr(home, 'data-share-full'), 'today\'s block shares what the hero shares');
  // an earlier day on the homepage has no share button, so it carries no share text; its own page does
  assert.equal(attr(yesterday, 'data-share-full'), null);
  const day15 = attr(read('day/2026-11-15/index.html', edDist), 'data-share-full');
  assert.deepEqual(day15.split('\n'), ['Did the world end on Nov 15? ALMOST.', ED15.headline, ED15.items.map((i) => i.emoji).join(''), 'Sun, Nov 15 · Doom Score 11 of 99', 'didtheworldendtoday.com/day/2026-11-15/']);
  assert.equal(attr(read('day/2026-11-15/index.html', edDist), 'data-share-url'), `${SITE}/day/2026-11-15/`);
  // plain headlines share the ladder line and the category emoji, which no row draws
  const plainHome = read('index.html');
  const plain = attr(plainHome, 'data-share-full').split('\n');
  assert.equal(plain.length, 5);
  assert.equal(plain[1], copy.subline(latest.score));
  const catOf = new Map(stored16.stories.map((s) => [s.title, s.cat]));
  const emojiOf = new Map(cfg.categories.map((c) => [c.id, c.emoji]));
  assert.equal(plain[2], factsIn(blocksOf(plainHome)[0]).map((f) => emojiOf.get(catOf.get(f.text))).join(''));
  assert.equal(plain[3], `Mon, Nov 16 · Doom Score ${latest.score} of 99`, 'the weekday and the date, then the score out of 99');
  // nothing the page prints for a person differs from what a share carries
  assert.ok(!full.some((line) => /[↑↓→]/.test(line)), 'no arrow in a share of a normal day');
});

test('shareText: today, a past day, no headline, no emoji, and the quiet text with its grid', () => {
  const fired = ['flights', 'hacks', 'space', 'earth', 'markets', 'grid', 'weather'];
  const base = { score: 71, change: 9, fired, categories: cfg.categories, host: 'didtheworldendtoday.com', headline: 'Planes stopped. Apps blinked. Still here.', emojis: ['✈️', '🖥️', '🌋'] };
  assert.equal(
    copy.shareText({ ...base, live: true, date: '2026-11-16' }),
    ['Did the world end today? ALMOST.', 'Planes stopped. Apps blinked. Still here.', '✈️🖥️🌋', 'Mon, Nov 16 · Doom Score 71 of 99', 'didtheworldendtoday.com/day/2026-11-16/'].join('\n'),
  );
  const past = copy.shareText({ ...base, live: false, date: '2026-11-15', score: 30, change: -4 }).split('\n');
  assert.deepEqual(past, ['Did the world end on Nov 15? ALMOST.', 'Planes stopped. Apps blinked. Still here.', '✈️🖥️🌋', 'Sun, Nov 15 · Doom Score 30 of 99', 'didtheworldendtoday.com/day/2026-11-15/']);
  assert.equal(copy.shareText({ ...base, live: true, date: '2026-11-16', withUrl: false }).split('\n').length, 4, 'no address, one line fewer');
  const bare = copy.shareText({ ...base, live: true, date: '2026-11-16', headline: '', emojis: [] }).split('\n');
  assert.deepEqual(bare, ['Did the world end today? ALMOST.', copy.subline(71), 'Mon, Nov 16 · Doom Score 71 of 99', 'didtheworldendtoday.com/day/2026-11-16/'], 'the ladder line stands in for a headline, and no emoji means no emoji line');
  for (const change of [0, null, undefined, NaN, 9, -9]) assert.ok(!copy.shareText({ ...base, live: true, date: '2026-11-16', change }).includes('Doom Score 71 of 99 '), `a normal day never shows an arrow (${change})`);
  const quiet = copy.shareText({ ...base, live: true, date: '2026-11-16', quiet: true }).split('\n');
  assert.deepEqual(quiet, ['Did the world end today? ALMOST.', 'Not a day for jokes. Back soon.', 'Mon, Nov 16 · Doom Score 71 of 99 ↑9', '✈️🏦⬛☄️', '⬛🌋📉⬛', '⚡⬛🌀⬛', 'didtheworldendtoday.com/day/2026-11-16/'], 'quiet mode shares the quiet line and the grid, not the headline or the emoji');
  assert.equal(copy.shareText({ ...base, change: 0, live: true, date: '2026-11-16', quiet: true }).split('\n')[2], 'Mon, Nov 16 · Doom Score 71 of 99', 'no change, no arrow');
  for (const bad of [0, null, undefined, '', NaN, 'up']) assert.equal(copy.changeText(bad), '', String(bad));
  assert.equal(copy.changeText(9), '↑9');
  assert.equal(copy.changeText(-4), '↓4');
  assert.equal(copy.shareText({ live: true, date: '2026-11-16', score: 'nope', categories: [], host: 'h' }).split('\n').at(-2), 'Mon, Nov 16 · Doom Score 0 of 99', 'a score that is not a number reads as 0');
  // the last line is the weekday, the date and the score out of the cap, and the cap is the one the page uses
  assert.equal(copy.shareText({ ...base, live: true, date: '2026-11-17', score: 92 }).split('\n').at(-2), 'Tue, Nov 17 · Doom Score 92 of 99');
  assert.equal(copy.shareText({ ...base, live: true, date: '2026-11-17', score: 92, cap: 50 }).split('\n').at(-2), 'Tue, Nov 17 · Doom Score 92 of 50');
});

test('the quiet page shares the quiet text, with a grid of twelve squares', () => {
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => (l.quiet = { ...l.quiet, quiet: true, note: '' }));
  const full = attr(read('index.html', buildAt(r).dist), 'data-share-full').split('\n');
  assert.equal(full.length, 7, 'verdict, quiet line, date and score, three grid rows, address');
  assert.equal(full[1], copy.QUIET_LINE);
  assert.equal(full[2], `Mon, Nov 16 · Doom Score ${latest.score} of 99 ↑${latest.change}`);
  const cells = full.slice(3, 6).map((row) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(row)].length);
  assert.deepEqual(cells, [4, 4, 4]);
  assert.equal(full[6], 'didtheworldendtoday.com/day/2026-11-16/');
});

// ---- the share image --------------------------------------------------------------------------------------------

const FONT_FILES = fontFilesIn(path.join(REPO, 'assets'));
const redCount = (svg) => (svg.match(new RegExp(HOT, 'gi')) || []).length;

test('the share image carries the first sentence of the day\'s headline, in sentence case, as big as fits in two lines', () => {
  const fontFiles = FONT_FILES;
  const base = { date: '2026-11-16', score: 62, host: 'didtheworldendtoday.com', fontFiles };
  const first = firstSentence(ED16.headline);
  assert.equal(first, 'A nationwide ground stop kept planes on the tarmac for hours.');
  const fit = fitSentence(first, { width: 1072, fontFiles });
  assert.equal(fit.lines.join(' '), first, 'sentence case, the words as they were written');
  assert.ok(fit.lines.length <= 2 && fit.size >= 44 && fit.size <= 64, `${fit.size} px on ${fit.lines.length} lines`);
  const svg = ogSvg({ ...base, headline: ED16.headline });
  for (const line of fit.lines) has(svg, `font-family="${BODY}" font-weight="500" font-size="${fit.size}" fill="${INK}">${esc(line)}</text>`);
  // only the first sentence is on the card: not the second one, and not "Still here."
  assert.ok(!svg.includes('AWS') && !svg.includes('Still here'), 'the card shows sentence one alone');
  assert.ok(svg.indexOf('>ALMOST.<') < svg.indexOf(`>${fit.lines[0]}</text>`) && svg.indexOf(`>${fit.lines[0]}</text>`) < svg.indexOf('>didtheworldendtoday.com<'), 'under ALMOST., above the address');
  assert.equal((svg.match(/<text /g) || []).length, 4 + fit.lines.length, 'the question, DOOM SCORE, ALMOST., the sentence lines and the address');
  // a short sentence is set at 64, a longer one smaller, and a very long one on three lines at 40
  const short = fitSentence('Quiet day.', { width: 1072, fontFiles });
  const medium = fitSentence('An asteroid the size of a bus missed Earth at 2:59 AM ET and kept going toward the sun.', { width: 1072, fontFiles });
  const huge = fitSentence('Airlines across the country were held on the ground for more than an hour and a half while a system that tracks every crew and every plane was rebuilt by hand from the start.', { width: 1072, fontFiles });
  assert.deepEqual([short.size, short.lines.length], [64, 1]);
  assert.ok(medium.size < 64 && medium.size >= 44 && medium.lines.length === 2, `${medium.size} px on ${medium.lines.length} lines`);
  assert.deepEqual([huge.size, huge.lines.length], [40, 3], 'three lines at 40px when two will not do');
  // abbreviations and numbers do not end the sentence, so the card shows all of it
  const abbreviations = 'Gov. Healey closed the U.S. Capitol for 3.5 hours on Monday. Banks stayed open. Still here.';
  assert.equal(fitSentence(firstSentence(abbreviations), { width: 1072, fontFiles }).lines.join(' '), 'Gov. Healey closed the U.S. Capitol for 3.5 hours on Monday.');
  // emoji, escaping, and no headline at all
  assert.deepEqual(fitSentence('Planes ✈️ stopped for hours.', { width: 1072, fontFiles }).lines, ['Planes stopped for hours.'], 'neither font draws emoji, so none is asked for');
  assert.ok(ogSvg({ ...base, headline: '<b>&"' }).includes('&lt;b&gt;&amp;&quot;'), 'the sentence is escaped');
  assert.equal((ogSvg(base).match(/<text /g) || []).length, 4, 'no headline, no sentence text');
  assert.deepEqual(fitSentence('', { width: 1072, fontFiles }).lines, []);
  // the pictures the build writes are these cards
  const card = (headline, d = {}) => renderPng(ogSvg({ date: '2026-11-16', score: latest.score, host: 'didtheworldendtoday.com', headline, fontFiles, live: true, ...d }), { fontFiles, width: 1200 });
  assert.ok(fs.readFileSync(path.join(edDist, 'og', 'latest.png')).equals(card(ED16.headline)), "today's headline on the latest card");
  assert.ok(fs.readFileSync(path.join(edDist, 'og', '2026-11-16.png')).equals(card(ED16.headline)), "and on today's own card");
  assert.ok(fs.readFileSync(path.join(edDist, 'og', '2026-11-15.png')).equals(card(ED15.headline, { date: '2026-11-15', score: 11, live: false })), "yesterday's headline on yesterday's card, which asks about its own date");
  assert.ok(fs.readFileSync(path.join(dist, 'og', '2026-11-16.png')).equals(card(copy.subline(latest.score))), 'the ladder line when a day has no edition');
  assert.ok(!card(ED16.headline).equals(card(copy.subline(latest.score))), 'the picture changes with the headline');
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => (l.quiet = { ...l.quiet, quiet: true, note: '' }));
  assert.ok(fs.readFileSync(path.join(buildAt(r).dist, 'og', 'latest.png')).equals(card(copy.QUIET_LINE, { quiet: true })), 'the quiet line in quiet mode');
});

test('the share image is drawn with both fonts: League Gothic for the big type, Newsreader Medium for the sentence', () => {
  const fontFiles = FONT_FILES;
  assert.deepEqual(fontFiles.map((f) => path.basename(f)), ['LeagueGothic-Regular.ttf', 'Newsreader-Medium.ttf']);
  for (const f of fontFiles) assert.ok(fs.existsSync(f) && fs.statSync(f).size > 10000, `${f} is there`);
  assert.deepEqual([DISPLAY, BODY], ['League Gothic', 'Newsreader']);
  const svg = ogSvg({ date: '2026-11-16', score: 62, host: 'didtheworldendtoday.com', headline: ED16.headline, fontFiles });
  assert.deepEqual([...new Set([...svg.matchAll(/font-family="([^"]*)"/g)].map((m) => m[1]))].sort(), ['League Gothic', 'Newsreader'], 'no other family is asked for');
  // resvg quietly uses another font when a family name is not one it knows, so prove each name finds its own file:
  // the same text is a different width in each family, and a family is a different width without its file
  const { Resvg } = resvg;
  const width = (family, files) => new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="8000" height="300" viewBox="0 0 8000 300"><text x="0" y="200" font-family="${family}" font-size="100">Did the world end today</text></svg>`, { font: { fontFiles: files, loadSystemFonts: false, defaultFontFamily: DISPLAY } }).getBBox().width;
  const gothic = width(DISPLAY, fontFiles);
  const news = width(BODY, fontFiles);
  assert.ok(gothic > 100 && news > 100 && Math.abs(gothic - news) > 100, `League Gothic ${Math.round(gothic)}, Newsreader ${Math.round(news)}`);
  assert.equal(Math.round(width(BODY, [fontFiles[0]])), Math.round(gothic), 'with no Newsreader file the name falls back to League Gothic');
  assert.ok(Math.abs(width(DISPLAY, [fontFiles[1]]) - news) < 1, 'and with no League Gothic file it falls back to Newsreader');
  // and the picture shows it: each font, taken away, changes the card
  const both = renderPng(svg, { fontFiles, width: 1200 });
  const noBody = renderPng(svg, { fontFiles: [fontFiles[0]], width: 1200 });
  const noDisplay = renderPng(svg, { fontFiles: [fontFiles[1]], width: 1200 });
  assert.ok(!both.equals(noBody) && !both.equals(noDisplay) && !noBody.equals(noDisplay), 'the card needs both files');
  // the sentence is measured with the font it is drawn in: the same words are narrower in League Gothic, so they would be set bigger
  const long = 'An asteroid the size of a bus missed Earth at 2:59 AM ET and kept going toward the sun.';
  assert.equal(fitSentence(long, { width: 1072, fontFiles: [fontFiles[0]] }).size, 64, 'measured in League Gothic the sentence would fit at the top size');
  assert.equal(fitSentence(long, { width: 1072, fontFiles }).size, 56, 'measured in Newsreader, the font it is drawn in, it has to shrink');
});

test('the share image has the red in three places and none in quiet mode: the score, the rule, and nothing else', () => {
  const fontFiles = FONT_FILES;
  const base = { date: '2026-11-16', score: 62, host: 'didtheworldendtoday.com', headline: ED16.headline, fontFiles };
  const normal = ogSvg(base);
  assert.equal(redCount(normal), 2, 'the Doom Score number and the rule under ALMOST.');
  has(normal, `DOOM SCORE <tspan fill="${HOT}">62</tspan>`);
  has(normal, `<rect x="64" y="378" width="1072" height="3" fill="${HOT}"/>`);
  assert.ok(normal.includes(`<rect width="1200" height="630" fill="${PAPER}"/>`), 'on paper');
  assert.ok(normal.includes(`fill="${MUTE}">didtheworldendtoday.com</text>`), 'the address in the muted ink');
  const quiet = ogSvg({ ...base, headline: copy.QUIET_LINE, quiet: true });
  assert.equal(redCount(quiet), 0, 'quiet mode draws no red');
  assert.ok(quiet.includes('Not a day for jokes.') && !quiet.includes('Back soon'), 'and the quiet line, its first sentence');
  for (const svg of [normal, quiet]) for (const color of svg.match(/#[0-9a-fA-F]{6}/g)) assert.ok([PAPER, INK, HOT, MUTE].includes(color.toUpperCase()), `${color} is one of the site's colors`);
  // and the picture itself: the red is on the normal card, and not one pixel of it is on the quiet card
  const { Resvg } = resvg;
  const reds = (svg) => {
    const pixels = new Resvg(svg, { fitTo: { mode: 'width', value: 1200 }, font: { fontFiles, loadSystemFonts: false, defaultFontFamily: DISPLAY } }).render().pixels;
    let n = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 150 && pixels[i + 1] < 70 && pixels[i + 2] < 90) n += 1;
    return n;
  };
  assert.ok(reds(normal) > 1000, 'the normal card has red in it');
  assert.equal(reds(quiet), 0, 'the quiet card has no red in it');
  assert.ok(!/(?:drlevidruin|levidruin|github|@thelpdrive)/i.test(normal + quiet), 'no repository link and no name on the card');
});

test('the share image asks the question in full ink at the top left, names the date on a past day, and never runs into DOOM SCORE', () => {
  const fontFiles = FONT_FILES;
  assert.equal(questionText('2026-11-17', true), 'DID THE WORLD END TODAY?');
  assert.equal(questionText('2026-11-17', false), 'DID THE WORLD END ON TUE, NOV 17?', 'a past day names its weekday and date, in capitals');
  assert.equal(questionText('2026-11-16', false), 'DID THE WORLD END ON MON, NOV 16?');
  assert.equal(questionText('nope', false), 'DID THE WORLD END TODAY?', 'a date that is not a date leaves the question as it is');
  const live = ogSvg({ date: '2026-11-17', score: 92, host: 'didtheworldendtoday.com', headline: 'Asteroid missed Earth by a mile. Still here.', fontFiles, live: true });
  const past = ogSvg({ date: '2026-11-17', score: 92, host: 'didtheworldendtoday.com', headline: 'Asteroid missed Earth by a mile. Still here.', fontFiles, live: false });
  assert.match(live, /<text x="64" y="104" font-family="League Gothic" font-size="56" letter-spacing="[\d.]+" fill="#171512">DID THE WORLD END TODAY\?<\/text>/, 'the question: top left, League Gothic, full ink with no fade');
  assert.ok(!/<text x="64"[^>]*fill-opacity[^>]*>DID THE WORLD END/.test(live), 'the question is not faded');
  assert.match(past, /<text x="64" y="104" font-family="League Gothic" font-size="\d+" [^>]*>DID THE WORLD END ON TUE, NOV 17\?<\/text>/);
  assert.ok(!live.includes('ON TUE'), 'the live card does not name a date in the question');
  assert.match(live, /<text x="1136" y="104" text-anchor="end" font-family="League Gothic" font-size="44"[^>]*>DOOM SCORE <tspan fill="#C8102E">92<\/tspan><\/text>/, 'DOOM SCORE and the number, top right, the number in red');
  assert.equal((past.match(/<text /g) || []).length, 5, 'the question, DOOM SCORE, ALMOST., one line of the sentence and the address');
  assert.equal((live.match(/<text /g) || []).length, 5);
  // the question never runs into DOOM SCORE: measured with the real font, every weekday and month, longest first
  const { Resvg } = resvg;
  const box = (textEl) => new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">${textEl}</svg>`, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: DISPLAY } }).getBBox();
  const label = box(live.match(/<text [^>]*>DOOM SCORE [\s\S]*?<\/text>/)[0]);
  const day = Date.parse('2026-11-17T12:00:00Z');
  for (let i = 0; i < 400; i += 3) {
    const date = new Date(day + i * 86400e3).toISOString().slice(0, 10);
    for (const isLive of [true, false]) {
      const svg = ogSvg({ date, score: 92, host: 'h', headline: '', fontFiles, live: isLive });
      const q = box(svg.match(/<text x="64" y="104"[^>]*>[^<]*<\/text>/)[0]);
      assert.ok(q.x + q.width <= label.x - 40, `${date} ${isLive ? 'live' : 'past'}: the question ends ${Math.round(q.x + q.width)}px, DOOM SCORE starts ${Math.round(label.x)}px`);
      assert.ok(fitQuestion(questionText(date, isLive), { fontFiles, score: '92' }) >= 34, `${date}: the question stays easy to read`);
    }
  }
  // the address is the site's, in the bottom left, and the card names no one
  assert.match(live, />didtheworldendtoday\.com<\/text>/, 'the address');
  assert.ok(!/drlevidruin|levidruin|github/i.test(live + past), 'no link to the repository and no name of a person');
});

test('the homepage share image is today\'s own card, and the latest card is still written', () => {
  const home = read('index.html', edDist);
  assert.equal(home.match(/property="og:image" content="([^"]+)"/)[1], `${SITE}/og/2026-11-16.png`);
  assert.equal(home.match(/name="twitter:image" content="([^"]+)"/)[1], `${SITE}/og/2026-11-16.png`);
  assert.deepEqual(pngSize(path.join(edDist, 'og', '2026-11-16.png')), [1200, 630]);
  assert.deepEqual(pngSize(path.join(edDist, 'og', 'latest.png')), [1200, 630]);
  assert.ok(read('day/2026-11-15/index.html', edDist).includes(`${SITE}/og/2026-11-15.png`), 'a past day keeps its own card');
  // The first hours after midnight Eastern: no day file yet, and the homepage still has a card of its own.
  const r = copyRoot(edRoot);
  fs.rmSync(dayFile(r, '2026-11-16'));
  const out = buildAt(r);
  assert.ok(read('index.html', out.dist).includes(`${SITE}/og/2026-11-16.png`));
  assert.deepEqual(pngSize(path.join(out.dist, 'og', '2026-11-16.png')), [1200, 630]);
  assert.ok(fs.existsSync(path.join(out.dist, 'og', 'latest.png')));
});

// ---- api/today.json -----------------------------------------------------------------------------------------------

const MACHINERY = {
  why: 'auto',
  manual: { quiet: false, note: '', problem: null },
  auto: { checked: true, tripped: true, matches: ['Mass shooting at a mall leaves dozens dead'], headlines: 30 },
  holdUntil: '2026-11-17T04:00:00.000Z',
  reason: 'automatic check',
};

test('api/today.json is the public copy: the numbers, the stories, the headline and the lines, and none of the machinery', () => {
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => {
    l.quiet = { quiet: false, note: 'A hard day', ...MACHINERY };
    l.x = { enabled: true, spentUsd: 0.41, skipped: null };
    l.somethingElse = { internal: 'state' };
  });
  const json = readJson(path.join(buildAt(r).dist, 'api', 'today.json'));
  assert.deepEqual(json.quiet, { quiet: false, note: 'A hard day' });
  for (const key of ['sources', 'x', 'somethingElse']) assert.ok(!(key in json), `${key} stays private`);
  assert.ok(!JSON.stringify(json).includes('Mass shooting'), 'the headlines that tripped the check are not published');
  assert.equal(json.score, latest.score);
  assert.equal(json.stories.length, readJson(latestFile(r)).stories.length, 'every story is there');
  assert.ok(json.buildTime && json.etDate && Array.isArray(json.fired) && json.vital && json.cats, 'what the page needs is there');
  // the day's headline and lines, as the page reads them
  assert.equal(json.headline, ED16.headline);
  assert.deepEqual(json.items.map((i) => i.line), ED16.items.map((i) => i.line));
  assert.deepEqual(json.items.map((i) => i.emoji), ED16.items.map((i) => i.emoji));
  assert.deepEqual(json.items.map((i) => i.url), ED16.items.map((i) => new URL(i.url).href));
  assert.deepEqual(Object.keys(json.items[0]).sort(), ['emoji', 'line', 'url'], 'a line has an emoji, words and a link, nothing else');
  // the main build, where no edition exists, says the ladder line and the plain headlines
  const plain = readJson(path.join(dist, 'api', 'today.json'));
  assert.deepEqual(plain.quiet, { quiet: false, note: '' });
  assert.equal(plain.headline, copy.subline(latest.score));
  assert.equal(plain.items.length, cfg.edition.fallbackRows);
  assert.ok(!('sources' in plain) && !('x' in plain));
  // quiet mode: the quiet line, and the plain headlines
  edit(latestFile(r), (l) => (l.quiet = { ...l.quiet, quiet: true, ...MACHINERY }));
  const quiet = readJson(path.join(buildAt(r).dist, 'api', 'today.json'));
  assert.deepEqual(quiet.quiet, { quiet: true, note: 'A hard day' });
  assert.equal(quiet.headline, copy.QUIET_LINE);
  assert.ok(!quiet.items.some((i) => ED16.items.some((e) => e.line === i.line)), 'the editions rest in quiet mode');
  assert.ok(!JSON.stringify(quiet).includes('Mass shooting'));
});

test('publicCopy names what is public, drops bad links, and leaves the headline and lines off unless it is handed a day', () => {
  assert.equal(publicCopy(null), null);
  assert.equal(publicCopy('text'), null);
  const sample = { schema: 1, score: 40, x: { enabled: true }, sources: { a: 1 }, secret: 1, quiet: { quiet: true, note: 7, auto: { matches: ['x'] } }, stories: [] };
  assert.deepEqual(publicCopy(sample), { schema: 1, score: 40, stories: [], quiet: { quiet: true, note: '' } });
  const day = { headline: 'Quiet one. Still here.', rows: [{ emoji: '✈️', line: 'First.', url: 'javascript:alert(1)', ids: ['a'] }, { emoji: '🌋', line: 'Second.', url: 'https://a.example/x' }] };
  assert.deepEqual(publicCopy(sample, day).items, [{ emoji: '✈️', line: 'First.', url: '' }, { emoji: '🌋', line: 'Second.', url: 'https://a.example/x' }]);
  assert.equal(publicCopy(sample, day).headline, 'Quiet one. Still here.');
  assert.deepEqual(publicCopy(sample, { headline: 'H. Still here.' }).items, []);
});

// ---- quiet mode ------------------------------------------------------------------------------------------------------

test('quiet mode: every day goes plain, the editions rest, nothing jokes, and the long footer is gone', () => {
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => (l.quiet = { ...l.quiet, quiet: true, note: 'Thinking of everyone affected.' }));
  const out = buildAt(r);
  auditSite(out.dist, { label: 'quiet mode' });
  const home = read('index.html', out.dist);
  const hero = heroOf(home);
  assert.equal(headlineOf(home), copy.QUIET_LINE);
  has(hero, '<p class="note">Thinking of everyone affected.</p>');
  assert.ok(hero.indexOf('class="scale"') < hero.indexOf('class="note"'), 'the note sits under the score, on the first screen');
  assert.ok(!hero.includes('class="go"') && !hero.includes('See what almost got us'), 'no button to scroll, and no joke on one');
  assert.match(home, /<html lang="en"[^>]*data-quiet="1"/);
  // no red on a quiet page: the red is set once, as a variable, and a quiet page sets it to ink
  const sheet = home.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.ok(!sheet.includes(HOT) && !home.includes(HOT), 'the red is nowhere on a quiet page');
  assert.ok(sheet.includes(`--hot:${INK}`) && sheet.includes('html[data-quiet="1"]{--hot:var(--ink)}'), 'the red variable is ink, and a page that turns quiet while it is open does the same');
  assert.ok(read('index.html', edDist).match(/<style>([\s\S]*?)<\/style>/)[1].includes(`--hot:${HOT}`), 'a normal page sets it to the red');
  has(home, '<h2 class="sec">TODAY\u2019S TOP STORIES</h2>');
  assert.ok(!home.includes(copy.TAGLINE), 'no tagline');
  assert.ok(!home.includes('robot with low standards'));
  for (const line of copy.FOOTER_LINES_QUIET) assert.ok(home.includes(line), line);
  for (const line of ['Checked every 15 minutes.', 'Headlines belong to their publishers.']) has(home, `<p>${line}</p>`);
  has(home, `<meta name="description" content="${esc(copy.QUIET_DESCRIPTION)}">`);
  // each day lists its plain headlines, the first one as the top story, with the quiet caption where it belongs
  for (const block of blocksOf(home)) {
    const facts = factsIn(block);
    assert.ok(facts.length >= 2);
    assert.equal(facts[0].tag, 'TOP STORY');
    assert.deepEqual(facts.map((f) => f.tag).filter(Boolean), ['TOP STORY']);
  }
  const [today, yesterday] = blocksOf(home);
  assert.deepEqual(factsIn(today).map((f) => f.text), factsIn(blocksOf(read('index.html'))[0]).map((f) => f.text), 'the same plain headlines as a day with no edition');
  for (const item of [...ED16.items, ...ED15.items]) assert.ok(!home.includes(esc(item.line)), `the edition's line stays off: ${item.line}`);
  for (const text of [ED16.headline, ED15.headline]) assert.ok(!home.includes(esc(text)) && !read('almanac/index.html', out.dist).includes(esc(text)) && !read('feed.xml', out.dist).includes(esc(text)), text);
  has(yesterday, `<p class="dh">${copy.QUIET_LINE}</p>`);
  const captions = capsIn(home);
  assert.ok(captions.length >= 1 && captions.every((c) => c.startsWith('No jokes on this one.')), `${captions}`);
  assert.match(read('index.html'), /data-quiet="0"/);
  // the day pages say the same
  for (const rel of ['day/2026-11-16/index.html', 'day/2026-11-15/index.html']) assert.equal(headlineOf(read(rel, out.dist)), copy.QUIET_LINE, rel);
});

test('a quiet build has no joke left anywhere: the plus link, the end of the feed and the page script are plain', () => {
  const JOKES = ["so you don't have to", 'so you don&#39;t have to', 'fine before that too', 'New near misses'];
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => (l.quiet = { ...l.quiet, quiet: true, note: '' }));
  const quiet = buildAt(r).dist;
  const home = read('index.html', quiet);
  // the two places that joke on a normal page are there, in their plain form
  const plus = [...home.matchAll(/<a class="plus"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);
  assert.ok(plus.length >= 1, 'a day has more headlines than rows');
  for (const text of plus) assert.match(text, /^Plus \d+ more headlines? \u2192$/, text);
  assert.equal(copy.plusText(95, true), 'Plus 95 more headlines \u2192');
  assert.equal(copy.plusText(1, true), 'Plus 1 more headline \u2192');
  has(home, `<div class="end">\n<p>${esc("That's every day we've checked.")}</p>`);
  // and not one file of the build says any of the jokes, the page script included
  let looked = 0;
  for (const [rel, full] of listDist(quiet)) {
    if (!TEXT.test(rel)) continue;
    looked += 1;
    const text = fs.readFileSync(full, 'utf8');
    for (const joke of JOKES) assert.ok(!text.includes(joke), `${rel} says "${joke}"`);
  }
  assert.ok(looked >= 10, `${looked} text files looked at`);
  // a normal build still says the first two, so the check above can fail
  const normal = read('index.html', edDist);
  assert.ok(normal.includes('so you don&#39;t have to') && normal.includes(esc(copy.FEED_END)), 'a normal build still jokes in both places, so this check can fail');
});

// ---- quiet rows ----------------------------------------------------------------------------------------------------------

const quakeStory = (over = {}, sig = {}) => ({
  id: 'sig:quake:q1',
  cat: 'earth',
  kind: 'signal',
  title: 'M 6.8 - 20 km S of Somewhere',
  url: 'https://earthquake.usgs.gov/earthquakes/eventpage/q1',
  source: 'USGS',
  quiet: true,
  signal: { type: 'quake', mag: 6.8, place: '20 km S of Somewhere, Chile', pager: 'green', tsunami: false, ...sig },
  ...over,
});

test('quiet cards: a USGS quake links when PAGER is yellow, orange or red or a tsunami flag is up, and a headline links only when it reports harm', () => {
  assert.deepEqual(quietCard(quakeStory()), { reason: 'quake M6.5 or more', link: null }, 'green and no tsunami: nothing says anyone was hurt');
  assert.equal(quietCard(quakeStory({}, { pager: undefined })).link, null, 'no PAGER reading reads as green');
  assert.equal(quietCard(quakeStory({}, { pager: null })).link, null);
  for (const pager of ['yellow', 'orange', 'red', 'Orange']) assert.equal(quietCard(quakeStory({}, { pager })).link, 'ifrc', pager);
  assert.equal(quietCard(quakeStory({}, { tsunami: true })).link, 'ifrc', 'a tsunami flag, PAGER green');
  const headline = (title) => ({ id: 'n', cat: 'weather', kind: 'news', title, url: 'https://example.com/n', source: 'Example', quiet: true });
  // a warning, a forecast, a big quake or a wave that hurt no one, or harm with no place named: the caption alone
  for (const title of [
    'Magnitude 7.1 earthquake strikes off the coast',
    'Magnitude 7.1 earthquake prompts tsunami warning',
    'Tornado warning issued for the Bay Area',
    'Tsunami waves reach Sri Lanka and Indonesia after the quake',
    'Flash flood warning for the valley',
    'Hurricane makes landfall on the coast',
    'Tornado crosses the county',
    'Floods leave dozens dead',
    'Wildfire forces evacuations near town',
    'Wildfire evacuation order lifted in California',
    'Typhoon dies down over Japan',
  ]) assert.equal(quietCard(headline(title)).link, null, title);
  // harm to people or homes in the US goes to the US Red Cross
  for (const title of [
    'Oklahoma tornado destroys homes',
    'Wildfire forces evacuations near Santa Barbara, CA',
    'Flood displaced hundreds in Louisiana',
    'Wildfire destroys homes in Moore, OK',
    'Tornado kills two in Alabama',
    'Hiker dies in wildfire near Phoenix',
    'Flood damaged homes in Georgia, US',
  ]) assert.equal(quietCard(headline(title)).link, 'redcross', title);
  // harm to people or homes abroad goes to the international Red Cross and Red Crescent
  for (const title of ['Tornadoes in NSW and Queensland damaged homes', 'Cyclone leaves thousands displaced in Bangladesh', 'Flood deaths rise to 40 in Indonesia']) assert.equal(quietCard(headline(title)).link, 'ifrc', title);
  assert.equal(quietCard(headline('Typhoon damaged homes in Guam and Japan')).link, 'redcross', 'a US place wins when a headline names one and a place abroad');
  assert.equal(quietCard(headline('Cloudflare outage knocks thousands of sites offline')), null, 'not a quiet card at all');
});

test('quiet cards: a USGS quake outside the US goes to the international Red Cross, everything else to the US one', () => {
  const outside = ['148 km WSW of Tual, Indonesia', '20 km S of Somewhere, Chile', 'near the coast of Peru', '12 km W of Tbilisi, Georgia', 'Baja California, Mexico', 'Gulf of California', '30 km N of Kamchatka, Russia', 'Yukon, Canada'];
  const inside = ['10 km W of Anchorage, Alaska', '5 km SE of Ridgecrest, CA', '12 km NE of Pahala, Hawaii', 'Puerto Rico region', 'Guam region', 'Southern California', '20 km S of Atlanta, GA', 'Aleutian Islands, Alaska', 'Virgin Islands region', '8 km N of Reno, NV'];
  for (const place of outside) {
    assert.equal(isUsPlace(place), false, place);
    assert.equal(quietCard(quakeStory({}, { pager: 'yellow', place })).link, 'ifrc', place);
  }
  for (const place of inside) {
    assert.equal(isUsPlace(place), true, place);
    assert.equal(quietCard(quakeStory({}, { pager: 'yellow', place })).link, 'redcross', place);
  }
  assert.equal(isUsPlace(''), false);
  assert.equal(isUsPlace(undefined), false);
  assert.equal(quietCard(quakeStory({ title: 'M 6.8 - Alaska' }, { tsunami: true, place: 'Gulf of Alaska' })).link, 'redcross', 'a US quake with a tsunami flag');
  const news = (title) => ({ id: 'n2', cat: 'earth', kind: 'news', title, url: 'https://example.com/n2', source: 'Example', quiet: true });
  assert.equal(quietCard(news('Flood leaves 40 dead in Indonesia')).link, 'ifrc', 'a news story is read by its headline, and the place decides the charity');
  assert.equal(quietCard(news('Deadly flood hits a town in Indonesia')).link, null, 'no harm in the words, so no link');
  assert.equal(cfg.quiet.quietLink, 'https://www.redcross.org/donate');
  assert.equal(cfg.quiet.quietLinkIntl, 'https://www.ifrc.org/');
});

test('phase 6 donate rule: the four headlines the owner saw, by the rule and on the page', () => {
  const ctx = { byId: new Map(), quietMode: false, quietCaption: 'No jokes on this one.', quietLink: cfg.quiet.quietLink, quietLinkIntl: cfg.quiet.quietLinkIntl };
  const story = (title) => ({ id: 'n', cat: 'weather', kind: 'news', title, url: 'https://example.com/n', source: 'Example', outlets: 2 });
  const cases = [
    // a warning with nobody hurt, in a US city: a quiet card and no link
    ['Tornado warning, waterspouts and hail sweep Bay Area in rare severe storm', null],
    // homes damaged, outside the US: the international Red Cross and Red Crescent
    ['A possible tornado has damaged dozens of homes while giant 10cm hail and destructive storms lashed NSW and Queensland', 'ifrc'],
    // a big quake and a wave that did not come: quiet by size, and nothing says anyone was hurt
    ['No tsunami threat to Sri Lanka after 6.6-magnitude earthquake near Indonesia', null],
    // homes destroyed in the US: the US Red Cross
    ['Tornado destroys homes in Oklahoma town', 'redcross'],
  ];
  for (const [title, link] of cases) {
    const card = quietCard(story(title));
    assert.ok(card, `${title}: a quiet card`);
    assert.equal(card.link, link, title);
    const html = headlineRow(story(title), ctx);
    assert.ok(html.includes('<p class="cap">No jokes on this one.</p>'), `${title}: the plain line`);
    const expected = { ifrc: 'https://www.ifrc.org/', redcross: 'https://www.redcross.org/donate' }[link];
    if (!expected) assert.ok(!html.includes('class="help"'), `${title}: no donate link on the page`);
    else {
      assert.equal(html.match(/<a class="help" href="([^"]*)"/)?.[1], expected, title);
      assert.ok(html.indexOf('</a>') < html.indexOf('class="help"'), `${title}: the donate link sits outside the headline link`);
      assert.equal((html.match(/<a /g) || []).length, 2, `${title}: the headline link and the donate link only`);
    }
  }
  // the sentence on the About page says the same thing the rule does
  assert.match(copy.QUIET_CARDS_ABOUT, /hurt, or likely hurt, it also links to a charity/);
  assert.match(copy.QUIET_CARDS_ABOUT, /Red Cross for a place in the United States/);
  assert.match(copy.QUIET_CARDS_ABOUT, /international Red Cross and Red Crescent for a place in another country/);
});

test('a quiet story is a quiet row even when its edition says it is not, and a quake that is only big gets the plain line and no donate link', () => {
  assert.equal(ED16.items[5].quiet, false, 'the edition does not call the quake quiet');
  for (const [label, base] of [['edition', edDist], ['plain headlines', dist]]) {
    const home = read('index.html', base);
    const quiet = rowsOf(home).filter((r) => /^<li class="row[^"]*\bquiet\b/.test(r));
    assert.equal(quiet.length, 1, `${label}: the quake is the one quiet row`);
    assert.match(quiet[0], /M 6\.6|magnitude 6\.6/i, `${label}: it is the Tual quake`);
    assert.equal(rowFacts(quiet[0]).cap, 'No jokes on this one.', `${label}: the line stands alone, with no donate link`);
    assert.ok(!home.includes('redcross.org') && !home.includes('ifrc.org'), `${label}: no donate link anywhere on the page`);
  }
  // on the day page the same quake keeps its caption in the list of every headline
  const heads = headsOf(read('day/2026-11-16/index.html')).filter((h) => h.startsWith('<li class="hd quiet'));
  assert.equal(heads.length, 1);
  assert.ok(heads[0].includes('<p class="cap">No jokes on this one.</p>'));
});

test('quiet cards: the page shows the right link, opening safely, for each case', () => {
  const quakeRow = (signal) => {
    const r = copyRoot(edRoot);
    const patch = (list) => list.forEach((st) => st.id.startsWith('sig:quake') && Object.assign(st, { signal: { ...st.signal, ...signal } }));
    edit(latestFile(r), (l) => patch(l.stories));
    edit(dayFile(r, '2026-11-16'), (d) => patch(d.stories));
    const home = read('index.html', buildAt(r).dist);
    const row = rowsOf(home).find((x) => /^<li class="row[^"]*\bquiet\b/.test(x));
    assert.ok(row, 'the quake row is there');
    return row;
  };
  // the caption is a line of the card, and the donate link is its own link after the card, never inside it
  const abroad = quakeRow({ pager: 'orange' });
  assert.ok(abroad.includes('</a>\n<a class="help" href="https://www.ifrc.org/" target="_blank" rel="noopener">Support the Red Cross and Red Crescent →</a>'), 'Tual, Indonesia, PAGER orange');
  const home = quakeRow({ pager: 'yellow', place: '10 km W of Anchorage, Alaska' });
  assert.ok(home.includes('</a>\n<a class="help" href="https://www.redcross.org/donate" target="_blank" rel="noopener">Donate to the Red Cross →</a>'), 'Anchorage, Alaska, PAGER yellow');
  assert.ok(quakeRow({ tsunami: true }).includes('href="https://www.ifrc.org/"'), 'a tsunami flag outside the US');
  const green = quakeRow({ pager: 'green', tsunami: false });
  assert.ok(green.includes('<span class="cap">No jokes on this one.</span>') && !green.includes('class="help"'), 'back to green: no link');
  for (const row of [abroad, home, green]) assert.equal(rowFacts(row).cap, 'No jokes on this one.', 'the caption is in the card');
  for (const row of [abroad, home]) {
    const facts = rowFacts(row);
    assert.ok(row.indexOf('</a>') < row.indexOf('class="help"'), 'the card closes before the donate link opens');
    assert.equal((row.match(/<a /g) || []).length, 2, 'the card and the donate link, and nothing else');
    assert.ok(facts.help && facts.helpText.endsWith(' →'));
  }
});

test('a quiet line whose story has left the day keeps its caption and has no link to guess at', () => {
  const gone = { ...ED16, items: ED16.items.map((i, n) => (n === 5 ? { ...i, ids: ['gone:quake'], quiet: true } : i)) };
  const { dist: out } = withEditions({ ...EDITIONS, '2026-11-16': gone });
  const row = rowsOf(read('index.html', out)).find((x) => /^<li class="row[^"]*\bquiet\b/.test(x));
  assert.ok(row && row.includes('<span class="cap">No jokes on this one.</span>') && !row.includes('class="help"'));
});

// ---- hostile text ---------------------------------------------------------------------------------------------------------

test('a headline that is HTML, with a javascript: link, renders as inert text: in the rows, in the list of every headline, and on the pages', () => {
  for (const rel of ['index.html', 'day/2026-11-16/index.html']) {
    const html = read(rel);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), `${rel}: shown as text`);
    assert.ok(!html.includes('<img src=x'), `${rel}: never as a tag`);
    assert.ok(!html.includes('<script>alert'), `${rel}: no script from a publisher name`);
    assert.ok(!/<[a-z][^>]*\sonerror\s*=/i.test(html) && !/<[a-z][^>]*\sonmouseover\s*=/i.test(html), `${rel}: no handler attribute`);
    assert.ok(!/href="javascript:/i.test(html), `${rel}: no javascript: link`);
    const first = rowsOf(html).find((r) => r.includes('&lt;img src=x'));
    assert.ok(first && !first.includes('<a '), `${rel}: the row has no link at all`);
    assert.ok(first.includes('<span class="src">&lt;script&gt;alert(2)&lt;/script&gt; · 2 news sites</span>') && !first.includes('Read it'), `${rel}: but it still says where it came from, and offers nothing to open`);
    assert.ok(html.includes('&quot; onmouseover=&quot;alert(3)&quot; x=&quot;'), `${rel}: quotes are escaped`);
    const second = rowsOf(html).find((r) => r.includes('onmouseover'));
    assert.ok(second.includes('href="https://example.com/?q=%22%3E%3Cscript%3Ealert(4)%3C/script%3E"'), `${rel}: the link cannot break out of its attribute`);
    assert.ok(!second.includes('"><script>'), `${rel}: no break out in the link`);
    assert.ok(second.includes('O&#39;Reilly &amp; &lt;Sons&gt;'), `${rel}: the publisher is escaped`);
  }
  // in the list of every headline: the same, and the linkless one has no anchor
  const day = read('day/2026-11-16/index.html');
  const heads = headsOf(day);
  const bad = heads.find((h) => h.includes('&lt;img src=x'));
  assert.ok(bad && !bad.includes('<a '), 'no link on a headline with no safe link');
  assert.ok(bad.includes('&lt;script&gt;alert(2)&lt;/script&gt;'), 'the publisher name is text');
  assert.ok(heads.find((h) => h.includes('onmouseover')).includes('href="https://example.com/?q=%22%3E%3Cscript%3Ealert(4)%3C/script%3E"'));
});

test('a line the editor wrote that is HTML is just as inert: the headline, the lines, the source, the link, the share text, the feed and the card', () => {
  const hostile = {
    ...ED16,
    headline: '<i>All fine</i> & "ok" <script>alert(5)</script> said the page today. A <b>second</b> sentence follows with more words. Still here.',
    items: [
      itemOf(AIRLINES, '<b>\u{1F4A5}', '<img src=x onerror=alert(1)> and "quotes" & <b>bold</b>', { source: '<script>alert(2)</script>', title: '" onmouseover="alert(3)" x="', url: 'https://example.com/?q="><script>alert(4)</script>', outlets: 1 }),
      itemOf(AWS, '🖥️', 'Second line with <a href="https://evil.example">a link</a> in it', { source: "O'Reilly & <Sons>", outlets: 1 }),
      itemOf(BREACH, '🔓', 'Third line is plain.', { outlets: 'many' }),
    ],
  };
  const out = withEditions({ ...EDITIONS, '2026-11-16': hostile });
  assert.equal(validateEdition(hostile, { date: '2026-11-16', excluder: gk.excluder }).ok, true, 'it passes the check, so the page must be the one to keep it safe');
  auditSite(out.dist, { label: 'hostile edition' });
  const home = read('index.html', out.dist);
  has(home, '&lt;i&gt;All fine&lt;/i&gt; &amp; &quot;ok&quot; &lt;script&gt;alert(5)&lt;/script&gt; said the page today. A &lt;b&gt;second&lt;/b&gt; sentence follows with more words. Still here.');
  const facts = factsIn(blocksOf(home)[0]);
  assert.deepEqual(facts.map((f) => f.text), ['<img src=x onerror=alert(1)> and "quotes" & <b>bold</b>', 'Second line with <a href="https://evil.example">a link</a> in it', 'Third line is plain.']);
  assert.equal(facts[0].href, 'https://example.com/?q=%22%3E%3Cscript%3Ealert(4)%3C/script%3E');
  assert.equal(facts[0].src, '<script>alert(2)</script> · Read it', 'one news site, so no count');
  assert.equal(facts[2].src, `${BREACH.source} · Read it`, 'a count that is not a number reads as one news site');
  for (const rel of ['index.html', 'day/2026-11-16/index.html', 'almanac/index.html', 'feed.xml']) {
    const text = read(rel, out.dist);
    for (const tag of ['<img src=x', '<script>alert', '<i>All', '<b>bold', '<b>\u{1F4A5}', '<a href="https://evil.example"']) assert.ok(!text.includes(tag), `${rel}: ${tag}`);
  }
  // the feed is still valid XML, and what a reader's app decodes from it is still text
  const xml = read('feed.xml', out.dist);
  assert.equal(XMLValidator.validate(xml), true);
  const item = [].concat(new XMLParser().parse(xml).rss.channel.item)[0];
  assert.equal(item.title, hostile.headline, 'a title is plain text in RSS');
  const leftover = item.description.replace(/<\/?(?:p|ol|li)>/g, '').replace(/<a href="[^"]*">Read it<\/a>/g, '');
  assert.ok(!leftover.includes('<'), `the description is escaped HTML, so no tag of theirs is in it: ${leftover.slice(0, 120)}`);
  // the share text is an attribute: the quotes cannot end it
  assert.ok(attr(home, 'data-share-text').includes('"ok"'), 'the text a person copies is the words, unescaped');
  assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(home));
});

test('esc, url and num', () => {
  assert.equal(esc(`<a href="x" onclick='y'>&\``), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&#96;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(42), '42');
  assert.equal(url('https://example.com/a?b=1&c="2"'), 'https://example.com/a?b=1&amp;c=%222%22');
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,hi', 'vbscript:x', 'file:///etc/passwd', '//evil.example/x', '/relative', '', null, undefined, 42, ' javascript:alert(1)']) assert.equal(url(bad), '', String(bad));
  assert.equal(num('12'), 12);
  assert.equal(num('x'), 0);
  assert.equal(num(NaN, 5), 5);
  assert.equal(num(Infinity), 0);
  assert.equal(capFirst('a popular AI chatbot'), 'A popular AI chatbot');
  assert.equal(capFirst(''), '');
  assert.equal(joinNames(['Cloudflare', 'Claude']), 'Cloudflare and Claude');
});

test('a row with a bad link shows its text and no anchor, and a row with missing fields still prints', () => {
  const ctx = { byId: new Map(), quietMode: false, quietCaption: 'q', quietLink: 'https://www.redcross.org/donate', quietLinkIntl: 'https://www.ifrc.org/' };
  const bad = dayRow({ emoji: '🌐', line: '<b>hi</b>', ids: ['a'], quiet: false, url: 'javascript:alert(1)', source: 'S', outlets: 1 }, 1, ctx);
  assert.ok(bad.includes('<span class="txt">&lt;b&gt;hi&lt;/b&gt;</span>'));
  assert.ok(!bad.includes('<a '), 'no anchor');
  assert.ok(bad.includes('<span class="src">S</span>') && !bad.includes('Read it'), 'the words stay, and there is nothing to open');
  for (const odd of [{}, { line: 'Only a line' }, { emoji: null, line: undefined, url: 42, outlets: 'x', source: undefined }, null]) {
    const html = dayRow(odd || {}, 0, ctx);
    for (const token of ['undefined', 'NaN', '[object']) assert.ok(!html.includes(token), `${token} in ${JSON.stringify(odd)}`);
  }
  const heads = headlineRow({ id: 'z', cat: 'zzz', title: 't', url: 'https://example.com', source: 's', outlets: 'x' }, ctx);
  for (const token of ['undefined', 'NaN', '[object']) assert.ok(!heads.includes(token), token);
  assert.ok(!headlineRow({}, ctx).includes('undefined'));
  assert.ok(dayRows([{ emoji: 'e', line: 'l', url: 'https://example.com/', source: 's', outlets: 1 }], ctx).startsWith('<ol class="rows" role="list">') && headlineRows([{ title: 't' }], ctx).startsWith('<ol class="heads" role="list">'));
  assert.ok(almanacRows([{ date: '2026-11-16', score: 'x', headline: '<b>x</b>' }], { root: '../' }).includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.ok(!almanacRows([{}], { root: '../' }).includes('undefined'));
});

// ---- day pages --------------------------------------------------------------------------------------------------------------

const headFacts = (html) => {
  const get = (re) => {
    const m = html.match(re);
    return m ? unesc(m[1]) : null;
  };
  return {
    quiet: /^<li class="hd quiet/.test(html),
    title: get(/<span class="ht">([^<]*)<\/span>/),
    href: get(/<a class="hla" href="([^"]*)"/),
    source: get(/<span class="hs">([^<]*)<\/span>/),
    cap: get(/<p class="cap">([\s\S]*?)<\/p>/),
    help: get(/<a class="help" href="([^"]*)"/),
  };
};

test('day pages: the same hero for another day, that day\'s lines, every headline we read that day, and a way to the next and previous', () => {
  const past = read('day/2026-11-15/index.html', edDist);
  has(past, '<title>Did the world end on November 15, 2026? ALMOST.</title>');
  has(past, '<h1 class="q">Did the world end on Sunday, Nov 15?</h1>');
  assert.equal(headlineOf(past), ED15.headline);
  has(past, '<p class="when">Sun, Nov 15</p>');
  has(past, 'Doom Score <b class="n">11</b> of 99');
  assert.ok(!past.includes('class="ago"') && !past.includes('class="dot"') && !past.includes('Updated'), 'a finished day is not "checked just now"');
  assert.ok(!past.includes('class="go"') && !past.includes('class="sh"') && !past.includes('Share today'), 'no big button, and Share today is for the homepage');
  assert.equal((past.match(/data-act="share"/g) || []).length, 1, 'one share button on the page');
  has(past, '<button class="btn" type="button" data-act="share">Share this day</button>');
  has(past, '<section class="day" id="rows">');
  has(past, '<h2 class="sec">NEAR MISSES, WORST FIRST</h2>');
  assert.deepEqual(factsIn(past).map((f) => f.text), ED15.items.map((i) => i.line));
  // the same first screen as the homepage, for that day, then the share button right after the rows
  const marks = ['class="top"', 'class="hero"', 'class="q"', 'class="when"', 'data-act="check"', 'class="deck"', 'class="doom"', 'class="meter"', 'class="scale"', 'class="sec"', '<li class="row best"', 'class="src"', 'data-act="share"', 'id="all"', 'class="dnav"'].map((m) => past.indexOf(m));
  assert.ok(marks.every((n) => n > 0), `${marks}`);
  assert.deepEqual(marks, [...marks].sort((a, b) => a - b), 'the day page reads in the same order');
  has(past, `${SITE}/og/2026-11-15.png`);
  has(past, 'data-live="0"');
  assert.ok(past.includes(`<meta name="description" content="${esc(ED15.headline)} Doom Score 11 of 99 on November 15, 2026. Every story links to its source.">`), 'the description says the headline, the score, the day, and that every story links to its source');
  has(past, 'href="../2026-11-16/">Nov 16 &rarr;</a>');
  assert.ok(!past.includes('&larr;'), 'no day before it');
  has(past, '<h2 class="sec">Every headline we read that day</h2>');
  assert.deepEqual(headsOf(past).map((h) => headFacts(h).title).sort(), stored15.stories.map((s) => s.title).sort(), 'every story of the day, once');

  const today = read('day/2026-11-16/index.html', edDist);
  has(today, '<title>Did the world end on November 16, 2026? ALMOST.</title>');
  has(today, '<h1 class="q">Did the world end today?</h1>');
  assert.equal(headlineOf(today), ED16.headline);
  has(today, 'data-live="1"');
  has(today, '<p class="when">Mon, Nov 16 · Updated 5:30 PM ET</p>');
  assert.ok(!today.includes('data-since'), 'no ticking time');
  has(today, 'href="../2026-11-15/">&larr; Nov 15</a>');
  assert.ok(!today.includes('&rarr;'), 'nothing after today');
  assert.deepEqual(factsIn(today).map((f) => f.text), ED16.items.map((i) => i.line));
  const heads = headsOf(today).map(headFacts);
  assert.deepEqual(heads.map((h) => h.title).sort(), stored16.stories.map((s) => s.title).sort(), 'all of them, the ones in the lines too');
  // each headline is the link, with its source and outlet count under it
  const cloud = heads.find((h) => h.title === 'Cloudflare outage knocks thousands of sites offline');
  assert.equal(cloud.href, 'https://pub0.example/internet/0');
  assert.equal(cloud.source, 'Pub A · Read it', 'the news site, then what the headline does');
  assert.equal(heads.find((h) => h.title === '<img src=x onerror=alert(1)>').source, '<script>alert(2)</script> · 2 news sites', 'no link, so no "Read it"');
  assert.equal(heads.filter((h) => h.quiet).length, 1);
  for (const m of today.matchAll(/<a class="hla" ([^>]*)>/g)) assert.match(m[1], /target="_blank" rel="noopener"/);
  // a plain-headline day reads the same way
  assert.equal(headlineOf(read('day/2026-11-16/index.html')), copy.subline(latest.score));
  assert.equal(lineCount(read('day/2026-11-16/index.html')), cfg.edition.fallbackRows);
});

test('a day page for a day with no stories and no edition says so plainly', () => {
  const r = copyRoot(root);
  edit(dayFile(r, '2026-11-15'), (d) => (d.stories = []));
  const out = buildAt(r);
  const page = read('day/2026-11-15/index.html', out.dist);
  has(page, '<p class="empty">Nothing on file for this day.</p>');
  assert.ok(!page.includes('Every headline we read that day'), 'no empty list');
  assert.equal(headlineOf(page), copy.subline(11), 'the ladder line');
  assert.deepEqual(almanacRowsOf(read('almanac/index.html', out.dist)).map((row) => row[0]), ['../day/2026-11-16/'], 'a day with nothing filed is not in the Almanac');
  auditSite(out.dist, { label: 'an empty day' });
});

// ---- the Almanac ----------------------------------------------------------------------------------------------------------------

const almanacRowsOf = (html) => [...html.matchAll(/<a class="al" href="([^"]*)">\s*<span class="ad">([^<]*)<\/span>\s*<span class="ah">([^<]*)<\/span>/g)].map((m) => [m[1], m[2], unesc(m[3])]);

test('the Almanac lists every day, newest first: each row is a link with its date, its Doom Score and its headline', () => {
  for (const [label, base, heads] of [
    ['editions', edDist, [ED16.headline, ED15.headline]],
    ['plain headlines', dist, [copy.subline(latest.score), copy.subline(11)]],
  ]) {
    const html = read('almanac/index.html', base);
    assert.deepEqual(almanacRowsOf(html), [
      ['../day/2026-11-16/', `Mon, Nov 16 &middot; Doom ${latest.score}`, heads[0]],
      ['../day/2026-11-15/', 'Sun, Nov 15 &middot; Doom 11', heads[1]],
    ], label);
    has(html, '<h1 class="pg">The Almanac of Almost</h1>');
    has(html, '<p class="lead">Every day we&#39;ve checked, newest first.</p>');
    assert.ok(html.indexOf('class="pg"') < html.indexOf('class="lead"') && html.indexOf('class="lead"') < html.indexOf('class="alm"'), `${label}: the lead sits between the title and the list`);
    has(html, '<ol class="alm" role="list">');
    assert.ok(!html.includes('Worst day so far'), `${label}: two editions are too few for a record line`);
    assert.ok(!/<script/i.test(html));
    has(html, '<a href="../">← Today</a>');
  }
});

// The seeded site has two days; this one has `count`, the extra days being older ones.
const LONG_RUN = { ...cfg, firstEdition: '2026-11-01' };
function rootWithDays(count) {
  const r = copyRoot(root);
  for (let i = 0; i < count - 2; i += 1) {
    const date = `2026-11-${String(14 - i).padStart(2, '0')}`;
    const story = { id: `old${i}`, kind: 'news', cat: 'internet', title: `Cloudflare outage knocks thousands of sites offline, take ${i}`, url: `https://pub0.example/old/${i}`, source: 'Pub A', publishedAt: `${date}T15:00:00.000Z`, firstSeenAt: `${date}T15:00:00.000Z`, outlets: 3, outletNames: PUBS, score: 10 };
    fs.writeFileSync(dayFile(r, date), JSON.stringify({ date, score: 20 + i, fired: ['internet'], bumps: [], change: null, updatedAt: `${date}T23:59:00.000Z`, stories: [story] }));
  }
  return r;
}

test('the record line, "Worst day so far", is on the Almanac only, and waits until there are 7 editions', () => {
  for (const [count, shown] of [[2, false], [6, false], [7, true], [9, true]]) {
    const out = build(rootWithDays(count), { siteUrl: SITE, config: LONG_RUN });
    assert.equal(out.days.length, count);
    assert.equal(read('almanac/index.html', out.dist).includes('Worst day so far'), shown, `${count} editions`);
    assert.ok(!read('index.html', out.dist).includes('Worst day so far'), `${count} editions: never on the homepage`);
  }
  const html = read('almanac/index.html', build(rootWithDays(7), { siteUrl: SITE, config: LONG_RUN }).dist);
  has(html, `<p class="record">Worst day so far: Nov 16, Doom ${latest.score}</p>`);
  assert.ok(html.indexOf('class="record"') < html.indexOf('class="alm"'), 'above the list');
  assert.equal(copy.recordLine({ date: '2026-11-16', score: 71 }, 6), '');
  assert.equal(copy.recordLine({ date: '2026-11-16', score: 71 }, 7), 'Worst day so far: Nov 16, Doom 71');
  assert.equal(copy.recordLine({ date: '2026-11-16', score: 71 }), '', 'no edition count reads as none');
  assert.equal(copy.RECORD_MIN_EDITIONS, 7);
});

test('the homepage shows today and up to six earlier days, then a way to the older ones', () => {
  const seven = build(rootWithDays(7), { siteUrl: SITE, config: LONG_RUN });
  const home7 = read('index.html', seven.dist);
  assert.equal(blocksOf(home7).length, 7);
  has(home7, '<div class="end">');
  has(home7, `<p>${esc(copy.FEED_END)}</p>`);
  has(home7, '<a href="./almanac/">Every day so far →</a>');
  assert.ok(!home7.includes('Older days') && !home7.includes('The Almanac of Almost →'));

  const nine = build(rootWithDays(9), { siteUrl: SITE, config: LONG_RUN });
  const home9 = read('index.html', nine.dist);
  const blocks = blocksOf(home9);
  assert.equal(blocks.length, 7, 'seven blocks, not nine');
  has(blocks[2], '<h2 class="dl">SATURDAY &middot; NOV 14</h2>');
  has(blocks[2], '<p class="ds">Doom Score 20 of 99</p>');
  has(home9, '<p class="end"><a href="./almanac/">Every day so far →</a></p>');
  assert.ok(!home9.includes(esc(copy.FEED_END)), 'and not "that is every day"');
  assert.ok(!home9.includes('NOV 8') && !home9.includes('NOV 9'), 'the two oldest days are not on the homepage');
  assert.equal((read('almanac/index.html', nine.dist).match(/class="al"/g) || []).length, 9, 'the Almanac has all nine');
  assert.ok(fs.existsSync(path.join(nine.dist, 'day', '2026-11-08', 'index.html')), 'and each has its own page');
  auditSite(nine.dist, { label: 'nine days' });
});

test('a new day with nothing filed yet shows "Nothing new yet today." and stays out of the Almanac and the feed', () => {
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => {
    l.etDate = '2026-11-17';
    l.buildTime = '2026-11-17T05:30:00.000Z';
    l.stories = [];
    l.fired = [];
    l.bumps = [];
    l.score = 11;
    l.change = null;
  });
  const out = buildAt(r);
  auditSite(out.dist, { label: 'midnight' });
  const home = read('index.html', out.dist);
  const [today, yesterday] = blocksOf(home);
  assert.ok(!today.includes('class="sec"') && !today.includes('class="rows"'), 'no line over rows that are not there');
  has(today, '<p class="empty">Nothing new yet today.</p>');
  assert.ok(!today.includes('class="plus"'));
  has(yesterday, '<h2 class="dl">YESTERDAY &middot; MONDAY, NOV 16</h2>');
  assert.deepEqual(factsIn(yesterday).map((f) => f.text), ED16.items.map((i) => i.line), 'yesterday keeps its edition');
  assert.equal(headlineOf(home), copy.subline(11), 'the ladder line over the empty day');
  assert.deepEqual(almanacRowsOf(read('almanac/index.html', out.dist)).map((row) => row[0]), ['../day/2026-11-16/', '../day/2026-11-15/']);
  assert.equal([].concat(new XMLParser().parse(read('feed.xml', out.dist)).rss.channel.item).length, 2);
});

// ---- the feed ----------------------------------------------------------------------------------------------------------------------

test('the feed is valid RSS: one item per day, the headline for a title, the lines in the body, links absolute, no repository link', () => {
  for (const [label, base, titles] of [
    ['editions', edDist, [ED16.headline, ED15.headline]],
    ['plain headlines', dist, [copy.subline(latest.score), copy.subline(11)]],
  ]) {
    const xml = read('feed.xml', base);
    assert.equal(XMLValidator.validate(xml), true);
    const items = [].concat(new XMLParser().parse(xml).rss.channel.item);
    assert.deepEqual(items.map((i) => i.link), [`${SITE}/day/2026-11-16/`, `${SITE}/day/2026-11-15/`], label);
    assert.deepEqual(items.map((i) => i.title), titles, label);
    assert.ok(!/github\.com/i.test(xml));
    assert.ok(!xml.includes('<img src=x') && !xml.includes('<script>alert'), `${label}: hostile text stays inert in the feed`);
  }
  const first = [].concat(new XMLParser().parse(read('feed.xml', edDist)).rss.channel.item)[0];
  for (const item of ED16.items) assert.ok(first.description.includes(esc(item.line)), `the body has: ${item.line}`);
  assert.ok(first.description.includes(`<p>Mon, Nov 16 · Doom Score ${latest.score} of 99</p>`), 'the first line reads like the page');
  assert.ok(!first.description.includes('/99'), 'no fraction');
  assert.ok(first.description.includes(`<a href="${new URL(ED16.items[0].url).href}">Read it</a>`), 'each line links its story');
});

// ---- the first words and the check -------------------------------------------------------------------------------------------

test('the subline ladder breaks exactly where the spec says, and every line is two plain sentences or so and ends with "Still here."', () => {
  const quiet = 'A quiet day in the news. Suspiciously quiet. Still here.';
  const ladder = [
    [0, quiet], [19, quiet],
    [20, 'A few small things went wrong today. Still here.'], [39, 'A few small things went wrong today. Still here.'],
    [40, 'The usual number of things went wrong today. Still here.'], [59, 'The usual number of things went wrong today. Still here.'],
    [60, 'More went wrong today than usual. Still here.'], [79, 'More went wrong today than usual. Still here.'],
    [80, 'A lot went wrong today. Still here.'], [94, 'A lot went wrong today. Still here.'],
    [95, 'Nearly everything went wrong today. Still here.'], [99, 'Nearly everything went wrong today. Still here.'],
  ];
  for (const [score, line] of ladder) assert.equal(copy.subline(score), line, String(score));
  assert.equal(copy.subline('nope'), quiet);
  assert.deepEqual(copy.LADDER.map(([from]) => from), [0, 20, 40, 60, 80, 95], 'the same thresholds as before');
  for (const [, line] of copy.LADDER) {
    assert.ok(line.endsWith(' Still here.'), `"${line}" ends with Still here.`);
    assert.ok(!line.includes(EM) && !line.includes(EN) && !line.includes(' - '), `"${line}" has no dash`);
    assert.ok(!/[!;:]/.test(line), `"${line}" is plain`);
    assert.ok(line.length <= cfg.edition.headlineMax, `"${line}" fits the headline limit`);
    assert.ok(firstSentence(line).length < line.length, `"${line}" has a first sentence the card can show alone`);
  }
});

test('the home page says what section 9 says', () => {
  const home = read('index.html');
  has(home, '<title>Did the world end today? ALMOST.</title>');
  has(home, `<meta name="description" content="${esc(copy.DESCRIPTION)}">`);
  assert.equal(copy.DESCRIPTION, "Live coverage of the end of the world, which keeps not happening. Today's near misses, ranked from most world-ending to least. Checked every 15 minutes.");
  assert.equal(copy.QUIET_DESCRIPTION, "Today's top stories and a 0-99 Doom Score. Checked every 15 minutes.");
  for (const text of [copy.DESCRIPTION, copy.QUIET_DESCRIPTION]) assert.ok(text.length <= 160, `${text.length} characters, short enough for a search result`);
  assert.equal(copy.TAGLINE, 'Live coverage of the end of the world, which keeps not happening.');
  assert.equal(copy.COMMENT, "If the world has ended and this still says ALMOST., sorry. We'll update it when we're back.");
  assert.ok(home.startsWith(`<!doctype html>\n<!-- ${copy.COMMENT} -->\n`), 'the comment under the doctype');
  has(home, '<p class="tagline">Live coverage of the end of the world, which keeps not happening.</p>');
  assert.ok(!home.includes('Worst day so far'), 'two editions are too few for a record line');
});

test('tapping ALMOST. runs the six lines from the spec, with the real headline count', () => {
  const lines = JSON.parse(attr(read('index.html'), 'data-lines'));
  assert.ok(latest.headlinesRead > 0);
  assert.deepEqual(lines, [
    'Checking the sky...',
    'Pinging the internet... it pinged back.',
    'Counting continents... 7. Good.',
    'Asking the sun to take it easy...',
    `Skimming ${latest.headlinesRead.toLocaleString('en-US')} headlines...`,
    "Confirming you're still here...",
  ]);
  assert.equal(copy.checkLines(1234)[4], 'Skimming 1,234 headlines...');
  assert.match(read('index.html'), /<button class="vbox" type="button" data-act="check"><span class="verdict" id="verdict">ALMOST\.<\/span>/, 'ALMOST. is the button');
});

test('the stale line appears when the newest good read is more than two hours old, and not before, and it names the time in Eastern', () => {
  const stale = (minutes) => {
    const r = copyRoot(root);
    edit(latestFile(r), (l) => (l.lastSuccessAt = new Date(Date.parse(l.buildTime) - minutes * 60000).toISOString()));
    return read('index.html', buildAt(r).dist);
  };
  const said = (clock) => esc(`Last checked ${clock}. That's on us, not the world.`);
  const late = stale(210); // built 5:30 PM Eastern, last good read 2:00 PM
  assert.match(late, /<p class="stale" id="stale" data-template="[^"]*">/);
  assert.ok(late.includes(`">${said('2:00 PM ET')}</p>`), 'three and a half hours late says the clock time of the last good read');
  assert.ok(stale(121).includes(`">${said('3:29 PM ET')}</p>`), 'two hours and a bit says its clock time too');
  assert.match(stale(120), /<p class="stale" id="stale" data-template="[^"]*" hidden><\/p>/);
  assert.match(read('index.html'), /<p class="stale" id="stale" data-template="[^"]*" hidden><\/p>/);
  assert.match(late, /data-template="Last checked \{time\}\. That&#39;s on us, not the world\."/, 'the page script fills the same sentence in');
  assert.equal(copy.staleLine(Date.parse('2026-11-16T22:30:00Z')), "Last checked 5:30 PM ET. That's on us, not the world.");
  assert.ok(!/hours? ago|We haven/.test(late), 'no count of hours, no "we haven\'t"');
  assert.ok(!/Probably us|went quiet/.test(late), 'the old joke is gone');
  // a past day was finished long ago, so it never says we have not checked
  const r = copyRoot(root);
  edit(latestFile(r), (l) => (l.lastSuccessAt = new Date(Date.parse(l.buildTime) - 600 * 60000).toISOString()));
  assert.ok(!/Last checked \d/.test(read('day/2026-11-15/index.html', buildAt(r).dist)));
});

test('the 404 says its line and links home by the site address', () => {
  const html = read('404.html');
  assert.ok(html.includes(`<h1>${esc(copy.NOT_FOUND_LINE)}</h1>`));
  assert.equal(copy.NOT_FOUND_LINE, "This page ended. The world didn't.");
  assert.ok(html.includes(`<a href="${SITE}/">Back to today</a>`));
  assert.ok(!/<script/i.test(html));
  assert.ok(html.includes('name="robots" content="noindex"'));
});

test('the About page says what the site does in plain words, and Claude is named plainly, in the credit and in the status pages we watch', () => {
  const about = read('about/index.html');
  for (const needle of [
    'We leave out headlines about people being killed, hurt or attacked.',
    '<h2 id="doom-score">The Doom Score</h2>',
    'Where it comes from',
    'Quiet cards and quiet mode',
    'We read the news and watch the sky and the internet: asteroids, solar storms, earthquakes, and the big status pages.',
    'It comes on when a deadly disaster takes over the news, or when someone switches it on by hand.',
    'We show headlines and links only. Publishers who want a headline removed can DM <a href="https://x.com/thelpdrive" target="_blank" rel="noopener">@thelpdrive</a> on X.',
    'Built by <a href="https://x.com/thelpdrive" target="_blank" rel="noopener">@thelpdrive</a> with Claude, an AI. Claude writes each day\'s headline and the short line on each story, from that day\'s headlines. It can get things wrong, so every line links to its source.',
    'The Doom Score is a number from 0 to 99. It is just adding, with no secret formula.',
    'Each category that counts adds 6 points.',
    'The lowest score is 11, because there is always something going on.',
    'The highest is 99, because it is never 100.',
  ]) assert.ok(about.includes(needle), needle);
  assert.ok(/<a [^>]*>Claude<\/a>/.test(about), 'the status pages we watch are listed with Claude among them');
  for (const word of ['vital', 'Vital', 'bingo', 'Bingo', 'mass-casualty', 'nobody is doing on purpose']) assert.ok(!about.includes(word), word);
  assert.ok(!/a popular AI chatbot/i.test(about + read('index.html')), 'no stand-in name');
  for (const rel of ['almanac/index.html', '404.html', 'feed.xml', 'day/2026-11-15/index.html']) assert.ok(!/claude/i.test(read(rel)), `${rel} does not say Claude`);
});

test('the About page: every fact the Doom Score runs on is there in plain words, the numbers come from the code, and the time and the ranking are explained', () => {
  const about = read('about/index.html');
  const d = cfg.doom;
  // the numbers are the ones the code uses, so the page cannot drift from the rule
  const bullets = [...about.matchAll(/<li>((?:A space storm|An earthquake|An asteroid|A ground stop|Any big website)[^<]*)<\/li>/g)].map((m) => unesc(m[1]));
  assert.deepEqual(bullets, [
    `A space storm of Kp ${d.kp.at} or more: +${d.kp.points} (Kp ${d.kp.bigAt} or more: +${d.kp.bigPoints} instead)`,
    `An earthquake of magnitude ${d.quake.at} or more: +${d.quake.points} (magnitude ${d.quake.bigAt} or more: +${d.quake.bigPoints} instead)`,
    'An asteroid passing closer than the Moon, in the last day or the next two days: +8 (closer than halfway to the Moon: +15 instead)',
    `A ground stop at a major hub airport: +${d.faa.hubPoints} (a ground stop for the whole country: +${d.faa.nationwidePoints} instead)`,
    `Any big website in a major outage: +${d.status.points}`,
  ]);
  assert.equal(d.asteroid.points, 8);
  assert.equal(d.asteroid.closePoints, 15);
  assert.equal(d.asteroid.withinLd, 1);
  assert.equal(d.asteroid.closeLd, 0.5);
  assert.deepEqual([cfg.signals.asteroidWindow.pastHours, cfg.signals.asteroidWindow.nextHours], [24, 48], 'the window the About page names is the one the asteroid reader uses');
  // the sentence that says when a category counts
  assert.ok(about.includes(`A category counts when ${d.publishersToFire} or more different publishers have a headline about it in the last 24 hours.`));
  for (const fact of ['a ground stop from the FAA (planes must stay on the ground)', 'an asteroid that passes closer than the Moon', 'a space storm of Kp 5 or more', 'an X-class flare alert from the Sun', 'an earthquake of magnitude 6 or more', 'a big website that says it is in a major outage']) assert.ok(about.includes(fact), fact);
  // the section has its own anchor, and the time and the ranking are explained
  assert.equal((about.match(/id="doom-score"/g) || []).length, 1);
  assert.ok(about.indexOf('id="doom-score"') < about.indexOf('Days run midnight to midnight'), 'the time note is in the Doom Score section');
  assert.ok(about.includes('<p>Days run midnight to midnight, Eastern time. Every time on this site is Eastern.</p>'));
  assert.ok(about.includes('<h2>How we rank</h2>'));
  assert.ok(about.includes("<p>Each day&#39;s list goes from most world-ending to least: how many people it could reach, how much of the world, and how close it came.</p>"));
  assert.ok(about.indexOf('How we rank') < about.indexOf('Where it comes from'));
  assert.ok(about.includes('When people or homes are hurt, or likely hurt, it also links to a charity: the Red Cross for a place in the United States, or the international Red Cross and Red Crescent for a place in another country.'), 'the donate rule the cards follow');
  // plain words: none of the long ones the first version used
  for (const word of ['fires when', 'arithmetic', 'instrument trips', 'lunar distance', 'status page in major outage', 'inside 1']) assert.ok(!about.includes(word), `"${word}" is gone`);
  // and a week that is not the default: the bullets follow the config
  const odd = { ...cfg, doom: { ...cfg.doom, perCategory: 7, floor: 9, cap: 98 }, signals: { ...cfg.signals, asteroidWindow: { ...cfg.signals.asteroidWindow, pastHours: 12, nextHours: 72 } } };
  const r = copyRoot(root);
  const page = read('about/index.html', build(r, { siteUrl: SITE, config: { ...odd, firstEdition: '2026-11-14' } }).dist);
  assert.ok(page.includes('Each category that counts adds 7 points. The lowest score is 9') && page.includes('The highest is 98'));
  assert.ok(page.includes('in the last 12 hours or the next three days'), 'the window reads from the code');
});

// The stylesheet of a page, as its inlined text. A rule is `selector{declarations}`.
const sheetOf = (html) => html.match(/<style>([\s\S]*?)<\/style>/)[1];
const rulesOf = (sheet) => [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
const ruleFor = (sheet, selector) => {
  const hit = rulesOf(sheet).find((r) => r.selector === selector);
  assert.ok(hit, `the style sheet has ${selector}`);
  return hit.body;
};

test('design tokens: paper, ink and one red, League Gothic for the big type, Newsreader for the rest, and no other font', () => {
  assert.deepEqual([PAPER, INK, HOT, MUTE, LINE], ['#F4EFE4', '#171512', '#C8102E', '#6B655B', '#D8D1C2']);
  const home = read('index.html');
  const sheet = sheetOf(home);
  has(sheet, ':root{--bg:#F4EFE4;--ink:#171512;--hot:#C8102E;--mute:#6B655B;--line:#D8D1C2;');
  assert.ok(sheet.includes('color-scheme:light') && !/prefers-color-scheme/.test(sheet), 'light only');
  assert.ok(sheet.includes('html{background:var(--bg);color:var(--ink);'), 'ink on paper');
  has(home, '<meta name="theme-color" content="#F4EFE4">');
  has(home, '<meta name="color-scheme" content="light">');
  // the fonts: League Gothic for the display type, Newsreader 400 and 500 for the rest
  has(sheet, '@font-face{font-family:"League Gothic";src:url(./assets/leaguegothic.woff2) format("woff2");font-weight:400;font-style:normal;font-display:swap}');
  has(sheet, '@font-face{font-family:Newsreader;src:url(./assets/newsreader-400.woff2) format("woff2");font-weight:400;font-style:normal;font-display:swap}');
  has(sheet, '@font-face{font-family:Newsreader;src:url(./assets/newsreader-500.woff2) format("woff2");font-weight:500;font-style:normal;font-display:swap}');
  assert.equal((sheet.match(/font-display:swap/g) || []).length, 3, 'text shows at once, in a fallback, while a font loads');
  assert.equal((sheet.match(/@font-face/g) || []).length, 3, 'three font files and no more');
  assert.ok(read('day/2026-11-16/index.html').includes('url(../../assets/leaguegothic.woff2)'), 'the fonts are relative to the page, two folders down too');
  for (const gone of ['Anton', 'anton.woff2', 'system-ui', 'ui-monospace', '-apple-system', 'BlinkMacSystemFont', 'Helvetica', 'Roboto']) assert.ok(!sheet.includes(gone), `${gone} is not in the style sheet`);
  assert.ok(!/fonts\.(?:googleapis|gstatic)/.test(home), 'no font comes from another site');
  // the two files the first screen needs most are preloaded
  assert.deepEqual(
    [...home.matchAll(/<link rel="preload" href="([^"]*)" as="font" type="font\/woff2" crossorigin>/g)].map((m) => m[1]),
    ['./assets/leaguegothic.woff2', './assets/newsreader-500.woff2'],
  );
  assert.deepEqual(
    [...read('day/2026-11-16/index.html').matchAll(/<link rel="preload" href="([^"]*)"/g)].map((m) => m[1]),
    ['../../assets/leaguegothic.woff2', '../../assets/newsreader-500.woff2'],
  );
  // the things that went with the old look are gone
  for (const old of ['.n40{', '.go{', '.sh{', '.mast', '.hl{', '.pulse', '@keyframes pulse', 'border-radius:999px', 'border-radius:14px', 'border-radius:12px', '.cta', '.em{', '.sn{', '.sc{']) assert.ok(!sheet.includes(old), `${old} is gone`);
  // a font on every page: the 404 reads the two it needs from the site's own address
  const css404Text = css404(SITE);
  assert.ok(css404Text.includes(`url(${SITE}/assets/leaguegothic.woff2)`) && css404Text.includes(`url(${SITE}/assets/newsreader-500.woff2)`));
  assert.ok(css404Text.includes(`background:${PAPER}`) && css404Text.includes(`color:${INK}`), 'the 404 is on paper too');
});

test('the type and the spacing are the ones the design names', () => {
  const sheet = sheetOf(read('index.html'));
  // the first screen
  has(ruleFor(sheet, '.hero'), 'max-width:600px');
  has(ruleFor(sheet, '.hero'), 'padding:24px 20px 36px');
  has(ruleFor(sheet, '.q'), 'font:400 26px/1.1 var(--disp)');
  has(ruleFor(sheet, '.when'), 'margin-top:6px');
  has(ruleFor(sheet, '.when'), 'font:400 14px/1.5 var(--text)');
  has(ruleFor(sheet, '.when'), 'border-bottom:1px solid var(--line)');
  has(ruleFor(sheet, '.vbox'), 'margin:8px 0 0');
  has(ruleFor(sheet, '.verdict'), 'font-size:calc(100cqw / 2.31)');
  has(ruleFor(sheet, '.deck'), 'font:500 20px/1.35 var(--text)');
  has(ruleFor(sheet, '.deck'), 'max-width:330px');
  has(ruleFor(sheet, '.deck'), 'margin:14px auto 0');
  has(ruleFor(sheet, '.deck'), 'text-wrap:balance');
  has(ruleFor(sheet, '.doom'), 'margin-top:20px');
  has(ruleFor(sheet, '.hero'), 'padding:24px 20px 36px');
  has(ruleFor(sheet, '.meter'), 'height:3px');
  has(ruleFor(sheet, '.meter'), 'border-radius:0');
  assert.ok(ruleFor(sheet, '.meter::-webkit-progress-value').includes('border-radius:0'), 'a square meter in WebKit too');
  has(ruleFor(sheet, '.scale'), 'font:400 14px/1.4 var(--text)');
  // the rows
  has(ruleFor(sheet, '.dl,.sec'), 'font:400 22px/1.1 var(--disp)');
  has(ruleFor(sheet, '.rows'), 'margin-top:14px');
  has(ruleFor(sheet, '.row'), 'grid-template-columns:44px minmax(0,1fr)');
  has(ruleFor(sheet, '.row'), 'column-gap:14px');
  has(ruleFor(sheet, '.row'), 'padding:18px 0');
  has(ruleFor(sheet, '.row+.row'), 'border-top:1px solid var(--line)');
  has(ruleFor(sheet, '.rn'), 'font:400 40px/1 var(--disp)');
  has(ruleFor(sheet, '.tag'), 'font:500 12px/1.5 var(--text)');
  has(ruleFor(sheet, '.tag'), 'letter-spacing:.08em');
  has(ruleFor(sheet, '.txt'), 'font:400 18px/1.55 var(--text)');
  has(ruleFor(sheet, '.src'), 'font:400 15px/1.4 var(--text)');
  has(ruleFor(sheet, '.src'), 'color:var(--mute)');
  has(ruleFor(sheet, '.src'), 'text-decoration:underline');
  has(ruleFor(sheet, '.dh'), 'font:500 18px/1.35 var(--text)');
  has(ruleFor(sheet, '.wrap'), 'max-width:600px');
  has(ruleFor(sheet, '.wrap'), 'padding:0 20px');
  // the body text is never above 19px: no rule on the page sets a Newsreader size past it, except the deck (20px) and the lede on the About page
  const sizes = [...sheet.matchAll(/font:(?:400|500) (\d+)px\/[\d.]+ var\(--text\)/g)].map((m) => Number(m[1]));
  assert.ok(sizes.length >= 10 && Math.max(...sizes) === 20, `Newsreader sizes: ${[...new Set(sizes)].sort((a, b) => a - b)}`);
  assert.equal(sizes.filter((n) => n > 19).length, 2, 'the deck and the About lede are the only two above 19px');
  // a button is an ink fill or a 1px ink outline with a 2px corner, and never a pill
  has(ruleFor(sheet, '.btn'), 'border-radius:2px');
  has(ruleFor(sheet, '.btn'), 'min-height:48px');
  has(ruleFor(sheet, '.btn'), 'background:var(--ink)');
  has(ruleFor(sheet, '.more summary'), 'border:1px solid var(--ink)');
  assert.ok(!/border-radius:(?:[3-9]|\d\d)/.test(sheet), 'no corner is rounder than 2px');
  assert.ok(!/box-shadow|text-shadow|linear-gradient|radial-gradient|backdrop-filter/.test(sheet), 'flat: no shadows and no gradients');
});

test('the red is used in three places only: the Doom Score number, the meter fill, and the number and kicker of the closest call', () => {
  const sheet = sheetOf(read('index.html'));
  assert.equal(sheet.split(HOT).length - 1, 1, 'the red is written once, as the variable');
  const using = rulesOf(sheet).filter((r) => r.body.includes('var(--hot)')).map((r) => r.selector).sort();
  assert.deepEqual(using, ['.doom .n', '.meter', '.meter::-webkit-progress-value', '.meter::-moz-progress-bar', '.row.best:not(.quiet) .rn', '.row.best:not(.quiet) .tag'].sort(), 'only these rules take the red');
  // and the closest call is red only when it is a closest call: a quiet row, or a quiet page, is not
  assert.ok(sheet.includes('.row.best:not(.quiet) .rn{color:var(--hot)}') && sheet.includes('.row.best:not(.quiet) .tag{color:var(--hot)}'));
  assert.ok(!sheet.includes('.row.best .rn{color:var(--hot)}'), 'a quiet row is not red');
  // a quiet page keeps the same rules and has the variable set to ink, so no red can show
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => (l.quiet = { ...l.quiet, quiet: true, note: '' }));
  const quiet = sheetOf(read('index.html', buildAt(r).dist));
  assert.ok(!quiet.includes(HOT) && quiet.includes(`--hot:${INK}`), 'a quiet build never prints the red');
  assert.deepEqual(rulesOf(quiet).filter((x) => x.body.includes('var(--hot)')).map((x) => x.selector).sort(), using, 'the same rules');
  // no page prints the red anywhere but its style sheet
  const bare = read('index.html', edDist).replace(/<style>[\s\S]*?<\/style>/, '');
  assert.ok(!bare.includes(HOT), 'the red is not in the markup');
});

// Every file we wrote that draws or styles something, read as text.
function authored(dirRel, pattern) {
  const out = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (pattern.test(name)) out.push(full);
    }
  })(path.join(REPO, dirRel));
  return out;
}

test('no color of the old look is left in scripts/ or assets/: only the five of the new one', () => {
  const OLD = ['#0B0B0F', '#F2EFE8', '#FF6A00', '#FF8230', '#6A6A74', '#7A7A84', '#9A9AA3', '#A3A3AC', '#8C8C94', '#5A2E10', '#34343E', '#2A2A33', '#24242C', '#15151B', '#000'];
  const FIVE = new Set([PAPER, INK, HOT, MUTE, LINE].map((c) => c.toLowerCase()));
  const files = [...authored('scripts', /\.(?:mjs|js|json|css|svg|html)$/), ...authored('assets', /\.(?:js|css|svg|json|html)$/)];
  assert.ok(files.length >= 20, `${files.length} files looked at`);
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const where = path.relative(REPO, file);
    for (const hex of text.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g) || []) {
      assert.ok(!OLD.some((old) => old.toLowerCase() === hex.toLowerCase()), `${where} still has ${hex} from the old look`);
      assert.ok(FIVE.has(hex.toLowerCase()), `${where} uses ${hex}, which is not one of the five`);
    }
    assert.ok(!/\bAnton\b/.test(text), `${where} still names Anton`);
  }
  // the font files of the old look are gone, and the two new families come with their licenses
  const fonts = fs.readdirSync(path.join(REPO, 'assets', 'fonts')).sort();
  assert.deepEqual(fonts, ['LeagueGothic-Regular.ttf', 'Newsreader-Medium.ttf', 'OFL-LeagueGothic.txt', 'OFL-Newsreader.txt', 'leaguegothic.woff2', 'newsreader-400.woff2', 'newsreader-500.woff2']);
  for (const license of ['OFL-LeagueGothic.txt', 'OFL-Newsreader.txt']) assert.ok(/SIL OPEN FONT LICENSE/i.test(fs.readFileSync(path.join(REPO, 'assets', 'fonts', license), 'utf8')), `${license} is the license text`);
});

test('robots, sitemap, manifest and the icons', () => {
  assert.equal(read('robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
  const locs = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, [`${SITE}/`, `${SITE}/almanac/`, `${SITE}/about/`, `${SITE}/day/2026-11-16/`, `${SITE}/day/2026-11-15/`]);
  const manifest = readJson(path.join(dist, 'site.webmanifest'));
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.background_color, '#F4EFE4');
  assert.equal(manifest.theme_color, '#F4EFE4');
  // the icons: an ink A with a red period on paper, drawn from the font's own outlines so no font is needed
  const icon = read('favicon.svg');
  assert.ok(icon.includes(`fill="${PAPER}"`) && icon.includes(`fill="${INK}"`) && icon.includes(`fill="${HOT}"`), 'paper, an ink A and a red period');
  assert.ok(!icon.includes('<text') && !icon.includes('font-family'), 'outlines, not text');
  assert.equal(icon, faviconSvg());
  assert.ok(!faviconSvg({ rounded: false }).includes('rx='), 'the apple icon is square, the system rounds it');
  assert.deepEqual(pngSize(path.join(dist, 'apple-touch-icon.png')), [180, 180]);
});

// ---- one date --------------------------------------------------------------------------------------------------------------------------

test('one date everywhere: the edition\'s Eastern date, whatever the machine clock or time zone says', () => {
  const was = process.env.TZ;
  try {
    for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Tokyo', 'America/Los_Angeles']) {
      process.env.TZ = tz;
      assert.equal(copy.rowDate('2026-11-16'), 'Mon, Nov 16', tz);
      assert.equal(copy.shortDate('2026-11-16'), 'Nov 16', tz);
      assert.equal(copy.longDate('2026-11-16'), 'November 16, 2026', tz);
      assert.equal(copy.weekdayDate('2026-11-16'), 'Monday, Nov 16', tz);
      assert.equal(copy.dayLabel('2026-11-15', '2026-11-16').head, 'YESTERDAY', tz);
      assert.equal(copy.dayLabel('2026-11-14', '2026-11-16').rest, 'NOV 14', tz);
    }
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
  // 10:40 pm Eastern on the 16th is already the 17th in UTC; the page still says the 16th.
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => {
    l.buildTime = '2026-11-17T03:40:00.000Z';
    l.etDate = '2026-11-16';
  });
  const home = read('index.html', buildAt(r).dist);
  assert.match(home, /<p class="when">Mon, Nov 16(?: · Updated [^<]*)?<\/p>/);
  assert.equal(attr(home, 'data-share-full').split('\n')[3].slice(0, 11), 'Mon, Nov 16');
  assert.ok(!home.includes('Nov 17'), 'no UTC date on the page');
  // Nothing on the page or in the script reads the visitor's own calendar date.
  assert.ok(!home.includes('data-local'));
  const code = fs.readFileSync(path.join(REPO, 'assets', 'app.js'), 'utf8');
  for (const token of ['localDate', 'toLocaleDateString', 'getDate(', 'getFullYear', 'getMonth', 'data-local']) assert.ok(!code.includes(token), token);
  assert.ok(code.includes("'America/New_York'"), 'the only calendar the script uses is Eastern');
});

// ---- the page script ---------------------------------------------------------------------------------------------------------------

// The page script loaded outside a browser. `globals` stands in for what a browser would give it.
function pageScript(globals = {}) {
  const sandbox = { module: { exports: {} }, ...globals };
  vm.runInNewContext(fs.readFileSync(path.join(REPO, 'assets', 'app.js'), 'utf8'), sandbox);
  return sandbox.module.exports;
}

test('the page and its script agree: every hook the script reads is on the page, and every share button sits in a block with its share text', () => {
  const code = fs.readFileSync(path.join(REPO, 'assets', 'app.js'), 'utf8');
  for (const [label, base] of [['editions', edDist], ['plain headlines', dist]]) {
    const home = read('index.html', base);
    for (const hook of ['id="hero"', 'id="verdict"', 'id="check"', 'id="said"', 'id="stale"', 'id="main"', '<footer>', 'data-lines="', 'data-act="check"', 'data-act="share"']) assert.ok(home.includes(hook), `${label}: ${hook}`);
    for (const name of ['root', 'live', 'build', 'success', 'quiet', 'date', 'page']) assert.ok(new RegExp(`<html [^>]*data-${name}="`).test(home), `${label}: data-${name}`);
    for (const once of ['id="main"', '<footer>', 'id="hero"', 'id="verdict"']) assert.equal(home.split(once).length - 1, 1, `${label}: ${once} once, so the page can be swapped in place`);
    assert.match(home, /<main id="main" data-share-text="[^"]*" data-share-full="[^"]*" data-share-url="[^"]*" data-build="/, `${label}: Share today reads the main block`);
    const [today, earlier, ...rest] = blocksOf(home);
    assert.equal(rest.length, 0);
    assert.ok(today.includes('data-share-full="') && today.includes('data-share-text="') && today.includes('data-share-url="'), `${label}: today's block carries its own share text`);
    assert.equal((today.match(/data-act="share"/g) || []).length, 1, `${label}: and its one button`);
    assert.ok(!earlier.includes('data-act="share"') && !earlier.includes('data-share-full'), `${label}: an earlier day has no button, so no share text; its own page has both`);
    assert.equal((home.match(/data-act="share"/g) || []).length, 1, `${label}: one share button on the page`);
    assert.equal((home.match(/data-act="check"/g) || []).length, 1, `${label}: ALMOST. is the one check button`);
  }
  for (const token of ["'[data-share-full]'", "'data-share-text'", "'data-share-full'", "'data-share-url'", "'#main'", "'#hero'", "'#verdict'", "'#check'", "'#said'", "'#stale'", "'data-lines'", "'data-template'"]) assert.ok(code.includes(token), `app.js reads ${token}`);
  assert.ok(!code.includes('data-since'), 'the page no longer carries a ticking "checked" time, so the script does not look for one');
  const day = read('day/2026-11-16/index.html', edDist);
  for (const hook of ['id="hero"', 'id="main"', 'data-live="1"', 'data-page="day"']) assert.ok(day.includes(hook), `a day page: ${hook}`);
  assert.ok(day.includes('<script src="../../assets/app.js" defer></script>'), 'a day page loads the script from two folders up');
  assert.ok(read('index.html', edDist).includes('<script src="./assets/app.js" defer></script>'));
  for (const rel of ['about/index.html', 'almanac/index.html']) assert.ok(!/<script/i.test(read(rel, edDist)), `${rel} needs no script`);
});

test('page script: the Eastern clock time reads exactly as the server writes it, in winter, in summer and across the clock changes', () => {
  const { etClock } = pageScript();
  const at = (iso) => Date.parse(iso);
  const cases = [
    ['2026-11-17T11:12:00Z', '6:12 AM ET'],
    ['2026-11-17T05:00:00Z', '12:00 AM ET'],
    ['2026-11-17T04:59:00Z', '11:59 PM ET'],
    ['2026-11-17T17:00:00Z', '12:00 PM ET'],
    ['2026-11-17T17:05:00Z', '12:05 PM ET'],
    ['2026-11-16T22:30:00Z', '5:30 PM ET'],
    ['2026-07-04T16:05:00Z', '12:05 PM ET'],
    ['2026-07-04T04:00:00Z', '12:00 AM ET'],
    ['2026-03-08T06:59:59Z', '1:59 AM ET'],
    ['2026-03-08T07:00:00Z', '3:00 AM ET'],
    ['2026-11-01T05:59:59Z', '1:59 AM ET'],
    ['2026-11-01T06:00:00Z', '1:00 AM ET'],
  ];
  for (const [iso, want] of cases) {
    assert.equal(copy.etClock(at(iso)), want, `the server: ${iso}`);
    assert.equal(etClock(at(iso)), want, `the page script: ${iso}`);
  }
  // one every 37 minutes through a year and a bit, which crosses both clock changes: the two always agree
  let count = 0;
  for (let ms = at('2026-01-01T00:00:00Z'); ms < at('2027-02-01T00:00:00Z'); ms += 37 * 60000) {
    const server = copy.etClock(ms);
    assert.match(server, /^(?:[1-9]|1[0-2]):[0-5]\d (?:AM|PM) ET$/, server);
    assert.equal(etClock(ms), server, new Date(ms).toISOString());
    count += 1;
  }
  assert.ok(count > 14000, `${count} instants`);
  // a number string reads like the number, and anything that is not a time reads as nothing, on both sides
  assert.equal(etClock(String(at('2026-11-17T11:12:00Z'))), '6:12 AM ET');
  assert.equal(copy.etClock(String(at('2026-11-17T11:12:00Z'))), '6:12 AM ET');
  for (const bad of [Number.NaN, undefined, null, '', true, false, 'soon', {}, Infinity, -Infinity, 8.64e15 + 1]) {
    assert.equal(etClock(bad), '', `script: ${String(bad)}`);
    assert.equal(copy.etClock(bad), '', `server: ${String(bad)}`);
  }
  // the machine's own time zone changes nothing
  const was = process.env.TZ;
  try {
    for (const tz of ['Pacific/Kiritimati', 'Asia/Tokyo', 'America/Los_Angeles', 'UTC']) {
      process.env.TZ = tz;
      assert.equal(copy.etClock(at('2026-11-17T11:12:00Z')), '6:12 AM ET', tz);
      assert.equal(etClock(at('2026-11-17T11:12:00Z')), '6:12 AM ET', tz);
    }
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
  // "Updated 6:12 AM ET" and the stale line use the same time
  assert.equal(copy.updatedText(at('2026-11-17T11:12:00Z')), 'Updated 6:12 AM ET');
  assert.equal(copy.updatedText('soon'), '');
  assert.equal(copy.staleLine(at('2026-11-17T11:12:00Z')), "Last checked 6:12 AM ET. That's on us, not the world.");
  assert.equal(copy.STALE_TEMPLATE.replace('{time}', etClock(at('2026-11-17T11:12:00Z'))), copy.staleLine(at('2026-11-17T11:12:00Z')), 'the page script fills the same sentence the server writes');
});

test('the RSS dates are Eastern with their real offset, the sitemap dates are Eastern days', () => {
  const at = (iso) => Date.parse(iso);
  assert.equal(copy.rfc822ET(at('2026-11-17T10:55:10Z')), 'Tue, 17 Nov 2026 05:55:10 -0500');
  assert.equal(copy.rfc822ET(at('2026-07-04T16:00:00Z')), 'Sat, 04 Jul 2026 12:00:00 -0400', 'summer is -0400');
  assert.equal(copy.rfc822ET(at('2026-03-08T06:59:59Z')), 'Sun, 08 Mar 2026 01:59:59 -0500');
  assert.equal(copy.rfc822ET(at('2026-03-08T07:00:00Z')), 'Sun, 08 Mar 2026 03:00:00 -0400', 'the clocks go forward');
  assert.equal(copy.rfc822ET(at('2026-11-01T05:59:59Z')), 'Sun, 01 Nov 2026 01:59:59 -0400');
  assert.equal(copy.rfc822ET(at('2026-11-01T06:00:00Z')), 'Sun, 01 Nov 2026 01:00:00 -0500', 'and back');
  assert.equal(copy.rfc822ET(at('2026-12-31T23:59:59Z')), 'Thu, 31 Dec 2026 18:59:59 -0500', 'the weekday and the date are the Eastern ones');
  assert.equal(copy.rfc822ET(at('2027-01-01T04:59:59Z')), 'Thu, 31 Dec 2026 23:59:59 -0500', 'five hours behind UTC, so still the old year');
  for (const bad of [Number.NaN, undefined, null, '', 'soon', true]) assert.equal(copy.rfc822ET(bad), '', String(bad));
  // every date reads back as the same instant, to the second
  for (let ms = at('2026-01-01T00:00:00Z'); ms < at('2027-01-01T00:00:00Z'); ms += 3 * 3600e3 + 1234) assert.equal(Date.parse(copy.rfc822ET(ms)), Math.floor(ms / 1000) * 1000, new Date(ms).toISOString());
  // in the feed
  for (const [label, base] of [['editions', edDist], ['plain headlines', dist]]) {
    const xml = read('feed.xml', base);
    assert.match(xml, /<lastBuildDate>Mon, 16 Nov 2026 17:30:00 -0500<\/lastBuildDate>/, label);
    const dates = [...xml.matchAll(/<pubDate>([^<]+)<\/pubDate>/g)].map((m) => m[1]);
    assert.equal(dates.length, 2, label);
    for (const d of dates) assert.match(d, /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} -0[45]00$/, `${label}: ${d}`);
    assert.ok(!/ GMT<\/(?:pubDate|lastBuildDate)>/.test(xml), `${label}: no UTC dates`);
  }
  // the sitemap's dates are the Eastern day of the build: 9 pm Eastern on the 16th is the 17th in UTC
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => (l.buildTime = '2026-11-17T02:00:00.000Z'));
  const out = buildAt(r);
  const sitemap = read('sitemap.xml', out.dist);
  assert.match(sitemap, /<loc>https:\/\/didtheworldendtoday\.com\/<\/loc><lastmod>2026-11-16<\/lastmod>/, 'the 16th, not the 17th');
});

test('page script: the streak counts consecutive Eastern days', () => {
  const { streakNext, etDay, addDay, newer } = pageScript();
  const fields = (s) => [s.last, s.n];
  assert.deepEqual(fields(streakNext(null, '2026-11-16')), ['2026-11-16', 1]);
  assert.deepEqual(fields(streakNext({ last: '2026-11-16', n: 4 }, '2026-11-16')), ['2026-11-16', 4], 'the same day does not count twice');
  assert.deepEqual(fields(streakNext({ last: '2026-11-15', n: 4 }, '2026-11-16')), ['2026-11-16', 5]);
  assert.deepEqual(fields(streakNext({ last: '2026-11-13', n: 4 }, '2026-11-16')), ['2026-11-16', 1], 'a gap starts over');
  assert.deepEqual(fields(streakNext({ last: '2026-11-20', n: 4 }, '2026-11-16')), ['2026-11-16', 1], 'a clock set back starts over');
  for (const junk of [{}, { last: 3, n: 'x' }, { last: '2026-11-15', n: 0 }, 'text', 7, []]) assert.deepEqual(fields(streakNext(junk, '2026-11-16')), ['2026-11-16', 1]);
  assert.equal(addDay('2026-03-01', -1), '2026-02-28');
  assert.equal(addDay('2026-12-31', 1), '2027-01-01');
  assert.equal(etDay(Date.parse('2026-11-17T04:59:00Z')), '2026-11-16');
  assert.equal(etDay(Date.parse('2026-11-17T05:01:00Z')), '2026-11-17');
  assert.equal(etDay(Date.parse('2026-03-08T06:59:00Z')), '2026-03-08', 'just before spring forward');
  assert.equal(etDay(Date.parse('2026-03-09T03:59:00Z')), '2026-03-08', 'late on the day the clocks changed');
  assert.equal(etDay(Date.parse('2026-03-09T04:00:00Z')), '2026-03-09');
  assert.equal(newer('2026-11-16T22:45:00Z', '2026-11-16T22:30:00Z'), true);
  assert.equal(newer('2026-11-16T22:30:00Z', '2026-11-16T22:30:00Z'), false);
  assert.equal(newer('junk', '2026-11-16T22:30:00Z'), false);
  assert.equal(newer(undefined, null), false);
});

test('page script: a share gains "Checked N days running." above the address, and only for a real streak', () => {
  const { withStreak } = pageScript();
  const body = ['Did the world end today? ALMOST.', 'Louder than usual. Still here.', '✈️🏦☄️', 'Nov 17 · Doom 74/99', 'didtheworldendtoday.com/day/2026-11-17/'];
  const text = body.join('\n');
  for (const n of [1, 0, NaN, undefined]) assert.equal(withStreak(text, n), text, `a streak of ${n} adds nothing`);
  assert.deepEqual(withStreak(text, 2).split('\n'), [...body.slice(0, -1), 'Checked 2 days running.', body[body.length - 1]], 'above the address');
  assert.equal(withStreak(body.slice(0, -1).join('\n'), 5).split('\n').pop(), 'Checked 5 days running.', 'with no address the line goes last');
  assert.equal(withStreak('', 3), 'Checked 3 days running.');
  const code = fs.readFileSync(path.join(REPO, 'assets', 'app.js'), 'utf8');
  assert.ok(!code.includes('Your first check') && !code.includes('data-first'), 'no streak line on the page itself');
});

test('page script: a failed share falls back to copying, unless the person closed the share sheet', () => {
  const { shouldCopyAfterShareError } = pageScript();
  assert.equal(shouldCopyAfterShareError({ name: 'AbortError' }), false);
  for (const err of [{ name: 'NotAllowedError' }, { name: 'TypeError' }, new Error('no'), null, undefined, 'text']) assert.equal(shouldCopyAfterShareError(err), true, String(err));
  const code = fs.readFileSync(path.join(REPO, 'assets', 'app.js'), 'utf8');
  assert.ok(code.includes('if (shouldCopyAfterShareError(err)) copy();'), 'the share call uses it');
});

test('page script: a request gives up after 8 seconds, so tapping ALMOST. never hangs', async () => {
  const timers = [];
  let cleared = 0;
  const globals = {
    AbortController,
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    clearTimeout: () => {
      cleared += 1;
    },
  };
  const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
  // The connection never answers: the eight seconds run out and the request is cancelled.
  const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(abortError())));
  const stalled = pageScript({ ...globals, fetch: hang }).timedFetch('api/today.json', 8000, (res) => res);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 8000);
  timers[0].fn();
  await assert.rejects(stalled, { name: 'AbortError' });
  assert.equal(cleared, 1, 'the timer is cleared either way');
  // The headers arrive and the body never does: the same timeout covers it.
  timers.length = 0;
  const slowBody = async (url, init) => ({ ok: true, text: () => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(abortError()))) });
  const halfway = pageScript({ ...globals, fetch: slowBody }).timedFetch('page', 8000, (res) => res.text());
  await Promise.resolve();
  timers[0].fn();
  await assert.rejects(halfway, { name: 'AbortError' });
  // A normal answer comes back untouched, and the timer does not fire later.
  timers.length = 0;
  cleared = 0;
  const quick = async () => ({ ok: true, json: async () => ({ score: 40 }) });
  assert.deepEqual(await pageScript({ ...globals, fetch: quick }).timedFetch('api/today.json', 8000, (res) => res.json()), { score: 40 });
  assert.equal(cleared, 1);
  const code = fs.readFileSync(path.join(REPO, 'assets', 'app.js'), 'utf8');
  assert.ok(code.includes('var TIMEOUT_MS = 8000;'));
  assert.ok(code.includes("timedFetch(ROOT + 'api/today.json?t=' + minute(), TIMEOUT_MS") && code.includes("timedFetch(window.location.pathname + '?t=' + minute(), TIMEOUT_MS"), 'both fetches go through it');
  assert.equal((code.match(/\bfetch\(/g) || []).length, 1, 'and nothing else fetches');
});

// A small fake browser: enough of the document for the script to start, to poll, and to show its banner.
function fakeBrowser({ quiet = '0', build = '2026-11-17T15:00:00.000Z', fetched }) {
  const attrs = { 'data-root': './', 'data-live': '1', 'data-build': build, 'data-success': build, 'data-quiet': quiet, 'data-date': '2026-11-17' };
  const listeners = {};
  const intervals = [];
  const appended = [];
  const element = () => {
    const node = { className: '', innerHTML: '', textContent: '', type: '', _on: {}, classList: { add() {}, remove() {} }, setAttribute() {}, remove() {}, addEventListener(type, fn) { node._on[type] = fn; } };
    return node;
  };
  const document = {
    hidden: false,
    documentElement: { getAttribute: (k) => (k in attrs ? attrs[k] : null), setAttribute: (k, v) => { attrs[k] = String(v); } },
    body: { appendChild: (node) => appended.push(node) },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: element,
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  const fetch = async () => ({ ok: true, json: async () => fetched });
  const globals = {
    document,
    window: { matchMedia: () => ({ matches: false }), localStorage: { getItem: () => null, setItem() {} }, location: { pathname: '/', reload() {} } },
    navigator: {},
    fetch,
    setInterval: (fn, ms) => intervals.push({ fn, ms }),
    setTimeout: () => 0,
    clearTimeout() {},
  };
  return { globals, attrs, listeners, intervals, appended };
}

test('page script: the refresh banner has no joke, and the page takes quiet from the fetched data', async () => {
  const later = '2026-11-17T16:00:00.000Z';
  // A page loaded on a normal day, and the site goes quiet while it is open.
  const goingQuiet = fakeBrowser({ quiet: '0', fetched: { buildTime: later, quiet: { quiet: true, note: '' } } });
  pageScript(goingQuiet.globals);
  assert.equal(goingQuiet.attrs['data-quiet'], '0', 'it starts as the page says');
  goingQuiet.listeners.visibilitychange();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(goingQuiet.attrs['data-quiet'], '1', 'the fetched data says quiet, so the page does too');
  const bar = goingQuiet.appended.find((node) => node.className === 'fresh');
  assert.ok(bar, 'newer data shows the banner');
  assert.equal(bar.textContent, 'Updated. Tap to refresh.', 'plain words');
  assert.equal(bar.innerHTML, '', 'and no markup, so no pulsing dot');
  // And the other way round: the quiet is lifted.
  const lifted = fakeBrowser({ quiet: '1', fetched: { buildTime: later, quiet: { quiet: false, note: '' } } });
  pageScript(lifted.globals);
  lifted.listeners.visibilitychange();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lifted.attrs['data-quiet'], '0');
  // Data that says nothing about quiet changes nothing, and data that is not newer shows no banner.
  for (const fetched of [{ buildTime: '2026-11-17T14:00:00.000Z' }, { buildTime: later, quiet: true }, { buildTime: later, quiet: { quiet: 'yes' } }, null]) {
    const same = fakeBrowser({ quiet: '1', fetched });
    pageScript(same.globals);
    same.listeners.visibilitychange();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(same.attrs['data-quiet'], '1', JSON.stringify(fetched));
    assert.equal(same.appended.some((node) => node.className === 'fresh'), Boolean(fetched && fetched.buildTime === later), JSON.stringify(fetched));
  }
  assert.ok(goingQuiet.intervals.some((i) => i.ms === 5 * 60000), 'it polls every five minutes');
});

test('page script: quietIn reads quiet from the fetched data and from nothing else', () => {
  const { quietIn } = pageScript();
  assert.equal(quietIn({ quiet: { quiet: true } }), true);
  assert.equal(quietIn({ quiet: { quiet: false, note: 'x' } }), false);
  for (const odd of [null, undefined, {}, [], 'quiet', { quiet: true }, { quiet: null }, { quiet: {} }, { quiet: { quiet: 'true' } }, { quiet: { quiet: 1 } }]) assert.equal(quietIn(odd), null, JSON.stringify(odd));
});

test('page script: it reads the page it needs and nothing else', () => {
  const code = fs.readFileSync(path.join(REPO, 'assets', 'app.js'), 'utf8');
  assert.ok(Buffer.byteLength(code) < 15 * 1000);
  assert.ok(code.includes("'api/today.json?t='"), 'asks for fresh data by the minute');
  assert.ok(code.includes('navigator.share') && code.includes('clipboard') && code.includes('localStorage') && code.includes('prefers-reduced-motion'));
  assert.ok(code.includes('Updated. Tap to refresh.') && !code.includes('New near misses'), 'the refresh banner has no joke');
  assert.ok(code.includes('5 * MIN'), 'polls every five minutes');
  assert.ok(!/https?:\/\//.test(code.replace(/\/\/ .*$/gm, '')), 'no address is called but our own');
  for (const token of ['eval(', 'new Function', 'document.write']) assert.ok(!code.includes(token), token);
});

// ---- the local server -------------------------------------------------------------------------------------------------------------------

test('serve: paths map to files, folders redirect, misses are 404, and nothing escapes dist', () => {
  const at = (p, o) => resolveStatic(dist, p, o);
  assert.equal(at('/').status, 200);
  assert.equal(at('/').file, path.join(dist, 'index.html'));
  assert.equal(at(`${SUBFOLDER}/`).file, path.join(dist, 'index.html'));
  assert.equal(at(`${SUBFOLDER}/about/`).file, path.join(dist, 'about', 'index.html'));
  assert.equal(at(`${SUBFOLDER}/assets/app.js`).status, 200);
  assert.deepEqual([at(SUBFOLDER).status, at(SUBFOLDER).redirect], [301, `${SUBFOLDER}/`]);
  assert.deepEqual([at('/about').status, at('/about').redirect], [301, '/about/']);
  assert.deepEqual([at(`${SUBFOLDER}/about`).status, at(`${SUBFOLDER}/about`).redirect], [301, `${SUBFOLDER}/about/`]);
  assert.deepEqual([at('/nope').status, at('/nope').file], [404, path.join(dist, '404.html')]);
  assert.equal(at('/day/2026-01-01/').status, 404);
  assert.equal(at('/day/2026-11-15/').status, 200);
  assert.equal(at('/?x=1').status, 200);
  assert.equal(at('/index.html#top').status, 200);
  for (const evil of ['/../package.json', '/../../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/assets/../../package.json', `${SUBFOLDER}/../package.json`]) {
    const hit = at(evil);
    assert.equal(hit.status, 404, evil);
    assert.equal(hit.file, path.join(dist, '404.html'), evil);
  }
  for (const bad of ['/%00', '/%E0%A4%A', '/a\\b']) assert.equal(at(bad).status, 400, bad);
  assert.equal(at('/about/', { prefix: '' }).status, 200);
});

test('serve: a real server answers on a loopback port, at the root and in the subfolder', async () => {
  const server = createServer(dist);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const ask = (p, method = 'GET') =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end();
    });
  try {
    const home = await ask('/');
    assert.equal(home.status, 200);
    assert.match(home.headers['content-type'], /^text\/html/);
    assert.ok(home.body.includes('ALMOST.'));
    const sub = await ask(`${SUBFOLDER}/`);
    assert.equal(sub.status, 200);
    assert.equal(sub.body, home.body, 'the same page in the subfolder');
    assert.match((await ask(`${SUBFOLDER}/assets/app.js`)).headers['content-type'], /javascript/);
    for (const font of WEB_FONTS) assert.equal((await ask(`/assets/${font}`)).headers['content-type'], 'font/woff2', font);
    assert.equal((await ask('/assets/anton.woff2')).status, 404, 'the old display font is gone');
    const missing = await ask('/nope');
    assert.equal(missing.status, 404);
    assert.ok(missing.body.includes("This page ended. The world didn&#39;t."));
    assert.equal((await ask(SUBFOLDER)).status, 301);
    const head = await ask('/', 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal((await ask('/', 'POST')).status, 405);
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
  }
});

test('the package has the scripts the README names', () => {
  const pkg = readJson(path.join(REPO, 'package.json'));
  assert.equal(pkg.scripts.serve, 'node scripts/serve.mjs');
  assert.equal(pkg.scripts.edit, 'node scripts/editor.mjs');
  const readme = fs.readFileSync(path.join(REPO, 'README.md'), 'utf8');
  for (const needle of ['npm run update', 'npm run edit', 'npm run build', 'npm run serve', 'npm test', 'quiet.json', 'X_BEARER_TOKEN', 'X_DAILY_BUDGET_USD', 'ANTHROPIC_API_KEY', '@thelpdrive', 'didtheworldendtoday.com', 'Settings']) assert.ok(readme.includes(needle), needle);
  assert.ok(!/github\.com/i.test(readme), 'no repository link');
  assert.ok(!/levi|druin/i.test(readme), 'no real names');
});

test('the README says what to set up before the first push: Pages from GitHub Actions, then the four A records and the www CNAME', () => {
  const readme = fs.readFileSync(path.join(REPO, 'README.md'), 'utf8');
  const before = readme.indexOf('Before the first push');
  assert.ok(before > 0);
  assert.ok(readme.indexOf('**GitHub Actions**', before) > before, 'Pages source is set to GitHub Actions');
  assert.ok(readme.indexOf('Before the first push') < readme.indexOf('npm run update'), 'and it comes first');
  for (const address of ['185.199.108.153', '185.199.109.153', '185.199.110.153', '185.199.111.153']) assert.ok(readme.includes(address), address);
  assert.match(readme, /One CNAME record for `www`, pointing at your GitHub Pages host, which is your GitHub username followed by `\.github\.io`/);
  assert.ok(!/ALIAS|ANAME/.test(readme));
});

// ---- phase 6: one big link per card, the day page from a shared link, the quiet pages, and the words under a headline ----------------

// How links sit in each other on a page: 1 when none holds another, and 0 at the end when every one is closed.
function anchorDepth(html) {
  let depth = 0;
  let deepest = 0;
  for (const m of html.matchAll(/<a\b[^>]*>|<\/a>/g)) {
    depth += m[0] === '</a>' ? -1 : 1;
    deepest = Math.max(deepest, depth);
  }
  return { deepest, end: depth };
}

test('phase 6 links: a row is one link across the whole card, the donate link stands beside it, and no link holds another', () => {
  const quakeFirst = { ...ED16, items: [ED16.items[5], ...ED16.items.slice(0, 5)] };
  const { dist: quakeDist } = withEditions({ ...EDITIONS, '2026-11-16': quakeFirst });
  const pages = [
    ['home', read('index.html', edDist), 'CLOSEST CALL'],
    ['plain home', read('index.html'), 'CLOSEST CALL'],
    ['live day', read('day/2026-11-16/index.html', edDist), 'CLOSEST CALL'],
    ['past day', read('day/2026-11-15/index.html', edDist), 'CLOSEST CALL'],
    ['plain day', read('day/2026-11-16/index.html'), 'CLOSEST CALL'],
    ['quiet story first', read('index.html', quakeDist), 'TOP STORY'],
  ];
  for (const [label, html, tag] of pages) {
    assert.deepEqual(anchorDepth(html), { deepest: 1, end: 0 }, `${label}: no link holds another, and every link closes`);
    assert.ok(!/<a\b[^>]*>\s*<(?:li|ol|ul|div|p|section|h[1-6])\b/.test(html), `${label}: a link holds words, never a block`);
    // a homepage has a block of rows for today and one for yesterday, each with its own first row
    const groups = html.includes('<section class="day"') && !html.includes('id="rows"') ? blocksOf(html).map(rowsOf) : [rowsOf(html)];
    assert.ok(groups.every((g) => g.length >= 2), `${label}: ${groups.map((g) => g.length)} rows`);
    for (const [at, row] of groups.flatMap((g, n) => g.map((r) => [n, r]))) {
      const f = rowFacts(row);
      if (row.includes('<div class="card">')) {
        // a story with no safe link still reads, and has nothing to open
        assert.ok(!row.includes('<a ') && !row.includes('Read it'), `${label} row ${f.rank}: no link, so no "Read it"`);
        continue;
      }
      assert.equal((row.match(/<a class="card"/g) || []).length, 1, `${label} row ${f.rank}: one card link`);
      const card = row.match(/<a class="card" href="[^"]*" target="_blank" rel="noopener">([\s\S]*?)<\/a>/);
      assert.ok(card, `${label} row ${f.rank}: the card is a link that opens in a new tab`);
      // inside the card: the number a screen reader says, the line, and the source line with "Read it";
      // a quiet row has its caption in there too, between the line and the source line
      assert.match(card[1], new RegExp(`^<span class="sr">${f.rank}\\. </span><span class="txt">[^<]+</span>(?:<span class="cap">[^<]+</span>)?<span class="src">[^<]*Read it</span>$`), `${label} row ${f.rank}`);
      assert.equal(card[1].includes('class="cap"'), f.quiet, `${label} row ${f.rank}: a quiet row has its caption in the card, and no other row has one`);
      assert.ok(!row.includes('<p class="cap">'), `${label} row ${f.rank}: the caption is never a paragraph under the card`);
      // outside it: the rank number (for the eye only), the tag and the donate link
      for (const outside of ['class="rn"', 'class="tag"', 'class="help"']) assert.ok(!card[1].includes(outside), `${label} row ${f.rank}: ${outside} stands outside the card`);
      assert.ok(row.includes('<span class="rn" aria-hidden="true">'), `${label} row ${f.rank}: the number is not read out, the card reads it`);
      assert.equal(f.tag, f.rank === '1' ? (at === 0 ? tag : 'CLOSEST CALL') : null, `${label} row ${f.rank}: only the first row has a tag`);
      assert.equal(f.best, f.rank === '1', `${label} row ${f.rank}: only the first row is the closest call`);
      if (f.help) assert.ok(row.indexOf('</a>') < row.indexOf('class="help"'), `${label} row ${f.rank}: the card closes before the donate link opens`);
    }
    // the list of every headline: the link is the headline and its words, and a donate link stands beside it
    for (const head of headsOf(html)) {
      const link = head.match(/<a class="hla" href="[^"]*" target="_blank" rel="noopener">([\s\S]*?)<\/a>/);
      if (!link) continue;
      assert.match(link[1], /^<span class="ht">[\s\S]*<\/span>(?:<span class="hs">[\s\S]*<\/span>)?$/, `${label}: a headline link holds the headline and its source`);
      assert.ok(!link[1].includes('class="cap"') && !link[1].includes('class="help"'), `${label}: the caption and the donate link stand outside the headline link`);
    }
  }
  // the day's rows and its list of headlines are lists a screen reader can count
  for (const [label, html] of pages) for (const m of html.matchAll(/<ol class="(?:rows|heads)"([^>]*)>/g)) assert.match(m[1], /role="list"/, label);
});

test('phase 6 day pages: someone who lands from a shared link can find today, every day, the scale, the share button and where to follow', () => {
  const live = read('day/2026-11-16/index.html', edDist);
  const past = read('day/2026-11-15/index.html', edDist);
  for (const [label, html] of [['live day', live], ['past day', past]]) {
    // a way out above the hero: today, and every day so far
    has(html, '<div class="top"><a href="../../">← Today</a><a href="../../almanac/">Every day so far →</a></div>');
    assert.equal((html.match(/class="top"/g) || []).length, 1, `${label}: once`);
    assert.ok(html.indexOf('class="top"') < html.indexOf('<section class="hero"'), `${label}: above the hero`);
    // the hero: the scale under the meter, and no share button in it
    const hero = heroOf(html);
    has(hero, '<p class="scale">0 is a quiet day. 99 is the end.</p>');
    assert.ok(hero.indexOf('class="meter"') < hero.indexOf('class="scale"'), `${label}: the scale sits under the meter`);
    assert.ok(!hero.includes('data-act="share"') && !hero.includes('class="mast"'), `${label}: the hero has no share button and no masthead line`);
    // the rows say how they are ordered, and the foot of the rows shares and follows
    has(html, '<h2 class="sec">NEAR MISSES, WORST FIRST</h2>\n<ol class="rows" role="list">');
    has(html, '<div class="df">\n<button class="btn" type="button" data-act="share">Share this day</button>\n<a class="follow" href="https://x.com/thelpdrive" target="_blank" rel="noopener">Follow @thelpdrive for tomorrow&#39;s ALMOST.</a>\n</div>');
    assert.equal((html.match(/data-act="share"/g) || []).length, 1, `${label}: the one share button`);
  }
  // the live day's list is the last 24 hours and says when it was read; a finished day's list is that day's
  has(live, '<h2 class="sec">Headlines from the last 24 hours, as of 5:30 PM ET</h2>');
  has(past, '<h2 class="sec">Every headline we read that day</h2>');
  assert.ok(!past.includes('Headlines from the last 24 hours') && !live.includes('Every headline we read that day'));
  // ten headlines show; the rest wait behind a button and none is lost
  const n = stored16.stories.length;
  assert.ok(n > copy.HEADLINES_SHOWN && stored15.stories.length <= copy.HEADLINES_SHOWN, 'a long day and a short day to compare');
  const all = live.slice(live.indexOf('<section id="all">'));
  const [shown, rest] = all.split('<details class="more">');
  assert.equal((shown.match(/<li class="hd/g) || []).length, copy.HEADLINES_SHOWN, 'ten show');
  assert.equal(rest.match(/<summary>([^<]*)<\/summary>/)[1], `Show ${n - copy.HEADLINES_SHOWN} more headlines`);
  assert.equal((rest.match(/<li class="hd/g) || []).length, n - copy.HEADLINES_SHOWN, 'the rest are behind the button');
  assert.ok(!/<details class="more" open/.test(live), 'closed until it is tapped');
  assert.equal((live.match(/<li class="hd/g) || []).length, n, 'every headline of the day is on the page');
  assert.ok(!past.includes('<details'), 'a short day has nothing to hide');
  // the same cut at the edges, and the word for one
  const one = (title) => ({ id: title, cat: 'internet', title, url: 'https://example.com/a', source: 'S', outlets: 1 });
  const ctx = { byId: new Map(), quietMode: false, quietCaption: 'No jokes on this one.', quietLink: cfg.quiet.quietLink, quietLinkIntl: cfg.quiet.quietLinkIntl };
  const ten = Array.from({ length: 10 }, (_, i) => one(`Story ${i}`));
  assert.ok(!headlineRows(ten, ctx).includes('<details'), 'ten is not hidden');
  assert.ok(headlineRows([...ten, one('Story 10')], ctx).includes('<summary>Show 1 more headline</summary>'), 'one more is "headline"');
  assert.ok(headlineRows([...ten, one('A'), one('B')], ctx).includes('<summary>Show 2 more headlines</summary>'));
});

test('phase 6 quiet pages: no claim that the rows are ranked, "Top stories" over them, and a follow line with no joke', () => {
  const r = copyRoot(edRoot);
  edit(latestFile(r), (l) => (l.quiet = { ...l.quiet, quiet: true, note: '' }));
  const out = buildAt(r);
  const home = read('index.html', out.dist);
  assert.ok(!home.includes('NEAR MISSES') && !home.includes('WORST FIRST'), 'the quiet homepage does not say its rows are ranked');
  has(home, '<h2 class="sec">TODAY’S TOP STORIES</h2>');
  for (const rel of ['day/2026-11-16/index.html', 'day/2026-11-15/index.html']) {
    const page = read(rel, out.dist);
    has(page, '<h2 class="sec">TOP STORIES</h2>\n<ol class="rows" role="list">');
    assert.ok(!page.includes('NEAR MISSES') && !page.includes('WORST FIRST'), `${rel}: no ranking claim`);
    has(page, '<a class="follow" href="https://x.com/thelpdrive" target="_blank" rel="noopener">Follow @thelpdrive</a>');
    assert.ok(!page.includes('ALMOST.</a>') && !page.includes('tomorrow'), `${rel}: no joke in the follow line`);
    assert.equal(rowFacts(rowsOf(page)[0]).tag, 'TOP STORY', `${rel}: the first row is the top story`);
    has(page, '<div class="top">');
  }
  // an ordinary build is the other way round, so these checks can fail
  const normal = read('day/2026-11-16/index.html', edDist);
  assert.ok(normal.includes('<h2 class="sec">NEAR MISSES, WORST FIRST</h2>') && normal.includes('tomorrow&#39;s ALMOST.') && !normal.includes('>TOP STORIES<'));
  assert.ok(read('index.html', edDist).includes('<h2 class="sec">TODAY’S NEAR MISSES, WORST FIRST</h2>'));
});

// ---- phase 6 fix round -------------------------------------------------------------------------------------------------------

test('phase 6 fix round: only an edition says its rows are ranked, and a day of plain headlines is "Top stories" with no claim', () => {
  const RANKED = '<h2 class="sec">NEAR MISSES, WORST FIRST</h2>\n<ol class="rows" role="list">';
  const TOP = '<h2 class="sec">TOP STORIES</h2>\n<ol class="rows" role="list">';
  const RANKED_TODAY = '<h2 class="sec">TODAY’S NEAR MISSES, WORST FIRST</h2>';
  const TOP_TODAY = '<h2 class="sec">TODAY’S TOP STORIES</h2>';
  // an edition on every day: the line on the homepage and on both day pages
  has(read('index.html', edDist), RANKED_TODAY);
  for (const rel of ['day/2026-11-16/index.html', 'day/2026-11-15/index.html']) has(read(rel, edDist), RANKED);
  // no edition on any day: nothing says the rows are ranked, and the pages say "Top stories"
  const home = read('index.html');
  assert.ok(!home.includes('NEAR MISSES') && !home.includes('WORST FIRST'), 'the plain homepage makes no claim about order');
  has(home, TOP_TODAY);
  for (const rel of ['day/2026-11-16/index.html', 'day/2026-11-15/index.html']) {
    const page = read(rel);
    has(page, TOP);
    assert.ok(!page.includes('NEAR MISSES') && !page.includes('WORST FIRST'), `${rel}: no ranking claim`);
  }
  // one day of each: every page says what its own day is
  const todayOnly = withEditions({ '2026-11-16': ED16 }).dist;
  has(read('index.html', todayOnly), RANKED_TODAY);
  has(read('day/2026-11-16/index.html', todayOnly), RANKED);
  has(read('day/2026-11-15/index.html', todayOnly), TOP);
  const yesterdayOnly = withEditions({ '2026-11-15': ED15 }).dist;
  has(read('index.html', yesterdayOnly), TOP_TODAY);
  assert.ok(!read('index.html', yesterdayOnly).includes('NEAR MISSES'), "today is plain headlines, so today's block does not say it is ranked");
  has(read('day/2026-11-16/index.html', yesterdayOnly), TOP);
  has(read('day/2026-11-15/index.html', yesterdayOnly), RANKED);
  // the words themselves, not only what the constants say
  assert.deepEqual([copy.SECTION_TODAY, copy.SECTION_TODAY_PLAIN, copy.SECTION_DAY, copy.SECTION_DAY_PLAIN], ['TODAY’S NEAR MISSES, WORST FIRST', 'TODAY’S TOP STORIES', 'NEAR MISSES, WORST FIRST', 'TOP STORIES']);
});

test('phase 6 fix round: a place is a US place only when it is only a US place, and a headline that says nobody was hurt gets no link', () => {
  const link = (title) => headlineLink(title);
  // the four the reviewer sent
  assert.equal(link('Floods destroy homes in northeast India'), 'ifrc', 'a direction in front of a country abroad is not the US');
  assert.equal(link('Hurricane destroys homes in Baja California'), 'ifrc', 'Baja California is Mexico, not California');
  assert.equal(link('Storm destroys homes in Jamaica, US aid on the way'), 'ifrc', 'a named place abroad beats a bare "US"');
  assert.equal(link("Nor'easter damages homes across New England"), 'redcross', 'New England is a US place, and "damages" is harm');
  // a region word that is also a region of other countries names no place by itself
  for (const title of ['Tornado destroys homes across the Midwest', 'Hurricane damages homes along the Gulf Coast', 'Storm destroys homes in the Northeast', 'Wildfire destroys homes on the East Coast', 'Flood damages homes on the West Coast']) assert.equal(link(title), null, title);
  assert.equal(link('Cyclone damages homes on Australia’s east coast'), 'ifrc', 'the east coast of a country abroad');
  assert.equal(link('Hurricane damages homes along the Gulf Coast of Mexico'), 'ifrc');
  for (const title of ['Flood destroys homes in Baja California and southern California', 'Hurricane destroys homes in New Mexico', 'Storm damaged homes in the Pacific Northwest']) assert.equal(link(title), 'redcross', title);
  assert.equal(link('Flood kills 12 in Baja California Sur'), 'ifrc');
  // a named US place still wins over a named place abroad, and a bare "US" or "U.S." still counts when nothing else is named
  assert.equal(link('Typhoon damaged homes in Guam and Japan'), 'redcross');
  for (const title of ['Wildfire destroys homes, U.S. officials say', 'Flood damaged homes in Georgia, US', 'Storm destroys homes across the United States']) assert.equal(link(title), 'redcross', title);
  // the harm words: damage, damages, displaces, displacing, evacuation, evacuations
  for (const title of ['Heavy damage reported in Moore, OK after tornado', 'Storm damages homes in Moore, OK', 'Flood displaces thousands in Bangladesh', 'Floods displacing families in Louisiana', 'Evacuations ordered near Moore, OK', 'Evacuation ordered as wildfire nears Santa Barbara, CA']) assert.ok(link(title), title);
  assert.equal(link('Flood displaces thousands in Bangladesh'), 'ifrc');
  assert.equal(link('Floods displacing families in Louisiana'), 'redcross');
  assert.equal(link('Damaging winds forecast for Texas'), null, '"damaging" is a forecast, not harm');
  // an evacuation that is over, and harm that did not happen, is not harm
  for (const title of [
    'Wildfire evacuation order lifted in California',
    'Wildfire evacuation orders lifted in California',
    'Officials lift evacuation order after California wildfire',
    'Cal Fire lifts the remaining evacuation orders in Texas',
    'Strong quake shakes Tokyo, no damage reported',
    'Quake near Santa Barbara, CA: no injuries reported',
    'No one hurt as flood hits Texas town',
    'Nobody was injured when the tornado crossed Oklahoma',
  ]) assert.equal(link(title), null, title);
  // but harm named next to it still counts
  for (const title of ['No injuries, but homes destroyed in Moore, OK', 'No deaths reported, but dozens of homes damaged in Texas', 'Wildfire evacuation order lifted, but 40 homes destroyed in California']) assert.equal(link(title), 'redcross', title);
  // a story is read the same way on the page
  const news = (title) => ({ id: 'n', cat: 'weather', kind: 'news', title, url: 'https://example.com/n', source: 'Example', quiet: true });
  assert.equal(quietCard(news('Floods destroy homes in northeast India')).link, 'ifrc');
  assert.equal(quietCard(news('Hurricane destroys homes in Baja California')).link, 'ifrc');
  assert.equal(quietCard(news('Wildfire evacuation order lifted in California')).link, null);
});

test('phase 6 fix round: the feed says the date and the Doom Score the way the page does', () => {
  const items = [].concat(new XMLParser().parse(read('feed.xml', edDist)).rss.channel.item);
  assert.ok(items[0].description.startsWith(`<p>Mon, Nov 16 · Doom Score ${latest.score} of 99</p>`), items[0].description);
  assert.ok(items[1].description.startsWith('<p>Sun, Nov 15 · Doom Score 11 of 99</p>'), items[1].description);
  // the cap is the page's cap, and a score that is not a number reads as 0
  const day = { date: '2026-11-16', score: 'x', headline: 'H. Still here.', rows: [], updatedAt: '2026-11-16T22:30:00Z' };
  const xml = (extra) => feedXml({ siteUrl: SITE, days: [day], buildTime: '2026-11-16T22:30:00Z', ...extra });
  assert.ok(xml({ doomCap: 50 }).includes('Mon, Nov 16 · Doom Score 0 of 50'));
  assert.ok(xml({}).includes('Mon, Nov 16 · Doom Score 0 of 99'));
});

test('phase 6 fix round: the source line of a row is one line, the news site, how many news sites told it, and "Read it", each after a dot', () => {
  const ctx = { byId: new Map(), quietMode: false, quietCaption: 'q', quietLink: '', quietLinkIntl: '' };
  const make = (over) => dayRow({ emoji: 'e', line: 'A line.', ids: ['a'], url: 'https://x.example/a', source: 'TradingView', outlets: 4, ...over }, 1, ctx);
  assert.ok(make({}).includes('<span class="src">TradingView · 4 news sites · Read it</span>'));
  assert.ok(make({ outlets: 1 }).includes('<span class="src">TradingView · Read it</span>') && !make({ outlets: 1 }).includes('news sites'), 'one news site: the name and "Read it"');
  assert.ok(make({ source: 'NASA/JPL', outlets: 1 }).includes('<span class="src">NASA/JPL · Read it</span>'));
  assert.ok(make({ source: 'WSB-TV', outlets: 2 }).includes('<span class="src">WSB-TV · 2 news sites · Read it</span>'));
  assert.ok(make({ source: '', outlets: 5 }).includes('<span class="src">5 news sites · Read it</span>'), 'no name, a count');
  assert.ok(make({ source: '', outlets: 1 }).includes('<span class="src">Read it</span>'), 'no source: just "Read it"');
  assert.ok(!make({ source: '', outlets: 1, url: '' }).includes('class="src"'), 'no source and no link: no line');
  assert.ok(make({ url: 'javascript:alert(1)' }).includes('<span class="src">TradingView · 4 news sites</span>'), 'no safe link: the source, and no "Read it"');
  // a web address reads as its host
  assert.ok(make({ source: 'https://www.essexcountynews.co.uk/' }).includes('<span class="src">essexcountynews.co.uk · 4 news sites · Read it</span>'));
  // the parts, and the one-line form the list of every headline keeps
  assert.deepEqual(copy.sourceParts(4, 'TradingView'), { name: 'TradingView', count: '4 news sites' });
  assert.deepEqual(copy.sourceParts(1, 'TradingView'), { name: 'TradingView', count: '' });
  assert.deepEqual(copy.sourceParts('x', ''), { name: '', count: '' });
  const head = headlineRow({ id: 'h', cat: 'internet', title: 'A headline', url: 'https://x.example/a', source: 'TradingView', outlets: 4 }, ctx);
  assert.ok(head.includes('<span class="hs">TradingView · 4 news sites · Read it</span>'), 'the list keeps one line too');
});

test('phase 6 fix round: a quiet row has its caption inside the card, between the line and the source line, and the donate link after the card', () => {
  const lead = { id: 'q1', cat: 'weather', kind: 'news', title: 'Tornado destroys homes in Oklahoma town', url: 'https://example.com/q1', source: 'Example', quiet: true };
  const ctx = { byId: new Map([['q1', lead]]), quietMode: false, quietCaption: 'No jokes on this one.', quietLink: cfg.quiet.quietLink, quietLinkIntl: cfg.quiet.quietLinkIntl };
  const item = { emoji: '🌪️', line: 'A tornado hit Oklahoma.', ids: ['q1'], quiet: true, url: 'https://example.com/q1', source: 'Example', outlets: 3 };
  const html = dayRow(item, 1, ctx);
  const card = html.match(/<a class="card" href="[^"]*" target="_blank" rel="noopener">([\s\S]*?)<\/a>/)[1];
  assert.equal(card, '<span class="sr">2. </span><span class="txt">A tornado hit Oklahoma.</span><span class="cap">No jokes on this one.</span><span class="src">Example · 3 news sites · Read it</span>');
  assert.ok(html.includes('</a>\n<a class="help" href="https://www.redcross.org/donate" target="_blank" rel="noopener">Donate to the Red Cross →</a>\n</div>'), 'the donate link is its own link, after the card');
  assert.equal(html.match(/class="cap"/g).length, 1, 'one caption');
  assert.ok(!html.includes('<p class="cap">'), 'not a paragraph under the card');
  assert.ok(!html.includes(item.emoji), 'and no emoji is drawn');
  assert.deepEqual(anchorDepth(html), { deepest: 1, end: 0 });
  // a quiet row with nothing to link to still has its caption, in the card, and no donate link
  const plain = dayRow({ ...item, ids: ['gone'] }, 1, ctx);
  assert.ok(plain.includes('<span class="cap">No jokes on this one.</span><span class="src">') && !plain.includes('class="help"'));
  // a row with no safe link has the caption in the same place
  const noLink = dayRow({ ...item, url: 'javascript:alert(1)' }, 1, ctx);
  assert.ok(noLink.includes('<div class="card"><span class="sr">2. </span><span class="txt">A tornado hit Oklahoma.</span><span class="cap">No jokes on this one.</span><span class="src">'));
  // a row that is not quiet has no caption at all
  assert.ok(!dayRow({ ...item, quiet: false }, 1, ctx).includes('class="cap"'));
  // the list of every headline keeps its caption as a line under the link, and the donate link after it
  const head = headlineRow(lead, ctx);
  assert.ok(head.includes('</a>\n<p class="cap">No jokes on this one.</p>\n<a class="help" href="https://www.redcross.org/donate"'), head);
});

test('phase 6 one id, one story: when two stories carry one id, every page lists the story once, and so does the data file', () => {
  const r = copyRoot(root);
  const [a, b] = stored16.stories;
  assert.notEqual(a.title, b.title);
  const share = (stories) => {
    stories.find((s) => s.title === b.title).id = stories.find((s) => s.title === a.title).id;
  };
  edit(dayFile(r, '2026-11-16'), (d) => share(d.stories));
  edit(latestFile(r), (l) => share(l.stories));
  const out = buildAt(r);
  auditSite(out.dist, { label: 'one id twice' });
  const day = read('day/2026-11-16/index.html', out.dist);
  const titles = headsOf(day).map((h) => headFacts(h).title);
  assert.equal(titles.length, stored16.stories.length - 1, 'one story fewer: the second one with that id is left out');
  assert.equal(new Set(titles).size, titles.length, 'and no headline twice');
  assert.equal(titles.includes(a.title) + titles.includes(b.title), 1, 'exactly one of the two is listed');
  const home = read('index.html', out.dist);
  const lines = rowsOf(home).map((x) => rowFacts(x).text);
  assert.equal(new Set(lines).size, lines.length, 'the rows on the homepage are all different stories');
  const ids = readJson(path.join(out.dist, 'api', 'today.json')).stories.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'the data file has each id once');
  assert.equal(ids.length, stored16.stories.length - 1);
});

test('phase 6 source text: the news site, how many told it, and a web address read as its host', () => {
  assert.equal(copy.sourceText(1, 'CBS News'), 'CBS News');
  assert.equal(copy.sourceText(2, 'CBS News'), 'CBS News · 2 news sites');
  assert.equal(copy.sourceText(32, 'CBS News'), 'CBS News · 32 news sites');
  assert.equal(copy.sourceText('3', 'CBS News'), 'CBS News · 3 news sites');
  assert.equal(copy.sourceText(3.9, 'CBS News'), 'CBS News · 3 news sites');
  assert.equal(copy.sourceText(5, ''), '5 news sites', 'no name, a count');
  for (const [outlets, source] of [[1, ''], [undefined, undefined], [null, null], ['x', ''], [0, '']]) assert.equal(copy.sourceText(outlets, source), '', `${outlets} ${source}`);
  assert.equal(copy.sourceText('x', 'S'), 'S', 'a count that is not a number is not shown');
  assert.ok(!/\bsources?\b|outlets?/i.test(copy.sourceText(4, 'S')), 'a person reads "news sites"');
  // a web address is its host, without www and without the slash
  for (const [given, shown] of [
    ['https://www.essexcountynews.co.uk/', 'essexcountynews.co.uk'],
    ['http://example.com/a/b?c=1', 'example.com'],
    ['https://WWW.Example.COM', 'example.com'],
    ['www.example.com', 'example.com'],
    ['example.com/news', 'example.com'],
    ['CBS News', 'CBS News'],
    ['U.S. News', 'U.S. News'],
    ["O'Reilly & Sons", "O'Reilly & Sons"],
    ['', ''],
    [null, ''],
    [undefined, ''],
  ]) assert.equal(copy.sourceName(given), shown, String(given));
  assert.equal(copy.sourceText(3, 'https://www.essexcountynews.co.uk/'), 'essexcountynews.co.uk · 3 news sites');
  // under a row and under a headline in the list: the same words, then what the link does
  assert.equal(copy.headlineMeta(1, 'Pub A', true), 'Pub A · Read it');
  assert.equal(copy.headlineMeta(2, 'Pub A', true), 'Pub A · 2 news sites · Read it');
  assert.equal(copy.headlineMeta(1, 'Pub A', false), 'Pub A', 'no link, nothing to read');
  assert.equal(copy.headlineMeta(1, '', true), 'Read it');
  assert.equal(copy.headlineMeta(1, '', false), '');
  assert.equal(copy.headlineMeta(7, 'https://www.example.com/x', true), 'example.com · 7 news sites · Read it');
  assert.equal(copy.READ_IT, 'Read it');
  // a source that is an address never reaches a page as an address
  const ctx = { byId: new Map(), quietMode: false, quietCaption: 'q', quietLink: '', quietLinkIntl: '' };
  const row = dayRow({ emoji: 'e', line: 'A line.', ids: ['a'], url: 'https://x.example/a', source: 'https://www.essexcountynews.co.uk/', outlets: 1 }, 0, ctx);
  assert.equal(rowFacts(row).src, 'essexcountynews.co.uk · Read it');
  const head = headlineRow({ id: 'h', cat: 'internet', title: 'A headline', url: 'https://x.example/a', source: 'https://www.essexcountynews.co.uk/', outlets: 2 }, ctx);
  assert.ok(head.includes('<span class="hs">essexcountynews.co.uk · 2 news sites · Read it</span>'));
  assert.ok(!head.includes('https://www.essex'), 'the address itself is not shown');
});

test('phase 6 tap targets: every control is at least 48px tall, a card and a headline link spread over their whole row, and the small print is big enough', () => {
  const sheet = sheetOf(read('index.html', edDist));
  const px = (body, prop) => {
    const m = body.match(new RegExp(`(?:^|;)${prop}:([\\d.]+)px`));
    return m ? Number(m[1]) : 0;
  };
  for (const selector of ['.btn', '.help', '.plus,.follow', '.end a', '.hla', '.al', '.more summary', '.dnav a', '.top a', '.fresh']) {
    assert.ok(px(ruleFor(sheet, selector), 'min-height') >= 48, `${selector} is at least 48px tall`);
  }
  assert.ok(sheet.includes('.vbox{') && ruleFor(sheet, '.vbox').includes('width:100%'), 'ALMOST. is a button as wide as the column, taller than any finger');
  // the row is the frame and the link's own box is stretched over it, so a tap anywhere in the row opens the story
  assert.match(ruleFor(sheet, '.row'), /position:relative/);
  assert.match(ruleFor(sheet, '.card::after'), /content:"";position:absolute;inset:0/);
  assert.match(ruleFor(sheet, '.hd'), /position:relative/);
  assert.match(ruleFor(sheet, '.hla::after'), /content:"";position:absolute;inset:0/);
  // the donate link sits above the stretched link, so it can be tapped on its own
  assert.match(ruleFor(sheet, '.help'), /position:relative;z-index:1/);
  // the source line is a mute underlined line of the card, and the caption is a block of its own
  assert.match(ruleFor(sheet, '.src'), /display:block/);
  assert.match(ruleFor(sheet, '.src'), /overflow-wrap:anywhere/, 'a long name wraps instead of running off the card');
  assert.match(ruleFor(sheet, '.cap'), /display:block/);
  // the focus ring of a stretched link is drawn on the row
  assert.match(ruleFor(sheet, '.card:focus-visible::after'), /outline:2px solid var\(--ink\)/);
  // nothing is set smaller than 12px, which is the kicker; the date, the scale and the footer are 14px
  const sizes = [...sheet.matchAll(/(?:font:(?:400|500) |font-size:)(\d+)px/g)].map((m) => Number(m[1]));
  assert.ok(sizes.length > 20 && Math.min(...sizes) === 12, `smallest type ${Math.min(...sizes)}px`);
  assert.equal(sizes.filter((n) => n < 14).length, 1, 'only the kicker is below 14px');
  assert.match(ruleFor(sheet, 'footer'), /font:400 14px\/1\.75 var\(--text\)/);
  // the details button is a real button for the eye and the finger
  assert.match(ruleFor(sheet, '.more summary'), /cursor:pointer/);
});

test('phase 6 words: no page says the old names for things, and the about page explains the rank, the time and the doom score', () => {
  const about = read('about/index.html', edDist);
  has(about, esc(copy.ET_NOTE));
  has(about, esc(copy.HOW_WE_RANK));
  has(about, esc(copy.QUIET_CARDS_ABOUT));
  assert.match(about, /id="doom-score"/, 'the Doom Score has a place a link can point to');
  // a person reads "news sites", never "outlets", and the pages that list stories never say "sources"
  const words = (html) => html.replace(/<style>[\s\S]*?<\/style>/, ' ').replace(/<[^>]+>/g, ' ');
  for (const [label, html, plainSources] of [['home', read('index.html', edDist), true], ['day', read('day/2026-11-16/index.html', edDist), true], ['almanac', read('almanac/index.html', edDist), true], ['about', about, false]]) {
    assert.ok(!/\boutlets?\b/i.test(words(html)), `${label}: "news sites", not "outlets"`);
    if (plainSources) assert.ok(!/\bsources?\b/i.test(words(html)), `${label}: "news sites", not "sources"`);
  }
});
