import { expect, test, type Page } from '@playwright/test';

function attachErrorCollectors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console: ${msg.text()}`);
    }
  });
  return errors;
}

test('登录页日/夜双模式自动跟随系统、持久化与原型角色进入工作台', async ({ browser }) => {
  const lightContext = await browser.newContext({ colorScheme: 'light' });
  const lightPage = await lightContext.newPage();
  const lightErrors = attachErrorCollectors(lightPage);

  await lightPage.goto('/login');
  await expect(lightPage.locator('.sgx-login')).toHaveAttribute('data-login-theme', 'day');
  await lightPage.getByTestId('login-theme-night').click();
  await expect(lightPage.locator('.sgx-login')).toHaveAttribute('data-login-theme', 'night');
  await lightPage.reload();
  await expect(lightPage.locator('.sgx-login')).toHaveAttribute('data-login-theme', 'night');
  expect(lightErrors).toEqual([]);
  await lightContext.close();

  const darkContext = await browser.newContext({ colorScheme: 'dark' });
  const darkPage = await darkContext.newPage();
  const darkErrors = attachErrorCollectors(darkPage);

  await darkPage.goto('/login');
  await expect(darkPage.locator('.sgx-login')).toHaveAttribute('data-login-theme', 'night');
  await darkPage.getByTestId('login-switch-roles').click();
  await expect(darkPage.getByTestId('role-card-LEASING')).toBeVisible();
  await expect(darkPage.getByTestId('role-card-CLIENT_READONLY')).toHaveAttribute('aria-disabled', 'true');
  await darkPage.getByTestId('login-role-enter').click();
  await expect(darkPage).toHaveURL(/\/dashboard$/);
  expect(darkErrors).toEqual([]);
  await darkContext.close();
});

test('项目页累计移交面积台账、双口径出租率、负面积拦截与批次登记（线 A）', async ({ page }) => {
  const errors = attachErrorCollectors(page);
  await page.goto('/projects');

  await expect(page.getByTestId('handover-ledger-panel')).toBeVisible();
  await expect(page.getByTestId('cumulative-handover-area').getByText('32015.20 ㎡')).toBeVisible();
  await expect(page.getByTestId('occupancy-rate-ready').getByText('80.00%')).toBeVisible();
  await expect(page.getByTestId('occupancy-rate-total').getByText('21.43%')).toBeVisible();
  await expect(page.getByTestId('handover-batch-table').getByText('测试-勿用·批次-01')).toBeVisible();

  await page.getByLabel('移交面积').fill('-10.00');
  await page.getByTestId('handover-submit').click();
  await expect(page.getByTestId('handover-error')).toHaveText('移交面积不能为负数');
  await expect(page.getByTestId('cumulative-handover-area').getByText('32015.20 ㎡')).toBeVisible();

  await page.getByLabel('批次号').fill('测试-勿用·批次-E2E');
  await page.getByLabel('移交日期').fill('2027-01-15');
  await page.getByLabel('移交面积').fill('100.50');
  await page.getByTestId('handover-submit').click();
  await expect(page.getByTestId('cumulative-handover-area').getByText('32115.70 ㎡')).toBeVisible();
  await expect(page.getByTestId('handover-batch-table').getByText('测试-勿用·批次-E2E')).toBeVisible();
  expect(errors).toEqual([]);
});

test('房间详情页配完准入、RQ-003 面积×单价试算、三重上限拦截与审计时间轴（线 A + 线 D）', async ({ page }) => {
  const errors = attachErrorCollectors(page);
  await page.goto('/rooms/15-01-04');

  await expect(page.getByTestId('room-pricing-panel')).toBeVisible();
  await expect(page.getByTestId('room-pricing-submit')).toBeDisabled();
  await expect(page.getByTestId('audit-timeline').getByText('房间建档初始化')).toBeVisible();
  await expect(page.getByTestId('audit-timeline').locator('time').first()).toHaveText('2026-12-08 09:00:00 (+08:00)');

  await page.getByTestId('room-unit-price-input').fill('15.99');
  await expect(page.getByTestId('pricing-violation-PRICING_UNIT_PRICE_OUT_OF_RANGE')).toBeVisible();
  await page.getByTestId('room-unit-price-input').fill('18.01');
  await expect(page.getByTestId('pricing-violation-PRICING_UNIT_PRICE_OUT_OF_RANGE')).toBeVisible();

  await page.getByTestId('furnishing-complete-all').click();
  await page.getByTestId('room-unit-price-input').fill('16.00');
  await expect(page.getByTestId('room-pricing-preview-rent')).toHaveText('试算月租：¥1,200.00');
  await expect(page.getByTestId('room-pricing-submit')).toBeEnabled();
  await page.getByTestId('room-pricing-submit').click();

  await expect(page.getByTestId('room-detail-rent')).toHaveText('¥1,200.00');
  await expect(page.getByTestId('room-detail-status')).toHaveText('可租');
  await expect(page.getByTestId('audit-timeline').getByText('房间租金定价提交')).toBeVisible();
  await expect(page.getByTestId('audit-timeline').getByText('金额差：+1200.00 元')).toBeVisible();
  expect(errors).toEqual([]);
});

test('顶栏通知中心抽屉筛选、状态恢复展示与告警确认交互（线 D）', async ({ page }) => {
  const errors = attachErrorCollectors(page);
  await page.goto('/dashboard');

  await expect(page.getByTestId('notification-bell-button')).toBeVisible();
  await expect(page.getByTestId('notification-bell-badge')).toHaveText('1');
  await page.getByTestId('notification-bell-button').click();

  const drawer = page.getByTestId('notification-center-drawer');
  await expect(drawer).toBeVisible();
  const viewport = page.viewportSize();
  const drawerBox = await drawer.boundingBox();
  expect(viewport !== null && drawerBox !== null && drawerBox.height >= viewport.height - 4).toBe(true);
  const backdropBox = await page.getByTestId('notification-drawer-backdrop').boundingBox();
  expect(viewport !== null && backdropBox !== null && backdropBox.height >= viewport.height - 4).toBe(true);
  const firstItemBox = await drawer.locator('[data-testid^="notification-item-"]').first().boundingBox();
  expect(viewport !== null && firstItemBox !== null && firstItemBox.y >= 80 && firstItemBox.y + firstItemBox.height <= viewport.height).toBe(true);
  await expect(drawer.locator('[data-testid^="notification-item-"]')).toHaveCount(3);

  await drawer.getByRole('button', { name: '已自动停止' }).click();
  await expect(drawer.getByText('已自动停止（状态恢复）')).toBeVisible();

  await drawer.getByRole('button', { name: '待处理告警' }).click();
  await drawer.getByRole('button', { name: '确认告警' }).click();
  await expect(page.getByTestId('notification-bell-badge')).toHaveCount(0);

  await drawer.getByRole('button', { name: '关闭通知中心' }).click();
  await expect(drawer).toHaveCount(0);
  expect(errors).toEqual([]);
});
