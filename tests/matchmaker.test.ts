import { describe, expect, it } from 'vitest';
import { MatchmakerEngine, OFFER_TIMEOUT_MS, type OutboundMessage } from '../worker/matchmaker';

function messagesFor(list: OutboundMessage[], connId: string) {
  return list.filter((m) => m.connId === connId).map((m) => m.message);
}

describe('worker/matchmaker', () => {
  it('pairs two players within Elo window and transitions through accept -> match-ready', () => {
    let now = 1_000_000;
    let matchSeq = 1;
    const engine = new MatchmakerEngine({
      now: () => now,
      createMatchId: () => `m-${matchSeq++}`,
      createRoomCode: () => 'K7Q2',
    });

    const join1 = engine.handleMessage('c1', {
      type: 'queue-join',
      playerId: 'p1',
      nickname: 'Alpha',
      elo: 1000,
    });
    expect(messagesFor(join1.messages, 'c1')).toEqual([{ type: 'queue-status', waitingCount: 1 }]);
    expect(engine.getQueueCount()).toBe(1);

    const join2 = engine.handleMessage('c2', {
      type: 'queue-join',
      playerId: 'p2',
      nickname: 'Beta',
      elo: 1080,
    });
    expect(engine.getQueueCount()).toBe(0);
    expect(engine.getPendingOfferCount()).toBe(1);
    expect(join2.nextAlarmAt).toBe(now + OFFER_TIMEOUT_MS);

    expect(messagesFor(join2.messages, 'c1')).toEqual([
      {
        type: 'match-found',
        matchId: 'm-1',
        opponent: { nickname: 'Beta', elo: 1080 },
        expiresInSec: 15,
      },
    ]);
    expect(messagesFor(join2.messages, 'c2')).toEqual([
      {
        type: 'match-found',
        matchId: 'm-1',
        opponent: { nickname: 'Alpha', elo: 1000 },
        expiresInSec: 15,
      },
    ]);

    const acc1 = engine.handleMessage('c1', { type: 'match-accept', matchId: 'm-1' });
    expect(messagesFor(acc1.messages, 'c1')).toEqual([
      { type: 'match-accepted', matchId: 'm-1', acceptedCount: 1 },
    ]);
    expect(messagesFor(acc1.messages, 'c2')).toEqual([
      { type: 'match-accepted', matchId: 'm-1', acceptedCount: 1 },
    ]);
    expect(acc1.readyRooms).toEqual([]);

    const acc2 = engine.handleMessage('c2', { type: 'match-accept', matchId: 'm-1' });
    expect(acc2.readyRooms).toEqual([{ matchId: 'm-1', roomCode: 'K7Q2' }]);
    expect(messagesFor(acc2.messages, 'c1')).toEqual([
      {
        type: 'match-ready',
        matchId: 'm-1',
        roomCode: 'K7Q2',
        role: 'host',
        opponent: { nickname: 'Beta', elo: 1080 },
      },
    ]);
    expect(messagesFor(acc2.messages, 'c2')).toEqual([
      {
        type: 'match-ready',
        matchId: 'm-1',
        roomCode: 'K7Q2',
        role: 'guest',
        opponent: { nickname: 'Alpha', elo: 1000 },
      },
    ]);
    expect(engine.getPendingOfferCount()).toBe(0);
  });

  it('requeues the innocent player on decline', () => {
    const engine = new MatchmakerEngine({
      now: () => 5000,
      createMatchId: () => 'm-dec',
    });

    engine.handleMessage('c1', { type: 'queue-join', playerId: 'p1', nickname: 'One', elo: 1000 });
    engine.handleMessage('c2', { type: 'queue-join', playerId: 'p2', nickname: 'Two', elo: 1000 });

    const dec = engine.handleMessage('c2', { type: 'match-decline', matchId: 'm-dec' });
    expect(messagesFor(dec.messages, 'c2')).toContainEqual({
      type: 'match-cancelled',
      matchId: 'm-dec',
      reason: 'declined',
      requeued: false,
    });
    expect(messagesFor(dec.messages, 'c1')).toContainEqual({
      type: 'match-cancelled',
      matchId: 'm-dec',
      reason: 'declined',
      requeued: true,
    });
    expect(engine.getQueueCount()).toBe(1);
    expect(engine.getPendingOfferCount()).toBe(0);
  });

  it('requeues accepted player and drops non-acceptor on 15s timeout', () => {
    let now = 10_000;
    const engine = new MatchmakerEngine({
      now: () => now,
      createMatchId: () => 'm-timeout',
    });

    engine.handleMessage('c1', { type: 'queue-join', playerId: 'p1', nickname: 'Ready', elo: 1000 });
    engine.handleMessage('c2', { type: 'queue-join', playerId: 'p2', nickname: 'AFK', elo: 1000 });
    engine.handleMessage('c1', { type: 'match-accept', matchId: 'm-timeout' });

    now += OFFER_TIMEOUT_MS;
    const tick = engine.tickTimeouts(now);
    expect(messagesFor(tick.messages, 'c1')).toContainEqual({
      type: 'match-cancelled',
      matchId: 'm-timeout',
      reason: 'timeout',
      requeued: true,
    });
    expect(messagesFor(tick.messages, 'c2')).toContainEqual({
      type: 'match-cancelled',
      matchId: 'm-timeout',
      reason: 'timeout',
      requeued: false,
    });
    expect(engine.getQueueCount()).toBe(1);
    expect(engine.getPendingOfferCount()).toBe(0);
  });

  it('widens Elo window over wait time so mismatched players eventually pair', () => {
    let now = 0;
    const engine = new MatchmakerEngine({
      now: () => now,
      createMatchId: () => 'm-wide',
    });

    engine.handleMessage('c1', { type: 'queue-join', playerId: 'p1', nickname: 'Low', elo: 900 });
    const join2 = engine.handleMessage('c2', {
      type: 'queue-join',
      playerId: 'p2',
      nickname: 'High',
      elo: 1300,
    });

    // Diff 400 > base window 200
    expect(engine.getQueueCount()).toBe(2);
    expect(engine.getPendingOfferCount()).toBe(0);
    expect(join2.nextAlarmAt).toBe(5_000);

    // After 10s wait, window expands to 400 -> match!
    now = 10_000;
    const tick = engine.tickTimeouts(now);
    expect(engine.getQueueCount()).toBe(0);
    expect(engine.getPendingOfferCount()).toBe(1);
    expect(messagesFor(tick.messages, 'c1')).toContainEqual(
      expect.objectContaining({ type: 'match-found', matchId: 'm-wide' }),
    );
  });

  it('serializes and restores queue and pending offers across hibernation', () => {
    let now = 1000;
    const engine1 = new MatchmakerEngine({
      now: () => now,
      createMatchId: () => 'm-persist',
      createRoomCode: () => 'P9X4',
    });
    engine1.handleMessage('c1', { type: 'queue-join', playerId: 'p1', nickname: 'A', elo: 1000 });
    engine1.handleMessage('c2', { type: 'queue-join', playerId: 'p2', nickname: 'B', elo: 1020 });
    engine1.handleMessage('c1', { type: 'match-accept', matchId: 'm-persist' });

    const snapshot = JSON.parse(JSON.stringify(engine1.exportState()));

    const engine2 = new MatchmakerEngine({
      now: () => now,
      createRoomCode: () => 'P9X4',
    });
    engine2.importState(snapshot);

    const acc2 = engine2.handleMessage('c2', { type: 'match-accept', matchId: 'm-persist' });
    expect(acc2.readyRooms).toEqual([{ matchId: 'm-persist', roomCode: 'P9X4' }]);
  });

  it('cancels offer and requeues opponent on disconnect', () => {
    const engine = new MatchmakerEngine({
      now: () => 2000,
      createMatchId: () => 'm-disc',
    });
    engine.handleMessage('c1', { type: 'queue-join', playerId: 'p1', nickname: 'Stay', elo: 1000 });
    engine.handleMessage('c2', { type: 'queue-join', playerId: 'p2', nickname: 'Drop', elo: 1000 });

    const disc = engine.disconnect('c2');
    expect(messagesFor(disc.messages, 'c1')).toContainEqual({
      type: 'match-cancelled',
      matchId: 'm-disc',
      reason: 'opponent-left',
      requeued: true,
    });
    expect(engine.getQueueCount()).toBe(1);
    expect(engine.getPendingOfferCount()).toBe(0);
  });
});
