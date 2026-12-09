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
        <div class="header-text">
          <h1>Bank Accounts</h1>
          <p class="subtitle">
            Connect and manage your bank or credit card to automatically sync transactions and
            balances.
          </p>
        </div>
        @if (config(); as cfg) {
          @if (cfg.plaidConfigured) {
            <button
              mat-flat-button
              type="button"
              class="btn-connect"
              (click)="connectBank()"
              [disabled]="connecting()"
            >
              <mat-icon>{{ connecting() ? 'sync' : 'add_link' }}</mat-icon>
              {{ connecting() ? 'Connecting…' : 'Connect bank or credit card' }}
            </button>
          }
        }
      </header>

      @if (config(); as cfg) {
        @if (!cfg.plaidConfigured) {
          <div class="alert-panel" role="status">
            <mat-icon class="alert-icon" aria-hidden="true">warning_amber</mat-icon>
            <div>
              <strong>Plaid integration not configured</strong>
              <p>
                Add <code class="measured">PLAID_CLIENT_ID</code> and
                <code class="measured">PLAID_SECRET</code> to your server environment to link live
                institutions.
              </p>
            </div>
          </div>
        }
      }

      @if (error(); as err) {
        <div class="error-banner" role="alert">
          <mat-icon aria-hidden="true">error_outline</mat-icon>
          <span>{{ err }}</span>
        </div>
      }

      <section class="enrollments" aria-label="Connected institutions">
        <div class="section-title-row">
          <h2>Connected institutions</h2>
          <span class="status-pill status-pill--neutral measured"
            >{{ enrollments().length }} linked</span
          >
        </div>

        @if (enrollments().length === 0) {
          <div class="panels empty-state-panel">
            <div class="empty-state-inner">
              <mat-icon aria-hidden="true">account_balance</mat-icon>
              <h3>No accounts connected yet</h3>
              <p class="empty">
                Connect your bank or credit card to automatically import balances, monitor cash
                flow, and track net worth.
              </p>
              @if (config()?.plaidConfigured) {
                <button
                  mat-flat-button
                  type="button"
                  class="btn-connect"
                  (click)="connectBank()"
                  [disabled]="connecting()"
                >
                  <mat-icon>{{ connecting() ? 'sync' : 'add_link' }}</mat-icon>
                  {{ connecting() ? 'Connecting…' : 'Connect bank or credit card' }}
                </button>
              }
            </div>
          </div>
        } @else {
          <div class="panels enrollment-list">
            @for (e of enrollments(); track e.enrollmentId) {
              <div class="enrollment-block enrollment-card">
                <div class="enrollment-header">
                  <div class="institution-info">
                    <mat-icon class="inst-icon" aria-hidden="true">account_balance</mat-icon>
                    <div class="institution-title-group">
                      <h3 class="institution">
                        {{ e.institutionName || 'Bank Account' }}
                      </h3>
                      <span class="status-pill status-pill--income">Sync active</span>
                    </div>
                  </div>
                  <button
                    mat-stroked-button
                    type="button"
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
                  } @else {
                    @if (accountsByEnrollment()[e.enrollmentId]; as accounts) {
                      <div class="accounts-rows">
                        @for (a of accounts; track a.id) {
                          <div class="account-row">
                            <div class="account-row-left">
                              <mat-icon class="acct-icon" aria-hidden="true">{{
                                getAccountIcon(a.type, a.subtype)
                              }}</mat-icon>
                              <span class="name">{{ a.name }}</span>
                            </div>
                            <div class="account-row-meta">
                              <span class="chip-digits measured">{{ a.last_four }}</span>
                              <span class="chip-type">{{ a.type }}</span>
                            </div>
                          </div>
                        }
                      </div>
                    }
                  }
                </div>
              </div>
            }
          </div>
        }
      </section>
    </div>
  `,
  styles: [
    `
      .bank-accounts {
        padding: var(--space-lg) var(--space-md) var(--space-2xl);
        max-width: var(--container);
        width: 100%;
        min-width: 0;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: var(--space-lg);
      }
      @media (min-width: 641px) {
        .bank-accounts {
          padding: var(--space-xl) var(--gutter) var(--space-2xl);
        }
      }

      .breadcrumb-row {
        display: flex;
        align-items: center;
      }
      .back-link {
        color: var(--color-muted);
        padding-inline: var(--space-xs);
        min-height: 36px;
      }
      .back-link:hover {
        color: var(--color-ink);
      }

      .page-header {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: var(--space-md);
        flex-wrap: wrap;
      }
      .header-text h1 {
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
        max-width: 58ch;
      }
      .btn-connect {
        min-height: 36px;
        background: var(--color-accent);
        color: var(--color-accent-ink);
        font-weight: 500;
      }

      .alert-panel {
        display: flex;
        align-items: flex-start;
        gap: var(--space-sm);
        padding: var(--space-md) var(--space-lg);
        border-radius: var(--radius-card);
        background: var(--color-accent-soft);
        border: var(--rule-hair) solid var(--color-warning-border);
        color: var(--color-ink);
      }
      .alert-icon {
        color: var(--color-accent);
        flex-shrink: 0;
      }
      .alert-panel p {
        margin-top: var(--space-3xs);
        font-size: var(--text-sm);
        color: var(--color-ink-2);
      }

      .error-banner {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        padding: var(--space-sm) var(--space-md);
        border-radius: var(--radius-card);
        background: var(--color-bad-soft);
        border: var(--rule-hair) solid var(--color-expense-border);
        color: var(--color-bad);
        font-size: var(--text-sm);
      }

      .section-title-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-sm);
        margin-bottom: var(--space-sm);
      }
      .section-title-row h2 {
        font-size: var(--text-section);
        font-weight: 500;
        color: var(--color-ink);
      }

      .empty-state-inner {
        padding: var(--space-2xl) var(--space-lg);
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: var(--space-sm);
        color: var(--color-muted);
      }
      .empty-state-inner mat-icon {
        font-size: 28px;
        width: 28px;
        height: 28px;
      }
      .empty-state-inner h3 {
        color: var(--color-ink);
      }
      .empty {
        font-size: var(--text-sm);
        max-width: 48ch;
      }

      .enrollment-block {
        display: flex;
        flex-direction: column;
      }
      .enrollment-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-md);
        padding: var(--space-md) var(--space-lg);
        background: var(--color-paper-3);
        border-bottom: var(--rule-hair) solid var(--color-rule);
        flex-wrap: wrap;
      }
      .institution-info {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
      }
      .inst-icon {
        color: var(--color-cool);
        font-size: 20px;
        width: 20px;
        height: 20px;
      }
      .institution-title-group {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        flex-wrap: wrap;
      }
      .institution {
        font-size: var(--text-title);
        font-weight: 500;
        color: var(--color-ink);
      }
      .btn-disconnect {
        min-height: 36px;
        border-color: var(--color-rule-2);
        color: var(--color-bad);
      }

      .loading-wrap {
        padding: var(--space-md) var(--space-lg);
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
      }
      .loading {
        font-size: var(--text-sm);
        color: var(--color-muted);
      }
      .accounts-rows {
        display: grid;
        gap: var(--rule-hair);
        background: var(--color-rule);
      }
      .account-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-md);
        padding: var(--space-sm) var(--space-lg);
        background: var(--color-paper-2);
      }
      .account-row-left {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        min-width: 0;
      }
      .acct-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
        color: var(--color-cool);
        flex-shrink: 0;
      }
      .name {
        font-size: var(--text-sm);
        font-weight: 500;
        color: var(--color-ink);
      }
      .account-row-meta {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        font-size: var(--text-xs);
        color: var(--color-muted);
      }
      .chip-digits {
        padding: var(--space-3xs) var(--space-xs);
        border-radius: 4px;
        background: var(--color-paper-3);
        border: var(--rule-hair) solid var(--color-rule);
        color: var(--color-ink-2);
      }
      .chip-type {
        text-transform: capitalize;
      }
    `,
  ],
})
export class BankAccountsComponent implements OnInit {
  config = signal<BankConfig | null>(null);
  enrollments = signal<BankEnrollment[]>([]);
  accountsByEnrollment = signal<Record<string, BankAccountItem[]>>({});
  loadingAccounts = signal<Set<string>>(new Set());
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
    this.bank.getConfig().subscribe({
      next: (c) => this.config.set(c),
      error: () => this.config.set({ plaidConfigured: false, plaidEnvironment: 'sandbox' }),
    });

    // Step 2: Load connected bank institutions
    this.loadEnrollments();
  }

  // Load user's connected bank list
  loadEnrollments() {
    this.bank.listEnrollments().subscribe({
      next: (list) => {
        this.enrollments.set(list);
        for (const enrollment of list) {
          this.loadAccounts(enrollment.enrollmentId);
        }
      },
      error: (err) => {
        const message = extractApiErrorMessage(err, 'Failed to load accounts');
        this.error.set(message);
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

  // Load individual accounts for a connected bank
  loadAccounts(enrollmentId: string) {
    this.setEnrollmentLoading(enrollmentId, true);

    this.bank.getAccounts(enrollmentId).subscribe({
      next: (accounts) => {
        const updatedMap = { ...this.accountsByEnrollment() };
        updatedMap[enrollmentId] = accounts;
        this.accountsByEnrollment.set(updatedMap);
        this.setEnrollmentLoading(enrollmentId, false);
      },
      error: () => {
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
