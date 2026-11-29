// Rubik's Cube solver for make.fun's rubiks-cube-solver-01 (run 20261129).
//
// Kociemba's two-phase algorithm, implemented here from the cube's geometry up:
// the 54 stickers live on a 3x3x3 lattice, face turns are quarter rotations of a
// layer, and the cubie model (corner/edge permutation + orientation) is derived
// from those rotations rather than tabulated by hand. Phase 1 drives twist,
// flip and the middle-slice edges into the subgroup <U, D, R2, F2, L2, B2>;
// phase 2 finishes inside that subgroup. Both phases are iterative-deepening
// searches pruned by exact distance tables built at startup.
//
// To beat a plain first-solution search, each cube is attacked from several
// views (the three choices of subgroup axis, each also on the inverse cube)
// and every view keeps searching for shorter solutions until its share of a
// fixed node budget is spent. The budget counts search nodes, never the clock,
// so two runs on the same set write byte-identical answers.
//
// Run locally on the practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Geometry: stickers on the lattice, face turns as layer rotations.
// Coordinates: x toward R, y toward U, z toward F. A sticker slot is a cubie
// position (each component -1, 0 or 1) plus the outward normal of its face.
// Facelet order follows Kociemba: faces U R F D L B, nine stickers each, read
// row by row looking at the face from outside (U up for the side faces, F at
// the bottom of U's picture and at the top of D's).

const FACE_LETTERS = 'URFDLB';

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Quarter turn of vector v about unit axis a. sign=+1 is the right-hand-rule
// direction (counter-clockwise seen from the tip of a), sign=-1 the other way.
const quarterTurn = (v, a, sign) => {
  const along = dot(a, v);
  const swept = cross(a, v);
  return [
    a[0] * along + sign * swept[0],
    a[1] * along + sign * swept[1],
    a[2] * along + sign * swept[2],
  ];
};

const FACE_DEF = [
  { normal: [0, 1, 0], up: [0, 0, -1] }, // U, B at the top of the picture
  { normal: [1, 0, 0], up: [0, 1, 0] }, // R
  { normal: [0, 0, 1], up: [0, 1, 0] }, // F
  { normal: [0, -1, 0], up: [0, 0, 1] }, // D, F at the top of the picture
  { normal: [-1, 0, 0], up: [0, 1, 0] }, // L
  { normal: [0, 0, -1], up: [0, 1, 0] }, // B
];

// The 54 sticker slots in facelet order, plus a lookup from (position, normal).
const SLOTS = [];
const SLOT_INDEX = new Map();
for (let f = 0; f < 6; f++) {
  const { normal, up } = FACE_DEF[f];
  const right = cross([-normal[0], -normal[1], -normal[2]], up);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const pos = [
        normal[0] + right[0] * (c - 1) - up[0] * (r - 1),
        normal[1] + right[1] * (c - 1) - up[1] * (r - 1),
        normal[2] + right[2] * (c - 1) - up[2] * (r - 1),
      ];
      SLOT_INDEX.set(pos.join(',') + '|' + normal.join(','), SLOTS.length);
      SLOTS.push({ pos, normal, face: f });
    }
  }
}
const slotAt = (pos, normal) => SLOT_INDEX.get(pos.join(',') + '|' + normal.join(','));

// A face turn as a sticker permutation: perm[i] is where the sticker sitting
// in slot i lands. Clockwise seen from outside the face is a -90 degree turn
// about the face's outward normal, applied to that face's layer only.
function faceTurnPerm(face) {
  const axis = FACE_DEF[face].normal;
  const perm = new Int8Array(54);
  for (let i = 0; i < 54; i++) {
    const { pos, normal } = SLOTS[i];
    if (dot(pos, axis) !== 1) {
      perm[i] = i;
    } else {
      perm[i] = slotAt(quarterTurn(pos, axis, -1), quarterTurn(normal, axis, -1));
    }
  }
  return perm;
}
const FACE_PERM = [0, 1, 2, 3, 4, 5].map(faceTurnPerm);

function applyPermToFacelets(facelets, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = facelets[i];
  return out;
}

