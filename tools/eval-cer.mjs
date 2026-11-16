// 轉錄準確度評估：對評估集逐檔轉錄，計算 CER（字元錯誤率）與耗時。
//
// 用法（在專案根目錄）：
//   node tools/eval-cer.mjs --voice zhiwei          # 直接打 llama.cpp / vLLM（http://127.0.0.1:8080/v1），音檔在 samples/eval/zhiwei/
//   node tools/eval-cer.mjs --voice zhiwei --mode backend --base http://127.0.0.1:3000   # 經過實作 POST /api/transcribe 的後端（介面見 README）
//   node tools/eval-cer.mjs --set samples/my-voice  # 指定評估集資料夾（WAV 與 refs.tsv 放在一起時不需要 --voice）
//   node tools/eval-cer.mjs --set samples/my-set/devfest.tsv --voice zhiwei   # 正確文字檔不叫 refs.tsv 時直接指定檔案
//   node tools/eval-cer.mjs --set samples/long --audio samples/eval            # 音檔在評估集以外的位置時用 --audio
//   node tools/eval-cer.mjs --base http://gpu-host:8000/v1 --think   # 指定位址；--think 開啟 thinking 做比較
//   node tools/eval-cer.mjs --voice zhiwei --think --show-reasoning  # 印出完整推理（預設只印字數與開頭）
//   node tools/eval-cer.mjs --source-lang "Japanese"                 # prompt 裡語音的語言改成與輸出語言不同
//   node tools/eval-cer.mjs --audio-last                             # 音訊改放在文字之後
//
// 評估集資料夾內放 refs.tsv（UTF-8，每行「檔名<Tab>正確文字」，# 開頭為註解）；
// --set 可以是資料夾（讀其中的 refs.tsv）或直接指定 .tsv 檔。
// WAV 預設在 .tsv 所在的資料夾；TTS 音檔放在 <語音>/ 子資料夾，用 --voice 指定。
// 正確文字的數字請寫阿拉伯數字（ASR prompt 要求模型輸出數字）。WAV 不進版控，refs.tsv 進版控。
//
// 環境變數：VLLM_API_KEY（推論服務有設 key 時）、VLLM_MODEL（vLLM 需要；llama.cpp 會忽略）
// 需要 Node 22.18+（直接 import .ts 的 prompt）。--mode backend 時 prompt 由後端決定，
// 要和 direct 模式比較時，請確認後端用的 prompt 與 prompts/asr.prompt.ts 一致
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { asrPrompt } from '../prompts/asr.prompt.ts';

const { values: opt } = parseArgs({
  options: {
    mode: { type: 'string', default: 'direct' },
    base: { type: 'string' },
    set: { type: 'string', default: 'samples/eval' }, // 評估集資料夾（讀其中的 refs.tsv）或 .tsv 檔
    voice: { type: 'string' }, // TTS 語音名稱：WAV 在 .tsv 所在資料夾的 <語音>/ 底下（make-test-audio.ps1 -Voice 產生的位置）
    audio: { type: 'string' }, // WAV 所在資料夾（任意路徑），預設為 .tsv 所在的資料夾
    lang: { type: 'string', default: 'Traditional Chinese' },
    think: { type: 'boolean', default: false },
    'source-lang': { type: 'string' }, // 語音的語言，預設與 --lang 相同
    'audio-last': { type: 'boolean', default: false }, // 音訊改放在文字之後
    'show-reasoning': { type: 'boolean', default: false }, // 印出完整推理（預設只印字數與開頭）
  },
});

// 參數或評估集有問題時只印一行說明，不印 Node 的錯誤堆疊
function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!['direct', 'backend'].includes(opt.mode)) {
  fail('--mode 只能是 direct 或 backend');
}

// backend 模式由後端自己組 prompt、回應也沒有推理，這些參數不會生效，直接報錯避免誤用
if (opt.mode === 'backend' && (opt['source-lang'] || opt['audio-last'] || opt['show-reasoning'])) {
  fail('--source-lang、--audio-last 與 --show-reasoning 只能用在 direct 模式');
}

