import pino from 'pino';

export function createLogger(level: string, env: string): pino.Logger {
  return pino({
    level,
    base: { service: 'signalpipe-api', env },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-api-key"]',
        '*.secret',
        '*.secretEncrypted',
        '*.apiKey',
      ],
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
