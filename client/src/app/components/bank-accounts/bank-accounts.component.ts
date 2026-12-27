import { Component, DestroyRef, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { ConfirmDisconnectDialogComponent } from './confirm-disconnect-dialog.component';
import {
  BankService,
  BankEnrollment,
  BankAccountItem,
  BankConfig,
} from '../../services/bank.service';
import { OfflineQueueService } from '../../services/offline-queue.service';
import { PostHogService } from '../../services/posthog.service';
import { getAccountIcon } from '../../utils/material-icons.util';
import { extractApiErrorMessage } from '../../utils/http-error.util';

@Component({
  selector: 'app-bank-accounts',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    MatToolbarModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatListModule,
    MatProgressBarModule,
    MatDialogModule,
  ],
  template: `
    <div class="bank-accounts">
      <div class="breadcrumb-row">
        <a mat-button routerLink="/dashboard" class="back-link">
          <mat-icon>arrow_back</mat-icon>
          Back to Home
        </a>
      </div>
      <header class="page-header">
        <div class="header-icon">
          <mat-icon>account_balance</mat-icon>
        </div>
        <div class="header-text">
          <h1>Bank Accounts</h1>
          <p class="subtitle">
            Connect and manage your bank or credit card to automatically sync transactions and
            balances
          </p>
        </div>
      </header>

      @if (loadingConfig()) {
        <div class="config-loading" role="status" aria-live="polite">
          <mat-progress-bar mode="indeterminate"></mat-progress-bar>
          <span class="config-loading-text">Loading bank connection options…</span>
        </div>
      } @else if (configError()) {
        <mat-card appearance="outlined" class="bank-config-error" role="alert">
          <mat-card-content class="config-error-content">
            <div class="config-error-icon" aria-hidden="true">
              <mat-icon>cloud_off</mat-icon>
            </div>
            <div class="config-error-body">
              <strong>Bank connections are temporarily unavailable</strong>
              <p>{{ configError() }}</p>
              <button
                mat-stroked-button
                type="button"
                class="btn-retry-config"
                (click)="loadConfig()"
                [disabled]="loadingConfig()"
              >
                <mat-icon>refresh</mat-icon>
                Try again
              </button>
            </div>
          </mat-card-content>
        </mat-card>
      } @else {
        @if (config(); as cfg) {
          @if (!cfg.plaidConfigured) {
            <mat-card appearance="outlined" class="alert-card">
              <mat-card-content class="alert-content">
                <mat-icon class="alert-icon">warning_amber</mat-icon>
                <div>
                  <strong>Plaid Integration Not Configured</strong>
                  <p>
                    Add <code>PLAID_CLIENT_ID</code> and <code>PLAID_SECRET</code> to your server
                    environment to link live institutions.
                  </p>
                </div>
              </mat-card-content>
            </mat-card>
          } @else {
            <div class="action-banner">
              <button
                mat-flat-button
                class="btn-connect"
                (click)="connectBank()"
                [disabled]="connecting()"
              >
                <mat-icon>{{ connecting() ? 'sync' : 'add_link' }}</mat-icon>
                {{ connecting() ? 'Connecting…' : 'Connect bank or credit card' }}
              </button>
            </div>
          }
        }
      }

      @if (error(); as err) {
        <div class="error-banner">
          <mat-icon>error_outline</mat-icon>
          <span>{{ err }}</span>
        </div>
      }

      <section class="enrollments">
        <div class="section-title-row">
          <h2>Connected Institutions</h2>
          @if (!loadingEnrollments() && !loadError()) {
            <span class="count-badge">{{ enrollments().length }} linked</span>
          }
        </div>

        @if (loadingEnrollments()) {
          <mat-card
            appearance="outlined"
            class="loading-state-card"
            role="status"
            aria-live="polite"
          >
            <mat-progress-bar mode="indeterminate"></mat-progress-bar>
            <div class="loading-state-body">
              <p class="loading-state-title">Loading connected institutions…</p>
              <p class="loading-state-sub">Checking your linked bank accounts and balances.</p>
            </div>
          </mat-card>
        } @else if (loadError()) {
          <mat-card appearance="outlined" class="load-error-card" role="alert">
            <div class="load-error-icon">
              <mat-icon>cloud_off</mat-icon>
            </div>
            <h3>Couldn't load connected institutions</h3>
            <p class="load-error-message">{{ loadError() }}</p>
            <button mat-flat-button type="button" class="btn-retry" (click)="loadEnrollments()">
              <mat-icon>refresh</mat-icon>
              Try again
            </button>
          </mat-card>
        } @else if (enrollments().length === 0) {
          <mat-card appearance="outlined" class="empty-state-card">
            <div class="empty-icon-wrap">
              <mat-icon>account_balance</mat-icon>
            </div>
            <h3>No accounts connected yet</h3>
            <p class="empty">
              Connect your bank or credit card to automatically import balances, monitor cash flow,
              and track net worth.
            </p>
            @if (config()?.plaidConfigured) {
              <button
                mat-flat-button
                class="btn-connect"
                (click)="connectBank()"
                [disabled]="connecting()"
              >
                <mat-icon>{{ connecting() ? 'sync' : 'add_link' }}</mat-icon>
                {{ connecting() ? 'Connecting…' : 'Connect bank or credit card' }}
              </button>
            }
          </mat-card>
        } @else {
          <div class="enrollment-list">
            @for (e of enrollments(); track e.enrollmentId) {
              <mat-card appearance="outlined" class="enrollment-card">
                <div class="enrollment-header">
                  <div class="institution-info">
                    <div class="institution-avatar">
                      <mat-icon>account_balance</mat-icon>
                    </div>
                    <div>
                      <h3 class="institution">
                        {{ e.institutionName || 'Bank Account' }}
                      </h3>
                      <span class="enrollment-sub">Sync active</span>
                    </div>
                  </div>
                  <button
                    mat-stroked-button
                    class="btn-disconnect"
                    (click)="confirmDisconnect(e)"
                    [disabled]="disconnecting() === e.enrollmentId"
                  >
                    <mat-icon>link_off</mat-icon>
                    {{ disconnecting() === e.enrollmentId ? 'Disconnecting…' : 'Disconnect' }}
                  </button>
                </div>

                <div class="enrollment-body">
                  @if (loadingAccounts().has(e.enrollmentId)) {
                    <div class="loading-wrap">
                      <mat-progress-bar mode="indeterminate"></mat-progress-bar>
                      <p class="loading">Loading accounts…</p>
                    </div>
                  } @else if (accountErrors()[e.enrollmentId]) {
                    <div class="accounts-error" role="alert">
                      <mat-icon>error_outline</mat-icon>
                      <span class="accounts-error-text">{{ accountErrors()[e.enrollmentId] }}</span>
                      <button
                        mat-button
                        type="button"
                        class="btn-retry-accounts"
                        (click)="loadAccounts(e.enrollmentId)"
                      >
                        Retry
                      </button>
                    </div>
                  } @else {
                    @if (accountsByEnrollment()[e.enrollmentId]; as accounts) {
                      <mat-list class="accounts">
                        @for (a of accounts; track a.id) {
                          <mat-list-item class="account">
                            <mat-icon matListItemIcon class="acct-icon">{{
                              getAccountIcon(a.type, a.subtype)
                            }}</mat-icon>
                            <span matListItemTitle class="name">{{ a.name }}</span>
                            <span matListItemLine class="meta">
                              <span class="chip-digits">···· {{ a.last_four }}</span>
                              <span class="chip-type">{{ a.type }}</span>
                            </span>
                          </mat-list-item>
                        }
                      </mat-list>
                    }
                  }
                </div>
              </mat-card>
            }
          </div>
        }
      </section>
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
        max-width: 760px;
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
      .bank-accounts {
        padding: 2.5rem 1.25rem 4rem;
        max-width: 760px;
        margin: 0 auto;
      }
      .breadcrumb-row {
        margin-bottom: 0.75rem;
      }
      .back-link {
        color: var(--mat-sys-on-surface-variant);
        min-height: 44px;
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
      .action-banner {
        margin-bottom: 2rem;
      }
      .btn-connect {
        background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%) !important;
        color: #ffffff !important;
        font-weight: 600;
        padding: 0.75rem 1.5rem !important;
        border-radius: 12px !important;
        box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25) !important;
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        transition:
          transform 0.15s ease,
          box-shadow 0.15s ease;
      }
      .btn-connect:hover:not([disabled]) {
        transform: translateY(-1px);
        box-shadow: 0 6px 16px rgba(37, 99, 235, 0.35) !important;
      }
      .config-loading {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin-bottom: 2rem;
      }
      .config-loading-text {
        color: var(--text-muted);
        font-size: 0.875rem;
      }
      .bank-config-error {
        background: var(--danger-banner-bg) !important;
        border: 1px solid var(--danger-banner-border) !important;
        border-radius: 14px !important;
        margin-bottom: 2rem;
      }
      .config-error-content {
        display: flex;
        align-items: flex-start;
        gap: 0.85rem;
        color: var(--danger-strong);
        font-size: 0.9rem;
      }
      .config-error-icon {
        width: 36px;
        height: 36px;
        border-radius: 10px;
        background: var(--danger-bg);
        color: var(--danger-text);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .config-error-icon mat-icon {
        font-size: 20px;
        width: 20px;
        height: 20px;
      }
      .config-error-body p {
        margin: 0.25rem 0 0.75rem;
        color: var(--text-body);
        line-height: 1.45;
      }
      .btn-retry-config {
        border-color: var(--danger-banner-border) !important;
        color: var(--danger-strong) !important;
        font-weight: 600;
      }
      .alert-card {
        background: var(--alert-bg) !important;
        border: 1px solid var(--alert-border) !important;
        border-radius: 14px !important;
        margin-bottom: 2rem;
      }
      .alert-content {
        display: flex;
        gap: 0.85rem;
        align-items: flex-start;
        color: var(--alert-text);
        font-size: 0.9rem;
      }
      .alert-content p {
        margin: 0.25rem 0 0;
      }
      .alert-icon {
        color: var(--warning-icon);
      }
      .error-banner {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.85rem 1.15rem;
        border-radius: 12px;
        margin-bottom: 1.5rem;
        font-size: 0.9rem;
        background: var(--danger-banner-bg);
        border: 1px solid var(--danger-banner-border);
        color: var(--danger-strong);
      }
      .section-title-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 1.25rem;
      }
      .section-title-row h2 {
        font-size: 1.2rem;
        font-weight: 700;
        color: var(--text-main);
        margin: 0;
        letter-spacing: -0.01em;
      }
      .count-badge {
        font-size: 0.8rem;
        font-weight: 600;
        padding: 0.25rem 0.65rem;
        background: var(--badge-neutral-bg);
        color: var(--text-secondary);
        border-radius: 20px;
      }
      .loading-state-card {
        background: var(--card-bg) !important;
        border-radius: 16px !important;
        border: 1px solid var(--card-border-subtle) !important;
        overflow: hidden;
        box-shadow: var(--card-shadow-elevated) !important;
      }
      .loading-state-body {
        padding: 1.75rem 1.5rem;
        text-align: center;
      }
      .loading-state-title {
        margin: 0 0 0.35rem;
        font-weight: 600;
        color: var(--text-strong);
      }
      .loading-state-sub {
        margin: 0;
        color: var(--text-muted);
        font-size: 0.9rem;
      }
      .load-error-card {
        padding: 2.25rem 1.5rem;
        text-align: center;
        background: var(--card-bg) !important;
        border-radius: 16px !important;
        border: 1px solid var(--danger-banner-border) !important;
        box-shadow: var(--card-shadow-elevated) !important;
      }
      .load-error-icon {
        width: 52px;
        height: 52px;
        border-radius: 50%;
        margin: 0 auto 1rem;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--danger-bg);
        color: var(--danger-text);
      }
      .load-error-card h3 {
        margin: 0 0 0.5rem;
        font-size: 1.05rem;
        font-weight: 600;
        color: var(--text-strong);
      }
      .load-error-message {
        margin: 0 auto 1.25rem;
        max-width: 420px;
        color: var(--text-muted);
        font-size: 0.925rem;
        line-height: 1.5;
      }
      .btn-retry {
        align-self: center;
        min-height: 40px;
        padding: 0 1.5rem;
        border-radius: 10px !important;
        font-weight: 600;
      }
      .empty-state-card {
        padding: 3rem 2rem;
        text-align: center;
        background: var(--card-bg) !important;
        border-radius: 16px !important;
        border: 1px dashed var(--border-muted) !important;
      }
      .empty-icon-wrap {
        width: 60px;
        height: 60px;
        border-radius: 50%;
        background: var(--surface-muted);
        color: var(--text-subtle);
        display: flex;
        align-items: center;
        justify-content: center;
        margin: 0 auto 1.25rem;
      }
      .empty-icon-wrap mat-icon {
        font-size: 32px;
        width: 32px;
        height: 32px;
      }
      .empty-state-card h3 {
        margin: 0 0 0.5rem;
        font-size: 1.1rem;
        font-weight: 600;
        color: var(--text-strong);
      }
      .empty-state-card .empty {
        color: var(--text-muted);
        margin: 0 auto;
        max-width: 420px;
        font-size: 0.925rem;
        line-height: 1.5;
      }
      .enrollment-list {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
      }
      .enrollment-card {
        background: var(--card-bg) !important;
        border: 1px solid var(--card-border-subtle) !important;
        border-radius: 18px !important;
        overflow: hidden;
        box-shadow: var(--card-shadow-elevated) !important;
        transition:
          transform 0.15s ease,
          box-shadow 0.15s ease;
      }
      .enrollment-card:hover {
        box-shadow: var(--card-shadow-hover) !important;
      }
      .enrollment-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 1.25rem 1.5rem;
        background: var(--card-header-bg);
        border-bottom: 1px solid var(--border-subtle);
      }
      .institution-info {
        display: flex;
        align-items: center;
        gap: 1rem;
      }
      .institution-avatar {
        width: 44px;
        height: 44px;
        border-radius: 12px;
        background: var(--primary-soft-bg);
        color: var(--primary-accent);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .institution-avatar mat-icon {
        font-size: 24px;
        width: 24px;
        height: 24px;
      }
      .institution {
        margin: 0 0 0.15rem;
        font-size: 1.1rem;
        font-weight: 700;
        color: var(--text-main);
      }
      .enrollment-sub {
        font-size: 0.8rem;
        color: var(--success-color);
        font-weight: 500;
        display: flex;
        align-items: center;
        gap: 0.25rem;
      }
      .enrollment-sub::before {
        content: '';
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--success-color);
      }
      .btn-disconnect {
        border-color: var(--danger-outline-border) !important;
        color: var(--danger-text) !important;
        font-size: 0.85rem;
        border-radius: 8px !important;
      }
      .btn-disconnect:hover {
        background: var(--danger-banner-bg) !important;
        border-color: var(--danger-banner-border) !important;
      }
      .enrollment-body {
        padding: 0.5rem 1rem 1rem;
      }
      .accounts {
        padding: 0;
      }
      .account {
        border-radius: 10px;
        margin-bottom: 0.25rem;
      }
      .acct-icon {
        color: var(--text-subtle);
      }
      .name {
        font-weight: 600;
        color: var(--text-strong);
        font-size: 0.95rem;
      }
      .meta {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin-top: 0.25rem;
      }
      .chip-digits {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 0.8rem;
        background: var(--surface-muted);
        padding: 0.15rem 0.5rem;
        border-radius: 6px;
        color: var(--text-secondary);
      }
      .chip-type {
        font-size: 0.8rem;
        text-transform: capitalize;
        color: var(--text-muted);
      }
      .loading-wrap {
        padding: 1.5rem 1rem;
        text-align: center;
      }
      .loading {
        color: var(--text-muted);
        font-size: 0.9rem;
        margin: 0.75rem 0 0;
      }
      .accounts-error {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin: 0.5rem 0 0.25rem;
        padding: 0.6rem 0.75rem;
        border-radius: 10px;
        background: var(--danger-banner-bg);
        border: 1px solid var(--danger-banner-border);
        color: var(--danger-strong);
        font-size: 0.875rem;
      }
      .accounts-error mat-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
        flex-shrink: 0;
      }
      .accounts-error-text {
        min-width: 0;
      }
      .btn-retry-accounts {
        margin-left: auto;
        color: var(--danger-strong) !important;
        font-weight: 600;
        flex-shrink: 0;
      }
    `,
  ],
})
export class BankAccountsComponent implements OnInit {
  config = signal<BankConfig | null>(null);
  loadingConfig = signal(true);
  configError = signal<string | null>(null);
  enrollments = signal<BankEnrollment[]>([]);
  accountsByEnrollment = signal<Record<string, BankAccountItem[]>>({});
  loadingAccounts = signal<Set<string>>(new Set());
  loadingEnrollments = signal(true);
  loadError = signal<string | null>(null);
  accountErrors = signal<Record<string, string>>({});
  connecting = signal(false);
  disconnecting = signal<string | null>(null);
  error = signal<string | null>(null);

