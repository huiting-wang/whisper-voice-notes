import { formatTime } from './audio';
import type { Segment } from './types';

export type TranscriptLine = { start: number | null; speaker: string | null; text: string };

const LINE = /^(?:\[(\d+):(\d{2})\]\s*)?(?:(說話者 \d+)：)?(.*)$/;

/**
 * 將緊接在中文字之後的半形標點改為全形。
 *
 * @param text - 辨識出的文字
 * @returns 標點統一後的文字
 */
export function normalizePunctuation(text: string): string {
  const full: Record<string, string> = { ',': '，', '?': '？', '!': '！', ':': '：', ';': '；' };
  return text.replace(/(?<=\p{Script=Han})[,?!:;]\s*/gu, (mark) => full[mark[0]]);
}

export const UNCLEAR = '（無法辨識）';

/**
 * 判斷片段是否為 Whisper 遇到音樂、雜音或靜音時的幻覺。
 *
 * @param text - 辨識出的文字
 * @param seconds - 片段長度
 * @returns 內容不可信時為 `true`
 */
export function isHallucination(text: string, seconds: number): boolean {
  const content = text.replace(/[^\p{L}\p{N}]/gu, '');
  // 訓練資料中的影片字幕署名
  if (/^(?:中文)?字幕/.test(content) && content.length <= 20) return true;
  // 同樣的字句連續重複 8 次以上
  if (/(.{1,12}?)\1{7,}/u.test(content)) return true;
  // 正常說話每秒約 4 個字；長時間只有零星幾個字，多半不是說話
  return seconds >= 10 && content.length / seconds < 0.5;
}

/**
 * 將辨識片段排成逐字稿，每個片段一行。
 *
 * @param segments - 依時間排序的片段
 * @returns 附時間戳記的逐字稿；有說話者時一併標示
 */
export function formatTranscript(segments: Segment[]): string {
  return segments
    .map(({ start, speaker, text }) => {
      const label = speaker === undefined ? '' : `說話者 ${speaker}：`;
      return `[${formatTime(start)}] ${label}${text}`;
    })
    .join('\n');
}

/**
 * 解析逐字稿，允許使用者修改或刪除時間戳記。
 *
 * @param transcript - 畫面上的逐字稿
 * @returns 非空白的各行內容
 */
export function parseTranscript(transcript: string): TranscriptLine[] {
  return transcript.split('\n').flatMap((line) => {
    const match = LINE.exec(line.trim());
    if (!match?.[4].trim()) return [];
    const [, minutes, seconds, speaker, text] = match;
    return {
      start: minutes === undefined ? null : Number(minutes) * 60 + Number(seconds),
      speaker: speaker ?? null,
      text: text.trim(),
    };
  });
}

/**
 * 轉成給語言模型的純文字：去除時間戳記，只在換人說話時標示說話者。
 *
 * @param lines - 逐字稿各行
 * @returns 以換行分隔的文字
 */
export function toPlainText(lines: TranscriptLine[]): string {
  return lines
    .map(({ speaker, text }, i) =>
      speaker && speaker !== lines[i - 1]?.speaker ? `${speaker}：${text}` : text,
    )
    .join('\n');
}
