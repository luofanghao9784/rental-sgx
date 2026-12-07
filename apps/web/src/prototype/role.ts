/**
 * 原型角色与审批链。
 *
 * `/login` 用角色卡片一键进入；审批节点按角色做节点级校验，
 * 「没审完不能退款」由 `canActOnNode` 与 `allApproved` 共同保证。
 */
import type { ApprovalNode, ApprovalRole } from './types';

export type RoleKey = ApprovalRole | 'CLIENT_READONLY';

export interface RoleDefinition {
  key: RoleKey;
  name: string;
  person: string;
  description: string;
  /** 灰置入口：本轮不做内容。 */
  enabled: boolean;
  disabledReason?: string;
}

export const ROLES: RoleDefinition[] = [
  {
    key: 'LEASING',
    name: '租赁负责人',
    person: '测试-勿用·租赁负责人',
    description: '房源整备、租客初审、签约发起、退租验房、审批第 1 节点',
    enabled: true,
  },
  {
    key: 'FINANCE',
    name: '财务',
    person: '测试-勿用·财务',
    description: '收款、减免、逾期催收、审批第 4 节点（核对退款）',
    enabled: true,
  },
  {
    key: 'BUSINESS_MANAGER',
    name: '业务经理',
    person: '测试-勿用·业务经理',
    description: '住建终审、审批第 2 节点',
    enabled: true,
  },
  {
    key: 'REGIONAL_MANAGER',
    name: '分管 / 区域经理',
    person: '测试-勿用·区域经理',
    description: '审批第 3 节点',
    enabled: true,
  },
  {
    key: 'CLIENT_READONLY',
    name: '委托方只读',
    person: '测试-勿用·委托方',
    description: '只读查看房源与出租率',
    enabled: false,
    disabledReason: 'M1 交付，本轮不做内容',
  },
];

export const DEFAULT_ROLE: RoleKey = 'LEASING';

export function roleDefinition(key: RoleKey): RoleDefinition {
  const found = ROLES.find((item) => item.key === key);
  if (!found) throw new Error(`未知角色：${String(key)}`);
  return found;
}

export function roleName(key: RoleKey): string {
  return roleDefinition(key).name;
}

/** 退租四级审批链，顺序即节点顺序。 */
export const APPROVAL_CHAIN: Array<{ node: number; name: string; role: ApprovalRole }> = [
  { node: 1, name: '租赁负责人验房', role: 'LEASING' },
  { node: 2, name: '业务经理', role: 'BUSINESS_MANAGER' },
  { node: 3, name: '分管 / 区域经理', role: 'REGIONAL_MANAGER' },
  { node: 4, name: '财务核对退款', role: 'FINANCE' },
];

export function buildApprovalChain(): ApprovalNode[] {
  return APPROVAL_CHAIN.map((item) => ({
    node: item.node,
    name: item.name,
    role: item.role,
    status: 'PENDING' as const,
    actor: null,
    at: null,
    opinion: null,
  }));
}

export function currentNode(nodes: ApprovalNode[]): ApprovalNode | null {
  return nodes.find((node) => node.status === 'PENDING') ?? null;
}

export function allApproved(nodes: ApprovalNode[]): boolean {
  return nodes.length > 0 && nodes.every((node) => node.status === 'APPROVED');
}

/** 节点级权限：只有当前节点对应的角色能签。 */
export function canActOnNode(nodes: ApprovalNode[], role: RoleKey): boolean {
  const node = currentNode(nodes);
  if (!node) return false;
  return node.role === role;
}
