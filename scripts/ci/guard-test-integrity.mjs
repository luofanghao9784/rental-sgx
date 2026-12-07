import {
  countAssertions,
  countCases,
  extractPositionalTimeouts,
  extractTimeouts,
  parseTimeoutExpression,
} from './lib/source-text.mjs';
import { issue, warning } from './lib/report.mjs';

const FORBIDDEN_LINE_RULES = [
  { rule: 'forbidden-skip', expression: /\.skip\b/ },
  { rule: 'forbidden-only', expression: /\.only\b/ },
  { rule: 'forbidden-todo', expression: /\.todo\b/ },
  { rule: 'forbidden-xit', expression: /\bxit\s*\(/ },
  { rule: 'forbidden-xdescribe', expression: /\bxdescribe\s*\(/ },
  { rule: 'forbidden-skip-if', expression: /\b(?:it|test|describe)\s*\.\s*(?:skipIf|runIf)\b/ },
  { rule: 'forbidden-describe-skip', expression: /\bdescribe\s*\.\s*skip\b/ },
  { rule: 'forbidden-test-fails', expression: /\btest\s*\.\s*fails\b/ },
  { rule: 'expect-soft', expression: /\bexpect\s*\.\s*soft\b/ },
  { rule: 'ci-early-return', expression: /if\s*\(\s*process\.env\.CI\s*\)\s*return\b/ },
  { rule: 'promise-catch-empty', expression: /\.catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/ },
  { rule: 'promise-catch-undefined', expression: /\.catch\s*\(\s*\(\s*\)\s*=>\s*undefined\s*\)/ },
  { rule: 'promise-catch-null', expression: /\.catch\s*\(\s*\(\s*\)\s*=>\s*null\s*\)/ },
  { rule: 'bail-false', expression: /\bbail\s*:\s*false\b/ },
  { rule: 'manual-retry-loop', expression: /\bfor\s*\(\s*let\s+attempt\b/ },
];

const WEAK_LINE = [
  /toBeTruthy\s*\(\s*\)/,
  /toBeDefined\s*\(\s*\)/,
  /toBeGreaterThan\s*\(\s*0\s*\)/,
  /toContain\s*\(/,
  /expect\s*\.\s*anything\s*\(\s*\)/,
  /expect\s*\.\s*any\s*\(/,
  /not\s*\.\s*toThrow\s*\(/,
];

/**
 * files: { path, oldPath, status, baseSource, headSource, hunks }
 * status: A / M / D / R / C
 */
export function checkTestIntegrity(files) {
  const failures = [];
  const warnings = [];
  for (const file of files) {
    if (isPackageJson(file.path) || isPackageJson(file.oldPath)) {
      checkPackageTestScripts(file, failures);
      continue;
    }
    if (!isIntegrityPath(file.path) && !(file.oldPath && isIntegrityPath(file.oldPath))) continue;
    checkCounts(file, failures);
    const hunks = file.hunks || [];
    for (const hunk of hunks) {
      checkAddedLines(file, hunk, failures);
      checkRetryOptions(file, hunk, failures);
      checkWeakening(file, hunk, failures, warnings);
      checkTimeouts(file, hunk, failures);
      checkExpectationChange(file, hunk, warnings);
    }
    checkSwallowedCatch(file, failures);
  }
  return { failures, warnings };
}

export function isIntegrityPath(filePath) {
  if (!filePath || filePath.includes('node_modules/')) return false;
  if (/(^|\/)vitest[^/]*\.config\.[cm]?[jt]s$/.test(filePath)) return true;
  if (/\.(?:test\.(?:ts|tsx|mjs)|spec\.ts)$/.test(filePath)) return true;
  return filePath.startsWith('tests/');
}

export function isCountedTestFile(filePath) {
  if (!filePath) return false;
  return /\.(?:test\.(?:ts|tsx|mjs)|spec\.ts)$/.test(filePath) || /(^|\/)vitest[^/]*\.config\.[cm]?[jt]s$/.test(filePath);
}

function isPackageJson(filePath) {
  return Boolean(filePath && filePath.endsWith('package.json'));
}

function checkPackageTestScripts(file, failures) {
  const before = readScripts(file.baseSource);
  const after = readScripts(file.headSource);
  const names = new Set([...before.keys(), ...after.keys()]);
  for (const name of names) {
    const oldCommand = before.get(name) || '';
    const newCommand = after.get(name) || '';
    if (!isTestCommand(name, oldCommand) && !isTestCommand(name, newCommand)) continue;
    if (oldCommand === newCommand) continue;
    const line = scriptLine(file.headSource || '', name);
    if (flagAdded(oldCommand, newCommand, /--passWithNoTests\b/)) {
      failures.push(issue('test-script-pass-with-no-tests', '测试脚本新增 --passWithNoTests', file.path, line));
    }
    if (retryFlagLoosens(newCommand) && !retryFlagLoosens(oldCommand)) {
      failures.push(issue('test-script-retry', '测试脚本把 retry 设成了会重复执行的值', file.path, line));
    }
    const oldTimeout = commandTimeout(oldCommand);
    const newTimeout = commandTimeout(newCommand);
    if (oldTimeout != null && newTimeout != null && newTimeout > oldTimeout) {
      failures.push(issue('timeout-increased', `测试脚本的 testTimeout 从 ${oldTimeout} 增到 ${newTimeout}`, file.path, line));
    } else if ((oldTimeout == null || newTimeout == null) && /--test-?timeout\b/i.test(newCommand) && oldCommand !== newCommand && /--test-?timeout\b/i.test(oldCommand + newCommand)) {
      const oldHas = /--test-?timeout\b/i.test(oldCommand);
      const newHas = /--test-?timeout\b/i.test(newCommand);
      if (oldHas && newHas && (oldTimeout == null || newTimeout == null)) {
        failures.push(issue('timeout-unparsed', '测试脚本的 testTimeout 无法解析', file.path, line));
      }
    }
  }
}

function readScripts(source) {
  const scripts = new Map();
  if (!source) return scripts;
  try {
    const parsed = JSON.parse(source);
    const entries = parsed && parsed.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : {};
    for (const [name, command] of Object.entries(entries)) {
      if (typeof command === 'string') scripts.set(name, command);
    }
    return scripts;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return scriptsFromText(source);
  }
}

function scriptsFromText(source) {
  const scripts = new Map();
  const expression = /"([^"]+)"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  let match = expression.exec(source);
  while (match) {
    scripts.set(match[1], match[2].replace(/\\"/g, '"'));
    match = expression.exec(source);
  }
  return scripts;
}

function isTestCommand(name, command) {
  if (/^(?:pre|post)?test(?:[:.].*)?$/.test(name)) return true;
  return /\b(?:vitest|jest|playwright|mocha|cypress)\b|\bnode\s+--test\b/.test(command);
}

function flagAdded(before, after, expression) {
  return expression.test(after) && !expression.test(before);
}

function retryFlagLoosens(command) {
  const expression = /--(?:retry|retries)(?:=|\s+|$)(\S+)?/g;
  let match = expression.exec(command);
  while (match) {
    const raw = match[1];
    if (raw == null || raw === '' || raw.startsWith('-')) return true;
    if (raw !== 'false' && raw !== '0') return true;
    match = expression.exec(command);
  }
  return false;
}

function commandTimeout(command) {
  const match = /--test-?timeout(?:=|\s+)(\S+)/i.exec(command);
  if (!match) return null;
  return parseTimeoutExpression(match[1]);
}

function scriptLine(source, name) {
  const lines = source.split('\n');
  const needle = `"${name}"`;
  const index = lines.findIndex((line) => line.includes(needle));
  return index >= 0 ? index + 1 : 1;
}

function checkCounts(file, failures) {
  const counted = isCountedTestFile(file.path) || isCountedTestFile(file.oldPath);
  if (!counted) return;
  if (file.status === 'C') return;
  const baseSource = file.status === 'A' ? '' : file.baseSource || '';
  const headSource = file.status === 'D' ? '' : file.headSource || '';
  if (file.status === 'D') {
    failures.push(issue('test-file-deleted', '测试文件被删除', file.oldPath || file.path, 1));
  }
  const baseExpects = countAssertions(baseSource);
  const headExpects = countAssertions(headSource);
  if (headExpects < baseExpects) {
    failures.push(
      issue(
        'expect-count-decreased',
        `断言数从 ${baseExpects} 降到 ${headExpects}`,
        file.path || file.oldPath,
        1,
      ),
    );
  }
  const baseCases = countCases(baseSource);
  const headCases = countCases(headSource);
  if (headCases < baseCases) {
    failures.push(
      issue(
        'case-count-decreased',
        `用例数从 ${baseCases} 降到 ${headCases}`,
        file.path || file.oldPath,
        1,
      ),
    );
  }
}

function checkAddedLines(file, hunk, failures) {
  const addedText = hunk.added.map((item) => item.text).join('\n');
  for (const item of hunk.added) {
    if (assertionLineHasOrTrue(item.text)) {
      failures.push(issue('assertion-or-true', '断言行出现 || true', file.path, item.line));
    }
    for (const rule of FORBIDDEN_LINE_RULES) {
      if (rule.expression.test(item.text) || rule.expression.test(addedText)) {
        if (rule.expression.test(item.text)) {
          failures.push(issue(rule.rule, '新增行命中放宽规则', file.path, item.line));
        }
      }
    }
  }
  for (const rule of FORBIDDEN_LINE_RULES) {
    if (!hunk.added.some((item) => rule.expression.test(item.text)) && rule.expression.test(addedText)) {
      const line = hunk.added[0]?.line || 1;
      failures.push(issue(rule.rule, '新增代码跨行命中放宽规则', file.path, line));
    }
  }
}

function checkWeakening(file, hunk, failures, warnings) {
  const removedStrong = hunk.removed.some((item) => lineHasStrong(item.text));
  for (const item of hunk.added) {
    if (!lineHasWeak(item.text)) continue;
    if (removedStrong) {
      failures.push(issue('weak-assertion', '同一处改动把强断言换成了更弱的断言', file.path, item.line));
    } else {
      warnings.push(warning('weak-assertion-added', '新增了弱断言，请确认不是在放宽', file.path, item.line));
    }
  }
}

function checkRetryOptions(file, hunk, failures) {
  const expression = /\b(retry|retries|repeat)\s*:\s*([^,}\n]+)/g;
  for (const item of hunk.added) {
    expression.lastIndex = 0;
    let match = expression.exec(item.text);
    while (match) {
      if (retryValueLoosens(match[2])) {
        const rule = match[1] === 'retries' ? 'retries-added' : match[1] === 'repeat' ? 'repeat-added' : 'retry-added';
        failures.push(issue(rule, `${match[1]} 设成了会重复执行的值`, file.path, item.line));
      }
      match = expression.exec(item.text);
    }
  }
}

function retryValueLoosens(raw) {
  const value = String(raw).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/, '').trim().replace(/,$/, '');
  if (value === 'false' || value === '0') return false;
  if (value === 'true') return true;
  const parsed = parseTimeoutExpression(value);
  if (parsed == null) return true;
  return parsed > 0;
}

function checkTimeouts(file, hunk, failures) {
  const removedText = hunk.removed.map((item) => item.text).join('\n');
  const addedText = hunk.added.map((item) => item.text).join('\n');
  const removed = [
    ...extractTimeouts(removedText),
    ...extractPositionalTimeouts(removedText).map((raw) => ({ kind: 'positional', raw })),
  ];
  const added = [
    ...extractTimeouts(addedText),
    ...extractPositionalTimeouts(addedText).map((raw) => ({ kind: 'positional', raw })),
  ];
  const line = hunk.added[0]?.line || hunk.removed[0]?.line || 1;
  const byKind = new Map();
  for (const item of removed) {
    const list = byKind.get(item.kind) || { removed: [], added: [] };
    list.removed.push(item.raw);
    byKind.set(item.kind, list);
  }
  for (const item of added) {
    const list = byKind.get(item.kind) || { removed: [], added: [] };
    list.added.push(item.raw);
    byKind.set(item.kind, list);
  }
  for (const [kind, group] of byKind) {
    const pairs = Math.max(group.removed.length, group.added.length);
    for (let index = 0; index < pairs; index += 1) {
      const before = group.removed[index];
      const after = group.added[index];
      if (after == null || before == null) continue;
      const parsedAfter = parseTimeoutExpression(after);
      if (parsedAfter == null) {
        failures.push(issue('timeout-unparsed', `${kind} 的值无法解析，需要人工确认：${after}`, file.path, line));
        continue;
      }
      const parsedBefore = parseTimeoutExpression(before);
      if (parsedBefore == null) {
        failures.push(issue('timeout-unparsed', `${kind} 的原值无法解析，需要人工确认：${before}`, file.path, line));
        continue;
      }
      if (kind === 'positional' && parsedAfter < 1000) continue;
      if (parsedAfter > parsedBefore) {
        failures.push(
          issue('timeout-increased', `${kind} 从 ${parsedBefore} 增到 ${parsedAfter}`, file.path, line),
        );
      }
    }
  }
}

function checkExpectationChange(file, hunk, warnings) {
  const removed = hunk.removed.flatMap((item) => expectationArgs(item.text).map((arg) => ({ arg, line: item.line })));
  const added = hunk.added.flatMap((item) => expectationArgs(item.text).map((arg) => ({ arg, line: item.line })));
  if (removed.length === 0 || added.length === 0) return;
  const removedText = removed.map((item) => item.arg).join(' | ');
  const addedText = added.map((item) => item.arg).join(' | ');
  if (removedText === addedText) return;
  warnings.push(
    warning(
      'expectation-changed',
      `toBe/toEqual 字面量从 ${removedText} 变为 ${addedText}`,
      file.path,
      added[0].line,
    ),
  );
}

function checkSwallowedCatch(file, failures) {
  if (!file.headSource) return;
  const addedLines = new Set();
  for (const hunk of file.hunks || []) {
    for (const item of hunk.added) addedLines.add(item.line);
  }
  if (addedLines.size === 0) return;
  for (const block of listCatchBlocks(file.headSource)) {
    const touched = [];
    for (let line = block.line; line <= block.endLine; line += 1) {
      if (addedLines.has(line)) touched.push(line);
    }
    if (touched.length === 0) continue;
    if (!swallows(block.body)) continue;
    failures.push(issue('swallowed-catch', '新增的 catch 没有 throw 或 expect', file.path, touched[0]));
  }
}

function assertionLineHasOrTrue(text) {
  return /\b(?:expect|assert)\b/.test(text) && /\|\|\s*true\b/.test(text);
}

function lineHasStrong(text) {
  const cleaned = text.replace(/not\s*\.\s*toThrow\s*\(/g, '');
  return /(?:toBe|toEqual|toStrictEqual|toMatchObject|toHaveLength|toThrow)\s*\(/.test(cleaned);
}

function lineHasWeak(text) {
  if (WEAK_LINE.some((expression) => expression.test(text))) return true;
  return /expect\s*\(\s*(?:true|false|\d+)\s*\)/.test(text) && !lineHasStrong(text);
}

function expectationArgs(text) {
  const args = [];
  const expression = /\b(toBe|toEqual)\s*\(/g;
  let match = expression.exec(text);
  while (match) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingParen(text, open);
    if (close > open) args.push(text.slice(open + 1, close).replace(/\s+/g, ''));
    match = expression.exec(text);
  }
  return args;
}

function findMatchingParen(text, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function swallows(body) {
  if (body.trim() === '') return true;
  if (/\bthrow\b/.test(body)) return false;
  if (/\bexpect\s*[(.]/.test(body)) return false;
  if (/\bassert\s*[(.]/.test(body)) return false;
  return true;
}

export function listCatchBlocks(source) {
  const blocks = [];
  let index = 0;
  let line = 1;
  while (index < source.length) {
    const current = source[index];
    const next = source[index + 1];
    if (current === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }
    if (current === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') line += 1;
        index += 1;
      }
      index = Math.min(source.length, index + 2);
      continue;
    }
    if (current === "'" || current === '"' || current === '`') {
      const skipped = skipLiteral(source, index, line);
      index = skipped.index;
      line = skipped.line;
      continue;
    }
    if (isCatchKeyword(source, index)) {
      const catchLine = line;
      index += 'catch'.length;
      const skippedSpace = skipSpace(source, index, line);
      index = skippedSpace.index;
      line = skippedSpace.line;
      if (source[index] === '(') {
        const close = findMatchingParen(source, index);
        if (close < 0) break;
        while (index <= close) {
          if (source[index] === '\n') line += 1;
          index += 1;
        }
        const after = skipSpace(source, index, line);
        index = after.index;
        line = after.line;
      }
      if (source[index] !== '{') continue;
      const bodyStart = index + 1;
      const bodyClose = findMatchingBrace(source, index);
      if (bodyClose < 0) break;
      let endLine = line;
      for (let cursor = index; cursor <= bodyClose; cursor += 1) {
        if (source[cursor] === '\n') endLine += 1;
      }
      blocks.push({
        line: catchLine,
        endLine,
        body: source.slice(bodyStart, bodyClose),
      });
      index = bodyClose + 1;
      line = endLine;
      continue;
    }
    if (current === '\n') line += 1;
    index += 1;
  }
  return blocks;
}

function isCatchKeyword(source, index) {
  if (source.slice(index, index + 5) !== 'catch') return false;
  const before = source[index - 1];
  if (before && /[\w$.]/.test(before)) return false;
  const after = source[index + 5];
  if (after && /[\w$]/.test(after)) return false;
  return true;
}

function skipSpace(source, index, line) {
  while (index < source.length && /\s/.test(source[index])) {
    if (source[index] === '\n') line += 1;
    index += 1;
  }
  return { index, line };
}

function skipLiteral(source, index, line) {
  const quote = source[index];
  index += 1;
  if (quote === '`') {
    while (index < source.length) {
      if (source[index] === '\\') {
        index += 2;
        continue;
      }
      if (source[index] === '\n') line += 1;
      if (source[index] === '`') return { index: index + 1, line };
      index += 1;
    }
    return { index, line };
  }
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2;
      continue;
    }
    if (source[index] === '\n') break;
    if (source[index] === quote) return { index: index + 1, line };
    index += 1;
  }
  return { index, line };
}

function findMatchingBrace(source, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const current = source[index];
    const next = source[index + 1];
    if (current === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }
    if (current === "'" || current === '"' || current === '`') {
      const skipped = skipLiteral(source, index, 1);
      index = skipped.index - 1;
      continue;
    }
    if (current === '{') depth += 1;
    else if (current === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}
