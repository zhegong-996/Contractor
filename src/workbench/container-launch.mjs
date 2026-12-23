import { spawn, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const [docker, scope, image, daemon, file] = process.argv.slice(2);
if (!/^[a-f0-9]{64}$/.test(scope) || !/(?:^|@)sha256:[a-f0-9]{64}$/.test(image) || image.startsWith('-')) process.exit(125);
if (!daemon || execFileSync(docker, ['info', '--format', '{{.ID}}'], { encoding: 'utf8', timeout: 5000 }).trim() !== daemon) process.exit(125);
const child = spawn(docker, ['run', '--pull=never', '--rm', '-i', '--name=contractor-' + scope, '--label=contractor.scope=' + scope,
  '--network=none', '--read-only', '--user=65534:65534', '--cap-drop=ALL', '--security-opt=no-new-privileges',
  '--pids-limit=64', '--memory=256m', '--cpus=1', '--log-driver=none', '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=16m', image],
{ stdio: ['pipe', 'pipe', 'ignore'] });
let bytes = 0;
child.stdout.on('data', chunk => {
  bytes += chunk.length;
  if (bytes > 1024 * 1024) child.kill('SIGKILL');
  else process.stdout.write(chunk);
});
child.stdin.on('error', () => { process.exitCode = 125; });
child.stdin.end(readFileSync(file));
child.on('close', code => { if (code !== 0 || bytes > 1024 * 1024) process.exitCode = 125; });
