import { Component, OnDestroy, signal, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatDialog } from '@angular/material/dialog';
import { ConfirmDeletePasskeyDialogComponent } from './confirm-delete-passkey-dialog.component';
import { UserService, UserProfile } from '../../services/user.service';
import { WebAuthnService } from '../../services/webauthn.service';
import { PushNotificationService } from '../../services/push-notification.service';
import { PostHogService } from '../../services/posthog.service';
import {
  EmailValidatorDirective,
  isValidEmail,
  isValidUsPhone,
  normalizeUsPhone,
  UsPhoneValidatorDirective,
} from '../../utils/validation.util';

export type Profile = UserProfile;

@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatToolbarModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatListModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    EmailValidatorDirective,
    UsPhoneValidatorDirective,
  ],
  template: `
    <div class="profile">
      <div class="profile-header-bar">
        <header class="page-header">
          <div class="header-icon">
            <mat-icon>person</mat-icon>
          </div>
          <div class="header-text">
            <h1>Profile</h1>
            <p class="subtitle">
              View your account details and update your verified phone number or email address
            </p>
          </div>
        </header>
        <button mat-stroked-button type="button" class="btn-logout" (click)="logout()">
          <mat-icon>logout</mat-icon>
          Log out
        </button>
      </div>

      @if (profile(); as p) {
        <mat-card appearance="outlined" class="profile-card">
          <div class="profile-card-header">
            <div class="user-avatar-large">
              <mat-icon>person</mat-icon>
            </div>
            <div class="user-meta">
              <h2>{{ p.firstName }} {{ p.lastName }}</h2>
              <span class="user-status-pill">Active Session</span>
            </div>
          </div>

          <mat-card-content class="profile-content">
            <div class="info-row">
              <div class="info-icon">
                <mat-icon>phone</mat-icon>
              </div>
              <div class="info-body">
                <div class="info-label-group">
                  <span class="info-label">Phone Number</span>
                  <span class="verified-tag"><mat-icon>verified</mat-icon> Verified</span>
                </div>
                <span class="info-value">{{ p.phone }}</span>
              </div>
              @if (editingContact() !== 'phone') {
                <button
                  mat-stroked-button
                  class="btn-edit-contact btn-edit-phone"
                  (click)="startContactChange('phone')"
                >
                  <mat-icon>edit</mat-icon>
                  Change
                </button>
              }
            </div>

            <div class="divider"></div>

            <div class="info-row">
              <div class="info-icon">
                <mat-icon>mail</mat-icon>
              </div>
              <div class="info-body">
                <div class="info-label-group">
                  <span class="info-label">Email Address</span>
                  <span class="verified-tag"><mat-icon>verified</mat-icon> Verified</span>
                </div>
                <span class="info-value">{{ p.email }}</span>
              </div>
              @if (editingContact() !== 'email') {
                <button
                  mat-stroked-button
                  class="btn-edit-contact btn-edit-email"
                  (click)="startContactChange('email')"
                >
                  <mat-icon>edit</mat-icon>
                  Change
                </button>
              }
            </div>
          </mat-card-content>
        </mat-card>

        @if (editingContact(); as target) {
          <mat-card appearance="outlined" class="link-card">
            <mat-card-header class="link-header">
              <div class="link-icon-wrap">
                <mat-icon>
                  {{
                    editStep() === 'input'
                      ? target === 'email'
                        ? 'mail'
                        : 'phone'
                      : target === 'email'
                        ? 'mark_email_read'
                        : 'sms'
                  }}
                </mat-icon>
              </div>
              <div>
                <mat-card-title>
                  <h2>
                    @if (editStep() === 'input') {
                      {{ target === 'email' ? 'Change Email Address' : 'Change Phone Number' }}
                    } @else {
                      {{ target === 'email' ? 'Verify New Email' : 'Verify New Phone Number' }}
                    }
                  </h2>
                </mat-card-title>
                <mat-card-subtitle class="subtitle">
                  @if (editStep() === 'input') {
                    {{
                      target === 'email'
                        ? 'We will send a 6-digit verification code to confirm your new email address.'
                        : 'We will send a 6-digit SMS code to confirm your new phone number.'
                    }}
                  } @else {
                    {{
                      target === 'email'
                        ? 'Enter the 6-digit code sent to ' + newEmail
                        : 'Enter the 6-digit SMS code sent to ' + newPhone
                    }}
                  }
                </mat-card-subtitle>
              </div>
            </mat-card-header>

            <mat-card-content class="link-body">
              @if (editStep() === 'input') {
                <form (ngSubmit)="sendContactOtp()" class="link-form">
                  @if (target === 'email') {
                    <mat-form-field appearance="outline" class="form-field-full">
                      <mat-label>New email address</mat-label>
                      <mat-icon matPrefix>mail</mat-icon>
                      <input
                        matInput
                        type="email"
                        [(ngModel)]="newEmail"
                        #newEmailModel="ngModel"
                        name="newEmail"
                        placeholder="new-email@example.com"
                        autocomplete="email"
                        required
                        appEmail
                      />
                      @if (newEmailModel.hasError('required')) {
                        <mat-error>Email address is required</mat-error>
                      } @else if (newEmailModel.hasError('emailFormat')) {
                        <mat-error
                          >Enter a valid email address (e.g. you&#64;example.com)</mat-error
                        >
                      }
                    </mat-form-field>
                  } @else {
                    <mat-form-field appearance="outline" class="form-field-full">
                      <mat-label>New phone number</mat-label>
                      <mat-icon matPrefix>phone</mat-icon>
                      <input
                        matInput
                        type="tel"
                        [(ngModel)]="newPhone"
                        #newPhoneModel="ngModel"
                        name="newPhone"
                        placeholder="+15559876543"
                        autocomplete="tel"
                        inputmode="tel"
                        required
                        appUsPhone
                      />
                      <mat-hint>US phone number (+1)</mat-hint>
                      @if (newPhoneModel.hasError('required')) {
                        <mat-error>Phone number is required</mat-error>
                      } @else if (newPhoneModel.hasError('usPhone')) {
                        <mat-error
                          >Enter a valid US (+1) phone number (e.g. +15559876543)</mat-error
                        >
                      }
                    </mat-form-field>
                  }

                  <div class="link-actions">
                    <button
                      mat-flat-button
                      class="btn-primary"
                      type="submit"
                      [disabled]="
                        editLoading() || (target === 'email' ? !isNewEmailValid : !isNewPhoneValid)
                      "
                    >
                      <mat-icon>send</mat-icon>
                      {{ editLoading() ? 'Sending…' : 'Send verification code' }}
                    </button>
                    <button
                      mat-button
                      type="button"
                      class="btn-cancel"
                      (click)="cancelContactChange()"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              } @else {
                <form (ngSubmit)="verifyContactOtp()" class="link-form">
                  <mat-form-field appearance="outline" class="form-field-full">
                    <mat-label>6-digit verification code</mat-label>
                    <mat-icon matPrefix>lock</mat-icon>
                    <input
                      matInput
                      type="text"
                      class="otp-input"
                      [(ngModel)]="contactOtpCode"
                      name="contactOtpCode"
                      placeholder="123456"
                      maxlength="6"
                      autocomplete="one-time-code"
                      inputmode="numeric"
                      required
                    />
                  </mat-form-field>

                  <div class="link-actions">
                    <button
                      mat-flat-button
                      class="btn-primary"
                      type="submit"
                      [disabled]="editLoading() || !contactOtpCode.trim()"
                    >
                      <mat-icon>check_circle</mat-icon>
                      {{ editLoading() ? 'Verifying…' : 'Verify & save' }}
                    </button>
                    <button mat-button type="button" (click)="backToContactInput()">Back</button>
                    <button
                      mat-button
                      type="button"
                      class="btn-cancel"
                      (click)="cancelContactChange()"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              }

              @if (editError(); as cErr) {
                <div class="error-banner">
                  <mat-icon>error_outline</mat-icon>
                  <span>{{ cErr }}</span>
                </div>
              }
            </mat-card-content>
          </mat-card>
        }

        @if (successMessage(); as msg) {
          <div class="success-banner">
            <mat-icon>check_circle</mat-icon>
            <span>{{ msg }}</span>
          </div>
        }

        <mat-card appearance="outlined" class="passkey-card">
          <div class="passkey-header">
            <div class="passkey-icon-wrap">
              <mat-icon>fingerprint</mat-icon>
            </div>
            <div class="passkey-title-wrap">
              <div class="passkey-title-row">
                <h2>Passkey</h2>
                @if (p.hasPasskey) {
                  <span class="passkey-badge passkey-badge-active">
                    <mat-icon>verified</mat-icon>
                    Enabled
                  </span>
                } @else {
                  <span class="passkey-badge passkey-badge-missing">Not set up</span>
                }
              </div>
              <p class="subtitle">
                Sign in quickly and securely with your device biometrics, PIN, or security key
              </p>
            </div>
          </div>

          <mat-card-content class="passkey-body">
            @if (p.hasPasskey) {
              <div class="passkey-row">
                <div class="passkey-meta">
                  <span class="passkey-status-label">Registered passkey</span>
                  <span class="passkey-status-detail">
                    @if (p.passkeyCreatedAt) {
                      Added on {{ p.passkeyCreatedAt | date: 'mediumDate' }}
                    } @else {
                      Active for passwordless sign-in
                    }
                  </span>
                </div>
                <button
                  mat-stroked-button
                  type="button"
                  class="btn-delete-passkey"
                  (click)="confirmDeletePasskey()"
                  [disabled]="passkeyLoading()"
                >
                  <mat-icon>delete_outline</mat-icon>
                  {{ passkeyLoading() ? 'Deleting…' : 'Delete Passkey' }}
                </button>
              </div>
            } @else {
              <div class="passkey-row">
                <div class="passkey-meta">
                  <span class="passkey-status-label">No passkey registered</span>
                  <span class="passkey-status-detail">
                    Add a passkey so you can sign in without waiting for SMS codes.
                  </span>
                </div>
                <button
                  mat-flat-button
                  type="button"
                  class="btn-primary btn-add-passkey"
                  (click)="addPasskey()"
                  [disabled]="passkeyLoading()"
                >
                  <mat-icon>add</mat-icon>
                  {{ passkeyLoading() ? 'Adding…' : 'Add Passkey' }}
                </button>
              </div>
            }

            @if (passkeyError(); as pkErr) {
              <div class="error-banner">
                <mat-icon>error_outline</mat-icon>
                <span>{{ pkErr }}</span>
              </div>
            }
          </mat-card-content>
        </mat-card>

        <mat-card appearance="outlined" class="passkey-card push-card">
          <div class="passkey-header">
            <div class="passkey-icon-wrap">
              <mat-icon>notifications_active</mat-icon>
            </div>
            <div class="passkey-title-wrap">
              <div class="passkey-title-row">
                <h2>Push Notifications</h2>
                @if (!pushService.isSupported()) {
                  <span class="passkey-badge passkey-badge-missing">Unsupported</span>
                } @else if (pushService.isSubscribed()) {
                  <span class="passkey-badge passkey-badge-active">
                    <mat-icon>verified</mat-icon>
                    Enabled
                  </span>
                } @else if (pushService.permission() === 'denied') {
                  <span class="passkey-badge passkey-badge-missing">Blocked</span>
                } @else {
                  <span class="passkey-badge passkey-badge-missing">Off</span>
                }
              </div>
              <p class="subtitle">
                Get real-time alerts when bank balances and transactions sync across your devices
              </p>
            </div>
          </div>

          <mat-card-content class="passkey-body">
            @if (pushService.serverConfigured() === false) {
              <div class="error-banner push-config-banner" role="alert">
                <mat-icon>error_outline</mat-icon>
                <span>
                  Push notifications are disabled on the server: VAPID keys are not configured, so
                  no alerts can be delivered. An operator must set VAPID_PUBLIC_KEY and
                  VAPID_PRIVATE_KEY (see docs/runbooks/web-push-notifications.md).
                </span>
              </div>
            }
            @if (!pushService.isSupported()) {
              <div class="passkey-row">
                <div class="passkey-meta">
                  <span class="passkey-status-label">Not supported in this browser</span>
                  <span class="passkey-status-detail">
                    Install the PWA on a Push API-compatible browser to enable device notifications.
                  </span>
                </div>
              </div>
            } @else if (pushService.isSubscribed()) {
              <div class="passkey-row">
                <div class="passkey-meta">
                  <span class="passkey-status-label">Notifications active on this device</span>
                  <span class="passkey-status-detail">
                    {{ pushService.subscriptionCount() }}
                    {{ pushService.subscriptionCount() === 1 ? 'device' : 'devices' }} subscribed
                  </span>
                </div>
                <div class="push-actions">
                  <button
                    mat-stroked-button
                    type="button"
                    class="btn-test-push"
                    (click)="sendTestPush()"
                    [disabled]="pushService.loading()"
                  >
                    <mat-icon>send</mat-icon>
                    Send Test
                  </button>
                  <button
                    mat-stroked-button
                    type="button"
                    class="btn-delete-passkey btn-disable-push"
                    (click)="disablePushNotifications()"
                    [disabled]="pushService.loading()"
                  >
                    <mat-icon>notifications_off</mat-icon>
                    {{ pushService.loading() ? 'Updating…' : 'Disable' }}
                  </button>
                </div>
              </div>
            } @else {
              <div class="passkey-row">
                <div class="passkey-meta">
                  <span class="passkey-status-label">
                    {{
                      pushService.permission() === 'denied'
                        ? 'Notifications blocked in browser'
                        : 'Notifications turned off'
                    }}
                  </span>
                  <span class="passkey-status-detail">
                    @if (pushService.permission() === 'denied') {
                      Allow notifications for this site in your browser settings, then try again.
                    } @else {
                      Subscribe this device using native Web Push to receive sync alerts.
                    }
                  </span>
                </div>
                <button
                  mat-flat-button
                  type="button"
                  class="btn-primary btn-enable-push"
                  (click)="enablePushNotifications()"
                  [disabled]="pushService.loading() || pushService.serverConfigured() === false"
                >
                  <mat-icon>notifications_active</mat-icon>
                  {{ pushService.loading() ? 'Enabling…' : 'Enable Notifications' }}
                </button>
              </div>
            }

            @if (pushService.error(); as pushErr) {
              <div class="error-banner">
                <mat-icon>error_outline</mat-icon>
                <span>{{ pushErr }}</span>
              </div>
            }
          </mat-card-content>
        </mat-card>
      } @else if (error()) {
        <div class="error-banner">
          <mat-icon>error_outline</mat-icon>
          <span>{{ error() }}</span>
        </div>
      } @else {
        <div class="loading-wrap">
          <mat-progress-bar mode="indeterminate"></mat-progress-bar>
          <p class="loading">Loading profile…</p>
        </div>
      }
    </div>
  `,
  styles: [
    `
      .top-toolbar {
        background: var(--toolbar-bg);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border-bottom: 1px solid var(--toolbar-border);
        position: sticky;
        top: 0;
        z-index: 100;
        height: 64px;
      }
      .toolbar-inner {
        display: flex;
        justify-content: space-between;
        align-items: center;
        width: 100%;
        max-width: 680px;
        margin: 0 auto;
        padding: 0 1rem;
      }
      .back-link {
        font-weight: 500;
        color: var(--text-secondary) !important;
        display: flex;
        align-items: center;
        gap: 0.35rem;
      }
      .header-actions {
        display: flex;
        align-items: center;
        gap: 0.75rem;
      }
      .nav-link {
        color: var(--text-secondary) !important;
        font-weight: 500;
      }
      .btn-logout {
        border-color: var(--btn-outline-border) !important;
        color: var(--text-secondary) !important;
        font-size: 0.875rem;
      }
      .btn-logout:hover {
        background: var(--surface-muted) !important;
        color: var(--text-main) !important;
      }
      .profile {
        padding: 2.5rem 1.25rem 4rem;
        max-width: 680px;
        margin: 0 auto;
      }
      .profile-header-bar {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
      }
      .page-header {
        display: flex;
        align-items: flex-start;
        gap: 1.25rem;
        margin-bottom: 2rem;
      }
      .header-icon {
        width: 52px;
        height: 52px;
        border-radius: 16px;
        background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
        color: #ffffff;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25);
        flex-shrink: 0;
      }
      .header-icon mat-icon {
        font-size: 28px;
        width: 28px;
        height: 28px;
      }
      .header-text h1 {
        margin: 0 0 0.35rem;
        font-size: 1.85rem;
        font-weight: 700;
        letter-spacing: -0.025em;
        color: var(--text-main);
      }
      .subtitle {
        color: var(--text-muted);
        margin: 0;
        font-size: 0.95rem;
        line-height: 1.5;
      }
      .profile-card {
        background: var(--card-bg) !important;
        border: 1px solid var(--card-border-subtle) !important;
        border-radius: 18px !important;
        box-shadow: var(--card-shadow-elevated) !important;
        overflow: hidden;
        margin-bottom: 1.5rem;
      }
      .profile-card-header {
        display: flex;
        align-items: center;
        gap: 1rem;
        padding: 1.5rem;
        background: var(--card-header-bg);
        border-bottom: 1px solid var(--border-subtle);
      }
      .user-avatar-large {
        width: 48px;
        height: 48px;
        border-radius: 50%;
        background: var(--primary-soft-bg);
        color: var(--primary-accent);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .user-avatar-large mat-icon {
        font-size: 28px;
        width: 28px;
        height: 28px;
      }
      .user-meta h2 {
        margin: 0 0 0.25rem;
        font-size: 1.15rem;
        font-weight: 700;
        color: var(--text-main);
      }
      .user-status-pill {
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--success-color);
        background: var(--success-banner-bg);
        padding: 0.15rem 0.5rem;
        border-radius: 12px;
        border: 1px solid var(--success-banner-border);
      }
      .profile-content {
        padding: 1.5rem !important;
      }
      .info-row {
        display: flex;
        align-items: center;
        gap: 1rem;
      }
      .info-icon {
        width: 40px;
        height: 40px;
        border-radius: 10px;
        background: var(--surface-subtle);
        border: 1px solid var(--card-border);
        color: var(--text-secondary);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .info-icon mat-icon {
        font-size: 20px;
        width: 20px;
        height: 20px;
      }
      .info-body {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .info-label-group {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }
      .info-label {
        font-size: 0.8rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-muted);
      }
      .verified-tag {
        font-size: 0.75rem;
        color: var(--success-text);
        display: flex;
        align-items: center;
        gap: 0.15rem;
        font-weight: 600;
      }
      .verified-tag mat-icon {
        font-size: 14px;
        width: 14px;
        height: 14px;
      }
      .info-value {
        font-size: 1rem;
        font-weight: 600;
        color: var(--text-main);
      }
      .btn-edit-contact {
        border-color: var(--border-muted) !important;
        color: var(--primary-accent) !important;
        font-weight: 600;
        border-radius: 10px !important;
        font-size: 0.85rem;
      }
      .divider {
        height: 1px;
        background: var(--divider-color);
        margin: 1.25rem 0;
      }
      .link-card {
        background: var(--card-bg) !important;
        border: 1px solid var(--card-border-subtle) !important;
        border-radius: 18px !important;
        box-shadow: var(--card-shadow-elevated) !important;
        margin-bottom: 1.5rem;
        overflow: hidden;
      }
      .link-header {
        display: flex;
        gap: 1rem;
        align-items: center;
        padding: 1.25rem 1.5rem;
        background: var(--surface-subtle);
        border-bottom: 1px solid var(--border-subtle);
      }
      .link-icon-wrap {
        width: 44px;
        height: 44px;
        border-radius: 12px;
        background: var(--primary-soft-bg);
        color: var(--primary-accent);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .link-icon-wrap mat-icon {
        font-size: 24px;
        width: 24px;
        height: 24px;
      }
      .link-header h2 {
        margin: 0 0 0.15rem;
        font-size: 1.15rem;
        font-weight: 700;
        color: var(--text-main);
      }
      .link-body {
        padding: 1.5rem !important;
      }
      .link-form {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }
      .form-field-full {
        width: 100%;
      }
      .otp-input {
        letter-spacing: 0.25em;
        font-weight: 600;
        font-size: 1.1rem;
      }
      .link-actions {
        display: flex;
        gap: 0.75rem;
        align-items: center;
        margin-top: 0.5rem;
      }
      .btn-primary {
        background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%) !important;
        color: #ffffff !important;
        font-weight: 600;
        padding: 0.65rem 1.25rem !important;
        border-radius: 10px !important;
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
      }
      .btn-cancel {
        color: var(--text-muted) !important;
      }
      .error-banner {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.85rem 1.15rem;
        border-radius: 12px;
        margin-top: 1rem;
        font-size: 0.9rem;
        background: var(--danger-banner-bg);
        border: 1px solid var(--danger-banner-border);
        color: var(--danger-strong);
      }
      .success-banner {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.85rem 1.15rem;
        border-radius: 12px;
        margin-top: 1rem;
        margin-bottom: 1.5rem;
        font-size: 0.9rem;
        background: var(--success-banner-bg);
        border: 1px solid var(--success-banner-border);
        color: var(--success-strong);
        font-weight: 500;
      }
      .passkey-card {
        background: var(--card-bg) !important;
        border: 1px solid var(--card-border-subtle) !important;
        border-radius: 18px !important;
        box-shadow: var(--card-shadow-elevated) !important;
        margin-bottom: 1.5rem;
        overflow: hidden;
      }
      .passkey-header {
        display: flex;
        gap: 1rem;
        align-items: center;
        padding: 1.25rem 1.5rem;
        background: var(--surface-subtle);
        border-bottom: 1px solid var(--border-subtle);
      }
      .passkey-icon-wrap {
        width: 44px;
        height: 44px;
        border-radius: 12px;
        background: var(--primary-soft-bg);
        color: var(--primary-accent);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .passkey-icon-wrap mat-icon {
        font-size: 24px;
        width: 24px;
        height: 24px;
      }
      .passkey-title-wrap {
        flex: 1;
      }
      .passkey-title-row {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        margin-bottom: 0.2rem;
      }
      .passkey-header h2 {
        margin: 0;
        font-size: 1.15rem;
        font-weight: 700;
        color: var(--text-main);
      }
      .passkey-badge {
        display: inline-flex;
        align-items: center;
        gap: 0.2rem;
        font-size: 0.75rem;
        font-weight: 600;
        padding: 0.15rem 0.55rem;
        border-radius: 9999px;
      }
      .passkey-badge mat-icon {
        font-size: 14px;
        width: 14px;
        height: 14px;
      }
      .passkey-badge-active {
        color: var(--success-strong);
        background: var(--success-banner-bg);
        border: 1px solid var(--success-banner-border);
      }
      .passkey-badge-missing {
        color: var(--warning-text);
        background: var(--warning-bg);
        border: 1px solid var(--warning-border);
      }
      .passkey-body {
        padding: 1.5rem !important;
      }
      .passkey-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 1rem;
        flex-wrap: wrap;
      }
      .passkey-meta {
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
        flex: 1;
        min-width: 200px;
      }
      .passkey-status-label {
        font-size: 0.95rem;
        font-weight: 600;
        color: var(--text-main);
      }
      .passkey-status-detail {
        font-size: 0.875rem;
        color: var(--text-muted);
      }
      .btn-delete-passkey {
        border-color: var(--danger-banner-border) !important;
        color: var(--danger-text) !important;
        font-weight: 600 !important;
        border-radius: 10px !important;
      }
      .btn-delete-passkey:hover:not([disabled]) {
        background: var(--danger-banner-bg) !important;
      }
      .push-actions {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        flex-wrap: wrap;
      }
      .btn-test-push {
        border-color: var(--border-muted) !important;
        color: var(--primary-accent) !important;
        font-weight: 600 !important;
        border-radius: 10px !important;
      }
      .loading-wrap {
        padding: 2rem 1rem;
        text-align: center;
      }
      .loading {
        color: var(--text-muted);
        margin-top: 0.75rem;
        font-size: 0.95rem;
      }
    `,
  ],
})
export class ProfileComponent implements OnInit, OnDestroy {
  profile = signal<Profile | null>(null);
  error = signal<string | null>(null);

