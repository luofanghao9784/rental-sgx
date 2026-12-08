import { Injectable } from '@nestjs/common';
import type { FileBizType, Prisma } from '@prisma/client';
import { PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';

/** P-02 §6.4 业务绑定入参：业务模块只持有 fileId，禁止直接改 FileAsset。 */
export interface BindFileInput {
  readonly fileId: string;
  readonly projectId: string;
  readonly roomId?: string | null;
  readonly expectedBizType: FileBizType;
  readonly bizRefId: string;
}

const BINDABLE_FILE_SELECT = {
  id: true,
  projectId: true,
  roomId: true,
  bizType: true,
  lifecycleStatus: true,
  scanStatus: true,
  bizRefId: true,
  version: true,
} as const;

@Injectable()
export class FileAssetBindingService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * P-02 §6.4：必须在业务写事务 tx 内调用（与上游业务写同事务提交/回滚）；
   * 顺序固定为 advisory lock → 归属/房间 → 业务类型/生命周期/扫描状态 → 防跨单据盗绑 → version CAS。
   */
  async assertAndBindFile(tx: Prisma.TransactionClient, input: BindFileInput): Promise<void> {
    await this.withAdvisoryLock(tx, input.fileId, async () => {
      const file = await tx.fileAsset.findUnique({ where: { id: input.fileId }, select: BINDABLE_FILE_SELECT });
      if (!file || file.projectId !== input.projectId) throw forbidden();
      if (file.roomId !== null && file.roomId !== (input.roomId ?? null)) throw forbidden();
      if (file.bizType !== input.expectedBizType) {
        throw new DomainHttpException(400, 'FILE_TYPE_NOT_ALLOWED', '文件业务类型与目标单据不匹配，禁止绑定');
      }
      if (file.lifecycleStatus !== 'ACTIVE') throw new DomainHttpException(404, 'FILE_NOT_FOUND', '文件不存在');
      assertScanClean(file.scanStatus);
      if (file.bizRefId === null) {
        const updated = await tx.fileAsset.updateMany({
          where: { id: input.fileId, version: file.version, bizRefId: null },
          data: { bizRefId: input.bizRefId, version: { increment: 1 } },
        });
        if (updated.count !== 1) throw conflict();
        return;
      }
      if (file.bizRefId !== input.bizRefId) throw conflict();
    });
  }

  /** 在该业务事务内串行化同一 fileId 的并发绑定（P-02 §5.1 咨询锁口径）。 */
  private async withAdvisoryLock<T>(tx: Prisma.TransactionClient, fileId: string, work: () => Promise<T>): Promise<T> {
    await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, 'file_asset', fileId);
    return work();
  }
}

function forbidden(): DomainHttpException {
  return new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该文件');
}

function conflict(): DomainHttpException {
  return new DomainHttpException(409, 'CONFLICT', '文件已被其他业务单据绑定，禁止重复绑定');
}

function assertScanClean(scanStatus: string): void {
  if (scanStatus === 'INFECTED' || scanStatus === 'QUARANTINED') {
    throw new DomainHttpException(403, 'FILE_INFECTED_QUARANTINED', '文件已命中病毒隔离，禁止业务绑定');
  }
  if (scanStatus !== 'CLEAN') {
    throw new DomainHttpException(403, 'FILE_SCAN_PENDING', '文件尚未完成病毒扫描，禁止业务绑定');
  }
}
