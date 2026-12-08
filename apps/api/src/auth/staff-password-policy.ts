import { DomainHttpException } from '../common/http-envelope';

/**
 * P-01 §4 员工初始密码与重置密码策略（`STAFF_PASSWORD_POLICY`，配置化兜底值）。
 * 复杂度口径仍属 TBD-AUTH-05 待签字项：测试断言读取本常量，不得在测试中写死字面量。
 */
export const STAFF_PASSWORD_POLICY = Object.freeze({
  minLength: 12,
  maxLength: 64,
  minCharacterClasses: 3,
} as const);

export interface StaffPasswordContext {
  username?: string | null;
  name?: string | null;
}

const CHARACTER_CLASS_PATTERNS = [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/] as const;

/** 返回全部策略违规原因（空数组即通过）。纯函数，供 Zod / 服务与单测共用。 */
export function evaluateStaffPassword(password: string, context: StaffPasswordContext = {}): string[] {
  const violations: string[] = [];
  if (typeof password !== 'string' || password.length < STAFF_PASSWORD_POLICY.minLength) {
    violations.push(`密码长度不得少于 ${STAFF_PASSWORD_POLICY.minLength} 字符`);
  } else if (password.length > STAFF_PASSWORD_POLICY.maxLength) {
    violations.push(`密码长度不得超过 ${STAFF_PASSWORD_POLICY.maxLength} 字符`);
  }
  const classes = CHARACTER_CLASS_PATTERNS.filter((pattern) => pattern.test(password)).length;
  if (classes < STAFF_PASSWORD_POLICY.minCharacterClasses) {
    violations.push(`密码至少包含大写字母、小写字母、数字、符号中的 ${STAFF_PASSWORD_POLICY.minCharacterClasses} 类`);
  }
  const username = (context.username ?? '').trim().toLowerCase();
  if (username.length > 0 && password.toLowerCase().includes(username)) {
    violations.push('密码不得包含用户名');
  }
  const name = (context.name ?? '').trim();
  if (name.length > 0 && password.includes(name)) {
    violations.push('密码不得包含姓名');
  }
  return violations;
}

/** 密码不合规统一抛 400 VALIDATION_ERROR；错误信息只描述原因，不回显密码原文。 */
export function assertStaffPassword(password: string, context: StaffPasswordContext = {}): string {
  const violations = evaluateStaffPassword(password, context);
  if (violations.length > 0) {
    throw new DomainHttpException(400, 'VALIDATION_ERROR', violations.join('；'), [{ field: 'password', violations }]);
  }
  return password;
}