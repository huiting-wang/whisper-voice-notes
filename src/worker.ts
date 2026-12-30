/// <reference lib="webworker" />
import {
  pipeline,
  TextStreamer,
  WhisperTextStreamer,
  type AutomaticSpeechRecognitionPipeline,
  type ProgressInfo,
  type TextGenerationPipeline,
} from '@huggingface/transformers';
import * as OpenCC from 'opencc-js/cn2t';
import { SAMPLE_RATE, splitAtSilence } from './audio';
import { assignSpeakers, diarize } from './diarization';
import {
  extractTodos,
  formatSummary,
  isComplete,
  mergeTodos,
  parseSummary,
  PARTIAL_PROMPT,
  RETRY_PROMPT,
  splitText,
  stripThinking,
  SYSTEM_PROMPT,
} from './summary';
import {
  formatTranscript,
  isHallucination,
  normalizePunctuation,
  parseTranscript,
  toPlainText,
  UNCLEAR,
} from './transcript';
import type {
  AsrModel,
  LlmModel,
  Segment,
  SpeakerCount,
  WorkerRequest,
  WorkerResponse,
} from './types';

/**
 * 將訊息傳回主執行緒。
 *
 * @param message - 要傳送的訊息
 */
const post = (message: WorkerResponse) => {
  self.postMessage(message);
};
const toTaiwan = OpenCC.Converter({ from: 'cn', to: 'twp' });

type Loaded =
  | { kind: 'asr'; model: AsrModel; pipe: AutomaticSpeechRecognitionPipeline }
  | { kind: 'llm'; model: LlmModel; pipe: TextGenerationPipeline };

// 一次只保留一個模型，避免 Whisper 與 LLM 同時占用 GPU 記憶體
let loaded: Loaded | null = null;

/**
 * 偵測可用的運算裝置，並選擇對應的量化格式。
 *
 * @returns WebGPU 或 WASM，以及模型權重格式
 */
async function detectBackend() {
  const gpu = (
    navigator as { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }
  ).gpu;
  const adapter = await gpu?.requestAdapter().catch(() => null);
  if (!adapter) return { device: 'wasm', dtype: 'q8' } as const;
  return { device: 'webgpu', dtype: adapter.features.has('shader-f16') ? 'q4f16' : 'q4' } as const;
}
const backend = detectBackend();

/**
 * 將模型下載的總進度回報給主執行緒。
 *
 * @param info - Transformers.js 的進度資訊
 */
const onProgress = (info: ProgressInfo) => {
  if (info.status === 'progress_total')
    post({ type: 'download', loaded: info.loaded, total: info.total });
};

/** 釋放目前載入的模型。 */
async function unload() {
  const previous = loaded;
  loaded = null;
  await previous?.pipe.dispose();
}

/**
 * 取得語音辨識模型，必要時先下載並載入。
 *
 * @param model - 模型名稱
 * @returns 可執行的語音辨識 pipeline
 */
async function getAsr(model: AsrModel) {
  if (loaded?.kind === 'asr' && loaded.model === model) return loaded.pipe;
  await unload();
  post({ type: 'status', message: `載入語音模型 ${model}（首次需下載）` });
  const pipe = (await pipeline('automatic-speech-recognition', `onnx-community/${model}`, {
    ...(await asrOptions(model)),
    progress_callback: onProgress,
  })) as AutomaticSpeechRecognitionPipeline;
  loaded = { kind: 'asr', model, pipe };
  return pipe;
}

/**
 * 決定語音辨識模型的運算裝置與量化格式。
 *
 * @param model - 模型名稱
 * @returns 傳給 pipeline 的裝置與格式設定
 */
async function asrOptions(model: AsrModel) {
  const { device, dtype } = await backend;
  // whisper-base 沒有提供 q4f16 權重
  return { device, dtype: model === 'whisper-base' && dtype === 'q4f16' ? 'q4' : dtype } as const;
}

/**
 * 取得語言模型，必要時先下載並載入。
 *
 * @param model - 模型名稱
 * @returns 可執行的文字生成 pipeline
 */
async function getLlm(model: LlmModel) {
  if (loaded?.kind === 'llm' && loaded.model === model) return loaded.pipe;
  await unload();
  post({ type: 'status', message: `載入語言模型 ${model}（首次需下載）` });
  const pipe = (await pipeline('text-generation', `onnx-community/${model}`, {
    ...(await backend),
    progress_callback: onProgress,
  })) as TextGenerationPipeline;
  loaded = { kind: 'llm', model, pipe };
  return pipe;
}

/**
 * 分析說話者；完成後即釋放模型，讓出記憶體給 Whisper。
 *
 * @param audio - 16 kHz 單聲道取樣資料
 * @param count - 說話者人數
 * @returns 依時間排序的發言區間，以及不含模型載入的運算秒數
 */
async function findSpeakers(audio: Float32Array, count: Exclude<SpeakerCount, 'off'>) {
  post({ type: 'status', message: '載入說話者模型（首次需下載約 8～28 MB）' });
  const { device } = await backend;
  let started: number | null = null;
  const turns = await diarize(
    audio,
    count,
    // 聲紋模型的 fp16 權重無法載入，因此 WebGPU 使用 fp32
    { device, dtype: device === 'wasm' ? 'q8' : 'fp32' },
    onProgress,
    (ratio) => {
      // 第一次回報進度時模型已載入，由此開始計時
      if (started === null) {
        started = performance.now();
        post({ type: 'status', message: '分析說話者中' });
      }
      post({ type: 'progress', ratio });
    },
  );
  return { turns, seconds: started === null ? 0 : (performance.now() - started) / 1000 };
}

