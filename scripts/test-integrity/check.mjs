/**
 * 独立的 Test integrity 防作弊检查。
 *
 * 在 scripts/ci/guard-test-integrity.mjs 已有规则之上，额外拦截：
 * - forbidden-fixme：测试相关文件新增 .fixme
 * - src-without-tests：有业务代码增删行，但整个 diff 没有新增/修改测试
 * - integrity-self-modified：改动本检查自身或其 workflow
 *
 * 唯一例外通道：PR 当前带有 approval label，且最后一次打这个 label 的是指定审批人。
 */
import { appendFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseNameStatus, parseUnifiedDiff } from '../ci/lib/diff.mjs';
import { gitText, showFile } from '../ci/lib/git.mjs';
import { issue, warning } from '../ci/lib/report.mjs';
import { checkTestIntegrity, isIntegrityPath } from '../ci/guard-test-integrity.mjs';

const SELF_GLOBS = [/^scripts\/test-integrity\//, /^\.github\/workflows\/test-integrity[^/]*\.yml$/];
const BUSINESS_DIR = /^(?:apps|packages)\/[^/]+\/src\//;
const SOURCE_EXTENSION = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const TEST_NAME = /\.(?:test|spec)\.[^/]+$/;
const NODE_TEST_DIR = /(?:^|\/)__tests__\//;

export function isTestPath(filePath) {
  if (!filePath) return false;
  if (isIntegrityPath(filePath)) return true;
  if (/^(?:apps|packages)\/[^/]+\/test\//.test(filePath)) return true;
  return NODE_TEST_DIR.test(filePath);
}

export function isBusinessSource(filePath) {
  if (!filePath) return false;
  if (!BUSINESS_DIR.test(filePath)) return false;
  if (!SOURCE_EXTENSION.test(filePath)) return false;
  if (TEST_NAME.test(filePath)) return false;
  if (NODE_TEST_DIR.test(filePath)) return false;
  return true;
}

export function isSelfPath(filePath) {
  if (!filePath) return false;
  return SELF_GLOBS.some((expression) => expression.test(filePath));
}

function fileHasLineChanges(file) {
  if (!Array.isArray(file.hunks)) return false;
  return file.hunks.some((hunk) => hunk.added.length > 0 || hunk.removed.length > 0);
}

function isTouchedStatus(status) {
  return status === 'A' || status === 'M' || status === 'R';
}

function addedLines(file) {
  const lines = [];
  for (const hunk of file.hunks || []) {
    for (const item of hunk.added) lines.push(item);
  }
  return lines;
}

/**
 * 纯函数：根据 diff 文件列表计算失败与警告。
 * labelApproved 为真时把所有失败降级成警告。
 */
export function evaluate({ files = [], labelApproved = false } = {}) {
  const fromGuard = checkTestIntegrity(files);
  const failures = [...fromGuard.failures];
  const warnings = [...fromGuard.warnings];
  const businessFiles = [];
  let testTouched = false;

  for (const file of files) {
    const paths = [file.path, file.oldPath].filter(Boolean);

    for (const item of addedLines(file)) {
      if (!paths.some((candidate) => isIntegrityPath(candidate))) continue;
      if (!/\.\s*fixme\b/.test(item.text)) continue;
      failures.push(issue('forbidden-fixme', '新增行出现 .fixme', file.path, item.line));
    }

    if (paths.some((candidate) => isSelfPath(candidate))) {
      failures.push(
        issue('integrity-self-modified', '本 PR 改动了 Test integrity 检查自身或其 workflow', file.path, 1),
      );
    }

    if (!isTouchedStatus(file.status)) continue;

    if (paths.some((candidate) => isTestPath(candidate))) testTouched = true;

    if (
      isBusinessSource(file.path) &&
      fileHasLineChanges(file) &&
      !businessFiles.includes(file.path)
    ) {
      businessFiles.push(file.path);
    }
  }

  if (businessFiles.length > 0 && !testTouched) {
    failures.push(
      issue(
        'src-without-tests',
        `以下业务代码有增删行，但整个 diff 没有新增或修改任何测试文件：${businessFiles.join(', ')}`,
        '',
        1,
      ),
    );
  }

  if (!labelApproved) return { failures, warnings, downgraded: [] };

  const downgraded = failures.map((item) => ({ ...item, level: 'warning', downgraded: true }));
  return { failures: [], warnings: [...warnings, ...downgraded], downgraded };
}

/**
 * 纯函数：PR 当前带有 label，且最后一次给它打 label 的 labeled 事件由 approver 触发。
 * labels: [{ name }]
 * events: [{ event, label: { name }, actor: { login }, created_at? }]
 */
export function decideLabel(labels, events, approver, label) {
  if (!label || !approver) return false;
  const normalizedLabel = String(label).toLowerCase();
  const current = (Array.isArray(labels) ? labels : []).some(
    (item) => item && String(item.name || '').toLowerCase() === normalizedLabel,
  );
  if (!current) return false;

  const labeled = (Array.isArray(events) ? events : [])
    .map((item, index) => ({ item, index }))
    .filter(
      ({ item }) =>
        item &&
        item.event === 'labeled' &&
        item.label &&
        String(item.label.name || '').toLowerCase() === normalizedLabel,
    )
    .sort((left, right) => {
      const leftTime = Date.parse(left.item.created_at || '');
      const rightTime = Date.parse(right.item.created_at || '');
      if (Number.isNaN(leftTime) || Number.isNaN(rightTime) || leftTime === rightTime) {
        return left.index - right.index;
      }
      return leftTime - rightTime;
    });

  if (labeled.length === 0) return false;
  const last = labeled[labeled.length - 1].item;
  const actor = last.actor && last.actor.login ? String(last.actor.login) : '';
  return actor.toLowerCase() === String(approver).toLowerCase();
}

function buildFiles(repo, base, head) {
  const diffText = gitText(repo, ['diff', '-M', '-U3', base, head]);
  const parsedFiles = parseUnifiedDiff(diffText);
  const byPath = new Map();
  for (const file of parsedFiles) {
    if (file.path) byPath.set(file.path, file);
    if (file.oldPath) byPath.set(file.oldPath, file);
  }
  const records = parseNameStatus(gitText(repo, ['diff', '-M', '-z', '--name-status', base, head]));
  return records
    .filter((record) => record.path || record.oldPath)
    .map((record) => {
      const parsed = byPath.get(record.path) || (record.oldPath ? byPath.get(record.oldPath) : null);
      const basePath = record.oldPath || record.path;
      return {
        path: record.path,
        oldPath: record.oldPath,
        status: record.status,
        baseSource: record.status === 'A' ? '' : showFile(repo, base, basePath) || '',
        headSource: record.status === 'D' ? '' : showFile(repo, head, record.path) || '',
        hunks: parsed?.hunks || [],
      };
    });
}

async function githubList(url, token) {
  const items = [];
  let next = url;
  let page = 0;
  while (next && page < 50) {
    const result = await fetch(next, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'sgx-test-integrity',
      },
    });
    if (!result.ok) throw new Error(`GitHub API ${result.status} ${next}`);
    const body = await result.json();
    if (Array.isArray(body)) items.push(...body);
    next = nextPage(result.headers.get('link'));
    page += 1;
  }
  return items;
}

