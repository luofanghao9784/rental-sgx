/**
 * 租客模块的写操作（流程 B：登记 → 现场初审 → 住建终审）。
 *
 * 原型阶段没有后端，所有写操作都改内存 store。
 * 硬约束：
 * - 证件号在「承租人 + 同住人」全库唯一，重复一律拦截（mock 层的内存唯一性校验）
 * - 一家庭一间：同一户口本户主页下已有在租合同时，终审不得通过
 * - 初审只有租赁负责人能做，终审只有业务经理能做，且必须按阶段顺序推进
 * - 页面不直接改 stage，一律走这里的 action
 */
import { roleDefinition, type RoleKey } from './role';
import { householdLeases, idCardHolder } from './selectors';
import { prototypeStore } from './store';
import type {
  Cohabitant,
  EmergencyContact,
  PrototypeDataset,
  ReviewRecord,
  Tenant,
  TenantStage,
} from './types';

export interface ActionResult {
  ok: boolean;
  message: string;
  /** 创建成功时返回新对象 id。 */
  id?: string;
}

const ID_CARD = /^\d{17}[\dXx]$/;
const PHONE = /^1\d{10}$/;

export interface TenantDraft {
  label: string;
  name: string;
  idCard: string;
  phone: string;
  gender: '男' | '女';
  age: number;
  education: string;
  householdAddress: string;
  employer: string;
  contactAddress: string;
  householdId: string;
  emergencyContact: EmergencyContact;
}

export interface CohabitantDraft {
  name: string;
  idCard: string;
  phone: string;
  relation: string;
}

function refuse(message: string): ActionResult {
  prototypeStore.setState((previous) => ({
    ...previous,
    notice: { tone: 'error', text: message },
  }));
  return { ok: false, message };
}

function commit(dataset: PrototypeDataset, message: string, id?: string): ActionResult {
  prototypeStore.setState((previous) => ({ ...previous, dataset, notice: { tone: 'success', text: message } }));
  return { ok: true, message, id };
}

function requireText(value: string, field: string): string | null {
  return value.trim() ? null : `${field}不能为空`;
}

/** 承租人 + 同住人共用的证件号 / 手机号格式校验。 */
function validateIdentity(idCard: string, phone: string): string | null {
  if (!ID_CARD.test(idCard.trim())) return '证件号必须是 18 位（末位可为 X）';
  if (!PHONE.test(phone.trim())) return '手机号必须是 11 位且以 1 开头';
  return null;
}

function nextTenantId(dataset: PrototypeDataset): string {
  let index = 1;
  while (dataset.tenants.some((tenant) => tenant.id === `T-N${index}`)) index += 1;
  return `T-N${index}`;
}

function nextCohabitantId(dataset: PrototypeDataset, tenantId: string): string {
  let index = 1;
  while (dataset.cohabitants.some((item) => item.id === `${tenantId}-CO${index}`)) index += 1;
  return `${tenantId}-CO${index}`;
}

/** 承租人草稿校验。返回可读原因，null 表示通过。 */
export function validateTenantDraft(dataset: PrototypeDataset, draft: TenantDraft): string | null {
  const missing =
    requireText(draft.label, '档案标识') ??
    requireText(draft.name, '姓名') ??
    requireText(draft.householdId, '家庭（户口本户主页）') ??
    requireText(draft.emergencyContact.name, '紧急联系人姓名') ??
    requireText(draft.emergencyContact.relation, '紧急联系人关系');
  if (missing) return missing;

  const identityError = validateIdentity(draft.idCard, draft.phone);
  if (identityError) return identityError;
  if (!PHONE.test(draft.emergencyContact.phone.trim())) return '紧急联系人手机号必须是 11 位且以 1 开头';
  if (!Number.isInteger(draft.age) || draft.age <= 0 || draft.age > 120) return '年龄必须是 1–120 的整数';

  const holder = idCardHolder(dataset, draft.idCard.trim());
  if (holder) return `证件号已存在（${holder.label}），不可重复登记`;
  return null;
}

/**
 * 同住人草稿校验。
 *
 * `tenantIdCard` 传入时额外校验「不能与承租人本人证件号相同」，
 * 登记页在租客还没落库时用它做预检。
 */
export function validateCohabitantDraft(
  dataset: PrototypeDataset,
  draft: CohabitantDraft,
  tenantIdCard?: string,
): string | null {
  const missing = requireText(draft.name, '同住人姓名') ?? requireText(draft.relation, '与承租人关系');
  if (missing) return missing;

  const identityError = validateIdentity(draft.idCard, draft.phone);
  if (identityError) return identityError;

  if (tenantIdCard && draft.idCard.trim() === tenantIdCard.trim()) {
    return '证件号与承租人本人重复，不可添加';
  }

  const holder = idCardHolder(dataset, draft.idCard.trim());
  if (holder) {
    return holder.kind === 'tenant'
      ? `证件号与承租人 ${holder.label} 重复，不可添加`
      : `证件号已被其他同住人占用（${holder.label}），不可重复添加`;
  }
  return null;
}

/** 登记租客。 */
export function createTenant(draft: TenantDraft): ActionResult {
  const state = prototypeStore.getState();
  const { dataset } = state;

  const problem = validateTenantDraft(dataset, draft);
  if (problem) return refuse(problem);

  const id = nextTenantId(dataset);
  const tenant: Tenant = {
    id,
    label: draft.label.trim(),
    name: draft.name.trim(),
    idCard: draft.idCard.trim(),
    phone: draft.phone.trim(),
    gender: draft.gender,
    age: draft.age,
    education: draft.education.trim() || '未填',
    householdAddress: draft.householdAddress.trim() || '未填',
    employer: draft.employer.trim() || '未填',
    contactAddress: draft.contactAddress.trim() || '未填',
    emergencyContact: {
      name: draft.emergencyContact.name.trim(),
      phone: draft.emergencyContact.phone.trim(),
      relation: draft.emergencyContact.relation.trim(),
    },
    householdId: draft.householdId.trim(),
    stage: 'PENDING_INITIAL',
    initialReview: null,
    finalReview: null,
    createdAt: state.today,
  };

  return commit({ ...dataset, tenants: [...dataset.tenants, tenant] }, `租客 ${tenant.label} 已登记，进入待初审`, id);
}

