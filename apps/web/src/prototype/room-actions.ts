/**
 * 房源模块的写操作（流程 A：房源整备 → 可租）。
 *
 * 原型阶段没有后端，所有写操作都改内存 store。
 * 硬约束：
 * - 金额一律经 `@sgx/domain-rules/money` 收敛，禁止浮点；
 * - 房态由「家具家电是否配完 + 是否定价」推导，不允许页面直接写 status；
 * - 已在租的房间不允许改回未配完，也不允许重复定价。
 */
import { toMoneyStr } from '@sgx/domain-rules/money';
import { rentForArea } from './rules';
import { prototypeStore } from './store';
import type { PrototypeDataset, Room, RoomStatus } from './types';

export interface ActionResult {
  ok: boolean;
  message: string;
}

/** 只接受非负、最多两位小数的金额文本，避免把非法输入交给 Decimal。 */
const MONEY_INPUT = /^\d+(?:\.\d{1,2})?$/;

export function parseMoneyInput(text: string): string | null {
  const trimmed = text.trim();
  if (!MONEY_INPUT.test(trimmed)) return null;
  return toMoneyStr(trimmed);
}

/** 房态推导：已在租保持不变；配完且已定价才可租，否则仍是未配完。 */
export function nextRoomStatus(room: Room): RoomStatus {
  if (room.status === 'OCCUPIED') return 'OCCUPIED';
  return room.furnishingCompleted && room.monthlyRent ? 'AVAILABLE' : 'UNCLEARED';
}

function withRoom(
  dataset: PrototypeDataset,
  roomId: string,
  patch: (room: Room) => Room,
): PrototypeDataset | null {
  const index = dataset.rooms.findIndex((room) => room.id === roomId);
  if (index === -1) return null;
  const next = patch(dataset.rooms[index]);
  const rooms = [...dataset.rooms];
  rooms[index] = { ...next, status: nextRoomStatus(next) };
  return { ...dataset, rooms };
}

function commit(roomId: string, patch: (room: Room) => Room, message: string): ActionResult {
  const current = prototypeStore.getState();
  const dataset = withRoom(current.dataset, roomId, patch);
  if (!dataset) return { ok: false, message: `房间不存在：${roomId}` };
  prototypeStore.setState((previous) => ({
    ...previous,
    dataset,
    notice: { tone: 'success', text: message },
  }));
  return { ok: true, message };
}

function refuse(message: string): ActionResult {
  prototypeStore.setState((previous) => ({
    ...previous,
    notice: { tone: 'error', text: message },
  }));
  return { ok: false, message };
}

/** 勾选 / 取消一件家具家电。已在租的房间不允许改清单。 */
export function toggleFurnitureItem(roomId: string, itemId: string): ActionResult {
  const room = prototypeStore.getState().dataset.rooms.find((item) => item.id === roomId);
  if (!room) return refuse(`房间不存在：${roomId}`);
  if (room.status === 'OCCUPIED') return refuse('房间已在租，家具家电清单已随交接单固化，不可修改');
  const target = room.furnishing.find((item) => item.id === itemId);
  if (!target) return refuse(`清单项不存在：${itemId}`);

  return commit(
    roomId,
    (current) => {
      const furnishing = current.furnishing.map((item) =>
        item.id === itemId ? { ...item, configured: !item.configured } : item,
      );
      return {
        ...current,
        furnishing,
        furnishingCompleted: furnishing.every((item) => item.configured),
      };
    },
    `${target.name} 已${target.configured ? '撤回配置' : '完成配置'}`,
  );
}

/** 一键把剩余家具家电全部配完。 */
export function configureAllFurnishing(roomId: string): ActionResult {
  const room = prototypeStore.getState().dataset.rooms.find((item) => item.id === roomId);
  if (!room) return refuse(`房间不存在：${roomId}`);
  if (room.status === 'OCCUPIED') return refuse('房间已在租，家具家电清单已随交接单固化，不可修改');
  const missing = room.furnishing.filter((item) => !item.configured).length;
  if (missing === 0) return refuse('家具家电已全部配完，无需重复操作');

  return commit(
    roomId,
    (current) => ({
      ...current,
      furnishing: current.furnishing.map((item) => ({ ...item, configured: true })),
      furnishingCompleted: true,
    }),
    `已补齐 ${missing} 项家具家电`,
  );
}

/** 登记宽带账号。 */
export function registerBroadband(roomId: string): ActionResult {
  const room = prototypeStore.getState().dataset.rooms.find((item) => item.id === roomId);
  if (!room) return refuse(`房间不存在：${roomId}`);
  if (room.broadband.registered) return refuse('宽带已登记，无需重复操作');
  const at = prototypeStore.getState().today;

  return commit(
    roomId,
    (current) => ({
      ...current,
      broadband: {
        registered: true,
        account: `测试-勿用·宽带-${current.id}`,
        registeredAt: at,
      },
    }),
    `宽带已登记：测试-勿用·宽带-${roomId}`,
  );
}

/** 下发门锁密码。 */
export function issueDoorLock(roomId: string): ActionResult {
  const room = prototypeStore.getState().dataset.rooms.find((item) => item.id === roomId);
  if (!room) return refuse(`房间不存在：${roomId}`);
  if (room.doorLock.enabled) return refuse('门锁密码已下发，无需重复操作');
  const at = prototypeStore.getState().today;

  return commit(
    roomId,
    (current) => ({
      ...current,
      doorLock: {
        enabled: true,
        password: `测试-勿用·门锁-${current.id}`,
        issuedAt: at,
      },
    }),
    `门锁密码已下发：测试-勿用·门锁-${roomId}`,
  );
}

/** 按「面积 × 算例单价」给出定价建议；没有算例单价时返回 null。 */
export function suggestedRent(room: Room): string | null {
  if (!room.exampleUnitPrice) return null;
  return rentForArea(room.area, room.exampleUnitPrice);
}

/** 定价并置为可租。家具家电未配完时拒绝。 */
export function priceRoom(roomId: string, monthlyRentInput: string): ActionResult {
  const room = prototypeStore.getState().dataset.rooms.find((item) => item.id === roomId);
  if (!room) return refuse(`房间不存在：${roomId}`);
  if (room.status === 'OCCUPIED') return refuse('房间已在租，租金已由合同锁定，不可修改');
  if (!room.furnishingCompleted) {
    const missing = room.furnishing.filter((item) => !item.configured).length;
    return refuse(`家具家电未配完（还差 ${missing} 项），不可定价招租`);
  }
  const amount = parseMoneyInput(monthlyRentInput);
  if (!amount) return refuse('月租必须是非负金额，最多两位小数');
  if (amount === '0.00') return refuse('月租必须大于 0');

  return commit(
    roomId,
    (current) => ({ ...current, monthlyRent: amount }),
    `房间 ${roomId} 已定价 ${amount} 元/月，置为可租`,
  );
}