  editingContact = signal<'email' | 'phone' | null>(null);
  editStep = signal<'input' | 'otp'>('input');
  editLoading = signal(false);
  editError = signal<string | null>(null);
  successMessage = signal<string | null>(null);
  passkeyLoading = signal(false);
  passkeyError = signal<string | null>(null);

  newEmail = '';
  newPhone = '';
  contactOtpCode = '';
  private otpAbortController: AbortController | null = null;

  constructor(
    private userService: UserService,
    private webauthn: WebAuthnService,
    private posthog: PostHogService,
    public pushService: PushNotificationService,
    private dialog: MatDialog
  ) {}

  ngOnDestroy() {
    this.abortOtpListener();
  }

  ngOnInit() {
    this.userService.getProfile().subscribe({
      next: (data) => {
        this.profile.set(data);
        void this.pushService.refreshStatus();
      },
      error: () => this.error.set('Failed to load profile'),
    });
  }

  // Open the form to change either email address or phone number
  startContactChange(target: 'email' | 'phone') {
    this.abortOtpListener();
    this.editingContact.set(target);
    this.editStep.set('input');
    this.newEmail = '';
    this.newPhone = '';
    this.contactOtpCode = '';
    this.editError.set(null);
    this.successMessage.set(null);
  }

  // Return to contact input step and cancel any pending WebOTP listener
  backToContactInput() {
    this.abortOtpListener();
    this.editStep.set('input');
  }

