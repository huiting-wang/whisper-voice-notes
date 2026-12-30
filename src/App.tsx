import { useEffect, useRef, useState } from 'react';
import { ACCEPTED_EXTENSIONS, decodeAudio, formatTime } from './audio';
import { applyGlossary, withoutSpeakerNames, type Correction } from './glossary';
import { detectDevice, recommendModels } from './recommend';
import { formatTranscript } from './transcript';
import type { AsrModel, LlmModel, SpeakerCount, WorkerRequest, WorkerResponse } from './types';
import { useRecorder } from './useRecorder';
import { useWakeLock } from './useWakeLock';

// 裝置偵測完成前的預設值；手機與平板的分頁記憶體有限，先用較小的模型
const isTouchDevice = matchMedia('(pointer: coarse)').matches;

const GLOSSARY_KEY = 'glossary';
const SPEAKER_OPTIONS: SpeakerCount[] = ['off', 'auto', 2, 3, 4];

type Job = 'transcribe' | 'summarize' | null;

const panel = 'raised-panel flex min-h-0 min-w-0 flex-col gap-4 rounded-2xl p-5';
const heading = 'flex items-baseline gap-2.5 text-xl font-bold';
const numeral = 'text-3xl font-extrabold text-cobalt tabular-nums';
const focusRing =
  'outline-offset-3 outline-cobalt focus-visible:outline-3 has-focus-visible:outline-3';
const key = `${focusRing} min-h-11 rounded-xl px-4 py-2 text-center font-semibold transition enabled:cursor-pointer enabled:hover:brightness-105 enabled:active:translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-50`;
const button = `${key} key-neutral`;
const primaryButton = `${key} key-primary text-white`;
const select = `${focusRing} key-neutral min-h-11 w-full min-w-0 rounded-xl px-3 py-2 text-ellipsis enabled:cursor-pointer disabled:opacity-50`;
const well = 'sunken-well min-h-64 w-full flex-1 rounded-xl p-4 leading-relaxed';

/**
 * 應用程式主畫面，串接音訊選擇、逐字稿與摘要三個步驟。
 *
 * @returns 主畫面元素
 */
