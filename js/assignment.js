// Balanced group assignment: permuted blocks of 6 (each group twice, shuffled), so group sizes
// never differ by more than 2 and the next assignment is hard to predict.
// Until a database exists the block state lives in this browser's localStorage, so balance only
// holds across participants run in the same browser on the same machine.
import { GROUPS } from './script.js';

const KEY = 'gazeStudy.assignment.v1';
const BLOCK = [...GROUPS, ...GROUPS];

function shuffle(arr) {
  const r = new Uint32Array(arr.length);
  crypto.getRandomValues(r);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = r[i] % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function load() {
  const s = JSON.parse(localStorage.getItem(KEY) || 'null');
  return s || { queue: [], block: 0, counts: Object.fromEntries(GROUPS.map(g => [g, 0])) };
}

export function assignGroup() {
  const s = load();
  if (s.queue.length === 0) {
    s.queue = shuffle([...BLOCK]);
    s.block += 1;
  }
  const group = s.queue.shift();
  s.counts[group] += 1;
  localStorage.setItem(KEY, JSON.stringify(s));
  return {
    group,
    method: 'permuted-block-6 (localStorage)',
    block: s.block,
    positionInBlock: BLOCK.length - s.queue.length,
    countsAfter: { ...s.counts }
  };
}

// Clear before real data collection if test runs used this browser
export function resetAssignment() {
  localStorage.removeItem(KEY);
}
