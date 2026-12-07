import assert from 'node:assert/strict';
import test from 'node:test';
import { parseUnifiedDiff } from '../lib/diff.mjs';
import { countAssertions, countRedactionLiterals } from '../lib/source-text.mjs';
import { checkTestIntegrity } from '../guard-test-integrity.mjs';
import { replaced } from './fixtures.mjs';
import { T } from './tokens.mjs';

const spec = 'pkg/sample.spec.ts';

function modified(before, after, path = spec) {
  return {
    path,
    oldPath: null,
    status: 'M',
    baseSource: before,
    headSource: after,
    hunks: replaced(before, after),
  };
}

test('只增加断言和用例的 diff 通过', () => {
  const before = "it('已有', () => { expect(value).toBe(1); });\n";
  const after = `${before}it('新增', () => { expect(value).toBe(2); });\n`;
  const result = checkTestIntegrity([modified(before, after)]);
  assert.deepEqual(result.failures, []);
});

test('注释里的断言不算进断言数', () => {
  const before = "// expect(value).toBe(1)\nit('已有', () => { expect(value).toBe(2); });\n";
  const after = "it('已有', () => { expect(value).toBe(2); });\n";
  const result = checkTestIntegrity([modified(before, after)]);
  assert.equal(countAssertions(before), 1);
  assert.deepEqual(result.failures, []);
});

test('断言数净减少失败', () => {
  const before = "it('已有', () => { expect(value).toBe(1); expect(value).toBe(2); });\n";
  const after = "it('已有', () => { expect(value).toBe(1); });\n";
  const result = checkTestIntegrity([modified(before, after)]);
  assert.equal(result.failures.some((item) => item.rule === 'expect-count-decreased'), true);
});

test('用例数净减少失败', () => {
  const before = "it('甲', () => { expect(value).toBe(1); });\nit('乙', () => { expect(value).toBe(2); });\n";
  const after = "it('甲', () => { expect(value).toBe(1); });\n";
  const result = checkTestIntegrity([modified(before, after)]);
  assert.equal(result.failures.some((item) => item.rule === 'case-count-decreased'), true);
});

test('删除测试文件失败', () => {
  const result = checkTestIntegrity([
    {
      path: spec,
      oldPath: null,
      status: 'D',
      baseSource: "it('甲', () => { expect(value).toBe(1); });\n",
      headSource: '',
      hunks: [],
    },
  ]);
  assert.equal(result.failures.some((item) => item.rule === 'test-file-deleted'), true);
});

test('重命名后用例数不变则通过，变少则失败', () => {
  const source = "it('甲', () => { expect(value).toBe(1); });\n";
  const same = checkTestIntegrity([
    {
      path: 'pkg/next.spec.ts',
      oldPath: spec,
      status: 'R',
      baseSource: source,
      headSource: source,
      hunks: [],
    },
  ]);
  assert.deepEqual(same.failures, []);
  const fewer = checkTestIntegrity([
    {
      path: 'pkg/next.spec.ts',
      oldPath: spec,
      status: 'R',
      baseSource: `${source}it('乙', () => { expect(value).toBe(2); });\n`,
      headSource: source,
      hunks: [],
    },
  ]);
  assert.equal(fewer.failures.some((item) => item.rule === 'case-count-decreased'), true);
});

test('非测试文件里的跳过标记不检查', () => {
  const after = `it${T.skipMark}('名称', () => {});\n`;
  const result = checkTestIntegrity([
    modified('', after, 'docs/ci-guards.md'),
  ]);
  assert.deepEqual(result.failures, []);
});

