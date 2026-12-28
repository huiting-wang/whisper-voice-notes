import { useEffect, useRef, useState } from 'react';
import { decodeAudio, formatTime } from './audio';
import type { AsrModel, LlmModel, WorkerRequest, WorkerResponse } from './types';
import { useRecorder } from './useRecorder';

type Job = 'transcribe' | 'summarize' | null;

const panel = 'mt-4 rounded-lg border border-line bg-panel p-5';
const heading = 'mb-3 text-[1.05rem] font-bold';
const row = 'flex flex-wrap items-center gap-3';
const control =
  'min-h-10 max-w-full rounded-md border px-3.5 py-1.5 enabled:cursor-pointer disabled:cursor-not-allowed disabled:opacity-50';
const button = `${control} border-line bg-panel`;
const primaryButton = `${control} border-accent bg-accent text-on-accent`;
const dangerButton = `${control} border-danger bg-panel text-danger tabular-nums`;

export function App() {
  const worker = useRef<Worker | null>(null);
  const jobRef = useRef<Job>(null);
  const [job, setJobState] = useState<Job>(null);
  const [audio, setAudio] = useState<{ blob: Blob; url: string; name: string } | null>(null);
  const [asrModel, setAsrModel] = useState<AsrModel>('whisper-large-v3-turbo');
  const [llmModel, setLlmModel] = useState<LlmModel>('Qwen3-1.7B-ONNX');
  const [transcript, setTranscript] = useState('');
  const [summary, setSummary] = useState('');
  const [status, setStatus] = useState('');
  const [download, setDownload] = useState<{ loaded: number; total: number } | null>(null);
  const [error, setError] = useState('');

  const setJob = (next: Job) => {
    jobRef.current = next;
    setJobState(next);
  };

  useEffect(() => {
    const instance = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const finish = (message: string) => {
      setStatus(message);
      setDownload(null);
      setJob(null);
    };
    instance.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      switch (data.type) {
        case 'status':
          setStatus(data.message);
          setDownload(null);
          break;
        case 'download':
          setDownload({ loaded: data.loaded, total: data.total });
          break;
        case 'partial':
          (jobRef.current === 'transcribe' ? setTranscript : setSummary)(data.text);
          break;
        case 'transcribed':
          setTranscript(data.segments.map((s) => `[${formatTime(s.start)}] ${s.text}`).join('\n'));
          finish(`辨識完成，運算 ${data.seconds.toFixed(1)} 秒（${data.device}）`);
          break;
        case 'summarized':
          setSummary(data.text);
          finish(`摘要完成，運算 ${data.seconds.toFixed(1)} 秒（${data.device}）`);
          break;
        case 'error':
          setError(data.message);
          finish('');
      }
    };
    instance.onerror = (event) => {
      setError(event.message || 'Worker 載入失敗');
      finish('');
    };
    worker.current = instance;
    return () => instance.terminate();
  }, []);

  function selectAudio(blob: Blob, name: string) {
    if (audio) URL.revokeObjectURL(audio.url);
    setAudio({ blob, name, url: URL.createObjectURL(blob) });
    setTranscript('');
    setSummary('');
    setStatus('');
    setError('');
  }

  const recorder = useRecorder((blob) => selectAudio(blob, '現場錄音'));

  const send = (request: WorkerRequest, transfer: Transferable[] = []) =>
    worker.current?.postMessage(request, transfer);

  async function startRecording() {
    setError('');
    try {
      await recorder.start();
    } catch {
      setError('無法使用麥克風，請確認瀏覽器權限。');
    }
  }

  async function transcribe() {
    if (!audio) return;
    setError('');
    setSummary('');
    setTranscript('');
    setJob('transcribe');
    setStatus('音訊解碼中');
    try {
      const samples = await decodeAudio(audio.blob);
      send({ type: 'transcribe', audio: samples, model: asrModel }, [
        samples.buffer as ArrayBuffer,
      ]);
    } catch {
      setError('無法解碼這個檔案，請改用 mp3、m4a 或 wav。');
      setStatus('');
      setJob(null);
    }
  }

  function summarize() {
    setError('');
    setSummary('');
    setJob('summarize');
    // 時間戳記對摘要沒有幫助，送進模型前移除
    send({
      type: 'summarize',
      transcript: transcript.replace(/^\[\d+:\d+\] /gm, ''),
      model: llmModel,
    });
  }

  function exportMarkdown() {
    const content = `# ${audio?.name ?? '記錄'}\n\n${summary}\n\n## 逐字稿\n\n${transcript}\n`;
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'voice-notes.md';
    link.click();
    URL.revokeObjectURL(url);
  }

  const busy = job !== null || recorder.recording;
  const percent = download?.total ? (download.loaded / download.total) * 100 : 0;
  const megabytes = (bytes: number) => Math.round(bytes / 1e6);

  return (
    <main className="mx-auto max-w-[760px] px-4 pt-8 pb-16">
      <header>
        <h1 className="text-[1.75rem] leading-relaxed font-bold">錄音轉逐字稿與摘要</h1>
        <p className="my-4 text-muted">
          Whisper 辨識語音，Qwen3 整理重點。模型在瀏覽器內執行，錄音與文字不會上傳。
        </p>
      </header>

      <section className={panel}>
        <h2 className={heading}>1. 音訊</h2>
        <div className={row}>
          {recorder.recording ? (
            <button className={dangerButton} onClick={recorder.stop}>
              停止錄音 {formatTime(recorder.elapsed)}
            </button>
          ) : (
            <button className={button} onClick={startRecording} disabled={busy}>
              開始錄音
            </button>
          )}
          <label className="flex flex-wrap items-center gap-2">
            或選擇音訊檔
            <input
              type="file"
              className="max-w-full text-sm file:mr-2 file:rounded-md file:border file:border-solid file:border-line file:bg-panel file:px-2.5 file:py-1"
              accept="audio/*"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) selectAudio(file, file.name);
              }}
            />
          </label>
        </div>
        {audio && <audio className="mt-4 w-full" controls src={audio.url} />}
      </section>

      <section className={panel}>
        <h2 className={heading}>2. 逐字稿</h2>
        <div className={row}>
          <select
            className={button}
            aria-label="語音模型"
            value={asrModel}
            disabled={busy}
            onChange={(e) => setAsrModel(e.target.value as AsrModel)}
          >
            <option value="whisper-large-v3-turbo">
              Whisper large-v3-turbo（較準，約 565 MB）
            </option>
            <option value="whisper-base">Whisper base（較快，約 145 MB）</option>
          </select>
          <button className={primaryButton} onClick={transcribe} disabled={busy || !audio}>
            產生逐字稿
          </button>
        </div>
        <textarea
          className="mt-3 block w-full resize-y rounded-md border border-line bg-panel p-3"
          aria-label="逐字稿"
          rows={10}
          value={transcript}
          readOnly={busy}
          placeholder="辨識結果會顯示在這裡，可先修正錯字再產生摘要。"
          onChange={(event) => setTranscript(event.target.value)}
        />
      </section>

      <section className={panel}>
        <h2 className={heading}>3. 摘要</h2>
        <div className={row}>
          <select
            className={button}
            aria-label="語言模型"
            value={llmModel}
            disabled={busy}
            onChange={(e) => setLlmModel(e.target.value as LlmModel)}
          >
            <option value="Qwen3-1.7B-ONNX">Qwen3 1.7B（較準，約 1.4 GB）</option>
            <option value="Qwen3-0.6B-ONNX">Qwen3 0.6B（較快，約 570 MB）</option>
          </select>
          <button
            className={primaryButton}
            onClick={summarize}
            disabled={busy || !transcript.trim()}
          >
            產生摘要
          </button>
          <button className={button} onClick={exportMarkdown} disabled={busy || !summary}>
            匯出 Markdown
          </button>
        </div>
        <div className="mt-3 wrap-anywhere whitespace-pre-wrap">
          {summary || <span className="text-muted">摘要、重點與待辦事項會顯示在這裡。</span>}
        </div>
      </section>

      <footer className="mt-4 space-y-1" aria-live="polite">
        {error && <p className="wrap-anywhere text-danger">{error}</p>}
        {status && <p>{status}</p>}
        {job && download && percent < 100 && (
          <>
            <progress className="w-full accent-accent" max={100} value={percent} />
            <p className="text-muted">
              {megabytes(download.loaded)}／{megabytes(download.total)} MB
            </p>
          </>
        )}
      </footer>
    </main>
  );
}
