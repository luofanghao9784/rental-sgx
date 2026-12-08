import { addMoney, compareMoney, isNegativeMoney, isZeroMoney, subMoney, toDecimal, toMoneyStr, type DecimalInput } from './money';
import { resolveEffectiveRules, type ScopedRuleEntry } from './rule-inheritance';

export const PROPERTY_RULE_ERROR_CODES = {
  FURNITURE_LIST_EMPTY: 'FURNITURE_LIST_EMPTY',
  FURNITURE_QUANTITY_INVALID: 'FURNITURE_QUANTITY_INVALID',
  FURNITURE_ITEM_DUPLICATED: 'FURNITURE_ITEM_DUPLICATED',
  ROOM_NOT_READY: 'ROOM_NOT_READY',
  ROOM_OCCUPIED_FURNITURE_LOCKED: 'ROOM_OCCUPIED_FURNITURE_LOCKED',
  HANDOVER_AREA_NEGATIVE: 'HANDOVER_AREA_NEGATIVE',
  HANDOVER_CUMULATIVE_NEGATIVE: 'HANDOVER_CUMULATIVE_NEGATIVE',
  HANDOVER_BATCH_DUPLICATED: 'HANDOVER_BATCH_DUPLICATED',
  HANDOVER_AREA_INVALID: 'HANDOVER_AREA_INVALID',
} as const;

export type PropertyRuleErrorCode = (typeof PROPERTY_RULE_ERROR_CODES)[keyof typeof PROPERTY_RULE_ERROR_CODES];

export class PropertyRuleError extends Error {
  readonly code: PropertyRuleErrorCode;
  constructor(code: PropertyRuleErrorCode, message: string) {
    super(message);
    this.name = 'PropertyRuleError';
    this.code = code;
  }
}

export type FurnitureCategory = 'FURNITURE' | 'APPLIANCE';
export type FurnitureItemStatus = 'PENDING' | 'CONFIGURED';
export type PropertyRoomStatus = 'UNCLEARED' | 'AVAILABLE' | 'OCCUPIED' | 'CHECKING_OUT';

export interface FurnitureItemInput {
  name: string;
  category: FurnitureCategory;
  quantity: number;
  brandModel?: string | null;
  status: FurnitureItemStatus;
  referenceValue?: DecimalInput | null;
}

export interface RequiredFurnitureSpec {
  name: string;
  minQuantity?: number;
}

export interface FurnitureReadinessInput {
  items: FurnitureItemInput[];
  requiredItems?: RequiredFurnitureSpec[];
  ruleInheritance?: {
    entries: ScopedRuleEntry[];
    context: { projectId: string; buildingId?: string | null; roomId?: string | null; businessType?: string | null };
    ruleKey?: string;
  };
}

export interface FurnitureReadinessResult {
  ready: boolean;
  errorCode: PropertyRuleErrorCode | null;
  missingCount: number;
  missingItems: string[];
  message: string;
}

export type RoomTransitionCheckResult =
  | { allowed: true }
  | { allowed: false; code: PropertyRuleErrorCode; message: string };

const DEFAULT_FURNITURE_RULE_KEY = 'furniture_required_items';

export function validateFurnitureItems(items: FurnitureItemInput[]): void {
  if (items.length === 0) {
    throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.FURNITURE_LIST_EMPTY, '家具家电清单为空，不可招租');
  }
  const seen = new Set<string>();
  for (const item of items) {
    const normalized = item.name.trim();
    if (!normalized) {
      throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.FURNITURE_LIST_EMPTY, '家具家电名称不能为空');
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.FURNITURE_QUANTITY_INVALID, `家具家电「${normalized}」数量必须为大于 0 的整数`);
    }
    if (seen.has(normalized)) {
      throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.FURNITURE_ITEM_DUPLICATED, `同一房间家具家电名称重复：${normalized}`);
    }
    seen.add(normalized);
    if (item.referenceValue !== undefined && item.referenceValue !== null && isNegativeMoney(item.referenceValue)) {
      throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.HANDOVER_AREA_NEGATIVE, `家具家电「${normalized}」参考价值不能为负`);
    }
  }
}

