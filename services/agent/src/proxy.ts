/**
 * Minimal reverse proxy for the single-public-port deployment.
 *
 * The agent process owns the public port. `/mcp` is forwarded to the MCP server and
 * `/api/eval/` is forwarded to the commerce API, so one host serves the web app, the MCP
 * endpoint and the evaluation token endpoint. Bodies stream through unchanged; the MCP
 * transport keeps its own authentication and JSON-RPC handling.
 */
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
]);

export function proxyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  target: URL,
  path = `${target.pathname}${target.search}`,
): void {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name)) continue;
    headers[name] = value;
  }
  headers['x-forwarded-host'] = String(req.headers.host ?? '');
  const remote = req.socket.remoteAddress ?? '';
  const prior = req.headers['x-forwarded-for'];
  headers['x-forwarded-for'] = prior ? `${String(prior)}, ${remote}` : remote;
  headers['x-forwarded-proto'] = String(req.headers['x-forwarded-proto'] ?? 'http');

  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const upstream = send(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      method: req.method,
      path,
      headers,
    },
    (upstreamRes) => {
      const responseHeaders: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined || HOP_BY_HOP.has(name)) continue;
        responseHeaders[name] = value;
      }
      res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
      upstreamRes.pipe(res);
    },
  );

  upstream.on('error', () => {
    if (!res.headersSent) {
      const body = JSON.stringify({
        error: { code: 'UPSTREAM_UNAVAILABLE', message: 'The upstream service is not reachable.' },
      });
      res.writeHead(502, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
      });
      res.end(body);
    } else {
      res.end();
    }
  });

  req.pipe(upstream);
}
