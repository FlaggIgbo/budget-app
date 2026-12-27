import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { BankAccountsComponent } from './bank-accounts.component';
import { BankConfig, BankService } from '../../services/bank.service';

describe('BankAccountsComponent', () => {
  let component: BankAccountsComponent;
  let fixture: ComponentFixture<BankAccountsComponent>;

  let bankServiceMock: {
    getConfig: jasmine.Spy;
    listEnrollments: jasmine.Spy;
    getAccounts: jasmine.Spy;
    createLinkToken: jasmine.Spy;
    openConnect: jasmine.Spy;
    exchangeToken: jasmine.Spy;
    logout: jasmine.Spy;
  };

  const mockEnrollment = {
    id: '1',
    enrollmentId: 'enr_chase',
    institutionName: 'Chase',
    createdAt: '2026-11-01T12:00:00.000Z',
  };

  const mockAccounts = [
    {
      id: 'acc_chase_chk',
      name: 'Total Checking',
      last_four: '4421',
      type: 'depository',
      subtype: 'checking',
    },
  ];

  beforeEach(async () => {
    bankServiceMock = {
      getConfig: jasmine
        .createSpy('getConfig')
        .and.returnValue(of({ plaidConfigured: true, plaidEnvironment: 'sandbox' })),
      listEnrollments: jasmine.createSpy('listEnrollments').and.returnValue(of([])),
      getAccounts: jasmine.createSpy('getAccounts').and.returnValue(of([])),
      createLinkToken: jasmine
        .createSpy('createLinkToken')
        .and.returnValue(of({ link_token: 'link-sandbox-123' })),
      openConnect: jasmine.createSpy('openConnect'),
      exchangeToken: jasmine.createSpy('exchangeToken').and.returnValue(of({})),
      logout: jasmine.createSpy('logout').and.returnValue(of({ ok: true })),
    };

    await TestBed.configureTestingModule({
      imports: [BankAccountsComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        {
          provide: BankService,
          useValue: bankServiceMock,
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BankAccountsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should render header with title', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Bank Accounts');
  });

  it('should render connect button when bank provider is configured', () => {
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    const btn = compiled.querySelector('.btn-connect');
    expect(btn).toBeTruthy();
    expect(btn?.textContent).toContain('Connect bank or credit card');
  });

  it('should render link back to dashboard', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('a[routerLink="/dashboard"]')).toBeTruthy();
  });

  it('shows a loading indicator while bank connection config is loading', () => {
    const pending = new Subject<BankConfig>();
    bankServiceMock.getConfig.and.returnValue(pending.asObservable());

    component.loadConfig();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(component.loadingConfig()).toBeTrue();
    expect(compiled.querySelector('.config-loading')).toBeTruthy();
    expect(compiled.querySelector('.btn-connect')).toBeNull();

    pending.next({ plaidConfigured: true, plaidEnvironment: 'sandbox' });
    pending.complete();
    fixture.detectChanges();

    expect(component.loadingConfig()).toBeFalse();
    expect(compiled.querySelector('.config-loading')).toBeNull();
    expect(compiled.querySelector('.btn-connect')).toBeTruthy();
  });

  it('shows a friendly retryable error instead of developer config text when config fails', () => {
    bankServiceMock.getConfig.and.returnValue(
      throwError(() => ({ status: 503, error: { error: 'Service unavailable' } }))
    );

    component.loadConfig();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(component.config()).toBeNull();
    expect(component.configError()).toBe(
      "We couldn't load bank connection settings. Please check your connection and try again."
    );
    expect(compiled.querySelector('.bank-config-error')).toBeTruthy();
    expect(compiled.querySelector('.bank-config-error')?.textContent).toContain(
      'Bank connections are temporarily unavailable'
    );
    expect(compiled.textContent).not.toContain('PLAID_CLIENT_ID');
    expect(compiled.textContent).not.toContain('PLAID_SECRET');
    expect(compiled.querySelector('.alert-card')).toBeNull();

    bankServiceMock.getConfig.and.returnValue(
      of({ plaidConfigured: true, plaidEnvironment: 'sandbox' })
    );
    const retryBtn = compiled.querySelector('.btn-retry-config') as HTMLButtonElement;
    expect(retryBtn).toBeTruthy();

    retryBtn.click();
    fixture.detectChanges();

    expect(bankServiceMock.getConfig).toHaveBeenCalledTimes(3);
    expect(component.configError()).toBeNull();
    expect(compiled.querySelector('.bank-config-error')).toBeNull();
    expect(compiled.querySelector('.btn-connect')).toBeTruthy();
  });

  it('shows a loading state instead of the empty state while enrollments are loading', () => {
    const pending = new Subject<(typeof mockEnrollment)[]>();
    bankServiceMock.listEnrollments.and.returnValue(pending.asObservable());

    component.loadEnrollments();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.loading-state-card')).toBeTruthy();
    expect(compiled.textContent).toContain('Loading connected institutions');
    expect(compiled.querySelector('.empty-state-card')).toBeNull();
    expect(compiled.querySelector('.count-badge')).toBeNull();

    pending.next([]);
    pending.complete();
    fixture.detectChanges();

    expect(compiled.querySelector('.loading-state-card')).toBeNull();
    expect(compiled.querySelector('.empty-state-card')).toBeTruthy();
    expect(compiled.querySelector('.count-badge')?.textContent).toContain('0 linked');
  });

  it('shows a retryable error state instead of the empty state when enrollments fail to load', () => {
    bankServiceMock.listEnrollments.and.returnValue(
      throwError(() => ({ status: 503, error: { message: 'Bank service unavailable' } }))
    );

    component.loadEnrollments();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.load-error-card')).toBeTruthy();
    expect(compiled.textContent).toContain("Couldn't load connected institutions");
    expect(compiled.textContent).toContain('Bank service unavailable');
    expect(compiled.querySelector('.empty-state-card')).toBeNull();
    expect(compiled.querySelector('.count-badge')).toBeNull();

    bankServiceMock.listEnrollments.and.returnValue(of([mockEnrollment]));
    bankServiceMock.getAccounts.and.returnValue(of(mockAccounts));
    const retryBtn = compiled.querySelector('.btn-retry') as HTMLButtonElement;
    expect(retryBtn).toBeTruthy();

    retryBtn.click();
    fixture.detectChanges();

    expect(bankServiceMock.listEnrollments).toHaveBeenCalledTimes(3);
    expect(bankServiceMock.getAccounts).toHaveBeenCalledWith('enr_chase');
    expect(compiled.querySelector('.load-error-card')).toBeNull();
    expect(compiled.querySelector('.enrollment-card')).toBeTruthy();
    expect(compiled.querySelector('.count-badge')?.textContent).toContain('1 linked');
  });

  it('shows an inline retryable error when an institution accounts fail to load', () => {
    bankServiceMock.listEnrollments.and.returnValue(of([mockEnrollment]));
    bankServiceMock.getAccounts.and.returnValue(
      throwError(() => ({ status: 500, error: { error: 'Could not reach Plaid' } }))
    );

    component.loadEnrollments();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.accounts-error')).toBeTruthy();
    expect(compiled.querySelector('.accounts-error')?.textContent).toContain(
      'Could not reach Plaid'
    );

    bankServiceMock.getAccounts.and.returnValue(of(mockAccounts));
    (compiled.querySelector('.btn-retry-accounts') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(bankServiceMock.getAccounts).toHaveBeenCalledTimes(2);
    expect(compiled.querySelector('.accounts-error')).toBeNull();
    expect(compiled.querySelector('.account .name')?.textContent).toContain('Total Checking');
  });

  it('should surface backend error.message when exchangeToken fails with global error handler payload', () => {
    bankServiceMock.openConnect.and.callFake(
      (opts: { onSuccess: (token: string, meta?: Record<string, unknown>) => void }) => {
        opts.onSuccess('public-sandbox-123', {
          institution: { institution_id: 'ins_1', name: 'Test Bank' },
        });
      }
    );
    bankServiceMock.exchangeToken.and.returnValue(
      throwError(() => ({
        status: 500,
        error: { success: false, message: 'TOKEN_ENCRYPTION_KEY missing in production' },
      }))
    );

    component.connectBank();

    expect(component.error()).toBe('TOKEN_ENCRYPTION_KEY missing in production');
    expect(component.connecting()).toBeFalse();
  });

  it('should fall back to generic message when exchangeToken fails without error details', () => {
    bankServiceMock.openConnect.and.callFake((opts: { onSuccess: (token: string) => void }) => {
      opts.onSuccess('public-sandbox-123');
    });
    bankServiceMock.exchangeToken.and.returnValue(throwError(() => ({ status: 500 })));

    component.connectBank();

    expect(component.error()).toBe('Failed to save account');
    expect(component.connecting()).toBeFalse();
  });
});
