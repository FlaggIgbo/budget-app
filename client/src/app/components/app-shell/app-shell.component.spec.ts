import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { AppShellComponent } from './app-shell.component';
import { PwaService } from '../../services/pwa.service';
import { ThemeService } from '../../services/theme.service';

describe('AppShellComponent', () => {
  let fixture: ComponentFixture<AppShellComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppShellComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        {
          provide: PwaService,
          useValue: {
            canInstall: signal(false).asReadonly(),
            promptInstall: jasmine.createSpy('promptInstall'),
          },
        },
        {
          provide: ThemeService,
          useValue: {
            mode: signal<'light' | 'dark' | 'system'>('light').asReadonly(),
            cycleMode: jasmine.createSpy('cycleMode'),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
  });

  it('toggles the mobile hamburger navigation menu and closes it when a link is clicked', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('#mobile-nav-menu')).toBeNull();

    const menuBtn = el.querySelector('.btn-mobile-menu') as HTMLButtonElement;
    expect(menuBtn).toBeTruthy();
    menuBtn.click();
    fixture.detectChanges();

    const mobileNav = el.querySelector('#mobile-nav-menu');
    expect(mobileNav).toBeTruthy();
    expect(mobileNav?.textContent).toContain('Home');
    expect(mobileNav?.textContent).toContain('Budgets');
    expect(mobileNav?.textContent).toContain('Accounts');
    expect(mobileNav?.textContent).toContain('Assistant');
    expect(mobileNav?.textContent).toContain('Profile');

    const firstLink = mobileNav?.querySelector('.mobile-nav-link') as HTMLAnchorElement;
    firstLink.click();
    fixture.detectChanges();
    expect(el.querySelector('#mobile-nav-menu')).toBeNull();
  });
});