/** 新增同住人。证件号与承租人 / 其他同住人重复时拦截。 */
export function addCohabitant(tenantId: string, draft: CohabitantDraft): ActionResult {
  const { dataset } = prototypeStore.getState();
  const tenant = dataset.tenants.find((item) => item.id === tenantId);
  if (!tenant) return refuse(`租客不存在：${tenantId}`);

  const problem = validateCohabitantDraft(dataset, draft, tenant.idCard);
  if (problem) return refuse(problem);

  const cohabitant: Cohabitant = {
    id: nextCohabitantId(dataset, tenantId),
    tenantId,
    name: draft.name.trim(),
    idCard: draft.idCard.trim(),
    phone: draft.phone.trim(),
    relation: draft.relation.trim(),
  };

  return commit(
    { ...dataset, cohabitants: [...dataset.cohabitants, cohabitant] },
    `同住人 ${cohabitant.name} 已添加`,
    cohabitant.id,
  );
}

/** 移除同住人。 */
export function removeCohabitant(tenantId: string, cohabitantId: string): ActionResult {
  const { dataset } = prototypeStore.getState();
  const target = dataset.cohabitants.find(
    (item) => item.id === cohabitantId && item.tenantId === tenantId,
  );
  if (!target) return refuse(`同住人不存在：${cohabitantId}`);

  return commit(
    { ...dataset, cohabitants: dataset.cohabitants.filter((item) => item.id !== cohabitantId) },
    `同住人 ${target.name} 已移除`,
  );
}

const STAGE_LABEL: Record<TenantStage, string> = {
  PENDING_INITIAL: '待初审',
  PENDING_FINAL: '待终审',
  APPROVED: '已通过',
  REJECTED: '已驳回',
};

function reviewRecord(role: RoleKey, at: string, conclusion: '通过' | '不通过', opinion: string): ReviewRecord {
  const definition = roleDefinition(role);
  return {
    reviewer: definition.person,
    reviewerRole: definition.key,
    at,
    conclusion,
    opinion: opinion.trim() || (conclusion === '通过' ? '材料齐全，同意通过' : '材料不齐，退回补正'),
  };
}

function applyReview(
  tenantId: string,
  from: TenantStage,
  to: TenantStage,
  role: RoleKey,
  conclusion: '通过' | '不通过',
  opinion: string,
): ActionResult {
  const state = prototypeStore.getState();
  const { dataset } = state;
  const index = dataset.tenants.findIndex((item) => item.id === tenantId);
  if (index === -1) return refuse(`租客不存在：${tenantId}`);

  const tenant = dataset.tenants[index];
  if (tenant.stage !== from) {
    return refuse(`当前阶段是「${STAGE_LABEL[tenant.stage]}」，不能执行该审核`);
  }

  const record = reviewRecord(role, state.today, conclusion, opinion);
  const next: Tenant = {
    ...tenant,
    stage: to,
    initialReview: from === 'PENDING_INITIAL' ? record : tenant.initialReview,
    finalReview: from === 'PENDING_FINAL' ? record : tenant.finalReview,
  };
  const tenants = [...dataset.tenants];
  tenants[index] = next;

  return commit(
    { ...dataset, tenants },
    `${tenant.label} ${from === 'PENDING_INITIAL' ? '现场初审' : '住建终审'}${conclusion}，进入「${STAGE_LABEL[to]}」`,
  );
}

/** 现场初审：租赁负责人。 */
export function reviewInitial(
  tenantId: string,
  conclusion: '通过' | '不通过',
  opinion: string,
): ActionResult {
  const state = prototypeStore.getState();
  if (state.role !== 'LEASING') {
    return refuse(`现场初审由租赁负责人执行，当前角色是「${roleDefinition(state.role).name}」`);
  }
  return applyReview(
    tenantId,
    'PENDING_INITIAL',
    conclusion === '通过' ? 'PENDING_FINAL' : 'REJECTED',
    'LEASING',
    conclusion,
    opinion,
  );
}

/** 住建终审：业务经理。通过前必须过「一家庭一间」校验。 */
export function reviewFinal(
  tenantId: string,
  conclusion: '通过' | '不通过',
  opinion: string,
): ActionResult {
  const state = prototypeStore.getState();
  if (state.role !== 'BUSINESS_MANAGER') {
    return refuse(`住建终审由业务经理执行，当前角色是「${roleDefinition(state.role).name}」`);
  }
  const tenant = state.dataset.tenants.find((item) => item.id === tenantId);
  if (!tenant) return refuse(`租客不存在：${tenantId}`);

  if (conclusion === '通过') {
    const leases = householdLeases(state.dataset, tenant.householdId);
    if (leases.length > 0) {
      const first = leases[0];
      return refuse(
        `一家庭一间：家庭「${tenant.householdId}」名下已有在租房间 ${first.roomId}（合同 ${first.contractId}），终审不可通过`,
      );
    }
  }

  return applyReview(
    tenantId,
    'PENDING_FINAL',
    conclusion === '通过' ? 'APPROVED' : 'REJECTED',
    'BUSINESS_MANAGER',
    conclusion,
    opinion,
  );
}
