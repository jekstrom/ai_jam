/**
 * Property & integration tests for the DOM-free 5-room FloorRunLoop controller,
 * browser-safe `getFloorRunContent()` bundle, and `run.*` MCP/bridge tool registration.
 */
import { describe, expect, it } from 'vitest';
import { getFloorRunContent } from '../src/game/floorContentBundle.ts';
import { FloorRunLoop, FloorRunSaveSchema, FloorRunSnapshotSchema } from '../src/systems/floorRunLoop.ts';
import { REQUIRED_HOST_TABLES, toNumber } from '../src/game/core/index.ts';
import '../tools/devbridge/toolPack.ts';
import { createDefaultToolRegistry } from '../tools/core/index.ts';

function playActiveFight(loop: FloorRunLoop): void {
  for (let guard = 0; guard < 30 && loop.state.phase === 'fight'; guard += 1) {
    loop.roll();
    const fight = loop.state.fight!;
    const hp = toNumber(fight.hostHp);
    const intent = toNumber(fight.intent.amount);
    const sorted = fight.dice
      .map((d, i) => ({ i, v: d.rolledValue ? toNumber(d.rolledValue) : 0 }))
      .sort((a, b) => b.v - a.v);
    const parryIndices =
      fight.enemy.target === 'host' && hp <= intent + 2 && sorted.length > 1 ? [sorted[0].i] : [];
    loop.setTrays(parryIndices);
    loop.confirm();
  }
}

describe('FloorRunLoop controller & browser-safe floor content bundle', () => {
  it('bundles all 9 required host generator tables and core floor entries cleanly', () => {
    const content = getFloorRunContent();
    for (const tableId of REQUIRED_HOST_TABLES) {
      expect(content.tablesById[tableId], `Missing bundled table ${tableId}`).toBeDefined();
      expect(content.tablesById[tableId].entries.length).toBeGreaterThan(0);
    }
    expect(content.entriesById['enemy_barrow_thrall']).toBeDefined();
    expect(content.entriesById['enemy_acid_ooze']).toBeDefined();
    expect(content.entriesById['shrine_mercy']).toBeDefined();
    expect(content.entriesById['rune_warrior_whetstone']).toBeDefined();
    expect(content.entriesById['rune_tip_crucible']).toBeDefined();
    expect(content.entriesById['guard_chapel_cross']).toBeDefined();
  });

  it('drives a complete deterministic 5-room floor run with Whisper, Rune Pick, Crossroads, Shrine, and exact save/load', () => {
    const content = getFloorRunContent();
    const loopA = new FloorRunLoop({ seed: 11, content });
    const loopB = new FloorRunLoop({ seed: 11, content });

    const seenPhases: string[] = [];
    loopA.subscribe((snap) => {
      seenPhases.push(snap.summary.phase);
    });

    const snap0 = loopA.start({ seed: 11, totalRooms: 5, crossroadsRoomIndex: 3, floor: 1 });
    expect(FloorRunSnapshotSchema.safeParse(snap0).success).toBe(true);
    expect(snap0.state.candidates.length).toBe(3);

    loopA.pickHost(0);
    const w = loopA.whisper();
    expect(w.applied).toBe(true);
    expect(w.snapshot.summary.suspicion).toBe(1);
    expect(loopA.whisper().applied).toBe(false);

    // Save/load exact PRNG continuity mid-run!
    const saved = loopA.exportSave();
    expect(FloorRunSaveSchema.safeParse(saved).success).toBe(true);
    loopB.importSave(saved);

    // Play out the rest of Floor 1 identically on both loopA and loopB
    const advanceFloor1 = (loop: FloorRunLoop) => {
      for (let step = 0; step < 30; step += 1) {
        const phase = loop.state.phase;
        if (phase === 'clear' || phase === 'shatter') break;
        if (phase === 'floor_map') {
          const isCrossroads = loop.state.currentRoomIndex === loop.state.crossroadsRoomIndex;
          loop.enterRoom(isCrossroads ? 'steel_threat' : undefined);
        } else if (phase === 'fight') {
          playActiveFight(loop);
        } else if (phase === 'rune_pick') {
          loop.pickRune('rune_warrior_whetstone');
        } else if (phase === 'reward_pick') {
          loop.pickReward('reward_bind_wound');
        } else if (phase === 'floor_mode') {
          loop.pickFloorHost(0);
        } else if (phase === 'shrine') {
          loop.chooseShrine('mercy');
        }
      }
    };

    advanceFloor1(loopA);
    advanceFloor1(loopB);

    expect(loopA.snapshot().state).toEqual(loopB.snapshot().state);
    expect(['clear', 'shatter']).toContain(loopA.state.phase);
    expect(seenPhases).toContain('floor_map');
    expect(seenPhases).toContain('fight');

    // Verify Floor 3 -> Floor 4 Guard Forge triggers deterministically!
    const floor3Loop = new FloorRunLoop({ seed: 21, content });
    floor3Loop.start({ seed: 21, totalRooms: 1, crossroadsRoomIndex: 1, floor: 3 });
    floor3Loop.pickHost(0);
    floor3Loop.enterRoom('host_threat');
    playActiveFight(floor3Loop);
    if (floor3Loop.state.phase === 'rune_pick') floor3Loop.pickRune('rune_warrior_whetstone');
    if (floor3Loop.state.phase === 'shrine') floor3Loop.chooseShrine('mercy');
    if (floor3Loop.state.phase === 'floor_mode') floor3Loop.pickFloorHost(0);
    if (floor3Loop.state.phase === 'clear') {
      const adv = floor3Loop.advanceFloor();
      expect(adv.guardForge.forged).toBe(true);
      expect(adv.guardForge.floor).toBe(4);
      expect(adv.guardForge.nextGuard).not.toBe('guard_plain');
      expect(adv.snapshot.summary.floor).toBe(4);
    }
  });

  it('registers all 14 run.* bridge operations in the default MCP/CLI tool registry', () => {
    const registry = createDefaultToolRegistry();
    const expectedOps = [
      'run.state',
      'run.start',
      'run.pickHost',
      'run.whisper',
      'run.enterRoom',
      'run.roll',
      'run.reroll',
      'run.setTrays',
      'run.confirm',
      'run.pickRune',
      'run.pickReward',
      'run.chooseShrine',
      'run.pickFloorHost',
      'run.advanceFloor',
    ];
    for (const opName of expectedOps) {
      expect(registry.get(opName), `Expected ${opName} in default tool registry`).toBeDefined();
    }
  });
});