// Whole-cube rotations, used later to view a cube from another axis. A
// rotation turns every sticker (position and normal alike); afterwards the
// colour letters are renamed so each centre again names its own face.
function rotationView(axis, sign) {
  const perm = new Int8Array(54);
  for (let i = 0; i < 54; i++) {
    perm[i] = slotAt(quarterTurn(SLOTS[i].pos, axis, sign), quarterTurn(SLOTS[i].normal, axis, sign));
  }
  // rename[f] = the face whose centre slot now holds face f's centre sticker.
  const rename = new Int8Array(6);
  for (let f = 0; f < 6; f++) rename[f] = (perm[f * 9 + 4] / 9) | 0;
  const invRename = new Int8Array(6);
  for (let f = 0; f < 6; f++) invRename[rename[f]] = f;
  return { perm, rename, invRename };
}
const VIEW_IDENTITY = { perm: null, rename: null, invRename: null };
const VIEW_ROT_X = rotationView([1, 0, 0], 1); // subgroup axis becomes F-B
const VIEW_ROT_Z = rotationView([0, 0, 1], 1); // subgroup axis becomes R-L

function rotatedFacelets(facelets, view) {
  if (!view.perm) return facelets.slice();
  const turned = applyPermToFacelets(facelets, view.perm);
  return turned.map((ch) => FACE_LETTERS[view.rename[FACE_LETTERS.indexOf(ch)]]);
}

// ---------------------------------------------------------------------------
// Cubie model. Corners in the order URF UFL ULB UBR DFR DLF DBL DRB, edges
// UR UF UL UB DR DF DL DB FR FL BL BR (the last four are the middle slice).
// A state is cp/co for corners (which cubie sits in each position, and how it
// is twisted) and ep/eo for edges. Corner orientation counts how far the
// cubie's U/D-coloured sticker has rotated away from the U/D face, measured
// counter-clockwise seen from outside the corner; edge orientation is 0 when
// the cubie's primary sticker (U/D colour for U/D edges, F/B colour for slice
// edges) lies on the position's primary face.

const CORNER_POS = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const EDGE_POS = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];

// The sticker slots of each cubie position, primary slot first. For corners
// the remaining two follow counter-clockwise seen from outside the corner,
// which is the order whose (primary, second, third) normals form a
// right-handed triple.
function cornerSlots(pos) {
  const ny = [0, pos[1], 0];
  const nx = [pos[0], 0, 0];
  const nz = [0, 0, pos[2]];
  const rest = dot(ny, cross(nx, nz)) > 0 ? [nx, nz] : [nz, nx];
  return [ny, ...rest].map((n) => slotAt(pos, n));
}
function edgeSlots(pos) {
  const normals = [];
  if (pos[0] !== 0) normals.push([pos[0], 0, 0]);
  if (pos[1] !== 0) normals.push([0, pos[1], 0]);
  if (pos[2] !== 0) normals.push([0, 0, pos[2]]);
  // Primary: the U/D sticker for U/D edges, the F/B sticker for slice edges.
  const primaryAxis = pos[1] !== 0 ? 1 : 2;
  normals.sort((a, b) => (b[primaryAxis] !== 0) - (a[primaryAxis] !== 0));
  return normals.map((n) => slotAt(pos, n));
}
const CORNER_SLOTS = CORNER_POS.map(cornerSlots);
const EDGE_SLOTS = EDGE_POS.map(edgeSlots);

// The colours of each cubie at home, in slot order (primary colour first).
const CORNER_HOME = CORNER_SLOTS.map((slots) => slots.map((s) => FACE_LETTERS[SLOTS[s].face]));
const EDGE_HOME = EDGE_SLOTS.map((slots) => slots.map((s) => FACE_LETTERS[SLOTS[s].face]));

const identityCubie = () => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7],
  co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});
const cloneCubie = (c) => ({ cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() });

