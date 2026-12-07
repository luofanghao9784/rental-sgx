/**
 * 流程 B：登记 → 现场初审 → 住建终审。
 *
 * 锁的是业务口径，不是页面渲染：
 * - 证件号在「承租人 + 同住人」全库唯一，重复一律拦截且不落库
 * - 初审只有租赁负责人能做，终审只有业务经理能做，且必须按阶段顺序推进
 * - 一家庭一间：同一户口本户主页下已有在租合同时，终审不得通过
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { cohabitantsOf, householdLeases, idCardHolder } from '@/prototype/selectors';
import { prototypeStore, resetDemo, setRole } from '@/prototype/store';
import {
  addCohabitant,
  createTenant,
  removeCohabitant,
  reviewFinal,
  reviewInitial,
  validateCohabitantDraft,
  validateTenantDraft,
  type CohabitantDraft,
  type TenantDraft,
} from '@/prototype/tenant-actions';
import type { Tenant } from '@/prototype/types';

function tenant(tenantId: string): Tenant {
  const found = prototypeStore.getState().dataset.tenants.find((item) => item.id === tenantId);
  if (!found) throw new Error(`测试数据缺少租客 ${tenantId}`);
  return found;
}

/** 一份能通过全部校验的演示草稿；证件号与手机号在全库唯一。 */
function draft(overrides: Partial<TenantDraft> = {}): TenantDraft {
  return {
    label: '测试-勿用·租客新登记',
    name: '测试-勿用·新客',
    idCard: '520102199405127777',
    phone: '13800007777',
    gender: '女',
    age: 32,
    education: '本科',
    householdAddress: '测试-勿用·户籍地-新',
    employer: '测试-勿用·单位-新',
    contactAddress: '测试-勿用·联系地址-新',
    householdId: '测试-勿用·户口本-新',
    emergencyContact: {
      name: '测试-勿用·紧急联系人-新',
      phone: '13800007778',
      relation: '直系亲属',
    },
    ...overrides,
  };
}

function cohabitantDraft(overrides: Partial<CohabitantDraft> = {}): CohabitantDraft {
  return {
    name: '测试-勿用·新客同住人',
    idCard: '520102199705127778',
    phone: '13800007779',
    relation: '配偶',
    ...overrides,
  };
}

