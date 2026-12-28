# 錄音轉逐字稿與摘要

空中大學「人工智慧導論」期末報告實作。React + TypeScript，在瀏覽器內執行 Whisper（語音辨識）與 Qwen3（摘要），不需要後端或 API 金鑰，錄音與文字不會上傳。

## 執行

需要 Node.js 22.12 以上，以及支援 WebGPU 的瀏覽器（建議最新版 Chrome 或 Edge）。

```bash
npm install
npm run dev
```

開啟 http://localhost:5173 ：

1. 錄音，或選擇音訊檔（可用 `samples/meeting.m4a`）。
2. 按「產生逐字稿」，視需要修正錯字。
3. 按「產生摘要」，再匯出 Markdown。

首次使用會從 Hugging Face 下載模型，之後由瀏覽器快取：

| 用途 | 預設模型 | 較小的選項 |
|---|---|---|
| 語音辨識 | whisper-large-v3-turbo，約 565 MB | whisper-base，約 145 MB |
| 摘要 | Qwen3-1.7B，約 1.4 GB | Qwen3-0.6B，約 570 MB |

以上是 WebGPU 支援 `shader-f16` 時的大小。不支援時會改用其他量化版本，檔案較大；沒有 WebGPU 時改用 CPU，速度會慢很多，建議選較小的模型。

## 程式結構

| 檔案 | 作用 |
|---|---|
| `src/App.tsx` | 介面與狀態 |
| `src/useRecorder.ts` | 麥克風錄音 |
| `src/audio.ts` | 音訊解碼、重新取樣為 16 kHz 單聲道 |
| `src/worker.ts` | 在 Web Worker 載入並執行模型 |
| `src/summary.ts` | 提示詞與長文切段 |
| `docs/report.md` | 期末報告草稿 |

`samples/meeting.m4a` 是 macOS 語音合成的虛構會議，原文在 `samples/meeting.txt`。
