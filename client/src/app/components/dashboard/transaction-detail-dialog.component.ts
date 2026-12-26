import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { StoredTransaction } from '../../services/bank.service';
import { getCategoryIcon } from '../../utils/material-icons.util';

export interface TransactionDetailData {
  transaction: StoredTransaction & { pending?: boolean };
  categories: string[];
}

export interface TransactionDetailResult {
  action?: 'save' | 'create_rule';
  description?: string;
  category?: string;
  rulePrefill?: {
    merchant?: string;
    rawDescription?: string;
    amount?: number;
    category?: string;
  };
}

@Component({
  selector: 'app-transaction-detail-dialog',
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
    <h2 mat-dialog-title class="detail-title">
      <div class="detail-icon-wrap" [class.is-income]="data.transaction.amount > 0">
        <mat-icon>{{ getCategoryIcon(selectedCategory(), data.transaction.amount) }}</mat-icon>
      </div>
      <div class="detail-heading">
        <span class="detail-merchant">{{
          descriptionInput().trim() || data.transaction.description
        }}</span>
        <span class="detail-date tabular-nums">{{ data.transaction.date | date: 'MMM d, y' }}</span>
      </div>
    </h2>

    <mat-dialog-content class="detail-content">
      <div class="detail-amount-row">
        <span class="detail-amount tabular-nums" [class.income]="data.transaction.amount > 0">
          {{ data.transaction.amount > 0 ? '+' : '' }}{{ data.transaction.amount | currency }}
        </span>
        <div class="detail-badges">
          <span
            class="status-pill"
            [class.status-pill--income]="data.transaction.amount > 0"
            [class.status-pill--neutral]="data.transaction.amount <= 0"
          >
            {{ data.transaction.amount > 0 ? 'Inflow' : 'Outflow' }}
          </span>
          @if (isPending) {
            <span class="status-pill status-pill--warning">Pending</span>
          }
        </div>
      </div>

      <div class="detail-meta-grid">
        @if (data.transaction.institutionName) {
          <div class="meta-item">
            <span class="meta-label">Institution</span>
            <span class="meta-val">{{ data.transaction.institutionName }}</span>
          </div>
        }
        @if (data.transaction.accountName) {
          <div class="meta-item">
            <span class="meta-label">Account</span>
            <span class="meta-val">{{ data.transaction.accountName }}</span>
          </div>
        }
        @if (
          data.transaction.rawDescription &&
          data.transaction.rawDescription !== data.transaction.description
        ) {
          <div class="meta-item meta-item--wide">
            <span class="meta-label">Bank text</span>
            <span class="meta-val meta-val--mono">{{ data.transaction.rawDescription }}</span>
          </div>
        }
      </div>

      @if (isPending) {
        <p class="pending-note" role="status">Pending transactions can be edited once they post.</p>
      }

      <mat-form-field appearance="outline" class="detail-field" subscriptSizing="dynamic">
        <mat-label>Merchant name</mat-label>
        <input
          matInput
          type="text"
          maxlength="255"
          [disabled]="isPending"
          [ngModel]="descriptionInput()"
          (ngModelChange)="descriptionInput.set($event)"
        />
      </mat-form-field>

      <mat-form-field appearance="outline" class="detail-field" subscriptSizing="dynamic">
        <mat-label>Category</mat-label>
        <mat-select
          [disabled]="isPending"
          [value]="selectedCategory()"
          (selectionChange)="selectedCategory.set($event.value)"
        >
          @for (cat of categoryChoices; track cat) {
            <mat-option [value]="cat">{{ cat }}</mat-option>
          }
        </mat-select>
      </mat-form-field>
    </mat-dialog-content>

    <mat-dialog-actions align="end" class="detail-actions">
      <button
        mat-button
        type="button"
        class="create-rule-btn"
        (click)="createRuleFromTransaction()"
      >
        <mat-icon>tune</mat-icon>
        <span>Create rule…</span>
      </button>
      <span class="dialog-spacer"></span>
      <button mat-button type="button" (click)="dialogRef.close()">Cancel</button>
      <button mat-flat-button type="button" [disabled]="!canSave()" (click)="save()">
        Save changes
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .detail-title {
        display: flex;
        align-items: center;
        gap: 12px;
        margin: 0;
      }
      .detail-icon-wrap {
        width: 40px;
        height: 40px;
        border-radius: 10px;
        background: var(--color-expense-bg);
        color: var(--color-expense);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .detail-icon-wrap.is-income {
        background: var(--color-income-bg);
        color: var(--color-income);
      }
      .detail-heading {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .detail-merchant {
        font-size: 1.05rem;
        font-weight: 600;
        color: var(--mat-sys-on-surface);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .detail-date {
        font-size: 0.8rem;
        font-weight: 400;
        color: var(--color-neutral-muted);
      }
      .detail-content {
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .detail-amount-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 12px;
        background: var(--mat-sys-surface-container-low);
      }
      .detail-amount {
        font-size: 1.5rem;
        font-weight: 700;
        color: var(--mat-sys-on-surface);
      }
      .detail-amount.income {
        color: var(--color-income);
      }
      .detail-badges {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .detail-meta-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
        gap: 12px;
      }
      .meta-item {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .meta-item--wide {
        grid-column: 1 / -1;
      }
      .meta-label {
        font-size: 0.72rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--color-neutral-muted);
      }
      .meta-val {
        font-size: 0.9rem;
        font-weight: 500;
        color: var(--mat-sys-on-surface);
      }
      .meta-val--mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.8rem;
        color: var(--color-neutral-muted);
      }
      .pending-note {
        margin: 0;
        font-size: 0.82rem;
        color: var(--color-neutral-muted);
      }
      .detail-field {
        width: 100%;
      }
      .detail-actions {
        display: flex;
        align-items: center;
        width: 100%;
      }
      .dialog-spacer {
        flex: 1 1 auto;
      }
    `,
  ],
})
export class TransactionDetailDialogComponent {
  readonly dialogRef = inject(
    MatDialogRef<TransactionDetailDialogComponent, TransactionDetailResult>
  );
  readonly data = inject<TransactionDetailData>(MAT_DIALOG_DATA);
  readonly getCategoryIcon = getCategoryIcon;

  readonly isPending = Boolean(this.data.transaction.pending);
  readonly descriptionInput = signal<string>(this.data.transaction.description || '');
  readonly selectedCategory = signal<string>(this.data.transaction.category || 'Other');
  readonly categoryChoices: string[] = Array.from(
    new Set([...(this.data.categories || []), this.data.transaction.category || 'Other'])
  );

  readonly canSave = computed(() => !this.isPending && this.descriptionInput().trim().length > 0);

  save() {
    if (!this.canSave()) {
      return;
    }
    this.dialogRef.close({
      action: 'save',
      description: this.descriptionInput().trim(),
      category: this.selectedCategory(),
    });
  }

  createRuleFromTransaction() {
    this.dialogRef.close({
      action: 'create_rule',
      rulePrefill: {
        merchant: this.descriptionInput().trim() || this.data.transaction.description,
        rawDescription: this.data.transaction.rawDescription,
        amount: this.data.transaction.amount,
        category: this.selectedCategory(),
      },
    });
  }
}
