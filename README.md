# asr-eval-kit

評估本機語音轉文字（ASR）準確度的工具組：產生測試音檔、串接成長音檔，再對 OpenAI 相容的推論服務（llama.cpp、vLLM）逐檔轉錄並計算 CER（字元錯誤率）。

目前的 prompt 是 Gemma 4 官方的語音辨識範本（`prompts/asr.prompt.ts`）。

## 需求

- Node.js 22.18 以上（直接 import `.ts` 的 prompt，不需要安裝任何套件）
- 已啟動的推論服務，例如 llama.cpp：

  ```bash
  llama-server -hf google/gemma-4-E4B-it-qat-q4_0-gguf -hff gemma-4-E4B_q4_0-it.gguf -c 8192 -np 1 --port 8080
  ```

- `tools/concat-audio.mjs`：需要 ffmpeg 在 PATH 上
- `tools/make-test-audio.ps1`：需要 Windows（使用內建的 OneCore 語音），已在 Windows PowerShell 5.1 測試。若執行原則擋下腳本，改用 `powershell -ExecutionPolicy Bypass -File .\tools\make-test-audio.ps1 ...` 執行

## 快速開始

啟動推論服務後，在專案根目錄執行：

```powershell
.\tools\make-test-audio.ps1 -Voice Hanhan    # 用 Windows TTS 產生 samples\eval\hanhan\01.wav … 04.wav
node tools/eval-cer.mjs --voice hanhan       # 逐檔轉錄並計算 CER（預設連到 http://127.0.0.1:8080/v1）
```

其他語音、自己的評估集、真人錄音與長音檔，見以下各節。

## 目錄結構

```
asr-eval-kit/
├── prompts/asr.prompt.ts      # ASR prompt
├── tools/
│   ├── make-test-audio.ps1    # 用 Windows TTS 產生測試 WAV
│   ├── eval-cer.mjs           # 逐檔轉錄並計算 CER
│   └── concat-audio.mjs       # 串接音檔，製作長音檔測試
└── samples/eval/
    ├── refs.tsv               # 評估集的正確文字
    └── <語音>/01.wav …        # make-test-audio.ps1 產生的 TTS 音檔（WAV 不進版控）
```

## 準備評估集

評估集是一個資料夾，裡面放 `refs.tsv`。`refs.tsv` 為 UTF-8，每行是檔名與正確文字，中間用 Tab 分隔，`#` 開頭為註解：

```tsv
# 數字寫阿拉伯數字（ASR prompt 要求模型輸出數字）
01.wav	今天天氣很好，我們下午3點在台北車站見面。
```

