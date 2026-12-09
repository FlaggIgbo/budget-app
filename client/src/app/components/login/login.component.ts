import { Component, OnDestroy, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AuthService } from '../../services/auth.service';
import { PasskeyRequestOptionsJSON, WebAuthnService } from '../../services/webauthn.service';
import { environment } from '../../../environments/environment';
import {
  isValidUsPhone,
  normalizeUsPhone,
  UsPhoneValidatorDirective,
} from '../../utils/validation.util';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule,
    UsPhoneValidatorDirective,
  ],
  template: `
    <div class="login">
      <div class="login-container">
        <mat-card appearance="outlined" class="card">
          <mat-card-header class="login-header">
            <mat-card-title>
              <h1 class="auth-title">
                <mat-icon class="auth-icon" aria-hidden="true">{{
                  step() === 'passkey' ? 'fingerprint' : 'account_balance_wallet'
                }}</mat-icon>
                Budget App
              </h1>
            </mat-card-title>
            <mat-card-subtitle class="subtitle">
              @if (step() === 'phone') {
                Sign in with your phone number
              } @else if (step() === 'passkey') {
                Verify with your passkey for {{ phone }}
              } @else {
                Enter the 6-digit code sent to {{ phone }}
              }
            </mat-card-subtitle>
          </mat-card-header>

          <mat-card-content>
            @if (!isProduction && sandbox(); as creds) {
              <div class="sandbox-banner">
                <div class="sandbox-header">
                  <mat-icon>developer_mode</mat-icon>
                  <strong>Development Test Account</strong>
                  <span class="dev-badge">Dev Only</span>
                </div>
                <p class="sandbox-note">
                  No SMS is sent in development mode. Use these test credentials:
                </p>
                <div class="sandbox-creds">
                  <div class="cred-chip">
                    <span class="cred-label">Phone:</span>
                    <code>{{ creds.phone }}</code>
                  </div>
                  <div class="cred-chip">
                    <span class="cred-label">OTP:</span>
                    <code>{{ creds.otp }}</code>
                  </div>
                </div>
              </div>
            }

            @if (step() === 'phone') {
              <form (ngSubmit)="continueWithPhone()" class="form">
                <mat-form-field appearance="outline">
                  <mat-label>Phone number</mat-label>
                  <mat-icon matPrefix>phone</mat-icon>
                  <input
                    matInput
                    id="phone"
                    type="tel"
                    [(ngModel)]="phone"
                    #phoneModel="ngModel"
                    name="phone"
                    [placeholder]="sandbox()?.phone ?? '+15551234567'"
                    autocomplete="tel"
                    inputmode="tel"
                    required
                    appUsPhone
                  />
                  <mat-hint>US phone number (+1)</mat-hint>
                  @if (phoneModel.hasError('required')) {
                    <mat-error>Phone number is required</mat-error>
                  } @else if (phoneModel.hasError('usPhone')) {
                    <mat-error>Enter a valid US (+1) phone number (e.g. +15551234567)</mat-error>
                  }
                </mat-form-field>
                <button
                  mat-flat-button
                  type="submit"
                  class="btn"
                  [disabled]="loading() || !isPhoneValid"
                >
                  @if (loading()) {
                    <mat-spinner diameter="20"></mat-spinner>
                  } @else {
                    Continue
                  }
                </button>
              </form>
            } @else if (step() === 'passkey') {
              <div class="form">
                <button
                  mat-flat-button
                  type="button"
                  class="btn btn-retry-passkey"
                  (click)="authenticateWithPasskey()"
                  [disabled]="loading()"
                >
                  @if (loading()) {
                    <mat-spinner diameter="20"></mat-spinner>
                  } @else {
                    <mat-icon>fingerprint</mat-icon>
                  }
                  {{ loading() ? 'Verifying passkey…' : 'Sign in with passkey' }}
                </button>
                <button
                  mat-stroked-button
                  type="button"
                  class="btn-secondary"
                  (click)="sendOtp()"
                  [disabled]="loading()"
                >
                  <mat-icon>sms</mat-icon>
                  Use SMS verification code instead
                </button>
                <button
                  mat-button
                  type="button"
                  class="btn-link"
                  (click)="resetToPhone()"
                  [disabled]="loading()"
                >
                  <mat-icon>arrow_back</mat-icon>
                  Change phone number
                </button>
              </div>
            } @else {
              <form (ngSubmit)="verifyOtp()" class="form">
                <mat-form-field appearance="outline">
                  <mat-label>Verification code</mat-label>
                  <mat-icon matPrefix>lock</mat-icon>
                  <input
                    matInput
                    id="otp"
                    type="text"
                    [(ngModel)]="otp"
                    name="otp"
                    [placeholder]="sandbox()?.otp ?? '123456'"
                    maxlength="6"
                    autocomplete="one-time-code"
                    inputmode="numeric"
                  />
                </mat-form-field>
                <button
                  mat-flat-button
                  type="submit"
                  class="btn"
                  [disabled]="loading() || !otp.trim()"
                >
                  @if (loading()) {
                    <mat-spinner diameter="20"></mat-spinner>
                  }
                  {{ loading() ? 'Verifying…' : 'Verify & Continue' }}
                </button>
                <button mat-button type="button" class="btn-link" (click)="resetToPhone()">
                  <mat-icon>arrow_back</mat-icon>
                  Change phone number
                </button>
              </form>
            }

            @if (error(); as err) {
              <div class="error-banner">
                <mat-icon>error_outline</mat-icon>
                <span class="error">{{ err }}</span>
              </div>
            }
          </mat-card-content>
        </mat-card>
      </div>
    </div>
  `,
  styles: [
    `
      .login {
        min-height: 100dvh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--space-lg);
        background: var(--color-paper);
      }
      .login-container {
        width: 100%;
        max-width: 440px;
      }
      .card {
        width: 100%;
        padding: var(--space-lg);
        border-radius: var(--radius-card);
        border: var(--rule-hair) solid var(--color-rule);
        background: var(--color-paper-2);
      }
      .login-header {
        padding: 0 0 var(--space-md);
      }
      .auth-title {
        display: inline-flex;
        align-items: center;
        gap: var(--space-xs);
        font-size: var(--text-display);
        font-weight: var(--display-weight);
        letter-spacing: var(--tracking-display);
        color: var(--color-ink);
        margin: 0;
      }
      .auth-icon {
        color: var(--color-accent);
        font-size: 24px;
        width: 24px;
        height: 24px;
      }
      .subtitle {
        margin-top: var(--space-2xs);
        font-size: var(--text-sm);
        color: var(--color-muted);
      }
      .sandbox-banner {
        padding: var(--space-sm) var(--space-md);
        margin-bottom: var(--space-md);
        border-radius: var(--radius-pill);
        background: var(--color-cool-soft);
        border: var(--rule-hair) solid var(--primary-tint-border);
        color: var(--color-ink);
        font-size: var(--text-xs);
      }
      .sandbox-header {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        margin-bottom: var(--space-2xs);
      }
      .sandbox-header mat-icon {
        font-size: 16px;
        width: 16px;
        height: 16px;
        color: var(--color-cool);
      }
      .dev-badge {
        margin-left: auto;
        padding: var(--space-3xs) var(--space-xs);
        border-radius: 4px;
        border: var(--rule-hair) solid var(--primary-tint-border);
        color: var(--color-cool);
        font-size: var(--text-xs);
        font-weight: 500;
      }
      .sandbox-note {
        color: var(--color-ink-2);
        margin-bottom: var(--space-xs);
      }
      .sandbox-creds {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-sm);
      }
      .cred-chip {
        display: inline-flex;
        align-items: center;
        gap: var(--space-2xs);
      }
      .cred-chip code {
        font-family: var(--font-outlier);
        padding: var(--space-3xs) var(--space-xs);
        border-radius: 4px;
        background: var(--color-paper-3);
        border: var(--rule-hair) solid var(--color-rule);
      }
      .form {
        display: flex;
        flex-direction: column;
        gap: var(--space-md);
      }
      .btn {
        min-height: 40px;
        background: var(--color-accent);
        color: var(--color-accent-ink);
        font-weight: 500;
      }
      .btn-secondary {
        min-height: 40px;
        border-color: var(--color-rule-2);
        color: var(--color-ink);
      }
      .btn-link {
        min-height: 36px;
        color: var(--color-muted);
      }
      .error-banner {
        margin-top: var(--space-md);
        padding: var(--space-sm) var(--space-md);
        border-radius: var(--radius-pill);
        background: var(--color-bad-soft);
        border: var(--rule-hair) solid var(--color-expense-border);
        color: var(--color-bad);
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        font-size: var(--text-sm);
      }
    `,
  ],
})
export class LoginComponent implements OnInit, OnDestroy {
  phone = '';
  otp = '';
  step = signal<'phone' | 'passkey' | 'otp'>('phone');
  loading = signal(false);
  error = signal<string | null>(null);
  sandbox = signal<{ phone: string; otp: string } | null>(null);
  readonly isProduction = environment.production;
  private otpAbortController: AbortController | null = null;