// Facelet array (54 letters) -> cubie state, or null if it names no real cube.
function cubieFromFacelets(facelets) {
  if (!Array.isArray(facelets) || facelets.length !== 54) return null;
  for (let f = 0; f < 6; f++) if (facelets[f * 9 + 4] !== FACE_LETTERS[f]) return null;
  const cubie = identityCubie();
  const usedCorner = new Set();
  for (let i = 0; i < 8; i++) {
    const slots = CORNER_SLOTS[i];
    let ori = 0;
    while (ori < 3 && facelets[slots[ori]] !== 'U' && facelets[slots[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const colours = [0, 1, 2].map((n) => facelets[slots[(ori + n) % 3]]);
    const j = CORNER_HOME.findIndex((h) => h[0] === colours[0] && h[1] === colours[1] && h[2] === colours[2]);
    if (j < 0 || usedCorner.has(j)) return null;
    usedCorner.add(j);
    cubie.cp[i] = j;
    cubie.co[i] = ori;
  }
  const usedEdge = new Set();
  for (let i = 0; i < 12; i++) {
    const slots = EDGE_SLOTS[i];
    const a = facelets[slots[0]];
    const b = facelets[slots[1]];
    let j = EDGE_HOME.findIndex((h) => h[0] === a && h[1] === b);
    let ori = 0;
    if (j < 0) {
      j = EDGE_HOME.findIndex((h) => h[0] === b && h[1] === a);
      ori = 1;
    }
    if (j < 0 || usedEdge.has(j)) return null;
    usedEdge.add(j);
    cubie.ep[i] = j;
    cubie.eo[i] = ori;
  }
  return cubie;
}

function faceletsFromCubie(cubie) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) out[f * 9 + 4] = FACE_LETTERS[f];
  for (let i = 0; i < 8; i++) {
    const home = CORNER_HOME[cubie.cp[i]];
    for (let n = 0; n < 3; n++) out[CORNER_SLOTS[i][(cubie.co[i] + n) % 3]] = home[n];
  }
  for (let i = 0; i < 12; i++) {
    const home = EDGE_HOME[cubie.ep[i]];
    for (let n = 0; n < 2; n++) out[EDGE_SLOTS[i][(cubie.eo[i] + n) % 2]] = home[n];
  }
  return out;
}

const isSolvedCubie = (c) =>
  c.cp.every((v, i) => v === i) && c.co.every((v) => v === 0) &&
  c.ep.every((v, i) => v === i) && c.eo.every((v) => v === 0);

// Apply move-cubie m to state c in place: position `to` receives the cubie
// that m's permutation brings there, orientations adding modulo 3 / 2.
function multiplyInPlace(c, m) {
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}

// The six quarter turns as cubies, derived by turning the solved cube's
// stickers and reading the cubies back. Moves are numbered face*3 + power
// (power 0, 1, 2 = quarter, half, three-quarter turn of that face).
const SOLVED_FACELETS = faceletsFromCubie(identityCubie());
const BASIC_MOVE = FACE_PERM.map((perm) => cubieFromFacelets(applyPermToFacelets(SOLVED_FACELETS, perm)));
const MOVE_CUBIE = [];
for (let face = 0; face < 6; face++) {
  let acc = identityCubie();
  for (let power = 0; power < 3; power++) {
    acc = multiplyInPlace(cloneCubie(acc), BASIC_MOVE[face]);
    MOVE_CUBIE.push(acc);
  }
}
const moveFace = (m) => (m / 3) | 0;
const MOVE_SUFFIX = ['', '2', "'"];
const moveName = (m) => FACE_LETTERS[moveFace(m)] + MOVE_SUFFIX[m % 3];
const INVERSE_POWER = [2, 1, 0];

// The inverse cube: solving it and reversing the answer solves the original.
function inverseCubie(c) {
  const inv = identityCubie();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1 tracks corner twist (3^7), edge flip (2^11) and where
// the four slice edges sit (choose 4 of 12), the last two combined with the
// slice edges' own order into one coordinate of 495*24 values so phase 2 can
// pick the slice order up where phase 1 leaves it. Phase 2 tracks the full
// corner permutation, the U/D-edge permutation (8! each) and the slice order.

const FACTORIAL = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOMIAL = [];
for (let n = 0; n <= 12; n++) {
  BINOMIAL.push([]);
  for (let k = 0; k <= n; k++) {
    BINOMIAL[n][k] = k === 0 || k === n ? 1 : BINOMIAL[n - 1][k - 1] + BINOMIAL[n - 1][k];
  }
}
const choose = (n, k) => (k < 0 || k > n || n < 0 ? 0 : BINOMIAL[n][k]);

// Lehmer rank of a permutation of 0..n-1, and its inverse.
function permRank(p) {
  let rank = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    rank += smaller * FACTORIAL[p.length - 1 - i];
  }
  return rank;
}
function permUnrank(rank, n) {
  const pool = Array.from({ length: n }, (_, i) => i);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const idx = (rank / FACTORIAL[i]) | 0;
    rank %= FACTORIAL[i];
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

const twistOf = (co) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + co[i];
  return v;
};
function twistUnrank(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
const flipOf = (eo) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + eo[i];
  return v;
};
function flipUnrank(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    sum += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = (2 - (sum % 2)) % 2;
  return eo;
}

// Positions of the slice edges (cubies 8..11) as a combination rank. The
// rank counts down from the colex maximum so that 0 means the slice edges
// are home in the middle slice (positions 8..11), the phase-1 goal.
function sliceRankOf(ep) {
  let rank = 0;
  let seen = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      seen++;
      rank += choose(i, seen);
    }
  }
  return 494 - rank;
}
function slicePositions(rank) {
  const pos = [];
  let rest = 494 - rank;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (choose(p + 1, k) <= rest) p++;
    pos.unshift(p);
    rest -= choose(p, k);
  }
  return pos;
}
// The slice edges in position order, as a permutation of 0..3 (cubie - 8).
function slicePermOf(ep) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) seq.push(ep[i] - 8);
  return permRank(seq);
}
const frtobrOf = (ep) => sliceRankOf(ep) * 24 + slicePermOf(ep);
function frtobrUnrank(v) {
  const positions = slicePositions((v / 24) | 0);
  const order = permUnrank(v % 24, 4);
  const ep = new Array(12).fill(-1);
  positions.forEach((p, k) => { ep[p] = order[k] + 8; });
  let next = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = next++;
  return ep;
}

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_FRTOBR = 11880;
const N_PERM8 = 40320;

// Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const PHASE2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_PHASE2_MOVE = new Uint8Array(18);
for (const m of PHASE2_MOVES) IS_PHASE2_MOVE[m] = 1;

// Moves that may follow a move of a given face (index 6 = start of search):
// never the same face twice, and of an opposite pair only in the order
// U before D, R before L, F before B (opposite turns commute, so no solution
// is lost). Phase 2's list is the same rule restricted to its ten moves.
function allowedNext(moves) {
  const table = [];
  for (let last = 0; last < 7; last++) {
    table.push(Int8Array.from(moves.filter((m) => {
      const f = moveFace(m);
      return last === 6 || (f !== last && !(last >= 3 && f === last - 3));
    })));
  }
  return table;
}
const NEXT1 = allowedNext(Array.from({ length: 18 }, (_, m) => m));
const NEXT2 = allowedNext(PHASE2_MOVES);

// ---------------------------------------------------------------------------
// Move tables: for each coordinate value and each of the 18 moves, the new
// coordinate. Built by materialising a representative cubie per value,
// turning it, and reading the coordinate back.

function buildMoveTable(size, makeCubie, readCoord, moves) {
  const table = new Int32Array(size * 18);
  for (let v = 0; v < size; v++) {
    const base = makeCubie(v);
    for (const m of moves) {
      const turned = multiplyInPlace(cloneCubie(base), MOVE_CUBIE[m]);
      table[v * 18 + m] = readCoord(turned);
    }
  }
  return table;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
const TWIST_MOVE = buildMoveTable(N_TWIST, (t) => {
  const c = identityCubie();
  c.co = twistUnrank(t);
  return c;
}, (c) => twistOf(c.co), ALL_MOVES);
const FLIP_MOVE = buildMoveTable(N_FLIP, (f) => {
  const c = identityCubie();
  c.eo = flipUnrank(f);
  return c;
}, (c) => flipOf(c.eo), ALL_MOVES);
const FRTOBR_MOVE = buildMoveTable(N_FRTOBR, (v) => {
  const c = identityCubie();
  c.ep = frtobrUnrank(v);
  return c;
}, (c) => frtobrOf(c.ep), ALL_MOVES);
const CORNER_MOVE = buildMoveTable(N_PERM8, (v) => {
  const c = identityCubie();
  c.cp = permUnrank(v, 8);
  return c;
}, (c) => permRank(c.cp), ALL_MOVES);
// The U/D-edge permutation is only meaningful inside the phase-2 subgroup,
// so only the ten phase-2 moves get entries.
const UDEDGE_MOVE = buildMoveTable(N_PERM8, (v) => {
  const c = identityCubie();
  const p = permUnrank(v, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
}, (c) => permRank(c.ep.slice(0, 8)), PHASE2_MOVES);

// Slice-only transitions, squeezed out of the combined coordinate: in phase 1
// only the combination rank matters, in phase 2 only the slice order.
const SLICE_MOVE = new Int32Array(N_SLICE * 18);
for (let s = 0; s < N_SLICE; s++) {
  for (let m = 0; m < 18; m++) SLICE_MOVE[s * 18 + m] = (FRTOBR_MOVE[s * 24 * 18 + m] / 24) | 0;
}
const SLICEPERM_MOVE = new Int32Array(24 * 18);
for (let p = 0; p < 24; p++) {
  for (const m of PHASE2_MOVES) SLICEPERM_MOVE[p * 18 + m] = FRTOBR_MOVE[p * 18 + m] % 24;
}

// ---------------------------------------------------------------------------
// Pruning tables: exact distances to the goal in a projected coordinate
// pair, by breadth-first search from the solved projection.

function buildPruning(size, moves, step) {
  const dist = new Uint8Array(size).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1;
    for (const m of moves) {
      const nxt = step(cur, m);
      if (dist[nxt] === 255) {
        dist[nxt] = d;
        queue[tail++] = nxt;
      }
    }
  }
  return dist;
}

const TWIST_SLICE_DIST = buildPruning(N_TWIST * N_SLICE, ALL_MOVES, (i, m) => {
  const slice = i % N_SLICE;
  const twist = (i / N_SLICE) | 0;
  return TWIST_MOVE[twist * 18 + m] * N_SLICE + SLICE_MOVE[slice * 18 + m];
});
const FLIP_SLICE_DIST = buildPruning(N_FLIP * N_SLICE, ALL_MOVES, (i, m) => {
  const slice = i % N_SLICE;
  const flip = (i / N_SLICE) | 0;
  return FLIP_MOVE[flip * 18 + m] * N_SLICE + SLICE_MOVE[slice * 18 + m];
});
const CORNER_SLICE_DIST = buildPruning(N_PERM8 * 24, PHASE2_MOVES, (i, m) => {
  const sp = i % 24;
  const cp = (i / 24) | 0;
  return CORNER_MOVE[cp * 18 + m] * 24 + SLICEPERM_MOVE[sp * 18 + m];
});
const EDGE_SLICE_DIST = buildPruning(N_PERM8 * 24, PHASE2_MOVES, (i, m) => {
  const sp = i % 24;
  const ep = (i / 24) | 0;
  return UDEDGE_MOVE[ep * 18 + m] * 24 + SLICEPERM_MOVE[sp * 18 + m];
});


// ---------------------------------------------------------------------------
// The two-phase search. Phase 1 is iterative-deepening DFS over (twist, flip,
// slice) pruned by the two phase-1 distance tables; every phase-1 solution
// hands its cube to phase 2, which searches (corner perm, U/D-edge perm,
// slice order) with the ten subgroup moves. The driver walks phase-1 depth
// upward and keeps the shortest complete solution seen, stopping when the
// node budget runs out. `cap` bounds the total length worth looking for: only
// solutions strictly shorter than cap are reported.

function solveView(start, cap, nodeBudget) {
  const twist0 = twistOf(start.co);
  const flip0 = flipOf(start.eo);
  const frtobr0 = frtobrOf(start.ep);

  const path = new Int8Array(32);
  let best = null;
  let bestLen = cap;
  let nodes = 0;
  let exhausted = false;

  const phase1Bound = (twist, flip, slice) => Math.max(
    TWIST_SLICE_DIST[twist * N_SLICE + slice],
    FLIP_SLICE_DIST[flip * N_SLICE + slice],
  );
  const phase2Bound = (cp, ep, sp) => Math.max(
    CORNER_SLICE_DIST[cp * 24 + sp],
    EDGE_SLICE_DIST[ep * 24 + sp],
  );

  function phase2(depth, togo, cp, ep, sp, lastFace) {
    if (++nodes > nodeBudget) {
      exhausted = true;
      return false;
    }
    if (togo === 0) return phase2Bound(cp, ep, sp) === 0;
    if (phase2Bound(cp, ep, sp) > togo) return false;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        CORNER_MOVE[cp * 18 + m], UDEDGE_MOVE[ep * 18 + m], SLICEPERM_MOVE[sp * 18 + m],
        moveFace(m))) return true;
      if (exhausted) return false;
    }
    return false;
  }

  function handToPhase2(d1) {
    const state = cloneCubie(start);
    for (let i = 0; i < d1; i++) multiplyInPlace(state, MOVE_CUBIE[path[i]]);
    const cp = permRank(state.cp);
    const ep = permRank(state.ep.slice(0, 8));
    const sp = slicePermOf(state.ep);
    const lastFace = d1 === 0 ? 6 : moveFace(path[d1 - 1]);
    for (let d2 = phase2Bound(cp, ep, sp); d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, cp, ep, sp, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (exhausted) return;
    }
  }

  function phase1(depth, togo, twist, flip, frtobr, lastFace) {
    if (++nodes > nodeBudget) {
      exhausted = true;
      return;
    }
    const slice = (frtobr / 24) | 0;
    const bound = phase1Bound(twist, flip, slice);
    if (bound > togo) return;
    if (togo === 0) {
      // A phase-1 tail that is itself a phase-2 move belongs to phase 2;
      // the same solution is found with a shorter phase 1, so skip it here.
      if (bound === 0 && (depth === 0 || !IS_PHASE2_MOVE[path[depth - 1]])) handToPhase2(depth);
      return;
    }
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        TWIST_MOVE[twist * 18 + m], FLIP_MOVE[flip * 18 + m], FRTOBR_MOVE[frtobr * 18 + m],
        moveFace(m));
      if (exhausted) return;
    }
  }

  const d1Start = phase1Bound(twist0, flip0, (frtobr0 / 24) | 0);
  for (let d1 = d1Start; d1 < bestLen && !exhausted; d1++) {
    phase1(0, d1, twist0, flip0, frtobr0, 6);
  }
  return best;
}

