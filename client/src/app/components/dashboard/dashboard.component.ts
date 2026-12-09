import { Component, DestroyRef, signal, OnInit, computed, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatChipsModule } from '@angular/material/chips';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatTableModule } from '@angular/material/table';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import {
  BankService,
  NetWorthResponse,
  DashboardSummaryResponse,
  StoredTransaction,
} from '../../services/bank.service';
import { AuthService } from '../../services/auth.service';
import { OfflineQueueService } from '../../services/offline-queue.service';
import { PostHogService } from '../../services/posthog.service';
import { getAccountIcon, getCategoryIcon } from '../../utils/material-icons.util';
import { TransactionDetailDialogComponent } from './transaction-detail-dialog.component';

export interface InstitutionGroup {
  institutionName: string;
  enrollmentId: string;
  accounts: NetWorthResponse['accounts'];
}

export interface CategorySlice {
  category: string;
  amount: number;
  percent: number;
  color: string;
}

export interface TransactionDayGroup {
  label: string;
  items: (StoredTransaction & { pending?: boolean })[];
}

const CATEGORY_PALETTE = [
  'var(--color-cool)',
  'var(--color-accent)',
  'var(--color-ok)',
  'var(--color-ink-2)',
  'var(--color-muted)',
  'var(--color-rule-2)',
];

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatChipsModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatTableModule,
    MatDialogModule,
  ],
  template: `
    <div class="dashboard">
      <header class="dashboard-top-row">
        <div>
          <h1>Overview</h1>
          @if (lastUpdatedLabel(); as updated) {
            <span class="updated-meta">{{ updated }}</span>
          }
        </div>
        <div class="top-actions">
          <a mat-stroked-button routerLink="/accounts" class="btn-top-connect">
            <mat-icon>add_link</mat-icon>
            Connect bank
          </a>
          <button mat-flat-button class="btn-sync" (click)="syncAll()" [disabled]="syncing()">
            <mat-icon [class.spinning]="syncing()">sync</mat-icon>
            {{ syncing() ? 'Syncing…' : 'Sync' }}
          </button>
        </div>
      </header>

      @if (passkeyWarning(); as warn) {
        <div class="passkey-warning-banner" role="alert">
          <mat-icon class="warning-icon">warning_amber</mat-icon>
          <span class="warning-message">{{ warn }}</span>
          <div class="warning-actions">
            <a mat-stroked-button routerLink="/profile" class="btn-warning-profile">
              Go to Profile
            </a>
            <button
              mat-icon-button
              type="button"
              aria-label="Dismiss passkey warning"
              (click)="dismissPasskeyWarning()"
            >
              <mat-icon>close</mat-icon>
            </button>
          </div>
        </div>
      }

      @if (netWorth(); as nw) {
        <section class="panels net-worth-panel net-worth-card" aria-label="Net worth">
          <div class="net-worth-summary">
            <div class="net-worth-header">
              <h2>Net worth</h2>
              @if (nw.accounts.length === 0) {
                <a mat-flat-button routerLink="/accounts" class="btn-connect-cta">
                  <mat-icon>add_link</mat-icon>
                  Connect bank or credit card
                </a>
              }
            </div>
            <div class="net-worth-hero">
              <p
                class="amount measured"
                [class.positive]="nw.netWorth >= 0"
                [class.negative]="nw.netWorth < 0"
              >
                {{ nw.netWorth | currency }}
              </p>
              <dl class="breakdown">
                <div class="breakdown-item">
                  <dt>Assets</dt>
                  <dd class="measured positive-val">{{ nw.totalAssets | currency }}</dd>
                </div>
                <div class="breakdown-item">
                  <dt>Liabilities</dt>
                  <dd class="measured negative-val">{{ nw.totalLiabilities | currency }}</dd>
                </div>
              </dl>
            </div>
          </div>

          @if (institutionGroups().length > 0) {
            <div class="institutions-container">
              @for (group of institutionGroups(); track group.institutionName) {
                <div class="institution-group">
                  <button
                    type="button"
                    class="institution-header"
                    (click)="toggleInstitution(group.institutionName)"
                    [attr.aria-expanded]="!isInstitutionCollapsed(group.institutionName)"
                  >
                    <div class="inst-info">
                      <mat-icon class="inst-icon" aria-hidden="true">account_balance</mat-icon>
                      <span class="institution-title">{{ group.institutionName }}</span>
                      <span class="inst-count measured">{{ group.accounts.length }}</span>
                    </div>
                    <mat-icon class="collapse-chevron">
                      {{
                        isInstitutionCollapsed(group.institutionName)
                          ? 'expand_more'
                          : 'expand_less'
                      }}
                    </mat-icon>
                  </button>

                  @if (!isInstitutionCollapsed(group.institutionName)) {
                    <div class="account-list">
                      @for (a of group.accounts; track a.id) {
                        <div class="account-item">
                          <div class="account-leading">
                            <span class="account-icon-wrap" [class.is-liability]="!a.isAsset">
                              <mat-icon class="account-icon" aria-hidden="true">{{
                                getAccountIcon(a.type, a.subtype)
                              }}</mat-icon>
                            </span>
                            <div class="account-main">
                              <span class="account-name">{{ a.name }}</span>
                              <span class="account-meta">
                                {{ a.subtype || a.type || 'Account' }}
                                @if (a.lastFour) {
                                  <span class="measured">{{ a.lastFour }}</span>
                                }
                              </span>
                            </div>
                          </div>
                          <span class="balance measured" [class.liability]="!a.isAsset">
                            {{ a.balance | currency }}
                          </span>
                        </div>
                      }
                    </div>
                  }
                </div>
              }
            </div>
          } @else {
            <div class="empty-state">
              <mat-icon aria-hidden="true">account_balance</mat-icon>
              <p class="empty">
                No bank accounts linked yet. Connect an account to track balances.
              </p>
              <a mat-flat-button routerLink="/accounts" class="empty-cta">
                <mat-icon>add_link</mat-icon>
                Connect bank or credit card
              </a>
            </div>
          }
        </section>
      } @else if (netWorthError()) {
        <mat-card appearance="outlined" class="section-card error-card" role="alert">
          <mat-card-content class="error-card-body">
            <mat-icon class="error-icon">cloud_off</mat-icon>
            <div class="error-copy">
              <strong>Could not load net worth</strong>
              <p class="error">We couldn't reach your account balances right now.</p>
            </div>
            <button
              mat-stroked-button
              type="button"
              class="btn-retry"
              (click)="loadDashboardData()"
            >
              <mat-icon>refresh</mat-icon>
              Retry
            </button>
          </mat-card-content>
        </mat-card>
      } @else {
        <mat-card
          appearance="outlined"
          class="section-card skeleton-card"
          aria-busy="true"
          aria-label="Loading net worth"
        >
          <div class="skeleton-line skeleton-line--sm"></div>
          <div class="skeleton-line skeleton-line--lg" style="margin-top: 16px;"></div>
          <div class="skeleton-row">
            <div
              class="skeleton-line"
              style="width: 140px; height: 32px; border-radius: 999px;"
            ></div>
            <div
              class="skeleton-line"
              style="width: 140px; height: 32px; border-radius: 999px;"
            ></div>
          </div>
        </mat-card>
      }

      @if (summary(); as s) {
        @if (s.quickStats) {
          <section class="quick-stats" aria-label="Key Financial Metrics">
            <div class="section-title-row">
              <h2>Cash flow summary</h2>
            </div>
            <div class="panels stats-grid">
              <div class="kpi-cell">
                <span class="kpi-label">Monthly income</span>
                <div class="kpi-value measured">
                  {{ s.quickStats.thisMonthIncome | currency }}
                </div>
                <div class="kpi-trend">
                  @if (s.quickStats.momIncomeChangePct !== null) {
                    <span
                      class="status-pill"
                      [class.status-pill--income]="s.quickStats.momIncomeChangePct >= 0"
                      [class.status-pill--expense]="s.quickStats.momIncomeChangePct < 0"
                    >
                      {{ s.quickStats.momIncomeChangePct >= 0 ? '+' : ''
                      }}{{ s.quickStats.momIncomeChangePct | number: '1.1-1' }}% vs last month
                    </span>
                  } @else {
                    <span class="status-pill status-pill--neutral">
                      vs {{ s.quickStats.lastMonthIncome | currency }} last month
                    </span>
                  }
                </div>
              </div>

              <div class="kpi-cell">
                <span class="kpi-label">Monthly expenses</span>
                <div class="kpi-value measured">
                  {{ s.quickStats.thisMonthExpenses | currency }}
                </div>
                <div class="kpi-trend">
                  @if (s.quickStats.momExpensesChangePct !== null) {
                    <span
                      class="status-pill"
                      [class.status-pill--income]="s.quickStats.momExpensesChangePct <= 0"
                      [class.status-pill--expense]="s.quickStats.momExpensesChangePct > 0"
                    >
                      {{ s.quickStats.momExpensesChangePct >= 0 ? '+' : ''
                      }}{{ s.quickStats.momExpensesChangePct | number: '1.1-1' }}% vs last month
                    </span>
                  } @else {
                    <span class="status-pill status-pill--neutral">
                      vs {{ s.quickStats.lastMonthExpenses | currency }} last month
                    </span>
                  }
                </div>
              </div>

              <div class="kpi-cell">
                <span class="kpi-label">Net saved this month</span>
                <div
                  class="kpi-value measured"
                  [class.positive-val]="monthlyNetSaved() >= 0"
                  [class.negative-val]="monthlyNetSaved() < 0"
                >
                  {{ monthlyNetSaved() | currency }}
                </div>
                <div class="kpi-trend">
                  <span
                    class="status-pill"
                    [class.status-pill--income]="savingsRatePct() >= 20"
                    [class.status-pill--warning]="savingsRatePct() > 0 && savingsRatePct() < 20"
                    [class.status-pill--expense]="savingsRatePct() <= 0"
                  >
                    {{ savingsRatePct() | number: '1.0-1' }}% savings rate
                  </span>
                </div>
              </div>

              <div class="kpi-cell">
                <span class="kpi-label">Year to date net</span>
                <div class="kpi-value measured">
                  {{ s.quickStats.ytdIncome - s.quickStats.ytdExpenses | currency }}
                </div>
                <div class="kpi-trend kpi-ytd-split measured">
                  <span class="positive-val">+{{ s.quickStats.ytdIncome | currency }} in</span>
                  <span class="negative-val">-{{ s.quickStats.ytdExpenses | currency }} out</span>
                </div>
              </div>
            </div>
          </section>
        }

        <div class="panels charts-grid">
          <section
            class="panel-cell section-card income-expenses"
            aria-label="Income versus expenses"
          >
            <div class="chart-header">
              <div>
                <h2 class="heading-with-icon">
                  <mat-icon class="section-title-icon" aria-hidden="true">bar_chart</mat-icon>
                  Income vs. expenses
                </h2>
                <p class="subtitle">Shared scale across months</p>
              </div>
              <div class="chart-legend" aria-label="Chart legend">
                <span class="legend-item">
                  <mat-icon class="legend-icon income-icon" aria-hidden="true">north_east</mat-icon>
                  Income
                </span>
                <span class="legend-item">
                  <mat-icon class="legend-icon expense-icon" aria-hidden="true"
                    >south_east</mat-icon
                  >
                  Expenses
                </span>
              </div>
            </div>
            <div class="panel-body">
              @if (s.incomeVsExpenses && s.incomeVsExpenses.length > 0) {
                <div
                  class="grouped-columns"
                  role="img"
                  aria-label="Monthly income versus expenses grouped column chart"
                >
                  @for (row of s.incomeVsExpenses; track row.month) {
                    <div
                      class="col-group"
                      [attr.aria-label]="
                        row.month +
                        ': Income ' +
                        (row.income | currency) +
                        ', Expenses ' +
                        (row.expenses | currency)
                      "
                    >
                      <div class="col-bars">
                        <div class="col-bar-slot">
                          <div
                            class="col-bar income"
                            [style.height.%]="sharedBarPct(row.income)"
                            [title]="'Income: ' + (row.income | currency)"
                          ></div>
                        </div>
                        <div class="col-bar-slot">
                          <div
                            class="col-bar expense"
                            [style.height.%]="sharedBarPct(row.expenses)"
                            [title]="'Expenses: ' + (row.expenses | currency)"
                          ></div>
                        </div>
                      </div>
                      <span class="col-month">{{ row.month }}</span>
                      <span
                        class="col-net tabular-nums"
                        [class.income]="row.income - row.expenses >= 0"
                        [class.expense]="row.income - row.expenses < 0"
                      >
                        {{ row.income - row.expenses >= 0 ? '+' : ''
                        }}{{ row.income - row.expenses | currency: 'USD' : 'symbol' : '1.0-0' }}
                      </span>
                    </div>
                  }
                </div>
              } @else {
                <div class="empty-state">
                  <mat-icon>bar_chart</mat-icon>
                  <p class="empty">
                    No transaction data yet. Connect a bank and sync to see cash flow.
                  </p>
                  <a mat-flat-button routerLink="/accounts" class="empty-cta">
                    <mat-icon>add_link</mat-icon>
                    Connect bank or credit card
                  </a>
                </div>
              }
            </div>
          </section>

          <section
            class="panel-cell section-card spending-category"
            aria-label="Spending by category"
          >
            <div class="panel-head">
              <h2 class="heading-with-icon">
                <mat-icon class="section-title-icon" aria-hidden="true">donut_large</mat-icon>
                Spending by category
              </h2>
              <p class="subtitle">Share of monthly spend</p>
            </div>
            <div class="panel-body">
              @if (categoryBreakdown().length > 0) {
                <div class="category-bars" role="list" aria-label="Category spending breakdown">
                  @for (c of categoryBreakdown(); track c.category) {
                    <div class="cat-row" role="listitem">
                      <span class="cat-name">
                        <span class="category-pill">
                          <mat-icon class="cat-icon" aria-hidden="true">{{
                            getCategoryIcon(c.category)
                          }}</mat-icon>
                          <span>{{ c.category }}</span>
                        </span>
                      </span>
                      <div class="cat-progress-wrap">
                        <mat-progress-bar
                          mode="determinate"
                          [value]="c.percent"
                          [style.--mdc-linear-progress-active-indicator-color]="c.color"
                          [attr.aria-label]="
                            c.category + ': ' + (c.percent | number: '1.0-0') + '% of spending'
                          "
                        ></mat-progress-bar>
                      </div>
                      <span class="cat-pct measured">{{ c.percent | number: '1.0-0' }}%</span>
                      <span class="cat-amt measured">{{ c.amount | currency }}</span>
                    </div>
                  }
                </div>
              } @else {
                <div class="empty-state">
                  <mat-icon aria-hidden="true">donut_large</mat-icon>
                  <p class="empty">No spending data recorded for this month yet.</p>
                  <a mat-flat-button routerLink="/accounts" class="empty-cta">
                    <mat-icon>add_link</mat-icon>
                    Connect bank or credit card
                  </a>
                </div>
              }
            </div>
          </section>
        </div>

        <mat-card appearance="outlined" class="section-card recent-transactions">
          <div class="txns-header">
            <h2 class="heading-with-icon">
              <mat-icon class="section-title-icon">receipt_long</mat-icon>
              Recent Transactions
            </h2>

            <div class="filter-bar compact-density">
              <mat-form-field appearance="outline" subscriptSizing="dynamic" class="search-field">
                <mat-icon matPrefix>search</mat-icon>
                <mat-label>Search merchant or note</mat-label>
                <input
                  matInput
                  type="search"
                  [ngModel]="searchQuery()"
                  (ngModelChange)="searchQuery.set($event)"
                  placeholder="Coffee, Payroll…"
                />
                @if (searchQuery()) {
                  <button
                    mat-icon-button
                    matSuffix
                    type="button"
                    aria-label="Clear search"
                    (click)="searchQuery.set('')"
                  >
                    <mat-icon>close</mat-icon>
                  </button>
                }
              </mat-form-field>

              <mat-chip-listbox
                aria-label="Filter by type"
                [value]="typeFilter()"
                (change)="typeFilter.set($event.value || 'all')"
              >
                <mat-chip-option value="all">All</mat-chip-option>
                <mat-chip-option value="inflow">Inflows</mat-chip-option>
                <mat-chip-option value="outflow">Outflows</mat-chip-option>
              </mat-chip-listbox>

              @if (institutionOptions().length > 1) {
                <mat-chip-listbox
                  aria-label="Filter by institution"
                  [value]="institutionFilter()"
                  (change)="institutionFilter.set($event.value || '')"
                >
                  <mat-chip-option value="">All banks</mat-chip-option>
                  @for (inst of institutionOptions(); track inst) {
                    <mat-chip-option [value]="inst">{{ inst }}</mat-chip-option>
                  }
                </mat-chip-listbox>
              }

              @if (categoryOptions().length > 0) {
                <mat-chip-listbox
                  aria-label="Filter by category"
                  [value]="categoryFilter()"
                  (change)="categoryFilter.set($event.value || '')"
                >
                  <mat-chip-option value="">All categories</mat-chip-option>
                  @for (c of categoryOptions().slice(0, 5); track c) {
                    <mat-chip-option [value]="c">{{ c }}</mat-chip-option>
                  }
                </mat-chip-listbox>
              }
            </div>
          </div>

          <mat-card-content>
            @if (groupedTransactions().length > 0) {
              <div class="day-groups">
                @for (group of groupedTransactions(); track group.label) {
                  <div class="day-group">
                    <div class="day-header">{{ group.label }}</div>
                    <div class="table-scroll-container">
                      <table
                        mat-table
                        [dataSource]="group.items"
                        class="ledger-table compact-density"
                        [attr.aria-label]="'Transactions for ' + group.label"
                      >
                        <ng-container matColumnDef="date">
                          <th mat-header-cell *matHeaderCellDef class="col-left">Date</th>
                          <td mat-cell *matCellDef="let t" class="col-left txn-date tabular-nums">
                            {{ t.date | date: 'MMM d, y' }}
                          </td>
                        </ng-container>

                        <ng-container matColumnDef="description">
                          <th mat-header-cell *matHeaderCellDef class="col-left">Merchant</th>
                          <td mat-cell *matCellDef="let t" class="col-left">
                            <div class="txn-merchant-cell">
                              <span class="txn-icon-wrap" [class.is-income]="t.amount > 0">
                                <mat-icon class="txn-icon" aria-hidden="true">{{
                                  getCategoryIcon(effectiveCategory(t), t.amount)
                                }}</mat-icon>
                              </span>
                              <div class="txn-main">
                                <span class="txn-desc">{{ t.description }}</span>
                                @if (t.institutionName || t.accountName) {
                                  <span class="txn-account-sub">
                                    {{ t.institutionName || '' }}
                                    @if (t.institutionName && t.accountName) {
                                      ,
                                    }
                                    {{ t.accountName || '' }}
                                  </span>
                                }
                              </div>
                            </div>
                          </td>
                        </ng-container>

                        <ng-container matColumnDef="category">
                          <th mat-header-cell *matHeaderCellDef class="col-left">Category</th>
                          <td mat-cell *matCellDef="let t" class="col-left">
                            <span class="category-pill" [class.is-income]="t.amount > 0">
                              <mat-icon class="cat-icon">{{
                                getCategoryIcon(effectiveCategory(t), t.amount)
                              }}</mat-icon>
                              <span>{{ effectiveCategory(t) }}</span>
                            </span>
                          </td>
                        </ng-container>

                        <ng-container matColumnDef="status">
                          <th mat-header-cell *matHeaderCellDef class="col-center">Status</th>
                          <td mat-cell *matCellDef="let t" class="col-center">
                            @if (t.pending) {
                              <span class="status-pill status-pill--warning">Pending</span>
                            } @else {
                              <span
                                class="status-pill"
                                [class.status-pill--income]="t.amount > 0"
                                [class.status-pill--neutral]="t.amount <= 0"
                              >
                                {{ t.amount > 0 ? 'Inflow' : 'Outflow' }}
                              </span>
                            }
                          </td>
                        </ng-container>

                        <ng-container matColumnDef="amount">
                          <th mat-header-cell *matHeaderCellDef class="col-right">Amount</th>
                          <td
                            mat-cell
                            *matCellDef="let t"
                            class="col-right txn-amt tabular-nums"
                            [class.income]="t.amount > 0"
                            [class.expense]="t.amount < 0"
                          >
                            {{ t.amount > 0 ? '+' : '' }}{{ t.amount | currency }}
                          </td>
                        </ng-container>

                        <tr mat-header-row *matHeaderRowDef="displayedColumns"></tr>
                        <tr
                          mat-row
                          *matRowDef="let row; columns: displayedColumns"
                          class="ledger-row ledger-row--interactive"
                          tabindex="0"
                          (click)="openTransactionDetail(row)"
                          (keydown.enter)="openTransactionDetail(row)"
                        ></tr>
                      </table>
                    </div>
                  </div>
                }
              </div>

              @if (filteredTransactions().length > 10) {
                <div class="view-all-row">
                  <button
                    mat-stroked-button
                    type="button"
                    class="btn-view-all"
                    (click)="showAllTransactions.set(!showAllTransactions())"
                  >
                    {{
                      showAllTransactions()
                        ? 'Show fewer'
                        : 'View all (' + filteredTransactions().length + ')'
                    }}
                  </button>
                </div>
              }
            } @else {
              <div class="empty-state">
                <mat-icon>receipt_long</mat-icon>
                <p class="empty">
                  {{
                    hasActiveFilters()
                      ? 'No transactions match your current filters.'
                      : 'No recent transactions yet.'
                  }}
                </p>
                @if (hasActiveFilters()) {
                  <button mat-flat-button type="button" class="empty-cta" (click)="clearFilters()">
                    <mat-icon>filter_alt_off</mat-icon>
                    Clear filters
                  </button>
                } @else {
                  <a mat-flat-button routerLink="/accounts" class="empty-cta">
                    <mat-icon>add_link</mat-icon>
                    Connect bank or credit card
                  </a>
                }
              </div>
            }
          </mat-card-content>
        </mat-card>
      } @else if (summaryError()) {
        <mat-card appearance="outlined" class="section-card error-card" role="alert">
          <mat-card-content class="error-card-body">
            <mat-icon class="error-icon">cloud_off</mat-icon>
            <div class="error-copy">
              <strong>Could not load dashboard summary</strong>
              <p class="error">
                Cash flow, category spending, and transactions are unavailable right now.
              </p>
            </div>
            <button
              mat-stroked-button
              type="button"
              class="btn-retry"
              (click)="loadDashboardData()"
            >
              <mat-icon>refresh</mat-icon>
              Retry
            </button>
          </mat-card-content>
        </mat-card>
      } @else if (!netWorthError()) {
        <div class="stats-grid" aria-busy="true" aria-label="Loading dashboard summary">
          <mat-card appearance="outlined" class="kpi-card skeleton-card">
            <div class="skeleton-line skeleton-line--sm"></div>
            <div class="skeleton-line skeleton-line--lg"></div>
          </mat-card>
          <mat-card appearance="outlined" class="kpi-card skeleton-card">
            <div class="skeleton-line skeleton-line--sm"></div>
            <div class="skeleton-line skeleton-line--lg"></div>
          </mat-card>
          <mat-card appearance="outlined" class="kpi-card skeleton-card">
            <div class="skeleton-line skeleton-line--sm"></div>
            <div class="skeleton-line skeleton-line--lg"></div>
          </mat-card>
        </div>
      }
    </div>
  `,
  styles: [
    `
      .dashboard {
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
        .dashboard {
          padding: var(--space-xl) var(--gutter) var(--space-2xl);
        }
      }

      .dashboard-top-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-md);
        flex-wrap: wrap;
      }
      .dashboard-top-row h1 {
        font-size: var(--text-display);
        font-weight: var(--display-weight);
        letter-spacing: var(--tracking-display);
        color: var(--color-ink);
        margin: 0;
      }
      .updated-meta {
        display: block;
        margin-top: var(--space-3xs);
        font-family: var(--font-outlier);
        font-size: var(--text-xs);
        color: var(--color-muted);
      }
      .top-actions {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
      }
      .btn-top-connect {
        min-height: 36px;
        border-color: var(--color-rule-2);
        color: var(--color-ink);
      }
      .btn-sync {
        min-height: 36px;
        background-color: var(--color-accent);
        color: var(--color-accent-ink);
        font-weight: 500;
      }
      .spinning {
        animation: spin 1s linear infinite;
      }
      @keyframes spin {
        100% {
          transform: rotate(360deg);
        }
      }

      /* Passkey Warning Banner */
      .passkey-warning-banner {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        padding: var(--space-sm) var(--space-md);
        border-radius: var(--radius-card);
        background: var(--color-accent-soft);
        border: var(--rule-hair) solid var(--color-warning-border);
        color: var(--color-ink);
      }
      .warning-icon {
        color: var(--color-accent);
        flex-shrink: 0;
      }
      .warning-message {
        flex: 1;
        font-size: var(--text-sm);
      }
      .warning-actions {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
      }
      .btn-warning-profile {
        min-height: 36px;
        border-color: var(--color-accent);
        color: var(--color-accent);
      }

      /* Net Worth Panel */
      .net-worth-summary {
        padding: var(--space-lg);
      }
      .net-worth-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-md);
        margin-bottom: var(--space-sm);
      }
      .net-worth-header h2 {
        font-size: var(--text-section);
        font-weight: 500;
        color: var(--color-muted);
      }
      .net-worth-hero {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        gap: var(--space-md);
      }
      .amount {
        margin: 0;
        font-size: clamp(2rem, 4vw, 2.75rem);
        font-weight: 400;
        letter-spacing: -0.04em;
        line-height: 1;
        color: var(--color-ink);
      }
      .amount.negative {
        color: var(--color-bad);
      }
      .breakdown {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-lg);
        margin: 0;
      }
      .breakdown-item {
        display: flex;
        align-items: baseline;
        gap: var(--space-xs);
      }
      .breakdown-item dt {
        font-size: var(--text-sm);
        color: var(--color-muted);
      }
      .breakdown-item dd {
        margin: 0;
        font-size: var(--text-md);
        font-weight: 500;
      }
      .positive-val {
        color: var(--color-ok);
      }
      .negative-val {
        color: var(--color-bad);
      }

      /* Institutions inside Net Worth .panels */
      .institutions-container {
        display: grid;
        gap: var(--rule-hair);
        background: var(--color-rule);
      }
      .institution-group {
        background: var(--color-paper-2);
      }
      .institution-header {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--space-sm) var(--space-lg);
        background: var(--color-paper-3);
        border: 0;
        color: var(--color-ink);
        cursor: pointer;
        text-align: left;
        min-height: 44px;
        transition: background-color var(--dur-micro) var(--ease-out);
      }
      .institution-header:hover {
        background: var(--color-paper-2);
      }
      .inst-info {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
      }
      .inst-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
        color: var(--color-cool);
      }
      .institution-title {
        font-weight: 500;
        font-size: var(--text-sm);
      }
      .inst-count {
        font-size: var(--text-xs);
        color: var(--color-muted);
        padding: var(--space-3xs) var(--space-xs);
        border-radius: 4px;
        border: var(--rule-hair) solid var(--color-rule);
      }
      .collapse-chevron {
        color: var(--color-muted);
        font-size: 20px;
        width: 20px;
        height: 20px;
      }
      .account-list {
        display: grid;
        gap: var(--rule-hair);
        background: var(--color-rule);
      }
      .account-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-md);
        padding: var(--space-sm) var(--space-lg);
        background: var(--color-paper-2);
      }
      .account-leading {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        min-width: 0;
      }
      .account-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
        color: var(--color-cool);
        flex-shrink: 0;
      }
      .account-icon.is-liability {
        color: var(--color-bad);
      }
      .account-main {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }
      .account-name {
        font-size: var(--text-sm);
        font-weight: 500;
        color: var(--color-ink);
      }
      .account-meta {
        font-size: var(--text-xs);
        color: var(--color-muted);
        display: flex;
        gap: var(--space-xs);
      }
      .balance {
        font-size: var(--text-sm);
        font-weight: 500;
        color: var(--color-ink);
        white-space: nowrap;
      }
      .balance.liability {
        color: var(--color-bad);
      }

      /* Cash Flow Summary Strip */
      .section-title-row {
        margin-bottom: var(--space-sm);
      }
      .section-title-row h2 {
        font-size: var(--text-section);
        font-weight: 500;
        color: var(--color-ink);
      }
      .stats-grid {
        grid-template-columns: repeat(4, minmax(0, 1fr));
      }
      @media (max-width: 900px) {
        .stats-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      @media (max-width: 520px) {
        .stats-grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .kpi-cell {
        padding: var(--space-md) var(--space-lg);
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
        min-width: 0;
      }
      .kpi-label {
        font-size: var(--text-sm);
        font-weight: 500;
        color: var(--color-muted);
      }
      .kpi-value {
        font-size: var(--text-xl);
        font-weight: 400;
        letter-spacing: -0.03em;
        color: var(--color-ink);
      }
      .kpi-trend {
        margin-top: auto;
      }
      .kpi-ytd-split {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-sm);
        font-size: var(--text-xs);
      }

      /* Charts Grid (.panels split) */
      .charts-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      @media (max-width: 820px) {
        .charts-grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .panel-cell {
        padding: var(--space-lg);
        display: flex;
        flex-direction: column;
        gap: var(--space-md);
        min-width: 0;
      }
      .panel-head h2,
      .chart-header h2 {
        font-size: var(--text-title);
        font-weight: 500;
        color: var(--color-ink);
      }
      .heading-with-icon {
        display: inline-flex;
        align-items: center;
        gap: var(--space-xs);
      }
      .section-title-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
        color: var(--color-cool);
      }
      .subtitle {
        font-size: var(--text-xs);
        color: var(--color-muted);
        margin-top: var(--space-3xs);
      }
      .chart-header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: var(--space-sm);
        flex-wrap: wrap;
      }
      .chart-legend {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        font-size: var(--text-xs);
        color: var(--color-muted);
      }
      .legend-item {
        display: inline-flex;
        align-items: center;
        gap: var(--space-3xs);
      }
      .legend-icon {
        font-size: 14px;
        width: 14px;
        height: 14px;
      }
      .income-icon {
        color: var(--color-ok);
      }
      .expense-icon {
        color: var(--color-bad);
      }

      /* Grouped Columns Chart */
      .grouped-columns {
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(0, 1fr);
        gap: var(--space-md);
        align-items: end;
        padding-top: var(--space-sm);
      }
      .col-group {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--space-2xs);
      }
      .col-bars {
        display: flex;
        align-items: flex-end;
        gap: var(--space-2xs);
        height: 140px;
        width: 100%;
        justify-content: center;
      }
      .col-bar-slot {
        width: 14px;
        height: 100%;
        display: flex;
        align-items: flex-end;
        background: var(--color-paper-3);
        border-radius: 3px;
        overflow: hidden;
      }
      .col-bar {
        width: 100%;
        border-radius: 3px 3px 0 0;
        transition: height var(--dur-short) var(--ease-out);
      }
      .col-bar.income {
        background: var(--color-ok);
      }
      .col-bar.expense {
        background: var(--color-bad);
      }
      .col-month {
        font-family: var(--font-outlier);
        font-size: var(--text-xs);
        color: var(--color-muted);
      }
      .col-net {
        font-family: var(--font-outlier);
        font-size: var(--text-xs);
      }
      .col-net.income {
        color: var(--color-ok);
      }
      .col-net.expense {
        color: var(--color-bad);
      }

      /* Category Breakdown */
      .category-bars {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
      }
      .cat-row {
        display: grid;
        grid-template-columns: minmax(120px, 1.3fr) minmax(60px, 1fr) 40px 84px;
        align-items: center;
        gap: var(--space-sm);
      }
      @media (max-width: 520px) {
        .cat-row {
          grid-template-columns: 1fr auto auto;
        }
        .cat-progress-wrap {
          display: none;
        }
      }
      .category-pill {
        display: inline-flex;
        align-items: center;
        gap: var(--space-xs);
        font-size: var(--text-sm);
        color: var(--color-ink);
        min-width: 0;
      }
      .category-pill span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cat-icon {
        font-size: 16px;
        width: 16px;
        height: 16px;
        color: var(--color-muted);
        flex-shrink: 0;
      }
      .cat-pct {
        text-align: right;
        font-size: var(--text-xs);
        color: var(--color-muted);
      }
      .cat-amt {
        text-align: right;
        font-size: var(--text-sm);
        color: var(--color-ink);
      }

      /* Recent Transactions */
      .recent-transactions {
        border: var(--rule-hair) solid var(--color-rule);
        border-radius: var(--radius-card);
        background: var(--color-paper-2);
        overflow: hidden;
      }
      .txns-header {
        padding: var(--space-lg);
        border-bottom: var(--rule-hair) solid var(--color-rule);
        display: flex;
        flex-direction: column;
        gap: var(--space-md);
      }
      .txns-header h2 {
        font-size: var(--text-title);
        font-weight: 500;
      }
      .filter-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-sm);
      }
      .search-field {
        min-width: 220px;
        flex: 1 1 220px;
        max-width: 320px;
      }
      .day-groups {
        display: flex;
        flex-direction: column;
      }
      .day-header {
        padding: var(--space-xs) var(--space-lg);
        background: var(--color-paper-3);
        border-bottom: var(--rule-hair) solid var(--color-rule);
        font-family: var(--font-outlier);
        font-size: var(--text-xs);
        color: var(--color-muted);
      }
      .table-scroll-container {
        width: 100%;
        overflow-x: auto;
      }
      .ledger-table {
        width: 100%;
        background: transparent;
      }
      .ledger-table th.mat-mdc-header-cell {
        font-family: var(--font-body);
        font-size: var(--text-xs);
        font-weight: 500;
        color: var(--color-muted);
        border-bottom: var(--rule-hair) solid var(--color-rule);
      }
      .ledger-table td.mat-mdc-cell {
        border-bottom: var(--rule-hair) solid var(--color-rule);
        color: var(--color-ink);
      }
      .ledger-row--interactive {
        cursor: pointer;
        transition: background-color var(--dur-micro) var(--ease-out);
      }
      .ledger-row--interactive:hover {
        background: var(--color-paper-3);
      }
      .txn-merchant-cell {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        padding: var(--space-xs) 0;
      }
      .txn-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
        color: var(--color-muted);
        flex-shrink: 0;
      }
      .txn-icon.is-income {
        color: var(--color-ok);
      }
      .txn-main {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }
      .txn-desc {
        font-family: var(--font-body);
        font-size: var(--text-sm);
        font-weight: 500;
        color: var(--color-ink);
      }
      .txn-account-sub {
        font-family: var(--font-body);
        font-size: var(--text-xs);
        color: var(--color-muted);
      }
      .txn-date {
        font-size: var(--text-xs);
        color: var(--color-muted);
        white-space: nowrap;
      }
      .txn-amt {
        font-size: var(--text-sm);
        font-weight: 500;
        white-space: nowrap;
      }
      .txn-amt.income {
        color: var(--color-ok);
      }
      .txn-amt.expense {
        color: var(--color-ink);
      }
      .col-right {
        text-align: right;
      }
      .col-center {
        text-align: center;
      }
      .view-all-row {
        padding: var(--space-md) var(--space-lg);
        display: flex;
        justify-content: center;
        border-top: var(--rule-hair) solid var(--color-rule);
      }

      /* Empty & Error States */
      .empty-state {
        padding: var(--space-xl) var(--space-lg);
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: var(--space-sm);
        color: var(--color-muted);
      }
      .empty-state mat-icon {
        font-size: 28px;
        width: 28px;
        height: 28px;
        color: var(--color-muted);
      }
      .empty-cta {
        margin-top: var(--space-xs);
        background: var(--color-accent);
        color: var(--color-accent-ink);
      }
      .error-card {
        border: var(--rule-hair) solid var(--color-expense-border);
        background: var(--color-bad-soft);
      }
      .error-card-body {
        display: flex;
        align-items: center;
        gap: var(--space-md);
        padding: var(--space-md) var(--space-lg);
      }
      .error-icon {
        color: var(--color-bad);
      }
      .error-copy {
        flex: 1;
      }
      .error-copy p {
        font-size: var(--text-sm);
        color: var(--color-muted);
      }
      .skeleton-card {
        padding: var(--space-lg);
      }
      .skeleton-row {
        display: flex;
        gap: var(--space-sm);
        margin-top: var(--space-md);
      }
    `,
  ],
})
export class DashboardComponent implements OnInit {
  private readonly dialog = inject(MatDialog);