// 後端的位址因專案而異，不提供預設值，避免誤連到同一個 port 上的其他服務
if (opt.mode === 'backend' && !opt.base) {
  fail('--mode backend 需要用 --base 指定後端位址，例如 --base http://127.0.0.1:3000');
}

if (opt.voice && opt.audio) {
  fail('--voice 與 --audio 只能擇一：--voice 是 .tsv 所在資料夾底下的語音子資料夾，--audio 是任意路徑');
}

if (opt.voice && /[\\/]/.test(opt.voice)) {
  fail(`--voice 只接受語音名稱（例如 --voice zhiwei），指定路徑請改用 --audio ${opt.voice}`);
}

const base = opt.base ?? 'http://127.0.0.1:8080/v1';

// --set 可以是 .tsv 檔，或是放有 refs.tsv 的資料夾
const setPath = resolve(opt.set);
if (!existsSync(setPath)) {
  fail(`找不到 --set 指定的路徑：${setPath}`);
}

const setIsFile = statSync(setPath).isFile();
const setDir = setIsFile ? dirname(setPath) : setPath;
const setLabel = setIsFile ? dirname(opt.set) : opt.set; // 提示訊息裡沿用使用者輸入的相對路徑
const refsPath = setIsFile ? setPath : join(setPath, 'refs.tsv');
const refsName = basename(refsPath);

if (!existsSync(refsPath)) {
  const tsvs = readdirSync(setDir).filter((f) => f.toLowerCase().endsWith('.tsv'));
  fail(tsvs.length
    ? `${setDir} 沒有 refs.tsv。正確文字檔用其他檔名時，請用 --set 直接指定檔案：${tsvs.map((f) => `--set ${join(setLabel, f)}`).join('、')}`
    : `${setDir} 沒有 refs.tsv。請在評估集資料夾放入 refs.tsv（每行「檔名<Tab>正確文字」），或用 --set 指定 .tsv 檔`);
}

const items = readFileSync(refsPath, 'utf8')
  .replace(/^﻿/, '')
  .split(/\r?\n/)
  .filter((l) => l.trim() && !l.startsWith('#'))
  .map((l) => {
    const [file, ref] = l.split('\t');
    if (!file || !ref) {
      fail(`${refsName} 格式錯誤（需以 Tab 分隔）：${l}`);
    }

    return { file: file.trim(), ref: ref.trim() };
  });

// 一個音檔都找不到時直接報錯，並列出 .tsv 所在資料夾底下有這些音檔的語音子資料夾
// 語音名稱轉小寫，與 make-test-audio.ps1 產生的資料夾名稱一致（例如 -Voice Zhiwei → zhiwei/）
const audioDir = opt.voice ? join(setDir, opt.voice.toLowerCase()) : opt.audio ? resolve(opt.audio) : setDir;
const hasAny = (dir) => items.some(({ file }) => existsSync(join(dir, file)));
if (!hasAny(audioDir)) {
  const voices = readdirSync(setDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && hasAny(join(setDir, d.name)))
    .map((d) => d.name);
  fail(voices.length
    ? `${audioDir} 找不到 ${refsName} 列出的音檔，請用 --voice 指定語音：${voices.map((v) => `--voice ${v}`).join('、')}`
    : `${audioDir} 找不到 ${refsName} 列出的音檔。TTS 音檔請先用 tools/make-test-audio.ps1 -Voice <語音> 產生，再用 --voice 指定；其他位置的音檔用 --audio 指定`);
}

// 比對前去掉標點與空白、統一「臺/台」，只比較文字內容
const norm = (s) => s.replace(/[\s，。、,.!?！？：:；;「」『』"'（）()…—-]/g, '').replace(/臺/g, '台');

function cer(ref, hyp) {
  const a = [...norm(ref)];
  const b = [...norm(hyp)];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);

  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }

  return prev[b.length] / a.length;
}

/** 從 WAV header 算長度（找 data chunk，支援非 44 bytes header） */
function wavSeconds(buf) {
  const byteRate = buf.readUInt32LE(28);

  for (let p = 12; p + 8 <= buf.length; ) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (id === 'data') {
      return Math.min(size, buf.length - p - 8) / byteRate;
    }
    p += 8 + size + (size % 2);
  }

  return NaN;
}

