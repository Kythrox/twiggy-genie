/** Error model for the agent runtime: an HTTP status plus a stable machine-readable code. */
export class AgentError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AgentError';
  }

  static unauthorized(message = 'Sign in to continue.'): AgentError {
    return new AgentError(401, 'UNAUTHENTICATED', message);
  }

  static badRequest(code: string, message: string, details?: Record<string, unknown>): AgentError {
    return new AgentError(400, code, message, details);
  }

  static notFound(message: string, code = 'NOT_FOUND'): AgentError {
    return new AgentError(404, code, message);
  }

  static conflict(code: string, message: string, details?: Record<string, unknown>): AgentError {
    return new AgentError(409, code, message, details);
  }
}

/** A tool returned `isError: true`. The code and message come from the commerce layer. */
export class ToolError extends AgentError {
  constructor(
    public readonly tool: string,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(400, code, message, details);
    this.name = 'ToolError';
  }
}
