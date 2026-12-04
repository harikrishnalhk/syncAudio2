import { randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  ClientToServerMessage,
  NetworkInfoResponse,
  RoomLookupResponse,
  ServerToClientMessage,
} from './shared/protocol.ts';
import {
  getClientIpFromRequest,
  getClientSubnetFromRequest,
  getLocalLanAddresses,
} from './server/network.ts';
import { RoomManager } from './server/rooms.ts';
import { normalizeRoomCode } from './src/lib/audioSync.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IS_PROD = process.env.NODE_ENV === 'production';
const PORT = IS_PROD ? Number(process.env.PORT ?? 3000) : 3000;

function sendMessage(socket: WebSocket | undefined, payload: ServerToClientMessage): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return;
  }
  socket.send(JSON.stringify(payload));
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json());

  const roomManager = new RoomManager();
  const sockets = new Map<string, WebSocket>();

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', time: Date.now() });
  });

  app.get('/api/network-info', (req, res) => {
    const payload: NetworkInfoResponse = {
      lanAddresses: getLocalLanAddresses(),
      clientIp: getClientIpFromRequest(req),
      clientSubnet: getClientSubnetFromRequest(req),
      port: PORT,
      serverTime: Date.now(),
    };
    res.json(payload);
  });

  app.get('/api/rooms/:code', (req, res) => {
    const normalized = normalizeRoomCode(req.params.code ?? '');
    const room = roomManager.lookupRoom(normalized);
    if (!room) {
      const response: RoomLookupResponse = {
        exists: false,
        code: normalized,
      };
      res.status(404).json(response);
      return;
    }

    const response: RoomLookupResponse = {
      exists: true,
      code: room.code,
      masterName: room.masterName,
      networkMode: room.networkMode,
      broadcasting: room.broadcasting,
      listenerCount: room.listeners.length,
      maxListeners: room.maxListeners,
      full: room.listeners.length >= room.maxListeners,
    };
    res.json(response);
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', (ws, req) => {
    const peerId = randomUUID();
    const clientSubnet = getClientSubnetFromRequest(req);
    sockets.set(peerId, ws);

    const broadcastRoomUpdate = (
      masterId: string,
      listenerIds: string[],
      room: ReturnType<RoomManager['lookupRoom']>
    ) => {
      if (!room) return;
      sendMessage(sockets.get(masterId), { type: 'room:updated', room });
      for (const lid of listenerIds) {
        sendMessage(sockets.get(lid), { type: 'room:updated', room });
      }
    };

    const cleanupPeer = () => {
      const outcome = roomManager.leavePeer(peerId);
      if (outcome.type === 'master-closed') {
        for (const lid of outcome.affectedListenerIds) {
          sendMessage(sockets.get(lid), {
            type: 'room:closed',
            reason: 'The Master host ended this broadcast session.',
          });
        }
      } else if (outcome.type === 'listener-left') {
        sendMessage(sockets.get(outcome.masterId), {
          type: 'listener:left',
          listenerId: peerId,
          room: outcome.room,
        });
        for (const listener of outcome.room.listeners) {
          sendMessage(sockets.get(listener.id), {
            type: 'room:updated',
            room: outcome.room,
          });
        }
      }
    };

    ws.on('message', (raw) => {
      const receiveTime = Date.now();
      let msg: ClientToServerMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientToServerMessage;
      } catch {
        sendMessage(ws, {
          type: 'error',
          code: 'BAD_REQUEST',
          message: 'Malformed signaling message.',
        });
        return;
      }

      if (!msg || typeof msg.type !== 'string') {
        return;
      }

      switch (msg.type) {
        case 'sync:ping': {
          sendMessage(ws, {
            type: 'sync:pong',
            t1: typeof msg.t1 === 'number' ? msg.t1 : receiveTime,
            t2: receiveTime,
            t3: Date.now(),
          });
          break;
        }

        case 'room:create': {
          const networkMode =
            msg.networkMode === 'hybrid-stun' ? 'hybrid-stun' : 'lan-p2p';
          const room = roomManager.createRoom({
            masterId: peerId,
            masterName: typeof msg.masterName === 'string' ? msg.masterName : 'Master Host',
            masterSubnet: clientSubnet,
            networkMode,
          });
          sendMessage(ws, { type: 'room:created', peerId, room });
          break;
        }

        case 'room:join': {
          const deviceType =
            msg.deviceType === 'ios' || msg.deviceType === 'android'
              ? msg.deviceType
              : 'desktop';
          const result = roomManager.joinRoom({
            rawCode: typeof msg.code === 'string' ? msg.code : '',
            listenerId: peerId,
            name: typeof msg.name === 'string' ? msg.name : 'Listener',
            deviceType,
            subnet: clientSubnet,
          });

          if (!result.ok) {
            sendMessage(ws, {
              type: 'error',
              code: result.errorCode,
              message: result.message,
            });
            return;
          }

          sendMessage(ws, {
            type: 'room:joined',
            peerId,
            masterId: result.masterId,
            room: result.room,
          });

          if (!result.alreadyPresent) {
            sendMessage(sockets.get(result.masterId), {
              type: 'listener:joined',
              listener: result.listener,
              room: result.room,
            });
            for (const other of result.room.listeners) {
              if (other.id !== peerId) {
                sendMessage(sockets.get(other.id), {
                  type: 'room:updated',
                  room: result.room,
                });
              }
            }
          }
          break;
        }

        case 'room:leave': {
          cleanupPeer();
          break;
        }

        case 'room:mode': {
          const networkMode =
            msg.networkMode === 'hybrid-stun' ? 'hybrid-stun' : 'lan-p2p';
          const updated = roomManager.setNetworkMode(peerId, networkMode);
          const ctx = roomManager.getPeerContext(peerId);
          if (updated && ctx) {
            broadcastRoomUpdate(ctx.masterId, ctx.listenerIds, updated);
          }
          break;
        }

        case 'room:broadcast-state': {
          const updated = roomManager.setBroadcastState(
            peerId,
            Boolean(msg.broadcasting),
            msg.sourceKind,
            typeof msg.sourceLabel === 'string' ? msg.sourceLabel : 'Audio Input'
          );
          const ctx = roomManager.getPeerContext(peerId);
          if (updated && ctx) {
            broadcastRoomUpdate(ctx.masterId, ctx.listenerIds, updated);
          }
          break;
        }

        case 'signal:offer':
        case 'signal:answer':
        case 'signal:ice': {
          const ctx = roomManager.getPeerContext(peerId);
          if (!ctx) return;
          const targetId = msg.targetId;
          const allowedTarget =
            ctx.role === 'master'
              ? ctx.listenerIds.includes(targetId)
              : targetId === ctx.masterId;
          if (!allowedTarget) return;

          if (msg.type === 'signal:offer') {
            sendMessage(sockets.get(targetId), {
              type: 'signal:offer',
              fromId: peerId,
              sdp: msg.sdp,
            });
          } else if (msg.type === 'signal:answer') {
            sendMessage(sockets.get(targetId), {
              type: 'signal:answer',
              fromId: peerId,
              sdp: msg.sdp,
            });
          } else {
            sendMessage(sockets.get(targetId), {
              type: 'signal:ice',
              fromId: peerId,
              candidate: msg.candidate,
            });
          }
          break;
        }

        case 'listener:telemetry': {
          const updated = roomManager.updateListenerTelemetry(peerId, {
            syncOffsetMs: msg.syncOffsetMs,
            channelMode: msg.channelMode,
            rttMs: msg.rttMs,
            icePath: msg.icePath,
            connectionState: msg.connectionState,
          });
          if (updated) {
            sendMessage(sockets.get(updated.masterId), {
              type: 'room:updated',
              room: updated.room,
            });
          }
          break;
        }

        case 'listener:mute': {
          const result = roomManager.setListenerMuted(
            peerId,
            msg.listenerId,
            Boolean(msg.muted)
          );
          if (result) {
            sendMessage(sockets.get(msg.listenerId), {
              type: 'listener:muted',
              muted: result.listener.mutedByMaster,
            });
            sendMessage(ws, {
              type: 'room:updated',
              room: result.room,
            });
          }
          break;
        }

        case 'listener:kick': {
          const result = roomManager.kickListener(peerId, msg.listenerId);
          if (result) {
            sendMessage(sockets.get(result.kickedId), {
              type: 'listener:kicked',
              reason: 'Removed from the session by the Master host.',
            });
            sendMessage(ws, {
              type: 'listener:left',
              listenerId: result.kickedId,
              room: result.room,
            });
            for (const other of result.room.listeners) {
              sendMessage(sockets.get(other.id), {
                type: 'room:updated',
                room: result.room,
              });
            }
          }
          break;
        }
      }
    });

    ws.on('close', () => {
      cleanupPeer();
      sockets.delete(peerId);
    });

    ws.on('error', () => {
      cleanupPeer();
      sockets.delete(peerId);
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });

    // When HMR is disabled in middlewareMode, Vite 8's default /@vite/client still
    // attempts to open an HMR WebSocket to port 24678. Serve a clean WebSocket-free
    // client module that preserves style injection and import.meta.hot compatibility.
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SyncAudio signaling & web server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SyncAudio server:', err);
  process.exit(1);
});