  constructor(
    private bank: BankService,
    private offlineQueue: OfflineQueueService,
    private posthog: PostHogService,
    private dialog: MatDialog,
    destroyRef: DestroyRef
  ) {
    this.offlineQueue.replayed$.pipe(takeUntilDestroyed(destroyRef)).subscribe((result) => {
      const hasEnrollmentChange = result.replayed.some((item) =>
        item.url.startsWith('/api/bank/enrollments/')
      );
      if (hasEnrollmentChange) {
        this.loadEnrollments();
      }
    });
  }

  ngOnInit() {
    // Step 1: Get Plaid public configuration
    this.loadConfig();

    // Step 2: Load connected bank institutions
    this.loadEnrollments();
  }

  // Load bank connection configuration with a friendly, retryable error state
  loadConfig() {
    this.loadingConfig.set(true);
    this.configError.set(null);
    this.config.set(null);
    this.bank.getConfig().subscribe({
      next: (c) => {
        this.config.set(c);
        this.loadingConfig.set(false);
      },
      error: () => {
        this.config.set(null);
        this.configError.set(
          "We couldn't load bank connection settings. Please check your connection and try again."
        );
        this.loadingConfig.set(false);
      },
    });
  }

  // Load user's connected bank list
  loadEnrollments() {
    this.loadingEnrollments.set(true);
    this.loadError.set(null);
    this.bank.listEnrollments().subscribe({
      next: (list) => {
        this.enrollments.set(list);
        this.loadingEnrollments.set(false);
        for (const enrollment of list) {
          this.loadAccounts(enrollment.enrollmentId);
        }
      },
      error: (err) => {
        const message = extractApiErrorMessage(
          err,
          'Could not load connected institutions. Please try again.'
        );
        this.loadError.set(message);
        this.loadingEnrollments.set(false);
      },
    });
  }

