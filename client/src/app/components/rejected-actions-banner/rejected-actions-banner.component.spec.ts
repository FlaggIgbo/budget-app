import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WritableSignal, signal } from '@angular/core';
import { RejectedActionsBannerComponent } from './rejected-actions-banner.component';
import { DroppedMutationItem, OfflineQueueService } from '../../services/offline-queue.service';

describe('RejectedActionsBannerComponent', () => {
  let fixture: ComponentFixture<RejectedActionsBannerComponent>;
  let component: RejectedActionsBannerComponent;
  let offlineQueueMock: {
    syncing: WritableSignal<boolean>;
    droppedActions: WritableSignal<DroppedMutationItem[]>;
    retryDroppedAction: jasmine.Spy;
    dismissDroppedAction: jasmine.Spy;
    droppedActionKey: (item: DroppedMutationItem) => string;
  };

  const rejectedItem: DroppedMutationItem = {
    id: 7,
    url: '/api/bank/transactions/txn_2',
    method: 'PATCH',
    status: 409,
    body: { category: 'Shopping' },
    headers: { 'Content-Type': 'application/json' },
    responseBody: { error: 'Transaction was removed by a newer bank sync' },
    droppedAt: 1764000000000,
  };

  const normalizedText = (element: Element | null): string =>
    (element?.textContent || '').replace(/\s+/g, ' ').trim();

  beforeEach(async () => {
    offlineQueueMock = {
      syncing: signal(false),
      droppedActions: signal<DroppedMutationItem[]>([]),
      retryDroppedAction: jasmine
        .createSpy('retryDroppedAction')
        .and.returnValue(Promise.resolve()),
      dismissDroppedAction: jasmine
        .createSpy('dismissDroppedAction')
        .and.returnValue(Promise.resolve()),
      droppedActionKey: (item: DroppedMutationItem) => `id:${item.id}`,
    };

    await TestBed.configureTestingModule({
      imports: [RejectedActionsBannerComponent],
      providers: [{ provide: OfflineQueueService, useValue: offlineQueueMock }],
    }).compileComponents();

    fixture = TestBed.createComponent(RejectedActionsBannerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('renders nothing when there are no dropped actions', () => {
    const banner = (fixture.nativeElement as HTMLElement).querySelector('.rejected-actions-banner');
    expect(banner).toBeNull();
  });

  it('reports rejected queued actions with details, retry, and dismiss controls with accessible labels', () => {
    offlineQueueMock.droppedActions.set([rejectedItem]);
    fixture.detectChanges();

    const banner = (fixture.nativeElement as HTMLElement).querySelector(
      '.rejected-actions-banner'
    ) as HTMLElement;
    expect(banner).toBeTruthy();
    expect(banner.getAttribute('role')).toBe('region');
    expect(banner.getAttribute('aria-label')).toBe('Rejected offline actions');

    const text = normalizedText(banner);
    expect(text).toContain("1 queued action couldn't be synced");
    expect(text).toContain('Update transaction');
    expect(text).toContain('Transaction was removed by a newer bank sync (HTTP 409).');

    const retryBtn = banner.querySelector('.btn-retry-dropped') as HTMLButtonElement;
    expect(retryBtn.disabled).toBeFalse();
    expect(retryBtn.getAttribute('aria-label')).toBe('Retry Update transaction');
    retryBtn.click();
    expect(offlineQueueMock.retryDroppedAction).toHaveBeenCalledOnceWith(rejectedItem);

    const dismissBtn = banner.querySelector('.btn-dismiss-dropped') as HTMLButtonElement;
    expect(dismissBtn.getAttribute('aria-label')).toBe('Dismiss notice for Update transaction');
    dismissBtn.click();
    expect(offlineQueueMock.dismissDroppedAction).toHaveBeenCalledOnceWith(rejectedItem);
  });

  it('disables retrying while queue is syncing', () => {
    offlineQueueMock.droppedActions.set([rejectedItem]);
    offlineQueueMock.syncing.set(true);
    fixture.detectChanges();

    const retryBtn = (fixture.nativeElement as HTMLElement).querySelector(
      '.btn-retry-dropped'
    ) as HTMLButtonElement;
    expect(retryBtn.disabled).toBeTrue();
  });

  it('describes rejected actions and errors accurately and filters out HTML error pages', () => {
    expect(
      component.describeDroppedAction({
        url: '/api/bank/transactions/txn_2',
        method: 'PATCH',
        status: 400,
      })
    ).toBe('Update transaction');

    expect(
      component.describeDroppedAction({
        url: '/api/budgets/months/2026-12',
        method: 'DELETE',
        status: 400,
      })
    ).toBe('Remove monthly budget override');

    expect(
      component.droppedActionDetail({
        url: '/api/bank/transactions/txn_2',
        method: 'PATCH',
        status: 401,
      })
    ).toContain('session expired');

    // HTML response should fallback to generic HTTP status message
    expect(
      component.droppedActionDetail({
        url: '/api/bank/transactions/sync',
        method: 'POST',
        status: 502,
        responseBody: '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>',
      })
    ).toBe('The server was unavailable after several attempts (HTTP 502).');
  });
});
