import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from './rooms';

test('RoomManager supports 16 listeners and rejects the 17th cleanly', () => {
  const manager = new RoomManager(16);
  const room = manager.createRoom({
    masterId: 'master-1',
    masterName: 'Living Room Mac',
    masterSubnet: '192.168.1',
    networkMode: 'lan-p2p',
  });

  assert.equal(room.code.length, 6);
  assert.equal(room.maxListeners, 16);

  for (let i = 1; i <= 16; i += 1) {
    const res = manager.joinRoom({
      rawCode: room.code,
      listenerId: `listener-${i}`,
      name: `Device ${i}`,
      deviceType: i % 2 === 0 ? 'ios' : 'android',
      subnet: '192.168.1',
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.listener.sameNetwork, true);
      assert.equal(res.room.listeners.length, i);
    }
  }

  // Idempotent re-join of existing listener succeeds without duplicating
  const duplicate = manager.joinRoom({
    rawCode: room.code,
    listenerId: 'listener-1',
    name: 'Device 1',
    deviceType: 'android',
    subnet: '192.168.1',
  });
  assert.equal(duplicate.ok, true);
  if (duplicate.ok) {
    assert.equal(duplicate.alreadyPresent, true);
    assert.equal(duplicate.room.listeners.length, 16);
  }

  // 17th listener is rejected with ROOM_FULL
  const overflow = manager.joinRoom({
    rawCode: room.code,
    listenerId: 'listener-17',
    name: 'Device 17',
    deviceType: 'desktop',
    subnet: '192.168.1',
  });
  assert.equal(overflow.ok, false);
  if (!overflow.ok) {
    assert.equal(overflow.errorCode, 'ROOM_FULL');
  }
});

test('RoomManager handles mute, kick, mode switch, and master close cleanup', () => {
  const manager = new RoomManager();
  const room = manager.createRoom({
    masterId: 'm1',
    masterName: 'Host',
    masterSubnet: '192.168.0',
    networkMode: 'lan-p2p',
  });

  const joined = manager.joinRoom({
    rawCode: room.code,
    listenerId: 'l1',
    name: 'Phone A',
    deviceType: 'ios',
    subnet: '192.168.5',
  });
  assert.equal(joined.ok, true);
  if (joined.ok) {
    assert.equal(joined.listener.sameNetwork, false);
  }

  const muted = manager.setListenerMuted('m1', 'l1', true);
  assert.ok(muted);
  assert.equal(muted.listener.mutedByMaster, true);

  const modeUpdated = manager.setNetworkMode('m1', 'hybrid-stun');
  assert.ok(modeUpdated);
  assert.equal(modeUpdated.networkMode, 'hybrid-stun');

  const kicked = manager.kickListener('m1', 'l1');
  assert.ok(kicked);
  assert.equal(kicked.room.listeners.length, 0);

  // Add second listener then disconnect master
  manager.joinRoom({
    rawCode: room.code,
    listenerId: 'l2',
    name: 'Phone B',
    deviceType: 'android',
    subnet: '192.168.0',
  });
  const closed = manager.leavePeer('m1');
  assert.equal(closed.type, 'master-closed');
  if (closed.type === 'master-closed') {
    assert.deepEqual(closed.affectedListenerIds, ['l2']);
  }
  assert.equal(manager.lookupRoom(room.code), null);
});