/**
 * 將音訊轉成附時間戳記的繁體中文逐字稿，並回報結果。
 *
 * @param audio - 16 kHz 單聲道取樣資料
 * @param model - 語音辨識模型名稱
 * @param speakers - 說話者人數
 */
async function transcribe(audio: Float32Array, model: AsrModel, speakers: SpeakerCount) {
  const { turns, seconds } =
    speakers === 'off' ? { turns: [], seconds: 0 } : await findSpeakers(audio, speakers);

  const pipe = await getAsr(model);
  post({ type: 'status', message: '語音辨識中' });
  const started = performance.now();
  const segments: Segment[] = [];
  for (const { start, end } of splitAtSilence(audio)) {
    const offset = start / SAMPLE_RATE;
    const limit = end / SAMPLE_RATE;
    let live = '';
    const done = segments.length > 0 ? `${formatTranscript(segments)}\n` : '';
    const streamer = new WhisperTextStreamer(pipe.tokenizer as never, {
      callback_function: (text: string) => {
        live += text;
        post({ type: 'partial', text: done + toTaiwan(live) });
      },
    });
    const result = await pipe(audio.subarray(start, end), {
      language: 'chinese',
      task: 'transcribe',
      return_timestamps: true,
      streamer,
    } as never);
    const output = (Array.isArray(result) ? result[0] : result) as {
      text: string;
      chunks?: { timestamp: [number, number | null]; text: string }[];
    };
    for (const { timestamp, text } of output.chunks ?? [
      { timestamp: [0, null], text: output.text },
    ]) {
      const cleaned = normalizePunctuation(toTaiwan(text.trim()));
      if (!cleaned) continue;
      const from = Math.min(offset + (timestamp[0] ?? 0), limit);
      const to = Math.min(offset + (timestamp[1] ?? Infinity), limit);
      segments.push({
        start: from,
        end: to,
        text: isHallucination(cleaned, to - from) ? UNCLEAR : cleaned,
      });
    }
    post({ type: 'progress', ratio: end / audio.length });
  }
  post({
    type: 'transcribed',
    segments: assignSpeakers(segments, turns),
    seconds: seconds + (performance.now() - started) / 1000,
    device: (await backend).device,
  });
}

/**
 * 執行一次文字生成。
 *
 * @param pipe - 文字生成 pipeline
 * @param system - 系統提示詞
 * @param user - 使用者訊息
 * @param stream - 是否即時回報生成中的文字
 * @returns 轉為台灣繁體的完整回覆
 */
async function generate(
  pipe: TextGenerationPipeline,
  system: string,
  user: string,
  stream: boolean,
) {
  let text = '';
  const streamer = new TextStreamer(pipe.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (token: string) => {
      text += token;
      if (stream) post({ type: 'partial', text: toTaiwan(stripThinking(text)) });
    },
  });
  await pipe(
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    {
      max_new_tokens: 1024,
      do_sample: false,
      repetition_penalty: 1.05,
      tokenizer_encode_kwargs: { enable_thinking: false },
      streamer,
    } as never,
  );
  return toTaiwan(stripThinking(text)).trim();
}

const MAX_ROUNDS = 3;

/**
 * 產生逐字稿摘要，並回報結果。
 *
 * 逐字稿過長時先分段濃縮，再合併成最終摘要。
 *
 * @param transcript - 逐字稿內容
 * @param model - 語言模型名稱
 */
async function summarize(transcript: string, model: LlmModel) {
  const lines = parseTranscript(transcript).filter((line) => line.text !== UNCLEAR);
  if (lines.length === 0) throw new Error('逐字稿沒有可以整理的內容。');
  const pipe = await getLlm(model);
  const started = performance.now();
  let source = toPlainText(lines);
  const todos = new Set<string>();
  // 長逐字稿先分段濃縮；濃縮後仍過長時再濃縮一次，直到能放進單次輸入
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const chunks = splitText(source);
    if (chunks.length <= 1) break;
    const notes: string[] = [];
    for (const [index, chunk] of chunks.entries()) {
      post({ type: 'status', message: `分段整理 ${index + 1}／${chunks.length}` });
      const note = extractTodos(await generate(pipe, PARTIAL_PROMPT, chunk, false));
      notes.push(note.rest);
      note.todos.forEach((todo) => todos.add(todo));
    }
    source = notes.join('\n');
  }
  post({ type: 'status', message: '產生摘要中' });
  const prompt = `逐字稿：\n${source}`;
  let draft = await generate(pipe, SYSTEM_PROMPT, prompt, true);
  let sections = parseSummary(draft);
  if (!isComplete(sections)) {
    post({ type: 'status', message: '摘要格式不完整，重新產生中' });
    draft = await generate(pipe, RETRY_PROMPT, prompt, true);
    sections = parseSummary(draft);
  }
  // 重試後仍不完整時保留原始輸出，避免內容遺失
  const text = isComplete(sections)
    ? formatSummary(mergeTodos(sections, [...todos]), lines)
    : draft;
  post({
    type: 'summarized',
    text,
    seconds: (performance.now() - started) / 1000,
    device: (await backend).device,
  });
}

/**
 * 執行主執行緒指派的工作，並將錯誤回報為訊息。
 *
 * @param event - 包含工作內容的訊息事件
 */
self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    if (data.type === 'transcribe') await transcribe(data.audio, data.model, data.speakers);
    else await summarize(data.transcript, data.model);
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