describe('流程 B：登记 → 现场初审 → 住建终审', () => {
  beforeEach(() => {
    resetDemo();
  });

  it('登记成功后进入待初审，登记日取基准今天', () => {
    const result = createTenant(draft());
    expect(result.ok).toBe(true);
    expect(result.id).toBe('T-N1');
    const created = tenant('T-N1');
    expect(created.stage).toBe('PENDING_INITIAL');
    expect(created.createdAt).toBe('2026-12-08');
    expect(created.initialReview).toBeNull();
    expect(created.finalReview).toBeNull();
  });

  it('登记内容做去空格与默认值收敛', () => {
    createTenant(
      draft({
        label: '  测试-勿用·租客新登记  ',
        name: '  测试-勿用·新客  ',
        education: '',
        householdAddress: '',
        employer: '',
        contactAddress: '',
      }),
    );
    const created = tenant('T-N1');
    expect(created.label).toBe('测试-勿用·租客新登记');
    expect(created.name).toBe('测试-勿用·新客');
    expect(created.education).toBe('未填');
    expect(created.householdAddress).toBe('未填');
    expect(created.employer).toBe('未填');
    expect(created.contactAddress).toBe('未填');
  });

  it('必填项缺失时拒绝登记并说明是哪一项', () => {
    expect(createTenant(draft({ label: '   ' })).message).toBe('档案标识不能为空');
    expect(createTenant(draft({ name: '' })).message).toBe('姓名不能为空');
    expect(createTenant(draft({ householdId: '' })).message).toBe('家庭（户口本户主页）不能为空');
    expect(
      createTenant(draft({ emergencyContact: { name: '', phone: '13800007778', relation: '直系亲属' } }))
        .message,
    ).toBe('紧急联系人姓名不能为空');
    expect(
      createTenant(draft({ emergencyContact: { name: '测试-勿用·紧急联系人-新', phone: '13800007778', relation: '' } }))
        .message,
    ).toBe('紧急联系人关系不能为空');
  });

  it('证件号与手机号格式非法时拒绝登记', () => {
    expect(createTenant(draft({ idCard: '52010219940512777' })).message).toBe(
      '证件号必须是 18 位（末位可为 X）',
    );
    expect(createTenant(draft({ phone: '23800007777' })).message).toBe('手机号必须是 11 位且以 1 开头');
    expect(
      createTenant(draft({ emergencyContact: { name: '测试-勿用·紧急联系人-新', phone: '1380000', relation: '直系亲属' } }))
        .message,
    ).toBe('紧急联系人手机号必须是 11 位且以 1 开头');
  });

  it('年龄不是 1–120 的整数时拒绝登记', () => {
    expect(createTenant(draft({ age: 0 })).message).toBe('年龄必须是 1–120 的整数');
    expect(createTenant(draft({ age: 121 })).message).toBe('年龄必须是 1–120 的整数');
    expect(createTenant(draft({ age: 30.5 })).message).toBe('年龄必须是 1–120 的整数');
  });

  it('证件号与已有承租人重复时拦截，且不落库', () => {
    const before = prototypeStore.getState().dataset.tenants.length;
    const result = createTenant(draft({ idCard: tenant('T-甲').idCard }));
    expect(result.ok).toBe(false);
    expect(result.message).toBe('证件号已存在（测试-勿用·租客甲），不可重复登记');
    expect(prototypeStore.getState().dataset.tenants.length).toBe(before);
  });

  it('证件号与已有同住人重复时同样拦截', () => {
    const holder = idCardHolder(prototypeStore.getState().dataset, '520102199305121901');
    expect(holder).toEqual({ kind: 'cohabitant', label: '同住人（配偶）' });
    const result = createTenant(draft({ idCard: '520102199305121901' }));
    expect(result.ok).toBe(false);
    expect(result.message).toBe('证件号已存在（同住人（配偶）），不可重复登记');
  });

  it('校验函数只读，不改数据集', () => {
    const before = prototypeStore.getState().dataset;
    expect(validateTenantDraft(before, draft({ idCard: tenant('T-甲').idCard }))).toBe(
      '证件号已存在（测试-勿用·租客甲），不可重复登记',
    );
    expect(validateTenantDraft(before, draft())).toBeNull();
    expect(prototypeStore.getState().dataset).toBe(before);
  });

  it('新增同住人成功，并挂在承租人名下', () => {
    const result = addCohabitant('T-甲', cohabitantDraft());
    expect(result.ok).toBe(true);
    const rows = cohabitantsOf(prototypeStore.getState().dataset, 'T-甲');
    expect(rows.length).toBe(3);
    expect(rows[2].id).toBe('T-甲-CO1');
    expect(rows[2].relation).toBe('配偶');
  });

  it('同住人证件号与承租人本人重复时拦截', () => {
    const result = addCohabitant('T-甲', cohabitantDraft({ idCard: tenant('T-甲').idCard }));
    expect(result.ok).toBe(false);
    expect(result.message).toBe('证件号与承租人本人重复，不可添加');
  });

  it('同住人证件号与其他承租人重复时拦截', () => {
    const result = addCohabitant('T-甲', cohabitantDraft({ idCard: tenant('T-乙').idCard }));
    expect(result.ok).toBe(false);
    expect(result.message).toBe('证件号与承租人 测试-勿用·租客乙 重复，不可添加');
  });

  it('同住人证件号与其他同住人重复时拦截', () => {
    const result = addCohabitant('T-甲', cohabitantDraft({ idCard: '520102199305121901' }));
    expect(result.ok).toBe(false);
    expect(result.message).toBe('证件号已被其他同住人占用（同住人（配偶）），不可重复添加');
  });

  it('同住人必填与格式校验', () => {
    expect(addCohabitant('T-甲', cohabitantDraft({ name: '' })).message).toBe('同住人姓名不能为空');
    expect(addCohabitant('T-甲', cohabitantDraft({ relation: '' })).message).toBe('与承租人关系不能为空');
    expect(addCohabitant('T-甲', cohabitantDraft({ idCard: 'x' })).message).toBe(
      '证件号必须是 18 位（末位可为 X）',
    );
    expect(addCohabitant('T-甲', cohabitantDraft({ phone: '123' })).message).toBe(
      '手机号必须是 11 位且以 1 开头',
    );
  });

  it('同住人预检在承租人未落库时也能识别与本人重复', () => {
    const dataset = prototypeStore.getState().dataset;
    const problem = validateCohabitantDraft(
      dataset,
      cohabitantDraft({ idCard: draft().idCard }),
      draft().idCard,
    );
    expect(problem).toBe('证件号与承租人本人重复，不可添加');
  });

  it('给不存在的租客加同住人返回明确错误', () => {
    expect(addCohabitant('T-不存在', cohabitantDraft()).message).toBe('租客不存在：T-不存在');
  });

  it('移除同住人成功，且不影响其他同住人', () => {
    expect(removeCohabitant('T-甲', 'CO-甲-1').ok).toBe(true);
    const rows = cohabitantsOf(prototypeStore.getState().dataset, 'T-甲');
    expect(rows.map((item) => item.id)).toEqual(['CO-甲-2']);
  });

  it('移除不存在的同住人返回明确错误', () => {
    expect(removeCohabitant('T-甲', 'CO-甲-9').message).toBe('同住人不存在：CO-甲-9');
    expect(removeCohabitant('T-乙', 'CO-甲-1').message).toBe('同住人不存在：CO-甲-1');
  });

  it('初审只能由租赁负责人执行', () => {
    setRole('FINANCE');
    const result = reviewInitial('T-乙', '通过', '');
    expect(result.ok).toBe(false);
    expect(result.message).toBe('现场初审由租赁负责人执行，当前角色是「财务」');
    expect(tenant('T-乙').stage).toBe('PENDING_INITIAL');
  });

  it('初审通过后进入待终审，并留下初审记录', () => {
    const result = reviewInitial('T-乙', '通过', '测试-勿用·材料齐全');
    expect(result.ok).toBe(true);
    const target = tenant('T-乙');
    expect(target.stage).toBe('PENDING_FINAL');
    expect(target.initialReview).toEqual({
      reviewer: '测试-勿用·租赁负责人',
      reviewerRole: 'LEASING',
      at: '2026-12-08',
      conclusion: '通过',
      opinion: '测试-勿用·材料齐全',
    });
    expect(target.finalReview).toBeNull();
  });

  it('初审不通过直接驳回，不进入终审', () => {
    expect(reviewInitial('T-乙', '不通过', '').ok).toBe(true);
    const target = tenant('T-乙');
    expect(target.stage).toBe('REJECTED');
    expect(target.initialReview?.conclusion).toBe('不通过');
    expect(target.initialReview?.opinion).toBe('材料不齐，退回补正');
  });

  it('阶段不匹配时审核被拒绝，阶段保持不变', () => {
    expect(reviewInitial('T-丙', '通过', '').message).toBe('当前阶段是「待终审」，不能执行该审核');
    setRole('BUSINESS_MANAGER');
    expect(reviewFinal('T-乙', '通过', '').message).toBe('当前阶段是「待初审」，不能执行该审核');
    expect(tenant('T-乙').stage).toBe('PENDING_INITIAL');
  });

  it('审核不存在的租客返回明确错误', () => {
    expect(reviewInitial('T-不存在', '通过', '').message).toBe('租客不存在：T-不存在');
    setRole('BUSINESS_MANAGER');
    expect(reviewFinal('T-不存在', '通过', '').message).toBe('租客不存在：T-不存在');
  });

  it('终审只能由业务经理执行', () => {
    setRole('LEASING');
    const result = reviewFinal('T-丙', '通过', '');
    expect(result.ok).toBe(false);
    expect(result.message).toBe('住建终审由业务经理执行，当前角色是「租赁负责人」');
    expect(tenant('T-丙').stage).toBe('PENDING_FINAL');
  });

  it('终审通过后进入已通过，并留下终审记录', () => {
    setRole('BUSINESS_MANAGER');
    expect(reviewFinal('T-丙', '通过', '测试-勿用·住建终审通过').ok).toBe(true);
    const target = tenant('T-丙');
    expect(target.stage).toBe('APPROVED');
    expect(target.finalReview).toEqual({
      reviewer: '测试-勿用·业务经理',
      reviewerRole: 'BUSINESS_MANAGER',
      at: '2026-12-08',
      conclusion: '通过',
      opinion: '测试-勿用·住建终审通过',
    });
    expect(target.initialReview?.reviewerRole).toBe('LEASING');
  });

  it('一家庭一间：同户口本已有在租合同时终审不可通过', () => {
    const leases = householdLeases(prototypeStore.getState().dataset, '测试-勿用·户口本-甲');
    expect(leases.length).toBe(1);
    expect(leases[0].contractId).toBe('C-A');
    expect(leases[0].roomId).toBe('15-01-01');

    expect(reviewInitial('T-戊', '通过', '').ok).toBe(true);
    setRole('BUSINESS_MANAGER');
    const result = reviewFinal('T-戊', '通过', '');
    expect(result.ok).toBe(false);
    expect(result.message).toBe(
      '一家庭一间：家庭「测试-勿用·户口本-甲」名下已有在租房间 15-01-01（合同 C-A），终审不可通过',
    );
    expect(tenant('T-戊').stage).toBe('PENDING_FINAL');
  });

  it('一家庭一间只拦「通过」，终审不通过不受影响', () => {
    reviewInitial('T-戊', '通过', '');
    setRole('BUSINESS_MANAGER');
    expect(reviewFinal('T-戊', '不通过', '').ok).toBe(true);
    expect(tenant('T-戊').stage).toBe('REJECTED');
  });

  it('登记 → 初审 → 终审全链路走通', () => {
    const created = createTenant(draft());
    expect(created.id).toBe('T-N1');
    expect(reviewInitial('T-N1', '通过', '').ok).toBe(true);
    expect(tenant('T-N1').stage).toBe('PENDING_FINAL');
    setRole('BUSINESS_MANAGER');
    expect(reviewFinal('T-N1', '通过', '').ok).toBe(true);
    expect(tenant('T-N1').stage).toBe('APPROVED');
    expect(tenant('T-N1').finalReview?.reviewerRole).toBe('BUSINESS_MANAGER');
  });

  it('审核动作不会改动租客总数与其他租客阶段', () => {
    const before = prototypeStore.getState().dataset.tenants;
    reviewInitial('T-乙', '通过', '');
    const after = prototypeStore.getState().dataset.tenants;
    expect(after.length).toBe(before.length);
    expect(after.filter((item) => item.stage === 'APPROVED').length).toBe(
      before.filter((item) => item.stage === 'APPROVED').length,
    );
    expect(after.find((item) => item.id === 'T-丁')?.stage).toBe('PENDING_INITIAL');
  });
});
