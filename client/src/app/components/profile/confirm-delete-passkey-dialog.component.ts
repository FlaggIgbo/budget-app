import { Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';

export interface ConfirmDeletePasskeyData {
  phone?: string;
}

@Component({
  selector: 'app-confirm-delete-passkey-dialog',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, MatIconModule],
  template: `
    <h2 mat-dialog-title class="dialog-title">
      <mat-icon class="delete-icon">fingerprint</mat-icon>
      Delete passkey?
    </h2>
    <mat-dialog-content>
      <p class="dialog-body">
        This removes your passkey and turns off passwordless sign-in for this account. You can still
        sign in with an SMS verification code sent to
        <strong>{{ data.phone || 'your phone number' }}</strong
        >. You can add a new passkey anytime.
      </p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="dialogRef.close(false)">Cancel</button>
      <button
        mat-flat-button
        type="button"
        class="btn-confirm-delete-passkey"
        (click)="dialogRef.close(true)"
      >
        Delete Passkey
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .dialog-title {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 1.125rem;
        font-weight: 600;
      }
      .delete-icon {
        color: var(--mat-sys-error);
      }
      .dialog-body {
        margin: 0;
        color: var(--mat-sys-on-surface-variant);
        line-height: 1.5;
        font-size: 0.925rem;
      }
      .btn-confirm-delete-passkey {
        background: var(--mat-sys-error) !important;
        color: var(--mat-sys-on-error) !important;
        font-weight: 600;
      }
    `,
  ],
})
export class ConfirmDeletePasskeyDialogComponent {
  readonly dialogRef = inject(MatDialogRef<ConfirmDeletePasskeyDialogComponent>);
  readonly data = inject<ConfirmDeletePasskeyData>(MAT_DIALOG_DATA, {
    optional: true,
  }) ?? { phone: undefined };
}