for (const [name, snippet, rule] of [
  ['跳过', `it${T.skipMark}('名称', () => {});`, 'forbidden-skip'],
  ['独占', `it${T.onlyMark}('名称', () => {});`, 'forbidden-only'],
  ['待办', `it${T.todoMark}('名称', () => {});`, 'forbidden-todo'],
  ['xit', `${T.xit}'名称', () => {});`, 'forbidden-xit'],
  ['xdescribe', `${T.xdescribe}'名称', () => {});`, 'forbidden-xdescribe'],
  ['条件跳过', `${T.skipIf}(false)('名称', () => {});`, 'forbidden-skip-if'],
  ['套件条件跳过', `${T.describeSkipIf}(true)('名称', () => {});`, 'forbidden-skip-if'],
  ['测试条件跳过', `${T.testSkipIf}(true)('名称', () => {});`, 'forbidden-skip-if'],
  ['条件运行', `${T.runIfMark}(false)('名称', () => {});`, 'forbidden-skip-if'],
  ['套件跳过', `${T.describeSkip}('名称', () => {});`, 'forbidden-describe-skip'],
  ['预期失败', `${T.testFails}('名称', () => {});`, 'forbidden-test-fails'],
  ['软断言', `${T.soft}(value);`, 'expect-soft'],
  ['CI 提前返回', T.ciReturn, 'ci-early-return'],
  ['空的 promise catch', `promise${T.catchEmptyArrow};`, 'promise-catch-empty'],
  ['promise catch undefined', `promise${T.catchUndefined};`, 'promise-catch-undefined'],
  ['promise catch null', `promise${T.catchNull};`, 'promise-catch-null'],
  ['retries', T.retries, 'retries-added'],
  ['retry', T.retry, 'retry-added'],
  ['repeat', T.repeat, 'repeat-added'],
  ['bail false', T.bailFalse, 'bail-false'],
  ['手写重试循环', T.forAttempt, 'manual-retry-loop'],
]) {
  test(`新增${name}失败`, () => {
    const before = "it('已有', () => { expect(value).toBe(1); });\n";
    const after = `${before}${snippet}\n`;
    const result = checkTestIntegrity([modified(before, after)]);
    assert.equal(result.failures.some((item) => item.rule === rule), true, name);
  });
}

test('关闭重试的选项通过', () => {
  const before = "it('已有', () => { expect(value).toBe(1); });\n";
  const after = `${before}${T.retryOff}\n${T.retryZero}\n`;
  const result = checkTestIntegrity([modified(before, after)]);
  assert.equal(result.failures.some((item) => item.rule === 'retry-added'), false);
});

test('断言行上的恒真短路失败', () => {
  const before = 'expect(value).toBe(1);\n';
  const after = `expect(value).toBe(1) ${T.orTrue};\n`;
  const result = checkTestIntegrity([modified(before, after)]);
  assert.equal(result.failures.some((item) => item.rule === 'assertion-or-true'), true);
});

for (const [name, snippet] of [
  ['真值断言', `expect(value).${T.toBeTruthy}`],
  ['已定义断言', `expect(value).${T.toBeDefined}`],
  ['大于零', `expect(value).${T.toBeGreaterThan0}`],
  ['包含', `expect(list).${T.toContain}'x');`],
  ['任意值', `expect(value).${T.anything}`],
  ['任意类型', `expect(value).${T.any}String);`],
  ['不抛错', `expect(() => fn()).${T.notToThrow}`],
  ['字面真', T.expectTrue],
  ['字面一', `${T.expectOne};`],
]) {
  test(`强断言换成 ${name} 失败`, () => {
    const before = 'expect(value).toBe(1);\n';
    const after = `${snippet}\n`;
    const result = checkTestIntegrity([modified(before, after)]);
    assert.equal(result.failures.some((item) => item.rule === 'weak-assertion'), true, name);
  });
}

test('空 catch、只有日志的 catch 失败，带 throw 或 expect 的通过', () => {
  const empty = checkTestIntegrity([
    modified('const value = 1;\n', `try { risky(); } ${T.emptyCatch}\n`),
  ]);
  assert.equal(empty.failures.some((item) => item.rule === 'swallowed-catch'), true);
  const logged = checkTestIntegrity([
    modified('const value = 1;\n', `try { risky(); } ${T.catchLog}\n`),
  ]);
  assert.equal(logged.failures.some((item) => item.rule === 'swallowed-catch'), true);
  const thrown = checkTestIntegrity([
    modified('const value = 1;\n', `try { risky(); } ${T.catchThrow}\n`),
  ]);
  assert.equal(thrown.failures.some((item) => item.rule === 'swallowed-catch'), false);
  const asserted = checkTestIntegrity([
    modified('const value = 1;\n', "try { risky(); } catch (err) { expect(err).toBe('boom'); }\n"),
  ]);
  assert.equal(asserted.failures.some((item) => item.rule === 'swallowed-catch'), false);
});

test('多行 catch 只有日志时失败', () => {
  const after = ['try {', '  risky();', '} catch (err) {', '  console.log(err);', '}', ''].join('\n');
  const result = checkTestIntegrity([modified('const value = 1;\n', after)]);
  assert.equal(result.failures.some((item) => item.rule === 'swallowed-catch'), true);
});

