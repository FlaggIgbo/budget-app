import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WritableSignal, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { AppComponent } from './app.component';
import { DroppedMutationItem, OfflineQueueService } from './services/offline-queue.service';

describe('AppComponent offline feedback', () => {
  let fixture: ComponentFixture<AppComponent>;
  let offlineQueueMock: {
    isOnline: WritableSignal<boolean>;
    pendingCount: WritableSignal<number>;
    syncing: WritableSignal<boolean>;
    droppedActions: WritableSignal<DroppedMutationItem[]>;
    flushQueue: jasmine.Spy;
    retryDroppedAction: jasmine.Spy;
    dismissDroppedAction: jasmine.Spy;
    droppedActionKey: (item: DroppedMutationItem) => string;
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
      dismissDroppedAction: jasmine
        .createSpy('dismissDroppedAction')
        .and.returnValue(Promise.resolve()),
      droppedActionKey: (item: DroppedMutationItem) => `id:${item.id}`,
    };

    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [provideRouter([]), { provide: OfflineQueueService, useValue: offlineQueueMock }],
    }).compileComponents();

    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
  });

  it('renders the rejected actions banner component', () => {
    const bannerComponent = (fixture.nativeElement as HTMLElement).querySelector(
      'app-rejected-actions-banner'
    );
    expect(bannerComponent).toBeTruthy();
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
