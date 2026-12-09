import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskIdCard, maskName, maskPhone } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogWriter } from '../../src/audit/audit-log.writer';
import { encryptPii } from '../../src/auth/auth-crypto';
import { PrismaService } from '../../src/common/prisma.service';
import { DomainHttpException } from '../../src/common/http-envelope';
import { HousingFilingExportService } from '../../src/contracts/housing-filing-export.service';
import type { UnifiedActorContext } from '../../src/external-auth/external-auth.constants';

const MIGRATOR_URL = process.env.TEST_MIGRATOR_DATABASE_URL ?? 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_export_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const PROJECT_ID = '11111111-2222-4333-8444-555555555219';
const MISSING_PROJECT_ID = '11111111-2222-4333-8444-555555555299';
const BUILDING_ID = '22222222-3333-4444-8555-666666666219';
const ROOM_IDS = ['33333333-4444-4555-8666-777777777219', '33333333-4444-4555-8666-777777777220', '33333333-4444-4555-8666-777777777221'];
const HOUSEHOLD_IDS = ['44444444-5555-4666-8777-888888888219', '44444444-5555-4666-8777-888888888220', '44444444-5555-4666-8777-888888888221'];
const TENANT_IDS = ['55555555-6666-4777-8888-999999999219', '55555555-6666-4777-8888-999999999220', '55555555-6666-4777-8888-999999999221'];
const STAFF_ID = '66666666-7777-4888-8999-111111111219';
const ENTRUST_PARTY_ID = '77777777-8888-4999-8111-222222222219';
const CONTRACT_IDS = ['88888888-9999-4111-8222-333333333219', '88888888-9999-4111-8222-333333333220', '88888888-9999-4111-8222-333333333221'];
const BUILDING_NAME = '测试-勿用-楼栋219';
const HEADER = '合同编号,楼栋,房间号,承租人姓名,承租人证件号,承租人手机号,签约日期,起租日,到期日,月租金,住建备案状态,住建备案号';
const PLAIN_NAMES = ['测试-勿用-租客219A', '测试-勿用-租客219B', '测试-勿用-租客219C'];
const PLAIN_ID_CARDS = ['110101199001012199', '110101199001012200', '110101199001012201'];
const PLAIN_PHONES = ['13800138219', '13800138220', '13800138221'];

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

const internalActor = (overrides: Partial<UnifiedActorContext> = {}): UnifiedActorContext => ({
  actorType: 'INTERNAL_STAFF', actorId: STAFF_ID, staffId: STAFF_ID, sessionId: 'session-test-219', roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: [], ...overrides,
});
const externalActor = (overrides: Partial<UnifiedActorContext> = {}): UnifiedActorContext => ({
  actorType: 'EXTERNAL_SUBJECT', actorId: '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0219', sessionId: 'session-external-219', roles: ['CLIENT_READONLY'],
  projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] }, permissions: [],
  externalSubjectType: 'CLIENT_READONLY', tenantProfileId: null, entrustPartyId: null, ...overrides,
});

