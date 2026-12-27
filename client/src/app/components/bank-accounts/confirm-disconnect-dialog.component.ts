import { Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';

export interface ConfirmDisconnectData {
  institutionName: string;
}

@Component({
  selector: 'app-confirm-disconnect-dialog',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, MatIconModule],
  template: `
    <h2 mat-dialog-title class="dialog-title">
      <mat-icon class="warn-icon">link_off</mat-icon>
      Disconnect {{ data.institutionName }}?
    </h2>
    <mat-dialog-content>
      <p class="dialog-body">
        This will stop automatic transaction syncing and remove linked account balances for
        <strong>{{ data.institutionName }}</strong
        >. You can reconnect at any time.
      </p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="dialogRef.close(false)">Cancel</button>
      <button
        mat-flat-button
        type="button"
        class="btn-confirm-disconnect"
        (click)="dialogRef.close(true)"
      >
        Disconnect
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
      .warn-icon {
        color: var(--mat-sys-error);
      }
      .dialog-body {
        margin: 0;
        color: var(--mat-sys-on-surface-variant);
        line-height: 1.5;
        font-size: 0.925rem;
      }
      .btn-confirm-disconnect {
        background: var(--mat-sys-error) !important;
        color: var(--mat-sys-on-error) !important;
        font-weight: 600;
      }
    `,
  ],
})
export class ConfirmDisconnectDialogComponent {
  readonly dialogRef = inject(MatDialogRef<ConfirmDisconnectDialogComponent>);
  readonly data = inject<ConfirmDisconnectData>(MAT_DIALOG_DATA);
}
