/** 只支持 * 与 **，不引入依赖。路径使用 /。 */
export function globMatch(pattern, filePath) {
  const normalizedPattern = pattern.replace(/\\/g, '/');
  const normalizedPath = filePath.replace(/\\/g, '/');
  let expression = '^';
  let index = 0;
  while (index < normalizedPattern.length) {
    if (normalizedPattern.startsWith('**/', index)) {
      expression += '(?:.*/)?';
      index += 3;
      continue;
    }
    if (normalizedPattern.startsWith('**', index)) {
      expression += '.*';
      index += 2;
      continue;
    }
    if (normalizedPattern[index] === '*') {
      expression += '[^/]*';
      index += 1;
      continue;
    }
    const char = normalizedPattern[index];
    if ('\\^$+?.()|{}[]'.includes(char)) expression += `\\${char}`;
    else expression += char;
    index += 1;
  }
  expression += '$';
  return new RegExp(expression).test(normalizedPath);
}

export function matchesAny(patterns, filePath) {
  return patterns.some((pattern) => globMatch(pattern, filePath));
}
