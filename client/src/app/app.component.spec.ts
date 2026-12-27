import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WritableSignal, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { AppComponent } from './app.component';
import { DroppedMutationItem, OfflineQueueService } from './services/offline-queue.service';

describe('AppComponent offline feedback', () => {
  let fixture: ComponentFixture<AppComponent>;
  let component: AppComponent;
  let offlineQueueMock: {
    isOnline: WritableSignal<boolean>;
    pendingCount: WritableSignal<number>;
    syncing: WritableSignal<boolean>;
    droppedActions: WritableSignal<DroppedMutationItem[]>;
    flushQueue: jasmine.Spy;
    retryDroppedAction: jasmine.Spy;
    dismissDroppedAction: jasmine.Spy;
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
      isOnline: signal(true),
      pendingCount: signal(0),
      syncing: signal(false),
      droppedActions: signal<DroppedMutationItem[]>([]),
      flushQueue: jasmine.createSpy('flushQueue').and.returnValue(Promise.resolve()),
      retryDroppedAction: jasmine
        .createSpy('retryDroppedAction')
        .and.returnValue(Promise.resolve()),
      dismissDroppedAction: jasmine.createSpy('dismissDroppedAction'),
    };

    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [provideRouter([]), { provide: OfflineQueueService, useValue: offlineQueueMock }],
    }).compileComponents();

    fixture = TestBed.createComponent(AppComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('reports rejected queued actions with details, retry, and dismiss controls', () => {
    offlineQueueMock.droppedActions.set([rejectedItem]);
    fixture.detectChanges();

    const banner = (fixture.nativeElement as HTMLElement).querySelector(
      '.rejected-actions-banner'
    ) as HTMLElement;
    expect(banner).toBeTruthy();
    expect(banner.getAttribute('role')).toBe('alert');

    const text = normalizedText(banner);
    expect(text).toContain("1 queued action couldn't be synced");
    expect(text).toContain('Update transaction');
    expect(text).toContain('Transaction was removed by a newer bank sync (HTTP 409).');
    expect(text).toContain('Retry it or dismiss to remove this notice.');

    const retryBtn = banner.querySelector('.btn-retry-dropped') as HTMLButtonElement;
    expect(retryBtn.disabled).toBeFalse();
    retryBtn.click();
    expect(offlineQueueMock.retryDroppedAction).toHaveBeenCalledOnceWith(rejectedItem);

    const dismissBtn = banner.querySelector('.btn-dismiss-dropped') as HTMLButtonElement;
    dismissBtn.click();
    expect(offlineQueueMock.dismissDroppedAction).toHaveBeenCalledOnceWith(rejectedItem);
  });

  it('disables retrying while the offline queue is syncing', () => {
    offlineQueueMock.droppedActions.set([rejectedItem]);
    offlineQueueMock.syncing.set(true);
    fixture.detectChanges();

    const retryBtn = (fixture.nativeElement as HTMLElement).querySelector(
      '.btn-retry-dropped'
    ) as HTMLButtonElement;
    expect(retryBtn.disabled).toBeTrue();
  });

  it('describes rejected actions and errors in user-friendly language', () => {
    expect(
      component.describeDroppedAction({
        url: '/api/bank/transactions/txn_2',
        method: 'PATCH',
        status: 400,
      })
    ).toBe('Update transaction');
    expect(
      component.describeDroppedAction({
        url: '/api/bank/rules/rule_1',
        method: 'DELETE',
        status: 400,
      })
    ).toBe('Delete transaction rule');
    expect(
      component.describeDroppedAction({
        url: '/api/unknown/path',
        method: 'POST',
        status: 400,
      })
    ).toBe('POST /api/unknown/path');

    expect(
      component.droppedActionDetail({
        url: '/api/bank/transactions/txn_2',
        method: 'PATCH',
        status: 401,
      })
    ).toContain('session expired');
    expect(
      component.droppedActionDetail({
        url: '/api/bank/transactions/sync',
        method: 'POST',
        status: 503,
        responseBody: { error: 'Service unavailable.' },
      })
    ).toBe('Service unavailable (HTTP 503).');
    expect(
      component.droppedActionDetail({
        url: '/api/chat/ask',
        method: 'POST',
        status: 400,
      })
    ).toBe('The server rejected this action (HTTP 400).');
  });

  it('keeps showing the offline queue banner and sync action when actions are queued', () => {
    offlineQueueMock.isOnline.set(false);
    offlineQueueMock.pendingCount.set(2);
    fixture.detectChanges();

    const text = normalizedText(
      (fixture.nativeElement as HTMLElement).querySelector('.offline-queue-banner')
    );
    expect(text).toContain('You are offline.');
    expect(text).toContain('2 queued actions will sync automatically');

    offlineQueueMock.isOnline.set(true);
    fixture.detectChanges();

    const syncBtn = (fixture.nativeElement as HTMLElement).querySelector(
      '.btn-flush-queue'
    ) as HTMLButtonElement;
    expect(syncBtn).toBeTruthy();
    syncBtn.click();
    expect(offlineQueueMock.flushQueue).toHaveBeenCalled();
  });
});