export function App() {
  const worker = useRef<Worker | null>(null);
  const jobRef = useRef<Job>(null);
  const [job, setJobState] = useState<Job>(null);
  const [audio, setAudio] = useState<{ blob: Blob; url: string; name: string } | null>(null);
  const [asrModel, setAsrModel] = useState<AsrModel>(
    isTouchDevice ? 'whisper-base' : 'whisper-large-v3-turbo',
  );
  const [llmModel, setLlmModel] = useState<LlmModel>(
    isTouchDevice ? 'Qwen3-0.6B-ONNX' : 'Qwen3.5-2B-ONNX-OPT',
  );
  const [transcript, setTranscript] = useState('');
  const [summary, setSummary] = useState('');
  const [status, setStatus] = useState('');
  const [speakers, setSpeakers] = useState<SpeakerCount>('off');
  const [glossary, setGlossary] = useState(() => localStorage.getItem(GLOSSARY_KEY) ?? '');
  const glossaryRef = useRef(glossary);
  const [corrected, setCorrected] = useState<{ before: string; list: Correction[] } | null>(null);
  const [advice, setAdvice] = useState('');
  const modelTouched = useRef(false);
  const player = useRef<HTMLAudioElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [download, setDownload] = useState<{ loaded: number; total: number } | null>(null);
  const [error, setError] = useState('');

  /**
   * 更新目前執行中的工作。
   *
   * 同步寫入 ref，讓 Worker 的訊息處理函式能讀到最新值。
   *
   * @param next - 新的工作類型；`null` 表示閒置
   */
  const setJob = (next: Job) => {
    jobRef.current = next;
    setJobState(next);
  };

  /**
   * 以詞彙表校正逐字稿，並保留校正前的內容供還原。
   *
   * @param text - 校正前的逐字稿
   * @param source - 詞彙表內容
   */
  const correct = (text: string, source: string) => {
    const result = applyGlossary(text, source);
    setTranscript(result.text);
    setCorrected(result.corrections.length > 0 ? { before: text, list: result.corrections } : null);
  };

  useEffect(() => {
    let cancelled = false;
    void detectDevice().then((device) => {
      // 使用者已自行選擇時不覆蓋
      if (cancelled || modelTouched.current) return;
      const { asr, llm, reason } = recommendModels(device);
      setAsrModel(asr);
      setLlmModel(llm);
      setAdvice(reason);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const instance = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    /**
     * 結束目前工作並清除下載進度。
     *
     * @param message - 要顯示的狀態訊息
     */
    const finish = (message: string) => {
      setStatus(message);
      setDownload(null);
      setProgress(null);
      setJob(null);
    };
    /**
     * 依 Worker 回傳的訊息類型更新畫面。
     *
     * @param event - Worker 傳來的訊息事件
     */
    instance.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      switch (data.type) {
        case 'status':
          setStatus(data.message);
          setDownload(null);
          setProgress(null);
          break;
        case 'progress':
          setProgress(data.ratio * 100);
          break;
        case 'download':
          setDownload({ loaded: data.loaded, total: data.total });
          break;
        case 'partial':
          (jobRef.current === 'transcribe' ? setTranscript : setSummary)(data.text);
          break;
        case 'transcribed':
          correct(formatTranscript(data.segments), withoutSpeakerNames(glossaryRef.current));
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
    /**
     * 顯示 Worker 載入或執行時未攔截的錯誤。
     *
     * @param event - Worker 錯誤事件
     */
    instance.onerror = (event) => {
      setError(event.message || 'Worker 載入失敗');
      finish('');
    };
    worker.current = instance;
    return () => instance.terminate();
  }, []);

  /**
   * 切換音訊來源，並清除前一次的結果。
   *
   * @param blob - 音訊內容
   * @param name - 顯示與匯出時使用的名稱
   */
  function selectAudio(blob: Blob, name: string) {
    if (audio) URL.revokeObjectURL(audio.url);
    setAudio({ blob, name, url: URL.createObjectURL(blob) });
    setTranscript('');
    setCorrected(null);
    setSummary('');
    setStatus('');
    setError('');
  }

  const recorder = useRecorder((blob) => selectAudio(blob, '現場錄音'));

  /**
   * 將工作傳給 Worker。
   *
   * @param request - 工作內容
   * @param transfer - 要轉移所有權的物件，可避免複製大型資料
   */
  const send = (request: WorkerRequest, transfer: Transferable[] = []) => {
    worker.current?.postMessage(request, transfer);
  };

  /** 開始錄音；無法使用麥克風時顯示錯誤。 */
  async function startRecording() {
    setError('');
    try {
      await recorder.start();
    } catch {
      setError('無法使用麥克風，請確認瀏覽器權限。');
    }
  }

  /** 解碼目前的音訊，並交由 Worker 產生逐字稿。 */
  async function transcribe() {
    if (!audio) return;
    setError('');
    setSummary('');
    setTranscript('');
    setCorrected(null);
    setJob('transcribe');
    setStatus('音訊解碼中');
    try {
      const samples = await decodeAudio(audio.blob);
      send({ type: 'transcribe', audio: samples, model: asrModel, speakers }, [
        samples.buffer as ArrayBuffer,
      ]);
    } catch {
      setError('無法解碼這個檔案，請先轉成 MP3、M4A 或 WAV。');
      setStatus('');
      setJob(null);
    }
  }

  /** 將逐字稿交由 Worker 產生摘要。 */
  function summarize() {
    setError('');
    setSummary('');
    setJob('summarize');
    send({ type: 'summarize', transcript, model: llmModel });
  }

  /**
   * 儲存詞彙表，下次開啟時沿用。
   *
   * @param value - 詞彙表內容
   */
  function updateGlossary(value: string) {
    glossaryRef.current = value;
    setGlossary(value);
    localStorage.setItem(GLOSSARY_KEY, value);
  }

  /**
   * 從指定時間播放音訊，方便核對原文。
   *
   * @param time - `分:秒` 格式的時間
   */
  function playFrom(time: string) {
    if (!player.current) return;
    const [minutes, seconds] = time.split(':').map(Number);
    player.current.currentTime = minutes * 60 + seconds;
    void player.current.play();
  }

  /** 將摘要與逐字稿下載成 Markdown 檔。 */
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
  useWakeLock(busy);
  const downloadPercent = download?.total ? (download.loaded / download.total) * 100 : 0;
  /**
   * 將位元組換算成 MB。
   *
   * @param bytes - 位元組數
   * @returns 四捨五入後的 MB 數
   */
  const megabytes = (bytes: number) => Math.round(bytes / 1e6);

  const downloading = job !== null && download !== null && downloadPercent < 100;
  const measured = downloading || (job !== null && progress !== null);
  const percent = downloading ? downloadPercent : (progress ?? 0);
  // 閒置時仍有狀態訊息，代表上一個工作已完成
  const completed = !busy && !error && status !== '';
  const statusText = recorder.recording
    ? `錄音中 ${formatTime(recorder.elapsed)}`
    : status || (job ? '準備中' : '就緒，請先錄音或選擇音訊檔');

  return (
    <div className="flex min-h-dvh flex-col lg:h-[max(100dvh,42rem)]">
      <div className="sticky top-0 z-10 px-4 py-3 raised-panel sm:px-6">
        <div className="mx-auto max-w-[1600px]">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <p className="min-w-0 font-semibold wrap-anywhere" role="status">
              {error ? <span className="text-danger">{error}</span> : statusText}
            </p>
            {measured && (
              <p className="text-sm text-muted tabular-nums">
                {Math.floor(percent)}%
                {downloading && `，${megabytes(download.loaded)}／${megabytes(download.total)} MB`}
              </p>
            )}
          </div>
          <div
            className="mt-2 h-3 overflow-hidden rounded-full sunken-well"
            role="progressbar"
            aria-label="處理進度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={measured ? Math.floor(percent) : job ? undefined : completed ? 100 : 0}
          >
            {measured || completed ? (
              <div
                className="h-full rounded-full progress-fill"
                style={{ width: `${completed ? 100 : percent}%` }}
              />
            ) : (
              job && (
                <div className="h-full w-1/3 animate-slide rounded-full progress-fill motion-reduce:w-full motion-reduce:animate-none" />
              )
            )}
          </div>
        </div>
      </div>

      <main className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col gap-5 px-4 pt-6 pb-8 sm:px-6">
        <header className="text-white">
          <h1 className="text-2xl font-extrabold sm:text-3xl">錄音轉逐字稿與摘要</h1>
          <p className="mt-1">
            Whisper 辨識語音，Qwen3.5 整理重點。模型在瀏覽器內執行，錄音與文字不會上傳。
          </p>
          {advice && <p className="mt-1 text-sm">模型建議：{advice}。</p>}
        </header>

        <div className="grid min-h-0 flex-1 gap-5 md:grid-cols-2 md:grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,3fr)_minmax(0,4fr)_minmax(0,4fr)] lg:grid-rows-[minmax(0,1fr)]">
          <section className={`${panel} md:col-span-2 lg:col-span-1 lg:overflow-y-auto`}>
            <h2 className={heading}>
              <span className={numeral}>1</span>音訊
            </h2>
            <div className="flex flex-1 flex-col items-center justify-center gap-7 py-4">
              <button
                className={`${focusRing} size-32 rounded-full text-lg font-bold text-white record-dome transition enabled:cursor-pointer enabled:hover:brightness-110 enabled:active:scale-97 disabled:cursor-not-allowed disabled:opacity-50`}
                onClick={recorder.recording ? recorder.stop : startRecording}
                disabled={job !== null}
              >
                {recorder.recording ? '停止錄音' : '開始錄音'}
              </button>
              <label
                className={`${button} ${busy ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:brightness-105'}`}
              >
                選擇音訊檔
                <input
                  type="file"
                  className="sr-only"
                  accept={ACCEPTED_EXTENSIONS.join(',')}
                  aria-describedby="accepted-formats"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) selectAudio(file, file.name);
                  }}
                />
              </label>
              <p
                id="accepted-formats"
                className="-mt-3 text-center text-sm text-balance text-muted"
              >
                音訊：MP3、M4A、WAV、AAC、FLAC、OGG、OPUS
                <br />
                錄影（只取聲音）：MP4、MOV、WebM
              </p>
            </div>
            {audio && (
              <div>
                <p className="mb-2 text-sm wrap-anywhere text-muted">{audio.name}</p>
                <audio ref={player} className="w-full" controls src={audio.url} />
              </div>
            )}
          </section>

          <section className={`${panel} lg:overflow-y-auto`}>
            <h2 className={heading}>
              <span className={numeral}>2</span>逐字稿
            </h2>
            <select
              className={select}
              aria-label="語音模型"
              value={asrModel}
              disabled={busy}
              onChange={(e) => {
                modelTouched.current = true;
                setAsrModel(e.target.value as AsrModel);
              }}
            >
              <option value="whisper-large-v3-turbo">
                Whisper large-v3-turbo（較準，約 565 MB）
              </option>
              <option value="whisper-base">Whisper base（較快，約 145 MB）</option>
            </select>
            <select
              className={select}
              aria-label="說話者人數"
              value={speakers}
              disabled={busy}
              onChange={(e) =>
                setSpeakers(
                  SPEAKER_OPTIONS.find((option) => String(option) === e.target.value) ?? 'off',
                )
              }
            >
              <option value="off">不分辨說話者</option>
              <option value="auto">分辨說話者：自動判斷人數</option>
              <option value="2">分辨說話者：2 人</option>
              <option value="3">分辨說話者：3 人</option>
              <option value="4">分辨說話者：4 人</option>
            </select>
            <details>
              <summary className={`${focusRing} cursor-pointer rounded font-semibold`}>
                詞彙表（校正專有名詞）
              </summary>
              <textarea
                className={`${focusRing} mt-2 h-24 w-full resize-y rounded-xl p-3 sunken-well placeholder:text-muted`}
                aria-label="詞彙表"
                aria-describedby="glossary-help"
                value={glossary}
                readOnly={busy}
                placeholder={'折現值、必要報酬率\n說話者 1=小林'}
                onChange={(event) => updateGlossary(event.target.value)}
              />
              <p id="glossary-help" className="text-sm text-muted">
                以頓號或換行分隔，讀音相同的錯字會自動改正；讀音不同時用「錯字=正確」。說話者名稱只在按下「套用」時替換。內容只存在這台裝置。
              </p>
              <button
                className={`${button} mt-2 w-full`}
                onClick={() => correct(transcript, glossary)}
                disabled={busy || !transcript.trim() || !glossary.trim()}
              >
                套用到目前的逐字稿
              </button>
            </details>
            <button className={primaryButton} onClick={transcribe} disabled={busy || !audio}>
              產生逐字稿
            </button>
            {corrected && (
              <div className="flex items-start gap-3 text-sm">
                <p className="max-h-20 min-w-0 flex-1 overflow-y-auto wrap-anywhere">
                  已校正：
                  {corrected.list.map((c) => `${c.from}→${c.to}（${c.count}）`).join('、')}
                </p>
                <button
                  className={`${button} shrink-0`}
                  disabled={busy}
                  onClick={() => {
                    setTranscript(corrected.before);
                    setCorrected(null);
                  }}
                >
                  還原
                </button>
              </div>
            )}
            <textarea
              className={`${well} ${focusRing} resize-none placeholder:text-muted`}
              aria-label="逐字稿"
              value={transcript}
              readOnly={busy}
              placeholder="辨識結果會顯示在這裡，可先修正錯字再產生摘要。"
              onChange={(event) => {
                setTranscript(event.target.value);
                // 手動修改後不再提供還原，以免蓋掉修改內容
                setCorrected(null);
              }}
            />
          </section>

          <section className={panel}>
            <h2 className={heading}>
              <span className={numeral}>3</span>摘要
            </h2>
            <select
              className={select}
              aria-label="語言模型"
              value={llmModel}
              disabled={busy}
              onChange={(e) => {
                modelTouched.current = true;
                setLlmModel(e.target.value as LlmModel);
              }}
            >
              <option value="Qwen3.5-2B-ONNX-OPT">Qwen3.5 2B（較準，約 1.4 GB）</option>
              <option value="Qwen3-0.6B-ONNX">Qwen3 0.6B（較快，約 570 MB）</option>
            </select>
            <div className="flex flex-wrap gap-3">
              <button
                className={`${primaryButton} flex-1 whitespace-nowrap`}
                onClick={summarize}
                disabled={busy || !transcript.trim()}
              >
                產生摘要
              </button>
              <button
                className={`${button} flex-1 whitespace-nowrap`}
                onClick={exportMarkdown}
                disabled={busy || !summary}
              >
                匯出 Markdown
              </button>
            </div>
            <div
              className={`${well} ${focusRing} overflow-y-auto wrap-anywhere whitespace-pre-wrap`}
              role="region"
              aria-label="摘要內容"
              tabIndex={0}
            >
              {summary.split(/(\[\d+:\d{2}\])/).map((part, i) =>
                i % 2 === 1 ? (
                  <button
                    key={i}
                    className={`${focusRing} cursor-pointer rounded px-1 font-semibold text-cobalt tabular-nums underline`}
                    aria-label={`從 ${part.slice(1, -1)} 播放`}
                    onClick={() => playFrom(part.slice(1, -1))}
                  >
                    {part.slice(1, -1)}
                  </button>
                ) : (
                  part
                ),
              )}
              {!summary && <span className="text-muted">摘要、重點與待辦事項會顯示在這裡。</span>}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
