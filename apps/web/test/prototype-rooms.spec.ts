/**
 * 流程 A：房源整备 → 可租。
 *
 * 锁的是业务口径，不是页面渲染：
 * - 未配完不可定价、不可招租，且原因文案必须能读出「还差 N 项」
 * - 配完 + 定价后房态推导为可租
 * - 已在租的房间不允许改清单、不允许改价
 * - 金额输入必须经 Decimal 收敛，非法输入一律拒绝
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  configureAllFurnishing,
  issueDoorLock,
  nextRoomStatus,
  parseMoneyInput,
  priceRoom,
  registerBroadband,
  suggestedRent,
  toggleFurnitureItem,
} from '@/prototype/room-actions';
import { roomView } from '@/prototype/selectors';
import { prototypeStore, resetDemo } from '@/prototype/store';
import type { Room } from '@/prototype/types';

function room(roomId: string): Room {
  const found = prototypeStore.getState().dataset.rooms.find((item) => item.id === roomId);
  if (!found) throw new Error(`测试数据缺少房间 ${roomId}`);
  return found;
}

/** 15-01-04 是整备演示房间：未配完、缺 3 项家具家电、未定价。 */
const DEMO_ROOM = '15-01-04';

describe('流程 A：房源整备 → 可租', () => {
  beforeEach(() => {
    resetDemo();
  });

  it('演示房间初始为未配完，缺 3 项家具家电', () => {
    const target = room(DEMO_ROOM);
    const view = roomView(target);
    expect(target.status).toBe('UNCLEARED');
    expect(target.furnishingCompleted).toBe(false);
    expect(view.missingFurnishing).toBe(3);
    expect(view.canList).toBe(false);
  });

  it('未配完时招租原因必须写明还差几项', () => {
    const view = roomView(room(DEMO_ROOM));
    expect(view.blockReason).toBe('家具家电未配完（还差 3 项），不可招租');
  });

  it('逐项勾选家具家电，缺项数随之减少', () => {
    const first = room(DEMO_ROOM).furnishing.find((item) => !item.configured);
    if (!first) throw new Error('演示房间应当存在未配置项');
    const result = toggleFurnitureItem(DEMO_ROOM, first.id);
    expect(result.ok).toBe(true);
    expect(roomView(room(DEMO_ROOM)).missingFurnishing).toBe(2);
  });

  it('勾选后可以再撤回，缺项数恢复', () => {
    const first = room(DEMO_ROOM).furnishing.find((item) => !item.configured);
    if (!first) throw new Error('演示房间应当存在未配置项');
    toggleFurnitureItem(DEMO_ROOM, first.id);
    toggleFurnitureItem(DEMO_ROOM, first.id);
    expect(roomView(room(DEMO_ROOM)).missingFurnishing).toBe(3);
  });

  it('未配完时定价被拒绝，且不改变房态', () => {
    const result = priceRoom(DEMO_ROOM, '1200');
    expect(result.ok).toBe(false);
    expect(result.message).toBe('家具家电未配完（还差 3 项），不可定价招租');
    expect(room(DEMO_ROOM).status).toBe('UNCLEARED');
    expect(room(DEMO_ROOM).monthlyRent).toBeNull();
  });

  it('一键全部配完后仍然未定价，房态保持未配完', () => {
    const result = configureAllFurnishing(DEMO_ROOM);
    expect(result.ok).toBe(true);
    expect(result.message).toBe('已补齐 3 项家具家电');
    const target = room(DEMO_ROOM);
    expect(target.furnishingCompleted).toBe(true);
    expect(target.status).toBe('UNCLEARED');
    expect(roomView(target).blockReason).toBe('房间未定价，不可招租');
  });

  it('配完并定价 1200 后房态转为可租，招租不再被拦截', () => {
    configureAllFurnishing(DEMO_ROOM);
    const result = priceRoom(DEMO_ROOM, '1200');
    expect(result.ok).toBe(true);
    const target = room(DEMO_ROOM);
    expect(target.monthlyRent).toBe('1200.00');
    expect(target.status).toBe('AVAILABLE');
    expect(roomView(target).canList).toBe(true);
    expect(roomView(target).blockReason).toBeNull();
  });

  it('定价按 Decimal 收敛到两位小数', () => {
    configureAllFurnishing(DEMO_ROOM);
    priceRoom(DEMO_ROOM, '1200.5');
    expect(room(DEMO_ROOM).monthlyRent).toBe('1200.50');
  });

  it('非法月租输入一律拒绝', () => {
    configureAllFurnishing(DEMO_ROOM);
    expect(priceRoom(DEMO_ROOM, 'abc').ok).toBe(false);
    expect(priceRoom(DEMO_ROOM, '-1200').ok).toBe(false);
    expect(priceRoom(DEMO_ROOM, '1200.123').ok).toBe(false);
    expect(priceRoom(DEMO_ROOM, '0').ok).toBe(false);
    expect(room(DEMO_ROOM).status).toBe('UNCLEARED');
  });

  it('金额输入解析只接受非负两位小数', () => {
    expect(parseMoneyInput('1200')).toBe('1200.00');
    expect(parseMoneyInput(' 1200.5 ')).toBe('1200.50');
    expect(parseMoneyInput('1200.555')).toBeNull();
    expect(parseMoneyInput('-1')).toBeNull();
    expect(parseMoneyInput('')).toBeNull();
    expect(parseMoneyInput('12a')).toBeNull();
  });

  it('已在租房间不允许改家具家电清单', () => {
    const occupied = room('15-01-01');
    const first = occupied.furnishing[0];
    const result = toggleFurnitureItem('15-01-01', first.id);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('房间已在租，家具家电清单已随交接单固化，不可修改');
  });

  it('已在租房间不允许重新定价', () => {
    const result = priceRoom('15-01-01', '999');
    expect(result.ok).toBe(false);
    expect(room('15-01-01').monthlyRent).toBe('1200.00');
  });

  it('不存在的房间返回明确错误', () => {
    expect(toggleFurnitureItem('99-99-99', 'x').ok).toBe(false);
    expect(priceRoom('99-99-99', '1200').message).toBe('房间不存在：99-99-99');
  });

  it('宽带登记与门锁下发各自幂等', () => {
    expect(registerBroadband(DEMO_ROOM).ok).toBe(true);
    expect(room(DEMO_ROOM).broadband.registered).toBe(true);
    expect(room(DEMO_ROOM).broadband.account).toBe(`测试-勿用·宽带-${DEMO_ROOM}`);
    expect(registerBroadband(DEMO_ROOM).ok).toBe(false);

    expect(issueDoorLock(DEMO_ROOM).ok).toBe(true);
    expect(room(DEMO_ROOM).doorLock.enabled).toBe(true);
    expect(issueDoorLock(DEMO_ROOM).ok).toBe(false);
  });

  it('登记宽带与下发门锁使用基准今天作为登记日', () => {
    registerBroadband(DEMO_ROOM);
    issueDoorLock(DEMO_ROOM);
    expect(room(DEMO_ROOM).broadband.registeredAt).toBe('2026-12-08');
    expect(room(DEMO_ROOM).doorLock.issuedAt).toBe('2026-12-08');
  });

  it('已全部配完时重复「一键配完」被拒绝', () => {
    configureAllFurnishing(DEMO_ROOM);
    const result = configureAllFurnishing(DEMO_ROOM);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('家具家电已全部配完，无需重复操作');
  });

  it('定价建议只在有算例单价时给出，且等于面积 × 单价', () => {
    expect(suggestedRent(room('15-01-05'))).toBe('1200.00');
    expect(suggestedRent(room(DEMO_ROOM))).toBeNull();
  });

  it('房态推导：配完 + 定价才可租，已在租保持不变', () => {
    const base = room('15-01-05');
    expect(nextRoomStatus({ ...base, status: 'UNCLEARED', monthlyRent: null })).toBe('UNCLEARED');
    expect(nextRoomStatus({ ...base, status: 'UNCLEARED', monthlyRent: '1200.00' })).toBe('AVAILABLE');
    expect(nextRoomStatus({ ...base, status: 'OCCUPIED', monthlyRent: null })).toBe('OCCUPIED');
  });

  it('电费提醒与断电只针对在租房间', () => {
    // 15-01-01 在租、余额 12.00：低于 20 元要提醒。
    expect(roomView(room('15-01-01')).electricityLow).toBe(true);
    expect(roomView(room('15-01-01')).powerCut).toBe(false);
    // 15-01-04 未配完、余额 0.00：没有用电主体，不该弹提醒也不该标断电。
    expect(roomView(room(DEMO_ROOM)).electricityLow).toBe(false);
    expect(roomView(room(DEMO_ROOM)).powerCut).toBe(false);
    // 15-01-03 在租、余额 85.50：既不提醒也不断电。
    expect(roomView(room('15-01-03')).electricityLow).toBe(false);
    expect(roomView(room('15-01-03')).powerCut).toBe(false);
  });

  it('整备动作不改动房间总数与其他房间房态', () => {
    const before = prototypeStore.getState().dataset.rooms;
    const beforeOccupied = before.filter((item) => item.status === 'OCCUPIED').length;
    configureAllFurnishing(DEMO_ROOM);
    priceRoom(DEMO_ROOM, '1200');
    const after = prototypeStore.getState().dataset.rooms;
    expect(after.length).toBe(448);
    expect(after.filter((item) => item.status === 'OCCUPIED').length).toBe(beforeOccupied);
    expect(after.filter((item) => item.status === 'AVAILABLE').length).toBe(
      before.filter((item) => item.status === 'AVAILABLE').length + 1,
    );
  });
});
