import type { AsrModel, LlmModel } from './types';

export type DeviceInfo = {
  touch: boolean;
  /** 是否有可用的 WebGPU。 */
  gpu: boolean;
  /** 記憶體 GB 數；瀏覽器不提供時為 `undefined`。 */
  memory?: number;
  /** 估計下載速度 Mbps；瀏覽器不提供時為 `undefined`。 */
  downlink?: number;
  saveData: boolean;
  /** 已快取的模型檔案網址。 */
  cached: string[];
};

export type Recommendation = { asr: AsrModel; llm: LlmModel; reason: string };

const LARGE = { asr: 'whisper-large-v3-turbo', llm: 'Qwen3.5-2B-ONNX-OPT' } as const;
const SMALL = { asr: 'whisper-base', llm: 'Qwen3-0.6B-ONNX' } as const;
const SLOW_MBPS = 5;

/**
 * 依裝置與網路條件建議模型。
 *
 * 硬體不足時一律建議較小的模型；網路較慢時，已下載過的大模型仍可使用。
 *
 * @param device - 裝置資訊
 * @returns 建議的模型與原因
 */
export function recommendModels(device: DeviceInfo): Recommendation {
  if (!device.gpu) return { ...SMALL, reason: '沒有可用的 WebGPU，建議較小的模型' };
  if (device.touch) return { ...SMALL, reason: '手機與平板記憶體有限，建議較小的模型' };
  if (device.memory !== undefined && device.memory < 8)
    return { ...SMALL, reason: `記憶體約 ${device.memory} GB，建議較小的模型` };

  const slow = device.downlink !== undefined && device.downlink < SLOW_MBPS;
  if (!device.saveData && !slow) return { ...LARGE, reason: '硬體與網路條件足夠，建議較準的模型' };
  /**
   * 檢查模型是否下載過。
   *
   * @param model - 模型名稱
   * @returns 快取中有權重檔時為 `true`
   */
  const has = (model: string) =>
    device.cached.some((url) => url.includes(`/${model}/`) && url.includes('.onnx'));
  return {
    asr: has(LARGE.asr) ? LARGE.asr : SMALL.asr,
    llm: has(LARGE.llm) ? LARGE.llm : SMALL.llm,
    reason: `${device.saveData ? '已開啟省流量模式' : '網路較慢'}，未下載過的模型建議選較小的`,
  };
}

/**
 * 讀取瀏覽器提供的裝置與網路資訊。
 *
 * @returns 裝置資訊
 */
export async function detectDevice(): Promise<DeviceInfo> {
  const source = navigator as Navigator & {
    gpu?: { requestAdapter(): Promise<unknown> };
    deviceMemory?: number;
    connection?: { downlink?: number; saveData?: boolean };
  };
  const adapter = await source.gpu?.requestAdapter().catch(() => null);
  const cached = await caches
    .open('transformers-cache')
    .then((cache) => cache.keys())
    .catch(() => []);
  return {
    touch: matchMedia('(pointer: coarse)').matches,
    gpu: Boolean(adapter),
    memory: source.deviceMemory,
    downlink: source.connection?.downlink,
    saveData: source.connection?.saveData ?? false,
    cached: cached.map((request) => request.url),
  };
}
