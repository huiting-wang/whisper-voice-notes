# 錄音轉逐字稿與摘要

空中大學「人工智慧導論」期末報告實作。React + TypeScript + Tailwind CSS 4，在瀏覽器內執行 Whisper（語音辨識）與 Qwen3.5（摘要），不需要後端或 API 金鑰，錄音與文字不會上傳。

## 執行

需要 Node.js 22.22.2 以上的 22.x、24.15 以上的 24.x，或 26 以上，以及支援 WebGPU 的瀏覽器（建議最新版 Chrome 或 Edge）。套件以 pnpm 管理，尚未安裝時先執行 `npm install -g pnpm`。

```bash
pnpm install
pnpm dev
```

開啟 http://localhost:5173 ：

1. 錄音，或選擇音訊檔（可用 `samples/meeting.m4a`）。支援 `.mp3`、`.m4a`、`.wav`、`.aac`、`.flac`、`.ogg`、`.opus`，以及 `.mp4`、`.webm` 錄影檔（只取聲音）。
2. 按「產生逐字稿」，視需要修正錯字。
3. 按「產生摘要」，再匯出 Markdown。

首次使用會從 Hugging Face 下載模型，之後由瀏覽器快取：

| 用途     | 預設模型                          | 較小的選項              |
| -------- | --------------------------------- | ----------------------- |
| 語音辨識 | whisper-large-v3-turbo，約 565 MB | whisper-base，約 145 MB |
| 摘要     | Qwen3.5-2B，約 1.4 GB             | Qwen3-0.6B，約 570 MB   |

以上是 WebGPU 支援 `shader-f16` 時的大小。不支援時會改用其他量化版本，檔案較大；沒有 WebGPU 時改用 CPU，速度會慢很多，建議選較小的模型。

手機與平板預設使用較小的模型，以免記憶體不足。

## 安裝到手機

本專案是 PWA，可從[部署網址](https://huiting-wang.github.io/whisper-voice-notes/)加入主畫面，像一般 app 一樣開啟：

- **Android（Chrome）**：選單 → **加到主畫面** → **安裝**。
- **iPhone、iPad（Safari）**：分享 → **加入主畫面**。

介面會存在裝置上；模型下載過一次後，離線也能使用。有新版本時，會在完全關閉 app 再開啟後生效，不會中斷進行中的錄音。

Service Worker 只在建置後的版本啟用，本機測試請用 `pnpm build && pnpm preview`。

## 程式碼檢查

```bash
pnpm check   # 型別、ESLint、Stylelint、Prettier 一次檢查
pnpm format  # 用 Prettier 自動排版
```

具名函式與事件處理函式都必須有 [TSDoc](https://tsdoc.org/) 註解，缺少或格式錯誤時 `pnpm lint` 會失敗。

## 部署到 GitHub Pages

推送到 `main` 後，GitHub Actions 會先執行 `pnpm check` 與建置，通過才更新 https://huiting-wang.github.io/whisper-voice-notes/ 。也可以到 Actions → **Deploy to GitHub Pages** → **Run workflow** 手動部署。

首次使用需到 Settings → Pages，將 Source 設為 **GitHub Actions**；GitHub 免費方案的 repo 必須是 Public。

## 程式結構

| 檔案                 | 作用                               |
| -------------------- | ---------------------------------- |
| `src/App.tsx`        | 介面與狀態                         |
| `src/useRecorder.ts` | 麥克風錄音                         |
| `src/audio.ts`       | 音訊解碼、重新取樣為 16 kHz 單聲道 |
| `src/worker.ts`      | 在 Web Worker 載入並執行模型       |
| `src/summary.ts`     | 提示詞與長文切段                   |

`samples/meeting.m4a` 是 macOS 語音合成的虛構會議，原文在 `samples/meeting.txt`。
