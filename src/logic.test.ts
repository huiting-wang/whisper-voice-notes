import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE, splitAtSilence } from './audio';
import { assignSpeakers, clusterVoices } from './diarization';
import { applyGlossary } from './glossary';
import { recommendModels, type DeviceInfo } from './recommend';
import {
  createLocator,
  extractTodos,
  formatSummary,
  mergeTodos,
  parseSummary,
  UNVERIFIED,
} from './summary';
import {
  isHallucination,
  formatTranscript,
  normalizePunctuation,
  parseTranscript,
  toPlainText,
} from './transcript';

describe('splitAtSilence', () => {
  it('在靜音處切開，且涵蓋完整音訊', () => {
    const audio = new Float32Array(70 * SAMPLE_RATE).fill(0.5);
    audio.fill(0, 24 * SAMPLE_RATE, 25 * SAMPLE_RATE);
    const ranges = splitAtSilence(audio);
    expect(ranges[0].end / SAMPLE_RATE).toBeGreaterThan(24);
    expect(ranges[0].end / SAMPLE_RATE).toBeLessThan(25);
    expect(ranges.at(-1)?.end).toBe(audio.length);
    ranges.forEach(({ start, end }, i) => {
      expect(end - start).toBeLessThanOrEqual(29 * SAMPLE_RATE);
      expect(start).toBe(i === 0 ? 0 : ranges[i - 1].end);
    });
  });
});

describe('逐字稿', () => {
  it('格式化後可還原時間與說話者', () => {
    const text = formatTranscript([
      { start: 3725, end: 3730, text: '時間：三點', speaker: 2 },
      { start: 3730, end: 3732, text: '好', speaker: 2 },
    ]);
    const lines = parseTranscript(text);
    expect(lines[0]).toEqual({ start: 3725, speaker: '說話者 2', text: '時間：三點' });
    expect(toPlainText(lines)).toBe('說話者 2：時間：三點\n好');
  });
  it.each([
    ['中文字幕 李宗盛', 25, true],
    ['一路'.repeat(100), 24, true],
    ['啦啦', 20, true],
    ['謝謝 謝謝 謝謝', 2, false],
    ['我們來看字幕要怎麼加到影片裡面，第一步是先開啟檔案', 6, false],
    ['好', 1, false],
  ])('判斷「%s」是否為幻覺', (text, seconds, expected) => {
    expect(isHallucination(text, seconds)).toBe(expected);
  });
  it('只轉換中文後的半形標點', () => {
    expect(normalizePunctuation('你好,報酬 1,000 元,對嗎?')).toBe('你好，報酬 1,000 元，對嗎？');
  });
});

describe('applyGlossary', () => {
  it.each([
    ['折限值', '折現值', '折現值'],
    ['本益筆', '本益比', '本益比'],
    ['盈餘陳述', '盈餘乘數', '盈餘乘數'],
    ['固定的股力', '股利', '固定的股利'],
    ['風險一籌', '風險溢酬', '風險溢酬'],
    ['催泥模式', '催泥=崔納', '崔納模式'],
  ])('%s 以 %s 校正', (text, glossary, expected) => {
    expect(applyGlossary(text, glossary).text).toBe(expected);
  });
  it('不誤改聲調不同的兩字詞，也不跨行比對', () => {
    expect(applyGlossary('時間限制\n折\n現值', '現值、折現值').corrections).toEqual([]);
  });
  it('可為說話者命名', () => {
    expect(applyGlossary('[00:01] 說話者 1：好', '說話者 1=小林').text).toBe('[00:01] 小林：好');
  });
});

