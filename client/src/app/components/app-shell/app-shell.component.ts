import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { PwaService } from '../../services/pwa.service';
import { ThemeService } from '../../services/theme.service';

@Component({
  selector: 'app-shell',
  standalone: true,
  imports: [
    CommonModule,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    MatToolbarModule,
    MatButtonModule,
    MatIconModule,
    MatTooltipModule,
  ],
  template: `
    <div class="shell-layout">
      <mat-toolbar class="shell-toolbar">
        <div class="shell-toolbar-inner">
          <a
            routerLink="/dashboard"
            class="shell-brand"
            aria-label="Budget App Home"
            (click)="closeMobileMenu()"
          >
            <div class="shell-brand-icon">
              <mat-icon>account_balance_wallet</mat-icon>
            </div>
            <span class="shell-brand-name">Budget App</span>
          </a>

          <nav class="shell-desktop-nav" aria-label="Primary navigation">
            <a
              mat-button
              routerLink="/dashboard"
              routerLinkActive="nav-link--active"
              [routerLinkActiveOptions]="{ exact: true }"
              class="nav-pill-link"
            >
              <mat-icon>home</mat-icon>
              <span>Home</span>
            </a>
            <a
              mat-button
              routerLink="/budgets"
              routerLinkActive="nav-link--active"
              class="nav-pill-link"
            >
              <mat-icon>pie_chart</mat-icon>
              <span>Budgets</span>
            </a>
            <a
              mat-button
              routerLink="/accounts"
              routerLinkActive="nav-link--active"
              class="nav-pill-link"
            >
              <mat-icon>account_balance</mat-icon>
              <span>Accounts</span>
            </a>
            <a
              mat-button
              routerLink="/chat"
              routerLinkActive="nav-link--active"
              class="nav-pill-link"
            >
              <mat-icon>auto_awesome</mat-icon>
              <span>Assistant</span>
            </a>
            <a
              mat-button
              routerLink="/profile"
              routerLinkActive="nav-link--active"
              class="nav-pill-link"
            >
              <mat-icon>person_outline</mat-icon>
              <span>Profile</span>
            </a>
          </nav>

          <div class="shell-utilities">
            @if (canInstallApp()) {
              <button
                mat-stroked-button
                type="button"
                class="btn-install-app"
                (click)="installApp()"
              >
                <mat-icon>install_mobile</mat-icon>
                <span class="install-label">Install</span>
              </button>
            }
            <button
              mat-icon-button
              type="button"
              class="btn-theme-toggle"
              (click)="theme.cycleMode()"
              [matTooltip]="themeTooltip()"
              [attr.aria-label]="themeTooltip()"
            >
              <mat-icon>{{ themeIcon() }}</mat-icon>
            </button>
            <button
              mat-icon-button
              type="button"
              class="btn-mobile-menu"
              (click)="toggleMobileMenu()"
              [attr.aria-expanded]="mobileMenuOpen()"
              aria-controls="mobile-nav-menu"
              aria-label="Toggle navigation menu"
            >
              <mat-icon>{{ mobileMenuOpen() ? 'close' : 'menu' }}</mat-icon>
            </button>
          </div>
        </div>
      </mat-toolbar>

      @if (mobileMenuOpen()) {
        <div class="mobile-menu-backdrop" aria-hidden="true" (click)="closeMobileMenu()"></div>
        <nav id="mobile-nav-menu" class="shell-mobile-menu" aria-label="Mobile navigation">
          <a
            routerLink="/dashboard"
            routerLinkActive="mobile-nav-link--active"
            [routerLinkActiveOptions]="{ exact: true }"
            class="mobile-nav-link"
            (click)="closeMobileMenu()"
          >
            <mat-icon>home</mat-icon>
            <span>Home</span>
          </a>
          <a
            routerLink="/budgets"
            routerLinkActive="mobile-nav-link--active"
            class="mobile-nav-link"
            (click)="closeMobileMenu()"
          >
            <mat-icon>pie_chart</mat-icon>
            <span>Budgets</span>
          </a>
          <a
            routerLink="/accounts"
            routerLinkActive="mobile-nav-link--active"
            class="mobile-nav-link"
            (click)="closeMobileMenu()"
          >
            <mat-icon>account_balance</mat-icon>
            <span>Accounts</span>
          </a>
          <a
            routerLink="/chat"
            routerLinkActive="mobile-nav-link--active"
            class="mobile-nav-link"
            (click)="closeMobileMenu()"
          >
            <mat-icon>auto_awesome</mat-icon>
            <span>Assistant</span>
          </a>
          <a
            routerLink="/profile"
            routerLinkActive="mobile-nav-link--active"
            class="mobile-nav-link"
            (click)="closeMobileMenu()"
          >
            <mat-icon>person_outline</mat-icon>
            <span>Profile</span>
          </a>
        </nav>
      }

      <main class="shell-main">
        <router-outlet />
      </main>
    </div>
  `,
  styles: [
    `
      .shell-layout {
        min-height: 100dvh;
        display: flex;
        flex-direction: column;
      }

      .shell-toolbar {
        background: var(--toolbar-bg);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border-bottom: 1px solid var(--mat-sys-outline-variant);
        box-shadow: none;
        position: sticky;
        top: 0;
        z-index: 120;
        height: 64px;
        padding: 0;
      }

      .shell-toolbar-inner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        width: 100%;
        max-width: 1040px;
        margin: 0 auto;
        padding: 0 24px;
      }

      .shell-brand {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        text-decoration: none;
        color: var(--mat-sys-on-surface);
        flex-shrink: 0;
      }

      .shell-brand-icon {
        width: 34px;
        height: 34px;
        border-radius: 10px;
        background: var(--mat-sys-primary);
        color: var(--mat-sys-on-primary);
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .shell-brand-icon mat-icon {
        font-size: 19px;
        width: 19px;
        height: 19px;
      }

      .shell-brand-name {
        font-size: 1.125rem;
        font-weight: 700;
        letter-spacing: -0.02em;
      }

      .shell-desktop-nav {
        display: flex;
        align-items: center;
        gap: 6px;
      }

      .shell-utilities {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }

      .btn-theme-toggle,
      .btn-mobile-menu {
        width: 44px;
        height: 44px;
        color: var(--mat-sys-on-surface-variant);
      }

      .btn-mobile-menu {
        display: none;
      }

      .btn-install-app {
        min-height: 40px;
        font-size: 0.85rem;
        font-weight: 600;
        color: var(--mat-sys-primary);
      }

      .shell-main {
        flex: 1;
        min-width: 0;
      }

      .mobile-menu-backdrop,
      .shell-mobile-menu {
        display: none;
      }

      @media (max-width: 768px) {
        .shell-toolbar {
          height: 56px;
        }

        .shell-toolbar-inner {
          padding: 0 12px 0 16px;
        }

        .shell-desktop-nav {
          display: none;
        }

        .btn-mobile-menu {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          color: var(--mat-sys-on-surface);
        }

        .mobile-menu-backdrop {
          display: block;
          position: fixed;
          inset: 56px 0 0 0;
          z-index: 105;
          background: rgba(15, 23, 42, 0.32);
        }

        .shell-mobile-menu {
          display: flex;
          flex-direction: column;
          gap: 4px;
          position: fixed;
          top: 56px;
          left: 0;
          right: 0;
          z-index: 110;
          padding: 10px 12px 14px;
          background: var(--card-bg);
          border-bottom: 1px solid var(--mat-sys-outline-variant);
          box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14);
        }

        .mobile-nav-link {
          display: flex;
          align-items: center;
          gap: 12px;
          min-height: 46px;
          padding: 0 14px;
          border-radius: 12px;
          text-decoration: none;
          color: var(--mat-sys-on-surface-variant);
          font-size: 0.95rem;
          font-weight: 500;
          transition:
            background-color 0.15s ease,
            color 0.15s ease;
        }

        .mobile-nav-link mat-icon {
          font-size: 20px;
          width: 20px;
          height: 20px;
        }

        .mobile-nav-link--active {
          background-color: var(--mat-sys-primary-container);
          color: var(--mat-sys-on-primary-container);
          font-weight: 600;
        }
      }
    `,
  ],
})
export class AppShellComponent {
  readonly theme = inject(ThemeService);
  private readonly pwa = inject(PwaService);

  readonly mobileMenuOpen = signal(false);
  canInstallApp = computed(() => this.pwa.canInstall());

  themeIcon = computed(() => {
    const mode = this.theme.mode();
    if (mode === 'light') {
      return 'light_mode';
    }
    if (mode === 'dark') {
      return 'dark_mode';
    }
    return 'brightness_auto';
  });

  themeTooltip = computed(() => {
    const mode = this.theme.mode();
    if (mode === 'light') {
      return 'Theme: Light (click for Dark)';
    }
    if (mode === 'dark') {
      return 'Theme: Dark (click for System)';
    }
    return 'Theme: System (click for Light)';
  });

  toggleMobileMenu(): void {
    this.mobileMenuOpen.update((open) => !open);
  }

  closeMobileMenu(): void {
    this.mobileMenuOpen.set(false);
  }

  installApp(): void {
    this.pwa.promptInstall();
  }
}
