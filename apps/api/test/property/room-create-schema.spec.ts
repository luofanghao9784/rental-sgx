import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import { assertNoVacantDays, roomCreateSchema, toRoomCreateCommand } from '../../src/property/property-write.schemas';

const buildingId = randomUUID();

describe('RQ-002 房间创建载荷契约（Zod，纯函数）', () => {
  it('单房间载荷归一化为一条命令', () => {
    const parsed = roomCreateSchema.parse({ buildingId, floor: 1, unitNo: 4, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' });
    expect(toRoomCreateCommand(parsed)).toStrictEqual({
      buildingId,
      rooms: [{ floor: 1, unitNo: 4, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' }],
    });
  });

  it('批量信封保留全部房间并沿用信封 buildingId', () => {
    const parsed = roomCreateSchema.parse({
      buildingId,
      rooms: [
        { floor: 28, unitNo: 8, layoutType: 'THREE_BEDROOM', areaSqm: '40.50', roomNumber: '16-28-08' },
        { floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', areaPending: false, isFurnishedDecoration: false },
      ],
    });
    const command = toRoomCreateCommand(parsed);
    expect(command.buildingId).toBe(buildingId);
    expect(command.rooms).toHaveLength(2);
    expect(command.rooms[0].roomNumber).toBe('16-28-08');
    expect(command.rooms[1]).toStrictEqual({ floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', areaPending: false, isFurnishedDecoration: false });
  });

  it('拒绝 JSON number 面积、非法布局、越界楼层与未知字段', () => {
    expect(() => roomCreateSchema.parse({ buildingId, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: 25 })).toThrow();
    expect(() => roomCreateSchema.parse({ buildingId, floor: 1, unitNo: 1, layoutType: 'STUDIO', areaSqm: '25.00' })).toThrow();
    expect(() => roomCreateSchema.parse({ buildingId, floor: 0, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' })).toThrow();
    expect(() => roomCreateSchema.parse({ buildingId, floor: 1, unitNo: 100, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' })).toThrow();
    expect(() => roomCreateSchema.parse({ buildingId, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', vacantDays: 3 })).toThrow();
    expect(() => roomCreateSchema.parse({ buildingId: 'not-a-uuid', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' })).toThrow();
    expect(() => roomCreateSchema.parse({ floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' })).toThrow();
  });

  it('vacantDays / vacant_days 任意嵌套位置均判定为只读字段', () => {
    const nested = { buildingId, rooms: [{ floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', extra: { vacant_days: 3 } }] };
    let errorCode: string | null = null;
    try {
      assertNoVacantDays(nested);
    } catch (caught) {
      expect(caught).toBeInstanceOf(DomainHttpException);
      expect((caught as DomainHttpException).getStatus()).toBe(400);
      errorCode = (caught as DomainHttpException).errorCode;
    }
    expect(errorCode).toBe('VACANT_DAYS_READONLY');
  });
});
