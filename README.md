# Did the world end today?

A site that answers "Did the world end today?" with ALMOST. and then shows the day's near misses, one day at a time. Every day gets a headline of two plain sentences and then "Still here.", 4 to 6 lines, a Doom Score from 0 to 99, and its own page. It looks like a newsprint front page. The homepage is a feed of the last week. Older days live in the Almanac of Almost. Made by [@thelpdrive](https://x.com/thelpdrive).

## How it works

Every 15 minutes a GitHub Action reads the feeds, saves what it found as plain JSON in `data/`, asks Claude to write today's edition, builds the whole site into `dist/`, and publishes it to GitHub Pages. There is no server and no database. The pages are static files. A small script in the page checks for newer data and offers a refresh.

### Where it reads

- Google News and Bing News: headlines for 12 categories (flights, hacks, internet, space, sun, earth, markets, AI, grid, germs, weather, animals)
- GDELT: a bonus set of headlines, when it answers
- Hacker News: tech outages and breaches
- USGS: earthquakes
- NOAA Space Weather Prediction Center: Kp index and solar alerts
- NASA/JPL: asteroid close approaches
- FAA: ground stops
- Status pages of big services: "is the internet down"
- X: only when turned on (see below)

Headlines are stored as published, escaped when a page is built, and linked only if the link is http or https.

### Before the first push

Set up Pages first. In the repository's Settings, open Pages and set Source to **GitHub Actions**. The workflow deploys through it, so the first run fails until this is set.

### When it runs

`.github/workflows/update.yml` runs at minutes 4, 19, 34 and 49 of every hour (not on the hour, when GitHub is busiest) and on every push to `main`. Each run installs, updates the data, writes today's edition, builds, runs the tests, commits the data if it changed, and deploys.

### The Doom Score

A category fires when 3 or more different publishers have a headline in it within 24 hours, or when its instrument trips. Each fired category is worth 6 points. The floor is 11, because there is always something. The cap is 99, because it is never 100. Instruments add points on top: an FAA ground stop, an asteroid inside 1 lunar distance, a strong geomagnetic storm, a big quake, a big status page in major outage. The exact numbers live in `DOOM` in `scripts/config.mjs` and are printed on the About page, which reads them from the same place.

Today's score and stories are the last 24 hours, and each run saves that view as today's file in `data/days/`. When the Eastern date changes, that day's last file is its final version. It is never rewritten, so the Almanac scores never move, and "yesterday" always means yesterday's final score. Every date and time on the site is Eastern: a page says `Updated 6:12 AM ET`, and the feed and the sitemap use Eastern time too.

### The daily edition

Each day has an edition in `data/editions/YYYY-MM-DD.json`: a headline of two plain sentences and then "Still here." (up to 170 characters) and 4 to 6 lines, one per near miss, ranked from most world-ending to least, so line 1 is the closest call. The order of the lines is the rank; there is no separate best story. A story shows up once. If an earlier day's edition already told it, it never appears in a later edition or in a later day's plain headlines.

The editor (`npm run edit`, `scripts/editor.mjs`) writes today's edition by sending the day's headlines to the Claude API. It calls the API at most 12 times a day, no more than once every 2 hours, and only when the stories have changed since the last call. It does nothing when quiet mode is on, and it never replaces an edition written by hand. It never fails a run: if the key is missing, the call fails, or the answer breaks a rule, it logs one line and the edition already on file stays.

One check decides whether an edition can be used, for the editor and for the build. It needs a headline of two sentences and then "Still here." (at least 8 words before "Still here.", a first sentence of at least 4 words, up to 170 characters), at least 3 usable lines, no dashes, semicolons or exclamation marks in our own text, nothing the taste filter blocks, and ids that are real stories not used on an earlier day. A day with no usable edition shows its plain headlines instead: up to 5, in the usual order, no more than 2 from one category, and no jokes. The first two editions (Nov 16 and Nov 17, 2026) were written by hand.

## Run it on your computer

Node 22 or newer.

```
npm ci
npm run update     # reads the live feeds and writes data/
npm run edit       # writes today's edition (needs ANTHROPIC_API_KEY, else says so and stops)
npm run build      # writes dist/
npm run serve      # http://127.0.0.1:8787/
npm test           # offline, no network
```

`npm run serve` also serves the same files under `http://127.0.0.1:8787/didtheworldendtoday/`. Every link on the site is relative, so both addresses work. `PORT` and `HOST` change where it listens. `SITE_URL` changes the address used in share images, the feed and the sitemap (the default is `https://didtheworldendtoday.com`).

The fonts are committed in `assets/fonts/`: League Gothic and Newsreader, both under the SIL Open Font License (the license texts sit next to them). The pages use three small woff2 files, and the share image is drawn by resvg from two TTF files, League Gothic Regular and Newsreader Medium. The build never downloads anything.

