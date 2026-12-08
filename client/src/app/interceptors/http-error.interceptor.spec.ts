import {
  HttpClient,
  HttpErrorResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PostHogService } from '../services/posthog.service';
import { httpErrorInterceptor } from './http-error.interceptor';

describe('httpErrorInterceptor', () => {
  let http: HttpClient;
  let httpTesting: HttpTestingController;
  let posthogSpy: jasmine.SpyObj<PostHogService>;

  beforeEach(() => {
    posthogSpy = jasmine.createSpyObj<PostHogService>('PostHogService', ['captureException']);

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([httpErrorInterceptor])),
        provideHttpClientTesting(),
        { provide: PostHogService, useValue: posthogSpy },
      ],
    });

    http = TestBed.inject(HttpClient);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
  });

  it('reports 5xx HTTP errors to PostHog and rethrows the original error', () => {
    let receivedError: HttpErrorResponse | undefined;

    http.post('/api/bank/exchange-token', { publicToken: 'pub_123' }).subscribe({
      error: (err: HttpErrorResponse) => {
        receivedError = err;
      },
    });

    const req = httpTesting.expectOne('/api/bank/exchange-token');
    req.flush(
      { success: false, message: 'TOKEN_ENCRYPTION_KEY missing' },
      { status: 500, statusText: 'Internal Server Error' }
    );

    expect(receivedError?.status).toBe(500);
    expect(posthogSpy.captureException).toHaveBeenCalledTimes(1);
    const [capturedError, props] = posthogSpy.captureException.calls.mostRecent().args;
    expect(capturedError instanceof Error).toBeTrue();
    expect((capturedError as Error).message).toContain('HTTP 500 POST /api/bank/exchange-token');
    expect((capturedError as Error).message).toContain('TOKEN_ENCRYPTION_KEY missing');
    expect(props).toEqual({
      http_status: 500,
      http_method: 'POST',
      http_url: '/api/bank/exchange-token',
      backend_message: 'TOKEN_ENCRYPTION_KEY missing',
    });
  });

  it('reports network errors (status 0) to PostHog', () => {
    let receivedStatus: number | undefined;

    http.get('/api/bank/enrollments').subscribe({
      error: (err: HttpErrorResponse) => {
        receivedStatus = err.status;
      },
    });

    const req = httpTesting.expectOne('/api/bank/enrollments');
    req.error(new ProgressEvent('error'));

    expect(receivedStatus).toBe(0);
    expect(posthogSpy.captureException).toHaveBeenCalledTimes(1);
  });

  it('does not report 4xx client errors to PostHog', () => {
    let receivedStatus: number | undefined;

    http.post('/api/auth/login', {}).subscribe({
      error: (err: HttpErrorResponse) => {
        receivedStatus = err.status;
      },
    });

    const req = httpTesting.expectOne('/api/auth/login');
    req.flush({ error: 'Invalid credentials' }, { status: 401, statusText: 'Unauthorized' });

    expect(receivedStatus).toBe(401);
    expect(posthogSpy.captureException).not.toHaveBeenCalled();
  });
});
