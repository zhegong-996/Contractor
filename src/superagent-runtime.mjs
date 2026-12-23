// Only reserve commands Contractor actually needs when validating execution policy.
export const WORKER_COMMANDS = Object.freeze(['gh', 'git']);

// The supported data format is pinned alongside the portable Store in sources.lock.json.
export const SCHEMA_VERSION = 11;
export const OLDEST_SCHEMA = SCHEMA_VERSION;
export const tooOld = version =>
  '当前账本版本为 ' + version + '。请先备份并使用旧版工作台升级到版本 11，再启用新版。';
export function migrateTo11() {
  throw new Error('当前工作台不执行早期账本迁移。');
}
