export class CliError extends Error {
  constructor(code, message, { outcome = 'not_started', details, exitCode } = {}) {
    super(message);
    Object.assign(this, { code, outcome, details, exitCode, safe: true });
  }
}

export function exitCode(error) {
  if (error.exitCode) return error.exitCode;
  if (['INVALID_ARGUMENT', 'commander.missingArgument', 'commander.unknownOption', 'commander.missingMandatoryOptionValue'].includes(error.code)) return 2;
  if (['UNAUTHENTICATED', 'FORBIDDEN'].includes(error.code)) return 3;
  if (['INTERACTION_REQUIRED', 'LOGIN_CHALLENGE_REQUIRED'].includes(error.code)) return 4;
  if (error.code === 'CANCELLED') return 130;
  if (error.outcome === 'unknown' || ['TIMEOUT', 'OUTCOME_UNKNOWN', 'SYNC_NOT_READY', 'RUNTIME_OFFLINE'].includes(error.code)) return 6;
  return 5;
}

export function failure(error) {
  return {
    schemaVersion: 1, status: 'error',
    error: {
      code: error.code || 'INTERNAL',
      message: error.safe ? error.message : 'SDK operation failed; use the error code and traceId for diagnosis.',
      outcome: error.outcome || 'unknown',
      ...(error.traceId ? { traceId: error.traceId } : {}),
      ...(error.details ? { details: error.details } : {}),
    },
  };
}

export function requireText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new CliError('INVALID_ARGUMENT', `${name} is required.`);
  return value;
}
