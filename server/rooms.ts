import { randomInt } from 'node:crypto';
import {
  MAX_LISTENERS,
  type AudioSourceKind,
  type ChannelMode,
  type IcePathType,
  type ListenerSnapshot,
  type NetworkMode,
  type PeerConnectionStatus,
  type RoomSnapshot,
} from '../shared/protocol.ts';
import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  clampSyncTrimMs,
  isSameLocalSubnet,
  normalizeRoomCode,
} from '../src/lib/audioSync.ts';

interface InternalRoom {
  code: string;
  masterId: string;
  masterName: string;
  masterSubnet: string | null;
  networkMode: NetworkMode;
  broadcasting: boolean;
  sourceKind: AudioSourceKind;
  sourceLabel: string;
  listeners: Map<string, ListenerSnapshot>;
  createdAt: number;
}

export type JoinRoomResult =
  | {
      ok: true;
      room: RoomSnapshot;
      masterId: string;
      listener: ListenerSnapshot;
      alreadyPresent: boolean;
    }
  | {
      ok: false;
      errorCode: 'INVALID_CODE' | 'ROOM_NOT_FOUND' | 'ROOM_FULL';
      message: string;
    };

export class RoomManager {
  private rooms = new Map<string, InternalRoom>();
  private peerToRoom = new Map<string, { code: string; role: 'master' | 'listener' }>();
  private maxListeners: number;

  constructor(maxListeners = MAX_LISTENERS) {
    this.maxListeners = maxListeners;
  }

