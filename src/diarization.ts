import {
  AutoModel,
  AutoModelForAudioFrameClassification,
  AutoProcessor,
  type ProgressInfo,
  type Tensor,
} from '@huggingface/transformers';
import { SAMPLE_RATE } from './audio';
import type { Segment, SpeakerCount } from './types';

export type Turn = { start: number; end: number; speaker: number };

const SEGMENTATION_MODEL = 'onnx-community/pyannote-segmentation-3.0';
const EMBEDDING_MODEL = 'onnx-community/wespeaker-voxceleb-resnet34-LM';
const WINDOW_SECONDS = 10; // 分段模型的訓練長度
const MIN_VOICE_SECONDS = 1; // 太短的聲音無法可靠比對
const MAX_VOICE_SECONDS = 6;
const MERGE_DISTANCE = 0.6;
const MIN_SPEAKER_SECONDS = 4;

/** 同一個 10 秒視窗內，同一位說話者的所有發言。 */
type Voice = { window: number; ranges: { start: number; end: number }[]; embedding: number[] };

/**
 * 將向量縮放為單位長度。
 *
 * @param vector - 聲紋向量
 * @returns 單位向量
 */
function normalize(vector: ArrayLike<number>): number[] {
  const values = Array.from(vector);
  const norm = Math.hypot(...values) || 1;
  return values.map((value) => value / norm);
}

/**
 * 以平均連結法將聲紋分群。
 *
 * @param voices - 聲紋與所屬視窗
 * @param count - 指定人數，或 `auto` 依距離門檻決定
 * @returns 各聲紋的群組編號，順序與輸入相同
 */
export function clusterVoices(
  voices: Pick<Voice, 'window' | 'embedding'>[],
  count: number | 'auto',
): number[] {
  const distance = voices.map((a) =>
    voices.map((b) =>
      // 分段模型已判定同一視窗內是不同人，不應合併
      a !== b && a.window === b.window
        ? 2
        : 1 - a.embedding.reduce((sum, value, i) => sum + value * b.embedding[i], 0),
    ),
  );
  let groups = voices.map((_, i) => ({ id: i, members: [i] }));
  while (groups.length > (count === 'auto' ? 1 : count)) {
    let best = { a: 0, b: 1, value: Infinity };
    for (let a = 0; a < groups.length; a++)
      for (let b = a + 1; b < groups.length; b++) {
        const value = distance[groups[a].id][groups[b].id];
        if (value < best.value) best = { a, b, value };
      }
    if (count === 'auto' && best.value > MERGE_DISTANCE) break;
    const [keep, drop] = [groups[best.a], groups[best.b]];
    for (const { id } of groups) {
      const merged =
        (distance[keep.id][id] * keep.members.length +
          distance[drop.id][id] * drop.members.length) /
        (keep.members.length + drop.members.length);
      distance[keep.id][id] = merged;
      distance[id][keep.id] = merged;
    }
    keep.members.push(...drop.members);
    groups = groups.filter((group) => group !== drop);
  }
  const labels = voices.map(() => 0);
  groups.forEach((group, label) => group.members.forEach((i) => (labels[i] = label)));
  return labels;
}

/**
 * 依重疊時間將說話者指派給逐字稿片段，並按出場順序從 1 編號。
 *
 * @param segments - 逐字稿片段
 * @param turns - 說話者發言區間
 * @returns 附上說話者編號的片段
 */
export function assignSpeakers(segments: Segment[], turns: Turn[]): Segment[] {
  // 只有一個人時不需要標示
  if (new Set(turns.map((turn) => turn.speaker)).size < 2) return segments;
  const order = new Map<number, number>();
  return segments.map((segment) => {
    const overlaps = new Map<number, number>();
    for (const { start, end, speaker } of turns) {
      const seconds = Math.min(end, segment.end) - Math.max(start, segment.start);
      if (seconds > 0) overlaps.set(speaker, (overlaps.get(speaker) ?? 0) + seconds);
    }
    let speaker = [...overlaps].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (speaker === undefined) {
      /**
       * 計算發言區間與此片段的間隔。
       *
       * @param turn - 發言區間
       * @returns 間隔秒數
       */
      const gap = (turn: Turn) => Math.max(turn.start - segment.end, segment.start - turn.end);
      speaker = turns.reduce((near, turn) => (gap(turn) < gap(near) ? turn : near)).speaker;
    }
    if (!order.has(speaker)) order.set(speaker, order.size + 1);
    return { ...segment, speaker: order.get(speaker) };
  });
}

