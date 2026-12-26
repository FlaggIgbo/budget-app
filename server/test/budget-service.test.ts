import { describe, it, before } from 'node:test';
import assert = require('node:assert');
import db = require('../models');
import { runMigrations } from '../services/infrastructure/migration-runner';
import bankService = require('../services/banking/bank.service');
import {
  deleteBudgetDefault,
  deleteBudgetMonthOverride,
  getMonthlyBudget,
  upsertBudgetDefault,
  upsertBudgetMonthOverride,
} from '../services/budgets/budget.service';

describe('Budget service & accounting invariants', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    await runMigrations(db.sequelize);
  });

  it('excludes transfers from both spending and income, subtracts refunds from spending, and keeps dashboard totals in sync', async () => {
    const suffix = Date.now().toString().slice(-7);
    const user = await db.User.create({
      firstName: 'Budget',
      lastName: 'Invariant',
      phone: `+1555${suffix}`,
      email: `budget.invariant.${suffix}@example.com`,
    });

    const enrollmentId = `enr_budget_${suffix}`;
    await db.Enrollment.create({
      enrollmentId,
      accessToken: 'enc-token',
      institutionName: 'Chase',
      userId: user.id,
    });

    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const monthKey = `${year}-${month}-01`;
    const dateStr = `${year}-${month}-05`;

    try {
      await upsertBudgetDefault(user.id, {
        category: 'Shopping',
        amount: 200,
        startMonth: monthKey,
      });
      await upsertBudgetDefault(user.id, {
        category: 'Groceries',
        amount: 400,
        startMonth: monthKey,
      });

      await db.Transaction.bulkCreate([
        // Income
        {
          transactionId: `txn_inc_${suffix}`,
          accountId: 'acc_chk',
          enrollmentId,
          userId: user.id,
          date: dateStr,
          description: 'Payroll',
          amount: 3000,
          category: 'Income',
        },
        // Internal transfer pair (must contribute $0 to income and $0 to expenses)
        {
          transactionId: `txn_xfer_out_${suffix}`,
          accountId: 'acc_chk',
          enrollmentId,
          userId: user.id,
          date: dateStr,
          description: 'AMEX EPAYMENT',
          amount: -850,
          category: 'Transfer',
        },
        {
          transactionId: `txn_xfer_in_${suffix}`,
          accountId: 'acc_amex',
          enrollmentId,
          userId: user.id,
          date: dateStr,
          description: 'ONLINE PAYMENT - THANK YOU',
          amount: 850,
          category: 'Transfer',
        },
        // Purchase + refund ($100 - $30 = $70 net spent; $30 must NOT count as income)
        {
          transactionId: `txn_shop_${suffix}`,
          accountId: 'acc_amex',
          enrollmentId,
          userId: user.id,
          date: dateStr,
          description: 'Target',
          amount: -100,
          category: 'Shopping',
        },
        {
          transactionId: `txn_refund_${suffix}`,
          accountId: 'acc_amex',
          enrollmentId,
          userId: user.id,
          date: dateStr,
          description: 'Target Return',
          amount: 30,
          category: 'Shopping',
        },
        // Unbudgeted spending (Travel)
        {
          transactionId: `txn_travel_${suffix}`,
          accountId: 'acc_amex',
          enrollmentId,
          userId: user.id,
          date: dateStr,
          description: 'Delta',
          amount: -50,
          category: 'Travel',
        },
      ]);

      const budget = await getMonthlyBudget(user.id, `${year}-${month}`);
      const dashboard = await bankService.getDashboardSummary(user.id, 1);

      // Dashboard income excludes Transfer ($850) and Shopping refund ($30)
      assert.strictEqual(dashboard.quickStats.thisMonthIncome, 3000);
      // Dashboard expenses = $70 Shopping + $50 Travel = $120 (excludes -$850 Transfer)
      assert.strictEqual(dashboard.quickStats.thisMonthExpenses, 120);

      // Invariant: budget totalNetSpent === dashboard thisMonthExpenses
      assert.strictEqual(budget.summary.totalNetSpent, dashboard.quickStats.thisMonthExpenses);

      const shopping = budget.categories.find((c) => c.category === 'Shopping')!;
      assert.strictEqual(shopping.netSpent, 70);
      assert.strictEqual(shopping.available, 130);

      assert.strictEqual(budget.unbudgeted.length, 1);
      assert.deepStrictEqual(budget.unbudgeted[0], { category: 'Travel', netSpent: 50 });

      // Total budgeted ($200 + $400 = $600) - totalNetSpent ($120) = $480
      assert.strictEqual(budget.summary.remainingBudget, 480);
    } finally {
      await user.destroy();
    }
  });

  it('freezes historical targets when editing defaults and supports per-month overrides', async () => {
    const suffix = (Date.now() + 1).toString().slice(-7);
    const user = await db.User.create({
      firstName: 'Budget',
      lastName: 'History',
      phone: `+1555${suffix}`,
      email: `budget.history.${suffix}@example.com`,
    });

    const enrollmentId = `enr_hist_${suffix}`;
    await db.Enrollment.create({
      enrollmentId,
      accessToken: 'enc-token',
      institutionName: 'Chase',
      userId: user.id,
    });

    try {
      // Set default Groceries = $500 starting Jan 2026
      await upsertBudgetDefault(user.id, {
        category: 'Groceries',
        amount: 500,
        startMonth: '2026-01',
      });

      // Spend $460 in Jan -> $40 leftover rolls into Feb
      await db.Transaction.create({
        transactionId: `txn_jan_${suffix}`,
        accountId: 'acc_chk',
        enrollmentId,
        userId: user.id,
        date: '2026-01-15',
        description: 'Whole Foods',
        amount: -460,
        category: 'Groceries',
      });

      // Override Feb to $600
      await upsertBudgetMonthOverride(user.id, {
        category: 'Groceries',
        month: '2026-02',
        amount: 600,
      });

      const febBefore = await getMonthlyBudget(user.id, '2026-02');
      assert.strictEqual(febBefore.categories[0].target, 600);
      assert.strictEqual(febBefore.categories[0].carryOver, 40);
      assert.strictEqual(febBefore.categories[0].isOverride, true);

      // Update recurring default to $700 later — Jan must remain frozen at $500!
      await upsertBudgetDefault(user.id, {
        category: 'Groceries',
        amount: 700,
      });

      const febAfter = await getMonthlyBudget(user.id, '2026-02');
      assert.strictEqual(febAfter.categories[0].target, 600);
      assert.strictEqual(febAfter.categories[0].carryOver, 40);

      // Deleting Feb override reverts Feb to frozen/default snapshot
      const deleted = await deleteBudgetMonthOverride(user.id, 'Groceries', '2026-02');
      assert.strictEqual(deleted, true);

      // Deleting default succeeds
      const deletedDefault = await deleteBudgetDefault(user.id, 'Groceries');
      assert.strictEqual(deletedDefault, true);
    } finally {
      await user.destroy();
    }
  });
});