  readonly displayedColumns = ['date', 'description', 'category', 'status', 'amount'];
  netWorth = signal<NetWorthResponse | null>(null);
  netWorthError = signal(false);
  summary = signal<DashboardSummaryResponse | null>(null);
  summaryError = signal(false);
  categoryFilter = signal<string>('');
  institutionFilter = signal<string>('');
  typeFilter = signal<'all' | 'inflow' | 'outflow'>('all');
  searchQuery = signal<string>('');
  showAllTransactions = signal(false);
  syncing = signal(false);
  lastSyncedAt = signal<Date | null>(null);
  collapsedInstitutions = signal<Set<string>>(new Set());
  categoryOverrides = signal<Record<string, string>>({});

  lastUpdatedLabel = computed(() => {
    const dt = this.lastSyncedAt();
    if (!dt) {
      return null;
    }
    const diffMin = Math.floor((Date.now() - dt.getTime()) / 60000);
    if (diffMin < 1) {
      return 'Updated just now';
    }
    return `Updated ${diffMin} min ago`;
  });

  monthlyNetSaved = computed(() => {
    const qs = this.summary()?.quickStats;
    if (!qs) {
      return 0;
    }
    return qs.thisMonthIncome - qs.thisMonthExpenses;
  });

  savingsRatePct = computed(() => {
    const qs = this.summary()?.quickStats;
    if (!qs || qs.thisMonthIncome <= 0) {
      return 0;
    }
    return ((qs.thisMonthIncome - qs.thisMonthExpenses) / qs.thisMonthIncome) * 100;
  });

