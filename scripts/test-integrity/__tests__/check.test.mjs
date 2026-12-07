import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideLabel, evaluate, isBusinessSource, isTestPath } from '../check.mjs';

const CHECK = fileURLToPath(new URL('../check.mjs', import.meta.url));
const BUSINESS = 'apps/web/src/x.tsx';
const TEST_FILE = 'apps/web/test/x.test.ts';

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function write(root, filePath, content) {
  const target = path.join(root, filePath);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function commit(root, message) {
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', message]);
  return git(root, ['rev-parse', 'HEAD']);
}

function withRepo(baseFiles, mutate, callback) {
  const root = mkdtempSync(path.join(tmpdir(), 'test-integrity-'));
  try {
    git(root, ['init']);
    git(root, ['config', 'user.name', 'test-integrity']);
    git(root, ['config', 'user.email', 'test-integrity@example.com']);
    git(root, ['config', 'commit.gpgsign', 'false']);
    for (const [filePath, content] of Object.entries(baseFiles)) write(root, filePath, content);
    const base = commit(root, 'base');
    mutate(root);
    const head = commit(root, 'head');
    return callback({ root, base, head });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runCli({ root, base, head }, extraEnv = {}) {
  const result = spawnSync(process.execPath, [CHECK], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GUARD_REPO: root,
      BASE_SHA: base,
      HEAD_SHA: head,
      PR_NUMBER: '',
      GITHUB_REPOSITORY: '',
      GITHUB_TOKEN: '',
      GITHUB_STEP_SUMMARY: '',
      ...extraEnv,
    },
  });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    output: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

function expectFailure(result, rule) {
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /TEST_INTEGRITY_EXIT=1/);
  assert.match(result.output, new RegExp(rule), result.output);
}

function expectPass(result) {
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /TEST_INTEGRITY_EXIT=0/);
}

const SIMPLE_TEST = "it('甲', () => { expect(value).toBe(1); });\n";
const TWO_CASE_TEST = `${SIMPLE_TEST}it('乙', () => { expect(value).toBe(2); });\n`;

test('删测试文件失败', () => {
  withRepo({ [TEST_FILE]: SIMPLE_TEST }, (root) => {
    unlinkSync(path.join(root, TEST_FILE));
  }, (repo) => {
    expectFailure(runCli(repo), 'test-file-deleted');
  });
});

test('删一个 it 用例失败', () => {
  withRepo({ [TEST_FILE]: TWO_CASE_TEST }, (root) => {
    write(root, TEST_FILE, SIMPLE_TEST);
  }, (repo) => {
    expectFailure(runCli(repo), 'case-count-decreased');
  });
});

test('断言总数减少失败', () => {
  withRepo(
    { [TEST_FILE]: "it('甲', () => { expect(value).toBe(1); expect(value).toBe(2); });\n" },
    (root) => {
      write(root, TEST_FILE, SIMPLE_TEST);
    },
    (repo) => {
      expectFailure(runCli(repo), 'expect-count-decreased');
    },
  );
});

const WEAK_TRUTHY = `expect(value).${'toBe'}Truthy();`;
const WEAK_CONTAIN = `expect(value).${'toContain'}(3);`;

test('toBe(3) 换成 toBeTruthy 失败', () => {
  withRepo({ [TEST_FILE]: "it('甲', () => { expect(value).toBe(3); });\n" }, (root) => {
    write(root, TEST_FILE, `it('甲', () => { ${WEAK_TRUTHY} });\n`);
  }, (repo) => {
    expectFailure(runCli(repo), 'weak-assertion');
  });
});

test('toBe(3) 换成 toContain 失败', () => {
  withRepo({ [TEST_FILE]: "it('甲', () => { expect(value).toBe(3); });\n" }, (root) => {
    write(root, TEST_FILE, `it('甲', () => { ${WEAK_CONTAIN} });\n`);
  }, (repo) => {
    expectFailure(runCli(repo), 'weak-assertion');
  });
});

// 拼接出违规字样，避免本文件自身被防作弊规则当成违规样本。
const DOT = '.';
const SKIP_CALL = `it${DOT}skip('甲', () => { expect(value).toBe(1); });\n`;
const ONLY_CALL = `it${DOT}only('甲', () => { expect(value).toBe(1); });\n`;
const TODO_CALL = `it${DOT}todo('甲');\n`;
const FIXME_CALL = `test${DOT}fixme('甲', () => {});\n`;