async function transcribe(wav) {
  if (opt.mode === 'backend') {
    const form = new FormData();
    form.append('audio', new Blob([wav], { type: 'audio/wav' }), 'eval.wav');
    form.append('lang', opt.lang);

    const r = await fetch(`${base}/api/transcribe`, { method: 'POST', body: form });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      throw new Error(`${r.status} ${JSON.stringify(j)}`);
    }

    return { text: j.text };
  }

  const key = process.env.VLLM_API_KEY;
  const audio = { type: 'input_audio', input_audio: { data: wav.toString('base64'), format: 'wav' } };
  const text = { type: 'text', text: asrPrompt(opt.lang, opt['source-lang'] ?? opt.lang) };

  const r = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      model: process.env.VLLM_MODEL ?? 'gemma-4-E4B-it',
      temperature: 0,
      max_tokens: opt.think ? 2048 : 512,
      chat_template_kwargs: { enable_thinking: opt.think },
      messages: [{ role: 'user', content: opt['audio-last'] ? [text, audio] : [audio, text] }],
    }),
  });
  if (!r.ok) {
    throw new Error(`${r.status} ${await r.text()}`);
  }

  // llama.cpp 預設把 thinking 的推理拆到 reasoning_content，content 只有最後的答案；CER 只算 content
  const j = await r.json();
  const m = j.choices?.[0]?.message ?? {};
  return { text: (m.content ?? '').trim(), reasoning: (m.reasoning_content ?? '').trim(), model: j.model, timings: j.timings };
}

const variant = opt.mode === 'direct'
  ? `  source-lang=${opt['source-lang'] ?? opt.lang}  lang=${opt.lang}  ${opt['audio-last'] ? '音訊在後' : '音訊在前'}  think=${opt.think}`
  : '';
console.log(`mode=${opt.mode}  base=${base}  refs=${refsPath}  audio=${audioDir}  (${items.length} 筆)${variant}\n`);

let sum = 0;
let n = 0;
let audioSecs = 0;
let wallSecs = 0;

for (const { file, ref } of items) {
  let wav;
  try {
    wav = readFileSync(join(audioDir, file));
  } catch {
    console.log(`[${file}] 找不到檔案，略過\n`);
    continue;
  }

  const secs = wavSeconds(wav);
  const t0 = performance.now();

  try {
    const { text, reasoning, model, timings } = await transcribe(wav);
    const s = (performance.now() - t0) / 1000;
    const e = cer(ref, text);

    sum += e;
    n++;
    audioSecs += secs;
    wallSecs += s;

    console.log(`[${file}] 音訊 ${secs.toFixed(1)}s｜耗時 ${s.toFixed(2)}s｜CER ${(e * 100).toFixed(1)}%${model ? `｜${model}` : ''}`);
    console.log(`  期望：${ref}`);
    console.log(`  輸出：${text}`);
    if (reasoning && opt['show-reasoning']) {
      // 完整推理：保留換行，每行縮排，和其他行區分開來
      console.log(`  推理（${reasoning.length} 字，不列入 CER）：`);
      console.log(reasoning.split(/\r?\n/).map((l) => `    ${l}`).join('\n'));
    } else if (reasoning) {
      // 推理通常很長，預設只印字數與開頭（換行壓成空白），不列入 CER
      const head = reasoning.replace(/\s+/g, ' ');
      console.log(`  推理：${reasoning.length} 字，不列入 CER｜${head.length > 150 ? `${head.slice(0, 150)}…` : head}`);
    }
    if (timings) {
      console.log(`  llama.cpp：prompt ${timings.prompt_n} tok，生成 ${timings.predicted_n} tok / ${timings.predicted_per_second?.toFixed(1)} tok/s`);
    }
  } catch (err) {
    console.log(`[${file}] 失敗：${err.message}`);
  }

  console.log();
}

if (n) {
  console.log(`平均 CER：${((sum / n) * 100).toFixed(1)}%（${n} 筆）｜總音訊 ${audioSecs.toFixed(1)}s，總耗時 ${wallSecs.toFixed(1)}s`);
} else {
  process.exitCode = 1;
}
