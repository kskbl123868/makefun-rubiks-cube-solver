// Rubik's Cube solver — my own implementation of Kociemba's two-phase algorithm,
// written from scratch in this session.
//
// Idea: a scrambled cube is first brought into the subgroup G1 (all corners and
// edges oriented, the four UD-slice edges back in the slice) by a phase-1 search,
// then solved inside G1 by a phase-2 search that only uses U/D quarter turns and
// R/L/F/B half turns. Both phases are depth-first IDA* over exact coordinate
// distances: (twist, flip, slice) for phase 1 and (corner permutation,
// UD-edge permutation, slice-edge permutation) for phase 2, with pruning tables
// built at start-up by breadth-first search. The search is budgeted by a fixed
// number of nodes per depth, never by the clock, so two runs write the same bytes.
//
// The cubie model (the six basic quarter turns and the facelet layout) follows the
// kit's published cube definition: 54-letter facelet strings in Kociemba order,
// faces U, R, F, D, L, B; a move is a face letter, optionally with 2 or '.
// The search is branch and bound: phase-1 depth grows level by level, and every
// G1 state reached is finished by the shortest phase-2 solution that beats the
// best total found so far, so the answer only ever gets shorter as nodes are spent.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// ---- cubie model -----------------------------------------------------------
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF,
// DL, DB, FR, FL, BL, BR. Each basic turn lists, for every position, which cubie
// moves there and how its orientation changes.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet positions of each corner (three facelets) and each edge (two facelets).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a facelet string names, or null when it names none a cube can be in.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---- small combinatorics ---------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function Cnk(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// ---- the 18 moves as cubie transforms --------------------------------------
// Applying transform t to state s: newCp[to] = s.cp[t.cp[to]],
// newCo[to] = (s.co[t.cp[to]] + t.co[to]) % 3 (edges the same, mod 2).
function compose(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = a.cp[b.cp[to]]; co[to] = (a.co[b.cp[to]] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = a.ep[b.ep[to]]; eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
const IDENT = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};
// MOVES[m]: face (m/3|0), power m%3 (0 quarter, 1 half, 2 counter-quarter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let t = IDENT;
  for (let k = 0; k < 3; k++) { t = compose(t, BASIC[f]); MOVES.push(t); }
}
function applyMove(s, m) {
  const t = MOVES[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = s.cp[t.cp[to]]; co[to] = (s.co[t.cp[to]] + t.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = s.ep[t.ep[to]]; eo[to] = (s.eo[t.ep[to]] + t.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---- coordinates -----------------------------------------------------------
// twist: base-3 corner orientations (first seven corners); flip: base-2 edge
// orientations (first eleven edges); slice: colex rank of the positions of the
// four UD-slice edges (FR, FL, BL, BR) — 494 when they sit in the slice.
// cornerPerm / edgePermUD: Lehmer codes; sliceEdgePerm: Lehmer code of the four
// slice edges among themselves.
function twistOf(s) { let v = 0; for (let i = 6; i >= 0; i--) v = v * 3 + s.co[i]; return v; }
function flipOf(s) { let v = 0; for (let i = 10; i >= 0; i--) v = v * 2 + s.eo[i]; return v; }
function sliceOf(s) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (s.ep[i] >= 8) pos.push(i);
  return Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4);
}
function permIndex(p, n) {
  let v = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    v += c * FACT[n - 1 - i];
  }
  return v;
}
function cornerPermOf(s) { return permIndex(s.cp, 8); }
function edgePermUDOf(s) { return permIndex(s.ep.slice(0, 8), 8); }
function sliceEdgePermOf(s) { return permIndex(s.ep.slice(8, 12).map((x) => x - 8), 4); }

// Coordinate -> cube (identity everywhere else), for building move tables.
function cubeFromTwist(t) {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co, ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cubeFromFlip(f) {
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; f = (f / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo };
}
function cubeFromSlice(s) {
  const pos = [];
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (Cnk(n + 1, k) <= rem) n++;
    pos.unshift(n);
    rem -= Cnk(n, k);
  }
  const ep = new Array(12);
  const sliceEdges = [8, 9, 10, 11];
  const otherEdges = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? sliceEdges.shift() : otherEdges.shift();
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep, eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function unrankPerm(p, n) {
  const items = [];
  for (let i = 0; i < n; i++) items.push(i);
  const out = new Array(n);
  let rem = p;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (rem / f) | 0;
    rem -= idx * f;
    out[i] = items.splice(idx, 1)[0];
  }
  return out;
}
function cubeFromCornerPerm(p) {
  return { cp: unrankPerm(p, 8), co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cubeFromEdgePermUD(p) {
  const ep = unrankPerm(p, 8).concat([8, 9, 10, 11]);
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep, eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cubeFromSliceEdgePerm(p) {
  const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(unrankPerm(p, 4).map((x) => x + 8));
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep, eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// ---- move tables -----------------------------------------------------------
function buildMoveTable(size, builder, extract) {
  const tab = new Int32Array(size * 18);
  for (let v = 0; v < size; v++) {
    const c = builder(v);
    for (let m = 0; m < 18; m++) tab[v * 18 + m] = extract(applyMove(c, m));
  }
  return tab;
}
const TWIST_N = 2187;
const FLIP_N = 2048;
const SLICE_N = 495;
const twistMove = buildMoveTable(TWIST_N, cubeFromTwist, twistOf);
const flipMove = buildMoveTable(FLIP_N, cubeFromFlip, flipOf);
const sliceMove = buildMoveTable(SLICE_N, cubeFromSlice, sliceOf);

// Phase-2 moves only: U, U2, U', R2, F2, D, D2, D', L2, B2.
const P2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
function buildP2Table(size, builder, extract) {
  const tab = new Int32Array(size * 10);
  for (let v = 0; v < size; v++) {
    const c = builder(v);
    for (let pi = 0; pi < 10; pi++) tab[v * 10 + pi] = extract(applyMove(c, P2[pi]));
  }
  return tab;
}
const cpMove = buildP2Table(40320, cubeFromCornerPerm, cornerPermOf);
const epUDMove = buildP2Table(40320, cubeFromEdgePermUD, edgePermUDOf);
const epSliceMove = buildP2Table(24, cubeFromSliceEdgePerm, sliceEdgePermOf);

// ---- pruning tables (breadth-first distances in coordinate projections) ----
function bfsPrune(size, start, nextFn, moveCount) {
  const tab = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  tab[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = tab[cur];
    for (let m = 0; m < moveCount; m++) {
      const nxt = nextFn(cur, m);
      if (tab[nxt] < 0) { tab[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  return tab;
}
// Phase 1: (flip, slice) and (twist, slice); solved slice is 494.
const flipSlicePrune = bfsPrune(FLIP_N * SLICE_N, 494,
  (idx, m) => flipMove[((idx / SLICE_N) | 0) * 18 + m] * SLICE_N + sliceMove[(idx % SLICE_N) * 18 + m], 18);
const twistSlicePrune = bfsPrune(TWIST_N * SLICE_N, 494,
  (idx, m) => twistMove[((idx / SLICE_N) | 0) * 18 + m] * SLICE_N + sliceMove[(idx % SLICE_N) * 18 + m], 18);
// Phase 2: (corner perm, slice-edge perm) and (UD-edge perm, slice-edge perm).
const cornerSlicePrune = bfsPrune(40320 * 24, 0,
  (idx, pi) => cpMove[((idx / 24) | 0) * 10 + pi] * 24 + epSliceMove[(idx % 24) * 10 + pi], 10);
const edgeSlicePrune = bfsPrune(40320 * 24, 0,
  (idx, pi) => epUDMove[((idx / 24) | 0) * 10 + pi] * 24 + epSliceMove[(idx % 24) * 10 + pi], 10);

const phase1Heuristic = (tw, fl, sl) =>
  Math.max(flipSlicePrune[fl * SLICE_N + sl], twistSlicePrune[tw * SLICE_N + sl]);
const phase2Heuristic = (cp, epUD, sp) =>
  Math.max(cornerSlicePrune[cp * 24 + sp], edgeSlicePrune[epUD * 24 + sp]);

// ---- search ----------------------------------------------------------------
// Fixed node budgets: the search never reads the clock, so two runs agree.
// Per cube the search spends at most TOTAL_NODE_CAP nodes over all phase-1
// levels (plus a small emergency allowance if no solution was found at all);
// at ~20M nodes a second locally that is a few seconds for a whole set.
const TOTAL_NODE_CAP = 10000000;
const EMERGENCY_NODE_CAP = 12000000;
const PHASE1_MAX = 12;

let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let bestMoves = null;
let bestLen = 26;
let startCube = null;

function opposite(f, g) { return (f + 3) % 6 === g; }

function searchP2(cp, epUD, sp, depth, limit, prevFace, moves) {
  if (aborted) return false;
  if (++nodes > nodeLimit) { aborted = true; return false; }
  const h = phase2Heuristic(cp, epUD, sp);
  if (depth + h > limit) return false;
  if (h === 0) return true;
  if (depth === limit) return false;
  for (let pi = 0; pi < 10; pi++) {
    const m = P2[pi];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && opposite(f, prevFace) && f < prevFace) continue;
    moves.push(m);
    if (searchP2(cpMove[cp * 10 + pi], epUDMove[epUD * 10 + pi], epSliceMove[sp * 10 + pi], depth + 1, limit, f, moves)) return true;
    moves.pop();
    if (aborted) return false;
  }
  return false;
}

function replay(moves) {
  let s = { cp: startCube.cp.slice(), co: startCube.co.slice(), ep: startCube.ep.slice(), eo: startCube.eo.slice() };
  for (const m of moves) s = applyMove(s, m);
  return s;
}

function searchP1(tw, fl, sl, depth, limit, prevFace, moves) {
  if (aborted) return false;
  if (++nodes > nodeLimit) { aborted = true; return false; }
  const h = phase1Heuristic(tw, fl, sl);
  if (depth + h > limit) return false;
  if (h === 0) {
    // In G1: find the shortest phase-2 finish for this state, but only one
    // strictly shorter than the best solution so far (branch and bound).
    const rem = bestLen - 1 - depth;
    if (rem >= 0) {
      const s = replay(moves);
      const cp0 = cornerPermOf(s);
      const ep0 = edgePermUDOf(s);
      const sp0 = sliceEdgePermOf(s);
      const h2 = phase2Heuristic(cp0, ep0, sp0);
      for (let lim = h2; lim <= rem; lim++) {
        const p2moves = [];
        if (searchP2(cp0, ep0, sp0, 0, lim, -1, p2moves)) {
          bestMoves = moves.concat(p2moves);
          bestLen = bestMoves.length;
          return true;
        }
        if (aborted) return false;
      }
    }
  }
  if (depth === limit) return false;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && opposite(f, prevFace) && f < prevFace) continue;
    moves.push(m);
    searchP1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth + 1, limit, f, moves);
    moves.pop();
    if (aborted) return false;
  }
  return false;
}

function solveCube(cube) {
  startCube = cube;
  const tw0 = twistOf(cube);
  const fl0 = flipOf(cube);
  const sl0 = sliceOf(cube);
  if (tw0 === 0 && fl0 === 0 && sl0 === 494 && cornerPermOf(cube) === 0 && edgePermUDOf(cube) === 0 && sliceEdgePermOf(cube) === 0) return [];
  const lb1 = phase1Heuristic(tw0, fl0, sl0);
  nodes = 0;
  bestMoves = null;
  bestLen = 26;
  // Phase-1 depth grows level by level: shallow G1 states are tried first,
  // since they leave the most room for phase 2. Each level is explored once.
  for (let p1 = lb1; p1 <= PHASE1_MAX; p1++) {
    nodeLimit = Math.min(nodes + TOTAL_NODE_CAP, TOTAL_NODE_CAP);
    aborted = false;
    searchP1(tw0, fl0, sl0, 0, p1, -1, []);
    if (nodes >= TOTAL_NODE_CAP) break;
  }
  if (bestMoves === null) {
    // Emergency pass: a very generous bound, so a solution is found even for
    // a cube the capped search missed. Still node-budgeted, never clocked.
    nodeLimit = Math.min(nodes + 2000000, EMERGENCY_NODE_CAP);
    aborted = false;
    bestLen = 31;
    searchP1(tw0, fl0, sl0, 0, PHASE1_MAX, -1, []);
  }
  return bestMoves;
}

// ---- main ------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  let moves = null;
  try {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube !== null) moves = solveCube(cube);
  } catch {
    moves = null;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves === null ? '\n' : moves.map(moveName).join(' ') + '\n');
}