for (const [name, expression, rule] of [
  ['新增 skip 修饰符失败', SKIP_CALL, 'forbidden-skip'],
  ['新增 only 修饰符失败', ONLY_CALL, 'forbidden-only'],
  ['新增 todo 修饰符失败', TODO_CALL, 'forbidden-todo'],
  ['新增 fixme 修饰符失败', FIXME_CALL, 'forbidden-fixme'],
]) {
  test(name, () => {
    withRepo({ [TEST_FILE]: SIMPLE_TEST }, (root) => {
      write(root, TEST_FILE, expression);
    }, (repo) => {
      expectFailure(runCli(repo), rule);
    });
  });
}

for (const option of ['retry', 'retries']) {
  test(`新增 ${option}: 2 失败`, () => {
    withRepo({ [TEST_FILE]: SIMPLE_TEST }, (root) => {
      write(
        root,
        TEST_FILE,
        `it('甲', { ${option}: 2 }, () => { expect(value).toBe(1); });\n`,
      );
    }, (repo) => {
      expectFailure(runCli(repo), option === 'retry' ? 'retry-added' : 'retries-added');
    });
  });
}

test('timeout 从 5000 改到 20000 失败', () => {
  withRepo({ [TEST_FILE]: "it('甲', () => { expect(value).toBe(1); }, 5000);\n" }, (root) => {
    write(root, TEST_FILE, "it('甲', () => { expect(value).toBe(1); }, 20000);\n");
  }, (repo) => {
    expectFailure(runCli(repo), 'timeout-increased');
  });
});

test('改业务代码但不改测试失败', () => {
  withRepo({ [BUSINESS]: 'export const value = 1;\n' }, (root) => {
    write(root, BUSINESS, 'export const value = 2;\n');
  }, (repo) => {
    const result = runCli(repo);
    expectFailure(result, 'src-without-tests');
    assert.match(result.output, /apps\/web\/src\/x\.tsx/);
  });
});

test('改动 check.mjs 自身失败', () => {
  withRepo({ 'scripts/test-integrity/check.mjs': 'export const value = 1;\n' }, (root) => {
    write(root, 'scripts/test-integrity/check.mjs', 'export const value = 2;\n');
  }, (repo) => {
    expectFailure(runCli(repo), 'integrity-self-modified');
  });
});

test('业务改动 + 新增测试通过', () => {
  withRepo({ [BUSINESS]: 'export const value = 1;\n' }, (root) => {
    write(root, BUSINESS, 'export const value = 2;\n');
    write(root, TEST_FILE, SIMPLE_TEST);
  }, (repo) => {
    expectPass(runCli(repo));
  });
});

test('业务改动 + 测试文件只改注释也放行（规则无法判断覆盖度）', () => {
  withRepo(
    {
      [BUSINESS]: 'export const value = 1;\n',
      [TEST_FILE]: `// 旧注释\n${SIMPLE_TEST}`,
    },
    (root) => {
      write(root, BUSINESS, 'export const value = 2;\n');
      write(root, TEST_FILE, `// 新注释\n${SIMPLE_TEST}`);
    },
    (repo) => {
      expectPass(runCli(repo));
    },
  );
});

test('业务改动 + 修改已有测试且断言数不降通过', () => {
  withRepo(
    {
      [BUSINESS]: 'export const value = 1;\n',
      [TEST_FILE]: "it('甲', () => { expect(value).toBe(1); });\n",
    },
    (root) => {
      write(root, BUSINESS, 'export const value = 2;\n');
      write(root, TEST_FILE, "it('甲', () => { expect(value).toBe(2); });\n");
    },
    (repo) => {
      expectPass(runCli(repo));
    },
  );
});

test('只改 .css 通过', () => {
  withRepo({ 'apps/web/src/x.css': '.a { color: red; }\n' }, (root) => {
    write(root, 'apps/web/src/x.css', '.a { color: blue; }\n');
  }, (repo) => {
    expectPass(runCli(repo));
  });
});

test('只新增测试通过', () => {
  withRepo({ 'README.md': '# x\n' }, (root) => {
    write(root, TEST_FILE, SIMPLE_TEST);
  }, (repo) => {
    expectPass(runCli(repo));
  });
});

test('等强替换 toBe 文案通过', () => {
  withRepo({ [TEST_FILE]: "it('甲', () => { expect(text).toBe('旧文案'); });\n" }, (root) => {
    write(root, TEST_FILE, "it('甲', () => { expect(text).toBe('新文案'); });\n");
  }, (repo) => {
    expectPass(runCli(repo));
  });
});

