import { issue } from './lib/report.mjs';

/** 与 .github/pull_request_template.md 一一对应，改一处必须同时改另一处。 */
export const REQUIRED_HEADINGS = [
  '## 变更范围',
  '## 金额与账期核对',
  '## 权限与租户隔离',
  '## 脱敏与假数据',
  '## 测试与自检',
  '## 风险与回滚',
];

/** 自检清单小节：必须非空，且不能留未勾选条目。 */
export const CHECKLIST_HEADING = '## 测试与自检';

export function checkPrDescription({ eventName, author, body }) {
  if (eventName !== 'pull_request') return { failures: [], warnings: [] };
  if (isDependabot(author)) return { failures: [], warnings: [] };
  const failures = [];
  const text = body ?? '';
  if (!firstContentLine(text).match(/^Closes\s+#\d+$/i)) {
    failures.push(issue('pr-closes-missing', '正文第一行必须是 Closes #<issue 编号>'));
  }
  for (const heading of REQUIRED_HEADINGS) {
    if (sectionBody(text, heading) == null) {
      failures.push(issue('pr-heading-missing', `缺少二级标题 ${heading}`));
    }
  }
  const checklist = sectionBody(text, CHECKLIST_HEADING);
  if (checklist != null && checklist.trim() === '') {
    failures.push(issue('pr-checklist-empty', `${CHECKLIST_HEADING} 小节是空的`));
  }
  if (checklist != null && checklist.includes('- [ ]')) {
    failures.push(issue('pr-checklist-unchecked', `${CHECKLIST_HEADING} 里还有未勾选的条目`));
  }
  return { failures, warnings: [] };
}

export function firstContentLine(markdown) {
  const line = String(markdown)
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item !== '');
  return line || '';
}

export function isDependabot(author) {
  const name = String(author || '').toLowerCase();
  return name === 'dependabot[bot]' || name === 'dependabot' || name.startsWith('dependabot');
}

export function sectionBody(markdown, heading) {
  const lines = String(markdown).split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith('## ')) {
      end = index;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n');
}
