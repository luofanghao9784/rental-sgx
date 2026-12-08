import { describe, expect, it } from 'vitest';
import { createFixedClock } from '../src/clock';
import { DEFAULT_DEPOSIT_AMOUNT, DEFAULT_EARNEST_AMOUNT } from '../src/leasing-rules';
import {
  RoomLifecycleError, calculateEarnestOffset, evaluateContractRenewal,
  evaluateEarlyTermination, receiveEarnestDeposit, replayRoomStatusHistory,
  settleEarnestDeposit, transitionRoomStatus, validateRoomExchange,
} from '../src/room-lifecycle';

describe('RQ-004 房态全流程纯领域规则', () => {
  describe('房态状态机转移守卫与历史回放（#61）', () => {
    it('禁止跳态', () => {
      expect(() => transitionRoomStatus({ fromStatus: 'UNCLEARED', event: 'PREPARE_READY', furnitureConfigured: false, priced: true }))
        .toThrow(new RoomLifecycleError('ROOM_STATUS_TRANSITION_INVALID', '房间未配完或未定价，禁止转为可租'));
      expect(() => transitionRoomStatus({ fromStatus: 'AVAILABLE', event: 'START_CHECKOUT' }))
        .toThrow(new RoomLifecycleError('ROOM_STATUS_TRANSITION_INVALID', '非法房态转移: AVAILABLE -> START_CHECKOUT'));
      expect(() => transitionRoomStatus({ fromStatus: 'OCCUPIED', event: 'COMPLETE_CHECKOUT', checkoutApprovedAndSettled: true }))
        .toThrow(new RoomLifecycleError('ROOM_STATUS_TRANSITION_INVALID', '非法房态转移: OCCUPIED -> COMPLETE_CHECKOUT'));
      expect(() => transitionRoomStatus({ fromStatus: 'CHECKING_OUT', event: 'COMPLETE_CHECKOUT', checkoutApprovedAndSettled: false }))
        .toThrow(new RoomLifecycleError('ROOM_STATUS_TRANSITION_INVALID', '退租未完成审批与结算，禁止直回可租'));
    });

    it('历史可完整回放', () => {
      const s1 = transitionRoomStatus({ fromStatus: 'UNCLEARED', event: 'PREPARE_READY', furnitureConfigured: true, priced: true });
      const s2 = transitionRoomStatus({ fromStatus: s1.toStatus, event: 'CHECK_IN' });
      const s3 = transitionRoomStatus({ fromStatus: s2.toStatus, event: 'RENEW' });
      const s4 = transitionRoomStatus({ fromStatus: s3.toStatus, event: 'START_CHECKOUT' });
      const s5 = transitionRoomStatus({ fromStatus: s4.toStatus, event: 'COMPLETE_CHECKOUT', checkoutApprovedAndSettled: true });
      const replayed = replayRoomStatusHistory('UNCLEARED', [
        { fromStatus: 'UNCLEARED', toStatus: s1.toStatus, event: 'PREPARE_READY', occurredAt: '2026-03-01T09:00:00+08:00', reason: '测试-勿用·配完定价' },
        { fromStatus: 'AVAILABLE', toStatus: s2.toStatus, event: 'CHECK_IN', occurredAt: '2026-03-10T10:00:00+08:00', reason: '测试-勿用·签约入住' },
        { fromStatus: 'OCCUPIED', toStatus: s3.toStatus, event: 'RENEW', occurredAt: '2026-11-09T10:00:00+08:00', reason: '测试-勿用·续租同房' },
        { fromStatus: 'OCCUPIED', toStatus: s4.toStatus, event: 'START_CHECKOUT', occurredAt: '2026-12-08T10:00:00+08:00', reason: '测试-勿用·发起退租' },
        { fromStatus: 'CHECKING_OUT', toStatus: s5.toStatus, event: 'COMPLETE_CHECKOUT', occurredAt: '2026-12-09T10:00:00+08:00', reason: '测试-勿用·结算释放' },
      ]);
      expect(replayed.currentStatus).toBe('AVAILABLE');
      expect(replayed.entries).toHaveLength(5);
      expect(replayed.entries.map((e) => e.toStatus)).toEqual(['AVAILABLE', 'OCCUPIED', 'OCCUPIED', 'CHECKING_OUT', 'AVAILABLE']);
    });
  });

  describe('留房定金与抵扣（#62）', () => {
    it('默认抵房租实收 4100.00', () => {
      const held = receiveEarnestDeposit({ roomLabel: '测试-勿用·房间 15-01-05', tenantLabel: '测试-勿用·租客甲', hasActiveHeldEarnest: false });
      expect(held.amount).toBe(DEFAULT_EARNEST_AMOUNT);
      expect(held.status).toBe('HELD');
      const offset = calculateEarnestOffset({ monthlyRent: '1200.00', firstPeriodMonths: 3, depositAmount: DEFAULT_DEPOSIT_AMOUNT, earnestAmount: held.amount, offsetMode: 'RENT' });
      expect(offset.firstPeriodRentGross).toBe('3600.00');
      expect(offset.rentOffset).toBe('500.00');
      expect(offset.firstPeriodRentNet).toBe('3100.00');
      expect(offset.depositOffset).toBe('0.00');
      expect(offset.depositNet).toBe('1000.00');
      expect(offset.firstDayTotal).toBe('4100.00');
    });

    it('抵押金科目归属且实收不变', () => {
      const offset = calculateEarnestOffset({ monthlyRent: '1200.00', firstPeriodMonths: 3, depositAmount: '1000.00', earnestAmount: '500.00', offsetMode: 'DEPOSIT' });
      expect(offset.rentOffset).toBe('0.00');
      expect(offset.firstPeriodRentNet).toBe('3600.00');
      expect(offset.depositOffset).toBe('500.00');
      expect(offset.depositNet).toBe('500.00');
      expect(offset.firstDayTotal).toBe('4100.00');
    });

    it('拦截重复收定金、退定/没收与抵扣边界', () => {
      expect(() => receiveEarnestDeposit({ roomLabel: '测试-勿用·房间 15-01-05', tenantLabel: '测试-勿用·租客甲', hasActiveHeldEarnest: true }))
        .toThrow(new RoomLifecycleError('DEPOSIT_ALREADY_PAID', '当前房间已存在有效留房定金'));
      const forfeited = settleEarnestDeposit({ currentStatus: 'HELD', amount: '500.00', action: 'FORFEIT', reason: '测试-勿用·租客反悔' });
      expect(forfeited.status).toBe('FORFEITED');
      expect(forfeited.eventType).toBe('DEPOSIT_FORFEITED');
      expect(forfeited.refundAmount).toBe('0.00');
      const refunded = settleEarnestDeposit({ currentStatus: 'HELD', amount: '500.00', action: 'REFUND', reason: '测试-勿用·协商退定' });
      expect(refunded.status).toBe('REFUNDED');
      expect(refunded.refundAmount).toBe('500.00');
      expect(() => settleEarnestDeposit({ currentStatus: 'HELD', amount: '500.00', action: 'OFFSET', reason: '测试-勿用·签约抵扣' }))
        .toThrow(new RoomLifecycleError('DEPOSIT_OFFSET_MODE_REQUIRED', '签约抵扣必须选择抵扣方向'));
      expect(() => settleEarnestDeposit({ currentStatus: 'OFFSET', amount: '500.00', action: 'OFFSET', offsetMode: 'RENT', reason: '测试-勿用·重复抵扣' }))
        .toThrow(new RoomLifecycleError('DEPOSIT_ALREADY_OFFSET', '留房定金已抵扣，禁止重复抵扣'));
    });
  });

  describe('续租免重审与押金转入（#64）', () => {
    it('到期前 30 天内续租免重审且押金 1000.00 转入', () => {
      const result = evaluateContractRenewal(
        { contractEndDate: '2026-12-09', currentMonthlyRent: '1200.00', currentDepositAmount: '1000.00', depositRefunded: false },
        createFixedClock('2026-11-09'),
      );
      expect(result.skipQualificationReview).toBe(true);
      expect(result.transferredDepositAmount).toBe('1000.00');
      expect(result.newDepositCharge).toBe('0.00');
      expect(result.monthlyRent).toBe('1200.00');
      expect(result.newStartDate).toBe('2026-12-10');
      expect(result.newEndDate).toBe('2027-12-09');
      expect(result.renewReminderDate).toBe('2026-11-09');
      expect(result.roomStatusEvent).toBe('RENEW');
      expect(result.nextRoomStatus).toBe('OCCUPIED');
    });

    it('拦截提前超 30 天、已到期、押金已退与改价', () => {
      expect(() => evaluateContractRenewal({ contractEndDate: '2026-12-09', currentMonthlyRent: '1200.00', currentDepositAmount: '1000.00', depositRefunded: false }, createFixedClock('2026-11-08')))
        .toThrow(new RoomLifecycleError('RENEWAL_TOO_EARLY', '未到到期前 30 天续租窗口'));
      expect(() => evaluateContractRenewal({ contractEndDate: '2026-12-09', currentMonthlyRent: '1200.00', currentDepositAmount: '1000.00', depositRefunded: false }, createFixedClock('2026-12-10')))
        .toThrow(new RoomLifecycleError('CONTRACT_EXPIRED', '合同已过到期日'));
      expect(() => evaluateContractRenewal({ contractEndDate: '2026-12-09', currentMonthlyRent: '1200.00', currentDepositAmount: '1000.00', depositRefunded: true }, createFixedClock('2026-12-08')))
        .toThrow(new RoomLifecycleError('DEPOSIT_ALREADY_REFUNDED', '原合同押金已退还，无法转入'));
      expect(() => evaluateContractRenewal({ contractEndDate: '2026-12-09', currentMonthlyRent: '1200.00', currentDepositAmount: '1000.00', depositRefunded: false, newMonthlyRent: '1300.00' }, createFixedClock('2026-12-08')))
        .toThrow(new RoomLifecycleError('RENEWAL_RENT_CHANGE_NOT_ALLOWED', '续租默认沿用原合同月租，禁止改价'));
    });
  });

  describe('换房约束与零服务费（#65 & #27）', () => {
    it('房屋问题原因必填', () => {
      expect(() => validateRoomExchange({ sourceRoomId: 'room-15-01-05', targetRoomId: 'room-15-01-06', sourceRoomStatus: 'OCCUPIED', targetRoomStatus: 'AVAILABLE', sameProject: true, reasonCategory: 'HOUSE_ISSUE', houseIssueReason: '   ' }))
        .toThrow(new RoomLifecycleError('EXCHANGE_REASON_REQUIRED', '换房必须填写房屋问题原因'));
      expect(() => validateRoomExchange({ sourceRoomId: 'room-15-01-05', targetRoomId: 'room-15-01-06', sourceRoomStatus: 'OCCUPIED', targetRoomStatus: 'AVAILABLE', sameProject: true, reasonCategory: 'TENANT_PREFERENCE', houseIssueReason: '测试-勿用·想换朝向' }))
        .toThrow(new RoomLifecycleError('EXCHANGE_NOT_ALLOWED', '非房屋问题禁止发起换房'));
      expect(() => validateRoomExchange({ sourceRoomId: 'room-15-01-05', targetRoomId: 'room-15-01-05', sourceRoomStatus: 'OCCUPIED', targetRoomStatus: 'AVAILABLE', sameProject: true, reasonCategory: 'HOUSE_ISSUE', houseIssueReason: '测试-勿用·卫生间地面渗水' }))
        .toThrow(new RoomLifecycleError('EXCHANGE_NOT_ALLOWED', '源房间与目标房间不能相同'));
    });

    it('服务费恒为 0.00', () => {
      const ok = validateRoomExchange({ sourceRoomId: 'room-15-01-05', targetRoomId: 'room-15-01-06', sourceRoomStatus: 'OCCUPIED', targetRoomStatus: 'AVAILABLE', sameProject: true, reasonCategory: 'HOUSE_ISSUE', houseIssueReason: '测试-勿用·卫生间地面渗水', serviceFee: '0.00' });
      expect(ok.serviceFee).toBe('0.00');
      expect(ok.chainStatus).toBe('INITIATED');
      expect(ok.sourceNextStatus).toBe('CHECKING_OUT');
      expect(() => validateRoomExchange({ sourceRoomId: 'room-15-01-05', targetRoomId: 'room-15-01-06', sourceRoomStatus: 'OCCUPIED', targetRoomStatus: 'AVAILABLE', sameProject: true, reasonCategory: 'HOUSE_ISSUE', houseIssueReason: '测试-勿用·卫生间地面渗水', serviceFee: '100.00' }))
        .toThrow(new RoomLifecycleError('EXCHANGE_FEE_MUST_BE_ZERO', '换房服务费恒为 0.00'));
    });
  });

  describe('提前退租 30 天提前量与 Q-08 暂定分支（#66 & #32）', () => {
    it('提前量边界 30/29 天', () => {
      const exact30 = evaluateEarlyTermination({ contractEndDate: '2026-12-09', reasonType: 'CONTRACT_EXPIRY' }, createFixedClock('2026-11-09'));
      expect(exact30.noticeDays).toBe(30);
      expect(exact30.earlyTermination).toBe(false);
      expect(exact30.warningMessage).toBeNull();
      expect(exact30.settlementBranch).toBe('CONTRACT_EXPIRY');
      expect(exact30.amountPendingConfirm).toBe(false);
      const day29 = evaluateEarlyTermination({ contractEndDate: '2026-12-09', reasonType: 'TENANT_REASON' }, createFixedClock('2026-11-10'));
      expect(day29.noticeDays).toBe(29);
      expect(day29.earlyTermination).toBe(true);
      expect(day29.warningMessage).toBe('距合同到期 29 天，不足提前 30 天');
      expect(day29.settlementBranch).toBe('EARLY_TENANT_REASON');
      const houseIssue = evaluateEarlyTermination({ contractEndDate: '2026-12-09', reasonType: 'HOUSE_ISSUE', houseIssueReason: '测试-勿用·屋顶漏水' }, createFixedClock('2026-12-08'));
      expect(houseIssue.noticeDays).toBe(1);
      expect(houseIssue.earlyTermination).toBe(true);
      expect(houseIssue.warningMessage).toBe('距合同到期 1 天，不足提前 30 天');
      expect(houseIssue.settlementBranch).toBe('EARLY_HOUSE_ISSUE');
      expect(houseIssue.amountPendingConfirm).toBe(true);
      expect(houseIssue.pendingConfirmLabel).toBe('金额待确认（Q-08）');
      expect(() => evaluateEarlyTermination({ contractEndDate: '2026-12-09', reasonType: 'CONTRACT_EXPIRY' }, createFixedClock('2026-12-09')))
        .toThrow(new RoomLifecycleError('CONTRACT_EXPIRED', '合同已到期或已过到期日'));
    });
  });
});
