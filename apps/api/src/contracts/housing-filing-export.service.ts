import { Inject, Injectable } from '@nestjs/common';
import type { HousingFilingStatus, InternalRoleCode } from '@prisma/client';
import { CLOCK_PORT, formatShanghaiDate, type ClockPort } from '@sgx/domain-rules/clock';
import { decryptPii } from '../auth/auth-crypto';
import { maskName, maskPerson } from '@sgx/domain-rules/masking';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { AuditLogWriter, type AuditActorSnapshot } from '../audit/audit-log.writer';
import { evaluatePermission } from '../auth/permission-matrix';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import type { HousingFilingExportQuery } from './contract.schemas';

const OPERATION = 'contract:housing_filing_export';
// TBD-RQ006-03：内部约定列集（合同/房间/承租人/金额/备案状态），非对外正式导出格式；全部 PII 经统一脱敏工具处理。
const HEADER_COLUMNS = ['合同编号', '楼栋', '房间号', '承租人姓名', '承租人证件号', '承租人手机号', '签约日期', '起租日', '到期日', '月租金', '住建备案状态', '住建备案号'];

export interface HousingFilingExportResult {
  fileName: string;
  content: string;
  rowCount: number;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseSignDate(value: string | undefined, field: string): Date | null {
  if (!value) return null;
  const date = DATE_PATTERN.test(value) ? new Date(value + 'T00:00:00.000Z') : new Date(Number.NaN);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new DomainHttpException(400, 'VALIDATION_ERROR', field + ' 必须为合法的 YYYY-MM-DD 日期');
  }
  return date;
}

function formatDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function escapeCsvCell(value: string): string {
  return /[",\n\r]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
}

function buildCsv(rows: readonly string[][]): string {
  return '\uFEFF' + [HEADER_COLUMNS, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n') + '\n';
}

function toAuditActor(actor: UnifiedActorContext): AuditActorSnapshot {
  if (actor.actorType === 'INTERNAL_STAFF') {
    const actorId = actor.staffId ?? actor.actorId;
    return { actorType: 'INTERNAL_STAFF', actorId, actorName: maskName(actorId), actorRoles: actor.roles };
  }
  return { actorType: 'EXTERNAL_SUBJECT', actorId: actor.actorId, actorName: maskName(actor.actorId), actorRoles: actor.roles };
}

/**
 * RQ-006 §6.1/AC-3 住建备案脱敏导出：内部按 contract:housing_filing_export 矩阵判定，外部仅 CLIENT_READONLY
 * 且受 ProjectScopeGuard 项目范围约束；CSV 全量 PII 脱敏，返回前同步写读访问审计（失败即 500 阻断）。
 */
@Injectable()
export class HousingFilingExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {}

  async exportHousingFiling(
    projectId: string,
    query: HousingFilingExportQuery,
    actor: UnifiedActorContext | undefined,
    requestId: string,
  ): Promise<HousingFilingExportResult> {
    const verifiedActor = this.assertCanExport(actor);
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
    if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
    const signDateFrom = parseSignDate(query.signDateFrom, 'signDateFrom');
    const signDateTo = parseSignDate(query.signDateTo, 'signDateTo');
    if (signDateFrom && signDateTo && signDateFrom.getTime() > signDateTo.getTime()) {
      throw new DomainHttpException(400, 'VALIDATION_ERROR', '签约日期过滤区间起始不能晚于结束');
    }
    const contracts = await this.prisma.contract.findMany({
      where: {
        projectId,
        ...(query.status ? { housingFilingStatus: query.status as HousingFilingStatus } : {}),
        ...(signDateFrom || signDateTo
          ? { signDate: { ...(signDateFrom ? { gte: signDateFrom } : {}), ...(signDateTo ? { lte: signDateTo } : {}) } }
          : {}),
      },
      orderBy: [{ signDate: 'asc' }, { contractNo: 'asc' }],
      include: {
        room: { select: { roomNumber: true, building: { select: { name: true } } } },
        tenant: { select: { nameCipher: true, idCardCipher: true, phoneCipher: true } },
      },
    });
    const rows = contracts.map((contract) => {
      const masked = maskPerson({
        name: decryptPii(contract.tenant.nameCipher),
        idCard: decryptPii(contract.tenant.idCardCipher),
        phone: decryptPii(contract.tenant.phoneCipher),
      });
      return [
        contract.contractNo,
        contract.room.building.name,
        contract.room.roomNumber,
        masked.name,
        masked.idCard,
        masked.phone,
        formatDate(contract.signDate),
        formatDate(contract.startDate),
        formatDate(contract.endDate),
        toMoneyStr(contract.monthlyRent),
        contract.housingFilingStatus,
        contract.housingFilingNo ?? '',
      ];
    });
    const content = buildCsv(rows);
    await this.auditLogWriter.recordReadAccess({
      actor: toAuditActor(verifiedActor),
      actionCode: 'contract:housing_filing_export',
      resourceType: 'PROJECT',
      resourceId: projectId,
      projectId,
      roomId: null,
      beforeSnapshot: null,
      afterSnapshot: {
        status: query.status ?? 'ALL',
        signDateFrom: query.signDateFrom ?? '',
        signDateTo: query.signDateTo ?? '',
        rowCount: rows.length,
      },
      money: null,
      requestId,
      outcome: 'SUCCESS',
      reason: '住建备案脱敏导出',
    });
    return { fileName: 'housing-filing-export-' + formatShanghaiDate(this.clock.now()) + '.csv', content, rowCount: rows.length };
  }

  private assertCanExport(actor: UnifiedActorContext | undefined): UnifiedActorContext {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证的请求');
    if (actor.actorType === 'INTERNAL_STAFF') {
      if (evaluatePermission(OPERATION, actor.roles as InternalRoleCode[]) !== 'ALLOW') {
        throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无住建备案导出权限');
      }
      return actor;
    }
    if (actor.externalSubjectType !== 'CLIENT_READONLY') {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前外部主体无权导出住建备案数据');
    }
    return actor;
  }
}
