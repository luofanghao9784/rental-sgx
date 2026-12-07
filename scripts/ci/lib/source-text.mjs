/**
 * 源码扫描：跳过注释，并分开统计引号字符串。
 * 模板字符串正文不算普通字符串；${} 里的引号字符串仍然统计。
 */

export function countRedactionLiterals(source) {
  let count = 0;
  walk(source, {
    onString(value, quote, _startLine, tail) {
      if (quote !== "'" && quote !== '"') return;
      if (value === '***' || (value === '*' && isStarRepeatThree(tail))) count += 1;
    },
  });
  return count;
}

/** `'*'.repeat(3)` 和 `"*".repeat(3)` 与三个星号字面量等价。长度不是字面量 3 的不算。 */
function isStarRepeatThree(tail) {
  return /^\s*\.\s*repeat\s*\(\s*3\s*\)/.test(tail || '');
}

/** 去掉注释和字符串后的代码，用来数 expect( / it(，避免注释里的字样干扰。 */
export function codeOnly(source) {
  let code = '';
  walk(source, {
    onCode(ch) {
      code += ch;
    },
  });
  return code;
}

export function countRegex(text, expression) {
  const flags = expression.flags.includes('g') ? expression.flags : `${expression.flags}g`;
  const global = new RegExp(expression.source, flags);
  return (text.match(global) || []).length;
}

export function countAssertions(source) {
  const code = codeOnly(source);
  return (
    countRegex(code, /\bexpect\s*\(/g) +
    countRegex(code, /\bexpect\s*\./g) +
    countRegex(code, /\bassert\s*\(/g) +
    countRegex(code, /\bassert\s*\./g)
  );
}

export function countCases(source) {
  const code = codeOnly(source);
  return (
    countRegex(code, /\bit\s*\.\s*each\b/g) +
    countRegex(code, /\btest\s*\.\s*each\b/g) +
    countRegex(code, /\bit\s*\(/g) +
    countRegex(code, /\btest\s*\(/g)
  );
}

/**
 * 解析超时数值。支持 15000、15_000、15 * 1000。解析不了返回 null。
 */
export function parseTimeoutExpression(raw) {
  let expr = String(raw).trim().replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/, '').trim();
  expr = expr.replace(/_/g, '').replace(/\s+/g, '');
  if (expr.endsWith(',')) expr = expr.slice(0, -1);
  while (expr.startsWith('(') && expr.endsWith(')') && expr.length > 1) {
    expr = expr.slice(1, -1);
  }
  if (/^\d+$/.test(expr)) {
    const value = Number(expr);
    return Number.isSafeInteger(value) ? value : null;
  }
  if (/^\d+(?:\*\d+)+$/.test(expr)) {
    const value = expr.split('*').reduce((product, part) => product * Number(part), 1);
    return Number.isSafeInteger(value) ? value : null;
  }
  return null;
}

const TIMEOUT_KINDS = ['testTimeout', 'hookTimeout', 'timeout'];

export function extractTimeouts(text) {
  const found = [];
  const expression = /\b(testTimeout|hookTimeout|timeout)\s*[:=]\s*([^,;})\n)]+)/g;
  let match = expression.exec(text);
  while (match) {
    const kind = TIMEOUT_KINDS.includes(match[1]) ? match[1] : 'timeout';
    found.push({ kind, raw: match[2].trim() });
    match = expression.exec(text);
  }
  const waitForTimeout = /\bwaitForTimeout\s*\(\s*([^)\n]+)\)/g;
  let waitMatch = waitForTimeout.exec(text);
  while (waitMatch) {
    found.push({ kind: 'waitForTimeout', raw: waitMatch[1].trim() });
    waitMatch = waitForTimeout.exec(text);
  }
  return found;
}

/** 用例第三个参数这类行尾数字，例如 `}, 180_000);`。只认行尾，避免把普通参数当成超时。 */
export function extractPositionalTimeouts(text) {
  const found = [];
  for (const line of String(text).split('\n')) {
    const match = /,\s*(\d[\d_]*(?:\s*\*\s*\d[\d_]*)*)\s*\)\s*;?\s*$/.exec(line.trim());
    if (!match) continue;
    found.push(match[1]);
  }
  return found;
}

function walk(source, visitor) {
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
    if (current === "'" || current === '"') {
      const parsed = readQuoted(source, index, line);
      index = parsed.end;
      line = parsed.line;
      if (parsed.closed) visitor.onString?.(parsed.value, parsed.quote, parsed.startLine, source.slice(parsed.end));
      continue;
    }
    if (current === '`') {
      const parsed = readTemplate(source, index, line, visitor);
      index = parsed.end;
      line = parsed.line;
      continue;
    }
    visitor.onCode?.(current, line);
    if (current === '\n') line += 1;
    index += 1;
  }
}

function readQuoted(source, start, line) {
  const quote = source[start];
  let index = start + 1;
  let value = '';
  let closed = false;
  const startLine = line;
  while (index < source.length) {
    if (source[index] === '\\') {
      const escaped = source[index + 1];
      if (escaped == null) break;
      value += decodeEscape(escaped);
      index += 2;
      continue;
    }
    if (source[index] === '\n') break;
    if (source[index] === quote) {
      index += 1;
      closed = true;
      break;
    }
    value += source[index];
    index += 1;
  }
  return { end: index, line, value, quote, closed, startLine };
}

function readTemplate(source, start, line, visitor) {
  let index = start + 1;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2;
      continue;
    }
    if (source[index] === '`') return { end: index + 1, line };
    if (source[index] === '$' && source[index + 1] === '{') {
      index += 2;
      const innerEnd = findTemplateExprEnd(source, index);
      walk(source.slice(index, innerEnd), visitor);
      index = innerEnd + 1;
      continue;
    }
    if (source[index] === '\n') line += 1;
    index += 1;
  }
  return { end: index, line };
}

function findTemplateExprEnd(source, start) {
  let index = start;
  let depth = 1;
  while (index < source.length && depth > 0) {
    const current = source[index];
    const next = source[index + 1];
    if (current === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }
    if (current === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) index += 1;
      index = Math.min(source.length, index + 2);
      continue;
    }
    if (current === "'" || current === '"') {
      index = readQuoted(source, index, 1).end;
      continue;
    }
    if (current === '`') {
      index = readTemplate(source, index, 1, {}).end;
      continue;
    }
    if (current === '{') depth += 1;
    else if (current === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return index;
}

function decodeEscape(char) {
  switch (char) {
    case 'n':
      return '\n';
    case 'r':
      return '\r';
    case 't':
      return '\t';
    case '\\':
      return '\\';
    case "'":
      return "'";
    case '"':
      return '"';
    default:
      return char;
  }
}
