import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogWriter } from '../../src/audit/audit-log.writer';
import { encryptPii } from '../../src/auth/auth-crypto';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { ContractWriteService } from '../../src/contracts/contract-write.service';
import type { CreateContractBody } from '../../src/contracts/contract.schemas';
import { FileAssetBindingService } from '../../src/files/file-asset-binding.service';

const MIGRATOR_URL = process.env.TEST_MIGRATOR_DATABASE_URL ?? 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_signing_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const PROJECT_ID = '77777777-7777-4777-8777-777777777197';
const OTHER_PROJECT_ID = '77777777-7777-4777-8777-777777777198';
const BUILDING_ID = '88888888-8888-4888-8888-888888888197';
const ROOM_ID = '99999999-9999-4999-8999-999999999197';
const ROOM2_ID = '99999999-9999-4999-8999-999999999198';
const ROOM3_ID = '99999999-9999-4999-8999-999999999199';
const HOUSEHOLD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa197';
const TENANT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb197';
const STAFF_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc1970';
const ENTRUST_PARTY_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddd197';
const SCAN_FILE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee1970';
const WRONG_FILE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee1971';
const TENANT_NAME = '测试-勿用-签约租客';
const TENANT_ID_CARD = '110101199001011234';
const TENANT_PHONE = '13800138000';
const YYYY = '2026-12-08';

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

let admin: PrismaClient;
let prisma: PrismaService;
let service: ContractWriteService;
const clock = createFixedClock('2026-12-08');
const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF', staffId: STAFF_ID, sessionId: 'session-test-197',
  roles: ['LEASING'], projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: ['contract:write'],
};
const idem = (suffix: string): string => `测试-勿用-签约幂等键-${suffix}-197197`;

