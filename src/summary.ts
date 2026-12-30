import type { TranscriptLine } from './transcript';
import { formatTime } from './audio';

export const SYSTEM_PROMPT = `你是會議與課堂記錄助理。只根據使用者提供的逐字稿整理，不可補充逐字稿沒有的資訊。
一律使用台灣繁體中文，並依下列 Markdown 格式輸出：
## 摘要
（2～3 句話）
## 重點
- （條列 3～6 點）
## 待辦事項
- （事項；有提到負責人或期限才寫。若沒有待辦，寫「無」）
待辦事項只列講者明確交辦、會後要完成的工作；課程內容、比喻與開場結語都不是待辦。`;

export const RETRY_PROMPT = `${SYSTEM_PROMPT}
務必完整輸出「## 摘要」、「## 重點」、「## 待辦事項」三個標題，標題文字不可更改。`;

export const PARTIAL_PROMPT =
  '你是記錄助理。請把這段逐字稿濃縮成條列重點，保留人名、日期、數字，以及講者明確交辦的工作。只根據原文，使用台灣繁體中文。最後，若講者明確指派了會後要完成的工作，每件工作另外各寫一行，以「待辦：」開頭，盡量沿用原句；負責人與期限有明確提到才寫，不可推測；課程內容、比喻與結語都不算，沒有就不要寫。';

/**
 * 依標點切段，避免超過小型模型能穩定處理的長度。
 *
 * @param text - 要切段的文字
 * @param maxLength - 每段的字數上限
 * @returns 依原順序排列的非空白段落
 */
