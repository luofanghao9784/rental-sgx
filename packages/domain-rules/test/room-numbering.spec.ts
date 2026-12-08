import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROOM_NUMBER_GENERATOR,
  RoomNumberError,
  createDefaultRoomNumberGenerator,
  type RoomNumberGenerator,
} from '../src/room-numbering';

describe('RQ-002 #56 默认房间编号策略 RoomNumberGenerator', () => {
  it('按 楼栋-两位楼层-两位序号 生成（15-01-04 / 16-28-08）', () => {
    expect(DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: '15', floor: 1, unitNo: 4 })).toBe('15-01-04');
    expect(DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: '16', floor: 28, unitNo: 8 })).toBe('16-28-08');
    expect(DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: '15', floor: 10, unitNo: 1 })).toBe('15-10-01');
  });

  it('楼栋编码首尾空白被裁剪后再拼装', () => {
    expect(DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: ' 15 ', floor: 1, unitNo: 4 })).toBe('15-01-04');
  });

  it('编号策略可替换：实现 RoomNumberGenerator 的自定义策略可直接替换默认策略', () => {
    const custom: RoomNumberGenerator = {
      generate: ({ buildingCode, floor, unitNo }) => `${buildingCode.toUpperCase()}-F${floor}-U${unitNo}`,
    };
    expect(custom.generate({ buildingCode: '15', floor: 3, unitNo: 7 })).toBe('15-F3-U7');
    expect(createDefaultRoomNumberGenerator()).toBe(DEFAULT_ROOM_NUMBER_GENERATOR);
  });

  it('拒绝空楼栋号与非法楼层/序号，避免生成非法房号', () => {
    expect(() => DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: '  ', floor: 1, unitNo: 1 })).toThrow(
      RoomNumberError,
    );
    expect(() => DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: '15', floor: 0, unitNo: 1 })).toThrow(
      RoomNumberError,
    );
    expect(() => DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: '15', floor: 1, unitNo: 0 })).toThrow(
      RoomNumberError,
    );
    expect(() => DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: '15', floor: 1.5, unitNo: 1 })).toThrow(
      RoomNumberError,
    );
    expect(() => DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: '15', floor: 1, unitNo: 9.5 })).toThrow(
      RoomNumberError,
    );
    expect(() => DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: '15', floor: 100, unitNo: 1 })).toThrow(
      RoomNumberError,
    );
  });
});
