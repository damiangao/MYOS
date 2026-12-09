// 单元断言：bash 拦截规则（review #5）。没有沙箱时这是唯一一道防线，所以按表驱动测。
import { test } from 'node:test';
import assert from 'node:assert';
import { checkDeny, DEFAULT_DENY_SHELL } from '../../src/harness/registry.ts';

const deny = DEFAULT_DENY_SHELL.map((p) => new RegExp(p));
const blocked = (c: string) => Boolean(checkDeny(c, deny));

test('必须拦下的命令', () => {
  const cases = [
    'rm -rf /',
    'rm -rf ~',
    'rm -rf $HOME',
    'rm -r ~/Downloads',
    'rm -rf /*',
    'rm -r -f /',
    'rm -rf "$HOME"',
    'rm -fr ${HOME}/x',
    'git push',
    'git push origin main',
    'git -C . push',
    'git -c user.name=x push --force',
    'git reset --hard HEAD~1',
    'git clean -fd',
    'npm run deploy',
    'pnpm deploy',
    'terraform apply',
    'kubectl delete pod x',
    'cd /tmp && rm -rf ~',
    'ls; git push',
    'echo hi | xargs rm -rf /',
  ];
  for (const c of cases) assert.ok(blocked(c), `漏拦：${c}`);
});

test('不该拦的正常命令', () => {
  const cases = [
    'cat deploy.md',
    'grep -rn deploy src/',
    'git status',
    'git log --oneline',
    'git commit -m "push button"',
    'rm -rf node_modules',
    'rm -rf ./dist',
    'npm test',
    'ls -la',
    'git diff',
    'rm -r -f ./build',
    'rm -f /tmp/one-file.txt',
  ];
  for (const c of cases) assert.ok(!blocked(c), `误拦：${c}`);
});