  maxMonthlyValue = computed(() => {
    const rows = this.summary()?.incomeVsExpenses ?? [];
    let max = 0;
    for (const r of rows) {
      if (r.income > max) max = r.income;
      if (r.expenses > max) max = r.expenses;
    }
    return max;
  });

  categoryBreakdown = computed<CategorySlice[]>(() => {
    const cats = this.summary()?.spendingByCategory ?? [];
    if (cats.length === 0) {
      return [];
    }
    const sorted = [...cats].sort((a, b) => b.amount - a.amount);
    const total = sorted.reduce((acc, c) => acc + c.amount, 0);
    if (total <= 0) {
      return [];
    }

    const top = sorted.slice(0, 5);
    const rest = sorted.slice(5);
    const slices: CategorySlice[] = top.map((c, idx) => ({
      category: c.category,
      amount: c.amount,
      percent: (c.amount / total) * 100,
      color: CATEGORY_PALETTE[idx % CATEGORY_PALETTE.length],
    }));

    if (rest.length > 0) {
      const otherAmt = rest.reduce((acc, c) => acc + c.amount, 0);
      slices.push({
        category: 'Other',
        amount: otherAmt,
        percent: (otherAmt / total) * 100,
        color: CATEGORY_PALETTE[5],
      });
    }
    return slices;
  });

