import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSyncTrimMs,
  computeClockSync,
  extractIpv4Subnet,
  formatRoomCode,
  isSameLocalSubnet,
  isValidRoomCode,
  normalizeRoomCode,
  optimizeOpusSdp,
  trimMsToDelaySeconds,
} from './audioSync';

test('room code normalization, validation, and formatting', () => {
  assert.equal(normalizeRoomCode(' k4m-8p2 '), 'K4M8P2');
  assert.equal(formatRoomCode('k4m8p2'), 'K4M-8P2');
  assert.equal(isValidRoomCode('K4M-8P2'), true);
  assert.equal(isValidRoomCode('ABC'), false);
  assert.equal(isValidRoomCode(''), false);
});

test('sync trim clamping and neutral delay baseline mapping', () => {
  assert.equal(clampSyncTrimMs(-120), -50);
  assert.equal(clampSyncTrimMs(400), 200);
  assert.equal(clampSyncTrimMs(12.6), 13);

  assert.equal(trimMsToDelaySeconds(0), 0.05);
  assert.equal(trimMsToDelaySeconds(-50), 0);
  assert.equal(trimMsToDelaySeconds(150), 0.2);
});

test('NTP clock sync rejects high-RTT Wi-Fi spikes', () => {
  const estimate = computeClockSync([
    { t1: 1000, t2: 1012, t3: 1013, t4: 1005 }, // RTT = 4ms, offset = +10ms
    { t1: 2000, t2: 2012, t3: 2013, t4: 2005 }, // RTT = 4ms, offset = +10ms
    { t1: 3000, t2: 3090, t3: 3091, t4: 3200 }, // Spike! RTT = 199ms
    { t1: 4000, t2: 4013, t3: 4014, t4: 4006 }, // RTT = 5ms, offset = +10.5ms
  ]);

  assert.ok(estimate.rttMs <= 5, `Expected low filtered RTT, got ${estimate.rttMs}`);
  assert.ok(
    Math.abs(estimate.offsetMs - 10) <= 0.5,
    `Expected offset near +10ms, got ${estimate.offsetMs}`
  );
});

test('Opus SDP optimizer sets 10ms ptime, 256kbps stereo, and disables DTX/FEC', () => {
  const sampleSdp = [
    'v=0',
    'o=- 12345 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 0',
    'c=IN IP4 0.0.0.0',
    'a=rtpmap:111 opus/48000/2',
    'a=fmtp:111 minptime=20;useinbandfec=1',
    'a=rtpmap:0 PCMU/8000',
  ].join('\r\n');

  const optimized = optimizeOpusSdp(sampleSdp, {
    bitrateKbps: 256,
    ptimeMs: 10,
    stereo: true,
  });

  assert.match(optimized, /a=fmtp:111 .*minptime=10/);
  assert.match(optimized, /a=fmtp:111 .*stereo=1/);
  assert.match(optimized, /a=fmtp:111 .*maxaveragebitrate=256000/);
  assert.match(optimized, /a=fmtp:111 .*cbr=1/);
  assert.match(optimized, /a=fmtp:111 .*useinbandfec=0/);
  assert.match(optimized, /a=fmtp:111 .*usedtx=0/);
  assert.match(optimized, /a=ptime:10/);
  assert.match(optimized, /a=maxptime:10/);
});

test('IPv4 subnet extraction and local Wi-Fi matching', () => {
  assert.equal(extractIpv4Subnet('::ffff:192.168.1.42'), '192.168.1');
  assert.equal(extractIpv4Subnet('10.0.4.19'), '10.0.4');
  assert.equal(extractIpv4Subnet('::1'), '127.0.0');

  assert.equal(isSameLocalSubnet('192.168.1', '192.168.1'), true);
  assert.equal(isSameLocalSubnet('192.168.1', '192.168.2'), false);
  assert.equal(isSameLocalSubnet('127.0.0', '192.168.1'), true);
});
