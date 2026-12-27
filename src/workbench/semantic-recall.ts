import type { KnowledgeEntry } from './knowledge.ts';

// Sparse concept vectors. No remote embedding requests or cross-project corpus cache.
const concepts = [
  ['小屏', '窄屏', '窄窗口', '窄视口', '手机端', '移动端', 'mobile viewport'],
  ['换行', '折行', '断行', '折行显示', '自动折行', 'word wrap', 'word-break'],
  ['横向溢出', '水平溢出', '左右滚动', '横向滚动', '横向滚动条', '水平滚动条', 'overflow-x'],
  ['验收规则', '通过条件', '验收口径', '验收标准', '质量门槛', '判断标准', 'acceptance criteria'],
  ['门店', '线下店', '实体店', '店铺'], ['推荐理由', '推荐原因', '为什么推荐', '推荐依据'],
  ['回滚', '退回旧版', '恢复旧版', '版本回退', 'rollback'],
  ['持续集成', '构建检查', '流水线', 'github actions'], ['断线', '掉线', '离线', '失联', '连接中断'],
  ['接续', '续跑', '继续执行', '恢复执行'], ['权限回收', '撤权', '取消授权', '撤销访问', '移除权限'],
  ['重复派工', '重复派单', '多次分配', '重复执行'], ['提交哈希', '提交编号', 'commit sha'],
];
const encode = (text: string) => {
  const normalized = text.normalize('NFKC').toLowerCase();
  return concepts.flatMap((terms, index) => terms.some(term => normalized.includes(term)) ? [index] : []);
};

// Derive vocabulary from visible titles and applicability conditions at search time. Never use
// these second-order associations to auto-select an acceptance rule or include restricted text.
function relatedTerms(entries: KnowledgeEntry[], query: string) {
  const split = new Intl.Segmenter('zh', { granularity: 'word' });
  const terms = (s: string) => new Set(Array.from(split.segment(s.normalize('NFKC').toLowerCase()))
    .flatMap(row => row.isWordLike && row.segment.length > 1 ? [row.segment] : []));
  const wanted = terms(query.slice(0, 180));
  if (!wanted.size || entries.length < 3) return new Map<string, number>();
  const documents = entries.map(entry => terms(entry.title + ' ' + entry.conditions.slice(0, 600)));
  const frequency = new Map<string, number>(), shared = new Map<string, number>();
  let matches = 0;
  for (const words of documents) {
    const match = Array.from(wanted).every(word => words.has(word));
    if (match) matches++;
    for (const word of words) {
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
      if (match) shared.set(word, (shared.get(word) ?? 0) + 1);
    }
  }
  const scores = new Map<string, number>();
  if (matches < 2 || matches === documents.length) return scores;
  // Cosine similarity between document-occurrence vectors. Two independent anchors are required.
  const weights = new Map(Array.from(shared).flatMap(([word, count]) => {
    if (count < 2 || wanted.has(word) || frequency.get(word) === documents.length) return [];
    const weight = count / Math.sqrt(matches * frequency.get(word)!);
    return weight >= 0.6 ? [[word, weight] as const] : [];
  }));
  documents.forEach((words, index) => {
    const hits = Array.from(words).flatMap(word => weights.has(word) ? [weights.get(word)!] : []);
    if (hits.length >= 2) scores.set(entries[index]!.id, Math.min(0.1, hits.reduce((a,b) => a+b) / 25));
  });
  return scores;
}

export function mergeRecall(entries: KnowledgeEntry[], query: string, lexical: KnowledgeEntry[], limit: number, expand = false) {
  const q = encode(query);
  const related = expand ? relatedTerms(entries, query) : new Map<string, number>();
  const allowed = new Set(entries.map(entry => entry.id));
  if (!q.length && !related.size) return lexical.filter(entry => allowed.has(entry.id)).slice(0, limit);
  const literal = query.trim().toLowerCase();
  const rank = new Map(lexical.filter(entry => allowed.has(entry.id)).map((entry, index) => [entry.id, 1 / (index + 2)]));
  return entries.flatMap(entry => {
    const text = [entry.title, entry.conditions, entry.body].join('\n');
    const vector = encode(text);
    const common = q.filter(x => vector.includes(x)).length;
    const full = q.length > 0 && common === q.length;
    const score = (rank.get(entry.id) ?? 0) + (full ? 1 : 0) + (related.get(entry.id) ?? 0)
      + (common ? common / Math.sqrt(q.length * vector.length) : 0) + (text.toLowerCase().includes(literal) ? 3 : 0);
    return score && (rank.has(entry.id) || full || related.has(entry.id)) ? [{ entry, score }] : [];
  }).sort((a,b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id)).slice(0, limit).map(row => row.entry);
}