  constructor(
    private auth: AuthService,
    private webauthn: WebAuthnService,
    private router: Router
  ) {}

  ngOnDestroy() {
    this.abortOtpListener();
  }

  ngOnInit() {
    // Only display development test account credentials outside production
    if (!this.isProduction) {
      this.auth.getAuthConfig().subscribe({
        next: (cfg) => {
          if (cfg.environment !== 'production' && cfg.authSandbox) {
            this.sandbox.set(cfg.authSandbox);
          }
        },
      });
    }
  }

  get isPhoneValid(): boolean {
    return isValidUsPhone(this.phone);
  }

  // Look up account by phone: authenticate with passkey via navigator.credentials.get() if registered,
  // otherwise proceed with SMS OTP (for new users or users without a passkey)
  async continueWithPhone() {
    const normalizedPhone = normalizeUsPhone(this.phone);
    if (!normalizedPhone) {
      if (this.phone.trim()) {
        this.error.set('Please enter a valid US (+1) phone number');
      }
      return;
    }

    this.phone = normalizedPhone;
    this.error.set(null);
    this.loading.set(true);

    try {
      const res = await firstValueFrom(this.auth.getPasskeyLoginOptions(this.phone));
      if (res.hasPasskey && res.options) {
        await this.completePasskeyLogin(res.options);
        return;
      }
      // No passkey associated with this phone number (or new account) -> proceed to SMS OTP
      this.sendOtp();
    } catch (err: unknown) {
      const httpErr = err as { status?: number; error?: { error?: string } };
      if (httpErr?.status === 400) {
        this.error.set(httpErr?.error?.error || 'Valid phone number required');
        this.loading.set(false);
        return;
      }
      // On unexpected server error during passkey lookup, fall back to OTP
      this.sendOtp();
    }
  }

