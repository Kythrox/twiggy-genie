/**
 * MCP client for the agent.
 *
 * This is the official `@modelcontextprotocol/sdk` client over the same Streamable HTTP
 * endpoint that Claude Desktop or the Inspector use. The agent has no other path to food data:
 * every search, menu read and cart write goes through these tools.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AgentError, ToolError } from './errors.ts';

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpConnection {
  listTools(): Promise<McpToolDefinition[]>;
  call(name: string, args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

interface CallToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: { type: string; text?: string }[];
}

function readTextPayload(result: CallToolResult): Record<string, unknown> {
  const text = result.content?.find((entry) => entry.type === 'text')?.text;
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { message: text };
  }
}

export async function openMcpConnection(url: string, token: string): Promise<McpConnection> {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'twiggy-genie-agent', version: '1.0.0' });

  try {
    await client.connect(transport);
  } catch (error) {
    throw new AgentError(
      503,
      'MCP_UNAVAILABLE',
      `The MCP server is not reachable at ${url}. Start it with "npm run mcp".`,
      { cause: error instanceof Error ? error.message : String(error) },
    );
  }

  return {
    async listTools() {
      const result = await client.listTools();
      return result.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<
          string,
          unknown
        >,
      }));
    },

    async call(name, args = {}) {
      let result: CallToolResult;
      try {
        result = (await client.callTool({ name, arguments: args })) as CallToolResult;
      } catch (error) {
        // JSON-RPC errors (for example -32602 for a schema violation) arrive here.
        const message = error instanceof Error ? error.message : 'The MCP call failed.';
        throw new ToolError(name, 'MCP_CALL_FAILED', message);
      }

      const payload =
        result.structuredContent && typeof result.structuredContent === 'object'
          ? (result.structuredContent as Record<string, unknown>)
          : readTextPayload(result);

      if (result.isError) {
        const error = (payload.error ?? {}) as {
          code?: string;
          message?: string;
          details?: Record<string, unknown>;
        };
        throw new ToolError(
          name,
          error.code ?? 'TOOL_ERROR',
          error.message ?? 'The tool returned an error.',
          error.details,
        );
      }
      return payload;
    },

    async close() {
      await client.close().catch(() => undefined);
    },
  };
}
