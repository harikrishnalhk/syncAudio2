export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const MIN_SYNC_TRIM_MS = -50;
export const MAX_SYNC_TRIM_MS = 200;
export const NEUTRAL_DELAY_BASELINE_MS = 50;

export interface ClockSample {
  /** Client send timestamp (ms) */
  t1: number;
  /** Server receive timestamp (ms) */
  t2: number;
  /** Server reply timestamp (ms) */
  t3: number;
  /** Client receive timestamp (ms) */
  t4: number;
}

export interface ClockSyncEstimate {
  offsetMs: number;
  rttMs: number;
  jitterMs: number;
}

export interface OpusOptimizeOptions {
  bitrateKbps?: number;
  ptimeMs?: number;
  stereo?: boolean;
}

/**
 * Strips whitespace/hyphens and uppercases a raw session code.
 */
export function normalizeRoomCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, ROOM_CODE_LENGTH);
}

/**
 * Validates that a session code has exactly 6 allowed alphanumeric characters.
 */
export function isValidRoomCode(raw: string): boolean {
  const normalized = normalizeRoomCode(raw);
  if (normalized.length !== ROOM_CODE_LENGTH) {
    return false;
  }
  for (const ch of normalized) {
    if (!ROOM_CODE_ALPHABET.includes(ch) && !/^[A-Z0-9]$/.test(ch)) {
      return false;
    }
  }
  return true;
}

/**
 * Formats a 6-character code into readable XXX-XXX grouping for display.
 */
export function formatRoomCode(raw: string): string {
  const normalized = normalizeRoomCode(raw);
  if (normalized.length <= 3) {
    return normalized;
  }
  return `${normalized.slice(0, 3)}-${normalized.slice(3)}`;
}

/**
 * Clamps user sync trim in milliseconds to [-50, +200].
 */
export function clampSyncTrimMs(trimMs: number): number {
  if (!Number.isFinite(trimMs)) {
    return 0;
  }
  return Math.max(MIN_SYNC_TRIM_MS, Math.min(MAX_SYNC_TRIM_MS, Math.round(trimMs)));
}

/**
 * Maps user-facing sync trim (-50ms to +200ms) onto a non-negative Web Audio DelayNode time (seconds).
 * A 50ms neutral baseline allows pulling a lagging speaker up to 50ms earlier relative to sibling speakers.
 */
export function trimMsToDelaySeconds(trimMs: number): number {
  const clamped = clampSyncTrimMs(trimMs);
  return (NEUTRAL_DELAY_BASELINE_MS + clamped) / 1000;
}

/**
 * Computes NTP-style filtered clock offset, RTT, and jitter from a sliding window of samples.
 * Rejects high-RTT Wi-Fi spikes by keeping the lowest-RTT half of samples before taking the median.
 */
export function computeClockSync(samples: ClockSample[]): ClockSyncEstimate {
  if (samples.length === 0) {
    return { offsetMs: 0, rttMs: 0, jitterMs: 0 };
  }

  const parsed = samples
    .map((s) => {
      const rtt = Math.max(0, s.t4 - s.t1 - (s.t3 - s.t2));
      const offset = (s.t2 - s.t1 + (s.t3 - s.t4)) / 2;
      return { rtt, offset };
    })
    .filter((entry) => Number.isFinite(entry.rtt) && Number.isFinite(entry.offset));

  if (parsed.length === 0) {
    return { offsetMs: 0, rttMs: 0, jitterMs: 0 };
  }

  const sortedByRtt = [...parsed].sort((a, b) => a.rtt - b.rtt);
  const keepCount = Math.max(1, Math.ceil(sortedByRtt.length / 2));
  const bestSamples = sortedByRtt.slice(0, keepCount);

  const offsets = bestSamples.map((s) => s.offset).sort((a, b) => a - b);
  const mid = Math.floor(offsets.length / 2);
  const medianOffset =
    offsets.length % 2 === 0
      ? (offsets[mid - 1] + offsets[mid]) / 2
      : offsets[mid];

  const avgRtt =
    bestSamples.reduce((sum, s) => sum + s.rtt, 0) / bestSamples.length;

  let jitter = 0;
  if (parsed.length > 1) {
    let diffSum = 0;
    for (let i = 1; i < parsed.length; i += 1) {
      diffSum += Math.abs(parsed[i].rtt - parsed[i - 1].rtt);
    }
    jitter = diffSum / (parsed.length - 1);
  }

  return {
    offsetMs: Math.round(medianOffset * 10) / 10,
    rttMs: Math.round(avgRtt * 10) / 10,
    jitterMs: Math.round(jitter * 10) / 10,
  };
}

