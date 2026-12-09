import { Component, computed, inject } from '@angular/core';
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
          <a routerLink="/dashboard" class="shell-brand" aria-label="Budget App Home">
            <mat-icon class="shell-brand-mark" aria-hidden="true">account_balance_wallet</mat-icon>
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
          </div>
        </div>
      </mat-toolbar>

      <main class="shell-main">
        <router-outlet />
      </main>

      <nav class="shell-bottom-nav" aria-label="Mobile navigation">
        <a
          routerLink="/dashboard"
          routerLinkActive="bottom-tab--active"
          [routerLinkActiveOptions]="{ exact: true }"
          class="bottom-tab"
        >
          <span class="bottom-tab-pill">
            <mat-icon>home</mat-icon>
          </span>
          <span class="bottom-tab-label">Home</span>
        </a>
        <a routerLink="/accounts" routerLinkActive="bottom-tab--active" class="bottom-tab">
          <span class="bottom-tab-pill">
            <mat-icon>account_balance</mat-icon>
          </span>
          <span class="bottom-tab-label">Accounts</span>
        </a>
        <a routerLink="/chat" routerLinkActive="bottom-tab--active" class="bottom-tab">
          <span class="bottom-tab-pill">
            <mat-icon>auto_awesome</mat-icon>
          </span>
          <span class="bottom-tab-label">Assistant</span>
        </a>
        <a routerLink="/profile" routerLinkActive="bottom-tab--active" class="bottom-tab">
          <span class="bottom-tab-pill">
            <mat-icon>person_outline</mat-icon>
          </span>
          <span class="bottom-tab-label">Profile</span>
        </a>
      </nav>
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
        border-bottom: var(--rule-hair) solid var(--color-rule);
        box-shadow: none;
        position: sticky;
        top: 0;
        z-index: var(--z-sticky-nav);
        height: 56px;
        padding: 0;
      }

      .shell-toolbar-inner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-md);
        width: 100%;
        max-width: var(--container);
        margin: 0 auto;
        padding: 0 var(--gutter);
      }

      .shell-brand {
        display: inline-flex;
        align-items: center;
        gap: var(--space-xs);
        text-decoration: none;
        color: var(--color-ink);
        flex-shrink: 0;
      }

      .shell-brand-mark {
        font-size: 20px;
        width: 20px;
        height: 20px;
        color: var(--color-accent);
      }

      .shell-brand-name {
        font-family: var(--font-display);
        font-size: var(--text-lg);
        font-weight: 500;
        letter-spacing: var(--tracking-display);
      }

      .shell-desktop-nav {
        display: flex;
        align-items: center;
        gap: var(--space-2xs);
      }

      .shell-utilities {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        flex-shrink: 0;
      }

      .btn-theme-toggle {
        width: 44px;
        height: 44px;
        color: var(--color-muted);
      }

      .btn-install-app {
        min-height: 36px;
        font-size: var(--text-sm);
        font-weight: 500;
        color: var(--color-accent);
      }

      .shell-main {
        flex: 1;
        min-width: 0;
      }

      .shell-bottom-nav {
        display: none;
      }

      @media (max-width: 768px) {
        .shell-toolbar {
          height: 56px;
        }

        .shell-toolbar-inner {
          padding: 0 16px;
        }

        .shell-desktop-nav {
          display: none;
        }

        .shell-main {
          padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px));
        }

        .shell-bottom-nav {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          position: fixed;
          bottom: 0;
          left: 0;
          right: 0;
          z-index: var(--z-sticky-nav);
          background: var(--toolbar-bg);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          border-top: var(--rule-hair) solid var(--color-rule);
          padding: var(--space-2xs) var(--space-xs)
            calc(var(--space-2xs) + env(safe-area-inset-bottom, 0px));
        }

        .bottom-tab {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: var(--space-3xs);
          min-height: 48px;
          text-decoration: none;
          color: var(--color-muted);
          font-size: var(--text-xs);
          font-weight: 500;
          -webkit-tap-highlight-color: transparent;
        }

        .bottom-tab-pill {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 44px;
          height: 28px;
          border-radius: var(--radius-pill);
          transition:
            background-color var(--dur-micro) var(--ease-out),
            color var(--dur-micro) var(--ease-out);
        }

        .bottom-tab-pill mat-icon {
          font-size: 20px;
          width: 20px;
          height: 20px;
        }

        .bottom-tab--active {
          color: var(--color-cool);
          font-weight: 500;
        }

        .bottom-tab--active .bottom-tab-pill {
          background-color: var(--color-cool-soft);
          color: var(--color-cool);
        }
      }
    `,
  ],
})
export class AppShellComponent {
  readonly theme = inject(ThemeService);
  private readonly pwa = inject(PwaService);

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

  installApp(): void {
    this.pwa.promptInstall();
  }
}