  // Update loading state for a bank enrollment
  setEnrollmentLoading(enrollmentId: string, isLoading: boolean) {
    const updatedSet = new Set(this.loadingAccounts());
    if (isLoading) {
      updatedSet.add(enrollmentId);
    } else {
      updatedSet.delete(enrollmentId);
    }
    this.loadingAccounts.set(updatedSet);
  }

  // Clear or set a per-enrollment account loading error
  setAccountError(enrollmentId: string, message: string | null) {
    const updated = { ...this.accountErrors() };
    if (message) {
      updated[enrollmentId] = message;
    } else {
      delete updated[enrollmentId];
    }
    this.accountErrors.set(updated);
  }

  // Load individual accounts for a connected bank
  loadAccounts(enrollmentId: string) {
    this.setAccountError(enrollmentId, null);
    this.setEnrollmentLoading(enrollmentId, true);

    this.bank.getAccounts(enrollmentId).subscribe({
      next: (accounts) => {
        const updatedMap = { ...this.accountsByEnrollment() };
        updatedMap[enrollmentId] = accounts;
        this.accountsByEnrollment.set(updatedMap);
        this.setEnrollmentLoading(enrollmentId, false);
      },
      error: (err) => {
        const message = extractApiErrorMessage(err, 'Could not load accounts. Please try again.');
        this.setAccountError(enrollmentId, message);
        this.setEnrollmentLoading(enrollmentId, false);
      },
    });
  }

