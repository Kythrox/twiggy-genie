/**
 * One chat turn.
 *
 * Opens one MCP client for the turn, runs the configured agent mode, keeps the transcript in the
 * server-side session and streams events to the browser.
 */
import type { LanguageModel } from 'ai';
import { CommerceClient } from './commerce-client.ts';
import { AgentError } from './errors.ts';
import type { Emit, ToolTrace } from './events.ts';
import { parseIntent } from './intents.ts';
import { openMcpConnection } from './mcp.ts';
import { handleApproval, runPlanner, type TurnDeps } from './planner.ts';
import { runLlm } from './llm.ts';
import { emitState } from './state.ts';
import type { Session, SessionStore } from './sessions.ts';

export interface ChatTurnOptions {
  mcpUrl: string;
  apiUrl: string;
  model: LanguageModel | null;
}

export async function runChatTurn(
  store: SessionStore,
  session: Session,
  message: string,
  emit: Emit,
  options: ChatTurnOptions,
): Promise<void> {
  const traces: ToolTrace[] = [];
  const tracked: Emit = (event, data) => {
    if (event === 'tool') {
      const trace = (data as { trace: ToolTrace }).trace;
      const index = traces.findIndex((entry) => entry.id === trace.id);
      if (index >= 0) traces[index] = trace;
      else traces.push(trace);
    }
    emit(event, data);
  };

  store.addTurn(session, { role: 'user', text: message, tools: [] });

  let connection: Awaited<ReturnType<typeof openMcpConnection>> | null = null;
  try {
    connection = await openMcpConnection(options.mcpUrl, session.token);
    const deps: TurnDeps = {
      session,
      mcp: connection,
      commerce: new CommerceClient(options.apiUrl, session.token),
      emit: tracked,
    };

    const intent = parseIntent(message);
    let text: string;
    // Approval is always handled by the runtime, in both modes. The model never places orders.
    if (session.pending && intent.kind === 'approve') {
      text = await handleApproval(deps, { acknowledgeBulk: intent.acknowledgeBulk });
    } else if (options.model) {
      text = await runLlm(deps, options.model);
    } else {
      text = await runPlanner(deps, message);
    }

    await emitState(deps);
    store.addTurn(session, { role: 'assistant', text, tools: traces });
    emit('done', { turns: session.turns });
  } catch (error) {
    const failure =
      error instanceof AgentError
        ? { code: error.code, message: error.message }
        : {
            code: 'AGENT_ERROR',
            message: 'Genie could not complete that request. Please try again.',
          };
    if (!(error instanceof AgentError)) console.error('[agent] chat turn failed', error);
    emit('error', failure);
    store.addTurn(session, { role: 'assistant', text: failure.message, tools: traces });
    emit('done', { turns: session.turns, error: true });
  } finally {
    await connection?.close();
  }
}
