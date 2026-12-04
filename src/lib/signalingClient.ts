import type {
  ClientToServerMessage,
  ServerToClientMessage,
} from '../../shared/protocol';
import {
  computeClockSync,
  type ClockSample,
  type ClockSyncEstimate,
} from './audioSync';

export type SignalingStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

type MessageListener = (msg: ServerToClientMessage) => void;
type StatusListener = (status: SignalingStatus) => void;
type ClockListener = (estimate: ClockSyncEstimate) => void;

export class SignalingClient {
  private ws: WebSocket | null = null;
  private status: SignalingStatus = 'closed';
  private closedByUser = false;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private pingTimer: number | null = null;
  private samples: ClockSample[] = [];
  private pendingMessages: ClientToServerMessage[] = [];

  private messageListeners = new Set<MessageListener>();
  private statusListeners = new Set<StatusListener>();
  private clockListeners = new Set<ClockListener>();

  getStatus(): SignalingStatus {
    return this.status;
  }

  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.closedByUser = false;
    this.setStatus(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.setStatus('open');

      while (this.pendingMessages.length > 0) {
        const queued = this.pendingMessages.shift();
        if (queued) this.send(queued);
      }

      this.startClockSync();
    };

    ws.onmessage = (event) => {
      const receiveTime = Date.now();
      let msg: ServerToClientMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerToClientMessage;
      } catch {
        return;
      }

      if (msg.type === 'sync:pong') {
        this.samples.push({
          t1: msg.t1,
          t2: msg.t2,
          t3: msg.t3,
          t4: receiveTime,
        });
        if (this.samples.length > 10) {
          this.samples.shift();
        }
        const estimate = computeClockSync(this.samples);
        for (const cb of this.clockListeners) {
          cb(estimate);
        }
        return;
      }

      for (const cb of this.messageListeners) {
        cb(msg);
      }
    };

    ws.onclose = () => {
      this.stopClockSync();
      this.ws = null;
      if (this.closedByUser) {
        this.setStatus('closed');
        return;
      }
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose will trigger reconnect cleanly
    };
  }

  send(msg: ClientToServerMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else if (msg.type !== 'sync:ping') {
      this.pendingMessages.push(msg);
      if (this.pendingMessages.length > 32) {
        this.pendingMessages.shift();
      }
    }
  }

  onMessage(cb: MessageListener): () => void {
    this.messageListeners.add(cb);
    return () => this.messageListeners.delete(cb);
  }

  onStatus(cb: StatusListener): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => this.statusListeners.delete(cb);
  }

  onClockSync(cb: ClockListener): () => void {
    this.clockListeners.add(cb);
    return () => this.clockListeners.delete(cb);
  }

  disconnect(): void {
    this.closedByUser = true;
    this.stopClockSync();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.pendingMessages = [];
    this.setStatus('closed');
  }

  private setStatus(next: SignalingStatus): void {
    this.status = next;
    for (const cb of this.statusListeners) {
      cb(next);
    }
  }

  private scheduleReconnect(): void {
    this.setStatus('reconnecting');
    this.reconnectAttempts += 1;
    const delayMs = Math.min(4000, 400 * Math.pow(1.6, this.reconnectAttempts - 1));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedByUser) {
        this.connect();
      }
    }, delayMs);
  }

  private startClockSync(): void {
    this.stopClockSync();
    // Burst initial 3 pings quickly to lock clock offset immediately
    this.send({ type: 'sync:ping', t1: Date.now() });
    window.setTimeout(() => {
      if (this.status === 'open') this.send({ type: 'sync:ping', t1: Date.now() });
    }, 250);
    window.setTimeout(() => {
      if (this.status === 'open') this.send({ type: 'sync:ping', t1: Date.now() });
    }, 600);

    this.pingTimer = window.setInterval(() => {
      if (this.status === 'open') {
        this.send({ type: 'sync:ping', t1: Date.now() });
      }
    }, 2500);
  }

  private stopClockSync(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
