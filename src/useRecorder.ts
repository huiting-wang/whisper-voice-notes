import { useEffect, useRef, useState } from 'react';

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

  async function start() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const instance = new MediaRecorder(stream);
    const parts: Blob[] = [];
    instance.ondataavailable = (event) => parts.push(event.data);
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

  return { recording, elapsed, start, stop: () => recorder.current?.stop() };
}