  // Cancel the active contact change flow
  cancelContactChange() {
    this.abortOtpListener();
    this.editingContact.set(null);
    this.editError.set(null);
  }

  get isNewEmailValid(): boolean {
    return isValidEmail(this.newEmail);
  }

  get isNewPhoneValid(): boolean {
    return isValidUsPhone(this.newPhone);
  }

  // Step 1: Request 6-digit OTP for the new email address or phone number and start WebOTP autofill
  sendContactOtp() {
    const target = this.editingContact();
    if (!target) {
      return;
    }

    let value: string;
    if (target === 'email') {
      const trimmedEmail = this.newEmail.trim();
      if (!trimmedEmail) {
        return;
      }
      if (!isValidEmail(trimmedEmail)) {
        this.editError.set('Please enter a valid email address');
        return;
      }
      value = trimmedEmail;
    } else {
      if (!this.newPhone.trim()) {
        return;
      }
      const normalizedPhone = normalizeUsPhone(this.newPhone);
      if (!normalizedPhone) {
        this.editError.set('Please enter a valid US (+1) phone number');
        return;
      }
      this.newPhone = normalizedPhone;
      value = normalizedPhone;
    }

    this.abortOtpListener();
    this.editLoading.set(true);
    this.editError.set(null);

    const request$ =
      target === 'email'
        ? this.userService.requestEmailChangeOtp(value)
        : this.userService.requestPhoneChangeOtp(value);

    request$.subscribe({
      next: () => {
        this.editStep.set('otp');
        this.editLoading.set(false);
        this.listenForContactOtp(target);
      },
      error: (err) => {
        const message = err?.error?.error || 'Failed to send verification code';
        this.editError.set(message);
        this.editLoading.set(false);
      },
    });
  }

