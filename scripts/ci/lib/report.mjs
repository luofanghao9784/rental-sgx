import { appendFileSync } from 'node:fs';

export function issue(rule, message, file = '', line = 1) {
  return { level: 'error', rule, message, file, line };
}

export function warning(rule, message, file = '', line = 1) {
  return { level: 'warning', rule, message, file, line };
}

export function emitReport(failures, warnings) {
  const expectationWarnings = warnings.filter((item) => item.rule === 'expectation-changed');
  const weakWarnings = warnings.filter((item) => item.rule === 'weak-assertion-added');
  const otherWarnings = warnings.filter(
    (item) => item.rule !== 'expectation-changed' && item.rule !== 'weak-assertion-added',
  );
  const sections = [];
  if (expectationWarnings.length > 0) {
    const lines = ['## 期望值变更清单', ''];
    for (const item of expectationWarnings) {
      const text = `${item.file}:${item.line} ${item.message}`;
      console.log(`::warning file=${item.file},line=${item.line}::期望值变更 ${item.message}`);
      lines.push(`- ${text}`);
    }
    sections.push(lines.join('\n'));
    console.log(lines.join('\n'));
  }
  if (weakWarnings.length > 0) {
    const lines = ['## 弱断言提示', ''];
    for (const item of weakWarnings) {
      const text = `${item.file}:${item.line} ${item.message}`;
      console.log(`::warning file=${item.file},line=${item.line}::弱断言 ${item.message}`);
      lines.push(`- ${text}`);
    }
    sections.push(lines.join('\n'));
    console.log(lines.join('\n'));
  }
  if (sections.length > 0) writeSummary(sections.join('\n\n'));
  for (const item of otherWarnings) {
    console.log(`::warning file=${item.file},line=${item.line}::${item.rule} ${item.message}`);
  }
  for (const item of failures) {
    const location = item.file ? `${item.file}:${item.line || 1} ` : '';
    console.error(`${item.rule} ${location}${item.message}`);
  }
}

function writeSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  appendFileSync(file, `${markdown}\n`);
}