// Merge neighbouring turns of the same face (the seam between the phases can
// produce them): quarter turns add modulo 4, a full turn vanishes.
function mergeMoves(moves) {
  const out = [];
  for (const m of moves) {
    const face = moveFace(m);
    const quarters = (m % 3) + 1;
    if (out.length > 0 && moveFace(out[out.length - 1]) === face) {
      const total = ((out[out.length - 1] % 3) + 1 + quarters) % 4;
      out.pop();
      if (total !== 0) out.push(face * 3 + total - 1);
    } else {
      out.push(m);
    }
  }
  return out;
}

// One cube, several views: the three subgroup axes, each on the cube and on
// its inverse. Every view searches only for solutions shorter than the best
// so far, on an equal share of the cube's node budget.
const VIEWS = [
  { rot: VIEW_IDENTITY, invert: false },
  { rot: VIEW_IDENTITY, invert: true },
  { rot: VIEW_ROT_X, invert: false },
  { rot: VIEW_ROT_X, invert: true },
  { rot: VIEW_ROT_Z, invert: false },
  { rot: VIEW_ROT_Z, invert: true },
];

function solveCube(facelets, nodeBudget) {
  const base = cubieFromFacelets(facelets);
  if (base === null) return null;
  if (isSolvedCubie(base)) return [];
  const perView = Math.max(20000, Math.floor(nodeBudget / VIEWS.length));
  let best = null;
  for (const view of VIEWS) {
    if (best !== null && best.length <= 14) break; // at or under any par: full marks
    const seen = cubieFromFacelets(rotatedFacelets(facelets, view.rot));
    if (seen === null) continue;
    const target = view.invert ? inverseCubie(seen) : seen;
    const cap = best === null ? 23 : best.length;
    const found = solveView(target, cap, perView);
    if (found === null) continue;
    let moves = found;
    if (view.invert) {
      moves = moves.slice().reverse().map((m) => moveFace(m) * 3 + INVERSE_POWER[m % 3]);
    }
    if (view.rot.invRename) {
      moves = moves.map((m) => view.rot.invRename[moveFace(m)] * 3 + (m % 3));
    }
    moves = mergeMoves(moves);
    if (best === null || moves.length < best.length) best = moves;
  }
  if (best === null) {
    // Should not happen with a sane budget; spend a larger share on the
    // plain view rather than leave the cube unanswered.
    best = solveView(base, 23, perView * 8);
    if (best !== null) best = mergeMoves(best);
  }
  return best;
}

// ---------------------------------------------------------------------------
// Entry point: answer every instance under the input directory. The node
// budget is fixed per cube, so the run's length is bounded by work alone.

const NODE_BUDGET_PER_CUBE = 30000000;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  let answer = '';
  try {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    if (/^[URFDLB]{54}$/.test(text)) {
      const moves = solveCube(text.split(''), NODE_BUDGET_PER_CUBE);
      if (moves !== null) answer = moves.map(moveName).join(' ');
    }
  } catch {
    answer = '';
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), answer + '\n');
}