  // Step 2: Verify OTP and update email address or phone number in DB
  verifyContactOtp() {
    const target = this.editingContact();
    if (!target || !this.contactOtpCode.trim()) {
      return;
    }

    this.abortOtpListener();
    const value = target === 'email' ? this.newEmail.trim() : this.newPhone.trim();
    this.editLoading.set(true);
    this.editError.set(null);

    const verify$ =
      target === 'email'
        ? this.userService.verifyEmailChangeOtp(value, this.contactOtpCode.trim())
        : this.userService.verifyPhoneChangeOtp(value, this.contactOtpCode.trim());

    verify$.subscribe({
      next: (res) => {
        this.posthog.capture('profile_contact_updated', { contact_type: target });
        this.profile.set(res.user);
        this.editingContact.set(null);
        this.editLoading.set(false);
        this.successMessage.set(
          target === 'email'
            ? 'Email address verified and updated.'
            : 'Phone number verified and updated.'
        );
      },
      error: (err) => {
        const message = err?.error?.error || 'Invalid verification code';
        this.editError.set(message);
        this.editLoading.set(false);
      },
    });
  }

  private listenForContactOtp(target: 'email' | 'phone'): void {
    this.abortOtpListener();
    if (typeof this.webauthn.receiveOtp !== 'function') {
      return;
    }
    const controller = new AbortController();
    this.otpAbortController = controller;
    const transport = target === 'phone' ? 'sms' : 'email';

    void this.webauthn.receiveOtp(transport, controller.signal).then((code) => {
      if (
        code &&
        !controller.signal.aborted &&
        this.editingContact() === target &&
        this.editStep() === 'otp' &&
        !this.editLoading()
      ) {
        this.contactOtpCode = code;
        this.verifyContactOtp();
      }
    });
  }