function resolveRequiredSpecs(input: FurnitureReadinessInput): RequiredFurnitureSpec[] {
  const merged = new Map<string, number>();
  for (const spec of input.requiredItems ?? []) {
    const key = spec.name.trim();
    if (key) merged.set(key, Math.max(1, Math.trunc(spec.minQuantity ?? 1)));
  }
  if (input.ruleInheritance) {
    const ruleKey = input.ruleInheritance.ruleKey ?? DEFAULT_FURNITURE_RULE_KEY;
    const resolved = resolveEffectiveRules(input.ruleInheritance.entries, input.ruleInheritance.context).find((r) => r.ruleKey === ruleKey);
    if (resolved) {
      for (const [rawName, rawQty] of Object.entries(resolved.effectiveValue)) {
        const key = rawName.trim();
        const qty = typeof rawQty === 'number' && Number.isInteger(rawQty) && rawQty > 0 ? rawQty : 1;
        if (key) merged.set(key, qty);
      }
    }
  }
  return Array.from(merged.entries()).map(([name, minQuantity]) => ({ name, minQuantity }));
}

export function evaluateFurnitureReadiness(input: FurnitureReadinessInput): FurnitureReadinessResult {
  if (input.items.length === 0) {
    return { ready: false, errorCode: PROPERTY_RULE_ERROR_CODES.FURNITURE_LIST_EMPTY, missingCount: 0, missingItems: [], message: '家具家电清单为空，不可招租' };
  }
  validateFurnitureItems(input.items);

  const byName = new Map<string, FurnitureItemInput>();
  const missingSet = new Set<string>();
  for (const item of input.items) {
    const key = item.name.trim();
    byName.set(key, item);
    if (item.status !== 'CONFIGURED') missingSet.add(key);
  }
  for (const req of resolveRequiredSpecs(input)) {
    const found = byName.get(req.name);
    if (!found || found.status !== 'CONFIGURED' || found.quantity < (req.minQuantity ?? 1)) {
      missingSet.add(req.name);
    }
  }
  const missingItems = Array.from(missingSet);
  if (missingItems.length > 0) {
    return {
      ready: false,
      errorCode: PROPERTY_RULE_ERROR_CODES.ROOM_NOT_READY,
      missingCount: missingItems.length,
      missingItems,
      message: `家具家电未配完（还差 ${missingItems.length} 项），不可招租`,
    };
  }
  return { ready: true, errorCode: null, missingCount: 0, missingItems: [], message: '家具家电已配完，可招租' };
}

export function canTransitionRoomToAvailable(input: FurnitureReadinessInput): RoomTransitionCheckResult {
  const res = evaluateFurnitureReadiness(input);
  return res.ready ? { allowed: true } : { allowed: false, code: res.errorCode ?? PROPERTY_RULE_ERROR_CODES.ROOM_NOT_READY, message: res.message };
}

export function canModifyFurnitureList(roomStatus: PropertyRoomStatus, hasActiveContract: boolean): RoomTransitionCheckResult {
  if (hasActiveContract || roomStatus === 'OCCUPIED' || roomStatus === 'CHECKING_OUT') {
    return { allowed: false, code: PROPERTY_RULE_ERROR_CODES.ROOM_OCCUPIED_FURNITURE_LOCKED, message: '房间已在租或存在未终止合同，家具家电清单已锁定不可修改' };
  }
  return { allowed: true };
}

export type HandoverBatchKind = 'HANDOVER' | 'RETURN';

export interface HandoverBatchInput {
  batchNo: string;
  handoverDate: string;
  areaSqm: DecimalInput;
  buildingId?: string | null;
  kind?: HandoverBatchKind;
}

export interface HandoverLedgerState {
  projectId: string;
  contractedAreaSqm: string;
  roomAreaSumSqm: string;
  cumulativeAreaSqm: string;
  batches: HandoverBatchInput[];
}

