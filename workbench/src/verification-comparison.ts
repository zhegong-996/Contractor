import type { ProductVerificationState } from '../../src/workbench/product-verification.ts';

type Check = ProductVerificationState['cases'][number];
type Summary = Pick<Check, 'kind' | 'id' | 'state' | 'title' | 'expectation'>;
const key = (row: Summary) => row.kind + ':' + row.id;
const label = { passed: '通过', failed: '未通过', pending: '待核对' };

// Compare independently observed states. A green baseline is never evidence for a new build.
export function compareChecks(current: readonly Summary[], prior: readonly Summary[]) {
  const before = new Map(prior.map(row => [key(row), row]));
  const after = new Set(current.map(key));
  const items = current.map(row => {
    const old = before.get(key(row));
    const sameRule = old?.expectation === row.expectation && old.title === row.title;
    const previous = old && label[old.state];
    const status = !old ? '新增 · ' + label[row.state] : !sameRule ? '条件改变 · ' + label[row.state]
      : row.state === 'pending' && old.state !== 'pending' ? previous + ' → 待重测'
      : old.state === row.state ? '两版均' + label[row.state] : previous + ' → ' + label[row.state];
    return { key: key(row), title: row.title, status, changed: !sameRule || old?.state !== row.state,
      resolved: sameRule && old.state === 'failed' && row.state === 'passed' };
  });
  const removed = prior.filter(row => !after.has(key(row))).map(row => row.title);
  return { items, removed, changed: items.filter(row => row.changed).length + removed.length };
}

export function failedCaseNote(row: Check) {
  const detail = row.kind === 'browser' ? row.detail : row.result?.note;
  return [row.title + '未通过。', '通过条件：' + row.expectation, '实际结果：' + (detail || '未记录具体观察')].join('\n');
}

// Only offer an editable manual checklist for an explicit series of viewport widths.
export function viewportChecks(request: string) {
  if (!/屏幕|小屏|视口|宽度|横向/.test(request)) return [];
  const list = request.match(/(?:\b\d{3,4}\s*(?:px)?\s*[、，,\/]\s*)+\d{3,4}\s*px(?![a-z])/i)?.[0];
  if (!list) return [];
  const widths = Array.from(new Set(list.match(/\d{3,4}/g) ?? []));
  return widths.length >= 2 && widths.length <= 8 ? widths.map(width => ({
    title: width + 'px 显示效果', expectation: '在 ' + width + 'px 宽度下，正文完整可读，页面和内容没有横向溢出。',
  })) : [];
}
