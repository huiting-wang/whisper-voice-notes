const SAMPLE_RATE = 16_000; // Whisper 的固定輸入取樣率

/** 解碼任何瀏覽器支援的音訊，並重新取樣成 16 kHz 單聲道。 */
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

export function formatTime(seconds: number): string {
  const total = Math.floor(seconds);
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}
