import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { PostHogService } from '../services/posthog.service';
import { extractApiErrorMessage } from '../utils/http-error.util';

export const httpErrorInterceptor: HttpInterceptorFn = (req, next) => {
  const posthog = inject(PostHogService);

  return next(req).pipe(
    catchError((err: unknown) => {
      if (err instanceof HttpErrorResponse && (err.status >= 500 || err.status === 0)) {
        const backendMessage = extractApiErrorMessage(err);
        const exception = new Error(
          backendMessage
            ? `HTTP ${err.status} ${req.method} ${req.url}: ${backendMessage}`
            : `HTTP ${err.status} ${req.method} ${req.url}`
        );
        exception.name = 'HttpErrorResponse';

        posthog.captureException(exception, {
          http_status: err.status,
          http_method: req.method,
          http_url: req.url,
          backend_message: backendMessage || null,
        });
      }

      return throwError(() => err);
    })
  );
};
