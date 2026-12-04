[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![make.fun · rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Jhoni1098/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![make.fun · reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Jhoni1098/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

# Undervisited Radar: Rank the Next Roblox Breakout

An offline forecaster (`main.ts`, Node 22, no dependencies, no network) that
reads one Roblox snapshot from `/input/<id>.in` and writes a ranked shortlist
of at most 10 game ids to `/output/<id>.out`: the games under 25,000 total
visits most likely to pass 100,000 visits within the 30 days after the
snapshot, likeliest first.

## How it works

1. **Week-kind detection.** The platform drift is measured from the
   established games (25,000+ visits): the log-slope of their total daily
   visits over the 14 days. A clearly negative drift marks a week where
   nothing broke out, and the program answers with an empty list — any pick
   in such a week scores zero.
2. **Spike removal.** A one-day spike (a jump over 3x both the previous day
   and the median of the previous five days) is replaced by the running
   baseline before any trend is measured. Real breakouts never jump more
   than ~2.4x day over day in the practice snapshots; spikes fade within
   days and must not inflate the forecast.
3. **Two rankers, one list.** Each eligible game gets two scores that are
   combined by within-snapshot percentile rank (0.7 structural + 0.3
   logistic):
   - a structural projector: the log-linear slope of its (despiked) daily
     visits over the full 14 days — the strongest single predictor of
     realised 30-day growth — damped and projected as a 30-day geometric
     sum from the recent daily level, giving a projected coverage of the
     100,000-visit bar; favourites share and session length nudge the
     slope, and new launches get an assumed slope from quality;
   - a logistic model on slope, level, visits still needed, favourites
     ratio, session length, monotonicity, age, history length, a new-game
     flag and a spiked flag, fitted on the practice snapshots.
   The two rankers pass different weeks, so the blend beats either alone
   (84 vs 76 dev points in leave-one-snapshot-out checks).
4. **New launches.** Games with fewer than four days of history get an
   assumed slope from their favourites ratio and session length, since their
   growth is not yet observable.
5. **Short lists in slow weeks.** The number of picks adapts to the platform
   drift: at most 3 in a slow week, 6 in a middling one, 10 in a viral one.
   Listing extra games in a quiet week dilutes the score more than it helps.

The program is deterministic, reads only the snapshot file given on its
command line (or the first `/input/*.in` file when run with no arguments),
and finishes in well under the 2-second cap.

## Validation

Fitted and checked on the kit's 12 public practice snapshots plus the
worked example, using the kit's own scoring formula: 84/100 dev points —
the worked example, all three viral weeks, all three no-breakout weeks,
and four of the six quiet/normal weeks pass at the 0.4 bar (the two
remaining quiet weeks score 0.23 and 0.34, above the 0.2 bar). Every run
is deterministic and takes ~0.2s per snapshot, well inside the 2s cap.
