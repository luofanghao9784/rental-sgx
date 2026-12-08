import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import { assertNoRoomNumber, assertNoVacantDays, roomUpdateSchema } from '../../src/property/property-write.schemas';

describe('RQ-002 房间更新载荷契约（PATCH /rooms/:roomId）', () => {
  it('接受十进制字符串面积与布尔字段，保留 expectedVersion；strict 拒绝未知字段', () => {
    const parsed = roomUpdateSchema.parse({ expectedVersion: 3, areaSqm: '30.50', areaPending: false, isFurnishedDecoration: false });
    expect(parsed).toStrictEqual({ expectedVersion: 3, areaSqm: '30.50', areaPending: false, isFurnishedDecoration: false });
    expect(roomUpdateSchema.parse({ expectedVersion: 0, areaPending: true })).toStrictEqual({ expectedVersion: 0, areaPending: true });
    expect(() => roomUpdateSchema.parse({ expectedVersion: 0, areaSqm: '25.00', unknownField: 1 })).toThrow();
  });

  it('必传 expectedVersion、必须至少一个可更新字段，拒绝 JSON number 面积与负版本', () => {
    expect(() => roomUpdateSchema.parse({ areaSqm: '25.00' })).toThrow();
    expect(() => roomUpdateSchema.parse({ expectedVersion: 0 })).toThrow();
    expect(() => roomUpdateSchema.parse({ expectedVersion: 0, areaSqm: 25 })).toThrow();
    expect(() => roomUpdateSchema.parse({ expectedVersion: -1, areaSqm: '25.00' })).toThrow();
    expect(() => roomUpdateSchema.parse({ expectedVersion: 0, areaSqm: '25.005' })).toThrow();
  });

  it('roomNumber 载荷（含 room_number 与嵌套）抛 409 ROOM_NUMBER_IMMUTABLE，干净载荷放行', () => {
    const cleanPayload = { expectedVersion: 0, areaSqm: '25.00' };
    for (const payload of [{ expectedVersion: 0, roomNumber: '15-01-04' }, { expectedVersion: 0, room_number: '15-01-04' }, { expectedVersion: 0, meta: [{ RoomNumber: '15-01-04' }] }]) {
      let errorCode: string | null = null;
      try {
        assertNoRoomNumber(payload);
      } catch (error) {
        expect(error).toBeInstanceOf(DomainHttpException);
        expect((error as DomainHttpException).getStatus()).toBe(409);
        errorCode = (error as DomainHttpException).errorCode;
      }
      expect(errorCode).toBe('ROOM_NUMBER_IMMUTABLE');
    }
    assertNoRoomNumber(cleanPayload);
  });

  it('vacantDays/vacant_days 载荷抛 400 VACANT_DAYS_READONLY（只读计算字段）', () => {
    for (const payload of [{ expectedVersion: 0, vacantDays: 1 }, { expectedVersion: 0, nested: { vacant_days: 1 } }]) {
      let errorCode: string | null = null;
      try {
        assertNoVacantDays(payload);
      } catch (error) {
        expect(error).toBeInstanceOf(DomainHttpException);
        expect((error as DomainHttpException).getStatus()).toBe(400);
        errorCode = (error as DomainHttpException).errorCode;
      }
      expect(errorCode).toBe('VACANT_DAYS_READONLY');
    }
  });
});
