import { createHubConnection, RelayError } from './hub-connection.ts';
import type { RpcMessage } from './jsonrpc.ts';
import { RELAY_VERSION } from './version.ts';

/** The protocol version the `smartsell` CLI asks for; the hub answers with the one it speaks. */
export const CLI_PROTOCOL_VERSION = '2025-11-25';

export interface ToolCallResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
}

/** A JSON-RPC error answer (not a tool error): an unknown method or tool, or a hub that refused the request. */
export class McpCallError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'McpCallError';
    this.code = code;
    this.data = data;
  }
}

export interface HubClientOptions { hubOrigin: string; token: string; fetch?: typeof fetch; clientName?: string }

/**
 * A one-shot MCP client over the hub's Streamable HTTP endpoint (`<hub>/mcp`), the same transport and token the relay
 * forwards with. The CLI calls the hub tools exactly as an agent would, so every rule the hub enforces applies (E52).
 */
export async function connectHub({ hubOrigin, token, fetch, clientName = 'smartsell-cli' }: HubClientOptions) {
  const connection = createHubConnection({ hubOrigin, token, fetch });
  let next = 0;
  async function request(method: string, params: Record<string, unknown>) {
    const id = `${clientName}-${++next}`;
    let reply: RpcMessage | undefined;
    await connection.send({ jsonrpc: '2.0', id, method, params }, message => {
      if (message.id === id && message.method === undefined) reply = message;
    });
    if (!reply) throw new RelayError('SmartSell did not answer this request.', 'SmartSell 沒有回應這個請求。');
    if (reply.error && typeof reply.error === 'object') {
      const error = reply.error as { code?: unknown; message?: unknown; data?: unknown };
      throw new McpCallError(typeof error.code === 'number' ? error.code : -32603, typeof error.message === 'string' ? error.message : 'SmartSell returned an error.', error.data);
    }
    return reply.result;
  }
  await request('initialize', { protocolVersion: CLI_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: clientName, version: RELAY_VERSION } });
  await connection.send({ jsonrpc: '2.0', method: 'notifications/initialized' }, () => undefined);
  return {
    async call(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
      const result = await request('tools/call', { name, arguments: args });
      if (!result || typeof result !== 'object') throw new RelayError('SmartSell returned no tool result.', 'SmartSell 沒有回傳工具結果。');
      return result as ToolCallResult;
    },
  };
}
export type HubClient = Awaited<ReturnType<typeof connectHub>>;
