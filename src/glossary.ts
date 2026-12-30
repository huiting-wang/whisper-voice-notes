import { pinyin } from 'pinyin-pro';

export type Correction = { from: string; to: string; count: number };

type Syllable = { exact: string; fuzzy: string };

/**
 * 取得每個字的讀音；非中文字以原字表示。
 *
 * @param text - 要標音的文字
 * @returns 與字元一一對應的讀音，包含精確讀音與忽略聲調的模糊音
 */
function toSyllables(text: string): Syllable[] {
  return pinyin(text, { type: 'all', toneSandhi: false }).map((item) => {
    if (!item.isZh) return { exact: item.origin, fuzzy: item.origin };
    const plain = item.pinyin
      .normalize('NFD')
      .replace(/[\u0300\u0301\u0304\u030C]/g, '')
      .normalize('NFC');
    return {
      exact: item.pinyin,
      // 台灣口音常混淆的捲舌音與前後鼻音視為相同
      fuzzy: plain.replace(/^([zcs])h/, '$1').replace(/([ei])ng$/, '$1n'),
    };
  });
}

/**
 * 解析詞彙表。每行或以頓號、逗號分隔一個詞，也可用「錯字=正確」指定替換。
 *
 * @param source - 使用者輸入的詞彙表
 * @returns 正確詞彙，以及指定替換的對照
 */
export function parseGlossary(source: string) {
  const terms = new Set<string>();
  const aliases = new Map<string, string>();
  for (const entry of source.split(/[\n、，,]/)) {
    const [left, right] = entry.split(/[=＝]/).map((part) => part.trim());
    if (left && right) aliases.set(left, right);
    else if (left && right === undefined) terms.add(left);
  }
  return { terms: [...terms], aliases };
}

/**
 * 移除說話者命名；編號每段錄音都不同，不能自動沿用到新的逐字稿。
 *
 * @param source - 使用者輸入的詞彙表
 * @returns 不含「說話者 N=名稱」的詞彙表
 */
export const withoutSpeakerNames = (source: string) =>
  source.replace(/說話者 \d+\s*[=＝][^\n、，,]*/g, '');

/**
 * 依詞彙表校正同音錯字。
 *
 * 兩個字的詞容易誤判（例如「限制」與「現值」），因此必須連聲調都相同；
 * 三個字以上則忽略聲調，並容許捲舌音與前後鼻音混淆。
 *
 * @param text - 逐字稿
 * @param source - 使用者輸入的詞彙表
 * @returns 校正後的文字與替換紀錄
 */
export function applyGlossary(text: string, source: string) {
  const { terms, aliases } = parseGlossary(source);
  const counts = new Map<string, Correction>();
  /**
   * 累計一筆替換。
   *
   * @param from - 原文
   * @param to - 替換後的文字
   */
  const record = (from: string, to: string) => {
    const id = `${from}=${to}`;
    const entry = counts.get(id) ?? { from, to, count: 0 };
    entry.count += 1;
    counts.set(id, entry);
  };

  // 長詞優先，避免先被較短的詞改掉一部分
  const byLength = [...aliases].sort(([a], [b]) => b.length - a.length);
  let aliased = text;
  for (const [from, to] of byLength) {
    aliased = aliased.replaceAll(from, () => {
      record(from, to);
      return to;
    });
  }

  const candidates = terms
    .filter((term) => /^\p{Script=Han}{2,}$/u.test(term))
    .sort((a, b) => b.length - a.length)
    .map((term) => ({ term, chars: [...term], syllables: toSyllables(term) }));
  if (candidates.length === 0) return { text: aliased, corrections: [...counts.values()] };

  const corrected = aliased.split('\n').map((line) => {
    const chars = [...line];
    const syllables = toSyllables(line);
    // 標音結果與字元數不一致時無法對齊，保留原文
    if (syllables.length !== chars.length) return line;
    const locked = chars.map(() => false);
    for (const { term, chars: target, syllables: sound } of candidates) {
      const key = target.length === 2 ? 'exact' : 'fuzzy';
      for (let i = 0; i + target.length <= chars.length; i++) {
        const matches = sound.every((s, j) => !locked[i + j] && syllables[i + j][key] === s[key]);
        if (!matches) continue;
        const original = chars.slice(i, i + target.length).join('');
        if (original !== term) record(original, term);
        target.forEach((char, j) => {
          chars[i + j] = char;
          locked[i + j] = true;
        });
      }
    }
    return chars.join('');
  });
  return { text: corrected.join('\n'), corrections: [...counts.values()] };
}