const expectDomainError = async (promise: Promise<unknown>, status: number, code: string): Promise<void> => {
  const caught = await promise.then(
    () => { throw new Error('预期抛出 DomainHttpException，但实际成功'); },
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(DomainHttpException);
  expect((caught as DomainHttpException).getStatus()).toBe(status);
  expect((caught as DomainHttpException).errorCode).toBe(code);
};

let admin: PrismaClient;
let prisma: PrismaService;
let service: HousingFilingExportService;
const clock = createFixedClock('2026-12-08');

const contractData = (index: number, status: 'PENDING_ENTRY' | 'FILED' | 'ENTERED', signDate: string, filingNo: string | null) => ({
  id: CONTRACT_IDS[index], contractNo: '测试-勿用-C-219-000' + (index + 1), projectId: PROJECT_ID, roomId: ROOM_IDS[index],
  tenantRefId: TENANT_IDS[index], entrustPartyId: ENTRUST_PARTY_ID, leaseMode: 'INDIVIDUAL' as const, lessorNameSnapshot: '美寓租行家',
  signDate: new Date(signDate), startDate: new Date(signDate), endDate: new Date('2027-12-08'),
  monthlyRent: new Prisma.Decimal('993.00'), unitPrice: new Prisma.Decimal('16.55'), leaseTermMonths: 12,
  paymentMethod: 'QUARTERLY' as const, payAheadDays: 15, depositAmount: new Prisma.Decimal('1000.00'),
  overdueDailyRate: new Prisma.Decimal('0.0200'), terminationOverdueDays: 10, depositRefundDays: 7,
  roundPartialMonthUp: true, parameterConfigVersion: 1, status: 'ACTIVE' as const, housingFilingStatus: status,
  housingFilingNo: filingNo, version: 0,
});

beforeAll(async () => {
  admin = new PrismaClient({ datasources: { db: { url: MIGRATOR_URL } } });
  await admin.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await admin.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: API_ROOT, env: { ...process.env, DATABASE_URL: withSchema(MIGRATOR_URL, SCHEMA_NAME) }, stdio: 'pipe',
  });
  prisma = new PrismaService({ datasources: { db: { url: withSchema(MIGRATOR_URL, SCHEMA_NAME) } } });
  await prisma.$connect();
  service = new HousingFilingExportService(prisma, new AuditLogWriter(prisma, clock), clock);
  await prisma.project.create({ data: { id: PROJECT_ID, code: '测试-勿用-P219', name: '测试-勿用-项目219', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') } });
  await prisma.building.create({ data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B219', name: BUILDING_NAME, floorCount: 5, roomsPerFloor: 6 } });
  for (let i = 0; i < 3; i += 1) {
    await prisma.room.create({ data: { id: ROOM_IDS[i], projectId: PROJECT_ID, buildingId: BUILDING_ID, roomNumber: '测试-勿用-R219-' + i, floor: 1, unitNo: i + 1, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal('60.00') } });
    await prisma.tenantHousehold.create({ data: { id: HOUSEHOLD_IDS[i], projectId: PROJECT_ID, householdKeyCipher: '测试-勿用-户口簿-cipher-219-' + i, householdBlindIndex: '测试-勿用-hh-219-' + i } });
    await prisma.tenant.create({ data: {
      id: TENANT_IDS[i], projectId: PROJECT_ID, householdId: HOUSEHOLD_IDS[i], archiveLabel: '测试-勿用-租客-219-' + i,
      nameCipher: encryptPii(PLAIN_NAMES[i]), nameBlindIndex: '测试-勿用-name-219-' + i,
      idCardCipher: encryptPii(PLAIN_ID_CARDS[i]), idCardBlindIndex: '测试-勿用-idcard-219-' + i,
      phoneCipher: encryptPii(PLAIN_PHONES[i]), phoneBlindIndex: '测试-勿用-phone-219-' + i,
      gender: 'FEMALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: '测试-勿用-城市',
      ownsHighTechZoneProperty: false, emergencyNameCipher: 'cipher-emergency-219', emergencyPhoneCipher: 'cipher-emergency-phone-219',
      emergencyRelation: '父母', stage: 'APPROVED',
    } });
  }
  await prisma.entrustParty.create({ data: { id: ENTRUST_PARTY_ID, oralName: '贵州科学城产业集团', agreementPartyName: '贵阳高新智慧运营管理有限公司' } });
  await prisma.contract.create({ data: contractData(0, 'PENDING_ENTRY', '2026-12-08', null) });
  await prisma.contract.create({ data: contractData(1, 'FILED', '2026-12-09', '黔建备测试-勿用-219-01') });
  await prisma.contract.create({ data: contractData(2, 'ENTERED', '2026-12-10', '黔建备测试-勿用-219-02') });
});

afterAll(async () => {
  await prisma?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await admin.$disconnect();
  }
});

beforeEach(() => {
  clock.reset();
});

describe('RQ-006 §6.1/AC-3 住建备案脱敏 CSV 导出真 PG 集成', () => {
  it('内部导出：固定列集、全量 PII 脱敏、金额与日期快照、读访问审计', async () => {
    const result = await service.exportHousingFiling(PROJECT_ID, {}, internalActor(), 'req-x1');
    expect(result.fileName).toBe('housing-filing-export-2026-12-08.csv');
    expect(result.rowCount).toBe(3);
    expect(result.content.startsWith('\uFEFF')).toBe(true);
    const lines = result.content.replace('\uFEFF', '').trimEnd().split('\n');
    expect(lines[0]).toBe(HEADER);
    expect(lines).toHaveLength(4);
    for (let i = 0; i < 3; i += 1) {
      expect(result.content).toContain(maskName(PLAIN_NAMES[i]));
      expect(result.content).toContain(maskIdCard(PLAIN_ID_CARDS[i]));
      expect(result.content).toContain(maskPhone(PLAIN_PHONES[i]));
      expect(result.content).not.toContain(PLAIN_NAMES[i]);
      expect(result.content).not.toContain(PLAIN_ID_CARDS[i]);
      expect(result.content).not.toContain(PLAIN_PHONES[i]);
    }
    expect(result.content).toContain('993.00');
    expect(result.content).toContain('2026-12-08');
    expect(result.content).toContain('测试-勿用-C-219-0001');
    expect(result.content).toContain('黔建备测试-勿用-219-01');
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'contract:housing_filing_export' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ resourceType: 'PROJECT', resourceId: PROJECT_ID, projectId: PROJECT_ID, actorType: 'INTERNAL_STAFF', outcome: 'SUCCESS' });
  });

  it('状态与签约日期过滤、空数据集仅表头、非法日期区间 400', async () => {
    const filed = await service.exportHousingFiling(PROJECT_ID, { status: 'FILED' }, internalActor(), 'req-x2');
    expect(filed.rowCount).toBe(1);
    expect(filed.content).toContain('测试-勿用-C-219-0002');
    expect(filed.content).not.toContain('测试-勿用-C-219-0001');
    const ranged = await service.exportHousingFiling(PROJECT_ID, { signDateFrom: '2026-12-09', signDateTo: '2026-12-10' }, internalActor(), 'req-x3');
    expect(ranged.rowCount).toBe(2);
    const empty = await service.exportHousingFiling(PROJECT_ID, { signDateFrom: '2026-12-20', signDateTo: '2026-12-31' }, internalActor(), 'req-x4');
    expect(empty.rowCount).toBe(0);
    expect(empty.content).toBe('\uFEFF' + HEADER + '\n');
    await expectDomainError(service.exportHousingFiling(PROJECT_ID, { signDateFrom: '2026-12-20', signDateTo: '2026-12-01' }, internalActor(), 'req-x5'), 400, 'VALIDATION_ERROR');
  });

  it('权限与项目隔离：FINANCE/BM/TENANT 403、CLIENT_READONLY 放行、缺失项目 404、未认证 401', async () => {
    await expectDomainError(service.exportHousingFiling(PROJECT_ID, {}, internalActor({ roles: ['FINANCE'] }), 'req-y1'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.exportHousingFiling(PROJECT_ID, {}, internalActor({ roles: ['BUSINESS_MANAGER'] }), 'req-y2'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.exportHousingFiling(PROJECT_ID, {}, externalActor({ roles: ['TENANT'], externalSubjectType: 'TENANT', tenantProfileId: TENANT_IDS[0] }), 'req-y3'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.exportHousingFiling(MISSING_PROJECT_ID, {}, internalActor(), 'req-y4'), 404, 'PROJECT_NOT_FOUND');
    await expectDomainError(service.exportHousingFiling(PROJECT_ID, {}, undefined, 'req-y5'), 401, 'AUTH_UNAUTHORIZED');
    const before = await prisma.auditLog.count({ where: { actionCode: 'contract:housing_filing_export' } });
    const external = await service.exportHousingFiling(PROJECT_ID, {}, externalActor(), 'req-y6');
    expect(external.rowCount).toBe(3);
    expect(await prisma.auditLog.count({ where: { actionCode: 'contract:housing_filing_export' } })).toBe(before + 1);
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'contract:housing_filing_export' }, orderBy: { seqNo: 'desc' }, take: 1 });
    expect(audits[0]).toMatchObject({ actorType: 'EXTERNAL_SUBJECT', actorId: '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0219' });
  });
});
