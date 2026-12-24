import crypto = require('crypto');

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// Require `Authorization: Bearer <METRICS_AUTH_TOKEN>` on /metrics.
// Fails closed (401) if METRICS_AUTH_TOKEN is unset or does not match.
export = (req, res, next) => {
  const expectedToken = (process.env.METRICS_AUTH_TOKEN || '').trim();
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const providedToken = match ? match[1].trim() : '';

  if (!expectedToken || !providedToken || !constantTimeEquals(providedToken, expectedToken)) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    return res.status(401).json({ error: 'Unauthorized' });
  }

  return next();
};
