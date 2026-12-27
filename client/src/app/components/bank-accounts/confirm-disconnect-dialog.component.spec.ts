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

  it('renders the destructive disconnect action with explicit error styling instead of legacy warn color', () => {
    const confirmBtn = (fixture.nativeElement as HTMLElement).querySelector(
      '.btn-confirm-disconnect'
    ) as HTMLButtonElement;

    expect(confirmBtn).toBeTruthy();
    expect(confirmBtn.textContent?.trim()).toBe('Disconnect');
    expect(confirmBtn.getAttribute('color')).toBeNull();
    expect(confirmBtn.classList.contains('mat-mdc-unelevated-button')).toBeTrue();
  });

  it('only closes with true when disconnect is confirmed', () => {
    const confirmBtn = (fixture.nativeElement as HTMLElement).querySelector(
      '.btn-confirm-disconnect'
    ) as HTMLButtonElement;
    confirmBtn.click();
    expect(closeSpy).toHaveBeenCalledWith(true);

    const cancelBtn = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button')
    ).find((btn) => btn.textContent?.trim() === 'Cancel') as HTMLButtonElement;
    cancelBtn.click();
    expect(closeSpy).toHaveBeenCalledWith(false);
  });
});
