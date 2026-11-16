<#
.SYNOPSIS
  用 Windows 內建的語音（TTS）把文字轉成 WAV，當作語音轉文字的測試音訊。

.DESCRIPTION
  使用 Windows Runtime 的 OneCore 語音（比 System.Speech 只能用的 Hanhan Desktop 更自然）。
  繁中可用：Yating（女）、Zhiwei（男）、Hanhan（女）。
  其他語音可在「設定 → 時間與語言 → 語音 → 新增語音」安裝。

.EXAMPLE
  .\tools\make-test-audio.ps1 -List
.EXAMPLE
  .\tools\make-test-audio.ps1 -Text '今天下午三點開會' -Voice Yating -Out .\samples\meeting.wav
.EXAMPLE
  .\tools\make-test-audio.ps1 -TextFile .\samples\script.txt -Voice Zhiwei -Rate 0.9
.EXAMPLE
  .\tools\make-test-audio.ps1 -Voice Zhiwei
  # 依 samples\eval\refs.tsv 產生 samples\eval\zhiwei\01.wav …（refs.tsv 不會被改動）
.EXAMPLE
  .\tools\make-test-audio.ps1 -RefsFile .\samples\my-set\refs.tsv -Voice Zhiwei
.EXAMPLE
  .\tools\make-test-audio.ps1 -ExportText .\script.txt
#>
param(
  [string]$Text,
  # 讀取 UTF-8 文字檔，每一行產生一個 WAV（檔名 <Out 去掉副檔名>-01.wav …）
  [string]$TextFile,
  # 讀取評估集的 refs.tsv（檔名<Tab>正確文字），依第一欄的檔名產生 WAV，
  # 寫到 <refs.tsv 所在資料夾>\<語音>\ 底下（例如 zhiwei\01.wav）；會忽略 -Out，不會改動 refs.tsv。
  # 沒有給 -Text、-TextFile、-RefsFile 時，預設使用 samples\eval\refs.tsv（此時必須指定 -Voice）
  [string]$RefsFile,
  # 只把 refs.tsv 的正確文字輸出成 UTF-8 文字檔（每行一句），不產生音檔
  [string]$ExportText,
  [string]$Voice = 'Yating',
  [string]$Out = '.\samples\test.wav',
  # 語速：0.5 ~ 6.0，1.0 為正常
  [double]$Rate = 1.0,
  [switch]$List
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding $false

if ($ExportText -and ($Text -or $TextFile)) { throw '-ExportText 只能搭配 refs.tsv 使用，不能和 -Text 或 -TextFile 一起用' }

# 沒有指定內容時使用預設評估集；語音決定輸出的子資料夾，所以必須明確指定 -Voice
if (-not ($Text -or $TextFile -or $RefsFile) -and -not $List) {
  $RefsFile = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\samples\eval\refs.tsv'))
  if (-not $ExportText -and -not $PSBoundParameters.ContainsKey('Voice')) {
    throw "請用 -Voice 指定語音（-List 可列出可用語音），會依 $RefsFile 在 <語音>\ 子資料夾產生音檔；也可以用 -Text、-TextFile 或 -RefsFile 指定其他內容"
  }
}

# 讀取 refs.tsv，與 eval-cer.mjs 的讀法一致：略過空行與 # 開頭的註解，以 Tab 分隔檔名與正確文字。
# 先檢查完整個檔案，有任何一行格式錯誤就停下，不會產生任何檔案。
if ($RefsFile) {
  $refsPath = (Resolve-Path -LiteralPath $RefsFile).ProviderPath
  $refsLines = [IO.File]::ReadAllLines($refsPath, [Text.Encoding]::UTF8)
  $refs = @(for ($n = 0; $n -lt $refsLines.Count; $n++) {
    $l = $refsLines[$n]
    if (-not $l.Trim() -or $l.StartsWith('#')) { continue }
    $file, $line = $l -split "`t", 2
    if (-not $file.Trim() -or -not "$line".Trim()) { throw "$RefsFile 第 $($n + 1) 行格式錯誤（需以 Tab 分隔）：$l" }
    if ($file.Trim() -notmatch '\.wav$') { throw "$RefsFile 第 $($n + 1) 行的檔名必須是 .wav：$($file.Trim())" }
    [pscustomobject]@{ File = $file.Trim(); Text = $line.Trim() }
  })
  if (-not $refs.Count) { throw "$RefsFile 沒有任何資料行" }
}

if ($ExportText) {
  $exportFull = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ExportText)
  New-Item -ItemType Directory -Force -Path (Split-Path $exportFull) | Out-Null
  [IO.File]::WriteAllLines($exportFull, [string[]]($refs | ForEach-Object { $_.Text }), $utf8NoBom)
  Write-Host "已輸出 $($refs.Count) 句到 $exportFull"
  return
}

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$null = [Windows.Media.SpeechSynthesis.SpeechSynthesisStream, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]

