import assert from 'node:assert/strict';
import test from 'node:test';
import { countRedactionLiterals } from '../lib/source-text.mjs';
import { compareRedactionCounts } from '../guard-redaction-literals.mjs';

test('只统计引号里的三个星号，不统计注释和模板正文', () => {
  const source = [
    "const mask = '***';",
    'const other = "***";',
    "const short = '**';",
    "// const comment = '***';",
    "/* const block = '***'; */",
    'const template = `***`;',
    "const inside = `${'***'}`;",
    "const decoded = '\\***';",
  ].join('\n');
  assert.equal(countRedactionLiterals(source), 4);
});

test('星号 repeat(3) 算一处，可变长度和注释不算', () => {
  const source = [
    "const built = '*'.repeat(3);",
    'const double = "*".repeat(3);',
    "const spaced = '*' . repeat( 3 );",
    "const nested = `${'*'.repeat(3)}`;",
    "const wider = '*'.repeat(4);",
    "const dynamic = '*'.repeat(clean.length - 1);",
    "// const hidden = '*'.repeat(3);",
    "const text = \"'*'.repeat(3)\";",
  ].join('\n');
  assert.equal(countRedactionLiterals(source), 4);
});

test('与基线相同则通过', () => {
  const result = compareRedactionCounts(
    { 'apps/api/src/a.ts': 2 },
    { 'apps/api/src/a.ts': 2 },
  );
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.warnings, []);
});

test('数量增加或新文件出现字面量则失败', () => {
  const increased = compareRedactionCounts(
    { 'apps/api/src/a.ts': 3 },
    { 'apps/api/src/a.ts': 2 },
  );
  assert.equal(increased.failures[0].rule, 'redaction-literal-increased');
  const fresh = compareRedactionCounts(
    { 'apps/api/src/b.ts': 1 },
    { 'apps/api/src/a.ts': 2 },
  );
  assert.equal(fresh.failures.some((item) => item.rule === 'redaction-literal-new-file'), true);
});

test('数量减少只警告，并提示同步下调基线', () => {
  const result = compareRedactionCounts(
    { 'apps/api/src/a.ts': 1 },
    { 'apps/api/src/a.ts': 2 },
  );
  assert.deepEqual(result.failures, []);
  assert.equal(result.warnings[0].rule, 'redaction-literal-decreased');
  assert.match(result.warnings[0].message, /请同步下调基线/);
});