export interface HandoverSummary {
  byBuilding: Record<string, string>;
  unassignedProjectAreaSqm: string;
  projectTotalAreaSqm: string;
  conserved: boolean;
}

function parseNonNegativeArea(value: DecimalInput): string {
  let formatted: string;
  try {
    const d = toDecimal(value);
    if (!d.isFinite()) throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.HANDOVER_AREA_INVALID, '移交面积非法');
    formatted = toMoneyStr(d);
  } catch (err) {
    if (err instanceof PropertyRuleError) throw err;
    throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.HANDOVER_AREA_INVALID, '移交面积非法');
  }
  if (isNegativeMoney(formatted)) {
    throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.HANDOVER_AREA_NEGATIVE, '移交建筑面积不能为负数');
  }
  return formatted;
}

export function accumulateHandoverArea(currentCumulativeSqm: DecimalInput, batchAreaSqm: DecimalInput): string {
  const current = parseNonNegativeArea(currentCumulativeSqm);
  const delta = parseNonNegativeArea(batchAreaSqm);
  return isZeroMoney(delta) ? current : addMoney(current, delta);
}

export function applyHandoverBatch(ledger: HandoverLedgerState, batch: HandoverBatchInput): HandoverLedgerState {
  const kind: HandoverBatchKind = batch.kind ?? 'HANDOVER';
  const normalizedArea = parseNonNegativeArea(batch.areaSqm);
  const duplicated = ledger.batches.some(
    (b) => b.batchNo === batch.batchNo || ((b.kind ?? 'HANDOVER') === kind && b.handoverDate === batch.handoverDate),
  );
  if (duplicated) {
    throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.HANDOVER_BATCH_DUPLICATED, `移交批次重复：${batch.batchNo}`);
  }
  const nextCumulative =
    kind === 'HANDOVER' ? accumulateHandoverArea(ledger.cumulativeAreaSqm, normalizedArea) : subMoney(ledger.cumulativeAreaSqm, normalizedArea);
  if (isNegativeMoney(nextCumulative)) {
    throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.HANDOVER_CUMULATIVE_NEGATIVE, '累计移交建筑面积不得为负');
  }
  return { ...ledger, cumulativeAreaSqm: nextCumulative, batches: [...ledger.batches, { ...batch, kind, areaSqm: normalizedArea }] };
}

export function summarizeHandoverByBuildingAndProject(batches: HandoverBatchInput[]): HandoverSummary {
  const byBuilding: Record<string, string> = {};
  let unassigned = '0.00';
  let projectTotal = '0.00';
  for (const batch of batches) {
    const kind: HandoverBatchKind = batch.kind ?? 'HANDOVER';
    const area = parseNonNegativeArea(batch.areaSqm);
    const apply = (base: string): string => (kind === 'HANDOVER' ? addMoney(base, area) : subMoney(base, area));
    projectTotal = apply(projectTotal);
    if (isNegativeMoney(projectTotal)) {
      throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.HANDOVER_CUMULATIVE_NEGATIVE, '累计移交建筑面积不得为负');
    }
    if (batch.buildingId) {
      const nextBldg = apply(byBuilding[batch.buildingId] ?? '0.00');
      if (isNegativeMoney(nextBldg)) {
        throw new PropertyRuleError(PROPERTY_RULE_ERROR_CODES.HANDOVER_CUMULATIVE_NEGATIVE, `楼栋 ${batch.buildingId} 累计移交面积不得为负`);
      }
      byBuilding[batch.buildingId] = nextBldg;
    } else {
      unassigned = apply(unassigned);
    }
  }
  const sumBuildings = Object.values(byBuilding).reduce((acc, v) => addMoney(acc, v), unassigned);
  return { byBuilding, unassignedProjectAreaSqm: unassigned, projectTotalAreaSqm: projectTotal, conserved: compareMoney(sumBuildings, projectTotal) === 0 };
}
