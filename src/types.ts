export type Segment = { start: number; end: number | null; text: string };

export type AsrModel = 'whisper-large-v3-turbo' | 'whisper-base';
export type LlmModel = 'Qwen3.5-2B-ONNX-OPT' | 'Qwen3-0.6B-ONNX';

export type WorkerRequest =
  | { type: 'transcribe'; audio: Float32Array; model: AsrModel }
  | { type: 'summarize'; transcript: string; model: LlmModel };

export type WorkerResponse =
  | { type: 'status'; message: string }
  | { type: 'download'; loaded: number; total: number }
  | { type: 'partial'; text: string }
  | { type: 'transcribed'; segments: Segment[]; seconds: number; device: string }
  | { type: 'summarized'; text: string; seconds: number; device: string }
  | { type: 'error'; message: string };
