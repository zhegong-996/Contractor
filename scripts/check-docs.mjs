import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// An unpacked source archive has no .git and may sit inside a different Git checkout.
function packagedDocs(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory() && !['.git', '.runtime', 'node_modules', 'dist', 'output', 'upstream'].includes(entry.name))
      return packagedDocs(full);
    return entry.isFile() && entry.name.endsWith('.md') ? [path.relative(root, full)] : [];
  });
}
const files = (existsSync(path.join(root, '.git'))
  ? execFileSync('git', ['ls-files', '-zco', '--exclude-standard', '*.md'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean)
  : packagedDocs(root)).sort();
if (!files.includes('README.md')) throw new Error('发布目录缺少 README.md');
const failures = [];
let links = 0;

for (const file of files) {
  const source = readFileSync(path.join(root, file), 'utf8');
  for (const [index, line] of source.split('\n').entries()) {
    for (const match of line.matchAll(/!?\[[^\]]*]\(([^)]+)\)/g)) {
      let target = match[1].trim();
      if (!target || target.startsWith('#') || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
      if (target.startsWith('<')) target = target.slice(1, target.indexOf('>'));
      else target = target.split(/\s+/, 1)[0];
      target = decodeURIComponent(target.replace(/[?#].*$/, ''));
      if (!target) continue;
      links++;
      const resolved = path.resolve(path.dirname(path.join(root, file)), target);
      if (!existsSync(resolved)) failures.push(`${file}:${index + 1} -> ${target}`);
    }
  }
}

if (failures.length) {
  console.error('文档链接检查失败：\n' + failures.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`文档链接检查通过 · ${files.length} files · ${links} links`);
}
