import { describe, it } from 'node:test';
import assert = require('node:assert');
import {
  addMonths,
  computeMonthlyBudgetSnapshot,
  endOfMonth,
  normalizeMonthKey,
} from '../services/budgets/budget.calculator';

describe('Budget calculator engine', () => {
  it('normalizes and navigates calendar months including leap years', () => {
    assert.strictEqual(normalizeMonthKey('2026-02'), '2026-02-01');
    assert.strictEqual(normalizeMonthKey('2026-02-01'), '2026-02-01');
    assert.strictEqual(addMonths('2026-12-01', 1), '2027-01-01');
    assert.strictEqual(addMonths('2026-01-01', -1), '2025-12-01');
    assert.strictEqual(endOfMonth('2024-02-01'), '2024-02-29');
    assert.strictEqual(endOfMonth('2026-02-01'), '2026-02-28');
    assert.throws(() => normalizeMonthKey('2026-13'));
    assert.throws(() => normalizeMonthKey('2026-2'));
  });

  it('carries over leftovers globally across months and clamps overspending to 0', () => {
    const snapshot = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-03',
      defaults: [
        { category: 'Groceries', amount: 500, startMonth: '2026-01-01' },
        { category: 'Food & Drink', amount: 300, startMonth: '2026-01-01' },
      ],
      monthOverrides: [],
      monthlySpend: [
        // Jan: Groceries underspent by $40 (rolls over), Food & Drink overspent by $100 (clamps to $0)
        { month: '2026-01-01', category: 'Groceries', netSpent: 460 },
        { month: '2026-01-01', category: 'Food & Drink', netSpent: 400 },
        // Feb: Groceries has $540 available, spends $500 -> $40 rolls into Mar
        //      Food & Drink starts fresh at $300, spends $250 -> $50 rolls into Mar
        { month: '2026-02-01', category: 'Groceries', netSpent: 500 },
        { month: '2026-02-01', category: 'Food & Drink', netSpent: 250 },
        // Mar: Groceries spends $300 -> $500 + $40 - $300 = $240
        //      Food & Drink spends $100 -> $300 + $50 - $100 = $250
        { month: '2026-03-01', category: 'Groceries', netSpent: 300 },
        { month: '2026-03-01', category: 'Food & Drink', netSpent: 100 },
      ],
      now: new Date('2026-03-15T12:00:00Z'),
    });

    const groceries = snapshot.categories.find((c) => c.category === 'Groceries')!;
    assert.strictEqual(groceries.target, 500);
    assert.strictEqual(groceries.carryOver, 40);
    assert.strictEqual(groceries.netSpent, 300);
    assert.strictEqual(groceries.available, 240);

    const dining = snapshot.categories.find((c) => c.category === 'Food & Drink')!;
    assert.strictEqual(dining.target, 300);
    assert.strictEqual(dining.carryOver, 50);
    assert.strictEqual(dining.netSpent, 100);
    assert.strictEqual(dining.available, 250);

    assert.strictEqual(snapshot.summary.totalTarget, 800);
    assert.strictEqual(snapshot.summary.totalCarryOver, 90);
    assert.strictEqual(snapshot.summary.totalBudgeted, 890);
    assert.strictEqual(snapshot.summary.totalNetSpent, 400);
    assert.strictEqual(snapshot.summary.remainingBudget, 490);
  });

  it('allows negative monthly netSpent from cross-month refunds to boost available and roll over', () => {
    const april = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-04',
      defaults: [{ category: 'Shopping', amount: 200, startMonth: '2026-04-01' }],
      monthOverrides: [],
      monthlySpend: [{ month: '2026-04-01', category: 'Shopping', netSpent: -150 }],
      now: new Date('2026-04-10T12:00:00Z'),
    });

    assert.strictEqual(april.categories[0].netSpent, -150);
    assert.strictEqual(april.categories[0].available, 350);
    assert.strictEqual(april.summary.remainingBudget, 350);

    const may = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-05',
      defaults: [{ category: 'Shopping', amount: 200, startMonth: '2026-04-01' }],
      monthOverrides: [],
      monthlySpend: [
        { month: '2026-04-01', category: 'Shopping', netSpent: -150 },
        { month: '2026-05-01', category: 'Shopping', netSpent: 100 },
      ],
      now: new Date('2026-05-10T12:00:00Z'),
    });

    assert.strictEqual(may.categories[0].carryOver, 350);
    assert.strictEqual(may.categories[0].available, 450);
  });

  it('reduces top-level Remaining Budget by unbudgeted spending and category overspending', () => {
    const snapshot = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-06',
      defaults: [
        { category: 'Groceries', amount: 500, startMonth: '2026-06-01' },
        { category: 'Food & Drink', amount: 200, startMonth: '2026-06-01' },
      ],
      monthOverrides: [],
      monthlySpend: [
        { month: '2026-06-01', category: 'Groceries', netSpent: 300 }, // +200 available
        { month: '2026-06-01', category: 'Food & Drink', netSpent: 260 }, // -60 available (overspent)
        { month: '2026-06-01', category: 'Travel', netSpent: 90 }, // unbudgeted
      ],
      now: new Date('2026-06-15T12:00:00Z'),
    });

    assert.strictEqual(snapshot.unbudgeted.length, 1);
    assert.deepStrictEqual(snapshot.unbudgeted[0], { category: 'Travel', netSpent: 90 });
    assert.strictEqual(snapshot.summary.budgetedNetSpent, 560);
    assert.strictEqual(snapshot.summary.unbudgetedNetSpent, 90);
    assert.strictEqual(snapshot.summary.totalNetSpent, 650);
    // 700 budgeted - 650 total spent = 50 remaining (matches 200 - 60 - 90)
    assert.strictEqual(snapshot.summary.remainingBudget, 50);
  });

  it('applies per-month overrides without altering adjacent months', () => {
    const feb = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-02',
      defaults: [{ category: 'Food & Drink', amount: 300, startMonth: '2026-01-01' }],
      monthOverrides: [
        { category: 'Food & Drink', month: '2026-02-01', amount: 450, isOverride: true },
      ],
      monthlySpend: [
        { month: '2026-01-01', category: 'Food & Drink', netSpent: 300 },
        { month: '2026-02-01', category: 'Food & Drink', netSpent: 400 },
      ],
      now: new Date('2026-02-15T12:00:00Z'),
    });

    assert.strictEqual(feb.categories[0].target, 450);
    assert.strictEqual(feb.categories[0].isOverride, true);
    assert.strictEqual(feb.categories[0].defaultTarget, 300);
    assert.strictEqual(feb.categories[0].available, 50);

    const mar = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-03',
      defaults: [{ category: 'Food & Drink', amount: 300, startMonth: '2026-01-01' }],
      monthOverrides: [
        { category: 'Food & Drink', month: '2026-02-01', amount: 450, isOverride: true },
      ],
      monthlySpend: [
        { month: '2026-01-01', category: 'Food & Drink', netSpent: 300 },
        { month: '2026-02-01', category: 'Food & Drink', netSpent: 400 },
      ],
      now: new Date('2026-03-10T12:00:00Z'),
    });

    assert.strictEqual(mar.categories[0].target, 300);
    assert.strictEqual(mar.categories[0].isOverride, false);
    assert.strictEqual(mar.categories[0].carryOver, 50);
    assert.strictEqual(mar.categories[0].available, 350);
  });

  it('computes inclusive daysLeft (never 0) and dailyPace only for the current month in user timezone', () => {
    // 2026-12-31T23:30:00Z is Dec 31 in UTC (daysLeft = 1)
    const lastDay = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-12',
      defaults: [{ category: 'Groceries', amount: 500, startMonth: '2026-12-01' }],
      monthOverrides: [],
      monthlySpend: [{ month: '2026-12-01', category: 'Groceries', netSpent: 410 }],
      now: new Date('2026-12-31T23:30:00Z'),
      timeZone: 'UTC',
    });

    assert.strictEqual(lastDay.summary.daysLeft, 1);
    assert.strictEqual(lastDay.summary.dailyPace, 90);

    // 2027-01-01T02:00:00Z is still 2026-12-31 20:00 in America/Chicago!
    const tzLastDay = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-12',
      defaults: [{ category: 'Groceries', amount: 500, startMonth: '2026-12-01' }],
      monthOverrides: [],
      monthlySpend: [{ month: '2026-12-01', category: 'Groceries', netSpent: 410 }],
      now: new Date('2027-01-01T02:00:00Z'),
      timeZone: 'America/Chicago',
    });

    assert.strictEqual(tzLastDay.summary.daysLeft, 1);
    assert.strictEqual(tzLastDay.summary.dailyPace, 90);

    // Past month has null daysLeft and dailyPace
    const pastMonth = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-11',
      defaults: [{ category: 'Groceries', amount: 500, startMonth: '2026-11-01' }],
      monthOverrides: [],
      monthlySpend: [],
      now: new Date('2026-12-15T12:00:00Z'),
      timeZone: 'UTC',
    });

    assert.strictEqual(pastMonth.summary.daysLeft, null);
    assert.strictEqual(pastMonth.summary.dailyPace, null);
  });

  it('avoids floating-point cent drift across multi-month rollover chains', () => {
    const snapshot = computeMonthlyBudgetSnapshot({
      targetMonth: '2026-03',
      defaults: [{ category: 'Groceries', amount: 100.1, startMonth: '2026-01-01' }],
      monthOverrides: [],
      monthlySpend: [
        { month: '2026-01-01', category: 'Groceries', netSpent: 0.2 },
        { month: '2026-02-01', category: 'Groceries', netSpent: 0.3 },
        { month: '2026-03-01', category: 'Groceries', netSpent: 0.1 },
      ],
      now: new Date('2026-03-01T12:00:00Z'),
    });

    // Jan: 100.10 - 0.20 = 99.90
    // Feb: 100.10 + 99.90 - 0.30 = 199.70
    // Mar: 100.10 + 199.70 - 0.10 = 299.70
    assert.strictEqual(snapshot.categories[0].carryOver, 199.7);
    assert.strictEqual(snapshot.categories[0].available, 299.7);
  });
});
