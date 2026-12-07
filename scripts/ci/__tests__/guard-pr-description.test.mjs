import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPrDescription } from '../guard-pr-description.mjs';
import { VALID_PR_BODY } from './fixtures.mjs';

test('六个标题齐全、首行 Closes、清单已勾选时通过', () => {
  const result = checkPrDescription({
    eventName: 'pull_request',
    author: 'someone',
    body: VALID_PR_BODY,
  });
  assert.deepEqual(result.failures, []);
});

test('push 事件和 dependabot 不检查描述', () => {
  assert.deepEqual(checkPrDescription({ eventName: 'push', author: 'someone', body: '' }).failures, []);
  assert.deepEqual(
    checkPrDescription({ eventName: 'pull_request', author: 'dependabot[bot]', body: '' }).failures,
    [],
  );
});

test('首行不是 Closes #<issue> 时失败', () => {
  const body = VALID_PR_BODY.replace('Closes #1', '关联 Issue #1');
  const result = checkPrDescription({ eventName: 'pull_request', author: 'someone', body });
  assert.equal(result.failures.some((item) => item.rule === 'pr-closes-missing'), true);
});

test('缺二级标题失败', () => {
  const body = VALID_PR_BODY.replace('## 风险与回滚', '## 其他');
  const result = checkPrDescription({ eventName: 'pull_request', author: 'someone', body });
  assert.equal(result.failures.some((item) => item.rule === 'pr-heading-missing'), true);
});

test('自检小节为空失败', () => {
  const body = VALID_PR_BODY.replace('- [x] 纯函数层已有对应用例\n', '');
  const result = checkPrDescription({ eventName: 'pull_request', author: 'someone', body });
  assert.equal(result.failures.some((item) => item.rule === 'pr-checklist-empty'), true);
});

test('自检里有未勾选条目失败', () => {
  const body = VALID_PR_BODY.replace('- [x] 纯函数层已有对应用例', '- [ ] 纯函数层已有对应用例');
  const result = checkPrDescription({ eventName: 'pull_request', author: 'someone', body });
  assert.equal(result.failures.some((item) => item.rule === 'pr-checklist-unchecked'), true);
});