  private generateUniqueCode(): string {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
        code += ROOM_CODE_ALPHABET[randomInt(0, ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    throw new Error('Failed to generate unique session code');
  }

  private toSnapshot(room: InternalRoom): RoomSnapshot {
    return {
      code: room.code,
      masterName: room.masterName,
      masterSubnet: room.masterSubnet,
      networkMode: room.networkMode,
      broadcasting: room.broadcasting,
      sourceKind: room.sourceKind,
      sourceLabel: room.sourceLabel,
      maxListeners: this.maxListeners,
      listeners: Array.from(room.listeners.values()),
      createdAt: room.createdAt,
    };
  }

  createRoom(params: {
    masterId: string;
    masterName: string;
    masterSubnet: string | null;
    networkMode: NetworkMode;
  }): RoomSnapshot {
    // Clean up any existing session owned by this peer
    this.leavePeer(params.masterId);

    const code = this.generateUniqueCode();
    const safeName = params.masterName.trim().slice(0, 32) || 'Master Host';

    const room: InternalRoom = {
      code,
      masterId: params.masterId,
      masterName: safeName,
      masterSubnet: params.masterSubnet,
      networkMode: params.networkMode,
      broadcasting: false,
      sourceKind: 'tone',
      sourceLabel: 'Sync Test Tone',
      listeners: new Map(),
      createdAt: Date.now(),
    };

    this.rooms.set(code, room);
    this.peerToRoom.set(params.masterId, { code, role: 'master' });
    return this.toSnapshot(room);
  }

  lookupRoom(rawCode: string): RoomSnapshot | null {
    const code = normalizeRoomCode(rawCode);
    if (code.length !== ROOM_CODE_LENGTH) return null;
    const room = this.rooms.get(code);
    return room ? this.toSnapshot(room) : null;
  }

  joinRoom(params: {
    rawCode: string;
    listenerId: string;
    name: string;
    deviceType: 'ios' | 'android' | 'desktop';
    subnet: string | null;
  }): JoinRoomResult {
    const code = normalizeRoomCode(params.rawCode);
    if (code.length !== ROOM_CODE_LENGTH) {
      return {
        ok: false,
        errorCode: 'INVALID_CODE',
        message: 'Enter a valid 6-character session code.',
      };
    }

    const room = this.rooms.get(code);
    if (!room) {
      return {
        ok: false,
        errorCode: 'ROOM_NOT_FOUND',
        message: `No active broadcast found for code ${code.slice(0, 3)}-${code.slice(3)}.`,
      };
    }

    // Idempotent guard: if this peer already joined this room, return existing entry
    const existing = room.listeners.get(params.listenerId);
    if (existing) {
      return {
        ok: true,
        room: this.toSnapshot(room),
        masterId: room.masterId,
        listener: existing,
        alreadyPresent: true,
      };
    }

    if (room.listeners.size >= this.maxListeners) {
      return {
        ok: false,
        errorCode: 'ROOM_FULL',
        message: `This session has reached the maximum of ${this.maxListeners} connected devices.`,
      };
    }

    // Remove listener from any prior room first
    this.leavePeer(params.listenerId);

    const safeName =
      params.name.trim().slice(0, 32) ||
      `Listener ${room.listeners.size + 1}`;

    const listener: ListenerSnapshot = {
      id: params.listenerId,
      name: safeName,
      deviceType: params.deviceType,
      sameNetwork: isSameLocalSubnet(room.masterSubnet, params.subnet),
      subnet: params.subnet,
      mutedByMaster: false,
      syncOffsetMs: 0,
      channelMode: 'stereo',
      rttMs: null,
      icePath: 'negotiating',
      connectionState: 'connecting',
      joinedAt: Date.now(),
    };

    room.listeners.set(params.listenerId, listener);
    this.peerToRoom.set(params.listenerId, { code, role: 'listener' });

    return {
      ok: true,
      room: this.toSnapshot(room),
      masterId: room.masterId,
      listener,
      alreadyPresent: false,
    };
  }

  setNetworkMode(masterId: string, networkMode: NetworkMode): RoomSnapshot | null {
    const room = this.getRoomOwnedByMaster(masterId);
    if (!room) return null;
    room.networkMode = networkMode;
    return this.toSnapshot(room);
  }

  setBroadcastState(
    masterId: string,
    broadcasting: boolean,
    sourceKind: AudioSourceKind,
    sourceLabel: string
  ): RoomSnapshot | null {
    const room = this.getRoomOwnedByMaster(masterId);
    if (!room) return null;
    room.broadcasting = broadcasting;
    room.sourceKind = sourceKind;
    room.sourceLabel = sourceLabel.trim().slice(0, 48) || 'Audio Input';
    return this.toSnapshot(room);
  }

  setListenerMuted(
    masterId: string,
    listenerId: string,
    muted: boolean
  ): { room: RoomSnapshot; listener: ListenerSnapshot } | null {
    const room = this.getRoomOwnedByMaster(masterId);
    if (!room) return null;
    const listener = room.listeners.get(listenerId);
    if (!listener) return null;
    listener.mutedByMaster = muted;
    return { room: this.toSnapshot(room), listener };
  }

  kickListener(
    masterId: string,
    listenerId: string
  ): { room: RoomSnapshot; kickedId: string } | null {
    const room = this.getRoomOwnedByMaster(masterId);
    if (!room) return null;
    if (!room.listeners.has(listenerId)) return null;
    room.listeners.delete(listenerId);
    this.peerToRoom.delete(listenerId);
    return { room: this.toSnapshot(room), kickedId: listenerId };
  }

  updateListenerTelemetry(
    listenerId: string,
    telemetry: {
      syncOffsetMs: number;
      channelMode: ChannelMode;
      rttMs: number | null;
      icePath: IcePathType;
      connectionState: PeerConnectionStatus;
    }
  ): { room: RoomSnapshot; masterId: string } | null {
    const membership = this.peerToRoom.get(listenerId);
    if (!membership || membership.role !== 'listener') return null;
    const room = this.rooms.get(membership.code);
    if (!room) return null;
    const listener = room.listeners.get(listenerId);
    if (!listener) return null;

    listener.syncOffsetMs = clampSyncTrimMs(telemetry.syncOffsetMs);
    listener.channelMode = telemetry.channelMode;
    listener.rttMs =
      telemetry.rttMs !== null && Number.isFinite(telemetry.rttMs)
        ? Math.max(0, Math.round(telemetry.rttMs * 10) / 10)
        : null;
    listener.icePath = telemetry.icePath;
    listener.connectionState = telemetry.connectionState;

    return { room: this.toSnapshot(room), masterId: room.masterId };
  }

  getPeerContext(peerId: string): {
    code: string;
    role: 'master' | 'listener';
    masterId: string;
    listenerIds: string[];
  } | null {
    const membership = this.peerToRoom.get(peerId);
    if (!membership) return null;
    const room = this.rooms.get(membership.code);
    if (!room) return null;
    return {
      code: room.code,
      role: membership.role,
      masterId: room.masterId,
      listenerIds: Array.from(room.listeners.keys()),
    };
  }

  leavePeer(peerId: string):
    | { type: 'none' }
    | { type: 'master-closed'; code: string; affectedListenerIds: string[] }
    | { type: 'listener-left'; code: string; masterId: string; room: RoomSnapshot } {
    const membership = this.peerToRoom.get(peerId);
    if (!membership) {
      return { type: 'none' };
    }
    this.peerToRoom.delete(peerId);

    const room = this.rooms.get(membership.code);
    if (!room) {
      return { type: 'none' };
    }

    if (membership.role === 'master') {
      const affectedListenerIds = Array.from(room.listeners.keys());
      for (const lid of affectedListenerIds) {
        this.peerToRoom.delete(lid);
      }
      this.rooms.delete(room.code);
      return {
        type: 'master-closed',
        code: room.code,
        affectedListenerIds,
      };
    }

    room.listeners.delete(peerId);
    return {
      type: 'listener-left',
      code: room.code,
      masterId: room.masterId,
      room: this.toSnapshot(room),
    };
  }

  private getRoomOwnedByMaster(masterId: string): InternalRoom | null {
    const membership = this.peerToRoom.get(masterId);
    if (!membership || membership.role !== 'master') return null;
    return this.rooms.get(membership.code) ?? null;
  }
}
