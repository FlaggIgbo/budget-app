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
        Disconnecting <strong>{{ data.institutionName }}</strong> permanently deletes its linked
        accounts and all synced transaction history from Budget App.
      </p>
      <div class="dialog-note">
        <mat-icon aria-hidden="true">info</mat-icon>
        <p>
          Automatic syncing will stop immediately. Reconnecting later starts a new connection, and
          Budget App can only import transactions that Plaid still provides—previously deleted
          history may not be restored.
        </p>
      </div>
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
      .dialog-note {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        margin-top: 12px;
        padding: 10px 12px;
        border-radius: 10px;
        background: var(--mat-sys-error-container);
        color: var(--mat-sys-on-error-container);
        font-size: 0.85rem;
        line-height: 1.45;
      }
      .dialog-note mat-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
        flex-shrink: 0;
        margin-top: 1px;
      }
      .dialog-note p {
        margin: 0;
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
