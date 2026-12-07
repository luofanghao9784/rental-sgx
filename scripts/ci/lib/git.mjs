import { spawnSync } from 'node:child_process';

export function gitText(repo, args) {
  const result = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || `git ${args.join(' ')} 失败`).trim());
  }
  return result.stdout;
}

export function gitOptional(repo, args) {
  const result = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) return null;
  return result.stdout;
}

export function showFile(repo, sha, filePath) {
  return gitOptional(repo, ['show', `${sha}:${filePath}`]);
}

export function pathExistsAt(repo, sha, filePath) {
  const result = spawnSync('git', ['-C', repo, 'cat-file', '-e', `${sha}:${filePath}`], {
    encoding: 'utf8',
  });
  return result.status === 0;
}
