import { useEffect } from 'react';

/**
 * 在指定期間避免螢幕自動鎖定，防止手機中斷錄音或模型運算。
 *
 * 切換到其他分頁時瀏覽器會自動解除，回到頁面後重新取得。
 *
 * @param active - 是否需要保持螢幕開啟
 */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let ended = false;
    /** 取得螢幕鎖定；省電模式等情況會被拒絕，此時維持系統預設行為。 */
    const acquire = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (ended) await next.release();
        else lock = next;
      } catch {
        lock = null;
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      ended = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release();
    };
  }, [active]);
}
