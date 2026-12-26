import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Observable } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import {
  BUDGETABLE_CATEGORIES,
  BudgetService,
  CategoryBudgetStatus,
} from '../../services/budget.service';
import { getCategoryIcon } from '../../utils/material-icons.util';

export interface BudgetDialogData {
  mode: 'create' | 'edit';
  month: string; // YYYY-MM
  monthLabel: string; // e.g. "December 2026"
  existing?: CategoryBudgetStatus;
  prefillCategory?: string;
  availableCategories?: string[];
}

export interface BudgetDialogResult {
  changed: boolean;
}

@Component({
  selector: 'app-budget-dialog',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
  ],
  template: `
    <h2 mat-dialog-title class="dialog-header">
      <div class="header-left">
        <mat-icon class="header-icon">pie_chart</mat-icon>
        <span>{{ data.mode === 'edit' ? 'Edit Budget' : 'Add Category Budget' }}</span>
      </div>
    </h2>

    <mat-dialog-content class="dialog-content">
      @if (errorMessage()) {
        <div class="error-banner" role="alert">
          <mat-icon>error_outline</mat-icon>
          <span>{{ errorMessage() }}</span>
        </div>
      }

      @if (data.mode === 'edit' && data.existing) {
        <div class="selected-category-banner">
          <div class="category-icon-wrap">
            <mat-icon>{{ getCategoryIcon(data.existing.category) }}</mat-icon>
          </div>
          <div>
            <div class="category-title">{{ data.existing.category }}</div>
            @if (data.existing.defaultTarget !== null) {
              <div class="category-subtitle">
                Default target: {{ data.existing.defaultTarget | currency }} / mo
              </div>
            }
          </div>
        </div>
      } @else {
        <mat-form-field appearance="outline" class="w-full">
          <mat-label>Category</mat-label>
          <mat-select [(ngModel)]="selectedCategory" required>
            @for (cat of categoryOptions; track cat) {
              <mat-option [value]="cat">
                <mat-icon class="option-icon">{{ getCategoryIcon(cat) }}</mat-icon>
                <span>{{ cat }}</span>
              </mat-option>
            }
          </mat-select>
        </mat-form-field>
      }

      <mat-form-field appearance="outline" class="w-full">
        <mat-label>Monthly Target</mat-label>
        <span matTextPrefix>$&nbsp;</span>
        <input
          matInput
          type="number"
          min="0"
          step="1"
          [(ngModel)]="amountInput"
          placeholder="500"
          required
        />
      </mat-form-field>

      <div class="scope-section">
        <span class="scope-label">Apply to</span>
        <div class="scope-toggle" role="radiogroup" aria-label="Budget scope">
          <button
            type="button"
            class="scope-option"
            [class.scope-option--active]="scope() === 'default'"
            [attr.aria-checked]="scope() === 'default'"
            role="radio"
            (click)="scope.set('default')"
          >
            <mat-icon>repeat</mat-icon>
            <span>Every month</span>
          </button>
          <button
            type="button"
            class="scope-option"
            [class.scope-option--active]="scope() === 'month'"
            [attr.aria-checked]="scope() === 'month'"
            role="radio"
            (click)="scope.set('month')"
          >
            <mat-icon>calendar_today</mat-icon>
            <span>Only {{ data.monthLabel }}</span>
          </button>
        </div>
        <p class="scope-hint">
          @if (scope() === 'default') {
            Updates your recurring target going forward. Past months stay unchanged.
          } @else {
            Overrides {{ data.monthLabel }} only without changing other months.
          }
        </p>
      </div>

      @if (data.mode === 'edit' && data.existing) {
        <div class="secondary-actions">
          @if (data.existing.isOverride && data.existing.defaultTarget !== null) {
            <button
              mat-stroked-button
              type="button"
              class="btn-reset"
              [disabled]="saving()"
              (click)="resetOverride()"
            >
              <mat-icon>undo</mat-icon>
              Reset to default ({{ data.existing.defaultTarget | currency }})
            </button>
          }

          @if (data.existing.defaultTarget !== null) {
            <button
              mat-button
              type="button"
              class="btn-remove"
              [disabled]="saving()"
              (click)="removeDefault()"
            >
              <mat-icon>delete_outline</mat-icon>
              Remove budget
            </button>
          }
        </div>
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end" class="dialog-actions">
      <button mat-button type="button" [disabled]="saving()" (click)="close(false)">Cancel</button>
      <button mat-flat-button type="button" [disabled]="saving() || !canSave()" (click)="save()">
        {{ saving() ? 'Saving…' : 'Save Budget' }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .dialog-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin: 0;
        padding-bottom: 12px;
      }

      .header-left {
        display: flex;
        align-items: center;
        gap: 10px;
      }

      .header-icon {
        color: var(--mat-sys-primary);
      }

      .dialog-content {
        display: flex;
        flex-direction: column;
        gap: 14px;
        min-width: min(420px, 82vw);
        padding-top: 8px;
      }

      .w-full {
        width: 100%;
      }

      .error-banner {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 12px;
        border-radius: 10px;
        background: var(--mat-sys-error-container);
        color: var(--mat-sys-on-error-container);
        font-size: 0.875rem;
      }

      .selected-category-banner {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 12px;
        background: var(--mat-sys-surface-container);
      }

      .category-icon-wrap {
        width: 40px;
        height: 40px;
        border-radius: 10px;
        background: var(--mat-sys-primary-container);
        color: var(--mat-sys-on-primary-container);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }

      .category-title {
        font-weight: 600;
        font-size: 0.95rem;
        color: var(--mat-sys-on-surface);
      }

      .category-subtitle {
        font-size: 0.8rem;
        color: var(--mat-sys-on-surface-variant);
      }

      .option-icon {
        vertical-align: middle;
        margin-right: 8px;
        font-size: 18px;
        width: 18px;
        height: 18px;
      }

      .scope-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .scope-label {
        font-size: 0.8rem;
        font-weight: 600;
        color: var(--mat-sys-on-surface-variant);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }

      .scope-toggle {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }

      .scope-option {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid var(--mat-sys-outline-variant);
        background: transparent;
        color: var(--mat-sys-on-surface-variant);
        font-size: 0.85rem;
        font-weight: 500;
        cursor: pointer;
        transition:
          background-color 140ms ease,
          border-color 140ms ease,
          color 140ms ease;
      }

      .scope-option mat-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
      }

      .scope-option--active {
        background: var(--mat-sys-primary-container);
        border-color: var(--mat-sys-primary);
        color: var(--mat-sys-on-primary-container);
        font-weight: 600;
      }

      .scope-hint {
        margin: 0;
        font-size: 0.8rem;
        color: var(--mat-sys-on-surface-variant);
      }

      .secondary-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        padding-top: 8px;
        border-top: 1px solid var(--mat-sys-outline-variant);
      }

      .btn-remove {
        color: var(--mat-sys-error);
      }

      .dialog-actions {
        padding-top: 8px;
      }
    `,
  ],
})
export class BudgetDialogComponent {
  readonly data = inject<BudgetDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<BudgetDialogComponent, BudgetDialogResult>);
  private readonly budgetService = inject(BudgetService);

  readonly getCategoryIcon = getCategoryIcon;
  readonly categoryOptions: string[] =
    this.data.availableCategories && this.data.availableCategories.length > 0
      ? this.data.availableCategories
      : [...BUDGETABLE_CATEGORIES];

  selectedCategory =
    this.data.existing?.category ?? this.data.prefillCategory ?? this.categoryOptions[0] ?? '';
  amountInput: number | null = this.data.existing ? this.data.existing.target : null;

  readonly scope = signal<'default' | 'month'>(
    this.data.existing?.isOverride ? 'month' : 'default'
  );
  readonly saving = signal(false);
  readonly errorMessage = signal<string | null>(null);

  canSave(): boolean {
    return (
      Boolean(this.selectedCategory) &&
      this.amountInput !== null &&
      Number.isFinite(Number(this.amountInput)) &&
      Number(this.amountInput) >= 0
    );
  }

  save(): void {
    if (!this.canSave()) {
      return;
    }
    const amount = Number(this.amountInput);
    this.saving.set(true);
    this.errorMessage.set(null);

    const request$: Observable<unknown> =
      this.scope() === 'month'
        ? this.budgetService.upsertBudgetMonthOverride(
            this.data.month,
            this.selectedCategory,
            amount
          )
        : this.budgetService.upsertBudgetDefault(this.selectedCategory, amount, this.data.month);

    request$.subscribe({
      next: () => {
        this.saving.set(false);
        this.close(true);
      },
      error: (err: { error?: { error?: string } }) => {
        this.saving.set(false);
        this.errorMessage.set(err?.error?.error || 'Could not save budget target.');
      },
    });
  }

  resetOverride(): void {
    if (!this.data.existing) {
      return;
    }
    this.saving.set(true);
    this.errorMessage.set(null);
    this.budgetService
      .deleteBudgetMonthOverride(this.data.month, this.data.existing.category)
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.close(true);
        },
        error: (err) => {
          this.saving.set(false);
          this.errorMessage.set(err?.error?.error || 'Could not reset monthly override.');
        },
      });
  }

  removeDefault(): void {
    if (!this.data.existing) {
      return;
    }
    this.saving.set(true);
    this.errorMessage.set(null);
    this.budgetService.deleteBudgetDefault(this.data.existing.category).subscribe({
      next: () => {
        this.saving.set(false);
        this.close(true);
      },
      error: (err) => {
        this.saving.set(false);
        this.errorMessage.set(err?.error?.error || 'Could not remove budget.');
      },
    });
  }

  close(changed: boolean): void {
    this.dialogRef.close({ changed });
  }
}
