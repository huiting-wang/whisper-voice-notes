export const SAMPLE_RATE = 16_000; // Whisper 的固定輸入取樣率

// 只列 Chrome 與 Edge 能解碼的格式；AIFF、CAF、AMR、WMA 無法解碼，因此不使用 audio/*
export const ACCEPTED_EXTENSIONS = [
  '.mp3',
  '.m4a',
  '.wav',
  '.aac',
  '.flac',
  '.ogg',
  '.opus',
  '.webm',
  '.mp4',
  '.mov',
];

/**
 * 解碼瀏覽器支援的音訊，並重新取樣成 16 kHz 單聲道。
 *
 * @param blob - 錄音或音訊檔內容
 * @returns Whisper 可直接使用的取樣資料
 * @throws 瀏覽器無法解碼音訊時拋出 `DOMException`
 */
export async function decodeAudio(blob: Blob): Promise<Float32Array> {
  const context = new AudioContext();
  try {
    const source = await context.decodeAudioData(await blob.arrayBuffer());
    const offline = new OfflineAudioContext(
      1,
      Math.ceil(source.duration * SAMPLE_RATE),
      SAMPLE_RATE,
    );
    const node = offline.createBufferSource();
    node.buffer = source;
    node.connect(offline.destination);
    node.start();
    return (await offline.startRendering()).getChannelData(0);
  } finally {
    await context.close();
  }
}

/**
 * 將秒數格式化為 `分:秒`。
 *
 * @param seconds - 秒數
 * @returns 補零後的時間，例如 `03:07`
 */
export function formatTime(seconds: number): string {
  const total = Math.floor(seconds);
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * 在音量最低處切段，讓每段都不超過 Whisper 的 30 秒視窗。
 *
 * 固定長度的重疊切法會在交界處產生重複或破碎的字句，也會多辨識約一半的音訊。
 *
 * @param audio - 16 kHz 單聲道取樣資料
 * @param maxSeconds - 每段的秒數上限
 * @param minSeconds - 除了最後一段，每段的秒數下限
 * @returns 首尾相接的取樣範圍，`end` 不包含在內
 */
export function splitAtSilence(audio: Float32Array, maxSeconds = 29, minSeconds = 18) {
  const frame = SAMPLE_RATE * 0.02;
  const energies = new Float32Array(Math.ceil(audio.length / frame));
  for (let i = 0; i < energies.length; i++) {
    let sum = 0;
    const from = i * frame;
    const to = Math.min(from + frame, audio.length);
    for (let j = from; j < to; j++) sum += audio[j] ** 2;
    energies[i] = sum / (to - from);
  }

  const smoothing = 7; // 前後各 7 格，約 0.3 秒，避免切在子音間的短暫空隙
  const ranges: { start: number; end: number }[] = [];
  let start = 0;
  while (audio.length - start > maxSeconds * SAMPLE_RATE) {
    const first = Math.ceil((start + minSeconds * SAMPLE_RATE) / frame);
    const last = Math.floor((start + maxSeconds * SAMPLE_RATE) / frame);
    let best = last;
    let lowest = Infinity;
    for (let i = first; i <= last; i++) {
      let sum = 0;
      for (let j = i - smoothing; j <= i + smoothing; j++) sum += energies[j] ?? 0;
      // 同樣安靜時選較後面的位置，減少段數
      if (sum <= lowest) {
        lowest = sum;
        best = i;
      }
    }
    ranges.push({ start, end: best * frame });
    start = best * frame;
  }
  if (audio.length > start) ranges.push({ start, end: audio.length });
  return ranges;
}
