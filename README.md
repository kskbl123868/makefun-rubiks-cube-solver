[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kskbl123868/makefun-rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kskbl123868/makefun-rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# makefun-rubiks-cube-solver

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206):
one program, `main.ts` (Node 22, no dependencies), answers all 10 cubes of a
set in a single run, writing `/output/<id>/solution.txt` for each.

## How it solves

My own implementation of Kociemba's two-phase algorithm, written from scratch:

- **Phase 1** brings the cube into subgroup G1 (corners and edges oriented,
  the four UD-slice edges back in the slice) with a depth-first IDA* search
  over the (twist, flip, slice) coordinates.
- **Phase 2** solves inside G1 using only U/D quarter turns and R/L/F/B half
  turns, searching the (corner permutation, UD-edge permutation, slice-edge
  permutation) coordinates.
- Both phases use exact pruning tables built at start-up by breadth-first
  search, and the search is branch and bound: phase-1 depth grows level by
  level, and every G1 state reached is finished by the shortest phase-2
  solution that beats the best total found so far.
- The search is budgeted by a fixed number of nodes per cube (10M, plus a
  small emergency allowance), never by the clock, so two runs write the same
  bytes — the program reads no clock, no randomness and no environment.

## Local verification

- Practice set (10 cubes, 16–18 move scrambles): all 10 solved, solutions
  19–21 moves, score **646,294** (house baseline two-phase 1.0.0 scores
  585,405 on the same set). Two runs write byte-identical outputs.
- 20 freshly generated scrambles (same generator rules): all solved,
  solutions 18–21 moves, score **649,580** (baseline 570,703).

Run it locally on the practice set:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT. See `LICENSE`.
