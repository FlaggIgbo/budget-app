import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Router } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { LoginComponent } from './login.component';
import { AuthService } from '../../services/auth.service';
import { WebAuthnService } from '../../services/webauthn.service';

describe('LoginComponent', () => {
  let component: LoginComponent;
  let fixture: ComponentFixture<LoginComponent>;
  let authServiceMock: jasmine.SpyObj<AuthService>;
  let webauthnMock: jasmine.SpyObj<WebAuthnService>;
  let routerMock: { navigate: jasmine.Spy };

  const mockPasskeyLoginOptions = {
    challenge: 'login-challenge-123',
    rpId: 'localhost',
    timeout: 60000,
    allowCredentials: [{ id: 'cred_123', type: 'public-key' as const }],
  };

  const mockAssertionCredential = {
    id: 'cred_123',
    rawId: 'cred_123',
    type: 'public-key',
    response: {
      clientDataJSON: 'Y2xpZW50',
      authenticatorData: 'YXV0aA',
      signature: 'c2ln',
      userHandle: null,
    },
  };

  beforeEach(async () => {
    authServiceMock = jasmine.createSpyObj<AuthService>('AuthService', [
      'getAuthConfig',
      'getPasskeyLoginOptions',
      'verifyPasskeyLogin',
      'sendOtp',
      'verifyOtp',
    ]);
    authServiceMock.getAuthConfig.and.returnValue(
      of({ authSandbox: { phone: '+15551234567', otp: '123456' } })
    );
    authServiceMock.getPasskeyLoginOptions.and.returnValue(
      of({ ok: true, hasPasskey: false, phone: '+15551234567' })
    );
    authServiceMock.verifyPasskeyLogin.and.returnValue(
      of({
        ok: true,
        user: {
          id: '1',
          firstName: 'Alex',
          lastName: 'Demo',
          phone: '+15551234567',
          email: 'alex@budgetapp.local',
          hasPasskey: true,
        },
      })
    );
    authServiceMock.sendOtp.and.returnValue(of({ ok: true }));
    authServiceMock.verifyOtp.and.returnValue(
      of({
        ok: true,
        requiresSignup: false,
        user: {
          id: '1',
          firstName: 'Alex',
          lastName: 'Demo',
          phone: '+15551234567',
          email: 'alex@budgetapp.local',
          hasPasskey: false,
        },
      })
    );
    webauthnMock = jasmine.createSpyObj<WebAuthnService>('WebAuthnService', [
      'getPasskey',
      'receiveOtp',
    ]);
    webauthnMock.getPasskey.and.returnValue(Promise.resolve(mockAssertionCredential));
    webauthnMock.receiveOtp.and.returnValue(Promise.resolve(null));
    routerMock = { navigate: jasmine.createSpy('navigate') };

    await TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [
        provideNoopAnimations(),
        { provide: AuthService, useValue: authServiceMock },
        { provide: WebAuthnService, useValue: webauthnMock },
        { provide: Router, useValue: routerMock },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LoginComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should render login form with title', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Budget App');
  });

  it('should show phone input in initial step', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('#phone')).toBeTruthy();
    expect(compiled.querySelector('label[for="phone"]')?.textContent).toContain('Phone number');
    expect(compiled.querySelector('label label')).toBeNull();
  });

  it('should use numeric inputmode and avoid nested labels on the SMS OTP field', () => {
    component.step.set('otp');
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    const otpInput = compiled.querySelector('#otp');
    expect(otpInput?.getAttribute('inputmode')).toBe('numeric');
    expect(otpInput?.getAttribute('autocomplete')).toBe('one-time-code');
    expect(compiled.querySelector('label label')).toBeNull();
  });

  it('should show development test account banner in non-production mode', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    const banner = compiled.querySelector('.sandbox-banner');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('+15551234567');
    expect(banner?.textContent).toContain('123456');
  });

  it('should hide development test account banner when server reports production', () => {
    authServiceMock.getAuthConfig.and.returnValue(
      of({
        environment: 'production',
        authSandbox: { phone: '+15551234567', otp: '123456' },
      })
    );
    const prodFixture = TestBed.createComponent(LoginComponent);
    prodFixture.detectChanges();
    const compiled = prodFixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.sandbox-banner')).toBeNull();
  });

  it('should authenticate via navigator.credentials.get() when phone number has an associated passkey', async () => {
    authServiceMock.getPasskeyLoginOptions.and.returnValue(
      of({
        ok: true,
        hasPasskey: true,
        phone: '+15551234567',
        options: mockPasskeyLoginOptions,
      })
    );

    component.phone = '+15551234567';
    await component.continueWithPhone();

    expect(authServiceMock.getPasskeyLoginOptions).toHaveBeenCalledWith('+15551234567');
    expect(webauthnMock.getPasskey).toHaveBeenCalledWith(mockPasskeyLoginOptions);
    expect(authServiceMock.verifyPasskeyLogin).toHaveBeenCalledWith(
      '+15551234567',
      mockAssertionCredential
    );
    expect(routerMock.navigate).toHaveBeenCalledWith(['/dashboard']);
  });

  it('should fall back to SMS OTP when phone number has no registered passkey', async () => {
    component.phone = '+15559990001';
    await component.continueWithPhone();

    expect(authServiceMock.getPasskeyLoginOptions).toHaveBeenCalledWith('+15559990001');
    expect(webauthnMock.getPasskey).not.toHaveBeenCalled();
    expect(authServiceMock.sendOtp).toHaveBeenCalledWith('+15559990001');
    expect(component.step()).toBe('otp');
  });

  it('should offer retry and SMS fallback when passkey authentication is cancelled', async () => {
    authServiceMock.getPasskeyLoginOptions.and.returnValue(
      of({
        ok: true,
        hasPasskey: true,
        phone: '+15551234567',
        options: mockPasskeyLoginOptions,
      })
    );
    webauthnMock.getPasskey.and.returnValue(
      Promise.reject(new DOMException('Cancelled', 'NotAllowedError'))
    );

    component.phone = '+15551234567';
    await component.continueWithPhone();
    fixture.detectChanges();

    expect(component.step()).toBe('passkey');
    expect(component.error()).toContain('Passkey authentication');
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.btn-retry-passkey')).toBeTruthy();
  });

  it('should navigate to /dashboard when existing user verifies phone OTP', () => {
    component.phone = '+15551234567';
    component.otp = '123456';
    component.verifyOtp();

    expect(routerMock.navigate).toHaveBeenCalledWith(['/dashboard']);
  });

  it('should navigate to /signup when phone OTP succeeds for a new user without an account', () => {
    authServiceMock.verifyOtp.and.returnValue(
      of({
        ok: true,
        requiresSignup: true,
        phone: '+15559990001',
        signupToken: 'tok_signup_123',
      })
    );

    component.phone = '+15559990001';
    component.otp = '123456';
    component.verifyOtp();

    expect(routerMock.navigate).toHaveBeenCalledWith(['/signup']);
  });

  it('should autofill and verify SMS OTP via WebOTP navigator.credentials.get', async () => {
    webauthnMock.receiveOtp.and.returnValue(Promise.resolve('123456'));
    component.phone = '+15551234567';
    component.sendOtp();

    await Promise.resolve();

    expect(webauthnMock.receiveOtp).toHaveBeenCalledWith('sms', jasmine.any(AbortSignal));
    expect(authServiceMock.verifyOtp).toHaveBeenCalledWith('+15551234567', '123456');
    expect(routerMock.navigate).toHaveBeenCalledWith(['/dashboard']);
  });

  it('shows a resend countdown on the OTP step and enables resending after it expires', () => {
    jasmine.clock().install();
    try {
      component.phone = '+15551234567';
      component.sendOtp();
      fixture.detectChanges();

      expect(component.step()).toBe('otp');
      expect(component.resendCooldown()).toBe(30);

      const compiled = fixture.nativeElement as HTMLElement;
      const resendBtn = compiled.querySelector('.btn-resend-otp') as HTMLButtonElement;
      expect(resendBtn).toBeTruthy();
      expect(resendBtn.disabled).toBeTrue();
      expect(resendBtn.textContent).toContain('Resend code in 0:30');

      jasmine.clock().tick(1000);
      fixture.detectChanges();
      expect(component.resendCooldown()).toBe(29);
      expect(resendBtn.textContent).toContain('Resend code in 0:29');

      jasmine.clock().tick(29000);
      fixture.detectChanges();
      expect(component.resendCooldown()).toBe(0);
      expect(resendBtn.disabled).toBeFalse();
      expect(resendBtn.textContent).toContain('Resend code');
      expect(resendBtn.textContent).not.toContain('0:');

      component.otp = '000000';
      resendBtn.click();
      fixture.detectChanges();

      expect(authServiceMock.sendOtp).toHaveBeenCalledTimes(2);
      expect(authServiceMock.sendOtp).toHaveBeenCalledWith('+15551234567');
      expect(component.otp).toBe('');
      expect(component.resendNotice()).toBe('A new verification code has been sent.');
      expect(compiled.querySelector('.resend-notice')?.textContent).toContain(
        'A new verification code has been sent.'
      );
      expect(component.resending()).toBeFalse();
      expect(component.resendCooldown()).toBe(30);
      expect(resendBtn.disabled).toBeTrue();
      expect(resendBtn.textContent).toContain('Resend code in 0:30');
    } finally {
      fixture.destroy();
      jasmine.clock().uninstall();
    }
  });

  it('surfaces an error and allows immediate retry when resending the code fails', () => {
    jasmine.clock().install();
    try {
      authServiceMock.sendOtp.and.returnValues(
        of({ ok: true }),
        throwError(() => ({ error: { error: 'Too many requests. Try again later.' } }))
      );
      component.phone = '+15551234567';
      component.sendOtp();
      jasmine.clock().tick(30000);
      fixture.detectChanges();

      const compiled = fixture.nativeElement as HTMLElement;
      const resendBtn = compiled.querySelector('.btn-resend-otp') as HTMLButtonElement;
      expect(resendBtn.disabled).toBeFalse();

      resendBtn.click();
      fixture.detectChanges();

      expect(component.resending()).toBeFalse();
      expect(component.resendCooldown()).toBe(0);
      expect(component.error()).toBe('Too many requests. Try again later.');
      expect(resendBtn.disabled).toBeFalse();
      expect(compiled.querySelector('.error-banner')?.textContent).toContain(
        'Too many requests. Try again later.'
      );
    } finally {
      fixture.destroy();
      jasmine.clock().uninstall();
    }
  });

  it('resets the resend countdown when returning to the phone step', () => {
    jasmine.clock().install();
    try {
      component.phone = '+15551234567';
      component.sendOtp();
      fixture.detectChanges();
      expect(component.resendCooldown()).toBe(30);

      component.resetToPhone();
      fixture.detectChanges();

      expect(component.step()).toBe('phone');
      expect(component.resendCooldown()).toBe(0);
      component.phone = '+15551234567';
      component.sendOtp();
      fixture.detectChanges();
      expect(component.resendCooldown()).toBe(30);
    } finally {
      fixture.destroy();
      jasmine.clock().uninstall();
    }
  });

  it('disables verification while resending and cancels pending resend when returning to phone step', () => {
    jasmine.clock().install();
    try {
      const pendingResend$ = new Subject<{ ok: boolean }>();
      authServiceMock.sendOtp.and.returnValues(of({ ok: true }), pendingResend$.asObservable());

      component.phone = '+15551234567';
      component.sendOtp();
      jasmine.clock().tick(30000);
      component.otp = '123456';
      fixture.detectChanges();

      const compiled = fixture.nativeElement as HTMLElement;
      const resendBtn = compiled.querySelector('.btn-resend-otp') as HTMLButtonElement;
      const submitBtn = compiled.querySelector('button[type="submit"]') as HTMLButtonElement;
      const changePhoneBtn = compiled.querySelector('.btn-change-phone') as HTMLButtonElement;

      resendBtn.click();
      fixture.detectChanges();

      expect(component.resending()).toBeTrue();
      expect(submitBtn.disabled).toBeTrue();
      expect(changePhoneBtn.disabled).toBeTrue();

      component.verifyOtp();
      expect(authServiceMock.verifyOtp).not.toHaveBeenCalled();

      component.resetToPhone();
      fixture.detectChanges();

      pendingResend$.next({ ok: true });
      pendingResend$.complete();
      fixture.detectChanges();

      expect(component.step()).toBe('phone');
      expect(component.resending()).toBeFalse();
      expect(component.resendCooldown()).toBe(0);
      expect(component.resendNotice()).toBeNull();
    } finally {
      fixture.destroy();
      jasmine.clock().uninstall();
    }
  });

  it('should reject invalid or non-US phone numbers on client-side validation', async () => {
    const compiled = fixture.nativeElement as HTMLElement;
    const phoneInput = compiled.querySelector('#phone') as HTMLInputElement;
    const submitBtn = compiled.querySelector('button[type="submit"]') as HTMLButtonElement;

    phoneInput.value = '+442079460958';
    phoneInput.dispatchEvent(new Event('input'));
    phoneInput.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.isPhoneValid).toBeFalse();
    expect(submitBtn.disabled).toBeTrue();
    expect(compiled.querySelector('mat-error')?.textContent).toContain('US (+1)');

    await component.continueWithPhone();
    expect(authServiceMock.getPasskeyLoginOptions).not.toHaveBeenCalled();
    expect(component.error()).toContain('US (+1)');
  });

  it('should normalize formatted US phone numbers to +1 E.164 before submitting', async () => {
    component.phone = '(555) 999-0001';
    expect(component.isPhoneValid).toBeTrue();

    await component.continueWithPhone();

    expect(component.phone).toBe('+15559990001');
    expect(authServiceMock.getPasskeyLoginOptions).toHaveBeenCalledWith('+15559990001');
  });
});
