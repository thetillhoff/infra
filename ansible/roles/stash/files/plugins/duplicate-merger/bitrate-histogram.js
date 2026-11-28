// Read-only: prints how the bitrate of every file in Stash compares to the lean limit, per codec.
// Usage: STASH_URL=http://host:9999 STASH_API_KEY=... [PATH_FROM=/data PATH_TO=/mnt/videos] node bitrate-histogram.js
// With PATH_FROM and PATH_TO a file counts only if it exists under the mapped path on this machine.
const fs = require('fs');
const { leanBps } = require('./rank.js');

const BANDS = [['very low', 0.5], ['low', 1], ['ok', 3], ['high', 8], ['very high', Infinity]];
const url = process.env.STASH_URL;
if (!url) { console.error('Set STASH_URL (and STASH_API_KEY if Stash needs one).'); process.exit(1); }

const query = '{ findScenes(filter: { per_page: -1 }) { scenes { files { path video_codec width height bit_rate } } } }';
const [from, to] = [process.env.PATH_FROM, process.env.PATH_TO];
const pct = (xs, p) => xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];

(async () => {
  const res = await fetch(`${url}/graphql`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(process.env.STASH_API_KEY && { ApiKey: process.env.STASH_API_KEY }) }, body: JSON.stringify({ query }) });
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  const byCodec = {};
  let missing = 0;
  for (const s of json.data.findScenes.scenes) for (const f of s.files) {
    if (!f.bit_rate || !f.width) continue;
    if (from && !fs.existsSync(to + f.path.slice(from.length))) { missing++; continue; }
    const codec = ['h264', 'hevc'].includes(f.video_codec) ? f.video_codec : 'other';
    (byCodec[codec] ||= []).push(f.bit_rate / leanBps(f));
  }
  if (from) console.log(`skipped ${missing} files that Stash lists but this machine does not find`);
  for (const [codec, xs] of Object.entries(byCodec)) {
    xs.sort((a, b) => a - b);
    console.log(`\n${codec}: ${xs.length} files`);
    console.log('  ratio to the lean limit, percentiles:', [5, 25, 50, 75, 95].map((p) => `p${p}=${pct(xs, p).toFixed(2)}`).join(' '));
    let lo = 0;
    for (const [name, hi] of BANDS) {
      const n = xs.filter((x) => x >= lo && x < hi).length;
      console.log(`  ${name.padEnd(9)} ${String(lo).padStart(3)}x to ${hi === Infinity ? 'more' : hi + 'x'}: ${n} (${((100 * n) / xs.length).toFixed(0)}%)`);
      lo = hi;
    }
  }
})().catch((e) => { console.error(e.cause ? `${e.message}: ${e.cause.code || e.cause.message}` : e.message); process.exit(1); });