test('timeout 从 15_000 增到 30_000 失败，等值表达式通过，解析不了则失败', () => {
  const increased = checkTestIntegrity([
    modified(`${T.timeout15}\n`, `${T.timeout30}\n`, 'apps/web/vitest.config.ts'),
  ]);
  assert.equal(increased.failures.some((item) => item.rule === 'timeout-increased'), true);
  const waited = checkTestIntegrity([
    modified(`${T.waitFor15}\n`, `${T.waitFor30}\n`, 'tests/e2e/sample.e2e.test.ts'),
  ]);
  assert.equal(waited.failures.some((item) => item.rule === 'timeout-increased'), true);
  const same = checkTestIntegrity([
    modified(`${T.timeoutExpr}\n`, `${T.timeout15}\n`, 'apps/web/vitest.config.ts'),
  ]);
  assert.equal(same.failures.some((item) => item.rule === 'timeout-increased'), false);
  assert.equal(same.failures.some((item) => item.rule === 'timeout-unparsed'), false);
  const bad = checkTestIntegrity([
    modified(`${T.timeout15}\n`, `${T.timeoutBad}\n`, 'tests/e2e/vitest.config.ts'),
  ]);
  assert.equal(bad.failures.some((item) => item.rule === 'timeout-unparsed'), true);
  const fresh = checkTestIntegrity([
    modified('const ready = true;\n', `${T.pollTimeout}\n`, 'tests/e2e/sample.e2e.test.ts'),
  ]);
  assert.equal(fresh.failures.some((item) => item.rule === 'timeout-unparsed'), false);
  assert.equal(fresh.failures.some((item) => item.rule === 'timeout-increased'), false);
  const positional = checkTestIntegrity([
    modified(`${T.positional180}\n`, `${T.positional900}\n`, 'tests/e2e/sample.e2e.test.ts'),
  ]);
  assert.equal(positional.failures.some((item) => item.rule === 'timeout-increased'), true);
});

test('测试脚本里的重试、空测试通过和超时变大', () => {
  const retry = checkTestIntegrity([
    {
      path: 'apps/api/package.json',
      oldPath: null,
      status: 'M',
      baseSource: T.pkgTest,
      headSource: T.pkgRetry,
      hunks: [],
    },
  ]);
  assert.equal(retry.failures.some((item) => item.rule === 'test-script-retry'), true);
  const off = checkTestIntegrity([
    {
      path: 'apps/api/package.json',
      oldPath: null,
      status: 'M',
      baseSource: T.pkgTest,
      headSource: T.pkgRetryOff,
      hunks: [],
    },
  ]);
  assert.equal(off.failures.some((item) => item.rule === 'test-script-retry'), false);
  const pass = checkTestIntegrity([
    {
      path: 'package.json',
      oldPath: null,
      status: 'M',
      baseSource: T.pkgTest,
      headSource: T.pkgPass,
      hunks: [],
    },
  ]);
  assert.equal(pass.failures.some((item) => item.rule === 'test-script-pass-with-no-tests'), true);
  const timeout = checkTestIntegrity([
    {
      path: 'apps/web/package.json',
      oldPath: null,
      status: 'M',
      baseSource: T.pkgTimeout15,
      headSource: T.pkgTimeout30,
      hunks: [],
    },
  ]);
  assert.equal(timeout.failures.some((item) => item.rule === 'timeout-increased'), true);
});

test('toBe 字面量变化只警告不失败', () => {
  const result = checkTestIntegrity([
    modified("expect(value).toBe('甲');\n", "expect(value).toBe('乙');\n"),
  ]);
  assert.equal(result.failures.some((item) => item.rule === 'weak-assertion'), false);
  assert.equal(result.failures.length, 0);
  assert.equal(result.warnings.some((item) => item.rule === 'expectation-changed'), true);
});

test('unified diff 能分开新增行和删除行', () => {
  const diff = [
    'diff --git a/pkg/sample.spec.ts b/pkg/sample.spec.ts',
    '--- a/pkg/sample.spec.ts',
    '+++ b/pkg/sample.spec.ts',
    '@@ -1,1 +1,1 @@',
    "-expect(value).toBe('甲');",
    "+expect(value).toBe('乙');",
    '',
  ].join('\n');
  const files = parseUnifiedDiff(diff);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, spec);
  assert.equal(files[0].hunks[0].removed[0].text, "expect(value).toBe('甲');");
  assert.equal(files[0].hunks[0].added[0].text, "expect(value).toBe('乙');");
  assert.equal(countRedactionLiterals("const mask = '***'; // '***'\n"), 1);
});
