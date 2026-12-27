import { Component, computed } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { DroppedMutationItem, OfflineQueueService } from './services/offline-queue.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, MatButtonModule, MatIconModule],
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
      .rejected-actions-banner {
        padding: 0.85rem 1rem 0.95rem;
        background: var(--danger-banner-bg);
        border-bottom: 1px solid var(--danger-banner-border);
        color: var(--danger-strong);
      }
      .rejected-actions-summary {
        display: flex;
        align-items: flex-start;
        gap: 0.55rem;
        max-width: 960px;
        margin: 0 auto;
      }
      .rejected-actions-summary mat-icon {
        font-size: 20px;
        width: 20px;
        height: 20px;
        flex-shrink: 0;
        margin-top: 1px;
        color: var(--danger-text);
      }
      .rejected-actions-summary strong {
        display: block;
        font-size: 0.9rem;
      }
      .rejected-actions-summary p {
        margin: 0.15rem 0 0;
        color: var(--danger-text);
        font-size: 0.82rem;
        line-height: 1.4;
      }
      .rejected-actions-list {
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        max-width: 960px;
        margin: 0.7rem auto 0;
        padding: 0;
      }
      .rejected-action-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        flex-wrap: wrap;
        padding: 0.6rem 0.75rem;
        border-radius: 10px;
        background: var(--card-bg);
        border: 1px solid var(--danger-banner-border);
      }
      .rejected-action-info {
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
        min-width: 0;
        flex: 1 1 260px;
      }
      .rejected-action-label {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--text-strong);
      }
      .rejected-action-detail {
        font-size: 0.8rem;
        line-height: 1.4;
        color: var(--text-secondary);
      }
      .rejected-action-actions {
        display: flex;
        align-items: center;
        gap: 0.35rem;
        flex-shrink: 0;
      }
      .btn-retry-dropped {
        min-height: 36px;
        border-color: var(--danger-banner-border);
        color: var(--danger-strong);
        font-size: 0.8rem;
        font-weight: 600;
      }
      .btn-retry-dropped mat-icon {
        font-size: 16px;
        width: 16px;
        height: 16px;
      }
      .btn-dismiss-dropped {
        min-height: 36px;
        color: var(--text-secondary);
        font-size: 0.8rem;
      }
    `,
  ],
})
export class AppComponent {
  isOnline = computed(() => this.offlineQueue.isOnline());
  pendingCount = computed(() => this.offlineQueue.pendingCount());
  syncing = computed(() => this.offlineQueue.syncing());
  droppedActions = computed(() => this.offlineQueue.droppedActions());
  showOfflineBanner = computed(() => !this.isOnline() || this.pendingCount() > 0);

  constructor(private offlineQueue: OfflineQueueService) {}

  syncQueuedNow() {
    void this.offlineQueue.flushQueue();
  }

  retryDroppedAction(item: DroppedMutationItem) {
    void this.offlineQueue.retryDroppedAction(item);
  }

  dismissDroppedAction(item: DroppedMutationItem) {
    this.offlineQueue.dismissDroppedAction(item);
  }

  droppedActionKey(item: DroppedMutationItem): string {
    if (item.id !== undefined) {
      return `id:${item.id}`;
    }
    return `${item.method}:${item.url}:${item.status}:${item.droppedAt ?? 'unknown'}`;
  }

  describeDroppedAction(item: DroppedMutationItem): string {
    const method = item.method.toUpperCase();
    let pathname = item.url;
    try {
      pathname = new URL(item.url, 'http://localhost').pathname;
    } catch {
      pathname = item.url;
    }

    if (pathname === '/api/chat/ask') {
      return 'Send chat message';
    }
    if (pathname === '/api/bank/transactions/sync') {
      return 'Sync bank transactions';
    }
    if (/^\/api\/bank\/transactions\/[^/]+$/.test(pathname)) {
      return 'Update transaction';
    }
    if (/^\/api\/bank\/enrollments\/[^/]+$/.test(pathname)) {
      return 'Disconnect bank account';
    }
    if (pathname === '/api/bank/rules') {
      return 'Create transaction rule';
    }
    if (pathname === '/api/bank/rules/reorder') {
      return 'Reorder transaction rules';
    }
    if (/^\/api\/bank\/rules\/[^/]+\/apply$/.test(pathname)) {
      return 'Apply transaction rule';
    }
    if (/^\/api\/bank\/rules\/[^/]+$/.test(pathname)) {
      return method === 'DELETE' ? 'Delete transaction rule' : 'Update transaction rule';
    }
    if (/^\/api\/budgets\/months\//.test(pathname)) {
      return method === 'DELETE' ? 'Remove monthly budget override' : 'Update monthly budget';
    }
    if (/^\/api\/budgets\/defaults\//.test(pathname)) {
      return method === 'DELETE' ? 'Remove budget default' : 'Update budget default';
    }
    if (/^\/api\/budgets/.test(pathname)) {
      return 'Update budget';
    }
    if (pathname === '/api/push/unsubscribe') {
      return 'Unsubscribe from push notifications';
    }
    if (/^\/api\/push\//.test(pathname)) {
      return 'Update push notifications';
    }
    return `${method} ${pathname}`;
  }

  droppedActionDetail(item: DroppedMutationItem): string {
    if (item.status === 401) {
      return 'Your session expired before this action could sync. Sign in again, then retry.';
    }
    if (item.status === 403) {
      return 'Your account does not have permission to complete this action.';
    }

    const serverMessage = this.extractServerMessage(item.responseBody);
    if (serverMessage) {
      return `${serverMessage.replace(/[.!?]+$/, '')} (HTTP ${item.status}).`;
    }
    if (item.status === 408 || item.status === 429 || item.status >= 500) {
      return `The server was unavailable after several attempts (HTTP ${item.status}).`;
    }
    return `The server rejected this action (HTTP ${item.status}).`;
  }

  private extractServerMessage(responseBody: unknown): string | null {
    if (typeof responseBody === 'string') {
      const trimmed = responseBody.trim();
      return trimmed ? trimmed.slice(0, 160) : null;
    }
    if (responseBody && typeof responseBody === 'object') {
      const body = responseBody as Record<string, unknown>;
      for (const key of ['error', 'message', 'detail']) {
        const value = body[key];
        if (typeof value === 'string' && value.trim()) {
          return value.trim();
        }
      }
    }
    return null;
  }
}
