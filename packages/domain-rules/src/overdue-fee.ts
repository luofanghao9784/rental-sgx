/**
 * 时光序逾期违约金配置模型。
 *
 * 移植自参考仓库 `packages/domain-rules/src/overdue-fee.ts`（纯配置，不含自动计算逻辑），
 * 保留「配置块 + 默认值 + 保存校验」的结构，去掉全房通专属语义：
 * - 去掉「挂账（ON_ACCOUNT）」费用类型；
 * - 去掉「已收部分是否计逾期」及其周期口径；
 * - 起算口径改为时光序的「应收日」。
 *
 * 时光序口径（RQ-006 / RQ-008）：
 * - 逾期每天按月租 2% 收违约金（晚交 5 天 = 1200 × 2% × 5 = 120 元）；
 * - 违约金和当期房租一起出账补交；
 * - 逾期满 10 天由租赁负责人决定是否解约；
 * - 租赁负责人可减免无上限，系统记下谁减的（减免留痕属审计表，不在本配置内）。
 *
 * 本文件只管配置形状、默认值与保存校验。违约金计算、减免留痕、解约决策属于业务实现，
 * 由后续阶段按需求文档落地。
 */

/** 逾期满 10 天可解约（RQ-006 合同数值，可调整）。 */
export const OVERDUE_TERMINABLE_AFTER_DAYS = 10;

/** 时光序默认日违约金率：月租的 2%。 */
export const DEFAULT_OVERDUE_DAILY_RATE = '0.0200';

export const OVERDUE_FEE_VALIDATION_MESSAGE = '请勾选产生逾期违约金的费用类型（房租 / 其他费）';

export type OverdueFeeTypeKey = 'RENT' | 'OTHER_FEE';
export type OverdueFeeMode = 'UNIFIED' | 'SEPARATE';
/** 逾期起算口径：`DUE_DATE` = 应收日次日起算；`PERIOD_START` = 账期起日次日起算。 */
export type OverdueFeeStartFrom = '' | 'DUE_DATE' | 'PERIOD_START';
/** 计费基数：`MONTHLY_RENT` = 月租（时光序口径）；其余为通用口径。 */
export type OverdueFeeBasis = '' | 'OUTSTANDING' | 'RECEIVABLE' | 'MONTHLY_RENT';
export type OverdueFeeRecalcExisting = 'NO' | 'YES';
/** 违约金归入哪一期的账单：`CORRESPONDING` = 与当期房租一起出账。 */
export type OverdueFeeAccountPeriod = 'CORRESPONDING' | 'LATEST_UNPAID';
/** 押金是否可扣违约金：RQ-011 明确押金可扣逾期违约金。 */
export type OverdueFeeDepositScope = 'EXCLUDE_DEPOSIT' | 'INCLUDE_DEPOSIT';

export interface OverdueFeeRates {
  outstanding: string;
  receivable: string;
  monthlyRent: string;
}

export interface OverdueFeeBlock {
  startFrom: OverdueFeeStartFrom;
  /** 免罚天数；时光序无免罚期，默认 0。 */
  days: string;
  basis: OverdueFeeBasis;
  rates: OverdueFeeRates;
}

export interface OverdueFeeSeparateBlocks {
  rent: OverdueFeeBlock;
  otherFee: OverdueFeeBlock;
}

export interface OverdueFeeConfig {
  enabled: boolean;
  mode: OverdueFeeMode;
  feeTypes: OverdueFeeTypeKey[];
  unified: OverdueFeeBlock;
  separate: OverdueFeeSeparateBlocks;
  recalcExisting: OverdueFeeRecalcExisting;
  accountPeriod: OverdueFeeAccountPeriod;
  depositScope: OverdueFeeDepositScope;
}

export const OVERDUE_FEE_TYPE_KEYS: readonly OverdueFeeTypeKey[] = ['RENT', 'OTHER_FEE'];

function defaultBlock(): OverdueFeeBlock {
  return {
    startFrom: 'DUE_DATE',
    days: '0',
    basis: 'MONTHLY_RENT',
    rates: { outstanding: '', receivable: '', monthlyRent: DEFAULT_OVERDUE_DAILY_RATE },
  };
}

