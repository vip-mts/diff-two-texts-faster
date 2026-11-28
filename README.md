# diff-two-texts-faster

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/vip-mts/diff-two-texts-faster/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/vip-mts/diff-two-texts-faster/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for make.fun's makefun-diff 1.0.0: `solve.js` answers every case exactly as makefun-diff does, and `main.ts` is the program the harness runs.

## Run

The harness runs `node /bot/main.ts`: it reads every case from `/input/cases.json`, answers each one alone with `run` from `solve.js`, and writes `/output/answers.json`.

## How it is faster

- Lines are interned to small integer ids shared by both texts, so comparing two lines is one integer comparison, and it is exact.
- Myers's greedy search keeps the furthest old position on each diagonal in plain `Int32Array`s — no path object allocated per step — and traces the edit script back from the stored arrays, with makefun-diff's deletion tie-break.