export function splitText(text: string, maxLength = 2500): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const sentence of text.match(/[^。！？!?\n]+[。！？!?\n]*|[。！？!?\n]+/g) ?? []) {
    // 沒有標點的長句直接按字數切開
    for (let i = 0; i < sentence.length; i += maxLength) {
      const piece = sentence.slice(i, i + maxLength);
      if (current && current.length + piece.length > maxLength) {
        chunks.push(current.trim());
        current = '';
      }
      current += piece;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

/**
 * 移除 Qwen 可能輸出的思考區塊。
 *
 * @param text - 模型輸出的文字
 * @returns 不含思考區塊的文字
 */
export const stripThinking = (text: string) =>
  text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trimStart();

/**
 * 從分段筆記取出待辦，讓後續濃縮不會遺漏。
 *
 * @param notes - 模型輸出的分段筆記
 * @returns 其餘筆記，以及不重複的待辦
 */
export function extractTodos(notes: string) {
  const rest: string[] = [];
  const todos = new Set<string>();
  for (const line of notes.split('\n')) {
    const match = /^[-*•\s]*待辦(?:事項)?\**[：:]\**\s*(.*)$/.exec(line);
    if (!match) rest.push(line);
    else if (match[1] && !/^[（(]?(?:無|沒有)/.test(match[1])) todos.add(match[1].trim());
  }
  return { rest: rest.join('\n').trim(), todos: [...todos] };
}

const HEADINGS = ['摘要', '重點', '待辦事項'] as const;
export const UNVERIFIED = '（逐字稿找不到明確依據，請核對）';

type Sections = Record<(typeof HEADINGS)[number], string[]>;

/**
 * 將模型輸出拆成三個區塊，並清理條列符號、重複項目與多餘的「無」。
 *
 * @param text - 模型輸出的摘要
 * @returns 各區塊的內容；缺少的區塊為空陣列
 */
export function parseSummary(text: string): Sections {
  const sections: Sections = { 摘要: [], 重點: [], 待辦事項: [] };
  let current: keyof Sections | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const title = line.replace(/^[#*\s]+|[*：:\s]+$/g, '');
    const heading = HEADINGS.find((name) => name === title);
    if (heading) {
      current = heading;
      continue;
    }
    const item = line.replace(/^(?:[-*•]|\d+[.、])\s*/, '').trim();
    // 「- **客服**：」這類只有標題的項目沒有內容，略過
    if (/[：:]\**$/.test(item)) continue;
    if (current && item && !sections[current].includes(item)) sections[current].push(item);
  }
  sections.待辦事項 = sections.待辦事項.filter(
    (item) => !/^[（(]?無(?:待辦(?:事項)?)?[）)]?[。.]?$/.test(item),
  );
  return sections;
}

/**
 * 檢查必要內容是否齊全；沒有待辦事項屬於正常情況。
 *
 * @param sections - 解析後的摘要
 * @returns 摘要與重點都有內容時為 `true`
 */
export const isComplete = (sections: Sections) =>
  sections.摘要.length > 0 && sections.重點.length > 0;

/**
 * 取出文字中所有相鄰的兩字組合，忽略標點與空白。
 *
 * @param text - 任意文字
 * @returns 不重複的兩字組合
 */
function bigrams(text: string): Set<string> {
  const chars = [...text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')];
  return new Set(chars.slice(1).map((char, i) => chars[i] + char));
}

/**
 * 將分段時找出的待辦併入摘要，略過內容相近的項目。
 *
 * 直接由程式合併，不交給模型改寫，避免遺漏或讓摘要偏向待辦。
 *
 * @param sections - 解析後的摘要
 * @param todos - 分段時找出的待辦
 * @returns 補齊待辦的摘要
 */
export function mergeTodos(sections: Sections, todos: string[]): Sections {
  const merged = [...sections.待辦事項];
  for (const todo of todos) {
    const grams = bigrams(todo);
    const similar = merged.some((item) => {
      const other = bigrams(item);
      const shared = [...grams].filter((gram) => other.has(gram)).length;
      return shared >= Math.min(grams.size, other.size) * 0.4;
    });
    if (!similar) merged.push(todo);
  }
  return { ...sections, 待辦事項: merged };
}

/**
 * 建立查詢函式，找出與一句話最相符的逐字稿位置。
 *
 * 以兩字組合的重疊程度比對，越少見的組合權重越高；不依賴語言模型，因此不會編造時間。
 *
 * @param lines - 逐字稿各行
 * @returns 查詢函式；回傳起始秒數與 0 到 1 的相符程度
 */
export function createLocator(lines: TranscriptLine[]) {
  const timed = lines.filter((line) => line.start !== null);
  const sets = timed.map((line) => bigrams(line.text));
  // 每個視窗從一行開始，往後合併數行，讓短句也有足夠的上下文
  const windows = timed.map((_, first) => {
    const grams = new Set<string>();
    let length = 0;
    for (let i = first; i < timed.length && length < WINDOW_LENGTH; i++) {
      sets[i].forEach((gram) => grams.add(gram));
      length += timed[i].text.length;
    }
    return grams;
  });
  const frequency = new Map<string, number>();
  for (const grams of windows)
    for (const gram of grams) frequency.set(gram, (frequency.get(gram) ?? 0) + 1);
  /**
   * 計算兩字組合的權重。
   *
   * @param gram - 兩字組合
   * @returns 越少見越大的權重
   */
  const weight = (gram: string) => Math.log(1 + windows.length / (frequency.get(gram) ?? 0.5));

  return (sentence: string) => {
    const query = [...bigrams(sentence)];
    const total = query.reduce((sum, gram) => sum + weight(gram), 0);
    const scores = windows.map((grams, i) =>
      // 視窗第一行沒有相符內容時略過，讓時間落在真正相關的句子
      query.some((gram) => sets[i].has(gram))
        ? query.reduce((sum, gram) => sum + (grams.has(gram) ? weight(gram) : 0), 0)
        : 0,
    );
    const best = Math.max(0, ...scores);
    const first = scores.indexOf(best);
    // 起點往後移仍保有大部分相符內容時，代表前面幾行只是湊巧，改用較後面的起點
    let chosen = first;
    for (let i = first + 1, length = 0; i < timed.length; i++) {
      length += timed[i - 1].text.length;
      if (length >= WINDOW_LENGTH) break;
      if (scores[i] >= best * 0.8) chosen = i;
    }
    const start = timed[chosen]?.start ?? null;
    return { start, score: total > 0 ? best / total : 0 };
  };
}
const WINDOW_LENGTH = 80;
// 以第十二章實測：真實重點最低 0.14，虛構句子最高 0.11
const MIN_MATCH = 0.12;

/**
 * 將摘要排成固定格式，並為重點與待辦附上逐字稿時間。
 *
 * @param sections - 解析後的摘要
 * @param lines - 逐字稿各行；沒有時間戳記時不附時間，也不標示警告
 * @returns Markdown 格式的摘要
 */
export function formatSummary(sections: Sections, lines: TranscriptLine[]): string {
  const locate = lines.some((line) => line.start !== null) ? createLocator(lines) : null;
  /**
   * 在項目後面附上時間；找不到依據時提醒核對。
   *
   * @param item - 重點或待辦
   * @returns 一行 Markdown 條列
   */
  const cite = (item: string) => {
    if (!locate) return `- ${item}`;
    const { start, score } = locate(item);
    return `- ${item}${start === null || score < MIN_MATCH ? UNVERIFIED : ` [${formatTime(start)}]`}`;
  };
  return [
    `## 摘要\n${sections.摘要.join('\n')}`,
    `## 重點\n${sections.重點.map(cite).join('\n')}`,
    `## 待辦事項\n${sections.待辦事項.map(cite).join('\n') || '無'}`,
  ].join('\n\n');
}
