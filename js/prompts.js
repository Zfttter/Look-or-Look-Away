// Pre-rendered question audio (tools/render-audio.mjs -> audio/). One set of files for all groups.
// Refuses to load if any manifest text differs from the shared DIALOGUE constant or a file's bytes
// differ from the SHA-256 recorded when it was rendered.
import { DIALOGUE } from './script.js';

const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export async function loadPrompts(audioCtx, base = './audio/') {
  const manifestBytes = await (await fetch(base + 'manifest.json', { cache: 'no-store' })).arrayBuffer();
  const manifestSha256 = hex(await crypto.subtle.digest('SHA-256', manifestBytes));
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
  const prompts = {};
  for (const [id, text] of Object.entries(DIALOGUE)) {
    const line = manifest.lines[id];
    if (!line) throw new Error(`audio/manifest.json has no line "${id}". Re-run: node tools/render-audio.mjs`);
    if (line.text !== text) throw new Error(`Audio for "${id}" was rendered from different text than DIALOGUE. Re-run: node tools/render-audio.mjs`);
    const bytes = await (await fetch(base + line.file, { cache: 'no-store' })).arrayBuffer();
    const sha = hex(await crypto.subtle.digest('SHA-256', bytes));
    if (sha !== line.fileSha256) throw new Error(`audio/${line.file} does not match its manifest hash`);
    prompts[id] = {
      id, file: line.file, fileSha256: sha, durationMs: line.durationMs,
      words: line.words, wtimes: line.wtimes, wdurations: line.wdurations,
      buffer: await audioCtx.decodeAudioData(bytes)
    };
  }
  return {
    prompts,
    info: {
      manifestSha256,
      engine: manifest.engine, voice: manifest.voice, rate: manifest.rate, generatedAt: manifest.generatedAt,
      files: Object.fromEntries(Object.values(prompts).map(p => [p.id, { file: p.file, sha256: p.fileSha256, durationMs: p.durationMs }]))
    }
  };
}
