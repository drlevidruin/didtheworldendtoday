// The stylesheet, inlined into every page for first paint. A tabloid front page on
// newsprint: paper ground, ink text, one newspaper red in three places (the Doom
// Score number, the meter fill, and the number and kicker of a day's closest call).
// League Gothic for the big type, Newsreader for everything else. No other font loads.
import { HOT, INK, LINE, MUTE, PAPER } from './palette.mjs';

// ALMOST. is set so its ink fills the column: League Gothic is 2.31 times as wide as it is tall.
const VERDICT_WIDTH = 2.31;

function sheet({ quiet }) {
  return `
@font-face{font-family:"League Gothic";src:url(__ROOT__assets/leaguegothic.woff2) format("woff2");font-weight:400;font-style:normal;font-display:swap}
@font-face{font-family:Newsreader;src:url(__ROOT__assets/newsreader-400.woff2) format("woff2");font-weight:400;font-style:normal;font-display:swap}
@font-face{font-family:Newsreader;src:url(__ROOT__assets/newsreader-500.woff2) format("woff2");font-weight:500;font-style:normal;font-display:swap}
:root{--bg:${PAPER};--ink:${INK};--hot:${quiet ? INK : HOT};--mute:${MUTE};--line:${LINE};--disp:"League Gothic","Arial Narrow",Impact,sans-serif;--text:Newsreader,Georgia,"Times New Roman",serif;color-scheme:light}
html[data-quiet="1"]{--hot:var(--ink)}
*,*::before,*::after{box-sizing:border-box}
html{background:var(--bg);color:var(--ink);font:400 16px/1.5 var(--text);-webkit-text-size-adjust:100%;text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;min-height:100vh}
h1,h2,h3,p,ul,ol,dl,dd,figure{margin:0}
ul,ol{padding:0;list-style:none}
a{color:inherit;text-decoration-color:var(--ink);text-underline-offset:.2em}
button{font:inherit;color:inherit}
[hidden]{display:none!important}
:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}

.hero{container-type:inline-size;max-width:600px;margin:0 auto;padding:24px 20px 36px;text-align:center}
.q{font:400 26px/1.1 var(--disp);text-transform:uppercase;color:var(--ink)}
.when{margin-top:6px;padding-bottom:10px;border-bottom:1px solid var(--line);font:400 14px/1.5 var(--text);color:var(--mute)}
.vbox{position:relative;display:block;width:100%;margin:8px 0 0;padding:0;border:0;background:none;appearance:none;-webkit-appearance:none;color:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent}
.verdict{display:block;font:400 calc((100vw - 40px) / ${VERDICT_WIDTH})/.8 var(--disp);font-size:calc(100cqw / ${VERDICT_WIDTH});white-space:nowrap;transform-origin:50% 60%}
.check{position:absolute;inset:0;display:none;align-items:center;justify-content:center;padding:0 4px;font:500 18px/1.4 var(--text);text-align:center;color:var(--ink)}
.is-checking .verdict{visibility:hidden}
.is-checking .check{display:flex}
.snap{animation:snap .12s ease-out}
.deck{max-width:330px;margin:14px auto 0;font:500 20px/1.35 var(--text);text-wrap:balance;color:var(--ink)}
.doom{margin-top:20px;font:500 16px/1.5 var(--text);color:var(--ink)}
.doom .n{font-weight:inherit;color:var(--hot)}
.meter{display:block;appearance:none;-webkit-appearance:none;width:100%;height:3px;margin:8px 0 0;border:0;border-radius:0;overflow:hidden;background:var(--line);color:var(--hot)}
.meter::-webkit-progress-bar{background:var(--line);border-radius:0}
.meter::-webkit-progress-value{background:var(--hot);border-radius:0}
.meter::-moz-progress-bar{background:var(--hot);border-radius:0}
.scale{margin-top:8px;font:400 14px/1.4 var(--text);color:var(--mute)}
.hero .note,.hero .stale{margin-top:12px;font:400 15px/1.4 var(--text)}
.hero .note{color:var(--mute)}
.hero .stale{color:var(--ink);font-weight:500}

.btn{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:0 24px;border:1px solid var(--ink);border-radius:2px;background:var(--ink);color:var(--bg);font:500 16px/1 var(--text);cursor:pointer}
.btn:hover{background:var(--bg);color:var(--ink)}

.wrap{width:100%;max-width:600px;margin:0 auto;padding:0 20px}
.day{margin-top:56px}
.day:first-child{margin-top:0}
.day+.day{padding-top:24px;border-top:1px solid var(--ink)}
.dl,.sec{font:400 22px/1.1 var(--disp);text-transform:uppercase;color:var(--ink)}
.dh{margin-top:10px;font:500 18px/1.35 var(--text);color:var(--ink)}
.ds{margin-top:8px;font:400 14px/1.4 var(--text);color:var(--mute)}
.rows{margin-top:14px}
.row{position:relative;display:grid;grid-template-columns:44px minmax(0,1fr);column-gap:14px;align-items:start;padding:18px 0}
.row+.row{border-top:1px solid var(--line)}
.rn{display:block;margin-top:2px;font:400 40px/1 var(--disp);color:var(--ink)}
.row.best:not(.quiet) .rn{color:var(--hot)}
.rb{min-width:0}
.tag{margin-bottom:4px;font:500 12px/1.5 var(--text);letter-spacing:.08em;color:var(--ink)}
.row.best:not(.quiet) .tag{color:var(--hot)}
.card{display:block;color:inherit;text-decoration:none}
.card::after{content:"";position:absolute;inset:0}
.card:focus-visible{outline:none}
.card:focus-visible::after{outline:2px solid var(--ink);outline-offset:-2px}
.txt{display:block;font:400 18px/1.55 var(--text);color:var(--ink);overflow-wrap:break-word}
.src{display:block;margin-top:12px;font:400 15px/1.4 var(--text);color:var(--mute);text-decoration:underline;text-underline-offset:.2em;overflow-wrap:anywhere}
.row:hover .src,.hd:hover .hs{color:var(--ink)}
.cap{display:block;margin-top:12px;font:400 15px/1.4 var(--text);color:var(--mute)}
.help{position:relative;z-index:1;display:inline-flex;align-items:center;min-height:48px;font:400 15px/1.4 var(--text);color:var(--ink);text-decoration:underline;text-underline-offset:.2em}
.df{margin-top:24px;display:flex;flex-direction:column;align-items:flex-start;gap:8px}
.plus,.follow{display:inline-flex;align-items:center;min-height:48px;font:400 16px/1.4 var(--text);color:var(--ink);text-decoration:underline;text-underline-offset:.2em;text-wrap:balance}
.empty{padding:20px 0;color:var(--mute)}
.end{margin-top:56px;text-align:center;color:var(--mute)}
.end a{display:inline-flex;align-items:center;min-height:48px;margin-top:4px;color:var(--ink);text-decoration:underline;text-underline-offset:.2em}

#all{margin-top:56px}
.heads{margin-top:14px}
.hd{position:relative}
.hd+.hd,.more .heads .hd:first-child{border-top:1px solid var(--line)}
.hla{display:block;min-height:48px;padding:18px 0;color:inherit;text-decoration:none}
.hla::after{content:"";position:absolute;inset:0}
.hla:focus-visible{outline:none}
.hla:focus-visible::after{outline:2px solid var(--ink);outline-offset:-2px}
.ht{display:block;font:400 18px/1.55 var(--text);color:var(--ink);overflow-wrap:break-word}
.hs{display:block;margin-top:8px;font:400 15px/1.4 var(--text);color:var(--mute);text-decoration:underline;text-underline-offset:.2em;overflow-wrap:anywhere}
.hd.quiet .hla{padding-bottom:0}
.hd .cap{margin-top:8px}
.hd .help{margin-bottom:8px}
.hd .cap:last-child{margin-bottom:18px}
.more{margin-top:14px}
.more summary{display:flex;align-items:center;justify-content:center;max-width:320px;min-height:48px;margin:0 auto;padding:0 24px;border:1px solid var(--ink);border-radius:2px;color:var(--ink);font:500 16px/1 var(--text);list-style:none;cursor:pointer}
.more summary::-webkit-details-marker{display:none}
.more summary:hover{background:var(--ink);color:var(--bg)}
.more .heads{margin-top:14px}
.dnav{margin-top:40px;display:flex;justify-content:space-between;gap:16px}
.dnav a{display:inline-flex;align-items:center;min-height:48px;font:400 16px/1.4 var(--text);color:var(--ink);text-decoration:underline;text-underline-offset:.2em}

.top{display:flex;align-items:center;justify-content:space-between;padding-top:8px}
.top a{display:inline-flex;align-items:center;min-height:48px;font:400 15px/1.4 var(--text);color:var(--ink);text-decoration:underline;text-underline-offset:.2em}
.pg{margin:24px 0 20px;font:400 clamp(44px,12vw,64px)/.95 var(--disp);text-transform:uppercase}
.lead{margin:0 0 20px;color:var(--mute);font-size:18px}
.record{margin:0 0 20px;color:var(--mute);font:400 15px/1.4 var(--text)}
.alm li+li{border-top:1px solid var(--line)}
.al{display:block;min-height:48px;padding:18px 0;text-decoration:none}
.ad{display:block;font:400 14px/1.4 var(--text);color:var(--mute)}
.ah{display:block;margin-top:4px;font:500 18px/1.35 var(--text);color:var(--ink)}
.al:hover .ah{text-decoration:underline;text-underline-offset:.2em}
.prose{max-width:560px;padding-bottom:16px}
.prose h2{margin:40px 0 12px;font:400 22px/1.1 var(--disp);text-transform:uppercase;color:var(--ink)}
.prose p{margin:0 0 16px;font-size:18px}
.prose ul{margin:0 0 16px;padding-left:20px;list-style:disc}
.prose li{margin:8px 0;padding-left:2px;font-size:18px}
.prose li::marker{color:var(--mute)}
.prose .lede{font:500 20px/1.35 var(--text)}
.prose .scope{font-weight:500}

footer{margin-top:64px;padding:32px 20px 48px;border-top:1px solid var(--line);text-align:center;color:var(--mute);font:400 14px/1.75 var(--text)}
footer p{margin:0;text-wrap:balance}
footer .tagline{margin:0 0 8px;color:var(--ink);font:500 14px/1.5 var(--text)}
footer .by{margin-top:14px}
footer .by a{display:inline-block;padding:14px 6px;margin:-14px -6px;color:var(--ink);font-weight:500}

.toast{position:fixed;left:50%;bottom:24px;z-index:9;transform:translate(-50%,8px);max-width:calc(100% - 32px);padding:12px 18px;border-radius:2px;background:var(--ink);color:var(--bg);font:500 15px/1.3 var(--text);opacity:0;pointer-events:none;transition:opacity .18s,transform .18s}
.toast.on{opacity:1;transform:translate(-50%,0)}
.fresh{position:fixed;left:0;right:0;bottom:0;z-index:8;display:flex;align-items:center;justify-content:center;width:100%;min-height:52px;padding:10px 16px calc(10px + env(safe-area-inset-bottom));border:0;background:var(--ink);color:var(--bg);font:500 16px/1.2 var(--text);cursor:pointer}

@keyframes snap{from{transform:scale(1.08)}to{transform:scale(1)}}
@media (min-width:600px){
.df{flex-direction:row;align-items:center;gap:24px}
}
@media (prefers-reduced-motion:reduce){
html{scroll-behavior:auto}
.snap{animation:none}
.toast{transition:none}
}
`;
}

