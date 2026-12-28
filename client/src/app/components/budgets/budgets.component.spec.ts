import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { BudgetsComponent } from './budgets.component';
import { BudgetService, MonthlyBudgetSnapshot } from '../../services/budget.service';
import { PushNotificationService } from '../../services/push-notification.service';

describe('BudgetsComponent', () => {
  let component: BudgetsComponent;
  let fixture: ComponentFixture<BudgetsComponent>;
  let getMonthlyBudgetSpy: jasmine.Spy;
  let pushServiceMock: {
    isSupported: ReturnType<typeof signal<boolean>>;
    permission: ReturnType<typeof signal<NotificationPermission>>;
    loading: ReturnType<typeof signal<boolean>>;
    error: ReturnType<typeof signal<string | null>>;
    refreshStatus: jasmine.Spy;
    subscribe: jasmine.Spy;
  };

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

    localStorage.removeItem('budget-app:budget-alerts-prompt-dismissed');
    pushServiceMock = {
      isSupported: signal(true),
      permission: signal<NotificationPermission>('default'),
      loading: signal(false),
      error: signal<string | null>(null),
      refreshStatus: jasmine.createSpy('refreshStatus').and.returnValue(Promise.resolve()),
      subscribe: jasmine.createSpy('subscribe').and.callFake(async () => {
        pushServiceMock.permission.set('granted');
        return true;
      }),
    };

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
        { provide: PushNotificationService, useValue: pushServiceMock },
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

  it('prompts for push notifications as soon as a category target exists', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(component.showAlertsPrompt()).toBeTrue();
    expect(el.querySelector('.budget-alerts-prompt')?.textContent).toContain(
      'Turn on budget alerts'
    );
  });

  it('subscribes the device and hides the prompt once permission is granted', async () => {
    await component.enableBudgetAlerts();
    fixture.detectChanges();

    expect(pushServiceMock.subscribe).toHaveBeenCalled();
    expect(component.showAlertsPrompt()).toBeFalse();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.budget-alerts-prompt')
    ).toBeNull();
  });

  it('hides the prompt when there are no budget targets to alert on', () => {
    component.snapshot.set({ ...mockSnapshot, categories: [] });
    fixture.detectChanges();

    expect(component.showAlertsPrompt()).toBeFalse();
  });

  it('keeps the dismissal for later visits', () => {
    component.dismissAlertsPrompt();
    fixture.detectChanges();

    expect(component.showAlertsPrompt()).toBeFalse();
    expect(localStorage.getItem('budget-app:budget-alerts-prompt-dismissed')).toBe('1');
  });

  it('does not prompt when the browser cannot receive push notifications', () => {
    pushServiceMock.isSupported.set(false);
    fixture.detectChanges();

    expect(component.showAlertsPrompt()).toBeFalse();
  });
});