const signCommand = (overrides: Partial<CreateContractBody> = {}): CreateContractBody => ({
  roomId: ROOM_ID, tenantId: TENANT_ID, signDate: YYYY, leaseMode: 'INDIVIDUAL', ...overrides,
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

const createConfig = (): Promise<unknown> =>
  prisma.contractParameterConfig.create({
    data: {
      projectId: PROJECT_ID, lessorName: '美寓租行家', entrustPartyId: ENTRUST_PARTY_ID,
      leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15,
      depositAmount: new Prisma.Decimal('1000.00'), overdueDailyRate: new Prisma.Decimal('0.0200'),
      terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true,
      earnestAmount: new Prisma.Decimal('500.00'), version: 0,
    },
  });

const seedActiveContract = async (roomId: string): Promise<void> => {
  await prisma.contract.create({
    data: {
      contractNo: '测试-勿用-已有合同-' + randomUUID(), projectId: PROJECT_ID, roomId, tenantRefId: TENANT_ID,
      entrustPartyId: ENTRUST_PARTY_ID, leaseMode: 'INDIVIDUAL', lessorNameSnapshot: '美寓租行家',
      signDate: new Date(YYYY), startDate: new Date(YYYY), endDate: new Date('2027-12-08'),
      monthlyRent: new Prisma.Decimal('993.00'), unitPrice: new Prisma.Decimal('16.55'), leaseTermMonths: 12,
      paymentMethod: 'QUARTERLY', payAheadDays: 15, depositAmount: new Prisma.Decimal('1000.00'),
      overdueDailyRate: new Prisma.Decimal('0.0200'), terminationOverdueDays: 10, depositRefundDays: 7,
      roundPartialMonthUp: true, parameterConfigVersion: 1, status: 'ACTIVE', version: 0,
    },
  });
};

const createFile = (id: string, bizType: 'CONTRACT_SCAN' | 'TENANT_ID_ORIGINAL', suffix: string) =>
  prisma.fileAsset.create({
    data: {
      id, projectId: PROJECT_ID, bizType, sensitivity: 'ORIGINAL_DOCUMENT',
      originalFilenameCipher: '测试-勿用-文件名-cipher', safeDisplayName: '测试-勿用-扫描件.pdf',
      storageProvider: 'local', objectKey: '测试-勿用/197/' + suffix, mimeType: 'application/pdf', extension: 'pdf',
      sizeBytes: BigInt(1024), sha256: 'a'.repeat(64), encryptionMode: 'AES_GCM',
      scanStatus: 'CLEAN', scannedAt: clock.now(), uploadedByActorType: 'INTERNAL_STAFF', uploadedByActorId: STAFF_ID,
      idempotencyKey: '测试-勿用-文件幂等-' + suffix,
    },
  });

const resetMutableState = async (): Promise<void> => {
  clock.reset();
  await prisma.contract.deleteMany({});
  await prisma.roomStatusHistory.deleteMany({});
  await prisma.roomEarnestDeposit.deleteMany({});
  await prisma.contractParameterConfig.deleteMany({});
  for (const roomId of [ROOM_ID, ROOM2_ID, ROOM3_ID]) {
    await prisma.room.updateMany({ where: { id: roomId }, data: { status: 'AVAILABLE', readiness: true, version: 0 } });
  }
  await prisma.roomPricing.updateMany({ where: { roomId: ROOM_ID }, data: { pricingStatus: 'PRICED', version: 0 } });
  await prisma.roomPricing.updateMany({ where: { roomId: ROOM2_ID }, data: { pricingStatus: 'LOCKED_BY_CONTRACT', version: 0 } });
  await prisma.roomPricing.updateMany({ where: { roomId: ROOM3_ID }, data: { pricingStatus: 'PRICED', version: 0 } });
  await prisma.tenant.updateMany({ where: { id: TENANT_ID }, data: { stage: 'APPROVED' } });
  await prisma.fileAsset.updateMany({ where: { id: SCAN_FILE_ID }, data: { bizRefId: null, version: 0 } });
  await prisma.fileAsset.updateMany({ where: { id: WRONG_FILE_ID }, data: { bizRefId: null, version: 0 } });
  await createConfig();
};

beforeAll(async () => {
  admin = new PrismaClient({ datasources: { db: { url: MIGRATOR_URL } } });
  await admin.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await admin.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: API_ROOT,
    env: { ...process.env, DATABASE_URL: withSchema(MIGRATOR_URL, SCHEMA_NAME) },
    stdio: 'pipe',
  });
  prisma = new PrismaService({ datasources: { db: { url: withSchema(MIGRATOR_URL, SCHEMA_NAME) } } });
  await prisma.$connect();
  service = new ContractWriteService(
    prisma,
    new AuditLogWriter(prisma, clock),
    new FileAssetBindingService(prisma),
    new InMemoryIdempotencyStore(),
    clock,
  );
  await prisma.project.create({
    data: { id: PROJECT_ID, code: '测试-勿用-P197', name: '测试-勿用-项目197', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') },
  });
  await prisma.project.create({
    data: { id: OTHER_PROJECT_ID, code: '测试-勿用-P197B', name: '测试-勿用-项目197B', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') },
  });
  await prisma.building.create({
    data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B197', name: '测试-勿用-楼栋197', floorCount: 5, roomsPerFloor: 6 },
  });
  for (const [id, number, area, unitNo] of [[ROOM_ID, '测试-勿用-R197', '60.00', 1], [ROOM2_ID, '测试-勿用-R197B', '61.00', 2], [ROOM3_ID, '测试-勿用-R197C', '62.00', 3]] as const) {
    await prisma.room.create({
      data: { id, projectId: PROJECT_ID, buildingId: BUILDING_ID, roomNumber: number, floor: 1, unitNo, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal(area) },
    });
    await prisma.roomPricing.create({
      data: { roomId: id, projectId: PROJECT_ID, unitPrice: new Prisma.Decimal('16.55'), monthlyRent: new Prisma.Decimal('993.00'), pricingStatus: 'PRICED', version: 0 },
    });
  }
  await prisma.tenantHousehold.create({
    data: { id: HOUSEHOLD_ID, projectId: PROJECT_ID, householdKeyCipher: '测试-勿用-户口簿-cipher', householdBlindIndex: '测试-勿用-hh-197' },
  });
  await prisma.tenant.create({
    data: {
      id: TENANT_ID, projectId: PROJECT_ID, householdId: HOUSEHOLD_ID, archiveLabel: '测试-勿用-租客-197',
      nameCipher: encryptPii(TENANT_NAME), nameBlindIndex: '测试-勿用-name-197',
      idCardCipher: encryptPii(TENANT_ID_CARD), idCardBlindIndex: '测试-勿用-idcard-197',
      phoneCipher: encryptPii(TENANT_PHONE), phoneBlindIndex: '测试-勿用-phone-197',
      gender: 'FEMALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: '测试-勿用-城市',
      ownsHighTechZoneProperty: false, emergencyNameCipher: encryptPii('测试-勿用-紧急联系人'),
      emergencyPhoneCipher: encryptPii('13900139000'), emergencyRelation: '父母', stage: 'APPROVED',
    },
  });
  await prisma.entrustParty.create({
    data: { id: ENTRUST_PARTY_ID, oralName: '贵州科学城产业集团', agreementPartyName: '贵阳高新智慧运营管理有限公司' },
  });
  await createFile(SCAN_FILE_ID, 'CONTRACT_SCAN', 'scan');
  await createFile(WRONG_FILE_ID, 'TENANT_ID_ORIGINAL', 'wrong');
});

afterAll(async () => {
  await prisma?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await admin.$disconnect();
  }
});

beforeEach(async () => {
  await resetMutableState();
});

describe('RQ-006 §5.2 参数化签约真 PG 事务与准入（AC-1）', () => {
  it('AC-1 默认参数全量快照落库、编号/起止日、锁价与房态 CHECK_IN、双审计与详情脱敏、幂等重放不重复', async () => {
    const payload = await service.createContract(PROJECT_ID, signCommand(), idem('ac1'), ACTOR, 'req-ac1');
    expect(payload).toMatchObject({
      contractNo: 'C-测试-勿用-P197-20261208-0001', signDate: YYYY, startDate: YYYY, endDate: '2027-12-08',
      monthlyRent: '993.00', unitPrice: '16.55', leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15,
      depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7,
      roundPartialMonthUp: true, parameterConfigVersion: 1, status: 'ACTIVE', housingFilingStatus: 'PENDING_ENTRY', version: 0,
      entrustParty: { id: ENTRUST_PARTY_ID, oralName: '贵州科学城产业集团', agreementPartyName: '贵阳高新智慧运营管理有限公司', verificationStatus: 'PENDING_VERIFICATION' },
    });
    const serialized = JSON.stringify(payload);
    for (const plaintext of [TENANT_NAME, TENANT_ID_CARD, TENANT_PHONE]) expect(serialized).not.toContain(plaintext);
    expect(payload.tenant.name).not.toBe('');
    const room = await prisma.room.findUniqueOrThrow({ where: { id: ROOM_ID }, select: { status: true, version: true } });
    expect(room).toEqual({ status: 'OCCUPIED', version: 1 });
    const history = await prisma.roomStatusHistory.findMany({ where: { roomId: ROOM_ID } });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ fromStatus: 'AVAILABLE', toStatus: 'OCCUPIED', eventType: 'CHECK_IN', contractId: payload.contractId, idempotencyKey: idem('ac1') });
    expect(await prisma.roomPricing.findUniqueOrThrow({ where: { roomId: ROOM_ID }, select: { pricingStatus: true, version: true } }))
      .toEqual({ pricingStatus: 'LOCKED_BY_CONTRACT', version: 1 });
    const audits = await prisma.auditLog.findMany({ where: { idempotencyKey: idem('ac1') } });
    expect(audits.map((entry) => entry.actionCode).sort()).toEqual(['contract:create', 'room:status_change']);
    const createAudit = audits.find((entry) => entry.actionCode === 'contract:create');
    expect(createAudit?.amountBefore && toMoneyStr(createAudit.amountBefore)).toBe('0.00');
    expect(createAudit?.amountAfter && toMoneyStr(createAudit.amountAfter)).toBe('993.00');
    expect(createAudit?.projectId).toBe(PROJECT_ID);
    const replay = await service.createContract(PROJECT_ID, signCommand(), idem('ac1'), ACTOR, 'req-ac1');
    expect(replay).toEqual(payload);
    expect(await prisma.contract.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { idempotencyKey: idem('ac1') } })).toBe(2);
  });

  it('未配完/非 AVAILABLE/未过审/缺配置/非季付逐一拒绝且零写入', async () => {
    await prisma.room.update({ where: { id: ROOM_ID }, data: { readiness: false } });
    await expectDomainError(service.createContract(PROJECT_ID, signCommand(), idem('ready'), ACTOR, 'req-r1'), 409, 'ROOM_NOT_READY');
    await prisma.room.update({ where: { id: ROOM_ID }, data: { readiness: true, status: 'OCCUPIED' } });
    await expectDomainError(service.createContract(PROJECT_ID, signCommand(), idem('status'), ACTOR, 'req-r2'), 409, 'CONFLICT');
    await prisma.room.update({ where: { id: ROOM_ID }, data: { status: 'AVAILABLE' } });
    await prisma.tenant.update({ where: { id: TENANT_ID }, data: { stage: 'PENDING_FINAL' } });
    await expectDomainError(service.createContract(PROJECT_ID, signCommand(), idem('stage'), ACTOR, 'req-r3'), 409, 'TENANT_NOT_APPROVED');
    await prisma.tenant.update({ where: { id: TENANT_ID }, data: { stage: 'APPROVED' } });
    await prisma.contractParameterConfig.deleteMany({ where: { projectId: PROJECT_ID } });
    await expectDomainError(service.createContract(PROJECT_ID, signCommand(), idem('config'), ACTOR, 'req-r4'), 400, 'CONTRACT_PARAM_REQUIRED');
    await createConfig();
    await expectDomainError(service.createContract(PROJECT_ID, signCommand({ paymentMethod: 'MONTHLY' }), idem('monthly'), ACTOR, 'req-r5'), 400, 'PAYMENT_METHOD_UNSUPPORTED');
    expect(await prisma.contract.count()).toBe(0);
    expect(await prisma.roomStatusHistory.count()).toBe(0);
  });

  it('撞户/锁价/跨项目同构 403/资源缺失 404/幂等异载荷 409', async () => {
    await seedActiveContract(ROOM2_ID);
    await expectDomainError(service.createContract(PROJECT_ID, signCommand(), idem('household'), ACTOR, 'req-h1'), 409, 'HOUSEHOLD_ALREADY_HAS_ROOM');
    await prisma.contract.deleteMany({});
    await expectDomainError(service.createContract(PROJECT_ID, signCommand({ roomId: ROOM2_ID }), idem('locked'), ACTOR, 'req-h2'), 409, 'ROOM_RENT_LOCKED_BY_CONTRACT');
    await expectDomainError(service.createContract(OTHER_PROJECT_ID, signCommand(), idem('cross'), ACTOR, 'req-h3'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.createContract(PROJECT_ID, signCommand({ roomId: randomUUID() }), idem('noroom'), ACTOR, 'req-h4'), 404, 'ROOM_NOT_FOUND');
    await expectDomainError(service.createContract(PROJECT_ID, signCommand({ tenantId: randomUUID() }), idem('notenant'), ACTOR, 'req-h5'), 404, 'NOT_FOUND');
    const key = idem('conflict');
    await service.createContract(PROJECT_ID, signCommand(), key, ACTOR, 'req-h6');
    await expectDomainError(
      service.createContract(PROJECT_ID, signCommand({ leaseMode: 'ENTERPRISE', enterpriseName: '测试-勿用-企业' }), key, ACTOR, 'req-h7'),
      409, 'IDEMPOTENCY_KEY_CONFLICT',
    );
    expect(await prisma.contract.count()).toBe(1);
  });

  it('扫描件类型不符与无定金核销回滚，随后扫描件绑定与定金 OFFSET 成功', async () => {
    await expectDomainError(
      service.createContract(PROJECT_ID, signCommand({ roomId: ROOM3_ID, scanFileId: WRONG_FILE_ID }), idem('wrongtype'), ACTOR, 'req-s1'),
      400, 'FILE_TYPE_NOT_ALLOWED',
    );
    await expectDomainError(
      service.createContract(PROJECT_ID, signCommand({ roomId: ROOM3_ID, earnestApplied: true }), idem('nodeposit'), ACTOR, 'req-s2'),
      409, 'CONFLICT',
    );
    expect(await prisma.contract.count()).toBe(0);
    expect(await prisma.fileAsset.findUniqueOrThrow({ where: { id: WRONG_FILE_ID } })).toMatchObject({ bizRefId: null });
    await prisma.roomEarnestDeposit.create({
      data: { projectId: PROJECT_ID, roomId: ROOM_ID, tenantRefId: TENANT_ID, amount: new Prisma.Decimal('500.00'), status: 'HELD', receivedAt: clock.now() },
    });
    const payload = await service.createContract(PROJECT_ID, signCommand({ scanFileId: SCAN_FILE_ID, earnestApplied: true }), idem('scan'), ACTOR, 'req-s3');
    expect((await prisma.fileAsset.findUniqueOrThrow({ where: { id: SCAN_FILE_ID } })).bizRefId).toBe(payload.contractId);
    const deposit = await prisma.roomEarnestDeposit.findFirstOrThrow({ where: { roomId: ROOM_ID } });
    expect(deposit).toMatchObject({ status: 'OFFSET', offsetMode: 'RENT', offsetContractId: payload.contractId });
    expect(deposit.settledAt).toEqual(clock.now());
    expect(await prisma.contract.count()).toBe(1);
    expect(await prisma.roomStatusHistory.count()).toBe(1);
    expect(await prisma.room.findUniqueOrThrow({ where: { id: ROOM3_ID }, select: { status: true } })).toEqual({ status: 'AVAILABLE' });
  });
});
