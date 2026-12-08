#!/usr/bin/env node
/**
 * 测试环境种子账号脚本（Issue #294）。
 *
 * 由 `deploy/staging-entrypoint.sh` 在 `prisma migrate deploy` 之后调用，
 * 幂等创建「测试-勿用」管理员账号，使 CloudBase 测试环境在
 * NEXT_PUBLIC_PROTOTYPE_MODE=false 下有可登录的真实账号。
 *
 * 口令只来自环境变量 STAGING_SEED_PASSWORD（由 CI secret 注入），不写进仓库与日志。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
const { DEFAULT_STAGING_SEED_USERNAME, buildStaffSeedData } = require('../dist/staging/staff-seed.js');

const password = process.env.STAGING_SEED_PASSWORD;
if (!password) {
  console.error('[seed-staging] 缺少 STAGING_SEED_PASSWORD 环境变量，拒绝创建测试账号');
  process.exit(1);
}
const username = process.env.STAGING_SEED_USERNAME || DEFAULT_STAGING_SEED_USERNAME;

let seed;
try {
  seed = buildStaffSeedData({ username, password });
} catch (error) {
  console.error(`[seed-staging] 种子账号参数不合法：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const prisma = new PrismaClient();
try {
  const existing = await prisma.staffAccount.findUnique({ where: { username } });
  const staff = existing
    ? await prisma.staffAccount.update({
        where: { id: existing.id },
        data: {
          passwordHash: seed.passwordHash,
          nameCipher: seed.nameCipher,
          nameBlindIndex: seed.nameBlindIndex,
          phoneCipher: seed.phoneCipher,
          phoneBlindIndex: seed.phoneBlindIndex,
          status: 'ACTIVE',
          dataScopeMode: 'ALL_PROJECTS',
          version: { increment: 1 },
        },
      })
    : await prisma.staffAccount.create({
        data: {
          username: seed.username,
          passwordHash: seed.passwordHash,
          nameCipher: seed.nameCipher,
          nameBlindIndex: seed.nameBlindIndex,
          phoneCipher: seed.phoneCipher,
          phoneBlindIndex: seed.phoneBlindIndex,
          status: 'ACTIVE',
          dataScopeMode: 'ALL_PROJECTS',
        },
      });

  await prisma.$transaction([
    prisma.staffRoleBinding.deleteMany({ where: { staffId: staff.id } }),
    prisma.staffRoleBinding.createMany({
      data: seed.roles.map((roleCode) => ({ staffId: staff.id, roleCode, createdBy: 'system:seed-staging' })),
    }),
    prisma.staffProjectScope.deleteMany({ where: { staffId: staff.id } }),
  ]);

  console.log(`[seed-staging] 测试-勿用管理员账号就绪 username=${seed.username} roles=${seed.roles.join(',')}`);
} catch (error) {
  console.error(`[seed-staging] 写入种子账号失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}