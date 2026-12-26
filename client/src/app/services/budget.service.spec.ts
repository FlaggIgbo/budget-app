import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { ApiService } from './api.service';
import { BudgetService, MonthlyBudgetSnapshot } from './budget.service';

describe('BudgetService', () => {
  let service: BudgetService;
  let apiSpy: jasmine.SpyObj<ApiService>;

  const mockSnapshot: MonthlyBudgetSnapshot = {
    month: '2026-12',
    summary: {
      totalTarget: 2000,
      totalCarryOver: 100,
      totalBudgeted: 2100,
      budgetedNetSpent: 900,
      unbudgetedNetSpent: 50,
      totalNetSpent: 950,
      remainingBudget: 1150,
      daysLeft: 6,
      dailyPace: 191.67,
    },
    categories: [
      {
        category: 'Food & Drink',
        target: 300,
        carryOver: 40,
        netSpent: 120,
        available: 220,
        isOverride: false,
        defaultTarget: 300,
      },
    ],
    unbudgeted: [{ category: 'Travel', netSpent: 50 }],
  };

  beforeEach(() => {
    apiSpy = jasmine.createSpyObj<ApiService>('ApiService', ['get', 'put', 'delete']);
    TestBed.configureTestingModule({
      providers: [BudgetService, { provide: ApiService, useValue: apiSpy }],
    });
    service = TestBed.inject(BudgetService);
  });

  it('requests monthly budget snapshot with month and timezone params', (done) => {
    apiSpy.get.and.returnValue(of(mockSnapshot));

    service.getMonthlyBudget('2026-12', 'America/Chicago').subscribe((res) => {
      expect(res).toEqual(mockSnapshot);
      expect(apiSpy.get).toHaveBeenCalledWith('/budgets?month=2026-12&tz=America%2FChicago');
      done();
    });
  });

  it('encodes category names with spaces and ampersands when upserting and deleting defaults', (done) => {
    apiSpy.put.and.returnValue(
      of({ category: 'Food & Drink', amount: 350, startMonth: '2026-12' })
    );
    apiSpy.delete.and.returnValue(of(undefined));

    service.upsertBudgetDefault('Food & Drink', 350, '2026-12', 'UTC').subscribe((res) => {
      expect(res.amount).toBe(350);
      expect(apiSpy.put).toHaveBeenCalledWith('/budgets/defaults/Food%20%26%20Drink?tz=UTC', {
        amount: 350,
        startMonth: '2026-12',
      });

      service.deleteBudgetDefault('Food & Drink', 'UTC').subscribe(() => {
        expect(apiSpy.delete).toHaveBeenCalledWith('/budgets/defaults/Food%20%26%20Drink?tz=UTC');
        done();
      });
    });
  });

  it('upserts and deletes per-month overrides', (done) => {
    apiSpy.put.and.returnValue(
      of({ category: 'Food & Drink', month: '2026-02', amount: 450, isOverride: true })
    );
    apiSpy.delete.and.returnValue(of(undefined));

    service.upsertBudgetMonthOverride('2026-02', 'Food & Drink', 450).subscribe((res) => {
      expect(res.isOverride).toBeTrue();
      expect(apiSpy.put).toHaveBeenCalledWith('/budgets/months/2026-02/Food%20%26%20Drink', {
        amount: 450,
      });

      service.deleteBudgetMonthOverride('2026-02', 'Food & Drink').subscribe(() => {
        expect(apiSpy.delete).toHaveBeenCalledWith('/budgets/months/2026-02/Food%20%26%20Drink');
        done();
      });
    });
  });
});