  private abortOtpListener(): void {
    if (this.otpAbortController) {
      this.otpAbortController.abort();
      this.otpAbortController = null;
    }
  }

  // Add a passkey via navigator.credentials.create() when the user does not have one
  async addPasskey() {
    this.passkeyLoading.set(true);
    this.passkeyError.set(null);
    this.successMessage.set(null);

    let optionsRes;
    try {
      optionsRes = await firstValueFrom(this.userService.getPasskeyRegisterOptions());
    } catch (err: unknown) {
      const httpErr = err as { error?: { error?: string } };
      this.passkeyError.set(
        httpErr?.error?.error || 'Something went wrong while starting passkey setup.'
      );
      this.passkeyLoading.set(false);
      return;
    }

    let credential;
    try {
      credential = await this.webauthn.createPasskey(optionsRes.options);
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Passkey creation was cancelled or is not supported on this device.';
      this.passkeyError.set(msg);
      this.passkeyLoading.set(false);
      return;
    }

    try {
      const res = await firstValueFrom(this.userService.verifyPasskeyRegister(credential));
      this.posthog.capture('passkey_added');
      this.profile.set(res.user);
      this.passkeyLoading.set(false);
      this.successMessage.set('Passkey added successfully.');
    } catch (err: unknown) {
      const httpErr = err as { error?: { error?: string } };
      this.passkeyError.set(
        httpErr?.error?.error || 'Something went wrong while saving your passkey.'
      );
      this.passkeyLoading.set(false);
    }
  }