  // Open Plaid Link UI popup (Select institution, login, consent)
  connectBank() {
    const cfg = this.config();
    if (!cfg || !cfg.plaidConfigured) {
      return;
    }

    this.connecting.set(true);
    this.error.set(null);

    // Step 1: Request a link_token from the API server (POST /api/bank/link-token)
    this.bank.createLinkToken().subscribe({
      next: (res) => {
        // Step 2: Open Plaid Link modal with the link_token
        this.bank.openConnect({
          linkToken: res.link_token,
          onSuccess: (publicToken, metadata) => {
            const institutionId = metadata?.institution?.institution_id;
            const institutionName = metadata?.institution?.name;

            // Step 3: Exchange public_token on API Server (POST /api/bank/exchange-token),
            // store encrypted access_token in Secrets Vault, and run Sync Worker
            this.bank.exchangeToken(publicToken, institutionId, institutionName).subscribe({
              next: () => {
                this.posthog.capture('bank_account_linked');
                this.loadEnrollments();
                this.connecting.set(false);
              },
              error: (err) => {
                const message = extractApiErrorMessage(err, 'Failed to save account');
                this.error.set(message);
                this.connecting.set(false);
              },
            });
          },
          onExit: () => {
            this.connecting.set(false);
          },
        });
      },
      error: (err) => {
        const message = extractApiErrorMessage(err, 'Failed to initialize Plaid Link');
        this.error.set(message);
        this.connecting.set(false);
      },
    });
  }

