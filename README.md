# rubiks-cube-solver-01-run-20261129

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/muskabc/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/muskabc/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver in a single `main.ts` (Node 22, no dependencies), built for make.fun's
[Build the best Rubik's Cube solver](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) bounty ($175 in USDC).

It implements Kociemba's two-phase algorithm from the cube's geometry up: stickers live on a 3x3x3 lattice,
face turns are layer rotations, and the cubie model is derived from those rotations. Phase 1 drives twist, flip
and the middle-slice edges into the subgroup ⟨U, D, R2, F2, L2, B2⟩; phase 2 finishes inside it. Both phases are
iterative-deepening searches pruned by exact distance tables built at startup. Each cube is attacked from six
views (three subgroup axes, each also on the inverse cube), and every view keeps searching for shorter solutions
until its share of a fixed node budget is spent — the budget counts search nodes, never the clock, so two runs on
the same set write byte-identical answers.

On the kit's practice set it solves all 10 cubes in 16–20 moves (score 715,552 of 1,000,000, against the house
baseline's 564,967), in about 15 seconds of the 60-second wall.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (54-letter facelet string) and writes `/output/<id>/solution.txt` (move string,
half-turn metric) for every instance, in one run.

## License

MIT (see [LICENSE](LICENSE)).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
