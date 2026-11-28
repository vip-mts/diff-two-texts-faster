// A faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns make.fun's patch of { old, new }, byte for byte the same
// as makefun-diff 1.0.0's. The rule it reproduces exactly:
//   - a text is cut after every "\n" (the only separator); a last line with
//     no "\n" is a line too; two lines are equal only when they are the same
//     code units, newline or its absence included.
//   - the common prefix of lines is kept, then the common suffix of the lines
//     left; between them Myers's greedy search, keeping on each diagonal the
//     path reaching furthest into the old text and, when a deletion and an
//     insertion reach the same point, the deletion's, never moving past either
//     text's end, pruning no edge diagonal, and following every run of lines
//     equal in both as far as it goes; the first path to reach both ends is
//     the script.
//   - the patch is "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I",
//     then each hunk "@ os ol ns nl" and one line per line it covers, "=" kept,
//     "-" deleted, "+" inserted; each run of changes lists its deletions
//     before its insertions and shows up to 3 kept lines before and after it,
//     and two runs at most 6 kept lines apart share a hunk. A line that ends
//     its text with no newline is written with one and followed by "%".
//     Identical texts are the first line alone.
//
// How it is faster than the reference (which builds a linked list of path
// objects, one allocation per candidate per step):
//   - Lines are interned. Every distinct line body gets one small integer id
//     from a Map shared by both texts, and the id folds in whether the line
//     ends with "\n", so comparing two lines is one integer comparison, and
//     it is exact: equal ids mean equal lines, no hash to collide.
//   - Myers's search keeps, per edit count d, the furthest old position on
//     each diagonal in a plain Int32Array. No object is allocated per step;
//     the edit script is recovered by tracing the diagonals back from the
//     first one that reaches both ends, recomputing each step's choice from
//     the stored arrays with the same tie-break.
//   - The patch is built from the runs the same way the reference builds it.
//
// Nothing here reads the network, the environment, or any file: the answer is
// a pure function of the two input strings.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds, as small integers. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A diagonal no path reaches, and no candidate: far below any old position a step can reach, so a dead predecessor loses every comparison on its own and a step whose best point stays below zero is dead. No furthest old position is ever negative. */
const DEAD = -1e9;

/** No candidate: the same very negative value as DEAD. */
const NEG = -1e9;

/** One line of a patch, as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function emit(out, op, parts, last, idx) {
  const part = parts[idx];
  if (idx < last) out.push(op + part + '\n');
  else out.push(op + part + '\n%\n');
}

/**
 * A text's lines as integer ids, interned through `intern` (shared by both
 * texts, so one line body has one id in both). A line's id is its body's id
 * doubled, plus one when the line ends with "\n": two lines are equal exactly
 * when their ids are equal. Returns the split parts, the last part's index,
 * the line count, and the ids. No line string is materialised: the parts are
 * the split's own strings, and a line is a part plus its newline flag.
 */
function tokenize(text, intern) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const n = parts[last] === '' ? last : parts.length;
  const ids = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const part = parts[i];
    let base = intern.get(part);
    if (base === undefined) {
      base = intern.size;
      intern.set(part, base);
    }
    ids[i] = (base << 1) | (i < last ? 1 : 0);
  }
  return { parts, last, n, ids };
}

/**
 * The runs of the edit script of a into b (Int32Arrays of line ids), in
 * order: [{ kind, count }]. The caller's common prefix and suffix are already
 * stripped, so this runs Myers's greedy search on the middle only.
 *
 * Vs[d] is an Int32Array of length d + 1: Vs[d][i] is the furthest old count
 * (old lines consumed) reached on diagonal k = 2i - d after its snake, or
 * DEAD when no path of d edits reaches that diagonal. A step from level d - 1
 * reads its deletion predecessor at Vs[d - 1][i - 1] (diagonal k - 1) and its
 * insertion predecessor at Vs[d - 1][i] (diagonal k + 1); the deletion wins
 * when both reach the same point. The first diagonal to reach both ends is
 * the script, traced back from the stored arrays.
 */
