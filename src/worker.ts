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
import { PARTIAL_PROMPT, splitText, stripThinking, SYSTEM_PROMPT } from './summary';
import type { AsrModel, LlmModel, Segment, WorkerRequest, WorkerResponse } from './types';

const post = (message: WorkerResponse) => self.postMessage(message);
const toTaiwan = OpenCC.Converter({ from: 'cn', to: 'twp' });

type Loaded =
  | { kind: 'asr'; model: AsrModel; pipe: AutomaticSpeechRecognitionPipeline }
  | { kind: 'llm'; model: LlmModel; pipe: TextGenerationPipeline };

// 一次只保留一個模型，避免 Whisper 與 LLM 同時占用 GPU 記憶體
let loaded: Loaded | null = null;

async function detectBackend() {
  const gpu = (
    navigator as { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }
  ).gpu;
  const adapter = await gpu?.requestAdapter().catch(() => null);
  if (!adapter) return { device: 'wasm', dtype: 'q8' } as const;
  return { device: 'webgpu', dtype: adapter.features.has('shader-f16') ? 'q4f16' : 'q4' } as const;
}
const backend = detectBackend();

const onProgress = (info: ProgressInfo) => {
  if (info.status === 'progress_total')
    post({ type: 'download', loaded: info.loaded, total: info.total });
};

async function unload() {
  const previous = loaded;
  loaded = null;
  await previous?.pipe.dispose();
}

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

async function asrOptions(model: AsrModel) {
  const { device, dtype } = await backend;
  // whisper-base 沒有提供 q4f16 權重
  return { device, dtype: model === 'whisper-base' && dtype === 'q4f16' ? 'q4' : dtype } as const;
}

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

async function transcribe(audio: Float32Array, model: AsrModel) {
  const pipe = await getAsr(model);
  post({ type: 'status', message: '語音辨識中' });
  const started = performance.now();
  let live = '';
  const streamer = new WhisperTextStreamer(pipe.tokenizer as never, {
    callback_function: (text: string) => {
      live += text;
      post({ type: 'partial', text: toTaiwan(live) });
    },
  });
  const result = await pipe(audio, {
    language: 'chinese',
    task: 'transcribe',
    return_timestamps: true,
    chunk_length_s: 30,
    stride_length_s: 5,
    streamer,
  } as never);
  const output = (Array.isArray(result) ? result[0] : result) as {
    text: string;
    chunks?: { timestamp: [number, number | null]; text: string }[];
  };
  const segments: Segment[] = (output.chunks ?? [{ timestamp: [0, null], text: output.text }])
    .map(({ timestamp, text }) => ({
      start: timestamp[0] ?? 0,
      end: timestamp[1],
      text: toTaiwan(text.trim()),
    }))
    .filter((segment) => segment.text);
  post({
    type: 'transcribed',
    segments,
    seconds: (performance.now() - started) / 1000,
    device: (await backend).device,
  });
}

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

async function summarize(transcript: string, model: LlmModel) {
  const pipe = await getLlm(model);
  const started = performance.now();
  let source = transcript;
  const chunks = splitText(source);
  // 長逐字稿先分段濃縮，再合併成最終摘要（map-reduce）
  if (chunks.length > 1) {
    const notes: string[] = [];
    for (const [index, chunk] of chunks.entries()) {
      post({ type: 'status', message: `分段整理 ${index + 1}／${chunks.length}` });
      notes.push(await generate(pipe, PARTIAL_PROMPT, chunk, false));
    }
    source = notes.join('\n');
  }
  post({ type: 'status', message: '產生摘要中' });
  const text = await generate(pipe, SYSTEM_PROMPT, `逐字稿：\n${source}`, true);
  post({
    type: 'summarized',
    text,
    seconds: (performance.now() - started) / 1000,
    device: (await backend).device,
  });
}

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    if (data.type === 'transcribe') await transcribe(data.audio, data.model);
    else await summarize(data.transcript, data.model);
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
