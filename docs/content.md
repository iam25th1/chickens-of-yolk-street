# Content packs

`npm run content` turns the live game's Graph Sharding data into ready-to-post pictures, clips and
drafted captions. Nothing is posted anywhere: every pack is a folder for 25TH to pick from and post
by hand.

The generator lives in [scripts/content/](../scripts/content/):

| File | Does |
|---|---|
| `query.ts` | reads `graph_runs`, `market_days` and `inference_usage` from the live database, read only (`default_transaction_read_only=on`, SELECT statements only); the address comes from yolkstreet's env in Pier and is never printed; every trace is scrubbed and agent text loses any em or en dash |
| `period.ts` | the numbers: the period, held agent days, the picks, the flow, the regime calls, the price line, hourly spend, code vs model (pure functions, unit tested) |
| `captions.ts` | one drafted X post per visual and a long post, filled from the numbers (unit tested) |
| `draw.ts` | the pictures, in the game's pico look, rasterised by Playwright's Chromium |
| `haggle.ts` | the haggle split screen, recorded on a local copy |
| `timelapse.ts` | the `/brain` timelapse, from the public page |
| `pack.ts` | one pack: everything above, the secret scan, then the folder |
| `schedule.ts` | the launchd schedule |

## What a pack holds

Each pack is `~/Documents/coys-content/<YYYY-MM-DD-HHMM-UTC>/`. It covers the period since the last
saved pack (the first pack covers the UTC day so far), plus the UTC day so far for the day totals.

| File | Shows |
|---|---|
| `agent-of-the-day-*.png` | the most interesting real graph run of the period: a non-HOLD agent-day move with a strong line (an offer to a player first; runs made for footage only when nothing else qualifies, replays never), its path lit on the agent-day graph, each step's output and cost, the agent and the time |
| `decision-flow-*.png` | every agent day in the period: held at the skip check with no model call (from the per-day counter, as a difference from the last pack's reading), then the agent-day graph or the plain SERV call, Jev's move split (HOLD, SELL, BUY_FEED, OFFER), the model step and the check |
| `jev-vs-market-*.png` | one white egg's price at each day close in the period, with every one of Jev's market-regime calls (GLUT, BALANCED, SHORTAGE, CRASH) marked on it and in a lane per regime |
| `haggle-of-the-day.mp4` | the best real haggle-round run of the period (a COUNTER with a line first; replays never count), 10 to 20 seconds at 1920x1080: the offer card on the left, recreated on a local copy with the same agent, price and line and zoomed once it opens, and haggle-round lighting step by step on the right from the real trace. Left out, with a note, when no real haggle happened |
| `spend-vs-cap-*.png` | model spend by UTC hour for the day so far from the traces, the running total against the $1.50 cap, and the day's counted total |
| `code-vs-model-*.png` | today's graph steps by type (code, Jev decisions, agent steps), the code share, and the agent days settled with no model call |
| `strategy-notes-*.png` | up to 3 weekly-strategy notes from the period, written by a model (never the rules' template), one per agent; left out when there is none |
| `brain-timelapse.mp4` | the public `/brain` page watched for 60 minutes in a fresh browser that has never signed in, played back in about 20 seconds (first and last packs of a schedule) |
| `captions.md` | one drafted X post per visual (under 280 characters, tags `@openservai` and `#SERVHackathon`, no em dashes), alt text for each, and a long post combining the pack |
| `pack.json` | the numbers behind every visual, so each can be checked |

Every picture comes at 1920x1080 and 1080x1350. Script, decision and agent steps keep the game's
colours (green, gold, blue); no purple, no gradients, no screen shake.

## Checks

- Each pack is made in `~/.coys/content-work/` and moved into `~/Documents/coys-content/` only after
  the scan passes on every file: graph ids, emails, tokens, keys, and the exact value of every key in
  yolkstreet's Pier env and `~/coys.env` (read only). A pack that fails is deleted, not saved. The
  scan prints counts and file names only.
- Both clips pass `scripts/demo-video/flashcheck.py`; a clip that fails is left out of the pack.
- `scripts/test/content-period.test.ts` and `scripts/test/content-captions.test.ts` cover the period
  queries, the picks and the caption number fill.
- Not checkable headlessly: how the pictures read on a phone.

## The local copy (haggle clip only)

The newest `~/.coys/backups` dump is restored into a local database named `coys_content_demo`
(`CONTENT_DEMO_DATABASE_URL` for another; the name must contain "demo" and the host must be this
machine), seeded with `scripts/demo-video/seed.ts`, and served by the built game
(`apps/server/dist`) with `DEMO_MODE=1`, chain writes off and no model keys. The card is inserted
there and arrives by the game's own delivery. Its price box is set to the player's real counter from
the trace (the box steps by 2% of the offer, so the card's own price state is set on the local copy)
and read back: the box, the COUNTER button and the banner show the same price, and `pack.json` keeps
what the screen showed (`clip.priceBox`). Nothing touches the live game or its database.

## The schedule

The schedule runs from its own checkout of main, `~/.coys/content-runner` on the Pier host, so the
working copy (`~/.coys/work`) can change branches without touching the packs. Set it up, or bring
it up to date, with:

```
git clone --branch main https://github.com/iam25th1/chickens-of-yolk-street.git ~/.coys/content-runner   # once
git -C ~/.coys/content-runner pull --ff-only                                                             # later
cd ~/.coys/content-runner && npm ci --ignore-scripts && npm run build
```

Then, from the runner:

```
npm run content -- --timelapse                        # pack 1, now (about an hour, for the timelapse)
npm run content:schedule -- install --first <ISO time pack 1 started>
npm run content:schedule -- status
```

`install` writes the launchd user agent `com.25th.coys-content` (`~/Library/LaunchAgents`), which
runs `scripts/content/schedule.ts run` from the checkout `install` was run from (its node, tsx,
scripts and built game) at the planned times: every 6 hours
after pack 1, 8 packs in all, the last with the timelapse. After the last pack it removes its plist
and boots itself out. It starts nothing but its own pack run and touches no other process. Its log is
`~/.coys/logs/content.log`; its state is `~/.coys/content-schedule.json`.

To stop it early, in one line:

```
launchctl bootout gui/$(id -u)/com.25th.coys-content; rm -f ~/Library/LaunchAgents/com.25th.coys-content.plist
```