專案附的 `.editorconfig` 會讓編輯器在 `.tsv` 檔保留 Tab、不轉成空格（VS Code 需要安裝 [EditorConfig](https://marketplace.visualstudio.com/items?itemName=EditorConfig.EditorConfig) 擴充套件，開啟專案時會提示安裝）。

WAV 可以和 `refs.tsv` 放在同一個資料夾（例如真人錄音），也可以放在子資料夾（例如每個 TTS 語音一個資料夾），評估時再用 `--voice` 指定。

音檔的限制：

- 只能用 WAV。`eval-cer.mjs` 會讀 WAV header 計算長度，並以 WAV 格式送出；其他格式請先轉檔（見下方的真人錄音）。
- 要符合推論服務的限制。以 Gemma 4 為例，單段不能超過 30 秒，建議用 16 kHz 單聲道 WAV。

### 用 TTS 產生

`samples/eval/refs.tsv` 是四句繁體中文，WAV 不進版控，要自己產生或錄製。用 Windows TTS 產生時，只要指定語音：

```powershell
.\tools\make-test-audio.ps1 -List            # 列出可用語音
.\tools\make-test-audio.ps1 -Voice Hanhan    # 產生 samples\eval\hanhan\01.wav … 04.wav
.\tools\make-test-audio.ps1 -Voice Zhiwei    # 產生 samples\eval\zhiwei\01.wav … 04.wav
```

- 每個語音一個子資料夾，檔名照 `refs.tsv` 第一欄。不同語音的音檔可以同時存在，`refs.tsv` 不會被改動。
- 沒有指定其他內容時，預設使用 `samples\eval\refs.tsv`，從任何目錄執行都一樣，此時一定要給 `-Voice`。其他評估集用 `-RefsFile` 指定，例如 `-RefsFile .\samples\my-set\devfest.tsv -Voice Zhiwei` 會產生在 `samples\my-set\zhiwei\`。
- 腳本會先檢查整個 `refs.tsv`，有任何一行不是「檔名 Tab 文字」或檔名不是 `.wav`，就報錯並指出行號，不會產生音檔。同名的 WAV 會被覆寫；語音資料夾裡不在 `refs.tsv` 的 WAV（例如刪掉的句子）會列出來提醒。
- 產生完會印出對應的評估指令。

只需要純文字（每行一句，例如交給其他 TTS 或錄音時照著念）時，加上 `-ExportText`，只輸出 UTF-8 文字檔，不產生音檔：

```powershell
.\tools\make-test-audio.ps1 -ExportText .\script.txt                                   # 預設的 samples\eval\refs.tsv
.\tools\make-test-audio.ps1 -RefsFile .\samples\my-set\devfest.tsv -ExportText .\script.txt   # 其他評估集
```

### 真人錄音

真人錄音建議另外建一個資料夾（例如 `samples/my-voice/`），放入 WAV 與這個資料夾自己的 `refs.tsv`，再用 `--set` 指定。錄音不是 WAV 時（例如 m4a、webm），用 `concat-audio.mjs` 只給一個輸入，就能轉成 16 kHz 單聲道 WAV：

```bash
node tools/concat-audio.mjs rec.m4a --out samples/my-voice/rec-01.wav
```

> 音檔請放在 `samples/` 底下。 `.gitignore` 只排除這個資料夾裡的音檔，放在其他位置會被納入版控。

## 計算 CER

`eval-cer.mjs` 有兩種模式，用 `--mode` 切換：

- `direct`（預設）：直接呼叫推論服務的 `/chat/completions`，prompt 由 `prompts/asr.prompt.ts` 組成。
- `backend`：經過你自己的後端，見[評估自己的後端](#評估自己的後端)。

以下指令都在專案根目錄執行：

```bash
node tools/eval-cer.mjs --voice hanhan                                       # 預設連到 http://127.0.0.1:8080/v1
node tools/eval-cer.mjs --voice zhiwei                                       # 換一個語音
node tools/eval-cer.mjs --set samples/my-set/devfest.tsv --voice zhiwei      # 其他評估集
node tools/eval-cer.mjs --set samples/my-voice                               # 真人錄音（WAV 與 refs.tsv 在一起）
node tools/eval-cer.mjs --voice hanhan --base http://gpu-host:8000/v1        # 其他推論服務
```

- `--set`：評估集資料夾（讀其中的 `refs.tsv`），預設 `samples/eval`。正確文字檔用其他檔名時，直接指定檔案，例如 `--set samples/my-set/devfest.tsv`。
- `--voice`：TTS 語音名稱，音檔在 `.tsv` 所在資料夾的 `<語音>/` 底下，也就是 `make-test-audio.ps1 -Voice` 產生的位置。`samples/eval/` 本層沒有 `refs.tsv` 列出的音檔，所以要指定語音；忘了指定時會報錯，並列出可用的語音。
- `--audio`：音檔在其他位置時，直接指定 WAV 所在的資料夾（相對於目前目錄）。不能和 `--voice` 一起用。
- 兩者都沒給時，到 `.tsv` 所在的資料夾找音檔。

每段會印出音訊長度、耗時、CER、期望文字與模型輸出，最後印出平均 CER。比對前會去掉標點與空白，並把「臺」統一成「台」。

### 比較不同設定

以下參數每次只改一項設定，用來比較它對準確度的影響。不加參數就是建議的設定。

| 參數 | 改動 | 預設 |
|------|------|------|
| `--source-lang <語言>` | prompt 裡語音的語言（`in <語言> into ...`），改成與輸出語言不同 | 與 `--lang` 相同 |
| `--audio-last` | 音訊改放在文字之後 | 音訊在文字之前 |
| `--think` | 開啟思考模式 | 關閉 |
| `--lang <語言>` | 輸出的語言 | `Traditional Chinese` |

```bash
node tools/eval-cer.mjs --voice hanhan --source-lang "Japanese"
node tools/eval-cer.mjs --voice hanhan --audio-last
node tools/eval-cer.mjs --voice hanhan --think
```

開啟 `--think` 時，llama.cpp 會把推理和答案分開回傳。每段會多印一行「推理」，顯示字數與開頭，CER 只算答案。要看完整推理（例如找出轉錯的原因）時，再加上 `--show-reasoning`：

```bash
node tools/eval-cer.mjs --voice hanhan --think --show-reasoning
```

生成的 token 數包含推理，所以耗時會明顯變長。若 llama-server 用 `--reasoning-format none` 啟動，推理會混在答案前面，被當成轉錄結果計入 CER。

### 環境變數

以下兩個只在 direct 模式使用：

- `VLLM_API_KEY`：推論服務有設 API key 時使用。
- `VLLM_MODEL`：模型名稱，預設 `gemma-4-E4B-it`。vLLM 需要正確的名稱，llama.cpp 只載入一個模型，會忽略這個值。

程式不會自動讀取 `.env`。把變數寫在 `.env`（已排除在版控外）時，用 `--env-file` 載入：

```bash
node --env-file=.env tools/eval-cer.mjs --voice hanhan
```

### 評估自己的後端

`--mode backend` 會把音檔改送到你自己的後端，評估「前端 → 後端 → 推論服務」整條路徑。後端位址一定要用 `--base` 指定：

```bash
node tools/eval-cer.mjs --voice hanhan --mode backend --base http://127.0.0.1:3000
```

後端需要實作以下介面：

| 項目 | 內容 |
|------|------|
| 請求 | `POST {base}/api/transcribe` ，`multipart/form-data` |
| 欄位 `audio` | 音檔，檔名 `eval.wav` ，類型 `audio/wav` ；內容就是評估集裡的 WAV ，不會轉檔或切段 |
| 欄位 `lang` | 輸出語言，即 `--lang` 的值，預設 `Traditional Chinese` |
| 成功回應 | HTTP 2xx ，JSON `{ "text": "轉錄結果" }` |
| 失敗回應 | 非 2xx 的狀態碼；回應的 JSON 會原樣印在該段的錯誤訊息中，例如 `{ "error": "missing audio" }` |

注意事項：

- prompt 與推論參數由後端決定。`--source-lang`、`--audio-last` 與 `--show-reasoning` 不能搭配使用（會直接報錯）；`--think` 不會報錯，但也不會生效。要和 direct 模式比較時，請確認後端用的 prompt 與 `prompts/asr.prompt.ts` 一致。
- 評估集的音檔一樣要符合[準備評估集](#準備評估集)的限制，後端模式不會幫忙轉檔或切段。
- 耗時包含後端的處理時間；後端回應不含 llama.cpp 的 token 統計，所以不會顯示 token 數。

## 長音檔測試

`eval-cer.mjs` 會把每個音檔整段送出，超過推論服務上限（Gemma 4 為 30 秒）的長音檔無法用 direct 模式評估。長音檔是用來測試會自己切段的流程，例如你的後端或前端。

把多個音檔依序串成一個 16 kHz 單聲道 WAV，可以重複數次：

```bash
node tools/concat-audio.mjs samples/eval/hanhan --repeat 3                        # 4 段 × 3 次，約 81 秒，輸出 samples/eval/hanhan-x3.wav
node tools/concat-audio.mjs samples/a.wav samples/b.mp3 --out samples/mixed.wav
```

沒有給 `--out` 時，只給一個資料夾就輸出到它旁邊的 `<資料夾名>-x<次數>.wav`。不放進資料夾裡，是因為串接資料夾時會讀取裡面所有音檔（不含子資料夾），放進去的話下次會把長音檔也串進去。其他情況輸出 `samples/concat.wav`。

要計算長音檔的 CER 時，加上 `--refs` 指定這些音檔的正確文字，會在長音檔旁邊多產生一個同名的 `.tsv`，再用 `--mode backend` 評估：

```bash
node tools/concat-audio.mjs samples/eval/hanhan --repeat 3 --refs samples/eval/refs.tsv
# 輸出 samples/eval/hanhan-x3.wav 與 samples/eval/hanhan-x3.tsv
node tools/eval-cer.mjs --set samples/eval/hanhan-x3.tsv --mode backend --base http://127.0.0.1:3000
```

- 每個音檔的正確文字是依**檔名**到 `--refs` 查的，再照串接的順序（檔名排序）接起來、重複 `--repeat` 次，不受 `.tsv` 裡的行序影響。
- 有任何一個輸入音檔在 `--refs` 裡找不到，就報錯並列出檔名，不會產生任何檔案。
- 產生的 `.tsv` 只有一行（長音檔檔名與完整的正確文字），重新串接時會覆寫。它和長音檔在同一個資料夾，所以評估時不需要 `--voice` 或 `--audio`。
- `.gitignore` 只排除音檔，這個 `.tsv` 會出現在 `git status`，不想進版控請自行排除。