  institutionGroups = computed(() => {
    const nw = this.netWorth();
    if (!nw || !nw.accounts || nw.accounts.length === 0) {
      return [];
    }

    const groupMap: Record<string, InstitutionGroup> = {};
    for (const account of nw.accounts) {
      const instName = account.institutionName || 'Bank';
      if (!groupMap[instName]) {
        groupMap[instName] = {
          institutionName: instName,
          enrollmentId: account.enrollmentId || '',
          accounts: [],
        };
      }
      groupMap[instName].accounts.push(account);
    }

    return Object.values(groupMap);
  });

  institutionOptions = computed(() => {
    const s = this.summary();
    if (!s || !s.recentTransactions) {
      return [];
    }
    const institutions = new Set<string>();
    for (const txn of s.recentTransactions) {
      if (txn.institutionName) {
        institutions.add(txn.institutionName);
      }
    }
    return Array.from(institutions).sort();
  });

  categoryOptions = computed(() => {
    const s = this.summary();
    if (!s || !s.recentTransactions) {
      return [];
    }
    const categories = new Set<string>();
    for (const txn of s.recentTransactions) {
      const cat = this.effectiveCategory(txn);
      if (cat) {
        categories.add(cat);
      }
    }
    return Array.from(categories).sort();
  });

  filteredTransactions = computed(() => {
    const s = this.summary();
    const catFilter = this.categoryFilter();
    const instFilter = this.institutionFilter();
    const type = this.typeFilter();
    const q = this.searchQuery().trim().toLowerCase();
    if (!s || !s.recentTransactions) {
      return [];
    }

    return s.recentTransactions.filter((t) => {
      if (instFilter && t.institutionName !== instFilter) {
        return false;
      }
      if (catFilter && this.effectiveCategory(t) !== catFilter) {
        return false;
      }
      if (type === 'inflow' && t.amount <= 0) {
        return false;
      }
      if (type === 'outflow' && t.amount >= 0) {
        return false;
      }
      if (q) {
        const hay =
          `${t.description} ${t.institutionName || ''} ${t.accountName || ''}`.toLowerCase();
        if (!hay.includes(q)) {
          return false;
        }
      }
      return true;
    });
  });

