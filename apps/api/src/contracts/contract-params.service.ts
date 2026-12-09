import { Injectable } from '@nestjs/common';
import type { ActorType, ContractPaymentMethod, EntrustVerificationStatus, Prisma } from '@prisma/client';
import { toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';

export interface ContractParamsEntrustPartyPayload {
  id: string;
  oralName: string;
  agreementPartyName: string;
  verificationStatus: EntrustVerificationStatus;
}

export interface ContractParamsConfigPayload {
  projectId: string;
  lessorName: string;
  entrustPartyId: string | null;
  entrustParty: ContractParamsEntrustPartyPayload | null;
  leaseTermMonths: number;
  paymentMethod: ContractPaymentMethod;
  payAheadDays: number;
  depositAmount: string;
  overdueDailyRate: string;
  terminationOverdueDays: number;
  depositRefundDays: number;
  roundPartialMonthUp: boolean;
  earnestAmount: string;
  version: number;
  updatedAt: string;
}

export interface ContractParamsRevisionPayload {
  id: string;
  configId: string;
  version: number;
  snapshot: Prisma.JsonValue;
  reason: string | null;
  actorType: ActorType;
  actorId: string;
  occurredAt: string;
}

export interface ContractParamsPayload {
  projectId: string;
  config: ContractParamsConfigPayload | null;
  revisions: ContractParamsRevisionPayload[];
}

/** 读服务在写事务内复用以构造提交前响应：限定所需 Prisma 委托，便于传入 TransactionClient。 */
type ContractParamsReadClient = Pick<PrismaService, 'project' | 'contractParameterConfig' | 'contractParameterRevision'>;

/** RQ-006 §4.1 参数化签约：项目级参数配置与版本流水读取（金额/比率一律十进制字符串）。 */
@Injectable()
export class ContractParamsService {
  constructor(private readonly prisma: PrismaService) {}

  async getProjectContractParams(projectId: string, client: ContractParamsReadClient = this.prisma): Promise<ContractParamsPayload> {
    const project = await client.project.findUnique({ where: { id: projectId }, select: { id: true } });
    if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
    const config = await client.contractParameterConfig.findUnique({
      where: { projectId },
      include: { entrustParty: { select: { id: true, oralName: true, agreementPartyName: true, verificationStatus: true } } },
    });
    if (!config) return { projectId, config: null, revisions: [] };
    const revisions = await client.contractParameterRevision.findMany({ where: { configId: config.id }, orderBy: { version: 'desc' } });
    return {
      projectId,
      config: {
        projectId: config.projectId,
        lessorName: config.lessorName,
        entrustPartyId: config.entrustPartyId,
        entrustParty: config.entrustParty,
        leaseTermMonths: config.leaseTermMonths,
        paymentMethod: config.paymentMethod,
        payAheadDays: config.payAheadDays,
        depositAmount: toMoneyStr(config.depositAmount),
        overdueDailyRate: toRateStr(config.overdueDailyRate),
        terminationOverdueDays: config.terminationOverdueDays,
        depositRefundDays: config.depositRefundDays,
        roundPartialMonthUp: config.roundPartialMonthUp,
        earnestAmount: toMoneyStr(config.earnestAmount),
        version: config.version,
        updatedAt: config.updatedAt.toISOString(),
      },
      revisions: revisions.map((revision) => ({
        id: revision.id,
        configId: revision.configId,
        version: revision.version,
        snapshot: revision.snapshot,
        reason: revision.reason,
        actorType: revision.actorType,
        actorId: revision.actorId,
        occurredAt: revision.occurredAt.toISOString(),
      })),
    };
  }
}