# PowerShell 5.1 沒有 await：把 WinRT IAsyncOperation<T> 轉成 .NET Task 再同步等待
$asTaskGeneric = [System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
  Select-Object -First 1
function Wait-WinRT($operation, [Type]$resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($operation))
  $task.Wait(-1) | Out-Null
  $task.Result
}

$allVoices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices

if ($List) {
  $allVoices | Sort-Object Language, DisplayName |
    Select-Object DisplayName, Language, Gender | Format-Table -AutoSize
  return
}

$selected = $allVoices | Where-Object { $_.DisplayName -match $Voice } | Select-Object -First 1
if (-not $selected) { throw "找不到語音 '$Voice'，請用 -List 查看可用語音" }

$outFull = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
$base = [IO.Path]::Combine((Split-Path $outFull), [IO.Path]::GetFileNameWithoutExtension($outFull))

# 每個工作是「要寫入的 WAV 路徑 + 要朗讀的文字」
$jobs = @(if ($RefsFile) {
  # 每個語音一個子資料夾：「Microsoft Zhiwei」→ <refs.tsv 所在資料夾>\zhiwei\，檔名照 refs.tsv 第一欄
  $slug = (($selected.DisplayName -replace '^Microsoft\s+', '') -replace '[^A-Za-z0-9]+', '-').Trim('-').ToLower()
  if (-not $slug) { $slug = 'voice' }
  $voiceDir = Join-Path (Split-Path $refsPath) $slug
  foreach ($r in $refs) {
    [pscustomobject]@{ Path = Join-Path $voiceDir $r.File; Text = $r.Text }
  }
} else {
  $lines = @(if ($TextFile) {
    Get-Content -Path $TextFile -Encoding UTF8 | Where-Object { $_.Trim() }
  } elseif ($Text) {
    $Text
  } else {
    throw '請用 -Text、-TextFile 或 -RefsFile 指定要朗讀的內容（-List 可列出可用語音）'
  })
  $i = 0
  foreach ($line in $lines) {
    $i++
    $path = if ($lines.Count -gt 1) { '{0}-{1:D2}.wav' -f $base, $i } else { $outFull }
    [pscustomobject]@{ Path = $path; Text = $line }
  }
})

$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$synth.Voice = $selected
$synth.Options.SpeakingRate = $Rate

foreach ($job in $jobs) {
  $path = $job.Path; $line = $job.Text
  New-Item -ItemType Directory -Force -Path (Split-Path $path) | Out-Null
  $stream = Wait-WinRT ($synth.SynthesizeTextToStreamAsync($line)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $src = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
  $dst = [IO.File]::Create($path)
  try { $src.CopyTo($dst) } finally { $dst.Dispose(); $src.Dispose(); $stream.Dispose() }

  # 讀 WAV header 顯示格式（OneCore 通常輸出 16-bit mono，取樣率依語音而定）
  $h = [IO.File]::ReadAllBytes($path)
  $rate = [BitConverter]::ToUInt32($h, 24); $ch = [BitConverter]::ToUInt16($h, 22); $bits = [BitConverter]::ToUInt16($h, 34)
  $secs = ($h.Length - 44) / ($rate * $ch * $bits / 8)
  Write-Host ('{0}  [{1}, {2}Hz {3}ch {4}bit, {5:N1}s]  {6}' -f $path, $selected.DisplayName, $rate, $ch, $bits, $secs, $line)
}

if ($RefsFile) {
  # 語音資料夾裡不在 refs.tsv 的 WAV（例如 refs.tsv 改過檔名或刪了句子）：eval-cer.mjs 不會用到，
  # 但 concat-audio.mjs 串接整個資料夾時會一起串進去
  $listed = @($refs | ForEach-Object { $_.File })
  $others = @(Get-ChildItem -LiteralPath $voiceDir -Filter *.wav | Where-Object { $listed -notcontains $_.Name })
  if ($others.Count) {
    Write-Warning ("{0} 還有 {1} 個不在 refs.tsv 的 WAV：{2}。eval-cer.mjs 不會用到它們，但 concat-audio.mjs 串接整個資料夾時會一起串進去，不需要的話請刪除。" -f $voiceDir, $others.Count, (($others | ForEach-Object { $_.Name }) -join ', '))
  }

  # eval-cer.mjs 的 --set 給資料夾時讀 refs.tsv，其他檔名要直接指定檔案；預設評估集不需要 --set
  $defaultRefs = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\samples\eval\refs.tsv'))
  $setArg = if ($refsPath -eq $defaultRefs) {
    ''
  } elseif ((Split-Path $refsPath -Leaf) -eq 'refs.tsv') {
    " --set `"$(Resolve-Path -LiteralPath (Split-Path $refsPath) -Relative)`""
  } else {
    " --set `"$(Resolve-Path -LiteralPath $refsPath -Relative)`""
  }
  Write-Host "評估：node tools/eval-cer.mjs$setArg --voice $slug"
}
