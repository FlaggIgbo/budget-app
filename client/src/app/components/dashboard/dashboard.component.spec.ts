import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { DashboardComponent } from './dashboard.component';
import { BankService } from '../../services/bank.service';
import { AuthService } from '../../services/auth.service';
import { PwaService } from '../../services/pwa.service';
import { RuleService } from '../../services/rule.service';
import { BudgetService } from '../../services/budget.service';

describe('DashboardComponent', () => {
  let component: DashboardComponent;
  let fixture: ComponentFixture<DashboardComponent>;
  let passkeyWarningSignal: ReturnType<typeof signal<string | null>>;
  let clearPasskeyWarningSpy: jasmine.Spy;
  let canInstallSignal: ReturnType<typeof signal<boolean>>;
  let promptInstallSpy: jasmine.Spy;
  let updateTransactionSpy: jasmine.Spy;

  beforeEach(async () => {
    passkeyWarningSignal = signal<string | null>(null);
    clearPasskeyWarningSpy = jasmine.createSpy('clearPasskeyWarning').and.callFake(() => {
      passkeyWarningSignal.set(null);
    });
    canInstallSignal = signal<boolean>(false);
    promptInstallSpy = jasmine
      .createSpy('promptInstall')
      .and.returnValue(Promise.resolve('accepted'));
    updateTransactionSpy = jasmine.createSpy('updateTransaction').and.callFake((id, patch) =>
      of({
        id,
        date: '2026-11-18',
        description: patch.description || 'Nomans',
        rawDescription: 'TST* NOMANS LIC NY',
        amount: -38.5,
        category: patch.category || 'Club',
        categorySource: 'user',
        descriptionSource: 'user',
        pending: false,
        accountName: 'Checking',
        institutionName: 'Chase',
      })
    );

    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        {
          provide: AuthService,
          useValue: {
            passkeyWarning: passkeyWarningSignal.asReadonly(),
            clearPasskeyWarning: clearPasskeyWarningSpy,
          },
        },
        {
          provide: PwaService,
          useValue: {
            canInstall: canInstallSignal.asReadonly(),
            isInstalled: signal(false).asReadonly(),
            promptInstall: promptInstallSpy,
          },
        },
        {
          provide: RuleService,
          useValue: {
            getRules: () => of([]),
          },
        },
        {
          provide: BudgetService,
          useValue: {
            getMonthlyBudget: () =>
              of({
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
                categories: [],
                unbudgeted: [],
              }),
          },
        },
        {
          provide: BankService,
          useValue: {
            getHealthStatus: () => of({ status: 'ok' }),
            logout: () => of({ ok: true }),
            getCategories: () => of({ categories: ['Food & Drink', 'Club', 'Other'] }),
            updateTransaction: updateTransactionSpy,
            getNetWorth: () =>
              of({
                netWorth: 1000,
                totalAssets: 1500,
                totalLiabilities: 500,
                accounts: [],
              }),
            getDashboardSummary: () =>
              of({
                incomeVsExpenses: [],
                spendingByCategory: [],
                recentTransactions: [],
                quickStats: {
                  thisMonthIncome: 0,
                  thisMonthExpenses: 0,
                  lastMonthIncome: 0,
                  lastMonthExpenses: 0,
                  ytdIncome: 0,
                  ytdExpenses: 0,
                  momIncomeChangePct: 0,
                  momExpensesChangePct: 0,
                },
              }),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(DashboardComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should render dashboard title', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Overview');
  });

  it('should render link to bank accounts', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    const link = compiled.querySelector('a[routerLink="/accounts"]');
    expect(link).toBeTruthy();
    expect(link?.textContent).toContain('Connect bank');
  });

  it('should compute shared-scale bar percentages across all months', () => {
    component.summary.set({
      incomeVsExpenses: [
        { month: 'Jan', income: 500, expenses: 400 },
        { month: 'Feb', income: 5000, expenses: 4000 },
      ],
      spendingByCategory: [],
      recentTransactions: [],
      quickStats: {
        thisMonthIncome: 5000,
        thisMonthExpenses: 4000,
        lastMonthIncome: 500,
        lastMonthExpenses: 400,
        ytdIncome: 5500,
        ytdExpenses: 4400,
        momIncomeChangePct: 900,
        momExpensesChangePct: 900,
      },
    });
    expect(component.sharedBarPct(5000)).toBe(100);
    expect(component.sharedBarPct(500)).toBe(10);
  });

  it('should toggle collapsible institution groups', () => {
    expect(component.isInstitutionCollapsed('Chase')).toBeFalse();
    component.toggleInstitution('Chase');
    expect(component.isInstitutionCollapsed('Chase')).toBeTrue();
    component.toggleInstitution('Chase');
    expect(component.isInstitutionCollapsed('Chase')).toBeFalse();
  });

  it('should load canonical categories from the API on init', () => {
    expect(component.canonicalCategories()).toEqual(['Food & Drink', 'Club', 'Other']);
  });

  it('should display passkey warning banner when set and allow dismissing it', () => {
    passkeyWarningSignal.set(
      'Ideally, you should create a passkey. You can do this on the profile page.'
    );
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    const banner = compiled.querySelector('.passkey-warning-banner');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('Ideally, you should create a passkey');

    component.dismissPasskeyWarning();
    fixture.detectChanges();
    expect(clearPasskeyWarningSpy).toHaveBeenCalled();
    expect(compiled.querySelector('.passkey-warning-banner')).toBeNull();
  });

  it('omits status column and renders inline Pending pill only on pending transaction rows', () => {
    expect(component.displayedColumns).toEqual(['date', 'description', 'category', 'amount']);

    component.summary.set({
      incomeVsExpenses: [],
      spendingByCategory: [],
      recentTransactions: [
        {
          id: 'txn_settled',
          date: '2026-11-15',
          description: 'Acme Corp Direct Deposit',
          amount: 3225,
          category: 'Income',
          pending: false,
          accountName: 'Checking',
          institutionName: 'Chase',
        },
        {
          id: 'txn_pending',
          date: '2026-11-14',
          description: 'Blue Bottle Coffee',
          amount: -18.5,
          category: 'Food & Drink',
          pending: true,
          accountName: 'Checking',
          institutionName: 'Chase',
        },
      ],
      quickStats: {
        thisMonthIncome: 3225,
        thisMonthExpenses: 18.5,
        lastMonthIncome: 0,
        lastMonthExpenses: 0,
        ytdIncome: 3225,
        ytdExpenses: 18.5,
        momIncomeChangePct: 0,
        momExpensesChangePct: 0,
      },
    });
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    const headers = Array.from(compiled.querySelectorAll('.ledger-table th')).map((th) =>
      th.textContent?.trim()
    );
    expect(headers).not.toContain('Status');

    const rows = Array.from(compiled.querySelectorAll('.ledger-table tbody tr'));
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector('.status-pill')).toBeNull();
    expect(rows[0].textContent).not.toContain('Inflow');
    expect(rows[1].querySelector('.txn-desc-row .status-pill')?.textContent?.trim()).toBe(
      'Pending'
    );
    expect(rows[1].textContent).not.toContain('Outflow');
  });
});