function emptyBlock(): OverdueFeeBlock {
  return {
    startFrom: '',
    days: '',
    basis: '',
    rates: { outstanding: '', receivable: '', monthlyRent: '' },
  };
}

/** 时光序默认配置：开启、统一设置、只对房租、按月租 2% 每天、与当期房租一起出账、押金可扣。 */
export function createDefaultOverdueFeeConfig(): OverdueFeeConfig {
  return {
    enabled: true,
    mode: 'UNIFIED',
    feeTypes: ['RENT'],
    unified: defaultBlock(),
    separate: {
      rent: defaultBlock(),
      otherFee: emptyBlock(),
    },
    recalcExisting: 'NO',
    accountPeriod: 'CORRESPONDING',
    depositScope: 'INCLUDE_DEPOSIT',
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function normalizeBlock(value: unknown, allowMonthlyRent: boolean): OverdueFeeBlock {
  const raw = asRecord(value);
  const rates = asRecord(raw.rates);
  return {
    startFrom: asEnum<OverdueFeeStartFrom>(raw.startFrom, ['', 'DUE_DATE', 'PERIOD_START'], ''),
    days: asText(raw.days),
    basis: asEnum<OverdueFeeBasis>(
      raw.basis,
      allowMonthlyRent ? ['', 'OUTSTANDING', 'RECEIVABLE', 'MONTHLY_RENT'] : ['', 'OUTSTANDING', 'RECEIVABLE'],
      '',
    ),
    rates: {
      outstanding: asText(rates.outstanding),
      receivable: asText(rates.receivable),
      monthlyRent: allowMonthlyRent ? asText(rates.monthlyRent) : '',
    },
  };
}

/** 把历史 / 局部 payload 合并成完整配置，未提供的字段回落到时光序默认值。 */
export function normalizeOverdueFeeConfig(value: unknown): OverdueFeeConfig {
  const defaults = createDefaultOverdueFeeConfig();
  if (value === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) {
    return defaults;
  }
  const raw = value as Record<string, unknown>;
  const separate = asRecord(raw.separate);
  const feeTypes = Array.isArray(raw.feeTypes)
    ? Array.from(
        new Set(
          raw.feeTypes.filter(
            (item): item is OverdueFeeTypeKey =>
              typeof item === 'string' && (OVERDUE_FEE_TYPE_KEYS as readonly string[]).includes(item),
          ),
        ),
      )
    : defaults.feeTypes;

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
    mode: asEnum<OverdueFeeMode>(raw.mode, ['UNIFIED', 'SEPARATE'], defaults.mode),
    feeTypes,
    unified: normalizeBlock(raw.unified, true),
    separate: {
      rent: normalizeBlock(separate.rent, true),
      otherFee: normalizeBlock(separate.otherFee, false),
    },
    recalcExisting: asEnum<OverdueFeeRecalcExisting>(raw.recalcExisting, ['NO', 'YES'], defaults.recalcExisting),
    accountPeriod: asEnum<OverdueFeeAccountPeriod>(
      raw.accountPeriod,
      ['CORRESPONDING', 'LATEST_UNPAID'],
      defaults.accountPeriod,
    ),
    depositScope: asEnum<OverdueFeeDepositScope>(
      raw.depositScope,
      ['EXCLUDE_DEPOSIT', 'INCLUDE_DEPOSIT'],
      defaults.depositScope,
    ),
  };
}

/**
 * 保存校验：开启违约金但统一设置下没有勾选任何费用类型。
 * 返回 null 表示通过；返回字符串是需要原样展示的提示文案。
 */
export function validateOverdueFeeConfig(value: unknown): string | null {
  const config = normalizeOverdueFeeConfig(value);
  if (!config.enabled) return null;
  if (config.mode === 'UNIFIED' && config.feeTypes.length === 0) {
    return OVERDUE_FEE_VALIDATION_MESSAGE;
  }
  return null;
}