  groupedTransactions = computed<TransactionDayGroup[]>(() => {
    const all = this.filteredTransactions();
    const visible = this.showAllTransactions() ? all : all.slice(0, 10);
    if (visible.length === 0) {
      return [];
    }

    const groups = new Map<string, StoredTransaction[]>();
    for (const txn of visible) {
      const label = this.formatDayGroupLabel(txn.date);
      const list = groups.get(label) ?? [];
      list.push(txn);
      groups.set(label, list);
    }

    return Array.from(groups.entries()).map(([label, items]) => ({ label, items }));
  });

  hasActiveFilters = computed(
    () =>
      Boolean(this.categoryFilter()) ||
      Boolean(this.institutionFilter()) ||
      this.typeFilter() !== 'all' ||
      Boolean(this.searchQuery().trim())
  );

  passkeyWarning = computed(() => this.auth.passkeyWarning());

  constructor(
    private bank: BankService,
    private auth: AuthService,
    private offlineQueue: OfflineQueueService,
    private posthog: PostHogService,
    destroyRef: DestroyRef
  ) {
    this.offlineQueue.replayed$.pipe(takeUntilDestroyed(destroyRef)).subscribe((result) => {
      const hasBankMutation = result.replayed.some(
        (item) =>
          item.url.startsWith('/api/bank/transactions/sync') ||
          item.url.startsWith('/api/bank/enrollments/')
      );
      if (hasBankMutation) {
        this.loadDashboardData();
      }
    });
  }

