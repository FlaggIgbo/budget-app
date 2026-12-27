import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ConfirmDeletePasskeyDialogComponent } from './confirm-delete-passkey-dialog.component';

describe('ConfirmDeletePasskeyDialogComponent', () => {
  let fixture: ComponentFixture<ConfirmDeletePasskeyDialogComponent>;
  let closeSpy: jasmine.Spy;

  beforeEach(async () => {
    closeSpy = jasmine.createSpy('close').and.returnValue(Promise.resolve());

    await TestBed.configureTestingModule({
      imports: [ConfirmDeletePasskeyDialogComponent],
      providers: [
        provideNoopAnimations(),
        { provide: MAT_DIALOG_DATA, useValue: { phone: '+15551234567' } },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ConfirmDeletePasskeyDialogComponent);
    fixture.detectChanges();
  });

  it('explains that SMS verification remains available after deleting the passkey', () => {
    const text = (fixture.nativeElement as HTMLElement).textContent || '';
    expect(text).toContain('Delete passkey?');
    expect(text).toContain('SMS verification code');
    expect(text).toContain('+15551234567');
  });

  it('closes with true only after confirming', () => {
    const confirmBtn = (fixture.nativeElement as HTMLElement).querySelector(
      '.btn-confirm-delete-passkey'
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
