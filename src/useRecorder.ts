import { useEffect, useRef, useState } from 'react';

/**
 * 管理麥克風錄音的 React Hook。
 *
 * @param onComplete - 錄音結束時呼叫，參數為錄音內容
 * @returns 錄音狀態、已錄秒數，以及開始與停止函式
 */
export function useRecorder(onComplete: (blob: Blob) => void) {
  const recorder = useRef<MediaRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - started) / 1000), 250);
    return () => clearInterval(timer);
  }, [recording]);

  useEffect(() => () => recorder.current?.stream.getTracks().forEach((track) => track.stop()), []);

  /**
   * 要求麥克風權限並開始錄音。
   *
   * @throws 使用者拒絕授權或找不到麥克風時拋出 `DOMException`
   */
  async function start() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const instance = new MediaRecorder(stream);
    const parts: Blob[] = [];
    /**
     * 收集錄音片段。
     *
     * @param event - 包含音訊片段的事件
     */
    instance.ondataavailable = (event) => {
      parts.push(event.data);
    };
    /** 釋放麥克風，並回傳完整錄音。 */
    instance.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      setRecording(false);
      onComplete(new Blob(parts, { type: instance.mimeType }));
    };
    recorder.current = instance;
    instance.start();
    setElapsed(0);
    setRecording(true);
  }

  /** 停止錄音；尚未開始時不做任何事。 */
  function stop() {
    recorder.current?.stop();
  }

  return { recording, elapsed, start, stop };
}
