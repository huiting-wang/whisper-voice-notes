const SAMPLE_RATE = 16_000; // Whisper 的固定輸入取樣率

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
