export function extractApiErrorMessage(err: unknown, fallback = ''): string {
  const body = (err as { error?: unknown } | null | undefined)?.error;
  if (body && typeof body === 'object') {
    const record = body as { error?: unknown; message?: unknown };
    if (typeof record.error === 'string' && record.error.trim()) {
      return record.error.trim();
    }
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim();
    }
  }
  return fallback;
}
