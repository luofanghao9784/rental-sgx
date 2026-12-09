import { describe, expect, it } from 'vitest';
import {
  AcceptWorkOrderBodySchema,
  CompleteWorkOrderBodySchema,
  CreateWorkOrderBodySchema,
  JudgeResponsibilityBodySchema,
  ListWorkOrdersQuerySchema,
} from '../../src/work-order/work-order.schemas';

const ROOM_ID = '11111111-1111-4111-8111-111111111111';
const UUID = '22222222-2222-4222-8222-222222222222';

describe('报修工单 HTTP 契约（Zod，RQ-010 §6.1/§6.2）', () => {
  it('建单请求：合法载荷通过，未知字段/空描述/非 UUID roomId/超长描述被拒绝', () => {
    expect(CreateWorkOrderBodySchema.parse({ roomId: ROOM_ID, description: '测试-勿用-卫生间漏水' })).toEqual({ roomId: ROOM_ID, description: '测试-勿用-卫生间漏水' });
    expect(CreateWorkOrderBodySchema.safeParse({ roomId: ROOM_ID, description: '描述', unknownField: 1 }).success).toBe(false);
    expect(CreateWorkOrderBodySchema.safeParse({ roomId: ROOM_ID, description: '   ' }).success).toBe(false);
    expect(CreateWorkOrderBodySchema.safeParse({ roomId: 'not-a-uuid', description: '描述' }).success).toBe(false);
    expect(CreateWorkOrderBodySchema.safeParse({ roomId: ROOM_ID, description: 'x'.repeat(2001) }).success).toBe(false);
    expect(CreateWorkOrderBodySchema.parse({ roomId: ROOM_ID, description: '描述', reportFileIds: [UUID] }).reportFileIds).toEqual([UUID]);
  });

  it('受理/完工请求：expectedVersion 必须为非负整数，note 长度受限', () => {
    expect(AcceptWorkOrderBodySchema.parse({ expectedVersion: 0 })).toEqual({ expectedVersion: 0 });
    expect(AcceptWorkOrderBodySchema.safeParse({ expectedVersion: -1 }).success).toBe(false);
    expect(AcceptWorkOrderBodySchema.safeParse({ expectedVersion: 1.5 }).success).toBe(false);
    expect(AcceptWorkOrderBodySchema.safeParse({ expectedVersion: 0, note: 'x'.repeat(501) }).success).toBe(false);
    expect(CompleteWorkOrderBodySchema.parse({ expectedVersion: 2, completionNote: '测试-勿用-已修复', completionFileIds: [UUID] })).toMatchObject({ expectedVersion: 2, completionFileIds: [UUID] });
    expect(CompleteWorkOrderBodySchema.safeParse({ expectedVersion: 0, unexpected: true }).success).toBe(false);
  });

  it('列表查询：status 仅三态、page/pageSize 默认 1/20 且越界拒绝', () => {
    expect(ListWorkOrdersQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(ListWorkOrdersQuerySchema.parse({ status: 'IN_PROGRESS', page: '2', pageSize: '50' })).toEqual({ status: 'IN_PROGRESS', page: 2, pageSize: 50 });
    expect(ListWorkOrdersQuerySchema.safeParse({ status: 'CLOSED' }).success).toBe(false);
    expect(ListWorkOrdersQuerySchema.safeParse({ page: 0 }).success).toBe(false);
    expect(ListWorkOrdersQuerySchema.safeParse({ pageSize: 101 }).success).toBe(false);
  });

  it('责任方判定请求：责任类型二选一、原因必填、expectedVersion 非负整数、维修费为字符串金额', () => {
    expect(JudgeResponsibilityBodySchema.parse({ responsibilityType: 'TENANT_LIABILITY', responsibilityReason: '测试-勿用-租客使用不当', expectedVersion: 1 })).toMatchObject({ responsibilityType: 'TENANT_LIABILITY', expectedVersion: 1 });
    expect(JudgeResponsibilityBodySchema.parse({ responsibilityType: 'LANDLORD_LIABILITY', responsibilityReason: '测试-勿用-自然损耗', repairFeeAmount: '100.005', expectedVersion: 0 }).repairFeeAmount).toBe('100.005');
    expect(JudgeResponsibilityBodySchema.safeParse({ responsibilityType: 'TENANT_LIABILITY', responsibilityReason: '', expectedVersion: 0 }).success).toBe(false);
    expect(JudgeResponsibilityBodySchema.safeParse({ responsibilityType: 'OTHER', responsibilityReason: '原因', expectedVersion: 0 }).success).toBe(false);
    expect(JudgeResponsibilityBodySchema.safeParse({ responsibilityType: 'TENANT_LIABILITY', responsibilityReason: '原因', expectedVersion: -1 }).success).toBe(false);
    expect(JudgeResponsibilityBodySchema.safeParse({ responsibilityType: 'TENANT_LIABILITY', responsibilityReason: '原因', expectedVersion: 0, repairFeeAmount: 100 }).success).toBe(false);
  });
});