  // Re-request a fresh passkey challenge and call navigator.credentials.get()
  async authenticateWithPasskey() {
    this.error.set(null);
    this.loading.set(true);

    try {
      const res = await firstValueFrom(this.auth.getPasskeyLoginOptions(this.phone));
      if (!res.hasPasskey || !res.options) {
        this.sendOtp();
        return;
      }
      await this.completePasskeyLogin(res.options);
    } catch (err: unknown) {
      const httpErr = err as { error?: { error?: string } };
      this.error.set(
        httpErr?.error?.error || 'Passkey sign-in failed. You can try again or use SMS.'
      );
      this.step.set('passkey');
      this.loading.set(false);
    }
  }

  private async completePasskeyLogin(options: PasskeyRequestOptionsJSON): Promise<void> {
    let credential;
    try {
      credential = await this.webauthn.getPasskey(options);
    } catch {
      this.error.set(
        'Passkey authentication was cancelled or failed. Try again or sign in with an SMS code.'
      );
      this.step.set('passkey');
      this.loading.set(false);
      return;
    }

    try {
      await firstValueFrom(this.auth.verifyPasskeyLogin(this.phone, credential));
      this.loading.set(false);
      this.router.navigate(['/dashboard']);
    } catch (err: unknown) {
      const httpErr = err as { error?: { error?: string } };
      this.error.set(
        httpErr?.error?.error ||
          'Passkey verification failed. Try again or sign in with an SMS code.'
      );
      this.step.set('passkey');
      this.loading.set(false);
    }
  }

  // Send SMS verification code and start WebOTP listener for autofill
  sendOtp() {
    this.abortOtpListener();
    this.error.set(null);
    this.loading.set(true);

    this.auth.sendOtp(this.phone).subscribe({
      next: () => {
        this.step.set('otp');
        this.loading.set(false);
        this.listenForSmsOtp();
      },
      error: (err) => {
        const message = err?.error?.error || 'Failed to send code';
        this.error.set(message);
        this.loading.set(false);
      },
    });
  }

  // Verify SMS code: navigate to home page if account exists, or to sign up page if new user
  verifyOtp() {
    this.abortOtpListener();
    this.error.set(null);
    this.loading.set(true);

    this.auth.verifyOtp(this.phone, this.otp).subscribe({
      next: (res) => {
        this.loading.set(false);
        if (res.requiresSignup) {
          this.router.navigate(['/signup']);
        } else {
          this.router.navigate(['/dashboard']);
        }
      },
      error: (err) => {
        const message = err?.error?.error || 'Invalid code';
        this.error.set(message);
        this.loading.set(false);
      },
    });
  }

  resetToPhone() {
    this.abortOtpListener();
    this.step.set('phone');
    this.otp = '';
    this.error.set(null);
  }

  private listenForSmsOtp(): void {
    this.abortOtpListener();
    if (typeof this.webauthn.receiveOtp !== 'function') {
      return;
    }
    const controller = new AbortController();
    this.otpAbortController = controller;

    void this.webauthn.receiveOtp('sms', controller.signal).then((code) => {
      if (code && !controller.signal.aborted && this.step() === 'otp' && !this.loading()) {
        this.otp = code;
        this.verifyOtp();
      }
    });
  }

  private abortOtpListener(): void {
    if (this.otpAbortController) {
      this.otpAbortController.abort();
      this.otpAbortController = null;
    }
  }

  // TODO: Add username/password login form mode calling `auth.loginWithPassword(...)`
  // if migrating away from phone OTP authentication in the future.
}