/**
 * Optimizes a WebRTC SDP offer/answer for ultra-low-latency high-fidelity local Wi-Fi Opus audio:
 * - 10ms packetization (ptime=10, minptime=10)
 * - Stereo 256 kbps CBR
 * - Disables DTX and in-band FEC overhead for clean LAN playback
 */
export function optimizeOpusSdp(
  sdp: string,
  options: OpusOptimizeOptions = {}
): string {
  const bitrateBps = Math.round((options.bitrateKbps ?? 256) * 1000);
  const ptimeMs = options.ptimeMs ?? 10;
  const stereo = options.stereo ?? true;

  const lineEnding = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);

  let opusPayloadType: string | null = null;
  for (const line of lines) {
    const match = /^a=rtpmap:(\d+)\s+opus\/48000(?:\/2)?$/i.exec(line.trim());
    if (match) {
      opusPayloadType = match[1];
      break;
    }
  }

  if (!opusPayloadType) {
    return sdp;
  }

  const desiredParams: Record<string, string> = {
    minptime: String(ptimeMs),
    stereo: stereo ? '1' : '0',
    'sprop-stereo': stereo ? '1' : '0',
    maxaveragebitrate: String(bitrateBps),
    cbr: '1',
    useinbandfec: '0',
    usedtx: '0',
  };

  let fmtpUpdated = false;
  let inAudioSection = false;
  let hasPtime = false;
  let hasMaxPtime = false;
  const output: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (line.startsWith('m=')) {
      if (inAudioSection) {
        if (!hasPtime) output.push(`a=ptime:${ptimeMs}`);
        if (!hasMaxPtime) output.push(`a=maxptime:${ptimeMs}`);
      }
      inAudioSection = line.startsWith('m=audio ');
      hasPtime = false;
      hasMaxPtime = false;
      output.push(line);
      continue;
    }

    if (inAudioSection && line.startsWith('a=ptime:')) {
      hasPtime = true;
      output.push(`a=ptime:${ptimeMs}`);
      continue;
    }

    if (inAudioSection && line.startsWith('a=maxptime:')) {
      hasMaxPtime = true;
      output.push(`a=maxptime:${ptimeMs}`);
      continue;
    }

    const fmtpPrefix = `a=fmtp:${opusPayloadType} `;
    if (line.startsWith(fmtpPrefix)) {
      const existingRaw = line.slice(fmtpPrefix.length).trim();
      const paramMap = new Map<string, string>();
      if (existingRaw.length > 0) {
        for (const pair of existingRaw.split(';')) {
          const trimmed = pair.trim();
          if (!trimmed) continue;
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx > 0) {
            paramMap.set(
              trimmed.slice(0, eqIdx).trim().toLowerCase(),
              trimmed.slice(eqIdx + 1).trim()
            );
          }
        }
      }
      for (const [k, v] of Object.entries(desiredParams)) {
        paramMap.set(k, v);
      }
      const serialized = Array.from(paramMap.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join(';');
      output.push(`${fmtpPrefix}${serialized}`);
      fmtpUpdated = true;
      continue;
    }

    output.push(line);

    if (
      !fmtpUpdated &&
      line.trim().toLowerCase().startsWith(`a=rtpmap:${opusPayloadType} opus/`)
    ) {
      const nextLine = lines[i + 1] ?? '';
      if (!nextLine.startsWith(fmtpPrefix)) {
        const serialized = Object.entries(desiredParams)
          .map(([k, v]) => `${k}=${v}`)
          .join(';');
        output.push(`${fmtpPrefix}${serialized}`);
        fmtpUpdated = true;
      }
    }
  }

  if (inAudioSection) {
    if (!hasPtime) output.push(`a=ptime:${ptimeMs}`);
    if (!hasMaxPtime) output.push(`a=maxptime:${ptimeMs}`);
  }

  return output.join(lineEnding);
}

/**
 * Extracts a normalized IPv4 /24 subnet prefix (e.g., "192.168.1") from an IP address string.
 */
export function extractIpv4Subnet(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const cleaned = ip.trim().replace(/^::ffff:/i, '');
  if (cleaned === '::1' || cleaned === '127.0.0.1' || cleaned === 'localhost') {
    return '127.0.0';
  }
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(cleaned);
  if (!match) return null;
  const octets = [match[1], match[2], match[3], match[4]].map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return null;
  return `${octets[0]}.${octets[1]}.${octets[2]}`;
}

/**
 * Returns true if two client IPs/subnets appear to be on the same local Wi-Fi network.
 */
export function isSameLocalSubnet(
  subnetA: string | null,
  subnetB: string | null
): boolean {
  if (!subnetA || !subnetB) {
    return true;
  }
  if (subnetA === '127.0.0' || subnetB === '127.0.0') {
    return true;
  }
  return subnetA === subnetB;
}
