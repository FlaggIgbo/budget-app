import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { RuleService, UserRule, RuleCondition, RuleOperator } from '../../services/rule.service';
import { getCategoryIcon } from '../../utils/material-icons.util';

export interface RulesDialogData {
  categories?: string[];
  prefill?: {
    merchant?: string;
    rawDescription?: string;
    amount?: number;
    category?: string;
  };
}

@Component({
  selector: 'app-rules-dialog',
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
        <mat-icon class="header-icon">tune</mat-icon>
        <span>Categorization Rules</span>
      </div>
      @if (!showForm()) {
        <button mat-flat-button color="primary" class="add-btn" (click)="openAddForm()">
          <mat-icon>add</mat-icon>
          <span>New Rule</span>
        </button>
      }
    </h2>

    <mat-dialog-content class="dialog-content">
      @if (errorMessage()) {
        <div class="error-banner">
          <mat-icon>error_outline</mat-icon>
          <span>{{ errorMessage() }}</span>
        </div>
      }

      @if (successMessage()) {
        <div class="success-banner">
          <mat-icon>check_circle</mat-icon>
          <span>{{ successMessage() }}</span>
        </div>
      }

      <!-- Form Mode (Create or Edit) -->
      @if (showForm()) {
        <div class="form-card">
          <div class="form-title">
            {{ editingRuleId() ? 'Edit Rule' : 'Create New Rule' }}
          </div>

          <mat-form-field appearance="outline" class="w-full">
            <mat-label>Rule Name</mat-label>
            <input
              matInput
              [(ngModel)]="formName"
              placeholder="e.g. Target Groceries, Netflix Subscription"
              required
            />
          </mat-form-field>

          <div class="condition-section">
            <div class="section-label">IF transaction matches:</div>

            <div class="condition-row">
              <mat-form-field appearance="outline" class="cond-field">
                <mat-label>Field</mat-label>
                <mat-select [(ngModel)]="formField">
                  <mat-option value="merchant">Merchant Name</mat-option>
                  <mat-option value="raw_description">Bank Description</mat-option>
                  <mat-option value="amount">Amount</mat-option>
                  <mat-option value="account">Account</mat-option>
                </mat-select>
              </mat-form-field>

              <mat-form-field appearance="outline" class="cond-operator">
                <mat-label>Operator</mat-label>
                <mat-select [(ngModel)]="formOperator">
                  @if (formField !== 'amount') {
                    <mat-option value="contains">Contains</mat-option>
                    <mat-option value="equals">Equals</mat-option>
                    <mat-option value="starts_with">Starts with</mat-option>
                    <mat-option value="regex">Matches pattern (Regex)</mat-option>
                  } @else {
                    <mat-option value="outgoing">Is an Outflow (Expense)</mat-option>
                    <mat-option value="incoming">Is an Inflow (Income)</mat-option>
                    <mat-option value="gt">Greater than</mat-option>
                    <mat-option value="lt">Less than</mat-option>
                  }
                </mat-select>
              </mat-form-field>

              @if (formOperator !== 'outgoing' && formOperator !== 'incoming') {
                <mat-form-field appearance="outline" class="cond-value">
                  <mat-label>Value</mat-label>
                  <input
                    matInput
                    [(ngModel)]="formValue"
                    [placeholder]="formField === 'amount' ? '50.00' : 'Target'"
                  />
                </mat-form-field>
              }
            </div>
          </div>

          <div class="action-section">
            <div class="section-label">THEN assign category:</div>
            <mat-form-field appearance="outline" class="w-full">
              <mat-label>Category</mat-label>
              <mat-select [(ngModel)]="formTargetCategory" required>
                @for (cat of data.categories; track cat) {
                  <mat-option [value]="cat">
                    <span class="cat-option">
                      <mat-icon class="cat-opt-icon">{{ getCategoryIcon(cat, -1) }}</mat-icon>
                      <span>{{ cat }}</span>
                    </span>
                  </mat-option>
                }
              </mat-select>
            </mat-form-field>
          </div>

          <div class="checkbox-options">
            <label class="checkbox-row">
              <input type="checkbox" [(ngModel)]="formApplyToPast" />
              <span>Apply this rule to past transactions</span>
            </label>

            @if (formApplyToPast) {
              <label class="checkbox-row sub-checkbox">
                <input type="checkbox" [(ngModel)]="formOverwriteManual" />
                <span
                  >Overwrite my previous manual category edits (default: keep manual edits
                  safe)</span
                >
              </label>
            }
          </div>

          <div class="form-actions">
            <button mat-button type="button" (click)="closeForm()">Cancel</button>
            <button
              mat-flat-button
              color="primary"
              type="button"
              [disabled]="isSaving() || !formName.trim() || !formTargetCategory"
              (click)="submitForm()"
            >
              {{ isSaving() ? 'Saving…' : 'Save Rule' }}
            </button>
          </div>
        </div>
      }

      <!-- Rules List View -->
      @if (!showForm()) {
        @if (isLoading()) {
          <div class="loading-state">Loading rules…</div>
        } @else if (rules().length === 0) {
          <div class="empty-state">
            <mat-icon class="empty-icon">rule</mat-icon>
            <div class="empty-title">No Custom Rules Yet</div>
            <div class="empty-sub">
              Rules automatically categorize future transactions and can update your past
              transactions retroactively.
            </div>
          </div>
        } @else {
          <div class="rules-list">
            @for (rule of rules(); track rule.id; let idx = $index) {
              <div class="rule-card">
                <div class="rule-priority">#{{ idx + 1 }}</div>
                <div class="rule-details">
                  <div class="rule-name-row">
                    <span class="rule-name">{{ rule.name }}</span>
                    <span class="category-tag">
                      <mat-icon class="tag-icon">{{
                        getCategoryIcon(rule.action.targetCategory, -1)
                      }}</mat-icon>
                      {{ rule.action.targetCategory }}
                    </span>
                  </div>
                  <div class="rule-condition-summary">
                    @for (cond of rule.conditions; track $index; let last = $last) {
                      <span>
                        <span class="cond-pill-field">{{ formatField(cond.field) }}</span>
                        {{ formatOperator(cond.operator) }}
                        @if (cond.value !== undefined && cond.value !== null) {
                          <strong>"{{ cond.value }}"</strong>
                        }
                        @if (!last) {
                          <span class="rule-conj"> {{ rule.matchType || 'AND' }} </span>
                        }
                      </span>
                    }
                  </div>
                </div>

                <div class="rule-card-actions">
                  <button
                    mat-icon-button
                    type="button"
                    title="Apply rule to past transactions"
                    (click)="applyPast(rule)"
                  >
                    <mat-icon>history</mat-icon>
                  </button>
                  <button mat-icon-button type="button" title="Edit rule" (click)="startEdit(rule)">
                    <mat-icon>edit</mat-icon>
                  </button>
                  <button
                    mat-icon-button
                    type="button"
                    color="warn"
                    title="Delete rule"
                    (click)="deleteRule(rule)"
                  >
                    <mat-icon>delete</mat-icon>
                  </button>
                </div>
              </div>
            }
          </div>
        }
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end" class="dialog-actions">
      <button mat-button type="button" (click)="closeDialog()">Done</button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .dialog-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin: 0;
        padding: 16px 24px;
        border-bottom: 1px solid var(--mat-dialog-container-divider-color, rgba(0, 0, 0, 0.08));
      }
      .header-left {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 1.15rem;
        font-weight: 600;
      }
      .header-icon {
        color: var(--mat-sys-primary, #2563eb);
      }
      .dialog-content {
        padding: 16px 24px;
        min-width: 480px;
        max-width: 640px;
        max-height: 70vh;
      }
      .error-banner,
      .success-banner {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 14px;
        border-radius: 8px;
        font-size: 0.88rem;
        margin-bottom: 16px;
      }
      .error-banner {
        background: #fef2f2;
        color: #991b1b;
        border: 1px solid #fecaca;
      }
      .success-banner {
        background: #f0fdf4;
        color: #166534;
        border: 1px solid #bbf7d0;
      }
      .form-card {
        background: var(--mat-sys-surface-variant, #f8fafc);
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 10px;
        padding: 18px;
      }
      .form-title {
        font-weight: 600;
        font-size: 1rem;
        margin-bottom: 14px;
      }
      .w-full {
        width: 100%;
      }
      .section-label {
        font-size: 0.82rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: rgba(0, 0, 0, 0.55);
        margin-bottom: 8px;
      }
      .condition-row {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
      }
      .cond-field {
        flex: 1 1 140px;
      }
      .cond-operator {
        flex: 1 1 160px;
      }
      .cond-value {
        flex: 1 1 140px;
      }
      .cat-option {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .cat-opt-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
      }
      .checkbox-options {
        margin: 14px 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .checkbox-row {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 0.9rem;
        cursor: pointer;
      }
      .sub-checkbox {
        margin-left: 24px;
        font-size: 0.85rem;
        color: rgba(0, 0, 0, 0.7);
      }
      .form-actions {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
        margin-top: 16px;
      }
      .empty-state {
        text-align: center;
        padding: 40px 20px;
        color: rgba(0, 0, 0, 0.5);
      }
      .empty-icon {
        font-size: 48px;
        width: 48px;
        height: 48px;
        margin-bottom: 8px;
        color: rgba(0, 0, 0, 0.3);
      }
      .empty-title {
        font-weight: 600;
        font-size: 1.05rem;
        margin-bottom: 4px;
        color: rgba(0, 0, 0, 0.75);
      }
      .empty-sub {
        font-size: 0.88rem;
        max-width: 360px;
        margin: 0 auto;
      }
      .rules-list {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .rule-card {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 14px;
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 8px;
        background: var(--mat-sys-surface, #ffffff);
      }
      .rule-priority {
        font-size: 0.82rem;
        font-weight: 700;
        color: rgba(0, 0, 0, 0.4);
        min-width: 24px;
      }
      .rule-details {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .rule-name-row {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .rule-name {
        font-weight: 600;
        font-size: 0.95rem;
      }
      .category-tag {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 12px;
        background: #eff6ff;
        color: #1d4ed8;
        font-size: 0.8rem;
        font-weight: 500;
      }
      .tag-icon {
        font-size: 14px;
        width: 14px;
        height: 14px;
      }
      .rule-condition-summary {
        font-size: 0.82rem;
        color: rgba(0, 0, 0, 0.6);
      }
      .cond-pill-field {
        font-weight: 500;
        color: rgba(0, 0, 0, 0.8);
      }
      .rule-conj {
        font-weight: 700;
        font-size: 0.75rem;
        color: rgba(0, 0, 0, 0.4);
      }
      .rule-card-actions {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .dialog-actions {
        padding: 12px 24px;
        border-top: 1px solid var(--mat-dialog-container-divider-color, rgba(0, 0, 0, 0.08));
      }
    `,
  ],
})
export class RulesDialogComponent implements OnInit {
  private dialogRef = inject(MatDialogRef<RulesDialogComponent>);
  public data: RulesDialogData = inject(MAT_DIALOG_DATA);
  private ruleService = inject(RuleService);

  getCategoryIcon = getCategoryIcon;

  rules = signal<UserRule[]>([]);
  isLoading = signal<boolean>(true);
  isSaving = signal<boolean>(false);
  showForm = signal<boolean>(false);
  editingRuleId = signal<string | null>(null);
  hasChanges = signal<boolean>(false);
  errorMessage = signal<string>('');
  successMessage = signal<string>('');

  // Form inputs
  formName = '';
  formField: 'merchant' | 'raw_description' | 'amount' | 'account' = 'merchant';
  formOperator: RuleOperator = 'contains';
  formValue = '';
  formTargetCategory = '';
  formApplyToPast = true;
  formOverwriteManual = false;

  ngOnInit() {
    this.loadRules();

    if (this.data.prefill) {
      this.openAddForm(this.data.prefill);
    }
  }

  loadRules() {
    this.isLoading.set(true);
    this.ruleService.getRules().subscribe({
      next: (list) => {
        this.rules.set(list || []);
        this.isLoading.set(false);
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error || 'Failed to load rules');
        this.isLoading.set(false);
      },
    });
  }

  openAddForm(prefill?: RulesDialogData['prefill']) {
    this.editingRuleId.set(null);
    this.errorMessage.set('');
    this.successMessage.set('');

    if (prefill) {
      const merchant = prefill.merchant || '';
      this.formName = merchant ? `${merchant} rule` : 'Custom rule';
      this.formField = merchant ? 'merchant' : 'raw_description';
      this.formOperator = 'contains';
      this.formValue = merchant || prefill.rawDescription || '';
      this.formTargetCategory = prefill.category || this.data.categories?.[0] || 'Other';
    } else {
      this.formName = '';
      this.formField = 'merchant';
      this.formOperator = 'contains';
      this.formValue = '';
      this.formTargetCategory = this.data.categories?.[0] || 'Other';
    }

    this.formApplyToPast = true;
    this.formOverwriteManual = false;
    this.showForm.set(true);
  }

  startEdit(rule: UserRule) {
    this.editingRuleId.set(rule.id);
    this.formName = rule.name;
    const cond = rule.conditions[0];
    if (cond) {
      this.formField = (cond.field as 'merchant' | 'raw_description' | 'amount' | 'account') || 'merchant';
      this.formOperator = cond.operator || 'contains';
      this.formValue = String(cond.value ?? '');
    }
    this.formTargetCategory = rule.action?.targetCategory || '';
    this.formApplyToPast = false;
    this.formOverwriteManual = false;
    this.showForm.set(true);
  }

  closeForm() {
    this.showForm.set(false);
    this.editingRuleId.set(null);
  }

  submitForm() {
    if (!this.formName.trim() || !this.formTargetCategory) {
      return;
    }

    this.isSaving.set(true);
    this.errorMessage.set('');

    const condition: RuleCondition = {
      field: this.formField,
      operator: this.formOperator,
      value:
        this.formOperator === 'outgoing' || this.formOperator === 'incoming'
          ? undefined
          : this.formField === 'amount'
            ? parseFloat(this.formValue) || 0
            : this.formValue.trim(),
    };

    const action = {
      type: 'SET_CATEGORY',
      targetCategory: this.formTargetCategory,
    };

    const editId = this.editingRuleId();
    if (editId) {
      this.ruleService
        .updateRule(editId, {
          name: this.formName.trim(),
          conditions: [condition],
          action,
          applyToPast: this.formApplyToPast,
          overwriteManual: this.formOverwriteManual,
        })
        .subscribe({
          next: () => {
            this.isSaving.set(false);
            this.hasChanges.set(true);
            this.closeForm();
            this.loadRules();
            this.successMessage.set('Rule updated successfully.');
          },
          error: (err) => {
            this.isSaving.set(false);
            this.errorMessage.set(err?.error?.error || 'Failed to update rule');
          },
        });
    } else {
      this.ruleService
        .createRule({
          name: this.formName.trim(),
          conditions: [condition],
          action,
          applyToPast: this.formApplyToPast,
          overwriteManual: this.formOverwriteManual,
        })
        .subscribe({
          next: () => {
            this.isSaving.set(false);
            this.hasChanges.set(true);
            this.closeForm();
            this.loadRules();
            this.successMessage.set(
              this.formApplyToPast
                ? 'Rule created and applied to past transactions!'
                : 'Rule created successfully.'
            );
          },
          error: (err) => {
            this.isSaving.set(false);
            this.errorMessage.set(err?.error?.error || 'Failed to create rule');
          },
        });
    }
  }

  applyPast(rule: UserRule) {
    this.errorMessage.set('');
    this.ruleService.applyRuleToPast(rule.id, false).subscribe({
      next: () => {
        this.hasChanges.set(true);
        this.successMessage.set(`Applied "${rule.name}" to past transactions.`);
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error || 'Failed to apply rule');
      },
    });
  }

  deleteRule(rule: UserRule) {
    if (!confirm(`Delete rule "${rule.name}"?`)) {
      return;
    }

    this.ruleService.deleteRule(rule.id).subscribe({
      next: () => {
        this.hasChanges.set(true);
        this.loadRules();
        this.successMessage.set('Rule deleted.');
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error || 'Failed to delete rule');
      },
    });
  }

  closeDialog() {
    this.dialogRef.close({ hasChanges: this.hasChanges() });
  }

  formatField(field: string): string {
    switch (field) {
      case 'merchant':
        return 'Merchant';
      case 'raw_description':
        return 'Bank text';
      case 'amount':
        return 'Amount';
      case 'account':
        return 'Account';
      default:
        return field;
    }
  }

  formatOperator(op: string): string {
    switch (op) {
      case 'contains':
        return 'contains';
      case 'equals':
        return 'equals';
      case 'starts_with':
        return 'starts with';
      case 'regex':
        return 'matches';
      case 'outgoing':
        return 'is expense';
      case 'incoming':
        return 'is income';
      case 'gt':
        return '>';
      case 'lt':
        return '<';
      default:
        return op;
    }
  }
}