/**
 * 分析音訊中每位說話者的發言時間。
 *
 * @param audio - 16 kHz 單聲道取樣資料
 * @param count - 指定人數，或 `auto` 自動估計
 * @param backend - 聲紋模型的運算裝置與權重格式
 * @param onDownload - 模型下載進度
 * @param onProgress - 分析進度，介於 0 到 1
 * @returns 依時間排序的發言區間
 */
export async function diarize(
  audio: Float32Array,
  count: Exclude<SpeakerCount, 'off'>,
  backend: { device: 'webgpu' | 'wasm'; dtype: 'fp32' | 'q8' },
  onDownload: (info: ProgressInfo) => void,
  onProgress: (ratio: number) => void,
): Promise<Turn[]> {
  const options = { progress_callback: onDownload };
  const segmenter = await AutoModelForAudioFrameClassification.from_pretrained(SEGMENTATION_MODEL, {
    ...options,
    device: 'wasm',
    dtype: 'q8',
  });
  const embedder = await AutoModel.from_pretrained(EMBEDDING_MODEL, { ...options, ...backend });
  try {
    onProgress(0);
    const segmentProcessor = await AutoProcessor.from_pretrained(SEGMENTATION_MODEL, {});
    const embedProcessor = await AutoProcessor.from_pretrained(EMBEDDING_MODEL, {});
    const voices: Voice[] = [];
    const size = WINDOW_SECONDS * SAMPLE_RATE;
    for (let offset = 0, window = 0; offset < audio.length; offset += size, window++) {
      const padded = new Float32Array(size);
      padded.set(audio.subarray(offset, offset + size));
      const { logits } = (await segmenter(await segmentProcessor(padded))) as { logits: Tensor };
      const [regions] = (
        segmentProcessor as unknown as {
          post_process_speaker_diarization(
            logits: Tensor,
            samples: number,
          ): { id: number; start: number; end: number }[][];
        }
      ).post_process_speaker_diarization(logits, size);

      // 類別 1～3 是單人發言；0 是無人說話，4～6 是兩人重疊，不用來比對聲紋
      for (const id of [1, 2, 3]) {
        const own = regions.filter((region) => region.id === id);
        const seconds = own.reduce((sum, { start, end }) => sum + end - start, 0);
        if (seconds < MIN_VOICE_SECONDS) continue;
        const voice = new Float32Array(
          Math.floor(Math.min(seconds, MAX_VOICE_SECONDS) * SAMPLE_RATE),
        );
        let filled = 0;
        for (const { start, end } of own) {
          const part = padded
            .subarray(Math.floor(start * SAMPLE_RATE), Math.floor(end * SAMPLE_RATE))
            .subarray(0, voice.length - filled);
          voice.set(part, filled);
          filled += part.length;
        }
        const output = (await embedder(await embedProcessor(voice.subarray(0, filled)))) as Record<
          string,
          Tensor
        >;
        voices.push({
          window,
          ranges: own.map(({ start, end }) => ({
            start: start + offset / SAMPLE_RATE,
            end: end + offset / SAMPLE_RATE,
          })),
          embedding: normalize(Object.values(output)[0].data as Float32Array),
        });
      }
      onProgress(Math.min(1, (offset + size) / audio.length));
    }

    const labels = clusterVoices(voices, count);
    const totals = new Map<number, number>();
    const turns = voices.flatMap(({ ranges }, i) =>
      ranges.map((range) => {
        totals.set(labels[i], (totals.get(labels[i]) ?? 0) + range.end - range.start);
        return { ...range, speaker: labels[i] };
      }),
    );
    // 自動估計時忽略總發言極短的群組，通常是雜音而不是另一個人
    const reliable = turns.filter(
      (turn) => count !== 'auto' || (totals.get(turn.speaker) ?? 0) >= MIN_SPEAKER_SECONDS,
    );
    return (reliable.length > 0 ? reliable : turns).sort((a, b) => a.start - b.start);
  } finally {
    await segmenter.dispose();
    await embedder.dispose();
  }
}
