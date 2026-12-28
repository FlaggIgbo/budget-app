import { Component, computed } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { OfflineQueueService } from './services/offline-queue.service';
import { RejectedActionsBannerComponent } from './components/rejected-actions-banner/rejected-actions-banner.component';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, MatButtonModule, MatIconModule, RejectedActionsBannerComponent],
  templateUrl: './app.component.html',
  styles: [
    `
      .offline-queue-banner {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 0.65rem;
        padding: 0.55rem 1rem;
        font-size: 0.85rem;
        font-weight: 500;
        background: var(--warning-bg);
        border-bottom: 1px solid var(--warning-border);
        color: var(--warning-text);
        flex-wrap: wrap;
      }
      .offline-queue-banner.is-syncing {
        background: var(--primary-tint-bg);
        border-bottom-color: var(--primary-tint-border);
        color: var(--info-tint-text);
      }
      .offline-queue-banner mat-icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
      }
      .btn-flush-queue {
        min-height: 44px;
        font-size: 0.825rem;
        border-color: var(--warning-btn-outline);
        color: var(--warning-text);
      }
    `,
  ],
})
export class AppComponent {
  isOnline = computed(() => this.offlineQueue.isOnline());
  pendingCount = computed(() => this.offlineQueue.pendingCount());
  syncing = computed(() => this.offlineQueue.syncing());
  showOfflineBanner = computed(() => !this.isOnline() || this.pendingCount() > 0);

  constructor(private offlineQueue: OfflineQueueService) {}

  syncQueuedNow() {
    void this.offlineQueue.flushQueue();
  }
}
