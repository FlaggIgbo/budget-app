import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ConfirmDisconnectDialogComponent } from './confirm-disconnect-dialog.component';

describe('ConfirmDisconnectDialogComponent', () => {
  let fixture: ComponentFixture<ConfirmDisconnectDialogComponent>;
  let closeSpy: jasmine.Spy;

  beforeEach(async () => {
    closeSpy = jasmine.createSpy('close').and.returnValue(Promise.resolve());

    await TestBed.configureTestingModule({
      imports: [ConfirmDisconnectDialogComponent],
      providers: [
        provideNoopAnimations(),
        { provide: MAT_DIALOG_DATA, useValue: { institutionName: 'Chase' } },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ConfirmDisconnectDialogComponent);
    fixture.detectChanges();
  });

  it('warns that disconnecting permanently deletes synced history and limits reconnection recovery', () => {
    const text = (fixture.nativeElement as HTMLElement).textContent || '';
    expect(text).toContain('Disconnect Chase?');
    expect(text).toContain('permanently deletes');
    expect(text).toContain('all synced transaction history');
    expect(text).toContain('Automatic syncing will stop immediately');
    expect(text).toContain('only import transactions that Plaid still provides');
  });

  it('only closes with true when disconnect is confirmed', () => {
    const buttons = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button')
    ) as HTMLButtonElement[];
    const cancelBtn = buttons.find((btn) => btn.textContent?.trim() === 'Cancel');
    const disconnectBtn = buttons.find((btn) => btn.textContent?.trim() === 'Disconnect');

    expect(cancelBtn).toBeTruthy();
    expect(disconnectBtn).toBeTruthy();

    cancelBtn?.click();
    expect(closeSpy).toHaveBeenCalledWith(false);

    disconnectBtn?.click();
    expect(closeSpy).toHaveBeenCalledWith(true);
  });
});
