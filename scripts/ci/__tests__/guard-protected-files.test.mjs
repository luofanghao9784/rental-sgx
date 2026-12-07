import assert from 'node:assert/strict';
import test from 'node:test';
import { globMatch } from '../lib/glob.mjs';
import { parseNameStatus } from '../lib/diff.mjs';
import { checkProtectedFiles, isAllowed } from '../guard-protected-files.mjs';
import { makeRepo } from './fixtures.mjs';
import { showFile } from '../lib/git.mjs';

const frozenContext = 'apps/api/src/common/http-envelope.ts';

function change(path, hunks = [{ removed: [], added: [{ line: 1, text: 'export const x = 1;' }] }]) {
  return { path, oldPath: null, status: 'M', hunks };
}

test('通配符能匹配冻结路径、vitest 配置和测试目录', () => {
  assert.equal(globMatch('scripts/ci/**', 'scripts/ci/run-guards.mjs'), true);
  assert.equal(globMatch('scripts/ci/**', 'scripts/ci/lib/git.mjs'), true);
  assert.equal(globMatch('scripts/ci/**', 'scripts/other.mjs'), false);
  assert.equal(globMatch('**/vitest*.config.*', 'apps/web/vitest.config.ts'), true);
  assert.equal(globMatch('**/vitest*.config.*', 'vitest.config.ts'), true);
  assert.equal(globMatch('.github/**', '.github/ISSUE_TEMPLATE/bug.yml'), true);
  assert.equal(globMatch('apps/*/test/**', 'apps/api/test/health.spec.ts'), true);
});

test('引导模式放过 scripts/ci 和 .github，但不放过统一响应包', () => {
  const allowed = checkProtectedFiles({
    bootstrap: true,
    changes: [change('scripts/ci/run-guards.mjs'), change('.github/workflows/ci.yml')],
    today: '2026-12-07',
  });
  assert.deepEqual(allowed.failures, []);
  const blocked = checkProtectedFiles({
    bootstrap: true,
    changes: [change(frozenContext)],
    today: '2026-12-07',
  });
  assert.equal(blocked.failures.some((item) => item.rule === 'frozen-file'), true);
});

test('引导模式放行首次新增的冻结文件，但仍然拦住 base 上已存在的冻结文件', () => {
  const added = checkProtectedFiles({
    bootstrap: true,
    changes: [{ path: 'packages/domain-rules/src/money.ts', oldPath: null, status: 'A', hunks: [] }],
    today: '2026-12-07',
  });
  assert.deepEqual(added.failures, []);
  const modified = checkProtectedFiles({
    bootstrap: true,
    changes: [{ path: 'packages/domain-rules/src/money.ts', oldPath: null, status: 'M', hunks: [] }],
    today: '2026-12-07',
  });
  assert.equal(modified.failures.some((item) => item.rule === 'frozen-file'), true);
  const renamed = checkProtectedFiles({
    bootstrap: true,
    changes: [
      {
        path: 'packages/domain-rules/src/money.ts',
        oldPath: 'packages/domain-rules/src/money-old.ts',
        status: 'R',
        hunks: [],
      },
    ],
    today: '2026-12-07',
  });
  assert.equal(renamed.failures.some((item) => item.rule === 'frozen-file'), true);
});

test('非引导模式拦截 .github、vitest 配置、eslint 配置和金额工具', () => {
  const result = checkProtectedFiles({
    bootstrap: false,
    changes: [
      change('.github/workflows/ci.yml'),
      change('.github/pull_request_template.md'),
      change('apps/web/vitest.config.ts'),
      change('eslint.config.mjs'),
      change('packages/domain-rules/src/money.ts'),
    ],
    today: '2026-12-07',
  });
  assert.equal(result.failures.filter((item) => item.rule === 'frozen-file').length, 5);
});

test('只增不减文件可以加断言，不能删断言', () => {
  const added = checkProtectedFiles({
    bootstrap: false,
    changes: [
      change('apps/api/test/health.spec.ts', [
        { removed: [], added: [{ line: 10, text: 'expect(rows).toHaveLength(1);' }] },
      ]),
    ],
    today: '2026-12-07',
  });
  assert.deepEqual(added.failures, []);
  const removed = checkProtectedFiles({
    bootstrap: false,
    changes: [
      change('packages/domain-rules/test/money.spec.ts', [
        { removed: [{ line: 4, text: 'expect(code).toBe(403);' }], added: [] },
      ]),
    ],
    today: '2026-12-07',
  });
  assert.equal(removed.failures.some((item) => item.rule === 'append-only-assertion-deleted'), true);
});

test('豁免必须字段齐全且未过期，过期或规则不匹配则不生效', () => {
  const entry = {
    path: frozenContext,
    rule: 'frozen-file',
    reason: '演练',
    approvedBy: '负责人',
    prNumber: 1,
    expires: '2099-01-01',
  };
  assert.equal(isAllowed([entry], frozenContext, 'frozen-file', '2026-12-07'), true);
  assert.equal(isAllowed([{ ...entry, expires: '2020-01-01' }], frozenContext, 'frozen-file', '2026-12-07'), false);
  assert.equal(isAllowed([{ ...entry, rule: 'append-only-assertion-deleted' }], frozenContext, 'frozen-file', '2026-12-07'), false);
  assert.equal(isAllowed([{ ...entry, reason: '' }], frozenContext, 'frozen-file', '2026-12-07'), false);
  const exempted = checkProtectedFiles({
    bootstrap: false,
    allowlist: [entry],
    changes: [change(frozenContext)],
    today: '2026-12-07',
  });
  assert.deepEqual(exempted.failures, []);
});

test('allowlist 只读 base 提交，不读 head', () => {
  const repo = makeRepo();
  try {
    repo.write('scripts/ci/allowlist.json', JSON.stringify([
      {
        path: frozenContext,
        rule: 'frozen-file',
        reason: '演练',
        approvedBy: '负责人',
        prNumber: 1,
        expires: '2099-01-01',
      },
    ]));
    repo.write('README.md', 'base\n');
    const base = repo.commit('base');
    repo.write('scripts/ci/allowlist.json', '[]\n');
    repo.write(frozenContext, 'export const changed = true;\n');
    repo.commit('head');
    const text = showFile(repo.dir, base, 'scripts/ci/allowlist.json');
    const allowlist = JSON.parse(text);
    const result = checkProtectedFiles({
      bootstrap: false,
      allowlist,
      changes: [change(frozenContext)],
      today: '2026-12-07',
    });
    assert.deepEqual(result.failures, []);
    const status = parseNameStatus(repo.git(['diff', '-M', '-z', '--name-status', base, 'HEAD']));
    assert.equal(status.some((item) => item.path === frozenContext), true);
  } finally {
    repo.cleanup();
  }
});