// Whitespace only: no rewriting of values, so nothing can change meaning.
function squeeze(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('')
    .replace(/\s*([{};])\s*/g, '$1');
}

// quiet: the site is in quiet mode when the page is built, so the red is never in the sheet at all.
// A page that turns quiet while it is open gets the same result from html[data-quiet="1"].
export function css(root, { quiet = false } = {}) {
  return squeeze(sheet({ quiet }).replace(/__ROOT__/g, root));
}

// The 404 page is served at any depth, so it carries its own small style and reaches
// the two fonts by the site's address instead of a relative path.
export function css404(siteUrl) {
  return squeeze(`
@font-face{font-family:"League Gothic";src:url(${siteUrl}/assets/leaguegothic.woff2) format("woff2");font-weight:400;font-style:normal;font-display:swap}
@font-face{font-family:Newsreader;src:url(${siteUrl}/assets/newsreader-500.woff2) format("woff2");font-weight:500;font-style:normal;font-display:swap}
:root{color-scheme:light}
html{background:${PAPER};color:${INK};font:500 18px/1.5 Newsreader,Georgia,"Times New Roman",serif}
body{box-sizing:border-box;margin:0;min-height:100vh;min-height:100svh;display:flex;align-items:center;justify-content:center;text-align:center;padding:32px 20px}
h1{margin:0;font:400 clamp(44px,12vw,80px)/.95 "League Gothic","Arial Narrow",Impact,sans-serif;text-transform:uppercase}
p{margin:28px 0 0}
a{display:inline-flex;align-items:center;min-height:48px;padding:0 24px;border:1px solid ${INK};border-radius:2px;background:${INK};color:${PAPER};text-decoration:none}
a:hover{background:${PAPER};color:${INK}}
a:focus-visible{outline:2px solid ${INK};outline-offset:3px}
`);
}
