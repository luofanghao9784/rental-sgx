import { matchesAny } from './lib/glob.mjs';
import { issue } from './lib/report.mjs';

/**
 * 时光序的冻结清单（交接文档 §10 工程红线）：
 * - .github 目录：流程与模板本身
 * - scripts/ci 目录与脱敏字面量基线：守卫与基线
 * - eslint 配置、vitest 配置：测试与检查配置
 * - 统一响应包 / Prisma 写入口 / 会话上下文 / 金额与脱敏工具函数：一旦改动会波及所有业务
 */
export const FROZEN_GLOBS = [
  '.github/**',
  'scripts/ci/**',
  '**/redaction-literals.json',
  'eslint.config.mjs',
  '**/vitest*.config.*',
  'apps/api/src/common/http-envelope.ts',
  'apps/api/src/common/prisma.service.ts',
  'apps/web/src/lib/auth-session.ts',
  'packages/domain-rules/src/money.ts',
  'packages/domain-rules/src/masked-placeholder.ts',
];

/**
 * 引导模式只放过「仓库里第一次落地流程文件」这一类，其余冻结文件照常拦截。
 * base 上还没有 scripts/ci/run-guards.mjs 时才会进入引导模式。
 */
export const BOOTSTRAP_FROZEN_ALLOW = ['scripts/ci/**', '.github/**'];

/**
 * 只增不减：测试目录里可以加断言，不允许删断言行（对应「不放宽断言」红线）。
 * 需要删除时走 scripts/ci/allowlist.json 豁免，豁免必须由负责人批准。
 */
export const APPEND_ONLY_GLOBS = ['apps/*/test/**', 'packages/*/test/**', 'scripts/*/__tests__/**'];

const ASSERTION_LINE =
  /\b(?:expect|assert)\s*[(.]|\b(?:toBe|toEqual|toStrictEqual|toMatchObject|toHaveLength|toThrow)\s*\(/;

/**
 * changes: { path, oldPath, status, hunks }
 * allowlist 必须来自 base，不能来自 head。
 */
export function checkProtectedFiles({ changes, bootstrap = false, allowlist = [], today }) {
  const failures = [];
  for (const change of changes) {
    const paths = [change.path, change.oldPath].filter(Boolean);
    for (const filePath of paths) {
      if (!matchesAny(FROZEN_GLOBS, filePath)) continue;
      if (bootstrap && matchesAny(BOOTSTRAP_FROZEN_ALLOW, filePath)) continue;
      // 引导模式下，仓库里第一次落地的冻结文件放行；base 上已存在的冻结文件被改动仍然拦截。
      if (bootstrap && change.status === 'A') continue;
      if (isAllowed(allowlist, filePath, 'frozen-file', today)) continue;
      failures.push(issue('frozen-file', '冻结文件出现改动', filePath, 1));
    }
    if (!change.path || !matchesAny(APPEND_ONLY_GLOBS, change.path)) continue;
    for (const hunk of change.hunks || []) {
      for (const removed of hunk.removed) {
        if (!ASSERTION_LINE.test(removed.text)) continue;
        if (isAllowed(allowlist, change.path, 'append-only-assertion-deleted', today)) continue;
        failures.push(
          issue('append-only-assertion-deleted', '只增不减文件删除了断言行', change.path, removed.line),
        );
      }
    }
  }
  return { failures, warnings: [] };
}

export function isAllowed(allowlist, filePath, rule, today) {
  const current = today || new Date().toISOString().slice(0, 10);
  return allowlist.some((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    if (!entry.path || !entry.rule || !entry.reason || !entry.approvedBy) return false;
    if (entry.prNumber == null || entry.prNumber === '') return false;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(entry.expires || ''))) return false;
    if (String(entry.expires) < current) return false;
    if (entry.rule !== rule) return false;
    return matchesAny([entry.path], filePath);
  });
}
