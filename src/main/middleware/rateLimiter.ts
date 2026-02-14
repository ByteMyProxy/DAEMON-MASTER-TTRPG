import rateLimit from 'express-rate-limit';

/**
 * Rate limiting middleware to prevent abuse.
 * Prevents insecure design vulnerabilities (OWASP A04:2021) - SECURITY FIX #2
 */
export const assignmentRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  message: { error: 'Too many assignment requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

export const exportRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  message: { error: 'Too many export requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});
