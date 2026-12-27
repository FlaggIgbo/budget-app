import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import {
  TransactionDetailData,
  TransactionDetailDialogComponent,
} from './transaction-detail-dialog.component';

describe('TransactionDetailDialogComponent', () => {
  function setup(data: TransactionDetailData) {
    const closeSpy = jasmine.createSpy('close');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [TransactionDetailDialogComponent],
      providers: [
        provideNoopAnimations(),
        { provide: MatDialogRef, useValue: { close: closeSpy } },
        { provide: MAT_DIALOG_DATA, useValue: data },
      ],
    });
    const fixture = TestBed.createComponent(TransactionDetailDialogComponent);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, closeSpy };
  }

  it('allows editing description and category for a posted transaction and shows bank text', () => {
    const { fixture, component, closeSpy } = setup({
      transaction: {
        id: 'txn_1',
        date: '2026-11-18',
        description: 'Nomans',
        rawDescription: 'TST* NOMANS LIC NY',
        amount: -38.5,
        category: 'Food & Drink',
        pending: false,
        accountName: 'Checking',
        institutionName: 'Chase',
      },
      categories: ['Food & Drink', 'Club', 'Other'],
    });

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('TST* NOMANS LIC NY');
    expect(el.querySelector('.detail-badges')?.textContent?.trim()).toBe('Confirmed');
    expect(component.isPending).toBeFalse();
    expect(component.canSave()).toBeTrue();

    component.descriptionInput.set('  Nomans Dinner  ');
    component.selectedCategory.set('Club');
    component.save();

    expect(closeSpy).toHaveBeenCalledWith({
      action: 'save',
      description: 'Nomans Dinner',
      category: 'Club',
    });
  });

  it('disables editing and displays a pending notice when transaction is pending', () => {
    const { fixture, component, closeSpy } = setup({
      transaction: {
        id: 'txn_2',
        date: '2026-11-19',
        description: 'Refuge',
        rawDescription: 'SQ *REFUGE',
        amount: -45,
        category: 'Club',
        pending: true,
        accountName: 'Checking',
        institutionName: 'Chase',
      },
      categories: ['Food & Drink', 'Club', 'Other'],
    });

    const el = fixture.nativeElement as HTMLElement;
    expect(component.isPending).toBeTrue();
    expect(component.canSave()).toBeFalse();
    expect(el.querySelector('.detail-badges')?.textContent?.trim()).toBe('Pending');
    expect(el.textContent).toContain('Pending transactions can be edited once they post.');

    component.save();
    expect(closeSpy).not.toHaveBeenCalled();
  });
});
