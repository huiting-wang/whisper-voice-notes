/** 一段辨識結果；`speaker` 從 1 開始，未分辨說話者時省略。 */
export type Segment = { start: number; end: number; text: string; speaker?: number };

/** 說話者人數；`auto` 由程式估計，`off` 表示不分辨。 */
export type SpeakerCount = 'off' | 'auto' | 2 | 3 | 4;

export type AsrModel = 'whisper-large-v3-turbo' | 'whisper-base';
export type LlmModel = 'Qwen3.5-2B-ONNX-OPT' | 'Qwen3-0.6B-ONNX';

export type WorkerRequest =
  | { type: 'transcribe'; audio: Float32Array; model: AsrModel; speakers: SpeakerCount }
  | { type: 'summarize'; transcript: string; model: LlmModel };

export type WorkerResponse =
  | { type: 'status'; message: string }
  | { type: 'progress'; ratio: number }
  | { type: 'download'; loaded: number; total: number }
  | { type: 'partial'; text: string }
  | { type: 'transcribed'; segments: Segment[]; seconds: number; device: string }
  | { type: 'summarized'; text: string; seconds: number; device: string }
  | { type: 'error'; message: string };
