import assert from 'node:assert/strict';
import test from 'node:test';
import { checkEmptyCommits, listNonMergeCommits } from '../guard-empty-commits.mjs';
import { makeRepo } from './fixtures.mjs';

test('有文件的提交通过', () => {
  const result = checkEmptyCommits([{ sha: 'abc', subject: '改文档', files: ['README.md'] }]);
  assert.deepEqual(result.failures, []);
});

test('没有任何文件改动的提交失败', () => {
  const result = checkEmptyCommits([{ sha: 'abc123', subject: '空提交', files: [] }]);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].rule, 'empty-commit');
  assert.match(result.failures[0].message, /abc123/);
  assert.match(result.failures[0].message, /空提交/);
});

test('临时仓库里的空提交会被 git 记录识别', () => {
  const repo = makeRepo();
  try {
    repo.write('README.md', '有内容\n');
    const base = repo.commit('初始');
    repo.git(['commit', '--allow-empty', '-m', '空提交']);
    const head = repo.git(['rev-parse', 'HEAD']).trim();
    const commits = listNonMergeCommits(repo.dir, base, head);
    const result = checkEmptyCommits(commits);
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].rule, 'empty-commit');
  } finally {
    repo.cleanup();
  }
});