function nextPage(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part.trim());
    if (match) return match[1];
  }
  return null;
}

async function resolveLabelApproval({ prNumber, repository, token, approver, label }) {
  if (!prNumber || !repository || !token) {
    return { approved: false, reason: '缺少 PR_NUMBER / GITHUB_REPOSITORY / GITHUB_TOKEN，按没有 label 处理' };
  }
  const root = `https://api.github.com/repos/${repository}/issues/${prNumber}`;
  try {
    const labels = await githubList(`${root}/labels?per_page=100`, token);
    const events = await githubList(`${root}/events?per_page=100`, token);
    const approved = decideLabel(labels, events, approver, label);
    return {
      approved,
      labels,
      events,
      reason: approved ? null : `当前 label 不满足例外条件（需要 ${approver} 最后一次打 ${label}）`,
    };
  } catch (error) {
    return {
      approved: false,
      reason: `查询 GitHub label 失败，按没有 label 处理：${error instanceof Error ? error.message : error}`,
    };
  }
}

function printResult(result) {
  for (const item of result.warnings) {
    const location = item.file ? `${item.file}:${item.line || 1}` : '';
    console.log(`[警告] ${item.rule} ${location} ${item.message}`.trim());
    console.log(`::warning file=${item.file || ''},line=${item.line || 1}::${item.rule} ${item.message}`);
  }
  for (const item of result.failures) {
    const location = item.file ? `${item.file}:${item.line || 1}` : '';
    console.error(`[失败] ${item.rule} ${location} ${item.message}`.trim());
    console.error(`::error file=${item.file || ''},line=${item.line || 1}::${item.rule} ${item.message}`);
  }
}