  // Disconnect bank (calls Disconnect Handler -> Plaid POST /item/remove + DB cascade delete)
  confirmDisconnect(enrollment: BankEnrollment) {
    const ref = this.dialog.open(ConfirmDisconnectDialogComponent, {
      width: '400px',
      maxWidth: '92vw',
      data: { institutionName: enrollment.institutionName || 'this institution' },
    });
    ref.afterClosed().subscribe((confirmed) => {
      if (confirmed) {
        this.disconnect(enrollment.enrollmentId);
      }
    });
  }

  disconnect(enrollmentId: string) {
    this.disconnecting.set(enrollmentId);

    this.bank.deleteEnrollment(enrollmentId).subscribe({
      next: (res) => {
        this.posthog.capture('bank_account_disconnected', {
          queued: Boolean((res as unknown as { queued?: boolean })?.queued),
        });
        if ((res as unknown as { queued?: boolean })?.queued) {
          this.enrollments.set(this.enrollments().filter((e) => e.enrollmentId !== enrollmentId));
        } else {
          this.loadEnrollments();
        }
        this.disconnecting.set(null);
      },
      error: (err) => {
        const message = extractApiErrorMessage(err, 'Failed to disconnect account');
        this.error.set(message);
        this.disconnecting.set(null);
      },
    });
  }

  readonly getAccountIcon = getAccountIcon;

  // Log user out
  logout() {
    this.bank.logout().subscribe({
      next: () => {
        window.location.assign('/login');
      },
    });
  }
}
