import sessionService = require('../services/authentication/session.service');
import logger = require('../services/infrastructure/logger.service');

// Check that the user is logged in by delegating session lookup to sessionService
export = async (req, res, next) => {
  const token = req.cookies?.session;

  try {
    const result = await sessionService.verifySessionToken(token);
    if (result.error) {
      return res.status(result.status || 401).json({ error: result.error });
    }

    req.user = result.user;
    req.session = result.session;
    // Slide browser session cookie Max-Age forward in lockstep with Redis inactivity TTL
    if (typeof res.cookie === 'function' && token) {
      res.cookie(
        sessionService.COOKIE_NAME,
        token,
        sessionService.getSessionCookieOptions(result.session?.ttlSeconds)
      );
    }
    if (result.session?.sessionId) {
      res.setHeader('X-Session-Id', result.session.sessionId);
      logger.updateLogContext({
        session_id: result.session.sessionId,
        user_id: result.user.id,
      });
    }
    next();
  } catch (err) {
    next(err);
  }
};