  dismissPasskeyWarning() {
    this.auth.clearPasskeyWarning();
  }

  ngOnInit() {
    this.loadDashboardData();
  }

  loadDashboardData() {
    this.bank.getNetWorth().subscribe({
      next: (res) => {
        this.netWorth.set(res);
        this.netWorthError.set(false);
        this.lastSyncedAt.set(new Date());
      },
      error: () => {
        this.netWorth.set(null);
        this.netWorthError.set(true);
      },
    });

    this.bank.getDashboardSummary().subscribe({
      next: (res) => {
        this.summary.set(res);
        this.summaryError.set(false);
        this.lastSyncedAt.set(new Date());
      },
      error: () => {
        this.summary.set(null);
        this.summaryError.set(true);
      },
    });
  }

  syncAll() {
    if (!this.bank.syncTransactions) {
      return;
    }
    this.syncing.set(true);
    this.bank.syncTransactions().subscribe({
      next: (res) => {
        this.posthog.capture('bank_transactions_sync_requested', {
          queued: Boolean((res as { queued?: boolean })?.queued),
        });
        this.syncing.set(false);
        if (!(res as { queued?: boolean })?.queued) {
          this.loadDashboardData();
        }
      },
      error: () => {
        this.syncing.set(false);
      },
    });
  }

