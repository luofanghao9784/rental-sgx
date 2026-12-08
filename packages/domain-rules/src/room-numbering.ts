/**
 * 房间编号策略（RQ-002 §4.2 / §6.3 / TBD-RQ002-01）。
 *
 * 规则本身（最终编号口径）仍待确认，这里只固化可替换策略接口与默认实现：
 * 默认 `楼栋编码-pad2(楼层)-pad2(序号)`，例 `15-01-04`、`16-28-08`。
 */
export interface RoomNumberInput {
  buildingCode: string;
  floor: number;
  unitNo: number;
}

export interface RoomNumberGenerator {
  generate(input: RoomNumberInput): string;
}

export class RoomNumberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoomNumberError';
  }
}

function pad2(value: number, fieldName: string): string {
  if (!Number.isInteger(value) || value < 1 || value > 99) {
    throw new RoomNumberError(`${fieldName} 必须是 1..99 的整数，收到：${String(value)}`);
  }
  return String(value).padStart(2, '0');
}

/** 默认编号策略：只做两位补零，不引入额外业务口径。 */
export const DEFAULT_ROOM_NUMBER_GENERATOR: RoomNumberGenerator = {
  generate({ buildingCode, floor, unitNo }: RoomNumberInput): string {
    const normalizedCode = buildingCode.trim();
    if (!normalizedCode) {
      throw new RoomNumberError('buildingCode 不能为空');
    }
    return `${normalizedCode}-${pad2(floor, 'floor')}-${pad2(unitNo, 'unitNo')}`;
  },
};

/** 返回默认策略（便于后续按 TBD-RQ002-01 拍板结果整体替换）。 */
export function createDefaultRoomNumberGenerator(): RoomNumberGenerator {
  return DEFAULT_ROOM_NUMBER_GENERATOR;
}
