import controller = require('../controllers/chat.controller');
import requireAuth = require('../middleware/requireAuth');
import rateLimiters = require('../middleware/rateLimiters');
const { chatMinuteRateLimiter, chatDailyRateLimiter } = rateLimiters;

// LLM Financial Assistant chat routes
export = (app) => {
  app.post(
    '/api/chat/ask',
    requireAuth,
    chatMinuteRateLimiter,
    chatDailyRateLimiter,
    controller.askQuestion
  );
};
