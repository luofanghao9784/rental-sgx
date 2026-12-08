import { describe, expect, it } from 'vitest';
import type { ScopedRuleEntry } from '../src/rule-inheritance';
import {
  PROPERTY_RULE_ERROR_CODES,
  PropertyRuleError,
  accumulateHandoverArea,
  applyHandoverBatch,
  canModifyFurnitureList,
  canTransitionRoomToAvailable,
  evaluateFurnitureReadiness,
  summarizeHandoverByBuildingAndProject,
  validateFurnitureItems,
  type FurnitureItemInput,
  type HandoverLedgerState,
} from '../src/property-rules';

function buildSampleItems(configuredCount: number, totalCount = 15): FurnitureItemInput[] {
  return Array.from({ length: totalCount }, (_, idx) => ({
    name: `测试-勿用·家具项-${idx + 1}`,
    category: idx < 8 ? 'FURNITURE' : 'APPLIANCE',
    quantity: 1,
    brandModel: '测试-勿用·样稿型号',
    status: idx < configuredCount ? 'CONFIGURED' : 'PENDING',
  }));
}

describe('RQ-002 #57 家具家电配完准入判定', () => {
  it('清单为空时优先返回 FURNITURE_LIST_EMPTY', () => {
    const res = evaluateFurnitureReadiness({ items: [] });
    expect(res.ready).toBe(false);
    expect(res.errorCode).toBe(PROPERTY_RULE_ERROR_CODES.FURNITURE_LIST_EMPTY);
    expect(canTransitionRoomToAvailable({ items: [] })).toEqual({
      allowed: false,
      code: PROPERTY_RULE_ERROR_CODES.FURNITURE_LIST_EMPTY,
      message: res.message,
    });
  });

  it('样稿 15 项已配 12 项缺 3 项时拒绝转可租并返回缺项文案', () => {
    const res = evaluateFurnitureReadiness({ items: buildSampleItems(12, 15) });
    expect(res.ready).toBe(false);
    expect(res.errorCode).toBe(PROPERTY_RULE_ERROR_CODES.ROOM_NOT_READY);
    expect(res.missingCount).toBe(3);
    expect(res.message).toBe('家具家电未配完（还差 3 项），不可招租');
  });

  it('缺 1 项即拒绝招租，全部配完后立即允许转可租，新增未配项回退 false', () => {
    const almostReady = evaluateFurnitureReadiness({ items: buildSampleItems(14, 15) });
    expect(almostReady.ready).toBe(false);
    expect(almostReady.errorCode).toBe(PROPERTY_RULE_ERROR_CODES.ROOM_NOT_READY);
    expect(almostReady.missingCount).toBe(1);

    const readyItems = buildSampleItems(15, 15);
    const ready = evaluateFurnitureReadiness({ items: readyItems });
    expect(ready.ready).toBe(true);
    expect(ready.errorCode).toBeNull();
    expect(canTransitionRoomToAvailable({ items: readyItems }).allowed).toBe(true);

    const regressed = evaluateFurnitureReadiness({
      items: [...readyItems, { name: '测试-勿用·新增挂画', category: 'FURNITURE', quantity: 1, status: 'PENDING' }],
    });
    expect(regressed.ready).toBe(false);
    expect(regressed.errorCode).toBe(PROPERTY_RULE_ERROR_CODES.ROOM_NOT_READY);
    expect(regressed.missingCount).toBe(1);
  });

  it('校验数量非法与同房间重名（trim 后判重）', () => {
    expect(() => validateFurnitureItems([{ name: '测试-勿用·床', category: 'FURNITURE', quantity: 0, status: 'PENDING' }])).toThrowError(PropertyRuleError);
    expect(() =>
      validateFurnitureItems([
        { name: ' 测试-勿用·空调 ', category: 'APPLIANCE', quantity: 1, status: 'CONFIGURED' },
        { name: '测试-勿用·空调', category: 'APPLIANCE', quantity: 1, status: 'CONFIGURED' },
      ]),
    ).toThrowError(PropertyRuleError);
  });

  it('按项目 > 楼栋 > 房间规则继承核验必填配置项与数量达标', () => {
    const entries: ScopedRuleEntry[] = [
      { scopeType: 'PROJECT', scopeId: 'proj-sgx', ruleKey: 'furniture_required_items', businessType: null, rulePayload: { '测试-勿用·空调': 1, '测试-勿用·衣柜': 1 } },
      { scopeType: 'BUILDING', scopeId: 'bldg-15', ruleKey: 'furniture_required_items', businessType: null, rulePayload: { '测试-勿用·空调': 2 } },
      { scopeType: 'ROOM', scopeId: 'room-15-01-04', ruleKey: 'furniture_required_items', businessType: null, rulePayload: { '测试-勿用·书桌': 1 } },
      { scopeType: 'PROJECT', scopeId: 'proj-other', ruleKey: 'furniture_required_items', businessType: null, rulePayload: { '测试-勿用·不存在的项': 9 } },
    ];
    const base: FurnitureItemInput[] = [
      { name: '测试-勿用·空调', category: 'APPLIANCE', quantity: 1, status: 'CONFIGURED' },
      { name: '测试-勿用·衣柜', category: 'FURNITURE', quantity: 1, status: 'CONFIGURED' },
      { name: '测试-勿用·书桌', category: 'FURNITURE', quantity: 1, status: 'CONFIGURED' },
    ];
    const context = { projectId: 'proj-sgx', buildingId: 'bldg-15', roomId: 'room-15-01-04' };
    const failRes = evaluateFurnitureReadiness({ items: base, ruleInheritance: { entries, context } });
    expect(failRes.ready).toBe(false);
    expect(failRes.errorCode).toBe(PROPERTY_RULE_ERROR_CODES.ROOM_NOT_READY);
    expect(failRes.missingItems).toEqual(['测试-勿用·空调']);

    const sufficient = base.map((i) => (i.name === '测试-勿用·空调' ? { ...i, quantity: 2 } : i));
    expect(evaluateFurnitureReadiness({ items: sufficient, ruleInheritance: { entries, context } }).ready).toBe(true);
  });

  it('支持参数化样稿清单核验与在租锁定校验', () => {
    const res = evaluateFurnitureReadiness({
      items: [{ name: '测试-勿用·床垫', category: 'FURNITURE', quantity: 1, status: 'CONFIGURED' }],
      requiredItems: [{ name: '测试-勿用·床垫', minQuantity: 1 }, { name: '测试-勿用·热水器', minQuantity: 1 }],
    });
    expect(res.ready).toBe(false);
    expect(res.missingItems).toEqual(['测试-勿用·热水器']);
    expect(canModifyFurnitureList('OCCUPIED', false).allowed).toBe(false);
    expect(canModifyFurnitureList('AVAILABLE', true).allowed).toBe(false);
    expect(canModifyFurnitureList('AVAILABLE', false).allowed).toBe(true);
  });
});

