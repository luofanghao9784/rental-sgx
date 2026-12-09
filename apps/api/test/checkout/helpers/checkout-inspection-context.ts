import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock, type ControllableClock } from '@sgx/domain-rules/clock';
import { encryptPii, hashPassword } from '../../../src/auth/auth-crypto';
import { AuthModule } from '../../../src/auth/auth.module';
import { CheckoutModule } from '../../../src/checkout/checkout.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../../src/common/http-envelope';
import { PrismaService } from '../../../src/common/prisma.service';
import { HealthController } from '../../../src/health.controller';
export type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
export type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
export type Envelope = { data?: unknown; error?: { code: string; message: string } };
const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DB_URL || process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const clock = createFixedClock('2026-12-08');
const withSchema = (rawUrl: string, schema: string) => { const url = new URL(rawUrl); url.searchParams.set('schema', schema); return url.toString(); };
@Module({
  imports: [AuthModule.forRoot(clock), CheckoutModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class CheckoutInspectionAppModule {}
export interface CheckoutInspectionSeed {
  projectId: string; roomId: string; contractId: string; checkoutId: string;
  lockedCheckoutId: string; crossProjectCheckoutId: string;
}
export interface CheckoutApprovedSeed {
  projectId: string; roomId: string; contractId: string; checkoutId: string; settlementId: string;
}
export interface CheckoutExchangeSeed extends CheckoutApprovedSeed {
  chainId: string; targetContractId: string; targetRoomId: string;
}
export interface CheckoutInspectionContext {
  app: NestFastifyApplication;
  prisma: PrismaService;
  clock: ControllableClock;
  req: (method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) => Promise<{ status: number; body: Envelope }>;
  createAndLogin: (roleCodes: StaffRole[], projectIds: string[], dataScopeMode?: DataScopeMode) => Promise<string>;
  seed: () => Promise<CheckoutInspectionSeed>;
  seedApproved: (projectId: string) => Promise<CheckoutApprovedSeed>;
  seedExchange: (projectId: string, newContractMonthlyRent?: string) => Promise<CheckoutExchangeSeed>;
  createFileAsset: (projectId: string) => Promise<string>;
  dispose: () => Promise<void>;
}
export async function startCheckoutInspectionContext(prefix: string): Promise<CheckoutInspectionContext> {
  const schema = 'sgx_test_' + prefix + '_' + randomUUID().slice(0, 8);
  const migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + schema + '"');
  await migratorPrisma.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + schema + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, schema) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe('GRANT USAGE ON SCHEMA "' + schema + '" TO PUBLIC');
  await migratorPrisma.$executeRawUnsafe('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "' + schema + '" TO PUBLIC');
  process.env.DATABASE_URL = withSchema(BASE_TEST_DB_URL, schema);
  const app = await NestFactory.create<NestFastifyApplication>(CheckoutInspectionAppModule, new FastifyAdapter({ logger: false }), { logger: false });
  await app.init();
  const prisma = app.get(PrismaService);
  const req: CheckoutInspectionContext['req'] = async (method, url, opts) => {
    const headers: Record<string, string> = { ...opts?.headers };
    if (opts?.token) headers.authorization = 'Bearer ' + opts.token;
    if (opts?.body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
    return { status: res.statusCode, body: res.json() as Envelope };
  };
  const createAndLogin: CheckoutInspectionContext['createAndLogin'] = async (roleCodes, projectIds, dataScopeMode = 'ASSIGNED_PROJECTS') => {
    const suffix = randomUUID().slice(0, 8);
    const staff = await prisma.staffAccount.create({
      data: {
        username: '测试-勿用-checkout-' + suffix, passwordHash: hashPassword('SgxTestPass!2026'),
        nameCipher: encryptPii('测试-勿用-档案'), nameBlindIndex: 'bi-pn-' + suffix,
        phoneCipher: encryptPii('13800138000'), phoneBlindIndex: 'bi-pp-' + suffix, dataScopeMode,
        roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
        projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
      },
    });
    const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
    return (((login.body as { data: { accessToken: string } }).data).accessToken);
  };
  const seed: CheckoutInspectionContext['seed'] = async () => {
    const suffix = randomUUID().slice(0, 8);
    const projectA = await prisma.project.create({ data: { code: '测试-勿用-IA-' + suffix, name: '测试-勿用-验房项目A', contractedAreaSqm: '5000.00', handoverDate: new Date('2026-12-01') } });
    const projectB = await prisma.project.create({ data: { code: '测试-勿用-IB-' + suffix, name: '测试-勿用-验房项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
    const buildingA = await prisma.building.create({ data: { projectId: projectA.id, code: '20栋', name: '测试-勿用-20栋', floorCount: 10, roomsPerFloor: 4 } });
    const buildingB = await prisma.building.create({ data: { projectId: projectB.id, code: '21栋', name: '测试-勿用-21栋', floorCount: 10, roomsPerFloor: 4 } });
    const room = (projectId: string, buildingId: string, roomNumber: string, floor: number) => prisma.room.create({ data: { projectId, buildingId, roomNumber, floor, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '75.00', status: 'OCCUPIED' } });
    const roomA = await room(projectA.id, buildingA.id, '20-01-01', 1);
    const roomA2 = await room(projectA.id, buildingA.id, '20-02-01', 2);
    const roomB = await room(projectB.id, buildingB.id, '21-01-01', 1);
    const entrustParty = await prisma.entrustParty.create({ data: { oralName: '测试-勿用-委托方', agreementPartyName: '测试-勿用-协议方' } });
    const household = await prisma.tenantHousehold.create({ data: { projectId: projectA.id, householdKeyCipher: encryptPii('测试-勿用-户-验房'), householdBlindIndex: 'bi-h-' + suffix } });
    const tenant = await prisma.tenant.create({
      data: {
        projectId: projectA.id, householdId: household.id, archiveLabel: '测试-勿用-验房租客', stage: 'PENDING_INITIAL',
        nameCipher: encryptPii('测试-勿用-验房租客'), nameBlindIndex: 'bi-n-' + suffix,
        idCardCipher: encryptPii('测试-勿用-110101199001011234'), idCardBlindIndex: 'bi-i-' + suffix,
        phoneCipher: encryptPii('13800138000'), phoneBlindIndex: 'bi-p-' + suffix,
        gender: 'MALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: 'HANGZHOU', ownsHighTechZoneProperty: false,
        emergencyNameCipher: encryptPii('测试-勿用-紧急联系人'), emergencyPhoneCipher: encryptPii('13800138001'), emergencyRelation: '父母',
      },
    });
    const householdB = await prisma.tenantHousehold.create({ data: { projectId: projectB.id, householdKeyCipher: encryptPii('测试-勿用-户B-验房'), householdBlindIndex: 'bi-hb-' + suffix } });
    const tenantB = await prisma.tenant.create({
      data: {
        projectId: projectB.id, householdId: householdB.id, archiveLabel: '测试-勿用-跨项目验房租客', stage: 'PENDING_INITIAL',
        nameCipher: encryptPii('测试-勿用-跨项目验房租客'), nameBlindIndex: 'bi-nb-' + suffix,
        idCardCipher: encryptPii('测试-勿用-110101199001019999'), idCardBlindIndex: 'bi-ib-' + suffix,
        phoneCipher: encryptPii('13800138009'), phoneBlindIndex: 'bi-pb-' + suffix,
        gender: 'MALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: 'HANGZHOU', ownsHighTechZoneProperty: false,
        emergencyNameCipher: encryptPii('测试-勿用-紧急联系人B'), emergencyPhoneCipher: encryptPii('13800138010'), emergencyRelation: '父母',
      },
    });
    const contract = (projectId: string, roomId: string, tenantRefId: string, contractNo: string, endDate: string) => prisma.contract.create({
      data: {
        projectId, roomId, tenantRefId, entrustPartyId: entrustParty.id, leaseMode: 'INDIVIDUAL', contractNo,
        lessorNameSnapshot: '测试-勿用-出租方', signDate: new Date('2026-11-01'), startDate: new Date('2026-12-01'),
        endDate: new Date(endDate), monthlyRent: '1200.00', leaseTermMonths: 12, paymentMethod: 'QUARTERLY',
        payAheadDays: 15, depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10,
        depositRefundDays: 7, roundPartialMonthUp: true, parameterConfigVersion: 1, status: 'ACTIVE',
      },
    });
    const contractA = await contract(projectA.id, roomA.id, tenant.id, '测试-勿用-N-' + suffix + '-1', '2026-12-09');
    const contractLocked = await contract(projectA.id, roomA2.id, tenant.id, '测试-勿用-N-' + suffix + '-2', '2027-01-09');
    const contractB = await contract(projectB.id, roomB.id, tenantB.id, '测试-勿用-N-' + suffix + '-3', '2027-01-09');
    const order = (projectId: string, roomId: string, contractId: string, no: string, status: 'APPLIED' | 'IN_APPROVAL', currentApprovalNode?: number) => prisma.checkoutOrder.create({
      data: {
        checkoutNo: 'CO-' + no, projectId, roomId, contractId, checkoutType: 'NORMAL', applyDate: new Date('2026-12-08'),
        expectedDate: new Date('2026-12-09'), noticeDays: 1, earlyTermination: true, amountPendingConfirm: false, status, version: 0,
        ...(currentApprovalNode === undefined ? {} : { currentApprovalNode }),
      },
    });
    const checkout = await order(projectA.id, roomA.id, contractA.id, suffix + '-1', 'APPLIED');
    const locked = await order(projectA.id, roomA2.id, contractLocked.id, suffix + '-2', 'IN_APPROVAL', 1);
    const cross = await order(projectB.id, roomB.id, contractB.id, suffix + '-3', 'APPLIED');
    const approvalRoles = ['LEASING', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER', 'FINANCE'] as const;
    await prisma.checkoutApprovalNode.createMany({
      data: approvalRoles.map((roleCode, index) => ({ projectId: projectA.id, checkoutId: locked.id, nodeOrder: index + 1, roleCode, version: 0 })),
    });
    return { projectId: projectA.id, roomId: roomA.id, contractId: contractA.id, checkoutId: checkout.id, lockedCheckoutId: locked.id, crossProjectCheckoutId: cross.id };
  };
  let approvedFloor = 3;
  const seedApproved: CheckoutInspectionContext['seedApproved'] = async (projectId) => {
    const suffix = randomUUID().slice(0, 8);
    const building = await prisma.building.findFirstOrThrow({ where: { projectId }, select: { id: true } });
    const base = await prisma.contract.findFirstOrThrow({ where: { projectId }, select: { tenantRefId: true, entrustPartyId: true } });
    const room = await prisma.room.create({
      data: { projectId, buildingId: building.id, roomNumber: '20-09-' + suffix, floor: approvedFloor++, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '75.00', status: 'CHECKING_OUT' },
    });
    const contract = await prisma.contract.create({
      data: {
        projectId, roomId: room.id, tenantRefId: base.tenantRefId, entrustPartyId: base.entrustPartyId, leaseMode: 'INDIVIDUAL',
        contractNo: '测试-勿用-R-' + suffix, lessorNameSnapshot: '测试-勿用-出租方', signDate: new Date('2026-11-01'), startDate: new Date('2026-12-01'),
        endDate: new Date('2026-12-09'), monthlyRent: '1200.00', leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15,
        depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true,
        parameterConfigVersion: 1, status: 'ACTIVE',
      },
    });
    const checkout = await prisma.checkoutOrder.create({
      data: {
        checkoutNo: 'CO-' + suffix + '-A', projectId, roomId: room.id, contractId: contract.id, checkoutType: 'NORMAL',
        applyDate: new Date('2026-12-08'), expectedDate: new Date('2026-12-09'), noticeDays: 1, earlyTermination: true,
        amountPendingConfirm: false, status: 'APPROVED', currentApprovalNode: 4, refundDeadline: new Date('2026-12-16'), version: 0,
      },
    });
    const roles = ['LEASING', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER', 'FINANCE'] as const;
    await prisma.checkoutApprovalNode.createMany({
      data: roles.map((roleCode, index) => ({ projectId, checkoutId: checkout.id, nodeOrder: index + 1, roleCode, status: 'APPROVED', version: 0 })),
    });
    const settlement = await prisma.checkoutSettlement.create({
      data: {
        projectId, checkoutId: checkout.id, inspectionVersion: 1, depositAmount: '1000.00', unpaidRentFee: '0.00', overdueFee: '0.00',
        cleaningFee: '375.00', damageFee: '200.00', exchangeServiceFee: '0.00', deductionTotal: '575.00', electricBalance: '85.50',
        unearnedRentRefund: '0.00', refundableAmount: '510.50', supplementAmount: '0.00', version: 0,
      },
    });
    return { projectId, roomId: room.id, contractId: contract.id, checkoutId: checkout.id, settlementId: settlement.id };
  };
  const seedExchange: CheckoutInspectionContext['seedExchange'] = async (projectId, newContractMonthlyRent = '3600.00') => {
    const suffix = randomUUID().slice(0, 8);
    const building = await prisma.building.findFirstOrThrow({ where: { projectId }, select: { id: true } });
    const base = await prisma.contract.findFirstOrThrow({ where: { projectId }, select: { tenantRefId: true, entrustPartyId: true } });
    const sourceRoom = await prisma.room.create({
      data: { projectId, buildingId: building.id, roomNumber: '20-08-' + suffix, floor: approvedFloor++, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '75.00', status: 'CHECKING_OUT' },
    });
    const targetRoom = await prisma.room.create({
      data: { projectId, buildingId: building.id, roomNumber: '20-07-' + suffix, floor: approvedFloor++, unitNo: 1, layoutType: 'THREE_BEDROOM', areaSqm: '95.00', status: 'AVAILABLE' },
    });
    const contractData = (roomId: string, contractNo: string, endDate: string, monthlyRent: string) => ({
      projectId, roomId, tenantRefId: base.tenantRefId, entrustPartyId: base.entrustPartyId, leaseMode: 'INDIVIDUAL' as const,
      contractNo, lessorNameSnapshot: '测试-勿用-出租方', signDate: new Date('2026-11-01'), startDate: new Date('2026-12-01'), endDate: new Date(endDate),
      monthlyRent, leaseTermMonths: 12, paymentMethod: 'QUARTERLY' as const, payAheadDays: 15, depositAmount: '1000.00', overdueDailyRate: '0.0200',
      terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true, parameterConfigVersion: 1, status: 'ACTIVE' as const,
    });
    const sourceContract = await prisma.contract.create({ data: contractData(sourceRoom.id, '测试-勿用-X-' + suffix, '2026-12-09', '1200.00') });
    const targetContract = await prisma.contract.create({ data: contractData(targetRoom.id, '测试-勿用-XN-' + suffix, '2027-12-09', newContractMonthlyRent) });
    const checkout = await prisma.checkoutOrder.create({
      data: {
        checkoutNo: 'CO-' + suffix + '-X', projectId, roomId: sourceRoom.id, contractId: sourceContract.id, checkoutType: 'EXCHANGE',
        applyDate: new Date('2026-12-08'), expectedDate: new Date('2026-12-09'), noticeDays: 1, earlyTermination: true,
        amountPendingConfirm: false, status: 'APPROVED', currentApprovalNode: 4, refundDeadline: new Date('2026-12-16'), version: 0,
      },
    });
    const roles = ['LEASING', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER', 'FINANCE'] as const;
    await prisma.checkoutApprovalNode.createMany({
      data: roles.map((roleCode, index) => ({ projectId, checkoutId: checkout.id, nodeOrder: index + 1, roleCode, status: 'APPROVED', version: 0 })),
    });
    const settlement = await prisma.checkoutSettlement.create({
      data: {
        projectId, checkoutId: checkout.id, inspectionVersion: 1, depositAmount: '1000.00', unpaidRentFee: '0.00', overdueFee: '0.00',
        cleaningFee: '0.00', damageFee: '0.00', exchangeServiceFee: '0.00', deductionTotal: '0.00', electricBalance: '0.00',
        unearnedRentRefund: '3600.00', refundableAmount: '4600.00', supplementAmount: '0.00', version: 0,
      },
    });
    const chain = await prisma.roomExchangeChain.create({
      data: {
        projectId, sourceContractId: sourceContract.id, sourceRoomId: sourceRoom.id, targetRoomId: targetRoom.id,
        reasonCategory: 'HOUSE_ISSUE', houseIssueReason: '测试-勿用-房屋问题', serviceFee: '0.00', chainStatus: 'APPROVED', version: 0,
      },
    });
    return {
      projectId, roomId: sourceRoom.id, contractId: sourceContract.id, checkoutId: checkout.id, settlementId: settlement.id,
      chainId: chain.id, targetContractId: targetContract.id, targetRoomId: targetRoom.id,
    };
  };
  const createFileAsset: CheckoutInspectionContext['createFileAsset'] = async (projectId) => {
    const file = await prisma.fileAsset.create({ data: { projectId, bizType: 'CHECKOUT_INSPECTION_PHOTO', sensitivity: 'GENERAL_ATTACHMENT',
      originalFilenameCipher: encryptPii('测试-勿用-验房照片'), safeDisplayName: '测试-勿用-验房照片.jpg', storageProvider: 'IN_MEMORY',
      objectKey: '测试-勿用/objects/' + randomUUID(), mimeType: 'image/jpeg', extension: 'jpg', sizeBytes: BigInt(5), sha256: 'a'.repeat(64),
      encryptionMode: 'SSE_S3', scanStatus: 'CLEAN', lifecycleStatus: 'ACTIVE', uploadedByActorType: 'INTERNAL_STAFF',
      uploadedByActorId: '测试-勿用-uploader', idempotencyKey: '测试-勿用-idem-' + randomUUID() } });
    return file.id;
  };
  const dispose = async () => {
    if (app) await app.close();
    await migratorPrisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
    await migratorPrisma.$disconnect();
  };
  return { app, prisma, clock, req, createAndLogin, seed, seedApproved, seedExchange, createFileAsset, dispose };
}