  // Ask for confirmation before removing the user's passkey
  confirmDeletePasskey() {
    const current = this.profile();
    if (!current?.hasPasskey) {
      return;
    }

    const ref = this.dialog.open(ConfirmDeletePasskeyDialogComponent, {
      width: '400px',
      maxWidth: '92vw',
      data: { phone: current.phone },
    });
    ref.afterClosed().subscribe((confirmed) => {
      if (confirmed) {
        this.deletePasskey();
      }
    });
  }

  // Delete an existing passkey from the user's account
  deletePasskey() {
    this.passkeyLoading.set(true);
    this.passkeyError.set(null);
    this.successMessage.set(null);

    this.userService.deletePasskey().subscribe({
      next: (res) => {
        this.profile.set(res.user);
        this.passkeyLoading.set(false);
        this.successMessage.set(
          'Passkey deleted. You can sign in with SMS verification codes or add a new passkey anytime.'
        );
      },
      error: (err) => {
        const message = err?.error?.error || 'Failed to delete passkey';
        this.passkeyError.set(message);
        this.passkeyLoading.set(false);
      },
    });
  }

  // Enable native Web Push notifications on this device
  async enablePushNotifications() {
    this.successMessage.set(null);
    const ok = await this.pushService.subscribe();
    if (ok) {
      this.successMessage.set('Push notifications enabled for this device.');
    }
  }

  // Disable native Web Push notifications on this device
  async disablePushNotifications() {
    this.successMessage.set(null);
    const ok = await this.pushService.unsubscribe();
    if (ok) {
      this.successMessage.set('Push notifications disabled for this device.');
    }
  }

  // Dispatch a test Web Push notification via RabbitMQ
  async sendTestPush() {
    this.successMessage.set(null);
    const res = await this.pushService.sendTestNotification();
    if (res?.ok) {
      this.successMessage.set('Test push notification queued and dispatched.');
    }
  }

  // Log user out
  logout() {
    this.userService.logout().subscribe({
      next: () => window.location.assign('/login'),
    });
  }
}