describe('RQ-002 #60 累计移交建筑面积台账纯算法', () => {
  it('首批 32015.20 ㎡ 精度与 ROUND_HALF_UP 舍入正确且无浮点漂移', () => {
    expect(accumulateHandoverArea('0.00', '32015.20')).toBe('32015.20');
    expect(accumulateHandoverArea('0.10', '0.20')).toBe('0.30');
    expect(accumulateHandoverArea('32015.20', '0.005')).toBe('32015.21');
    expect(accumulateHandoverArea('32015.20', '0.00')).toBe('32015.20');
    expect(() => accumulateHandoverArea('32015.20', '-0.01')).toThrowError(PropertyRuleError);
  });

  it('增量批次累加、退回冲减非负校验、重复批次拦截与三面积独立', () => {
    const initial: HandoverLedgerState = { projectId: 'proj-sgx', contractedAreaSqm: '32015.20', roomAreaSumSqm: '29120.00', cumulativeAreaSqm: '0.00', batches: [] };
    const afterFirst = applyHandoverBatch(initial, { batchNo: '测试-勿用-BATCH-01', handoverDate: '2026-12-31', areaSqm: '32015.20', buildingId: 'bldg-15' });
    expect(afterFirst.cumulativeAreaSqm).toBe('32015.20');
    expect(afterFirst.contractedAreaSqm).toBe('32015.20');
    expect(afterFirst.roomAreaSumSqm).toBe('29120.00');
    expect(() => applyHandoverBatch(afterFirst, { batchNo: '测试-勿用-BATCH-02', handoverDate: '2026-12-31', areaSqm: '100.00' })).toThrowError(PropertyRuleError);

    const afterReturn = applyHandoverBatch(afterFirst, { batchNo: '测试-勿用-RET-01', handoverDate: '2027-01-05', areaSqm: '15.20', kind: 'RETURN', buildingId: 'bldg-15' });
    expect(afterReturn.cumulativeAreaSqm).toBe('32000.00');
    expect(() => applyHandoverBatch(afterReturn, { batchNo: '测试-勿用-RET-02', handoverDate: '2027-01-06', areaSqm: '32000.01', kind: 'RETURN' })).toThrowError(PropertyRuleError);
  });

  it('楼栋级与项目级汇总守恒断言', () => {
    const summary = summarizeHandoverByBuildingAndProject([
      { batchNo: '测试-勿用-B1', handoverDate: '2026-12-31', areaSqm: '16007.60', buildingId: 'bldg-15' },
      { batchNo: '测试-勿用-B2', handoverDate: '2027-01-02', areaSqm: '16007.60', buildingId: 'bldg-16' },
      { batchNo: '测试-勿用-B3', handoverDate: '2027-01-03', areaSqm: '100.55', buildingId: 'bldg-15', kind: 'RETURN' },
      { batchNo: '测试-勿用-B4', handoverDate: '2027-01-04', areaSqm: '50.00' },
    ]);
    expect(summary.byBuilding['bldg-15']).toBe('15907.05');
    expect(summary.byBuilding['bldg-16']).toBe('16007.60');
    expect(summary.unassignedProjectAreaSqm).toBe('50.00');
    expect(summary.projectTotalAreaSqm).toBe('31964.65');
    expect(summary.conserved).toBe(true);
  });
});
