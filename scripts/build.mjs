// npm run build
//
// PHASE 1 STUB. Phase 2 replaces this with the real site build (pages, share
// images, feed, sitemap). Today it writes just enough for the workflow to run
// end to end: a plain page that says ALMOST. and the public copy of the data.
//
//   dist/index.html     the verdict, plain
//   dist/api/today.json data/latest.json without the per-source status
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './lib/paths.mjs';
import { readJsonLenient, toJson } from './lib/json.mjs';

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Did the world end today? ALMOST.</title>
</head>
<body>
<!-- If the world has ended and this still says ALMOST., sorry. We'll update it when we're back. -->
<h1>ALMOST.</h1>
</body>
</html>
`;

export function publicCopy(latest) {
  if (!latest || typeof latest !== 'object') return null;
  const { sources, ...rest } = latest; // eslint-disable-line no-unused-vars
  return rest;
}

export function build(root) {
  const p = paths(root);
  fs.mkdirSync(path.join(p.dist, 'api'), { recursive: true });
  fs.writeFileSync(path.join(p.dist, 'index.html'), PAGE);
  const latest = publicCopy(readJsonLenient(p.latest, null));
  fs.writeFileSync(path.join(p.dist, 'api', 'today.json'), toJson(latest ?? {}));
  return { dist: p.dist, hasData: Boolean(latest) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = build();
  console.log(`build: wrote ${path.relative(process.cwd(), out.dist) || 'dist'}${out.hasData ? '' : ' (no data yet)'}`);
}
