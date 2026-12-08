import { Injectable, isDevMode } from '@angular/core';
import posthog from 'posthog-js';
import { posthogConfig } from '../../environments/posthog.config';

@Injectable({ providedIn: 'root' })
export class PostHogService {
  private initialized = false;

  init(): void {
    const projectToken = posthogConfig.projectToken?.trim();
    const host = posthogConfig.host?.trim();

    if (!projectToken || !host) {
      if (isDevMode()) {
        if (!projectToken) {
          console.error(
            new Error(
              'POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_PROJECT_TOKEN is configured'
            )
          );
        }

        if (!host) {
          console.error(
            new Error(
              'POSTHOG_HOST variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_HOST is configured'
            )
          );
        }
      }

      return;
    }

    posthog.init(projectToken, {
      api_host: host,
      logs: {
        serviceName: 'budget-app-web',
        environment: isDevMode() ? 'development' : 'production',
      },
    });
    this.initialized = true;
    posthog.logger.info('browser_analytics_initialized', { runtime: 'angular' });
  }

  capture(event: string, properties?: Record<string, unknown>): void {
    if (this.initialized) {
      posthog.capture(event, properties);
    }
  }

  identify(distinctId: string, properties?: Record<string, unknown>): void {
    if (this.initialized) {
      posthog.identify(distinctId, properties);
    }
  }

  reset(): void {
    if (this.initialized) {
      posthog.reset();
    }
  }

  captureException(error: unknown, additionalProperties?: Record<string, unknown>): void {
    if (this.initialized) {
      posthog.captureException(error, additionalProperties);
    }
  }
}
