export const MAX_LISTENERS = 16;

export type NetworkMode = 'lan-p2p' | 'hybrid-stun';

export type ChannelMode = 'stereo' | 'left' | 'right';

export type AudioSourceKind = 'system' | 'line-in' | 'file' | 'tone';

export type PeerConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export type IcePathType = 'lan-direct' | 'stun' | 'relay' | 'negotiating';

export interface ListenerSnapshot {
  id: string;
  name: string;
  deviceType: 'ios' | 'android' | 'desktop';
  sameNetwork: boolean;
  subnet: string | null;
  mutedByMaster: boolean;
  syncOffsetMs: number;
  channelMode: ChannelMode;
  rttMs: number | null;
  icePath: IcePathType;
  connectionState: PeerConnectionStatus;
  joinedAt: number;
}

export interface RoomSnapshot {
  code: string;
  masterName: string;
  masterSubnet: string | null;
  networkMode: NetworkMode;
  broadcasting: boolean;
  sourceKind: AudioSourceKind;
  sourceLabel: string;
  maxListeners: number;
  listeners: ListenerSnapshot[];
  createdAt: number;
}

export interface NetworkInfoResponse {
  lanAddresses: string[];
  clientIp: string | null;
  clientSubnet: string | null;
  port: number;
  serverTime: number;
}

export interface RoomLookupResponse {
  exists: boolean;
  code: string;
  masterName?: string;
  networkMode?: NetworkMode;
  broadcasting?: boolean;
  listenerCount?: number;
  maxListeners?: number;
  full?: boolean;
}

export interface SignalDescriptionPayload {
  type: 'offer' | 'answer';
  sdp: string;
}

export interface SignalCandidatePayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

export type ClientToServerMessage =
  | {
      type: 'room:create';
      masterName: string;
      networkMode: NetworkMode;
    }
  | {
      type: 'room:join';
      code: string;
      name: string;
      deviceType: 'ios' | 'android' | 'desktop';
    }
  | {
      type: 'room:leave';
    }
  | {
      type: 'room:mode';
      networkMode: NetworkMode;
    }
  | {
      type: 'room:broadcast-state';
      broadcasting: boolean;
      sourceKind: AudioSourceKind;
      sourceLabel: string;
    }
  | {
      type: 'signal:offer';
      targetId: string;
      sdp: SignalDescriptionPayload;
    }
  | {
      type: 'signal:answer';
      targetId: string;
      sdp: SignalDescriptionPayload;
    }
  | {
      type: 'signal:ice';
      targetId: string;
      candidate: SignalCandidatePayload;
    }
  | {
      type: 'listener:telemetry';
      syncOffsetMs: number;
      channelMode: ChannelMode;
      rttMs: number | null;
      icePath: IcePathType;
      connectionState: PeerConnectionStatus;
    }
  | {
      type: 'listener:mute';
      listenerId: string;
      muted: boolean;
    }
  | {
      type: 'listener:kick';
      listenerId: string;
    }
  | {
      type: 'sync:ping';
      t1: number;
    };

export type ServerToClientMessage =
  | {
      type: 'room:created';
      peerId: string;
      room: RoomSnapshot;
    }
  | {
      type: 'room:joined';
      peerId: string;
      masterId: string;
      room: RoomSnapshot;
    }
  | {
      type: 'room:updated';
      room: RoomSnapshot;
    }
  | {
      type: 'room:closed';
      reason: string;
    }
  | {
      type: 'listener:joined';
      listener: ListenerSnapshot;
      room: RoomSnapshot;
    }
  | {
      type: 'listener:left';
      listenerId: string;
      room: RoomSnapshot;
    }
  | {
      type: 'listener:muted';
      muted: boolean;
    }
  | {
      type: 'listener:kicked';
      reason: string;
    }
  | {
      type: 'signal:offer';
      fromId: string;
      sdp: SignalDescriptionPayload;
    }
  | {
      type: 'signal:answer';
      fromId: string;
      sdp: SignalDescriptionPayload;
    }
  | {
      type: 'signal:ice';
      fromId: string;
      candidate: SignalCandidatePayload;
    }
  | {
      type: 'sync:pong';
      t1: number;
      t2: number;
      t3: number;
    }
  | {
      type: 'error';
      code:
        | 'INVALID_CODE'
        | 'ROOM_NOT_FOUND'
        | 'ROOM_FULL'
        | 'UNAUTHORIZED'
        | 'BAD_REQUEST';
      message: string;
    };
