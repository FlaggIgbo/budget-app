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
import {
  TransactionDetailDialogComponent,
  TransactionDetailResult,
} from './transaction-detail-dialog.component';
import { RulesDialogComponent, RulesDialogData } from './rules-dialog.component';
import { RuleService } from '../../services/rule.service';
import { BudgetService, MonthlyBudgetSnapshot } from '../../services/budget.service';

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

const CATEGORY_PALETTE = ['#2563eb', '#0d9488', '#7c3aed', '#d97706', '#db2777', '#64748b'];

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
        <mat-card appearance="outlined" class="section-card net-worth-card">
          <div class="net-worth-header">
            <h2>Net Worth</h2>
            @if (nw.accounts.length === 0) {
              <a mat-flat-button routerLink="/accounts" class="btn-connect-cta">
                <mat-icon>add_link</mat-icon>
                Connect bank or credit card
              </a>
            }
          </div>
          <mat-card-content>
            <div class="net-worth-hero">
              <p
                class="amount tabular-nums"
                [class.positive]="nw.netWorth >= 0"
                [class.negative]="nw.netWorth < 0"
              >
                {{ nw.netWorth | currency }}
              </p>
              <div class="breakdown">
                <div class="breakdown-pill asset-pill">
                  <mat-icon class="pill-icon">arrow_upward</mat-icon>
                  <span class="pill-label">Assets:</span>
                  <strong class="tabular-nums">{{ nw.totalAssets | currency }}</strong>
                </div>
                <div class="breakdown-pill liability-pill">
                  <mat-icon class="pill-icon">arrow_downward</mat-icon>
                  <span class="pill-label">Liabilities:</span>
                  <strong class="tabular-nums">{{ nw.totalLiabilities | currency }}</strong>
                </div>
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
                        <div class="inst-icon">
                          <mat-icon>account_balance</mat-icon>
                        </div>
                        <span class="institution-title">{{ group.institutionName }}</span>
                        <span class="inst-count">{{ group.accounts.length }}</span>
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
                              <div class="account-icon-wrap" [class.is-liability]="!a.isAsset">
                                <mat-icon>{{ getAccountIcon(a.type, a.subtype) }}</mat-icon>
                              </div>
                              <div class="account-main">
                                <span class="account-name">{{ a.name }}</span>
                                <span class="account-meta">
                                  {{ a.subtype || a.type || 'Account' }}
                                  @if (a.lastFour) {
                                    · ···· {{ a.lastFour }}
                                  }
                                </span>
                              </div>
                            </div>
                            <span class="balance tabular-nums" [class.liability]="!a.isAsset">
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
                <mat-icon>account_balance</mat-icon>
                <p class="empty">
                  No bank accounts linked yet. Connect an account to track balances.
                </p>
                <a mat-flat-button routerLink="/accounts" class="empty-cta">
                  <mat-icon>add_link</mat-icon>
                  Connect bank or credit card
                </a>
              </div>
            }
          </mat-card-content>
        </mat-card>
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
              <h2>Cash Flow Summary</h2>
            </div>
            <div class="stats-grid">
              <mat-card appearance="outlined" class="kpi-card">
                <span class="kpi-label">Monthly Income</span>
                <div class="kpi-value tabular-nums">
                  {{ s.quickStats.thisMonthIncome | currency }}
                </div>
                <div class="kpi-trend">
                  @if (s.quickStats.momIncomeChangePct !== null) {
                    <span
                      class="status-pill"
                      [class.status-pill--income]="s.quickStats.momIncomeChangePct >= 0"
                      [class.status-pill--expense]="s.quickStats.momIncomeChangePct < 0"
                    >
                      <mat-icon class="trend-arrow">{{
                        s.quickStats.momIncomeChangePct >= 0 ? 'arrow_upward' : 'arrow_downward'
                      }}</mat-icon>
                      {{ s.quickStats.momIncomeChangePct >= 0 ? '+' : ''
                      }}{{ s.quickStats.momIncomeChangePct | number: '1.1-1' }}% vs last mo
                    </span>
                  } @else {
                    <span class="status-pill status-pill--neutral">
                      vs {{ s.quickStats.lastMonthIncome | currency }} last mo
                    </span>
                  }
                </div>
              </mat-card>

              <mat-card appearance="outlined" class="kpi-card">
                <span class="kpi-label">Monthly Expenses</span>
                <div class="kpi-value tabular-nums">
                  {{ s.quickStats.thisMonthExpenses | currency }}
                </div>
                <div class="kpi-trend">
                  @if (s.quickStats.momExpensesChangePct !== null) {
                    <span
                      class="status-pill"
                      [class.status-pill--income]="s.quickStats.momExpensesChangePct <= 0"
                      [class.status-pill--expense]="s.quickStats.momExpensesChangePct > 0"
                    >
                      <mat-icon class="trend-arrow">{{
                        s.quickStats.momExpensesChangePct > 0 ? 'arrow_upward' : 'arrow_downward'
                      }}</mat-icon>
                      {{ s.quickStats.momExpensesChangePct >= 0 ? '+' : ''
                      }}{{ s.quickStats.momExpensesChangePct | number: '1.1-1' }}% vs last mo
                    </span>
                  } @else {
                    <span class="status-pill status-pill--neutral">
                      vs {{ s.quickStats.lastMonthExpenses | currency }} last mo
                    </span>
                  }
                </div>
              </mat-card>

              <mat-card appearance="outlined" class="kpi-card">
                <span class="kpi-label">Net Saved This Month</span>
                <div
                  class="kpi-value tabular-nums"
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
                    <mat-icon class="trend-arrow">{{
                      monthlyNetSaved() >= 0 ? 'arrow_upward' : 'arrow_downward'
                    }}</mat-icon>
                    {{ savingsRatePct() | number: '1.0-1' }}% savings rate
                  </span>
                </div>
              </mat-card>

              <mat-card appearance="outlined" class="kpi-card">
                <span class="kpi-label">Year to Date Net</span>
                <div class="kpi-value tabular-nums">
                  {{ s.quickStats.ytdIncome - s.quickStats.ytdExpenses | currency }}
                </div>
                <div class="kpi-trend">
                  <span class="status-pill status-pill--neutral">
                    +{{ s.quickStats.ytdIncome | currency }} in · -{{
                      s.quickStats.ytdExpenses | currency
                    }}
                    out
                  </span>
                </div>
              </mat-card>

              @if (budgetSnapshot(); as b) {
                <a routerLink="/budgets" class="kpi-card-link" aria-label="View monthly budgets">
                  <mat-card appearance="outlined" class="kpi-card kpi-card--interactive">
                    <div class="kpi-label-row">
                      <span class="kpi-label">Remaining Budget</span>
                      <mat-icon class="kpi-chevron">chevron_right</mat-icon>
                    </div>
                    <div
                      class="kpi-value tabular-nums"
                      [class.positive-val]="b.summary.remainingBudget >= 0"
                      [class.negative-val]="b.summary.remainingBudget < 0"
                    >
                      {{ b.summary.remainingBudget | currency }}
                    </div>
                    <div class="kpi-trend">
                      @if (b.summary.dailyPace !== null && b.summary.daysLeft !== null) {
                        <span class="status-pill status-pill--neutral tabular-nums">
                          ~{{ b.summary.dailyPace | currency }} / day · {{ b.summary.daysLeft }}d
                          left
                        </span>
                      } @else {
                        <span class="status-pill status-pill--neutral tabular-nums">
                          {{ b.summary.totalNetSpent | currency }} of
                          {{ b.summary.totalBudgeted | currency }} spent
                        </span>
                      }
                    </div>
                  </mat-card>
                </a>
              }
            </div>
          </section>
        }

        <div class="charts-grid">
          <mat-card appearance="outlined" class="section-card income-expenses">
            <mat-card-header>
              <div class="chart-header">
                <div>
                  <mat-card-title>
                    <h2 class="heading-with-icon">
                      <mat-icon class="section-title-icon">bar_chart</mat-icon>
                      Income vs. Expenses
                    </h2>
                  </mat-card-title>
                  <mat-card-subtitle class="subtitle">Shared scale across months</mat-card-subtitle>
                </div>
                <div class="chart-legend" aria-label="Chart legend">
                  <span class="legend-item">
                    <mat-icon class="legend-icon income-icon">north_east</mat-icon>
                    Income
                  </span>
                  <span class="legend-item">
                    <mat-icon class="legend-icon expense-icon">south_east</mat-icon>
                    Expenses
                  </span>
                </div>
              </div>
            </mat-card-header>
            <mat-card-content>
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
            </mat-card-content>
          </mat-card>

          <mat-card appearance="outlined" class="section-card spending-category">
            <mat-card-header>
              <mat-card-title>
                <h2 class="heading-with-icon">
                  <mat-icon class="section-title-icon">donut_large</mat-icon>
                  Spending by Category
                </h2>
              </mat-card-title>
              <mat-card-subtitle class="subtitle">Share of monthly spend</mat-card-subtitle>
            </mat-card-header>
            <mat-card-content>
              @if (categoryBreakdown().length > 0) {
                <div class="category-bars" role="list" aria-label="Category spending breakdown">
                  @for (c of categoryBreakdown(); track c.category) {
                    <div class="cat-row" role="listitem">
                      <span class="cat-name">
                        <span class="category-pill">
                          <span class="cat-color-dot" [style.background]="c.color"></span>
                          <mat-icon class="cat-icon">{{ getCategoryIcon(c.category) }}</mat-icon>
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
                      <span class="cat-pct tabular-nums">{{ c.percent | number: '1.0-0' }}%</span>
                      <span class="cat-amt tabular-nums">{{ c.amount | currency }}</span>
                    </div>
                  }
                </div>
              } @else {
                <div class="empty-state">
                  <mat-icon>donut_large</mat-icon>
                  <p class="empty">No spending data recorded for this month yet.</p>
                  <a mat-flat-button routerLink="/accounts" class="empty-cta">
                    <mat-icon>add_link</mat-icon>
                    Connect bank or credit card
                  </a>
                </div>
              }
            </mat-card-content>
          </mat-card>
        </div>

        <mat-card appearance="outlined" class="section-card recent-transactions">
          <div class="txns-header">
            <div class="txns-title-row">
              <h2 class="heading-with-icon">
                <mat-icon class="section-title-icon">receipt_long</mat-icon>
                Recent Transactions
              </h2>
              <button
                mat-stroked-button
                type="button"
                class="rules-btn"
                (click)="openRulesDialog()"
              >
                <mat-icon>tune</mat-icon>
                <span>Categorization Rules</span>
              </button>
            </div>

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
                              <div class="txn-icon-wrap" [class.is-income]="t.amount > 0">
                                <mat-icon>{{
                                  getCategoryIcon(effectiveCategory(t), t.amount)
                                }}</mat-icon>
                              </div>
                              <div class="txn-main">
                                <span class="txn-desc">{{ t.description }}</span>
                                @if (t.institutionName || t.accountName) {
                                  <span class="txn-account-sub">
                                    {{ t.institutionName || '' }}
                                    @if (t.institutionName && t.accountName) {
                                      ·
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
      @use '@angular/material' as mat;

      /* Main Layout & Breathing Room (24px consistent grid gap) */
      .dashboard {
        padding: 24px 16px 56px;
        max-width: 1040px;
        width: 100%;
        min-width: 0;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: 24px;
      }
      @media (min-width: 641px) {
        .dashboard {
          padding: 32px 24px 64px;
        }
      }

      .dashboard-top-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
      }
      .dashboard-top-row h1 {
        margin: 0;
        font-size: 1.5rem;
        font-weight: 700;
        letter-spacing: -0.025em;
        color: var(--mat-sys-on-surface);
      }
      .updated-meta {
        display: block;
        font-size: 0.8rem;
        color: var(--color-neutral-muted);
        margin-top: 2px;
      }
      .top-actions {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .btn-top-connect,
      .btn-sync {
        min-height: 44px;
        font-weight: 600;
      }
      .spinning {
        animation: spin 1s linear infinite;
      }
      @keyframes spin {
        from {
          transform: rotate(0deg);
        }
        to {
          transform: rotate(360deg);
        }
      }

      .passkey-warning-banner {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.9rem 1.25rem;
        border-radius: 14px;
        background: var(--color-warning-bg);
        border: 1px solid var(--color-warning-border);
        color: var(--color-warning-text);
        flex-wrap: wrap;
      }
      .passkey-warning-banner .warning-icon {
        color: var(--color-warning);
        flex-shrink: 0;
      }
      .passkey-warning-banner .warning-message {
        flex: 1;
        font-size: 0.9rem;
        font-weight: 500;
        line-height: 1.45;
      }
      .passkey-warning-banner .warning-actions {
        display: flex;
        align-items: center;
        gap: 0.35rem;
      }
      .btn-warning-profile {
        color: var(--color-warning-text);
        font-weight: 600;
      }

      /* Outlined Section Cards */
      .section-card {
        padding: 24px;
        min-width: 0;
        background: var(--mat-sys-surface-container-lowest);
        border-radius: 16px;
        border: 1px solid var(--mat-sys-outline-variant);
        box-shadow: none;
      }
      h2 {
        font-size: 1.1rem;
        margin: 0;
        font-weight: 600;
        color: var(--mat-sys-on-surface);
        letter-spacing: -0.015em;
      }
      .net-worth-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
        margin-bottom: 1rem;
      }
      .net-worth-hero {
        padding-bottom: 1.25rem;
      }
      .net-worth-hero .amount {
        font-size: 2.75rem;
        font-weight: 800;
        letter-spacing: -0.03em;
        margin: 0 0 1rem;
        color: var(--mat-sys-on-surface);
      }
      .amount.negative {
        color: var(--color-expense);
      }
      .breakdown {
        display: flex;
        gap: 0.75rem;
        flex-wrap: wrap;
      }
      .breakdown-pill {
        display: inline-flex;
        align-items: center;
        gap: 0.4rem;
        padding: 0.4rem 0.85rem;
        border-radius: 9999px;
        font-size: 0.85rem;
        font-weight: 500;
      }
      .pill-icon {
        font-size: 15px;
        width: 15px;
        height: 15px;
      }
      .asset-pill {
        background: var(--color-income-bg);
        color: var(--color-income-text);
        border: 1px solid var(--color-income-border);
      }
      .liability-pill {
        background: var(--color-expense-bg);
        color: var(--color-expense-text);
        border: 1px solid var(--color-expense-border);
      }
      .pill-label {
        color: var(--mat-sys-on-surface-variant);
      }

      /* Collapsible Institution Groups */
      .institutions-container {
        border-top: 1px solid var(--mat-sys-outline-variant);
        margin-top: 0.75rem;
        padding-top: 1.25rem;
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      .institution-group {
        background: var(--mat-sys-surface-container-low);
        border-radius: 12px;
        padding: 0.5rem 1rem;
      }
      .institution-header {
        width: 100%;
        min-height: 44px;
        background: transparent;
        border: none;
        padding: 0.35rem 0;
        display: flex;
        justify-content: space-between;
        align-items: center;
        cursor: pointer;
        color: inherit;
      }
      .inst-info {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }
      .inst-icon {
        width: 28px;
        height: 28px;
        border-radius: 8px;
        background: var(--mat-sys-surface-container);
        color: var(--mat-sys-on-surface-variant);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .inst-icon mat-icon {
        font-size: 16px;
        width: 16px;
        height: 16px;
      }
      .institution-title {
        font-weight: 600;
        font-size: 0.925rem;
        color: var(--mat-sys-on-surface);
      }
      .inst-count {
        font-size: 0.75rem;
        font-weight: 600;
        padding: 0.1rem 0.45rem;
        border-radius: 999px;
        background: var(--mat-sys-surface-container);
        color: var(--color-neutral-muted);
      }
      .collapse-chevron {
        color: var(--color-neutral-muted);
      }
      .account-list {
        display: flex;
        flex-direction: column;
        padding-bottom: 0.35rem;
      }
      .account-item {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 0.65rem 0.25rem;
        border-top: 1px solid var(--mat-sys-outline-variant);
      }
      .account-leading {
        display: flex;
        align-items: center;
        gap: 0.75rem;
      }
      .account-icon-wrap {
        width: 34px;
        height: 34px;
        border-radius: 8px;
        background: var(--primary-tint-bg);
        color: var(--mat-sys-primary);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .account-icon-wrap.is-liability {
        background: var(--color-expense-bg);
        color: var(--color-expense);
      }
      .account-icon-wrap mat-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
      }
      .account-name {
        font-size: 0.9rem;
        font-weight: 500;
        color: var(--mat-sys-on-surface);
      }
      .account-meta {
        font-size: 0.78rem;
        color: var(--color-neutral-muted);
        display: block;
        text-transform: capitalize;
      }
      .balance {
        font-weight: 600;
        font-size: 0.95rem;
        color: var(--mat-sys-on-surface);
      }
      .balance.liability {
        color: var(--color-expense);
      }

      /* KPI Cards */
      .quick-stats {
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .stats-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
        gap: 24px;
      }
      .kpi-card {
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 20px 24px;
        background: var(--mat-sys-surface-container-lowest);
        border: 1px solid var(--mat-sys-outline-variant);
        border-radius: 16px;
        box-shadow: none;
      }
      .kpi-card-link {
        text-decoration: none;
        color: inherit;
        display: flex;
      }
      .kpi-card--interactive {
        width: 100%;
        cursor: pointer;
        transition:
          border-color 140ms ease,
          background-color 140ms ease;
      }
      .kpi-card--interactive:hover {
        border-color: var(--mat-sys-primary);
      }
      .kpi-label-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .kpi-chevron {
        font-size: 18px;
        width: 18px;
        height: 18px;
        color: var(--mat-sys-on-surface-variant);
      }
      .kpi-label {
        font-size: 0.75rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--color-neutral-muted);
      }
      .kpi-value {
        font-size: 1.75rem;
        font-weight: 700;
        letter-spacing: -0.025em;
        line-height: 1.15;
        color: var(--mat-sys-on-surface);
      }
      .kpi-value.positive-val {
        color: var(--color-income);
      }
      .kpi-value.negative-val {
        color: var(--color-expense);
      }
      .kpi-trend {
        display: flex;
        align-items: center;
      }
      .trend-arrow {
        font-size: 14px;
        width: 14px;
        height: 14px;
      }

      /* Charts Grid */
      .charts-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr));
        gap: 24px;
      }
      .heading-with-icon {
        display: inline-flex;
        align-items: center;
        gap: 0.45rem;
        margin: 0;
      }
      .section-title-icon {
        font-size: 20px;
        width: 20px;
        height: 20px;
        color: var(--mat-sys-primary);
      }
      .chart-header {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        width: 100%;
        gap: 12px;
        flex-wrap: wrap;
      }
      .subtitle {
        color: var(--color-neutral-muted);
        font-size: 0.85rem;
        margin-top: 0.25rem;
      }
      .chart-legend {
        display: flex;
        gap: 0.85rem;
        font-size: 0.8rem;
        color: var(--color-neutral-muted);
      }
      .legend-item {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
      }
      .legend-icon {
        font-size: 15px;
        width: 15px;
        height: 15px;
      }
      .income-icon {
        color: var(--color-income);
      }
      .expense-icon {
        color: var(--color-expense);
      }

      /* Grouped Columns Chart (Shared Scale) */
      .grouped-columns {
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(48px, 1fr);
        gap: 12px;
        align-items: end;
        padding-top: 16px;
        overflow-x: auto;
      }
      .col-group {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
      }
      .col-bars {
        display: flex;
        align-items: flex-end;
        gap: 6px;
        height: 140px;
        width: 100%;
        justify-content: center;
        border-bottom: 1px solid var(--mat-sys-outline-variant);
        padding-bottom: 4px;
      }
      .col-bar-slot {
        width: 14px;
        height: 100%;
        display: flex;
        align-items: flex-end;
        background: var(--mat-sys-surface-container);
        border-radius: 6px 6px 2px 2px;
        overflow: hidden;
      }
      .col-bar {
        width: 100%;
        border-radius: 6px 6px 0 0;
        transition: height 0.25s ease-out;
      }
      .col-bar.income {
        background: var(--color-income);
      }
      .col-bar.expense {
        background: var(--color-expense);
      }
      .col-month {
        font-size: 0.78rem;
        font-weight: 500;
        color: var(--mat-sys-on-surface-variant);
      }
      .col-net {
        font-size: 0.72rem;
        font-weight: 600;
      }
      .col-net.income {
        color: var(--color-income);
      }
      .col-net.expense {
        color: var(--color-expense);
      }

      /* Category Breakdown */
      .category-bars {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        margin-top: 1rem;
      }
      .cat-row {
        display: flex;
        align-items: center;
        gap: 0.75rem;
      }
      .cat-name {
        width: 9.5rem;
        display: inline-flex;
        align-items: center;
      }
      .category-pill {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
        padding: 0.2rem 0.6rem;
        border-radius: 9999px;
        font-size: 0.78rem;
        font-weight: 500;
        color: var(--mat-sys-on-surface-variant);
        background: var(--mat-sys-surface-container);
        border: 1px solid var(--mat-sys-outline-variant);
        white-space: nowrap;
        max-width: 100%;
      }
      .category-pill span {
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cat-color-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .category-pill.is-income {
        color: var(--color-income-text);
        background: var(--color-income-bg);
        border-color: var(--color-income-border);
      }
      .category-pill.is-income .cat-icon {
        color: var(--color-income);
      }
      .cat-icon {
        font-size: 15px;
        width: 15px;
        height: 15px;
        color: var(--color-neutral-muted);
        flex-shrink: 0;
      }
      .cat-progress-wrap {
        flex: 1;
      }
      .cat-progress-wrap mat-progress-bar {
        border-radius: 9999px;
        overflow: hidden;
        @include mat.progress-bar-overrides(
          (
            track-height: 8px,
            active-indicator-height: 8px,
            track-shape: 9999px,
            track-color: var(--mat-sys-surface-container),
          )
        );
      }
      .cat-pct {
        width: 2.5rem;
        font-size: 0.78rem;
        color: var(--color-neutral-muted);
        text-align: right;
      }
      .cat-amt {
        width: 4.75rem;
        font-size: 0.85rem;
        font-weight: 600;
        text-align: right;
        color: var(--mat-sys-on-surface);
      }

      /* Transactions Ledger */
      .txns-header {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        width: 100%;
        margin-bottom: 1rem;
      }
      .txns-title-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: 100%;
      }
      .rules-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 0.85rem;
        font-weight: 500;
        height: 32px;
        border-radius: 16px;
      }
      .filter-bar {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
        width: 100%;
      }
      .search-field {
        width: 240px;
        font-size: 0.85rem;
      }
      @media (max-width: 640px) {
        .search-field {
          width: 100%;
        }
      }
      .day-groups {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
      }
      .day-header {
        font-size: 0.78rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--color-neutral-muted);
        margin-bottom: 0.35rem;
      }
      .table-scroll-container {
        width: 100%;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
      }
      .ledger-table {
        width: 100%;
        min-width: 600px;
        border-collapse: collapse;
        @include mat.table-overrides(
          (
            background-color: transparent,
            row-item-outline-color: var(--mat-sys-outline-variant),
            row-item-outline-width: 1px,
            header-headline-color: var(--color-neutral-muted),
            row-item-label-text-color: var(--mat-sys-on-surface),
          )
        );
      }
      .ledger-table .mat-mdc-header-cell,
      .ledger-table .mat-mdc-cell {
        border-left: none;
        border-right: none;
        padding-left: 12px;
        padding-right: 12px;
      }
      .ledger-table .mat-mdc-header-cell:first-child,
      .ledger-table .mat-mdc-cell:first-child {
        padding-left: 4px;
      }
      .ledger-table .mat-mdc-header-cell:last-child,
      .ledger-table .mat-mdc-cell:last-child {
        padding-right: 4px;
      }
      .ledger-table .mat-mdc-header-cell {
        font-size: 0.72rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }
      .ledger-row {
        transition: background-color 0.15s ease-in-out;
      }
      .ledger-row--interactive {
        cursor: pointer;
      }
      .ledger-row:hover {
        background-color: var(--mat-sys-surface-container-low);
      }
      .col-left {
        text-align: left;
      }
      .col-center {
        text-align: center;
      }
      .col-right {
        text-align: right;
      }
      .txn-merchant-cell {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 4px 0;
      }
      .txn-icon-wrap {
        width: 32px;
        height: 32px;
        border-radius: 8px;
        background: var(--color-expense-bg);
        color: var(--color-expense);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .txn-icon-wrap.is-income {
        background: var(--color-income-bg);
        color: var(--color-income);
      }
      .txn-icon-wrap mat-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
      }
      .txn-main {
        display: flex;
        flex-direction: column;
        gap: 0.1rem;
      }
      .txn-desc {
        font-weight: 600;
        font-size: 0.875rem;
        color: var(--mat-sys-on-surface);
      }
      .txn-account-sub {
        font-size: 0.75rem;
        color: var(--color-neutral-muted);
      }
      .txn-date {
        font-size: 0.8rem;
        color: var(--color-neutral-muted);
        white-space: nowrap;
      }
      .txn-amt {
        font-weight: 600;
        font-size: 0.9rem;
        white-space: nowrap;
      }
      .txn-amt.income {
        color: var(--color-income);
      }
      .txn-amt.expense {
        color: var(--mat-sys-on-surface);
      }
      .view-all-row {
        display: flex;
        justify-content: center;
        padding-top: 16px;
      }
      .btn-view-all {
        min-height: 44px;
        font-weight: 600;
      }

      /* Error, Empty & Skeleton States */
      .error-card-body {
        display: flex;
        align-items: center;
        gap: 16px;
        flex-wrap: wrap;
      }
      .error-icon {
        color: var(--color-expense);
        font-size: 28px;
        width: 28px;
        height: 28px;
      }
      .error-copy {
        flex: 1;
        min-width: 180px;
      }
      .error-copy strong {
        display: block;
        color: var(--mat-sys-on-surface);
        margin-bottom: 2px;
      }
      .error-copy .error {
        margin: 0;
        color: var(--color-neutral-muted);
        font-size: 0.875rem;
      }
      .btn-retry {
        min-height: 44px;
        font-weight: 600;
      }
      .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        gap: 0.75rem;
        padding: 2.5rem 1rem;
        color: var(--color-neutral-muted);
      }
      .empty-state mat-icon {
        font-size: 36px;
        width: 36px;
        height: 36px;
      }
      .empty {
        color: var(--color-neutral-muted);
        margin: 0;
        font-size: 0.9rem;
      }
      .empty-cta {
        margin-top: 0.25rem;
        min-height: 44px;
        font-weight: 600;
      }
      .skeleton-row {
        display: flex;
        gap: 12px;
        margin-top: 16px;
      }
    `,
  ],
})
export class DashboardComponent implements OnInit {
  private readonly dialog = inject(MatDialog);
  private readonly ruleService = inject(RuleService);
  private readonly budgetService = inject(BudgetService);

  readonly displayedColumns = ['date', 'description', 'category', 'status', 'amount'];
  netWorth = signal<NetWorthResponse | null>(null);
  netWorthError = signal(false);
  summary = signal<DashboardSummaryResponse | null>(null);
  budgetSnapshot = signal<MonthlyBudgetSnapshot | null>(null);
  summaryError = signal(false);
  categoryFilter = signal<string>('');
  institutionFilter = signal<string>('');
  typeFilter = signal<'all' | 'inflow' | 'outflow'>('all');
  searchQuery = signal<string>('');
  showAllTransactions = signal(false);
  syncing = signal(false);
  lastSyncedAt = signal<Date | null>(null);
  collapsedInstitutions = signal<Set<string>>(new Set());
  canonicalCategories = signal<string[]>([]);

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

    this.bank.getCategories?.().subscribe({
      next: (res) => {
        if (Array.isArray(res?.categories)) {
          this.canonicalCategories.set(res.categories);
        }
      },
      error: () => {
        // Keep existing categories if request fails
      },
    });

    this.budgetService.getMonthlyBudget?.().subscribe({
      next: (res) => {
        this.budgetSnapshot.set(res);
      },
      error: () => {
        this.budgetSnapshot.set(null);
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
    return txn.category ?? 'Other';
  }

  openTransactionDetail(txn: StoredTransaction) {
    const choices =
      this.canonicalCategories().length > 0 ? this.canonicalCategories() : this.categoryOptions();
    const ref = this.dialog.open(TransactionDetailDialogComponent, {
      width: '440px',
      maxWidth: '92vw',
      data: {
        transaction: { ...txn, category: this.effectiveCategory(txn) },
        categories: choices,
      },
    });
    ref.afterClosed().subscribe((result?: TransactionDetailResult) => {
      if (!result || txn.pending) {
        return;
      }

      if (result.action === 'create_rule' && result.rulePrefill) {
        this.openRulesDialog({
          prefill: {
            merchant: result.rulePrefill.merchant,
            rawDescription: result.rulePrefill.rawDescription,
            amount: result.rulePrefill.amount,
            category: result.rulePrefill.category,
          },
        });
        return;
      }

      const patch: { category?: string; description?: string } = {};
      if (result.category && result.category !== this.effectiveCategory(txn)) {
        patch.category = result.category;
      }
      if (result.description && result.description !== txn.description) {
        patch.description = result.description;
      }
      if (!patch.category && !patch.description) {
        return;
      }

      this.bank.updateTransaction?.(txn.id, patch).subscribe({
        next: (updated) => {
          this.summary.update((current) => {
            if (!current) {
              return current;
            }
            return {
              ...current,
              recentTransactions: current.recentTransactions.map((item) =>
                item.id === txn.id ? { ...item, ...updated } : item
              ),
            };
          });
          this.loadDashboardData();
        },
      });
    });
  }

  openRulesDialog(data: RulesDialogData = {}) {
    const ref = this.dialog.open(RulesDialogComponent, {
      width: '600px',
      maxWidth: '95vw',
      data: {
        ...data,
        categories: data.categories || this.canonicalCategories(),
      },
    });

    ref.afterClosed().subscribe((result?: { hasChanges: boolean }) => {
      if (result?.hasChanges) {
        this.loadDashboardData();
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
