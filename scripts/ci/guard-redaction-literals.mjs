import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { gitText, showFile } from './lib/git.mjs';
import { issue, warning } from './lib/report.mjs';
import { countRedactionLiterals } from './lib/source-text.mjs';

const SCAN_PREFIX = 'apps/api/src';
const EXCLUDED_FILE = 'packages/domain-rules/src/masked-placeholder.ts';

export function compareRedactionCounts(current, baselineFiles) {
  const failures = [];
  const warnings = [];
  const baseline = baselineFiles || {};
  for (const [file, count] of Object.entries(current)) {
    if (!(file in baseline)) {
      if (count > 0) {
        failures.push(issue('redaction-literal-new-file', `新文件含 ${count} 处星号字面量`, file, 1));
      }
      continue;
    }
    if (count > baseline[file]) {
      failures.push(issue('redaction-literal-increased', `从 ${baseline[file]} 增到 ${count}`, file, 1));
    } else if (count < baseline[file]) {
      warnings.push(
        warning('redaction-literal-decreased', `请同步下调基线（${baseline[file]} -> ${count}）`, file, 1),
      );
    }
  }
  for (const [file, count] of Object.entries(baseline)) {
    if (file in current || count <= 0) continue;
    warnings.push(warning('redaction-literal-decreased', `请同步下调基线（${count} -> 0）`, file, 1));
  }
  return { failures, warnings };
}

export function scanWorkingTree(repoRoot) {
  return scanDirectory(repoRoot, path.join(repoRoot, SCAN_PREFIX));
}

export function scanGitTree(repo, sha) {
  let listed = '';
  try {
    listed = gitText(repo, ['ls-tree', '-r', '--name-only', sha, SCAN_PREFIX]);
  } catch (error) {
    const message = String(error.message || error);
    if (message.includes('not a tree') || message.includes('exist') || message.includes('Not a valid object')) {
      return {};
    }
    throw error;
  }
  const counts = {};
  if (!listed.trim()) return counts;
  for (const file of listed.trim().split('\n')) {
    if (!shouldCountFile(file)) continue;
    const text = showFile(repo, sha, file);
    if (text == null) continue;
    const count = countRedactionLiterals(text);
    if (count > 0) counts[file] = count;
  }
  return counts;
}

function scanDirectory(repoRoot, directory) {
  const counts = {};
  let entries = [];
  try {
    entries = readdirSync(directory);
  } catch (error) {
    if (error && error.code === 'ENOENT') return counts;
    throw error;
  }
  for (const entry of entries) {
    const absolute = path.join(directory, entry);
    if (statSync(absolute).isDirectory()) {
      Object.assign(counts, scanDirectory(repoRoot, absolute));
      continue;
    }
    const relative = path.relative(repoRoot, absolute).split(path.sep).join('/');
    if (!shouldCountFile(relative)) continue;
    const count = countRedactionLiterals(readFileSync(absolute, 'utf8'));
    if (count > 0) counts[relative] = count;
  }
  return counts;
}

function shouldCountFile(file) {
  if (!file.endsWith('.ts')) return false;
  if (!file.startsWith(`${SCAN_PREFIX}/`)) return false;
  if (file.endsWith('.spec.ts') || file.endsWith('.test.ts')) return false;
  if (file.includes('/test/')) return false;
  if (file === EXCLUDED_FILE) return false;
  return true;
}
