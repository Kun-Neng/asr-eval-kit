// 串接音檔：把多個音檔依序接成一個 16 kHz 單聲道 WAV，可重複數次，用來製作長音檔測試。
//
// 用法（在專案根目錄）：
//   node tools/concat-audio.mjs samples/eval/zhiwei --repeat 3   # 輸出 samples/eval/zhiwei-x3.wav
//   node tools/concat-audio.mjs samples/my-set/zhiwei --repeat 3 --refs samples/my-set/devfest.tsv
//       # 另外輸出 samples/my-set/zhiwei-x3.tsv（長音檔的正確文字），可直接給 eval-cer.mjs --set 使用
//   node tools/concat-audio.mjs a.wav b.mp3 c.m4a --out samples/mixed.wav
//
// 輸入可以是檔案或資料夾（資料夾取其中的音檔，依檔名排序，不含子資料夾），格式不同也可以，
// 會統一轉成 16 kHz 單聲道 16-bit PCM。需要 ffmpeg 在 PATH 上。
// 沒有 --out 時：只給一個資料夾就輸出到它旁邊的 <資料夾名>-x<次數>.wav
// （不放進資料夾裡，否則下次串接這個資料夾時會把它也串進去）；其他情況輸出 samples/concat.wav。
// --refs：依每個輸入的「檔名」到 .tsv 查正確文字，照串接順序接起來，
// 在長音檔旁邊輸出同名的 .tsv（一行：長音檔檔名<Tab>正確文字）。
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';

const AUDIO_EXTS = new Set(['.wav', '.mp3', '.flac', '.m4a', '.ogg', '.opus', '.webm']);

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repeat: { type: 'string', default: '1' },
    out: { type: 'string' },
    refs: { type: 'string' }, // 輸入音檔的正確文字（.tsv），有給才會輸出長音檔的 .tsv
  },
});

// 參數有問題時只印一行說明，不印 Node 的錯誤堆疊
function fail(message) {
  console.error(message);
  process.exit(1);
}

const repeat = Number(opt.repeat);
if (!Number.isInteger(repeat) || repeat < 1) {
  fail('--repeat 必須是正整數');
}

if (positionals.length === 0) {
  fail('請指定要串接的音檔或資料夾，例如：node tools/concat-audio.mjs samples/eval/zhiwei --repeat 3');
}

const sources = positionals.flatMap((p) => {
  const full = resolve(p);
  if (!existsSync(full)) {
    fail(`找不到：${full}`);
  }

  if (!statSync(full).isDirectory()) {
    return [full];
  }

  return readdirSync(full)
    .filter((f) => AUDIO_EXTS.has(extname(f).toLowerCase()))
    .sort()
    .map((f) => join(full, f));
});
if (sources.length === 0) {
  fail('找不到任何音檔');
}

const onlyDir = positionals.length === 1 && statSync(resolve(positionals[0])).isDirectory() ? resolve(positionals[0]) : null;
const out = opt.out
  ? resolve(opt.out)
  : onlyDir
    ? join(dirname(onlyDir), `${basename(onlyDir)}-x${repeat}.wav`)
    : resolve('samples/concat.wav');
if (sources.includes(out)) {
  fail(`輸出檔不能是輸入檔之一：${out}`);
}

// --refs：串接前先查好每個輸入的正確文字，有任何一個查不到就停下，不產生任何檔案
let refsOut = null;
let refsText = '';
if (opt.refs) {
  const refsPath = resolve(opt.refs);
  if (!existsSync(refsPath)) {
    fail(`找不到 --refs 指定的檔案：${refsPath}`);
  }

  // 與 eval-cer.mjs 的讀法一致：略過空行與 # 開頭的註解，以 Tab 分隔檔名與正確文字
  const texts = new Map();
  for (const l of readFileSync(refsPath, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    if (!l.trim() || l.startsWith('#')) {
      continue;
    }

    const [file, ref] = l.split('\t');
    if (!file?.trim() || !ref?.trim()) {
      fail(`${basename(refsPath)} 格式錯誤（需以 Tab 分隔）：${l}`);
    }
    texts.set(file.trim().toLowerCase(), ref.trim());
  }

  const missing = sources.map((s) => basename(s)).filter((f) => !texts.has(f.toLowerCase()));
  if (missing.length) {
    fail(`${basename(refsPath)} 沒有這些音檔的正確文字：${missing.join(', ')}`);
  }

  refsOut = join(dirname(out), `${basename(out, extname(out))}.tsv`);
  if (refsOut === refsPath) {
    fail(`長音檔的 .tsv 會覆寫 --refs 指定的檔案（${refsPath}），請用 --out 換一個輸出檔名`);
  }

  const once = sources.map((s) => texts.get(basename(s).toLowerCase())).join('');
  refsText = [
    `# 由 concat-audio.mjs 產生：${relative(dirname(refsOut), refsPath)} 的 ${sources.length} 句依檔名順序 × ${repeat} 次。重新串接時會覆寫`,
    `${basename(out)}\t${once.repeat(repeat)}`,
    '',
  ].join('\n');
}

const inputs = Array.from({ length: repeat }, () => sources).flat();

// 每個輸入先統一格式，再用 concat filter 接起來；不同取樣率或聲道數的檔案也能串接
const prep = inputs.map((_, i) => `[${i}:a]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono[a${i}]`);
const joined = inputs.map((_, i) => `[a${i}]`).join('') + `concat=n=${inputs.length}:v=0:a=1[out]`;

try {
  await promisify(execFile)('ffmpeg', [
    '-y', '-loglevel', 'error',
    ...inputs.flatMap((f) => ['-i', f]),
    '-filter_complex', [...prep, joined].join(';'),
    '-map', '[out]',
    '-c:a', 'pcm_s16le',
    out,
  ]);
} catch (err) {
  if (err.code === 'ENOENT') {
    fail('找不到 ffmpeg，請先安裝（Windows：winget install --id Gyan.FFmpeg -e），安裝後重開終端機');
  }

  fail(`ffmpeg 失敗：${err.stderr?.trim() || err.message}`);
}

// 長音檔產生成功後才寫 .tsv，ffmpeg 失敗時不會留下對不上的正確文字
if (refsOut) {
  writeFileSync(refsOut, refsText, 'utf8');
}

// 從 WAV 的 data chunk 計算長度（16 kHz × 16-bit × 單聲道 = 32000 bytes/秒）
function wavSeconds(file) {
  const buf = readFileSync(file);

  for (let pos = 12; pos + 8 <= buf.length; ) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'data') {
      return size / 32000;
    }
    pos += 8 + size + (size % 2);
  }

  return NaN;
}

console.log(`輸入 ${sources.length} 個檔案 × ${repeat} 次 = ${inputs.length} 段`);
console.log(`輸出：${out}（${wavSeconds(out).toFixed(2)} 秒）`);
if (refsOut) {
  console.log(`正確文字：${refsOut}`);
  console.log(`評估：node tools/eval-cer.mjs --set ${relative(process.cwd(), refsOut)} --mode backend --base <後端位址>`);
}