  toggleInstitution(name: string) {
    const next = new Set(this.collapsedInstitutions());
    if (next.has(name)) {
      next.delete(name);
    } else {
      next.add(name);
    }
    this.collapsedInstitutions.set(next);
  }

  isInstitutionCollapsed(name: string): boolean {
    return this.collapsedInstitutions().has(name);
  }

  clearFilters() {
    this.categoryFilter.set('');
    this.institutionFilter.set('');
    this.typeFilter.set('all');
    this.searchQuery.set('');
  }

  effectiveCategory(txn: StoredTransaction): string {
    return this.categoryOverrides()[txn.id] ?? txn.category ?? 'Uncategorized';
  }

  openTransactionDetail(txn: StoredTransaction) {
    const ref = this.dialog.open(TransactionDetailDialogComponent, {
      width: '440px',
      maxWidth: '92vw',
      data: {
        transaction: { ...txn, category: this.effectiveCategory(txn) },
        categories: this.categoryOptions(),
      },
    });
    ref.afterClosed().subscribe((newCategory?: string) => {
      if (newCategory && newCategory !== this.effectiveCategory(txn)) {
        this.categoryOverrides.update((prev) => ({ ...prev, [txn.id]: newCategory }));
      }
    });
  }

  /** Shared-scale percentage across all months so bar heights are directly comparable. */
  sharedBarPct(value: number): number {
    const max = this.maxMonthlyValue();
    if (max <= 0 || value <= 0) {
      return 0;
    }
    return Math.max(4, (value / max) * 100);
  }

  private formatDayGroupLabel(dateStr: string): string {
    const parsed = new Date(dateStr + 'T00:00:00');
    if (Number.isNaN(parsed.getTime())) {
      return dateStr;
    }
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const target = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());

    if (target.getTime() === today.getTime()) {
      return 'Today';
    }
    if (target.getTime() === yesterday.getTime()) {
      return 'Yesterday';
    }
    return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  readonly getAccountIcon = getAccountIcon;
  readonly getCategoryIcon = getCategoryIcon;
}
