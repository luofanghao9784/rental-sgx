import { z } from 'zod';
import { DomainHttpException } from '../common/http-envelope';

// RQ-002 §4.1：金额/面积 Decimal(14,2)、比率 Decimal(14,4)，JSON 一律十进制字符串，拒绝 JSON number。
const MONEY_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const RATE_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/;

function isNaturalDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export const isoDateSchema = z.string().refine(isNaturalDate, '日期必须为合法的 YYYY-MM-DD 自然日');
export const decimalMoneySchema = z.string().regex(MONEY_PATTERN, '金额/面积必须为最多 2 位小数的十进制字符串（禁止 JSON number）');
export const decimalRateSchema = z.string().regex(RATE_PATTERN, '比率必须为最多 4 位小数的十进制字符串（禁止 JSON number）');

const VACANT_DAYS_KEYS = new Set(['vacantdays', 'vacant_days']);
function containsVacantDays(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsVacantDays);
  if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      if (VACANT_DAYS_KEYS.has(key.toLowerCase()) || containsVacantDays(nested)) return true;
    }
  }
  return false;
}

/** vacant_days 为只读计算字段（RQ-002 §4.5），任意写接口载荷出现即 400 VACANT_DAYS_READONLY。 */
export function assertNoVacantDays(payload: unknown): void {
  if (containsVacantDays(payload)) throw new DomainHttpException(400, 'VACANT_DAYS_READONLY', 'vacant_days 为只读计算字段，禁止写入');
}

export const projectCreateSchema = z
  .object({
    code: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(200),
    contractedAreaSqm: decimalMoneySchema,
    handoverDate: isoDateSchema,
    firstBatchPriceLow: decimalMoneySchema.optional(),
    firstBatchPriceHigh: decimalMoneySchema.optional(),
    occupancyTarget: decimalRateSchema.optional(),
    firstBatchReleaseCount: z.number().int().min(0).optional(),
  })
  .strict();

// 楼层/序号上限 99：默认房号规则为两位补零（TBD-RQ002-01 前），超出无法编址。
export const buildingCreateSchema = z
  .object({
    code: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(200),
    floorCount: z.number().int().min(1).max(99),
    roomsPerFloor: z.number().int().min(1).max(99),
  })
  .strict();

export const roomLayoutTypeSchema = z.enum(['TWO_BEDROOM', 'THREE_BEDROOM']);

const roomAttributesSchema = z
  .object({
    floor: z.number().int().min(1).max(99),
    unitNo: z.number().int().min(1).max(99),
    layoutType: roomLayoutTypeSchema,
    areaSqm: decimalMoneySchema,
    areaPending: z.boolean().optional(),
    isFurnishedDecoration: z.boolean().optional(),
    roomNumber: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export const roomCreateItemSchema = roomAttributesSchema.extend({ buildingId: z.string().uuid() }).strict();
export const roomCreateBatchSchema = z
  .object({ buildingId: z.string().uuid(), rooms: z.array(roomAttributesSchema).min(1).max(64) })
  .strict();
export const roomCreateSchema = z.union([roomCreateBatchSchema, roomCreateItemSchema]);

export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;
export type BuildingCreateInput = z.infer<typeof buildingCreateSchema>;
export type RoomCreateInput = z.infer<typeof roomCreateSchema>;
export type RoomCreateAttributes = z.infer<typeof roomAttributesSchema>;
export interface RoomCreateCommand { buildingId: string; rooms: RoomCreateAttributes[]; }

/** 单房间与批量信封两种载荷归一化为同一命令；批量信封的 buildingId 作用于全部房间。 */
export function toRoomCreateCommand(input: RoomCreateInput): RoomCreateCommand {
  if ('rooms' in input) return { buildingId: input.buildingId, rooms: input.rooms };
  const { buildingId, ...attributes } = input;
  return { buildingId, rooms: [attributes] };
}

const ROOM_NUMBER_KEYS = new Set(['roomnumber', 'room_number']);
function containsRoomNumber(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsRoomNumber);
  if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      if (ROOM_NUMBER_KEYS.has(key.toLowerCase()) || containsRoomNumber(nested)) return true;
    }
  }
  return false;
}

