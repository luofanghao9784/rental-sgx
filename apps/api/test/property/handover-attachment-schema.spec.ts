import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import { assertNoVacantDays, handoverBatchCreateSchema } from '../../src/property/property-write.schemas';

const baseBatch = {
  batchNo: '测试-勿用-批次-01',
  handoverDate: '2026-12-31',
  areaSqm: '32015.20',
  expectedVersion: 0,
};

describe('RQ-002 移交批次附件字段契约（§4.6、§6.2、§7 AC-5）', () => {
  it('attachmentFileId 接受合法 UUID 且保持可选，未提供时不产生该键', () => {
    const fileId = randomUUID();
    expect(handoverBatchCreateSchema.parse({ ...baseBatch, attachmentFileId: fileId })).toEqual({ ...baseBatch, attachmentFileId: fileId });
    expect(handoverBatchCreateSchema.parse(baseBatch)).toEqual(baseBatch);
  });

  it('attachmentFileId 拒绝非 UUID 字符串与 JSON number', () => {
    expect(() => handoverBatchCreateSchema.parse({ ...baseBatch, attachmentFileId: 'not-a-uuid' })).toThrow();
    expect(() => handoverBatchCreateSchema.parse({ ...baseBatch, attachmentFileId: 42 })).toThrow();
  });

  it('未知附件字段仍被 strict 拒绝；嵌套 vacantDays 仍只读 400 VACANT_DAYS_READONLY', () => {
    expect(() => handoverBatchCreateSchema.parse({ ...baseBatch, attachmentFile: randomUUID() })).toThrow();
    let errorCode: string | null = null;
    try {
      assertNoVacantDays({ ...baseBatch, attachmentFileId: randomUUID(), meta: { vacant_days: 3 } });
    } catch (caught) {
      expect(caught).toBeInstanceOf(DomainHttpException);
      errorCode = (caught as DomainHttpException).errorCode;
    }
    expect(errorCode).toBe('VACANT_DAYS_READONLY');
  });
});
