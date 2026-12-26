import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { BudgetsComponent } from './budgets.component';
import { BudgetService, MonthlyBudgetSnapshot } from '../../services/budget.service';

describe('BudgetsComponent', () => {
  let component: BudgetsComponent;
  let fixture: ComponentFixture<BudgetsComponent>;
  let getMonthlyBudgetSpy: jasmine.Spy;

  const mockSnapshot: MonthlyBudgetSnapshot = {
    month: '2026-12',
    summary: {
      totalTarget: 2600,
      totalCarryOver: 140,
      totalBudgeted: 2740,
      budgetedNetSpent: 1200,
      unbudgetedNetSpent: 120,
      totalNetSpent: 1320,
      remainingBudget: 1420,
      daysLeft: 6,
      dailyPace: 236.67,
    },
    categories: [
      {
        category: 'Groceries',
        target: 450,
        carryOver: 40,
        netSpent: 257.15,
        available: 232.85,
        isOverride: false,
        defaultTarget: 450,
      },
      {
        category: 'Shopping',
        target: 300,
        carryOver: 0,
        netSpent: -50,
        available: 350,
        isOverride: true,
        defaultTarget: 250,
      },
    ],
    unbudgeted: [{ category: 'Travel', netSpent: 120 }],
  };

  beforeEach(async () => {
    getMonthlyBudgetSpy = jasmine.createSpy('getMonthlyBudget').and.returnValue(of(mockSnapshot));

    await TestBed.configureTestingModule({
      imports: [BudgetsComponent],
      providers: [
        provideNoopAnimations(),
        {
          provide: BudgetService,
          useValue: {
            getMonthlyBudget: getMonthlyBudgetSpy,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BudgetsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('renders Remaining Budget hero, daily pace, rollover badge, refund credit, and unbudgeted spending', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Remaining Budget');
    expect(el.textContent).toContain('$1,420.00');
    expect(el.textContent).toContain('$236.67 / day');
    expect(el.textContent).toContain('+$40.00 rollover');
    expect(el.textContent).toContain('+$50.00 refund credit');
    expect(el.textContent).toContain('Unbudgeted Spending');
    expect(el.textContent).toContain('Travel');
  });

  it('reloads budget data when navigating to the previous month', () => {
    const initialMonth = component.selectedMonth();
    component.changeMonth(-1);
    expect(component.selectedMonth()).not.toBe(initialMonth);
    expect(getMonthlyBudgetSpy).toHaveBeenCalledTimes(2);
  });
});