## The look

A newsprint front page: paper (`#F4EFE4`), ink (`#171512`), a muted ink and a pale rule, and one newspaper red (`#C8102E`) in three places only. The red is the Doom Score number, the meter fill, and the number and kicker of the day's closest call. Quiet mode has no red at all. League Gothic sets the big type and Newsreader sets everything else. The five colors live in `scripts/templates/palette.mjs`.

The share image shows the first sentence of the day's headline, so the first sentence has to make sense on its own. A card is 1200 by 630: the question, the Doom Score, ALMOST., a red rule, that sentence, and the address.

## Quiet mode

When something terrible is dominating the news, the site drops the jokes and says "Not a day for jokes. Back soon."

To turn it on by hand, open `quiet.json` in the GitHub app, change `false` to `true`, optionally add a short `note`, and commit. Within 15 minutes the site goes plain. Change it back the same way.

Only an explicit `false` turns quiet mode off. If `quiet.json` is unreadable (a stray comma from a phone, say), or the `quiet` setting is missing, misspelled, empty, or anything other than `true` or `false`, the site goes quiet and the run logs a warning that says why. It never guesses the other way. A missing file counts as off.

It also turns on by itself when 3 or more of the top 30 Google News headlines are about a mass-casualty event, or name a toll such as "12 dead", and then stays on for at least 6 hours. Separately, any story about a big quake, a flood, a fire or a storm that could hurt people gets a quiet card with no joke. The card also links to a charity, but only when something says people were hurt: a headline that reports harm to people or homes (damage, destroyed, homes, evacuated, displaced, injured, dead, killed, missing), or a USGS quake with a PAGER rating of yellow, orange or red or a tsunami flag. The link goes to the Red Cross for a place in the United States and to the international Red Cross and Red Crescent for a place in another country. A state or city names a US place; a bare "US" counts only when no other place is named; a region that other countries share (the Midwest, the Gulf Coast, the Northeast) names nothing, so a headline with only that gets no link. A warning, a forecast, a headline that says nobody was hurt (no damage, no injuries), an evacuation that has ended, or a quake that is only big gets the caption alone.

In quiet mode every day shows plain headlines and no jokes, and the editor stays off.

## Turn on X

The site works without X. To add live posts from breaking-news accounts:

1. In the repository, open Settings, then Secrets and variables, then Actions.
2. Under Secrets, add a repository secret named `X_BEARER_TOKEN` with your X API bearer token.
3. Optional: under Variables, add `X_DAILY_BUDGET_USD` to cap daily spend. The default is 0.50.

X runs at most once an hour and skips the call when it could go over the daily cap. The token is never printed. Remove the secret and X is off again.

## Turn on the editor

The site builds without it, and every day shows plain headlines until it is on. To have Claude write each day's edition:

1. In the repository, open Settings, then Secrets and variables, then Actions.
2. Under Secrets, add a repository secret named `ANTHROPIC_API_KEY` with an Anthropic API key.

The key is visible to the "Write today's edition" step and no other. It is never printed. Remove the secret and the editor goes quiet again: it says so in one log line and exits 0. To try it on your computer, run `ANTHROPIC_API_KEY=... npm run edit`. It reads `data/` and writes only today's file in `data/editions/`.

## The custom domain

The deploy uses GitHub Actions, so the repository has no `CNAME` file and no `.nojekyll`. The domain is set in the repository's Settings, under Pages, as the custom domain `didtheworldendtoday.com`. Tick Enforce HTTPS once GitHub's certificate is ready.

At the registrar, point the domain at GitHub Pages with these records:

- Four A records for the apex (`didtheworldendtoday.com`): `185.199.108.153`, `185.199.109.153`, `185.199.110.153` and `185.199.111.153`.
- One CNAME record for `www`, pointing at your GitHub Pages host, which is your GitHub username followed by `.github.io`.

`SITE_URL` in the workflow is the domain used for absolute links. Change it there if the domain ever changes.

## What is in the box

- `scripts/update.mjs`: the data pipeline (`npm run update`)
- `scripts/editor.mjs`: the editor that writes today's edition (`npm run edit`)
- `scripts/lib/editions.mjs`: the one check for editions, the plain-headline fallback, and the used-ids rule
- `scripts/build.mjs` and `scripts/templates/`: the site builder (`npm run build`)
- `scripts/serve.mjs`: the local server (`npm run serve`)
- `scripts/config.mjs`: every query, keyword and number in one place, including the news sites we never publish (`EXCLUDE_SOURCES`) and one-off headlines to hide (`HIDE_TITLES`)
- `assets/`: the page script and the fonts (League Gothic and Newsreader, with their licenses)
- `data/`: what the pipeline and the editor save, committed by the bot
- `test/`: the offline tests
- `quiet.json`: the manual quiet switch
