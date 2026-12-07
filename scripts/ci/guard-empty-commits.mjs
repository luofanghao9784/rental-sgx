import { gitText } from './lib/git.mjs';
import { issue } from './lib/report.mjs';

export function checkEmptyCommits(commits) {
  const failures = [];
  for (const commit of commits) {
    if (commit.files && commit.files.length > 0) continue;
    failures.push(issue('empty-commit', `${commit.sha} ${commit.subject || ''}`.trim()));
  }
  return { failures, warnings: [] };
}

export function listNonMergeCommits(repo, base, head) {
  const raw = gitText(repo, ['rev-list', '--no-merges', `${base}..${head}`]).trim();
  if (!raw) return [];
  return raw.split('\n').filter(Boolean).map((sha) => {
    const subject = gitText(repo, ['log', '-1', '--format=%s', sha]).trim();
    const names = gitText(repo, ['diff-tree', '--no-commit-id', '--name-only', '-r', sha]).trim();
    return {
      sha,
      subject,
      files: names ? names.split('\n').filter(Boolean) : [],
    };
  });
}
