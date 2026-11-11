import { DurableObject } from 'cloudflare:workers';
import { applyOperation, validateOperation } from '../app/dist/operations.js';

const STORAGE_KEY = 'shared-list';
const MAX_BODY_BYTES = 1024 * 1024;
const apiPaths = new Set(['/api/list', '/api/sync']);
const encoder = new TextEncoder();

const initialState = () => ({ revision: 0, tasks: [] });
const snapshot = state => ({ revision: state.revision, tasks: state.tasks });
const json = (value, status = 200, headers = {}) => Response.json(value, {
  status,
  headers: { 'Cache-Control': 'no-store', ...headers },
});

class RequestError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

async function readOperation(request) {
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    throw new RequestError('Send list actions as JSON.', 415);
  }
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) throw new RequestError('List action is too large.', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError('Missing list action.');
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_BODY_BYTES) { await reader.cancel(); throw new RequestError('List action is too large.', 413); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let input;
  try { input = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new RequestError('Invalid JSON list action.'); }
  if (!input || typeof input !== 'object' || typeof input.operationId !== 'string'
    || !/^[A-Za-z0-9_-]{1,128}$/.test(input.operationId)) throw new RequestError('Invalid operation ID.');
  return { operationId: input.operationId, action: validateOperation(input.action) };
}

export class SharedList extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    try {
      if (pathname === '/api/sync') {
        if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET' });
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'A WebSocket connection is required.' }, 426);
        const state = await this.ctx.storage.get(STORAGE_KEY) || initialState();
        const [client, server] = Object.values(new WebSocketPair());
        this.ctx.acceptWebSocket(server);
        server.send(JSON.stringify(snapshot(state)));
        return new Response(null, { status: 101, webSocket: client });
      }
      if (pathname !== '/api/list') return json({ error: 'Not found.' }, 404);
      if (request.method === 'GET') return json(snapshot(await this.ctx.storage.get(STORAGE_KEY) || initialState()));
      if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' });
      const { operationId, action } = await readOperation(request);
      const result = await this.ctx.storage.transaction(async transaction => {
        let state = await transaction.get(STORAGE_KEY) || initialState();
        // Keep receipts separately from the list so a device reconnecting after
        // a long absence can never replay an acknowledged edit as a new one.
        // Convert receipts from the earlier bounded local-development format.
        if (Array.isArray(state.processed)) {
          for (let offset = 0; offset < state.processed.length; offset += 128) {
            const receipts = Object.fromEntries(state.processed.slice(offset, offset + 128)
              .map(id => [`operation:${id}`, true]));
            await transaction.put(receipts);
          }
          state = snapshot(state);
          await transaction.put(STORAGE_KEY, state);
        }
        const receiptKey = `operation:${operationId}`;
        if (await transaction.get(receiptKey)) return { state, changed: false };
        // Import only into a brand-new shared list. A stale browser must never
        // restore tasks that were intentionally deleted from an existing list.
        const tasks = action.type === 'import' && state.revision !== 0
          ? state.tasks : applyOperation(state.tasks, action);
        const changed = JSON.stringify(tasks) !== JSON.stringify(state.tasks);
        const next = {
          revision: state.revision + (changed ? 1 : 0), tasks,
        };
        if (encoder.encode(JSON.stringify(next)).byteLength > MAX_BODY_BYTES) throw new RequestError('The list has reached its storage limit.', 413);
        await transaction.put({ [STORAGE_KEY]: next, [receiptKey]: true });
        return { state: next, changed };
      });
      const current = snapshot(result.state);
      if (result.changed) this.broadcast(current);
      return json(current);
    } catch (error) {
      if (error instanceof RequestError || error instanceof TypeError) return json({ error: error.message }, error.status || 400);
      console.error('Shared list request failed.', error);
      return json({ error: 'Unable to access the shared list. Please retry.' }, 500);
    }
  }

  broadcast(state) {
    const message = JSON.stringify(state);
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.send(message); }
      catch { try { socket.close(1011, 'Reconnect to update the list.'); } catch { /* Already closed. */ } }
    }
  }

  webSocketMessage(socket, message) {
    if (message === 'ping') socket.send('pong');
  }

  webSocketClose(socket) {
    try { socket.close(1000); } catch { /* Already closed. */ }
  }

  webSocketError(socket) {
    try { socket.close(1011, 'Reconnect to update the list.'); } catch { /* Already closed. */ }
  }
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (apiPaths.has(pathname)) {
      const id = env.TODO_LIST.idFromName('shared-list');
      return env.TODO_LIST.get(id).fetch(request);
    }
    if (pathname.startsWith('/api/')) return json({ error: 'Not found.' }, 404);
    return env.ASSETS.fetch(request);
  },
};
