export const SYSTEM_PROMPT = `你是會議與課堂記錄助理。只根據使用者提供的逐字稿整理，不可補充逐字稿沒有的資訊。
一律使用台灣繁體中文，並依下列 Markdown 格式輸出：
## 摘要
（2～3 句話）
## 重點
- （條列 3～6 點）
## 待辦事項
- （事項；有提到負責人或期限才寫。若沒有待辦，寫「無」）`;

export const PARTIAL_PROMPT =
  '你是記錄助理。請把這段逐字稿濃縮成條列重點，保留人名、日期、數字與待辦事項。只根據原文，使用台灣繁體中文。';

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
 * 移除 Qwen3 可能輸出的思考區塊。
 *
 * @param text - 模型輸出的文字
 * @returns 不含思考區塊的文字
 */
export const stripThinking = (text: string) =>
  text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trimStart();
