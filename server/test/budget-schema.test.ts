import { describe, it, before } from 'node:test';
import assert = require('node:assert');
import db = require('../models');
import { runMigrations } from '../services/infrastructure/migration-runner';
import {
  BUDGETABLE_CATEGORIES,
  isBudgetableCategory,
  mapPlaidCategoryToCanonical,
} from '../services/categorization/categories';

describe('Budget schema, migration & category rules', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    await runMigrations(db.sequelize);
  });

  it('maps credit card payments to Transfer and excludes Income/Transfer from budgetable categories', () => {
    assert.strictEqual(
      mapPlaidCategoryToCanonical('LOAN_PAYMENTS', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'),
      'Transfer'
    );
    assert.strictEqual(isBudgetableCategory('Groceries'), true);
    assert.strictEqual(isBudgetableCategory('Food & Drink'), true);
    assert.strictEqual(isBudgetableCategory('Income'), false);
    assert.strictEqual(isBudgetableCategory('Transfer'), false);
    assert.strictEqual(BUDGETABLE_CATEGORIES.includes('Income' as never), false);
    assert.strictEqual(BUDGETABLE_CATEGORIES.includes('Transfer' as never), false);
  });

  it('defines BudgetDefault and BudgetMonth models with expected fields', () => {
    const defaultAttrs = db.BudgetDefault.getAttributes();
    assert.strictEqual(defaultAttrs.userId.field, 'user_id');
    assert.strictEqual(defaultAttrs.startMonth.field, 'start_month');
    assert.ok(defaultAttrs.category);
    assert.ok(defaultAttrs.amount);

    const monthAttrs = db.BudgetMonth.getAttributes();
    assert.strictEqual(monthAttrs.userId.field, 'user_id');
    assert.strictEqual(monthAttrs.isOverride.field, 'is_override');
    assert.strictEqual(monthAttrs.isOverride.defaultValue, true);
    assert.ok(monthAttrs.category);
    assert.ok(monthAttrs.month);
    assert.ok(monthAttrs.amount);
  });

  it('creates budget_defaults and budget_months tables with unique indexes', async () => {
    const queryInterface = db.sequelize.getQueryInterface();
    const defaultCols = await queryInterface.describeTable('budget_defaults');
    assert.ok(defaultCols.id);
    assert.ok(defaultCols.user_id);
    assert.ok(defaultCols.category);
    assert.ok(defaultCols.amount);
    assert.ok(defaultCols.start_month);

    const monthCols = await queryInterface.describeTable('budget_months');
    assert.ok(monthCols.id);
    assert.ok(monthCols.user_id);
    assert.ok(monthCols.category);
    assert.ok(monthCols.month);
    assert.ok(monthCols.amount);
    assert.ok(monthCols.is_override);

    const [indexes] = (await db.sequelize.query(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename IN ('budget_defaults', 'budget_months');
    `)) as [Array<{ indexname: string }>, unknown];
    const indexNames = indexes.map((i) => i.indexname);
    assert.ok(indexNames.includes('budget_defaults_user_id_category_uidx'));
    assert.ok(indexNames.includes('budget_months_user_id_category_month_uidx'));
    assert.ok(indexNames.includes('budget_months_user_id_month_idx'));
  });

  it('enforces DB constraints on category, non-negative amount, and first-of-month dates', async () => {
    const suffix = Date.now().toString().slice(-7);
    const user = await db.User.create({
      firstName: 'Budget',
      lastName: 'SchemaTester',
      phone: `+1555${suffix}`,
      email: `budget.schema.${suffix}@example.com`,
    });

    try {
      const def = await db.BudgetDefault.create({
        userId: user.id,
        category: 'Groceries',
        amount: 500,
        startMonth: '2026-01-01',
      });
      assert.strictEqual(Number(def.amount), 500);

      const override = await db.BudgetMonth.create({
        userId: user.id,
        category: 'Groceries',
        month: '2026-02-01',
        amount: 650,
        isOverride: true,
      });
      assert.strictEqual(Number(override.amount), 650);

      // Reject non-budgetable category ('Transfer')
      await assert.rejects(() =>
        db.BudgetDefault.create({
          userId: user.id,
          category: 'Transfer',
          amount: 100,
          startMonth: '2026-01-01',
        })
      );

      // Reject negative amount
      await assert.rejects(() =>
        db.BudgetMonth.create({
          userId: user.id,
          category: 'Shopping',
          month: '2026-02-01',
          amount: -25,
          isOverride: true,
        })
      );

      // Reject non-first-of-month date
      await assert.rejects(() =>
        db.BudgetMonth.create({
          userId: user.id,
          category: 'Shopping',
          month: '2026-02-15',
          amount: 200,
          isOverride: true,
        })
      );
    } finally {
      await user.destroy();
    }
  });
});