describe('摘要', () => {
  const lines = parseTranscript(
    '[00:10] 改版進度完成百分之七十\n[01:20] 請小林在下週三之前把按鈕放大\n[02:30] 下次會議改到週五',
  );
  it('移除多餘的「無」並附上時間', () => {
    const text = formatSummary(
      parseSummary(
        '## 摘要\n會議。\n## 重點\n- 進度百分之七十\n## 待辦事項\n- 小林下週三之前放大按鈕\n- 無',
      ),
      lines,
    );
    expect(text).toContain('進度百分之七十 [00:10]');
    expect(text).toContain('放大按鈕 [01:20]');
    expect(text).not.toContain('- 無');
  });
  it('分段筆記的待辦獨立保留，略過只有標題的項目', () => {
    const note = extractTodos('- 進度 70%\n- **待辦**：小林放大按鈕\n待辦：無');
    expect(note).toEqual({ rest: '- 進度 70%', todos: ['小林放大按鈕'] });
    const todos = parseSummary('## 待辦事項\n- **客服**：\n  - 整理清單').待辦事項;
    expect(todos).toEqual(['整理清單']);
  });
  it('合併分段待辦時略過相近項目', () => {
    const sections = parseSummary('## 待辦事項\n- **小林**：於下週三前將按鈕放大並重新測試');
    const merged = mergeTodos(sections, [
      '請小林在下週三之前把按鈕放大並且重新測試',
      '客服組在下週一之前把意見整理成清單',
    ]);
    expect(merged.待辦事項).toHaveLength(2);
    expect(merged.待辦事項[1]).toContain('客服組');
  });
  it('時間落在相關句子，而不是同一範圍內較早的句子', () => {
    const meeting = parseTranscript(
      [
        '[00:21] 不容易點到，請小林在下週三之前把按鈕放大，並且重新測試',
        '[00:28] 第三件事，新版網站預計在1月15號上線',
        '[00:39] 最後，下次會議改到下週五早上10點，地點一樣在三樓會議室',
      ].join('\n'),
    );
    const cite = createLocator(meeting);
    expect(cite('下次會議：時間改為下週五早上 10 點，地點維持在三樓會議室').start).toBe(39);
    expect(cite('新版網站預計於 1 月 15 日上線').start).toBe(28);
  });
  it('標示逐字稿沒有的內容，沒有待辦時寫「無」', () => {
    const text = formatSummary(
      parseSummary('**摘要**\n會議。\n### 重點：\n1. 董事長宣布裁員'),
      lines,
    );
    expect(text).toContain(UNVERIFIED);
    expect(text.endsWith('## 待辦事項\n無')).toBe(true);
  });
});

describe('說話者', () => {
  const voices = [
    { window: 0, embedding: [1, 0] },
    { window: 0, embedding: [0, 1] },
    { window: 1, embedding: [0.1, 0.995] },
    { window: 2, embedding: [0.995, 0.1] },
  ];
  it.each(['auto', 2] as const)('人數為 %s 時正確分群', (count) => {
    const labels = clusterVoices(voices, count);
    expect(labels[0]).toBe(labels[3]);
    expect(labels[1]).toBe(labels[2]);
    expect(labels[0]).not.toBe(labels[1]);
  });
  it('依重疊時間指派，並按出場順序編號', () => {
    const result = assignSpeakers(
      [
        { start: 0, end: 4, text: 'a' },
        { start: 4, end: 8, text: 'b' },
      ],
      [
        { start: 0, end: 4.5, speaker: 7 },
        { start: 4.5, end: 8, speaker: 3 },
      ],
    );
    expect(result.map((segment) => segment.speaker)).toEqual([1, 2]);
  });
});

describe('recommendModels', () => {
  const device: DeviceInfo = {
    touch: false,
    gpu: true,
    memory: 8,
    downlink: 10,
    saveData: false,
    cached: [],
  };
  it('依硬體、網路與快取選擇', () => {
    expect(recommendModels(device).asr).toBe('whisper-large-v3-turbo');
    expect(recommendModels({ ...device, memory: undefined, downlink: undefined }).asr).toBe(
      'whisper-large-v3-turbo',
    );
    expect(recommendModels({ ...device, memory: 4 }).asr).toBe('whisper-base');
    expect(recommendModels({ ...device, gpu: false }).llm).toBe('Qwen3-0.6B-ONNX');
    const slow = { ...device, downlink: 1 };
    expect(recommendModels(slow).asr).toBe('whisper-base');
    const cached = [
      'https://huggingface.co/onnx-community/whisper-large-v3-turbo/resolve/main/onnx/a.onnx',
    ];
    expect(recommendModels({ ...slow, cached }).asr).toBe('whisper-large-v3-turbo');
  });
});
