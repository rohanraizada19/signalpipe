import pino from 'pino';

export function createWorkerLogger(level: string, env: string): pino.Logger {
  return pino({
    level,
    base: { service: 'signalpipe-worker', env },
    redact: {
      paths: ['*.secret', '*.secretEncrypted', '*.signature', '*.authorization'],
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