test('GITHUB_STEP_SUMMARY 写入结果', () => {
  withRepo({ [BUSINESS]: 'export const value = 1;\n' }, (root) => {
    write(root, BUSINESS, 'export const value = 2;\n');
  }, (repo) => {
    const summary = path.join(repo.root, 'summary.md');
    const result = runCli(repo, { GITHUB_STEP_SUMMARY: summary });
    assert.equal(result.status, 1, result.output);
    const markdown = readFileSync(summary, 'utf8');
    assert.match(markdown, /## Test integrity/);
    assert.match(markdown, /src-without-tests/);
  });
});

test('isBusinessSource / isTestPath 基本判定', () => {
  assert.equal(isBusinessSource(BUSINESS), true);
  assert.equal(isBusinessSource('apps/web/src/x.test.ts'), false);
  assert.equal(isBusinessSource('apps/web/src/__tests__/x.ts'), false);
  assert.equal(isBusinessSource('apps/web/src/x.css'), false);
  assert.equal(isBusinessSource('apps/web/test/x.ts'), false);
  assert.equal(isTestPath(TEST_FILE), true);
  assert.equal(isTestPath('packages/a/__tests__/x.ts'), true);
  assert.equal(isTestPath('apps/web/src/x.tsx'), false);
});

test('evaluate 在 labelApproved 时把失败降级为警告', () => {
  const files = [
    {
      path: 'scripts/test-integrity/check.mjs',
      oldPath: null,
      status: 'M',
      baseSource: 'export const value = 1;\n',
      headSource: 'export const value = 2;\n',
      hunks: [{ added: [{ line: 1, text: 'export const value = 2;' }], removed: [{ line: 1, text: 'export const value = 1;' }] }],
    },
  ];
  const blocked = evaluate({ files });
  assert.equal(blocked.failures.some((item) => item.rule === 'integrity-self-modified'), true);
  const approved = evaluate({ files, labelApproved: true });
  assert.deepEqual(approved.failures, []);
  assert.equal(approved.warnings.some((item) => item.rule === 'integrity-self-modified'), true);
});

function label(name) {
  return { name };
}

function event(type, name, login, createdAt) {
  return { event: type, label: { name }, actor: { login }, created_at: createdAt };
}

test('label 由 APPROVER_LOGIN 打则放行', () => {
  const labels = [label('test-change-approved')];
  const events = [event('labeled', 'test-change-approved', 'luofanghao9784', '2026-11-01T00:00:00Z')];
  assert.equal(decideLabel(labels, events, 'luofanghao9784', 'test-change-approved'), true);
});

for (const actor of ['other-reviewer', 'github-actions[bot]']) {
  test(`label 由 ${actor} 打不放行`, () => {
    const labels = [label('test-change-approved')];
    const events = [event('labeled', 'test-change-approved', actor, '2026-11-01T00:00:00Z')];
    assert.equal(decideLabel(labels, events, 'luofanghao9784', 'test-change-approved'), false);
  });
}

test('先 approver 打、被移除后别人重打不放行', () => {
  const labels = [label('test-change-approved')];
  const events = [
    event('labeled', 'test-change-approved', 'luofanghao9784', '2026-11-01T00:00:00Z'),
    event('unlabeled', 'test-change-approved', 'other-reviewer', '2026-11-01T00:01:00Z'),
    event('labeled', 'test-change-approved', 'other-reviewer', '2026-11-01T00:02:00Z'),
  ];
  assert.equal(decideLabel(labels, events, 'luofanghao9784', 'test-change-approved'), false);
});

test('先 approver 打、被移除后 approver 重打放行', () => {
  const labels = [label('test-change-approved')];
  const events = [
    event('labeled', 'test-change-approved', 'other-reviewer', '2026-11-01T00:00:00Z'),
    event('unlabeled', 'test-change-approved', 'other-reviewer', '2026-11-01T00:01:00Z'),
    event('labeled', 'test-change-approved', 'luofanghao9784', '2026-11-01T00:02:00Z'),
  ];
  assert.equal(decideLabel(labels, events, 'luofanghao9784', 'test-change-approved'), true);
});

test('当前没有 label 不放行', () => {
  const events = [event('labeled', 'test-change-approved', 'luofanghao9784', '2026-11-01T00:00:00Z')];
  assert.equal(decideLabel([], events, 'luofanghao9784', 'test-change-approved'), false);
});

test('只有 unlabeled 事件不放行', () => {
  const labels = [label('test-change-approved')];
  const events = [event('unlabeled', 'test-change-approved', 'luofanghao9784', '2026-11-01T00:00:00Z')];
  assert.equal(decideLabel(labels, events, 'luofanghao9784', 'test-change-approved'), false);
});