function writeSummary({ result, base, head, approval }) {
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryFile) return;
  const lines = ['## Test integrity', ''];
  lines.push(`- 比较范围：\`${base}\`..\`${head}\``);
  lines.push(`- 结果：${result.failures.length === 0 ? '通过' : '失败'}`);
  if (approval && approval.approved) {
    lines.push(`- 例外：已由 ${approval.login} 打 label \`${approval.label}\` 批准例外`);
  } else if (approval && approval.reason) {
    lines.push(`- 例外：未生效（${approval.reason}）`);
  }
  if (result.failures.length > 0) {
    lines.push('', '### 失败', '');
    for (const item of result.failures) {
      lines.push(`- \`${item.rule}\` ${item.file ? `${item.file}:${item.line || 1} ` : ''}${item.message}`);
    }
  }
  if (result.warnings.length > 0) {
    lines.push('', '### 警告', '');
    for (const item of result.warnings) {
      lines.push(`- \`${item.rule}\` ${item.file ? `${item.file}:${item.line || 1} ` : ''}${item.message}`);
    }
  }
  lines.push('');
  appendFileSync(summaryFile, `${lines.join('\n')}\n`);
}

export async function run(options = {}) {
  const env = options.env || process.env;
  const baseSha = String(env.BASE_SHA || '').trim();
  const headSha = String(env.HEAD_SHA || '').trim();
  if (!baseSha || !headSha) {
    throw new Error('必须设置 BASE_SHA 和 HEAD_SHA');
  }
  const repo = options.repo || env.GUARD_REPO || process.cwd();
  const base = gitText(repo, ['merge-base', baseSha, headSha]).trim();
  if (!/^[0-9a-f]{7,40}$/i.test(base)) throw new Error('无法计算 merge-base');

  const files = buildFiles(repo, base, headSha);
  const approver = env.APPROVER_LOGIN || 'luofanghao9784';
  const label = env.APPROVAL_LABEL || 'test-change-approved';
  const approval = options.labelApproved != null
    ? {
        approved: Boolean(options.labelApproved),
        login: options.labelApprover || approver,
        label,
        reason: options.labelApproved ? null : '当前 label 不满足例外条件',
      }
    : await resolveLabelApproval({
        prNumber: String(env.PR_NUMBER || '').trim(),
        repository: String(env.GITHUB_REPOSITORY || '').trim(),
        token: String(env.GITHUB_TOKEN || '').trim(),
        approver,
        label,
      });
  if (approval.approved) approval.login = approval.login || approver;

  const result = evaluate({ files, labelApproved: approval.approved });
  printResult(result);
  if (approval.approved) {
    console.log(`已由 ${approval.login} 打 label 批准例外（${label}）`);
  } else if (approval.reason) {
    console.log(`例外未生效：${approval.reason}`);
  }
  writeSummary({ result, base, head: headSha, approval });

  const code = result.failures.length === 0 ? 0 : 1;
  console.log(`TEST_INTEGRITY_EXIT=${code}`);
  return { ...result, code, base, head: headSha, approval };
}

function isDirectRun() {
  const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
  const self = fileURLToPath(import.meta.url);
  if (entry === self) return true;
  try {
    return entry !== '' && realpathSync(entry) === realpathSync(self);
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  try {
    const result = await run();
    process.exitCode = result.code;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    console.log('TEST_INTEGRITY_EXIT=1');
    process.exitCode = 1;
  }
}