import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import {
  BUDGETABLE_CATEGORIES,
  BudgetService,
  CategoryBudgetStatus,
  MonthlyBudgetSnapshot,
} from '../../services/budget.service';
import { PushNotificationService } from '../../services/push-notification.service';
import { getCategoryIcon } from '../../utils/material-icons.util';
import {
  BudgetDialogComponent,
  BudgetDialogData,
  BudgetDialogResult,
} from './budget-dialog.component';

function formatYearMonth(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function shiftYearMonth(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split('-');
  const year = Number(yStr);
  const monthIndex = Number(mStr) - 1 + delta;
  const next = new Date(year, monthIndex, 1);
  return formatYearMonth(next);
}

function formatMonthLabel(ym: string): string {
  const [yStr, mStr] = ym.split('-');
  const date = new Date(Number(yStr), Number(mStr) - 1, 1);
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(date);
}

function formatShortMonth(ym: string): string {
  const [yStr, mStr] = ym.split('-');
  const date = new Date(Number(yStr), Number(mStr) - 1, 1);
  return new Intl.DateTimeFormat('en-US', { month: 'short' }).format(date);
}

const ALERTS_PROMPT_DISMISSED_KEY = 'budget-app:budget-alerts-prompt-dismissed';

function readAlertsPromptDismissed(): boolean {
  if (typeof localStorage === 'undefined') {
    return false;
  }
  try {
    return localStorage.getItem(ALERTS_PROMPT_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

@Component({
  selector: 'app-budgets',
  standalone: true,
  imports: [
    CommonModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatDialogModule,
    MatTooltipModule,
  ],
  template: `
    <div class="budgets-page">
      <header class="budgets-header">
        <div class="header-copy">
          <h1>Budgets</h1>
          <p class="header-subtitle">Monthly targets with automatic leftover rollover</p>
        </div>

        <div class="header-controls">
          <div class="month-stepper" role="group" aria-label="Select budget month">
            <button
              mat-icon-button
              type="button"
              aria-label="Previous month"
              (click)="changeMonth(-1)"
            >
              <mat-icon>chevron_left</mat-icon>
            </button>
            <span class="month-label">{{ monthLabel() }}</span>
            <button mat-icon-button type="button" aria-label="Next month" (click)="changeMonth(1)">
              <mat-icon>chevron_right</mat-icon>
            </button>
          </div>

          @if (!isCurrentMonth()) {
            <button mat-stroked-button type="button" class="btn-today" (click)="jumpToToday()">
              Today
            </button>
          }

          <button
            mat-flat-button
            type="button"
            class="btn-add-budget"
            [disabled]="availableCategoriesToAdd().length === 0"
            (click)="openAddDialog()"
          >
            <mat-icon>add</mat-icon>
            Add Budget
          </button>
        </div>
      </header>

      @if (showAlertsPrompt()) {
        <mat-card
          appearance="outlined"
          class="section-card budget-alerts-prompt"
          role="region"
          aria-label="Enable budget alerts"
        >
          <mat-card-content class="alerts-prompt-body">
            <mat-icon class="alerts-prompt-icon" aria-hidden="true">notifications_active</mat-icon>
            <div class="alerts-copy">
              <strong>Turn on budget alerts</strong>
              <p>{{ alertsPromptBody() }}</p>
              @if (pushService.error(); as pushErr) {
                <p class="alerts-error">{{ pushErr }}</p>
              }
            </div>
            <div class="alerts-actions">
              @if (pushService.permission() !== 'denied') {
                <button
                  mat-flat-button
                  type="button"
                  class="btn-enable-alerts"
                  (click)="enableBudgetAlerts()"
                  [disabled]="pushService.loading()"
                >
                  <mat-icon>notifications</mat-icon>
                  {{ pushService.loading() ? 'Enabling…' : 'Enable alerts' }}
                </button>
              }
              <button
                mat-stroked-button
                type="button"
                class="btn-dismiss-alerts"
                (click)="dismissAlertsPrompt()"
              >
                Not now
              </button>
            </div>
          </mat-card-content>
        </mat-card>
      }

      @if (error()) {
        <mat-card appearance="outlined" class="section-card error-card" role="alert">
          <mat-card-content class="error-card-body">
            <mat-icon class="error-icon">cloud_off</mat-icon>
            <div class="error-copy">
              <strong>Could not load budgets</strong>
              <p>{{ error() }}</p>
            </div>
            <button mat-stroked-button type="button" (click)="loadBudget()">
              <mat-icon>refresh</mat-icon>
              Retry
            </button>
          </mat-card-content>
        </mat-card>
      } @else if (loading() && !snapshot()) {
        <mat-card appearance="outlined" class="section-card skeleton-card" aria-busy="true">
          <div class="skeleton-line skeleton-line--sm"></div>
          <div class="skeleton-line skeleton-line--lg"></div>
          <div class="skeleton-bar"></div>
        </mat-card>
      } @else {
        @if (snapshot(); as data) {
          <!-- Hero Remaining Budget Summary Card -->
          <mat-card appearance="outlined" class="section-card hero-card">
            <mat-card-content>
              <div class="hero-top">
                <div>
                  <span class="hero-eyebrow">Remaining Budget</span>
                  <div
                    class="hero-amount tabular-nums"
                    [class.amount--over]="data.summary.remainingBudget < 0"
                    [class.amount--positive]="data.summary.remainingBudget >= 0"
                  >
                    {{ data.summary.remainingBudget | currency }}
                  </div>
                </div>

                @if (data.summary.daysLeft !== null && data.summary.dailyPace !== null) {
                  <div class="pace-pill tabular-nums">
                    <mat-icon>schedule</mat-icon>
                    <span>
                      ~{{ data.summary.dailyPace | currency }} / day · {{ data.summary.daysLeft }}
                      {{ data.summary.daysLeft === 1 ? 'day' : 'days' }} left
                    </span>
                  </div>
                }
              </div>

              <div class="overall-bar-wrap">
                <div
                  class="progress-track progress-track--lg"
                  role="progressbar"
                  [attr.aria-valuenow]="overallSpendPct()"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  aria-label="Overall budget spent"
                >
                  <div
                    class="progress-fill"
                    [class.fill--ok]="overallSpendPct() < 80"
                    [class.fill--warn]="overallSpendPct() >= 80 && overallSpendPct() <= 100"
                    [class.fill--over]="data.summary.remainingBudget < 0"
                    [style.width.%]="clampedOverallSpendPct()"
                  ></div>
                  @if (monthPaceTickPct(); as tickPct) {
                    <div
                      class="pace-tick"
                      [style.left.%]="tickPct"
                      matTooltip="Today's calendar pace"
                    ></div>
                  }
                </div>
              </div>

              <div class="hero-breakdown">
                <div class="breakdown-item">
                  <span class="breakdown-label">Budgeted</span>
                  <div class="breakdown-value-row">
                    <strong class="tabular-nums">{{
                      data.summary.totalBudgeted | currency
                    }}</strong>
                    @if (data.summary.totalCarryOver > 0) {
                      <span class="micro-badge micro-badge--rollover tabular-nums">
                        +{{ data.summary.totalCarryOver | currency }} rollover
                      </span>
                    }
                  </div>
                </div>

                <div class="breakdown-item">
                  <span class="breakdown-label">Net Spent</span>
                  <div class="breakdown-value-row">
                    <strong class="tabular-nums">{{
                      data.summary.totalNetSpent | currency
                    }}</strong>
                    @if (data.summary.unbudgetedNetSpent > 0) {
                      <span class="micro-badge micro-badge--neutral tabular-nums">
                        incl. {{ data.summary.unbudgetedNetSpent | currency }} unbudgeted
                      </span>
                    }
                  </div>
                </div>

                <div class="breakdown-item">
                  <span class="breakdown-label">Remaining</span>
                  <div class="breakdown-value-row">
                    <strong
                      class="tabular-nums"
                      [class.amount--over]="data.summary.remainingBudget < 0"
                    >
                      {{ data.summary.remainingBudget | currency }}
                    </strong>
                  </div>
                </div>
              </div>
            </mat-card-content>
          </mat-card>

          <!-- Budgeted Categories List -->
          <mat-card appearance="outlined" class="section-card categories-card">
            <div class="card-section-header">
              <h2>Category Budgets</h2>
              <span class="section-count">{{ data.categories.length }} budgeted</span>
            </div>

            @if (data.categories.length === 0) {
              <div class="empty-state">
                <mat-icon>pie_chart_outline</mat-icon>
                <p>
                  No monthly category targets set yet. Add a budget to track spending and carry over
                  unused leftovers automatically.
                </p>
                <button mat-flat-button type="button" (click)="openAddDialog()">
                  <mat-icon>add</mat-icon>
                  Add your first budget
                </button>
              </div>
            } @else {
              <div class="category-rows">
                @for (item of data.categories; track item.category) {
                  <button
                    type="button"
                    class="category-row"
                    (click)="openEditDialog(item)"
                    [attr.aria-label]="'Edit ' + item.category + ' budget'"
                  >
                    <div class="row-leading">
                      <div class="cat-icon-wrap">
                        <mat-icon>{{ getCategoryIcon(item.category) }}</mat-icon>
                      </div>
                      <div class="cat-meta">
                        <span class="cat-name">{{ item.category }}</span>
                        <div class="cat-badges">
                          @if (item.carryOver > 0) {
                            <span class="micro-badge micro-badge--rollover tabular-nums">
                              +{{ item.carryOver | currency }} rollover
                            </span>
                          }
                          @if (item.isOverride) {
                            <span
                              class="micro-badge micro-badge--override"
                              [matTooltip]="
                                item.defaultTarget !== null
                                  ? 'Default: ' + (item.defaultTarget | currency) + '/mo'
                                  : 'One-time monthly budget'
                              "
                            >
                              {{ shortMonthLabel() }} only
                            </span>
                          }
                        </div>
                      </div>
                    </div>

                    <div class="row-progress">
                      <div class="progress-track">
                        <div
                          class="progress-fill"
                          [class.fill--ok]="categoryFillState(item) === 'ok'"
                          [class.fill--warn]="categoryFillState(item) === 'warn'"
                          [class.fill--over]="categoryFillState(item) === 'over'"
                          [style.width.%]="categoryFillPct(item)"
                        ></div>
                      </div>
                      @if (item.netSpent < 0) {
                        <span class="refund-credit-note tabular-nums">
                          +{{ -item.netSpent | currency }} refund credit
                        </span>
                      }
                    </div>

                    <div class="row-numbers tabular-nums">
                      <div class="spent-of-total">
                        <span>{{ item.netSpent | currency }}</span>
                        <span class="muted"> / {{ item.target + item.carryOver | currency }}</span>
                      </div>
                      <div
                        class="available-label"
                        [class.available--over]="item.available < 0"
                        [class.available--ok]="item.available >= 0"
                      >
                        @if (item.available >= 0) {
                          {{ item.available | currency }} left
                        } @else {
                          {{ -item.available | currency }} over
                        }
                      </div>
                    </div>

                    <mat-icon class="row-chevron">chevron_right</mat-icon>
                  </button>
                }
              </div>
            }
          </mat-card>

          <!-- Unbudgeted Spending Card -->
          @if (data.unbudgeted.length > 0) {
            <mat-card appearance="outlined" class="section-card unbudgeted-card">
              <div class="card-section-header">
                <div>
                  <h2>Unbudgeted Spending</h2>
                  <p class="section-hint">Counts against your top-level Remaining Budget</p>
                </div>
                <strong class="unbudgeted-total tabular-nums">
                  {{ data.summary.unbudgetedNetSpent | currency }}
                </strong>
              </div>

              <div class="unbudgeted-rows">
                @for (item of data.unbudgeted; track item.category) {
                  <div class="unbudgeted-row">
                    <div class="row-leading">
                      <div class="cat-icon-wrap cat-icon-wrap--muted">
                        <mat-icon>{{ getCategoryIcon(item.category) }}</mat-icon>
                      </div>
                      <span class="cat-name">{{ item.category }}</span>
                    </div>

                    <div class="unbudgeted-actions">
                      <span class="unbudgeted-amt tabular-nums">{{
                        item.netSpent | currency
                      }}</span>
                      <button
                        mat-stroked-button
                        type="button"
                        class="btn-set-budget"
                        (click)="openAddDialog(item.category)"
                      >
                        Set Budget
                      </button>
                    </div>
                  </div>
                }
              </div>
            </mat-card>
          }
        }
      }
    </div>
  `,
  styles: [
    `
      .budget-alerts-prompt {
        border-color: var(--mat-sys-primary, #6750a4);
      }

      .alerts-prompt-body {
        display: flex;
        align-items: center;
        gap: 14px;
        flex-wrap: wrap;
      }

      .alerts-prompt-icon {
        color: var(--mat-sys-primary, #6750a4);
      }

      .alerts-copy {
        flex: 1 1 260px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .alerts-copy p {
        margin: 0;
        font-size: 13px;
        opacity: 0.75;
      }

      .alerts-copy .alerts-error {
        color: #b3261e;
        opacity: 1;
      }

      .alerts-actions {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }

      .budgets-page {
        display: flex;
        flex-direction: column;
        gap: 20px;
        max-width: 1040px;
        margin: 0 auto;
        padding: 24px 16px 40px;
      }

      .budgets-header {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 16px;
      }

      .header-copy h1 {
        margin: 0;
        font-size: 1.75rem;
        font-weight: 700;
        letter-spacing: -0.02em;
        color: var(--mat-sys-on-surface);
      }

      .header-subtitle {
        margin: 4px 0 0;
        font-size: 0.9rem;
        color: var(--mat-sys-on-surface-variant);
      }

      .header-controls {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
      }

      .month-stepper {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 6px;
        border-radius: 999px;
        border: 1px solid var(--mat-sys-outline-variant);
        background: var(--card-bg);
      }

      .month-label {
        min-width: 132px;
        text-align: center;
        font-weight: 600;
        font-size: 0.9rem;
        color: var(--mat-sys-on-surface);
      }

      .section-card {
        padding: 20px 24px;
      }

      .hero-top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 12px;
      }

      .hero-eyebrow {
        font-size: 0.8rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--mat-sys-on-surface-variant);
      }

      .hero-amount {
        font-size: 2.35rem;
        font-weight: 700;
        letter-spacing: -0.03em;
        line-height: 1.15;
        margin-top: 4px;
      }

      .amount--positive {
        color: var(--mat-sys-on-surface);
      }

      .amount--over {
        color: var(--mat-sys-error);
      }

      .pace-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        border-radius: 999px;
        background: var(--mat-sys-primary-container);
        color: var(--mat-sys-on-primary-container);
        font-size: 0.85rem;
        font-weight: 600;
      }

      .pace-pill mat-icon {
        font-size: 16px;
        width: 16px;
        height: 16px;
      }

      .overall-bar-wrap {
        margin: 18px 0 20px;
      }

      .progress-track {
        position: relative;
        height: 8px;
        border-radius: 999px;
        background: var(--mat-sys-surface-container-high);
        overflow: visible;
      }

      .progress-track--lg {
        height: 10px;
      }

      .progress-fill {
        height: 100%;
        border-radius: 999px;
        transition: width 220ms ease;
      }

      .fill--ok {
        background: var(--mat-sys-primary);
      }

      .fill--warn {
        background: #d97706;
      }

      .fill--over {
        background: var(--mat-sys-error);
      }

      .pace-tick {
        position: absolute;
        top: -4px;
        bottom: -4px;
        width: 2px;
        border-radius: 2px;
        background: var(--mat-sys-on-surface);
        opacity: 0.55;
      }

      .hero-breakdown {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 16px;
        padding-top: 16px;
        border-top: 1px solid var(--mat-sys-outline-variant);
      }

      .breakdown-item {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .breakdown-label {
        font-size: 0.8rem;
        color: var(--mat-sys-on-surface-variant);
      }

      .breakdown-value-row {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        font-size: 1rem;
      }

      .micro-badge {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 0.72rem;
        font-weight: 600;
        line-height: 1.4;
      }

      .micro-badge--rollover {
        background: rgba(16, 185, 129, 0.14);
        color: #059669;
      }

      .micro-badge--override {
        background: var(--mat-sys-primary-container);
        color: var(--mat-sys-on-primary-container);
      }

      .micro-badge--neutral {
        background: var(--mat-sys-surface-container);
        color: var(--mat-sys-on-surface-variant);
      }

      .card-section-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 14px;
      }

      .card-section-header h2 {
        margin: 0;
        font-size: 1.05rem;
        font-weight: 600;
        color: var(--mat-sys-on-surface);
      }

      .section-count,
      .section-hint {
        margin: 2px 0 0;
        font-size: 0.82rem;
        color: var(--mat-sys-on-surface-variant);
      }

      .category-rows {
        display: flex;
        flex-direction: column;
      }

      .category-row {
        display: grid;
        grid-template-columns: minmax(180px, 1.4fr) minmax(120px, 1.2fr) minmax(140px, 0.9fr) 24px;
        align-items: center;
        gap: 16px;
        width: 100%;
        padding: 14px 8px;
        border: none;
        border-top: 1px solid var(--mat-sys-outline-variant);
        background: transparent;
        text-align: left;
        cursor: pointer;
        border-radius: 10px;
        transition: background-color 140ms ease;
      }

      .category-row:first-child {
        border-top: none;
      }

      .category-row:hover {
        background: var(--mat-sys-surface-container);
      }

      .row-leading {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
      }

      .cat-icon-wrap {
        width: 38px;
        height: 38px;
        border-radius: 10px;
        background: var(--mat-sys-primary-container);
        color: var(--mat-sys-on-primary-container);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }

      .cat-icon-wrap--muted {
        background: var(--mat-sys-surface-container);
        color: var(--mat-sys-on-surface-variant);
      }

      .cat-meta {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }

      .cat-name {
        font-weight: 600;
        font-size: 0.94rem;
        color: var(--mat-sys-on-surface);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .cat-badges {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }

      .row-progress {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .refund-credit-note {
        font-size: 0.75rem;
        font-weight: 600;
        color: #059669;
      }

      .row-numbers {
        text-align: right;
      }

      .spent-of-total {
        font-size: 0.82rem;
        color: var(--mat-sys-on-surface);
      }

      .muted {
        color: var(--mat-sys-on-surface-variant);
      }

      .available-label {
        font-size: 0.92rem;
        font-weight: 600;
        margin-top: 2px;
      }

      .available--ok {
        color: var(--mat-sys-on-surface);
      }

      .available--over {
        color: var(--mat-sys-error);
      }

      .row-chevron {
        color: var(--mat-sys-on-surface-variant);
        font-size: 20px;
        width: 20px;
        height: 20px;
      }

      .unbudgeted-total {
        font-size: 1rem;
        color: var(--mat-sys-on-surface);
      }

      .unbudgeted-rows {
        display: flex;
        flex-direction: column;
      }

      .unbudgeted-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 4px;
        border-top: 1px solid var(--mat-sys-outline-variant);
      }

      .unbudgeted-row:first-child {
        border-top: none;
      }

      .unbudgeted-actions {
        display: flex;
        align-items: center;
        gap: 12px;
      }

      .unbudgeted-amt {
        font-weight: 600;
        font-size: 0.94rem;
      }

      .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: 12px;
        padding: 36px 16px;
        color: var(--mat-sys-on-surface-variant);
      }

      .empty-state mat-icon {
        font-size: 40px;
        width: 40px;
        height: 40px;
        opacity: 0.6;
      }

      .empty-state p {
        max-width: 420px;
        margin: 0;
      }

      .error-card-body {
        display: flex;
        align-items: center;
        gap: 14px;
      }

      .error-icon {
        color: var(--mat-sys-error);
      }

      .error-copy {
        flex: 1;
      }

      .error-copy p {
        margin: 2px 0 0;
        font-size: 0.85rem;
        color: var(--mat-sys-on-surface-variant);
      }

      .skeleton-card {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .skeleton-line {
        border-radius: 8px;
        background: var(--mat-sys-surface-container-high);
      }

      .skeleton-line--sm {
        width: 140px;
        height: 16px;
      }

      .skeleton-line--lg {
        width: 220px;
        height: 36px;
      }

      .skeleton-bar {
        width: 100%;
        height: 10px;
        border-radius: 999px;
        background: var(--mat-sys-surface-container-high);
      }

      @media (max-width: 720px) {
        .section-card {
          padding: 16px;
        }

        .hero-breakdown {
          grid-template-columns: 1fr;
          gap: 10px;
        }

        .category-row {
          grid-template-columns: 1fr auto;
          gap: 10px;
        }

        .row-progress {
          grid-column: 1 / -1;
          order: 3;
        }

        .row-chevron {
          display: none;
        }
      }
    `,
  ],
})
export class BudgetsComponent implements OnInit {
  private readonly budgetService = inject(BudgetService);
  private readonly dialog = inject(MatDialog);
  readonly pushService = inject(PushNotificationService);

  readonly getCategoryIcon = getCategoryIcon;

  readonly currentMonthKey = formatYearMonth(new Date());
  readonly selectedMonth = signal<string>(this.currentMonthKey);
  readonly snapshot = signal<MonthlyBudgetSnapshot | null>(null);
  readonly loading = signal<boolean>(false);
  readonly error = signal<string | null>(null);
  readonly alertsPromptDismissed = signal<boolean>(readAlertsPromptDismissed());

  readonly monthLabel = computed(() => formatMonthLabel(this.selectedMonth()));
  readonly shortMonthLabel = computed(() => formatShortMonth(this.selectedMonth()));
  readonly isCurrentMonth = computed(() => this.selectedMonth() === this.currentMonthKey);

  readonly availableCategoriesToAdd = computed(() => {
    const budgeted = new Set((this.snapshot()?.categories ?? []).map((c) => c.category));
    return BUDGETABLE_CATEGORIES.filter((cat) => !budgeted.has(cat));
  });

  readonly overallSpendPct = computed(() => {
    const summary = this.snapshot()?.summary;
    if (!summary || summary.totalBudgeted <= 0) {
      return 0;
    }
    return Math.round((summary.totalNetSpent / summary.totalBudgeted) * 100);
  });

  readonly clampedOverallSpendPct = computed(() => {
    return Math.max(0, Math.min(100, this.overallSpendPct()));
  });

  // Prompt for push notifications once the user actually has a target to alert on.
  // Without a subscription the 80%/100% alerts are claimed in the ledger but never reach a
  // human, so the acceptance criterion can be met while the user hears nothing.
  readonly showAlertsPrompt = computed(() => {
    const hasTargets = (this.snapshot()?.categories ?? []).length > 0;
    if (!hasTargets || this.alertsPromptDismissed()) {
      return false;
    }
    if (!this.pushService.isSupported()) {
      return false;
    }
    return this.pushService.permission() !== 'granted';
  });

  readonly alertsPromptBody = computed(() =>
    this.pushService.permission() === 'denied'
      ? 'Notifications are blocked for this site. Allow them in your browser settings to receive budget alerts.'
      : 'Get a notification when a category crosses 80% and 100% of its budget. Alerts are delivered by push, so this device needs notifications enabled.'
  );

  readonly monthPaceTickPct = computed<number | null>(() => {
    const daysLeft = this.snapshot()?.summary.daysLeft;
    if (daysLeft === null || daysLeft === undefined) {
      return null;
    }
    const [yStr, mStr] = this.selectedMonth().split('-');
    const totalDays = new Date(Number(yStr), Number(mStr), 0).getDate();
    const elapsedDays = Math.max(1, totalDays - daysLeft + 1);
    return Math.min(98, Math.max(2, Math.round((elapsedDays / totalDays) * 100)));
  });

  ngOnInit(): void {
    this.loadBudget();
    void this.pushService.refreshStatus();
  }

  // Ask the browser for notification permission and register this device for push alerts
  async enableBudgetAlerts(): Promise<void> {
    await this.pushService.subscribe();
  }

  // Remember the dismissal so the prompt does not nag on every visit
  dismissAlertsPrompt(): void {
    this.alertsPromptDismissed.set(true);
    if (typeof localStorage === 'undefined') {
      return;
    }
    try {
      localStorage.setItem(ALERTS_PROMPT_DISMISSED_KEY, '1');
    } catch {
      // Storage disabled (private browsing): the dismissal stays session-only
    }
  }

  loadBudget(): void {
    this.loading.set(true);
    this.error.set(null);

    this.budgetService.getMonthlyBudget(this.selectedMonth()).subscribe({
      next: (data) => {
        this.snapshot.set(data);
        this.loading.set(false);
      },
      error: (err) => {
        this.error.set(err?.error?.error || 'Unable to load monthly budget data.');
        this.loading.set(false);
      },
    });
  }

  changeMonth(delta: number): void {
    this.selectedMonth.set(shiftYearMonth(this.selectedMonth(), delta));
    this.loadBudget();
  }

  jumpToToday(): void {
    this.selectedMonth.set(this.currentMonthKey);
    this.loadBudget();
  }

  categoryFillPct(item: CategoryBudgetStatus): number {
    const budgetPool = item.target + item.carryOver;
    if (budgetPool <= 0 || item.netSpent <= 0) {
      return 0;
    }
    return Math.min(100, Math.round((item.netSpent / budgetPool) * 100));
  }

  categoryFillState(item: CategoryBudgetStatus): 'ok' | 'warn' | 'over' {
    if (item.available < 0) {
      return 'over';
    }
    const pct = this.categoryFillPct(item);
    return pct >= 80 ? 'warn' : 'ok';
  }

  openAddDialog(prefillCategory?: string): void {
    const dialogData: BudgetDialogData = {
      mode: 'create',
      month: this.selectedMonth(),
      monthLabel: this.monthLabel(),
      prefillCategory,
      availableCategories: this.availableCategoriesToAdd(),
    };

    this.dialog
      .open(BudgetDialogComponent, {
        width: '460px',
        maxWidth: '95vw',
        data: dialogData,
      })
      .afterClosed()
      .subscribe((result?: BudgetDialogResult) => {
        if (result?.changed) {
          this.loadBudget();
        }
      });
  }

  openEditDialog(item: CategoryBudgetStatus): void {
    const dialogData: BudgetDialogData = {
      mode: 'edit',
      month: this.selectedMonth(),
      monthLabel: this.monthLabel(),
      existing: item,
    };

    this.dialog
      .open(BudgetDialogComponent, {
        width: '460px',
        maxWidth: '95vw',
        data: dialogData,
      })
      .afterClosed()
      .subscribe((result?: BudgetDialogResult) => {
        if (result?.changed) {
          this.loadBudget();
        }
      });
  }
}