function editRuns(a, b) {
  const N = a.length;
  const M = b.length;
  const Vs = [];
  // d = 0: the snake from the start, before any edit.
  let x = 0;
  let y = 0;
  while (x < N && y < M && a[x] === b[y]) {
    x++;
    y++;
  }
  Vs.push(new Int32Array([x]));
  if (x === N && y === M) return x > 0 ? [{ kind: KEEP, count: x }] : [];
  let D = -1;
  let K = 0;
  for (let d = 1; d <= N + M; d++) {
    const prev = Vs[d - 1];
    const cur = new Int32Array(d + 1);
    let done = false;
    // prevLeft is Vs[d - 1][i - 1], the deletion predecessor, carried from the
    // previous diagonal so each level reads each entry once (DEAD at i = 0,
    // where there is no deletion predecessor; a dead value is far below zero,
    // so it loses the comparison on its own). pi is Vs[d - 1][i], the
    // insertion predecessor (undefined at i = d, where there is none, and
    // never used there).
    let prevLeft = DEAD;
    for (let i = 0, k = -d; i <= d; i++, k += 2) {
      const pi = prev[i];
      let byDel = NEG;
      let byIns = NEG;
      if (prevLeft < N) byDel = prevLeft + 1;
      if (i <= d - 1 && pi - k - 1 < M) byIns = pi;
      const cx0 = byDel >= byIns ? byDel : byIns;
      prevLeft = pi;
      if (cx0 < 0) {
        cur[i] = DEAD;
        continue;
      }
      let cx = cx0;
      let cy = cx - k;
      while (cx < N && cy < M && a[cx] === b[cy]) {
        cx++;
        cy++;
      }
      cur[i] = cx;
      if (cx === N && cy === M) {
        D = d;
        K = k;
        done = true;
        break;
      }
    }
    Vs.push(cur);
    if (done) break;
  }
  if (D < 0) throw new Error('diff: the search ended without reaching both ends');
  // Trace back from (D, K) to (0, 0), collecting ops in reverse.
  const rev = [];
  const push = (kind, count) => {
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let d = D;
  let k = K;
  let cx = N;
  let cy = M;
  while (d > 0) {
    const i = (k + d) / 2;
    const prev = Vs[d - 1];
    const pd = i - 1 >= 0 ? prev[i - 1] : DEAD;
    const pi = i <= d - 1 ? prev[i] : DEAD;
    const canRemove = pd !== DEAD && pd < N;
    const canAdd = pi !== DEAD && pi - k - 1 < M;
    const byDel = canRemove ? pd + 1 : NEG;
    const byIns = canAdd ? pi : NEG;
    if (byDel === NEG && byIns === NEG) throw new Error('diff: the trace left the path');
    const isDel = byDel >= byIns;
    const x0 = isDel ? byDel : byIns;
    const y0 = x0 - k;
    const s = cx - x0;
    if (s > 0) push(KEEP, s);
    if (isDel) {
      push(DELETE, 1);
      cx = pd;
      cy = pd - (k - 1);
      k = k - 1;
    } else {
      push(INSERT, 1);
      cx = pi;
      cy = pi - (k + 1);
      k = k + 1;
    }
    d--;
  }
  if (cx > 0) push(KEEP, cx);
  rev.reverse();
  return rev;
}

/** make.fun's patch of oldText into newText, exactly as makefun-diff 1.0.0 writes it. */
function diffPatch(oldText, newText) {
  const intern = new Map();
  const A = tokenize(oldText, intern);
  const B = tokenize(newText, intern);
  const n = A.n;
  const m = B.n;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A.ids[prefix] === B.ids[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A.ids[n - 1 - suffix] === B.ids[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(A.ids.subarray(prefix, n - suffix), B.ids.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) emit(out, '=', A.parts, A.last, at);
      for (let i = 0; i < c.dels; i++) emit(out, '-', A.parts, A.last, c.o + i);
      for (let i = 0; i < c.ins; i++) emit(out, '+', B.parts, B.last, c.p + i);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) emit(out, '=', A.parts, A.last, at);
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  return diffPatch(input.old, input.new);
}
