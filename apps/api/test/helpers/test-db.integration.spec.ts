import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_BUSINESS_DATE, createFixedClock, isMaskedPlaceholder, toDecimal, toMoneyStr, toRateStr,
} from '../../../../packages/domain-rules/src';
import { assertSafeTestDatabaseUrl, createTestDb, type TestDbContext } from './test-db';
import {
  TEST_DATA_PREFIX, createAuditLog, createBill, createBuilding, createCheckoutWithApprovals, createCohabitant,
  createCollection, createContract, createFactoryContext, createFileAsset, createProject, createRoom, createStaffUser, createTenant,
} from '../factories';

const TEST_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';

describe('X-3-6 真库生命周期 test-db 与 12 类确定性数据工厂', () => {
  let db: TestDbContext;
  beforeAll(async () => { db = await createTestDb(); });
  afterEach(async () => { await db.resetData(); });
  afterAll(async () => { await db.dispose(); });

  it('assertSafeTestDatabaseUrl 拒绝非测试库、生产库与远程主机 URL', () => {
    expect(() => assertSafeTestDatabaseUrl('')).toThrow();
    expect(() => assertSafeTestDatabaseUrl('mysql://sgx_app:pw@127.0.0.1:3306/rental_sgx_test')).toThrow();
    expect(() => assertSafeTestDatabaseUrl('postgresql://sgx_app:pw@127.0.0.1:5432/rental_sgx')).toThrow();
    expect(() => assertSafeTestDatabaseUrl('postgresql://sgx_app:pw@prod-db.internal:5432/rental_sgx_test')).toThrow();
    assertSafeTestDatabaseUrl(TEST_URL);
    expect(TEST_URL.includes('_test')).toBe(true);
  });

  it('连接 sgx_app 角色且 resetData 用例间无串扰清理并保留 _prisma_migrations', async () => {
    const [identity] = await db.prisma.$queryRawUnsafe<Array<{ current_user: string; current_database: string }>>('SELECT current_user, current_database()');
    expect(identity.current_user).toBe('sgx_app');
    expect(identity.current_database).toBe('rental_sgx_test');
    expect(typeof db.prisma.$transaction).toBe('function');
    expect(typeof db.prisma.staffAccount.count).toBe('function');

    const ctx = createFactoryContext(db.prisma, createFixedClock());
    const project = await createProject(ctx);
    const staff = await createStaffUser(ctx, { projectIds: [project.id] });
    expect(await db.prisma.staffAccount.count()).toBe(1);
    expect(staff.username.startsWith('test_staff_')).toBe(true);

    const migrationsBefore = await db.prisma.$queryRawUnsafe<Array<{ count: bigint }>>('SELECT COUNT(*)::bigint AS count FROM _prisma_migrations');
    await db.resetData();
    expect(await db.prisma.staffAccount.count()).toBe(0);
    const migrationsAfter = await db.prisma.$queryRawUnsafe<Array<{ count: bigint }>>('SELECT COUNT(*)::bigint AS count FROM _prisma_migrations');
    expect(Number(migrationsAfter[0].count) >= 1).toBe(true);
    expect(migrationsAfter[0].count).toBe(migrationsBefore[0].count);
  });

  it('captureFailureSnapshot 仅输出脱敏最小摘要，不含明文手机号、姓名或密码哈希', async () => {
    const ctx = createFactoryContext(db.prisma, createFixedClock());
    const project = await createProject(ctx);
    await createStaffUser(ctx, { name: `${TEST_DATA_PREFIX}张三`, phone: '13812345678', projectIds: [project.id] });

    const snapshot = await db.captureFailureSnapshot('测试失败快照用例', { projectIds: [project.id] });
    expect(snapshot.caseName).toBe('测试失败快照用例');
    expect(snapshot.businessDate).toBe(DEFAULT_BUSINESS_DATE);
    expect(typeof snapshot.capturedAtUtc).toBe('string');
    const staffRows = snapshot.tables.staff_accounts;
    expect(staffRows).toHaveLength(1);
    expect(isMaskedPlaceholder(staffRows[0].nameMasked)).toBe(true);
    expect(isMaskedPlaceholder(staffRows[0].phoneMasked, { normalizedPhone: true })).toBe(true);
    expect(staffRows[0].passwordHash).toBe(undefined);
    expect(staffRows[0].nameCipher).toBe(undefined);
    expect(staffRows[0].phoneCipher).toBe(undefined);
    const serialized = JSON.stringify(snapshot);
    expect(serialized.includes('13812345678')).toBe(false);
    expect(serialized.includes(`${TEST_DATA_PREFIX}张三`)).toBe(false);
  });

  it('12 类确定性数据工厂全部就绪、自动补齐父级、金额走 Decimal 且带「测试-勿用」前缀', async () => {
    const ctx = createFactoryContext(db.prisma, createFixedClock());
    const project = await createProject(ctx);
    const building = await createBuilding(ctx, { projectId: project.id });
    const room = await createRoom(ctx, { projectId: project.id, buildingId: building.id });
    const staff = await createStaffUser(ctx, { projectIds: [project.id] });
    const tenant = await createTenant(ctx, { projectId: project.id });
    const cohabitant = await createCohabitant(ctx, { tenantId: tenant.id });
    const contract = await createContract(ctx, { roomId: room.id, tenantId: tenant.id });
    const bill = await createBill(ctx, { contractId: contract.id });
    const collection = await createCollection(ctx, { billId: bill.id, contractId: contract.id });
    const checkout = await createCheckoutWithApprovals(ctx, { contractId: contract.id });
    const fileAsset = await createFileAsset(ctx, { projectId: project.id, roomId: room.id });
    const auditLog = await createAuditLog(ctx, { projectId: project.id, actorId: staff.id });

    expect(project.name.startsWith(TEST_DATA_PREFIX)).toBe(true);
    expect(building.name.startsWith(TEST_DATA_PREFIX)).toBe(true);
    expect(building.projectId).toBe(project.id);
    expect(room.code.startsWith(TEST_DATA_PREFIX)).toBe(true);
    expect(room.buildingId).toBe(building.id);
    expect(room.area).toBe(toMoneyStr('25.00'));
    expect(room.monthlyRent).toBe(toMoneyStr('1200.00'));
    expect(staff.name.startsWith(TEST_DATA_PREFIX)).toBe(true);
    expect(tenant.name.startsWith(TEST_DATA_PREFIX)).toBe(true);
    expect(cohabitant.name.startsWith(TEST_DATA_PREFIX)).toBe(true);
    expect(cohabitant.tenantId).toBe(tenant.id);
    expect(contract.depositAmount).toBe(toMoneyStr('1000.00'));
    expect(contract.earnestAmount).toBe(toMoneyStr('500.00'));
    expect(contract.overdueDailyRate).toBe(toRateStr('0.0200'));
    expect(contract.startDate).toBe(DEFAULT_BUSINESS_DATE);
    expect(bill.amount).toBe(toMoneyStr('3600.00'));
    expect(bill.version).toBe(0);
    expect(collection.amount).toBe(toMoneyStr('3600.00'));
    expect(collection.idempotencyKey.length >= 16).toBe(true);
    expect(checkout.approvalNodes).toHaveLength(4);
    expect(checkout.approvalNodes.map((n) => n.roleCode)).toStrictEqual(['LEASING', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER', 'FINANCE']);
    expect(checkout.cleaningFee).toBe(toMoneyStr(toDecimal('25.00').mul('5.00')));
    expect(fileAsset.fileName.startsWith(TEST_DATA_PREFIX)).toBe(true);
    expect(auditLog.summary.startsWith(TEST_DATA_PREFIX)).toBe(true);
    expect(auditLog.deltaAmount).toBe(toMoneyStr('0.00'));
  });
});
