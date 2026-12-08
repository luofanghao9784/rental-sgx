import { describe, expect, it } from 'vitest';
import { handoverBatchCreateSchema } from '../../src/property/property-write.schemas';

const base = { batchNo: '测试-勿用-批次-01', handoverDate: '2026-12-31', areaSqm: '1.00', expectedVersion: 0 };

describe('移交台账载荷契约（§4.6、§6.2）', () => {
  it('解析时去除批次号与备注空白，负面积保留到业务层判定', () => {
    const parsed = handoverBatchCreateSchema.parse({ ...base, batchNo: ' 测试-勿用-批次-01 ', areaSqm: '-1.00', remark: ' 测试-勿用-首批移交 ' });
    expect(parsed).toEqual({ batchNo: '测试-勿用-批次-01', handoverDate: '2026-12-31', areaSqm: '-1.00', remark: '测试-勿用-首批移交', expectedVersion: 0 });
  });

  it('拒绝 JSON number 面积、非法自然日、未知附件字段与缺失版本号', () => {
    for (const body of [{ ...base, areaSqm: 1 }, { ...base, handoverDate: '2026-02-30' }, { ...base, attachmentFileId: '11111111-1111-4111-8111-111111111111' }, { ...base, expectedVersion: undefined }]) {
      expect(() => handoverBatchCreateSchema.parse(body)).toThrow();
    }
  });
});
