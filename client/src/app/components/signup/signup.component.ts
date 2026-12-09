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
import { WebAuthnService } from '../../services/webauthn.service';
import { environment } from '../../../environments/environment';
import { EmailValidatorDirective, isValidEmail } from '../../utils/validation.util';

export const PASSKEY_USER_ERROR_WARNING =
  'Ideally, you should create a passkey. You can do this on the profile page.';
export const PASSKEY_SERVER_ERROR_WARNING =
  'Something went wrong, you can use OTP for now, but please try to create a passkey later on your profile page.';

@Component({
  selector: 'app-signup',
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
    EmailValidatorDirective,
  ],
  template: `
    <div class="signup">
      <div class="signup-container">
        <mat-card appearance="outlined" class="card">
          <mat-card-header class="signup-header">
            <mat-card-title>
              <h1>{{ step() === 'passkey' ? 'Create a passkey' : 'Create your account' }}</h1>
            </mat-card-title>
            <mat-card-subtitle class="subtitle">
              @if (step() === 'details') {
                Enter your name and email address to finish setting up your account
              } @else if (step() === 'email-otp') {
                Enter the 6-digit code sent to {{ email }}
              } @else {
                Use your device biometrics, PIN, or security key for fast, secure sign-in
              }
            </mat-card-subtitle>
          </mat-card-header>

          <mat-card-content>
            @if (verifiedPhone(); as phone) {
              <div class="verified-phone-banner">
                <mat-icon>verified</mat-icon>
                <span>Phone verified:</span>
                <strong>{{ phone }}</strong>
              </div>
            }

            @if (!isProduction && step() !== 'passkey' && sandboxOtp(); as code) {
              <div class="sandbox-banner">
                <mat-icon>info_outline</mat-icon>
                <span>Development email OTP (no email sent):</span>
                <code>{{ code }}</code>
              </div>
            }

            @if (step() === 'details') {
              <form (ngSubmit)="sendEmailOtp()" class="form">
                <div class="name-row">
                  <mat-form-field appearance="outline">
                    <mat-label>First name</mat-label>
                    <mat-icon matPrefix>badge</mat-icon>
                    <input
                      matInput
                      id="firstName"
                      type="text"
                      [(ngModel)]="firstName"
                      name="firstName"
                      placeholder="Alex"
                      autocomplete="given-name"
                      required
                    />
                  </mat-form-field>

                  <mat-form-field appearance="outline">
                    <mat-label>Last name</mat-label>
                    <input
                      matInput
                      id="lastName"
                      type="text"
                      [(ngModel)]="lastName"
                      name="lastName"
                      placeholder="Rivera"
                      autocomplete="family-name"
                      required
                    />
                  </mat-form-field>
                </div>

                <mat-form-field appearance="outline">
                  <mat-label>Email address</mat-label>
                  <mat-icon matPrefix>mail</mat-icon>
                  <input
                    matInput
                    id="email"
                    type="email"
                    [(ngModel)]="email"
                    #emailModel="ngModel"
                    name="email"
                    placeholder="you@example.com"
                    autocomplete="email"
                    required
                    appEmail
                  />
                  @if (emailModel.hasError('required')) {
                    <mat-error>Email address is required</mat-error>
                  } @else if (emailModel.hasError('emailFormat')) {
                    <mat-error>Enter a valid email address (e.g. you&#64;example.com)</mat-error>
                  }
                </mat-form-field>

                <button
                  mat-flat-button
                  type="submit"
                  class="btn"
                  [disabled]="loading() || !firstName.trim() || !lastName.trim() || !isEmailValid"
                >
                  @if (loading()) {
                    <mat-spinner diameter="20"></mat-spinner>
                  }
                  {{ loading() ? 'Sending code…' : 'Send email verification code' }}
                </button>

                <button mat-button type="button" class="btn-link" (click)="backToLogin()">
                  <mat-icon>arrow_back</mat-icon>
                  Use a different phone number
                </button>
              </form>
            } @else if (step() === 'email-otp') {
              <form (ngSubmit)="verifyEmailOtp()" class="form">
                <mat-form-field appearance="outline">
                  <mat-label>Email verification code</mat-label>
                  <mat-icon matPrefix>lock</mat-icon>
                  <input
                    matInput
                    id="emailOtp"
                    type="text"
                    class="otp-input"
                    [(ngModel)]="emailOtp"
                    name="emailOtp"
                    [placeholder]="sandboxOtp() ?? '123456'"
                    maxlength="6"
                    autocomplete="one-time-code"
                    inputmode="numeric"
                    required
                  />
                </mat-form-field>

                <button
                  mat-flat-button
                  type="submit"
                  class="btn"
                  [disabled]="loading() || !emailOtp.trim()"
                >
                  @if (loading()) {
                    <mat-spinner diameter="20"></mat-spinner>
                  }
                  {{ loading() ? 'Verifying…' : 'Verify email & Continue' }}
                </button>

                <div class="secondary-actions">
                  <button
                    mat-button
                    type="button"
                    class="btn-link"
                    (click)="editDetails()"
                    [disabled]="loading()"
                  >
                    <mat-icon>arrow_back</mat-icon>
                    Edit details
                  </button>
                  <button
                    mat-button
                    type="button"
                    class="btn-link"
                    (click)="sendEmailOtp()"
                    [disabled]="loading()"
                  >
                    <mat-icon>refresh</mat-icon>
                    Resend code
                  </button>
                </div>
              </form>
            } @else {
              <div class="passkey-step">
                <div class="passkey-info-box">
                  <div class="passkey-icon-circle">
                    <mat-icon>key</mat-icon>
                  </div>
                  <p class="passkey-description">
                    A passkey lets you sign in securely with Touch ID, Face ID, Windows Hello, or a
                    security key instead of waiting for an SMS code.
                  </p>
                </div>

                @if (passkeyWarning(); as warn) {
                  <div class="warning-banner" role="alert">
                    <mat-icon>warning_amber</mat-icon>
                    <span class="warning-text">{{ warn }}</span>
                  </div>
                }

                <button
                  mat-flat-button
                  type="button"
                  class="btn btn-create-passkey"
                  (click)="createPasskey()"
                  [disabled]="loading()"
                >
                  @if (loading()) {
                    <mat-spinner diameter="20"></mat-spinner>
                  } @else {
                    <mat-icon>fingerprint</mat-icon>
                  }
                  {{
                    loading()
                      ? 'Setting up passkey…'
                      : canSkipPasskey()
                        ? 'Try creating passkey again'
                        : 'Create Passkey'
                  }}
                </button>

                @if (canSkipPasskey()) {
                  <button
                    mat-stroked-button
                    type="button"
                    class="btn-skip-passkey"
                    (click)="skipPasskeyAndFinish()"
                    [disabled]="loading()"
                  >
                    Skip for now & continue to dashboard
                  </button>
                }
              </div>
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
      .signup {
        min-height: 100dvh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--space-lg);
        background: var(--color-paper);
      }
      .signup-container {
        width: 100%;
        max-width: 480px;
      }
      .card {
        width: 100%;
        padding: var(--space-lg);
        border-radius: var(--radius-card);
        border: var(--rule-hair) solid var(--color-rule);
        background: var(--color-paper-2);
      }
      .signup-header {
        padding: 0 0 var(--space-md);
      }
      .signup-header h1 {
        font-size: var(--text-display);
        font-weight: var(--display-weight);
        letter-spacing: var(--tracking-display);
        color: var(--color-ink);
        margin: 0;
      }
      .subtitle {
        margin-top: var(--space-2xs);
        font-size: var(--text-sm);
        color: var(--color-muted);
      }
      .verified-phone-banner,
      .sandbox-banner {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        padding: var(--space-xs) var(--space-sm);
        margin-bottom: var(--space-md);
        border-radius: var(--radius-pill);
        font-size: var(--text-xs);
      }
      .verified-phone-banner {
        background: var(--color-ok-soft);
        border: var(--rule-hair) solid var(--color-income-border);
        color: var(--color-ok);
      }
      .sandbox-banner {
        background: var(--color-cool-soft);
        border: var(--rule-hair) solid var(--primary-tint-border);
        color: var(--color-cool);
      }
      .sandbox-banner code {
        font-family: var(--font-outlier);
        padding: var(--space-3xs) var(--space-xs);
        border-radius: 4px;
        background: var(--color-paper-3);
        color: var(--color-ink);
      }
      .form {
        display: flex;
        flex-direction: column;
        gap: var(--space-md);
      }
      .name-row {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--space-sm);
      }
      @media (max-width: 520px) {
        .name-row {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .btn {
        min-height: 40px;
        background: var(--color-accent);
        color: var(--color-accent-ink);
        font-weight: 500;
      }
      .btn-link,
      .btn-skip-passkey {
        min-height: 36px;
        color: var(--color-muted);
      }
      .passkey-step {
        display: flex;
        flex-direction: column;
        gap: var(--space-md);
      }
      .passkey-benefits {
        margin: 0;
        padding-left: var(--space-lg);
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
        font-size: var(--text-sm);
        color: var(--color-ink-2);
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
export class SignupComponent implements OnInit, OnDestroy {
  firstName = '';
  lastName = '';
  email = '';
  emailOtp = '';

  step = signal<'details' | 'email-otp' | 'passkey'>('details');
  loading = signal(false);
  error = signal<string | null>(null);
  passkeyWarning = signal<string | null>(null);
  canSkipPasskey = signal(false);
  verifiedPhone = signal<string | null>(null);
  sandboxOtp = signal<string | null>(null);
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
    const pending = this.auth.pendingSignup();
    if (!pending) {
      this.router.navigate(['/login']);
      return;
    }

    this.verifiedPhone.set(pending.phone);

    if (!this.isProduction) {
      this.auth.getAuthConfig().subscribe({
        next: (cfg) => {
          if (cfg.environment !== 'production' && cfg.authSandbox?.otp) {
            this.sandboxOtp.set(cfg.authSandbox.otp);
          }
        },
      });
    }
  }

  get isEmailValid(): boolean {
    return isValidEmail(this.email);
  }

  // Step 1: Send 6-digit email OTP and start WebOTP listener for autofill
  sendEmailOtp() {
    if (!this.firstName.trim() || !this.lastName.trim() || !this.email.trim()) {
      return;
    }

    if (!isValidEmail(this.email)) {
      this.error.set('Please enter a valid email address');
      return;
    }

    this.abortOtpListener();
    this.error.set(null);
    this.loading.set(true);

    this.auth.requestSignupEmailOtp(this.email.trim()).subscribe({
      next: () => {
        this.step.set('email-otp');
        this.loading.set(false);
        this.listenForEmailOtp();
      },
      error: (err) => {
        const message = err?.error?.error || 'Failed to send verification code';
        this.error.set(message);
        this.loading.set(false);
      },
    });
  }

  // Step 2: Verify email OTP and advance to required passkey creation step
  verifyEmailOtp() {
    if (!this.emailOtp.trim()) {
      return;
    }

    this.abortOtpListener();
    this.error.set(null);
    this.loading.set(true);

    this.auth
      .verifySignupEmailOtp(
        this.firstName.trim(),
        this.lastName.trim(),
        this.email.trim(),
        this.emailOtp.trim()
      )
      .subscribe({
        next: () => {
          this.loading.set(false);
          this.passkeyWarning.set(null);
          this.canSkipPasskey.set(false);
          this.step.set('passkey');
        },
        error: (err) => {
          const message = err?.error?.error || 'Invalid verification code';
          this.error.set(message);
          this.loading.set(false);
        },
      });
  }

  // Step 3: Create passkey via navigator.credentials.create() and complete signup
  async createPasskey() {
    this.error.set(null);
    this.passkeyWarning.set(null);
    this.loading.set(true);

    let optionsRes;
    try {
      optionsRes = await firstValueFrom(this.auth.getSignupPasskeyOptions());
    } catch (err: unknown) {
      this.loading.set(false);
      this.handlePasskeyError(err, true);
      return;
    }

    let credential;
    try {
      credential = await this.webauthn.createPasskey(optionsRes.options);
    } catch (err: unknown) {
      this.loading.set(false);
      this.handlePasskeyError(err, false);
      return;
    }

    try {
      await firstValueFrom(this.auth.completeSignupWithPasskey(credential));
      this.loading.set(false);
      this.router.navigate(['/dashboard']);
    } catch (err: unknown) {
      this.loading.set(false);
      this.handlePasskeyError(err, true);
    }
  }

  // Allow skipping passkey creation only after a user or internal server error occurred
  skipPasskeyAndFinish() {
    if (!this.canSkipPasskey()) {
      return;
    }

    this.error.set(null);
    this.loading.set(true);

    const warningMessage = this.passkeyWarning() || PASSKEY_USER_ERROR_WARNING;

    this.auth.completeSignupSkippingPasskey().subscribe({
      next: () => {
        this.loading.set(false);
        this.auth.setPasskeyWarning(warningMessage);
        this.router.navigate(['/dashboard']);
      },
      error: (err) => {
        const message = err?.error?.error || 'Failed to complete signup';
        this.error.set(message);
        this.loading.set(false);
      },
    });
  }

  private handlePasskeyError(err: unknown, isHttpError: boolean): void {
    const status = (err as { status?: number })?.status;
    const isServerError =
      isHttpError && (typeof status !== 'number' || status >= 500 || status === 0);

    if (isServerError) {
      this.passkeyWarning.set(PASSKEY_SERVER_ERROR_WARNING);
    } else {
      this.passkeyWarning.set(PASSKEY_USER_ERROR_WARNING);
    }
    this.canSkipPasskey.set(true);
  }

  editDetails() {
    this.abortOtpListener();
    this.step.set('details');
    this.emailOtp = '';
    this.error.set(null);
  }

  backToLogin() {
    this.abortOtpListener();
    this.auth.clearPendingSignup();
    this.router.navigate(['/login']);
  }

  private listenForEmailOtp(): void {
    this.abortOtpListener();
    if (typeof this.webauthn.receiveOtp !== 'function') {
      return;
    }
    const controller = new AbortController();
    this.otpAbortController = controller;

    void this.webauthn.receiveOtp('email', controller.signal).then((code) => {
      if (code && !controller.signal.aborted && this.step() === 'email-otp' && !this.loading()) {
        this.emailOtp = code;
        this.verifyEmailOtp();
      }
    });
  }

  private abortOtpListener(): void {
    if (this.otpAbortController) {
      this.otpAbortController.abort();
      this.otpAbortController = null;
    }
  }
}
