import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const VALID_PR_BODY = `Closes #1

## 变更范围
只改守卫。

## 金额与账期核对
不涉及金额。

## 权限与租户隔离
不涉及权限。

## 脱敏与假数据
不涉及个人数据。

## 测试与自检
- [x] 纯函数层已有对应用例

## 风险与回滚
引导模式不会放过统一响应包。
`;

export function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'sgx-guard-'));
  const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'guard-test@example.com']);
  git(['config', 'user.name', 'Guard Test']);
  return {
    dir,
    git,
    write(relativePath, content) {
      const absolute = path.join(dir, relativePath);
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, content);
    },
    commit(message) {
      git(['add', '-A']);
      git(['commit', '-m', message]);
      return git(['rev-parse', 'HEAD']).trim();
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function replaced(before, after) {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  return [
    {
      removed: beforeLines.map((text, index) => ({ line: index + 1, text })),
      added: afterLines.map((text, index) => ({ line: index + 1, text })),
    },
  ];
}
