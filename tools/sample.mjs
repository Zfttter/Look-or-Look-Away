// The analysis sample, defined once for every analysis script:
//   real participants (is_test = false), completed (completed = true), not excluded by the researcher
//   (excluded = false; Prolific rejections are recorded there too), and not superseded by a newer row of the
//   same participant. Returned / timed-out Prolific submissions never completed, so the completed filter drops them.

import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL } from '../js/config.js';

export const GROUP_ORDER = ['direct', 'downcast', 'eyes-closed'];

export function supabaseAdmin() {
  if (!process.env.SUPABASE_SECRET_KEY) {
    console.error('Missing SUPABASE_SECRET_KEY in .env (run with: node --env-file=.env tools/<script>.mjs)');
    process.exit(1);
  }
  return createClient(SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
}

export async function analysisSample(supabase, columns) {
  const cols = ['session_id', 'assigned_group', ...columns.filter(c => c !== 'session_id' && c !== 'assigned_group')];
  const { data, error } = await supabase.from('sessions').select(cols.join(','))
    .eq('is_test', false).eq('completed', true).eq('excluded', false).eq('superseded', false)
    .order('started_at');
  if (error) throw new Error(`reading sessions: ${error.message}`);
  return data;
}

export function groupCounts(rows) {
  const n = Object.fromEntries(GROUP_ORDER.map(g => [g, 0]));
  for (const r of rows) n[r.assigned_group]++;
  return n;
}

// RFC 4180 CSV with a UTF-8 BOM so Excel opens it with the right encoding.
export function toCsv(header, rows) {
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [header, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
