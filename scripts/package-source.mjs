import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.dirname(import.meta.dirname);
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(path.join(root, 'sources.lock.json'), 'utf8'));
const name = manifest.name + '-' + manifest.version;
const args = process.argv.slice(2);
const committed = args.includes('--committed');
const destination = path.resolve(args.find(value => value !== '--committed') ?? path.join(root, 'dist', 'source'));
const stage = mkdtempSync(path.join(os.tmpdir(), 'contractor-source-'));

const publicPaths = [
  '.gitignore', '.gitmodules', '.github', 'AGENTS.md', 'CONTRIBUTING.md', 'DESIGN.md', 'GOVERNANCE.md', 'LICENSE', 'PRODUCT.md', 'README.md',
  'SECURITY.md', 'THIRD_PARTY_NOTICES.md', 'TRADEMARKS.md', 'package.json', 'package-lock.json', 'sources.lock.json', 'tsconfig.json',
  'bin', 'fixtures', 'integrations', 'licenses', 'scripts', 'src', 'tests', 'workbench',
  'docs',
];
const upstreamPaths = {
  // Ship only the pinned core dependency graph. Hosts, optional connectors and examples
  // are not dependencies of the workbench and are not part of its source distribution.
  superagent: ['LICENSE', 'package.json', 'src/core', 'src/admission.ts', 'src/kv.ts', 'src/limits.ts',
    'src/policy.ts', 'src/app/effects.ts', 'src/app/store.ts', 'src/app/store-read.ts',
    'src/app/versions.ts', 'src/infra/health.ts',
    'src/infra/text.ts', 'src/sources/github-trigger.ts'],
  autoloop: ['LICENSE', 'package.json', 'host', 'kernel', 'protocol', 'worker', 'plugins/command',
    'plugins/codex', 'plugins/claude', 'plugins/acp'],
  'octop-memory': ['LICENSE', 'README.md', 'pyproject.toml', 'src'],
};
const files = (directory, selection = []) => [...new Set(execFileSync('git', [
  'ls-files', '-z', '--cached', ...(committed ? [] : ['--others', '--exclude-standard']), '--', ...selection,
], { cwd: directory, encoding: 'utf8' }).split('\0').filter(Boolean))];

function checkCommitted(directory, selection) {
  if (committed) execFileSync('git', ['diff', '--quiet', 'HEAD', '--', ...selection], { cwd: directory });
}

function copy(directory, prefix, names) {
  for (const item of names) {
    if (/(^|\/)(?:\.git|\.runtime|node_modules|\.env|auth\.json|credentials\.json|accounts\.json)(?:\/|$)/i.test(item)
      || /\.(?:sqlite[\w-]*|db(?:-shm|-wal)?|pem|p12|key)$/i.test(item))
      throw new Error('发布范围包含运行数据或凭据路径：' + path.join(prefix, item));
    const source = path.join(directory, item);
    const stat = lstatSync(source, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile()) throw new Error('发布范围只允许普通文件：' + item);
    const target = path.join(stage, name, prefix, item);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
}

try {
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/audit-upstream.ts'], { cwd: root, stdio: 'inherit' });
  checkCommitted(root, publicPaths);
  copy(root, '', files(root, publicPaths));
  for (const upstream of Object.keys(lock.sources)) {
    const prefix = path.join('upstream', upstream);
    const directory = path.join(root, prefix);
    const selection = upstreamPaths[upstream];
    if (!selection) throw new Error('请为上游来源登记发布文件范围：' + upstream);
    checkCommitted(directory, selection);
    copy(directory, prefix, files(directory, selection));
  }
  // Check the files recipients actually get, including links from the entry documents.
  execFileSync(process.execPath, ['scripts/check-docs.mjs'], { cwd: path.join(stage, name), stdio: 'inherit' });
  mkdirSync(destination, { recursive: true });
  const artifact = path.join(destination, name + '.tar.gz');
  execFileSync('tar', ['-czf', artifact, '-C', stage, name], {
    env: { ...process.env, COPYFILE_DISABLE: '1' }, stdio: 'inherit',
  });
  console.log(artifact);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