/** 房间编号落库后不可修改（RQ-002 §4.2），PATCH 载荷出现 roomNumber 即 409 ROOM_NUMBER_IMMUTABLE。 */
export function assertNoRoomNumber(payload: unknown): void {
  if (containsRoomNumber(payload)) throw new DomainHttpException(409, 'ROOM_NUMBER_IMMUTABLE', '房间编号落库后不可修改');
}

/** PATCH /rooms/:roomId：仅基础档案字段可改，必传 expectedVersion 做 version CAS（RQ-002 §6.2）。 */
export const roomUpdateSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
    areaSqm: decimalMoneySchema.optional(),
    areaPending: z.boolean().optional(),
    isFurnishedDecoration: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) => value.areaSqm !== undefined || value.areaPending !== undefined || value.isFurnishedDecoration !== undefined,
    '至少提供一个可更新字段（areaSqm/areaPending/isFurnishedDecoration）',
  );

export type RoomUpdateInput = z.infer<typeof roomUpdateSchema>;

export const furnitureCategorySchema = z.enum(['FURNITURE', 'APPLIANCE']);
export const furnitureItemStatusSchema = z.enum(['PENDING', 'CONFIGURED']);

// quantity 只做数字类型校验，整数/正整数规则交业务层抛 FURNITURE_QUANTITY_INVALID（RQ-002 §4.3）。
const furnitureItemSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    category: furnitureCategorySchema,
    quantity: z.number(),
    brandModel: z.string().trim().min(1).max(200).optional(),
    status: furnitureItemStatusSchema,
    referenceValue: decimalMoneySchema.optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

/** PUT /rooms/:roomId/furniture-items：空数组交给业务返回 400 FURNITURE_LIST_EMPTY（RQ-002 §4.3、§7 AC-2）。 */
export const furnitureItemsReplaceSchema = z
  .object({ items: z.array(furnitureItemSchema).max(200), expectedVersion: z.number().int().min(0) })
  .strict();

export type FurnitureItemInput = z.infer<typeof furnitureItemSchema>;
export type FurnitureItemsReplaceInput = z.infer<typeof furnitureItemsReplaceSchema>;

/** POST /rooms/:roomId/broadband/actions（RQ-002 §4.4、§6.2）：OPEN 时缴费方式二选一必填由业务层校验。 */
export const broadbandActionSchema = z
  .object({
    action: z.enum(['OPEN', 'SUSPEND', 'CANCEL']),
    paymentMethod: z.enum(['UNIFIED', 'TENANT_SELF']).optional(),
    accountNo: z.string().trim().min(1).max(64).optional(),
    remark: z.string().trim().max(200).optional(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export type BroadbandActionInput = z.infer<typeof broadbandActionSchema>;

/** POST /rooms/:roomId/door-lock/{grant,revoke}（RQ-002 §4.4、§6.2）：房号/房态不可经此接口修改，expectedVersion 必传。 */
export const doorLockActionSchema = z
  .object({
    contractId: z.string().uuid().optional(),
    remark: z.string().trim().max(200).optional(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export type DoorLockActionBody = z.infer<typeof doorLockActionSchema>;
/** POST /projects/:projectId/handover-batches（RQ-002 §4.6、§6.2）：批次面积 Decimal(14,2) 非负由业务层校验（负数 400 HANDOVER_AREA_NEGATIVE）。 */
export const handoverBatchCreateSchema = z
  .object({
    batchNo: z.string().trim().min(1).max(64),
    handoverDate: isoDateSchema,
    attachmentFileId: z.string().uuid().optional(),
    areaSqm: z
      .string()
      .regex(/^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/, '移交面积必须为最多两位小数的十进制字符串'),
    remark: z.string().trim().max(200).optional(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export type HandoverBatchCreateInput = z.infer<typeof handoverBatchCreateSchema>;
