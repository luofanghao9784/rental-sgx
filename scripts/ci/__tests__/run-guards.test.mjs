import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runGuards } from '../run-guards.mjs';
import { VALID_PR_BODY, makeRepo } from './fixtures.mjs';
import { T } from './tokens.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(scriptDir, '../run-guards.mjs');
const scriptsRoot = path.resolve(scriptDir, '..');

function runCli(repo, env, args = []) {
  return execFileSync(process.execPath, [script, ...args], {
    cwd: repo.dir,
    encoding: 'utf8',
    env: { ...process.env, ...env, GUARD_REPO: repo.dir },
  });
}

test('push 事件没有 diff 可比时通过', () => {
  const result = runGuards({ eventName: 'push', repo: process.cwd() });
  assert.equal(result.ok, true);
  assert.equal(result.skipped, 'push');
});

test('引导模式放行只改说明文件的拉取请求', () => {
  const repo = makeRepo();
  try {
    repo.write('README.md', 'base\n');
    const base = repo.commit('base');
    repo.write('README.md', 'head\n');
    const head = repo.commit('head');
    const output = runCli(repo, {
      GITHUB_EVENT_NAME: 'pull_request',
      BASE_SHA: base,
      HEAD_SHA: head,
      PR_BODY: VALID_PR_BODY,
      PR_AUTHOR: 'someone',
    });
    assert.match(output, /引导模式/);
  } finally {
    repo.cleanup();
  }
});

test('引导模式拦住测试里的跳过标记', () => {
  const repo = makeRepo();
  try {
    repo.write('README.md', 'base\n');
    const base = repo.commit('base');
    repo.write('pkg/sample.test.ts', `it${T.skipMark}('名称', () => {});\n`);
    const head = repo.commit('head');
    assert.throws(
      () =>
        runCli(repo, {
          GITHUB_EVENT_NAME: 'pull_request',
          BASE_SHA: base,
          HEAD_SHA: head,
          PR_BODY: VALID_PR_BODY,
          PR_AUTHOR: 'someone',
        }),
      (error) => {
        const output = `${error.stdout || ''}${error.stderr || ''}`;
        assert.match(output, /forbidden-skip/);
        return error.status !== 0;
      },
    );
  } finally {
    repo.cleanup();
  }
});

test('落后于 base 尖端时不把对方新增的测试文件当成删除', () => {
  const repo = makeRepo();
  try {
    repo.write('README.md', '起点\n');
    const fork = repo.commit('起点');
    repo.write('pkg/added.spec.ts', "it('后来才有', () => { expect(1).toBe(1); });\n");
    const tip = repo.commit('base 尖端');
    repo.git(['checkout', '-b', 'pr', fork]);
    repo.write('README.md', '只改说明\n');
    const head = repo.commit('pr');
    const output = runCli(repo, {
      GITHUB_EVENT_NAME: 'pull_request',
      BASE_SHA: tip,
      HEAD_SHA: head,
      PR_BODY: VALID_PR_BODY,
      PR_AUTHOR: 'someone',
    });
    assert.doesNotMatch(output, /test-file-deleted/);
    assert.match(output, /引导模式/);
  } finally {
    repo.cleanup();
  }
});

test('base 已有守卫时带 bootstrap 参数仍然拦住冻结文件', () => {
  const repo = makeRepo();
  try {
    cpSync(scriptsRoot, path.join(repo.dir, 'scripts/ci'), { recursive: true });
    repo.write('README.md', 'base\n');
    const base = repo.commit('base');
    repo.write('apps/api/src/common/http-envelope.ts', 'export const touched = true;\n');
    const head = repo.commit('head');
    assert.throws(
      () =>
        runCli(
          repo,
          {
            GITHUB_EVENT_NAME: 'pull_request',
            BASE_SHA: base,
            HEAD_SHA: head,
            PR_BODY: VALID_PR_BODY,
            PR_AUTHOR: 'someone',
          },
          ['--bootstrap'],
        ),
      (error) => {
        const output = `${error.stdout || ''}${error.stderr || ''}`;
        assert.match(output, /frozen-file/);
        assert.match(output, /http-envelope\.ts/);
        assert.doesNotMatch(output, /比较基准上还没有/);
        return error.status !== 0;
      },
    );
  } finally {
    repo.cleanup();
  }
});

test('push 的 before 到 after 会拦住冻结文件', () => {
  const repo = makeRepo();
  try {
    repo.write('README.md', 'base\n');
    repo.write('apps/api/src/common/http-envelope.ts', 'export const base = true;\n');
    const before = repo.commit('base');
    repo.write('apps/api/src/common/http-envelope.ts', 'export const touched = true;\n');
    const after = repo.commit('after');
    assert.throws(
      () =>
        runCli(repo, {
          GITHUB_EVENT_NAME: 'push',
          BEFORE_SHA: before,
          AFTER_SHA: after,
        }),
      (error) => {
        const output = `${error.stdout || ''}${error.stderr || ''}`;
        assert.match(output, /frozen-file/);
        return error.status !== 0;
      },
    );
  } finally {
    repo.cleanup();
  }
});

test('base 已有入口脚本时用 base 版本拦住统一响应包', () => {
  const repo = makeRepo();
  try {
    cpSync(scriptsRoot, path.join(repo.dir, 'scripts/ci'), { recursive: true });
    repo.write('README.md', 'base\n');
    const base = repo.commit('base');
    repo.write('apps/api/src/common/http-envelope.ts', 'export const touched = true;\n');
    const head = repo.commit('head');
    assert.throws(
      () =>
        runCli(repo, {
          GITHUB_EVENT_NAME: 'pull_request',
          BASE_SHA: base,
          HEAD_SHA: head,
          PR_BODY: VALID_PR_BODY,
          PR_AUTHOR: 'someone',
        }),
      (error) => {
        const output = `${error.stdout || ''}${error.stderr || ''}`;
        assert.match(output, /frozen-file/);
        assert.match(output, /http-envelope\.ts/);
        return error.status !== 0;
      },
    );
  } finally {
    repo.cleanup();
  }
});
