import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { SeededRng } from '../src/engine/rng.ts';
import {
  BIG_ONE,
  BIG_ZERO,
  addBigNum,
  compareBigNum,
  floorBigNum,
  fromNumber,
  isValidBigNum,
  mulBigNum,
  normalizeBigNum,
  toNumber,
  type BigNum,
} from '../src/game/core/bigNum.ts';
import {
  RUN_STREAM_NAMES,
  createRunStreams,
  deriveStreamSeed,
  forkRunStream,
  restoreRunStreams,
  snapshotRunStreams,
  type RunSeed,
  type RunStreamName,
} from '../src/game/core/runStreams.ts';
import {
  DEFAULT_ACID_OOZE,
  DEFAULT_BARROW_THRALL_ROOM_1,
  DEFAULT_GRAVE_GOBLIN,
  getAcidOozeConfig,
  getEnemyIntentForTurn,
  getFixedHostByClass,
  getGraveGoblinConfig,
  getStartingDieFaces,
  getWhetstoneConfig,
  listFixedHosts,
  type ContentEntryLike,
  type HostClassId,
  type HostTraitId,
} from '../src/game/core/fightContentAdapter.ts';
import {
  STATISTICAL_POOL_THRESHOLD,
  confirmFightTurn,
  createFightState,
  getTotalPoolCount,
  rerollFightDice,
  rollFightTurn,
  setFightTrays,
  type FightState,
} from '../src/game/core/fightResolver.ts';

const arbRunSeed: fc.Arbitrary<RunSeed> = fc.oneof(
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.string({ minLength: 1, maxLength: 24 }),
);

const arbStreamName: fc.Arbitrary<RunStreamName> = fc.constantFrom(...RUN_STREAM_NAMES);
const arbHostClass: fc.Arbitrary<HostClassId> = fc.constantFrom('warrior', 'thief', 'sorceress');
const arbTraits: fc.Arbitrary<HostTraitId[]> = fc.uniqueArray(
  fc.constantFrom<HostTraitId>('trait_hardy', 'trait_steady_hand', 'trait_blooded'),
  { minLength: 0, maxLength: 3 },
);

const arbHugePositiveBigNum: fc.Arbitrary<BigNum> = fc.record({
  mantissa: fc.double({ min: 1, max: 9.999999, noNaN: true, noDefaultInfinity: true }),
  exp10: fc.integer({ min: 100, max: 100_000 }),
}).map(({ mantissa, exp10 }) => normalizeBigNum(mantissa, exp10));

function assertValidNonNegBigNum(v: BigNum): void {
  expect(isValidBigNum(v)).toBe(true);
  expect(compareBigNum(v, BIG_ZERO)).toBeGreaterThanOrEqual(0);
}

describe('ENG-02: runStreams and BigNum past 1e100', () => {
  it('supports add, multiply, compare and floor past 1e100 without NaN or Infinity', async () => {
    await check('runStreams.bigNumPast1e100', fc.property(
      arbHugePositiveBigNum,
      arbHugePositiveBigNum,
      (a, b) => {
        const sumAB = addBigNum(a, b);
        const sumBA = addBigNum(b, a);
        const prodAB = mulBigNum(a, b);
        const prodBA = mulBigNum(b, a);
        const floorA = floorBigNum(a);

        expect(isValidBigNum(sumAB)).toBe(true);
        expect(isValidBigNum(prodAB)).toBe(true);
        expect(isValidBigNum(floorA)).toBe(true);

        expect(compareBigNum(sumAB, sumBA)).toBe(0);
        expect(compareBigNum(prodAB, prodBA)).toBe(0);
        expect(compareBigNum(sumAB, a)).toBeGreaterThanOrEqual(0);
        expect(compareBigNum(sumAB, b)).toBeGreaterThanOrEqual(0);
        expect(compareBigNum(prodAB, a)).toBeGreaterThan(0);
        expect(compareBigNum(floorA, a)).toBeLessThanOrEqual(0);
      },
    ));
  });

  it('derives identical streams for the same run seed and keeps streams independent', async () => {
    await check('runStreams.determinismAndIndependence', fc.property(
      arbRunSeed,
      arbStreamName,
      fc.integer({ min: 1, max: 40 }),
      (seed, targetStream, advanceSteps) => {
        const a = createRunStreams(seed);
        const b = createRunStreams(seed);

        for (const name of RUN_STREAM_NAMES) {
          expect(deriveStreamSeed(seed, name)).toBeGreaterThan(0);
          expect(a.get(name).state).toBe(b.get(name).state);
        }

        // Advance only targetStream on 'a' and confirm all other streams stay identical to 'b'.
        for (let i = 0; i < advanceSteps; i += 1) {
          a.get(targetStream).nextFloat();
        }
        for (const name of RUN_STREAM_NAMES) {
          if (name !== targetStream) {
            expect(a.get(name).state).toBe(b.get(name).state);
            expect(a.get(name).nextFloat()).toBe(b.get(name).nextFloat());
          }
        }
      },
    ));
  });

  it('round-trips snapshot/restore with exact continuity and forkRunStream does not advance source', async () => {
    await check('runStreams.snapshotAndFork', fc.property(
      arbRunSeed,
      fc.integer({ min: 0, max: 15 }),
      fc.string({ minLength: 1, maxLength: 16 }),
      (seed, steps, salt) => {
        const streams = createRunStreams(seed);
        for (let i = 0; i < steps; i += 1) {
          streams.dice.nextFloat();
          streams.hosts.nextFloat();
        }

        const stateBeforeFork = streams.dice.state;
        const forkA = forkRunStream(streams, 'dice', salt);
        const forkB = forkRunStream(streams, 'dice', salt);
        expect(streams.dice.state).toBe(stateBeforeFork);
        expect(forkA.nextFloat()).toBe(forkB.nextFloat());

        const snap = snapshotRunStreams(streams);
        const restored = restoreRunStreams(snap);
        for (const name of RUN_STREAM_NAMES) {
          expect(restored.get(name).nextFloat()).toBe(streams.get(name).nextFloat());
        }
      },
    ));
  });
});

describe('ENG-04: fightContentAdapter and fightResolver', () => {
  it('provides deterministic fixed hosts and repeating 3-turn Grave Goblin intent cycle', async () => {
    await check('fight.contentAdapter', fc.property(
      fc.integer({ min: 1, max: 200 }),
      (turn) => {
        const hosts = listFixedHosts();
        expect(hosts.map((h) => h.classId)).toEqual(['warrior', 'thief', 'sorceress']);
        const goblin = getGraveGoblinConfig();
        expect(toNumber(goblin.maxHp)).toBe(45);
        const intent = getEnemyIntentForTurn(goblin, turn);
        const cycleIdx = (turn - 1) % 3;
        if (cycleIdx === 0) {
          expect(intent.name).toBe('Stab');
          expect(toNumber(intent.amount)).toBe(4);
          expect(intent.telegraph).toBe('twirl');
        } else if (cycleIdx === 1) {
          expect(intent.name).toBe('Feint');
          expect(toNumber(intent.amount)).toBe(3);
          expect(intent.telegraph).toBe('crouch');
          expect(intent.warning).toBe('LUNGE NEXT');
        } else {
          expect(intent.name).toBe('Lunge');
          expect(toNumber(intent.amount)).toBe(8);
          expect(intent.telegraph).toBe('leap');
        }
      },
    ));
  });

  it('maintains all Section 10 invariants and determinism across arbitrary fights', async () => {
    await check('fight.invariantsAndDeterminism', fc.property(
      fc.integer({ min: 1, max: 100_000 }),
      arbHostClass,
      arbTraits,
      fc.array(fc.record({
        rerollMask: fc.integer({ min: 0, max: 7 }),
        parryMask: fc.integer({ min: 0, max: 63 }),
      }), { minLength: 1, maxLength: 12 }),
      (seed, hostClass, traits, turnPlans) => {
        const baseHost = getFixedHostByClass(hostClass);
        const host = { ...baseHost, traits };

        const runOnce = (): FightState => {
          const streams = createRunStreams(seed);
          let state = createFightState({ host, enemy: DEFAULT_GRAVE_GOBLIN });
          let prevPoolCount = getTotalPoolCount(state);

          for (const plan of turnPlans) {
            if (state.outcome !== 'ongoing') break;

            state = rollFightTurn(state, streams.dice);
            const poolAfterRoll = getTotalPoolCount(state);
            expect(compareBigNum(poolAfterRoll, prevPoolCount)).toBeGreaterThanOrEqual(0);
            prevPoolCount = poolAfterRoll;

            // Every rolled die is an integer in [1, faces].
            for (const die of state.dice) {
              expect(die.rolledValue).not.toBeNull();
              const rv = die.rolledValue!;
              expect(isValidBigNum(rv)).toBe(true);
              expect(compareBigNum(rv, BIG_ONE)).toBeGreaterThanOrEqual(0);
              expect(compareBigNum(rv, die.faces)).toBeLessThanOrEqual(0);
              expect(compareBigNum(floorBigNum(rv), rv)).toBe(0);
            }

            // Optional reroll within rerollLimit.
            const rerollIndices: number[] = [];
            for (let i = 0; i < state.dice.length && rerollIndices.length < state.rerollLimit; i += 1) {
              if ((plan.rerollMask & (1 << (i % 3))) !== 0) rerollIndices.push(i);
            }
            if (rerollIndices.length > 0) {
              state = rerollFightDice(state, rerollIndices, streams.dice);
            }

            // Split trays.
            const parryIndices: number[] = [];
            for (let i = 0; i < state.dice.length; i += 1) {
              if ((plan.parryMask & (1 << (i % 6))) !== 0) parryIndices.push(i);
            }
            state = setFightTrays(state, parryIndices);

            const { state: next, resolution } = confirmFightTurn(state);
            assertValidNonNegBigNum(resolution.baseAttack);
            assertValidNonNegBigNum(resolution.attackDamage);
            assertValidNonNegBigNum(resolution.parryTotal);
            assertValidNonNegBigNum(resolution.absorbed);
            assertValidNonNegBigNum(resolution.overflow);
            assertValidNonNegBigNum(resolution.steelLost);
            assertValidNonNegBigNum(next.steel);
            assertValidNonNegBigNum(next.hostHp);
            assertValidNonNegBigNum(next.enemyHp);
            assertValidNonNegBigNum(next.bladeHeat);

            expect(compareBigNum(next.steel, next.maxSteel)).toBeLessThanOrEqual(0);
            expect(compareBigNum(next.hostHp, next.hostMaxHp)).toBeLessThanOrEqual(0);

            // Heat invariant: 0 after victory, else equals steel actually lost this turn.
            if (resolution.enemyDied) {
              expect(compareBigNum(next.bladeHeat, BIG_ZERO)).toBe(0);
            } else {
              expect(compareBigNum(next.bladeHeat, resolution.steelLost)).toBe(0);
            }

            // Pool never shrinks.
            expect(compareBigNum(getTotalPoolCount(next), prevPoolCount)).toBeGreaterThanOrEqual(0);

            state = next;
          }
          return state;
        };

        const runA = runOnce();
        const runB = runOnce();
        expect(runA).toEqual(runB);
      },
    ));
  });

  it('resolves shatter before host_fell when steel and host HP both reach 0 on the same strike', async () => {
    await check('fight.shatterWinsTie', fc.property(
      fc.integer({ min: 1, max: 10_000 }),
      (seed) => {
        const streams = createRunStreams(seed);
        const host = { ...getFixedHostByClass('warrior'), maxHp: fromNumber(2) };
        const enemy = {
          ...DEFAULT_GRAVE_GOBLIN,
          maxHp: fromNumber(1000),
          intentCycle: [{ name: 'Crush', amount: fromNumber(6), telegraph: 'leap', warning: null }],
        };
        let state = createFightState({
          host,
          enemy,
          startingSteel: 3,
          maxSteel: 40,
          startingDiceCount: 1,
          startingDieFaces: 6,
        });
        // Force rolled die = 3 in parry tray: absorbed = 3 (steel 3 -> 0), overflow = 3 (host HP 2 -> 0).
        state = rollFightTurn(state, streams.dice, { rollDie: () => fromNumber(3) });
        state = setFightTrays(state, [0]);
        const { state: next, resolution } = confirmFightTurn(state);
        expect(toNumber(resolution.steelAfter)).toBe(0);
        expect(toNumber(resolution.hostHpAfter)).toBe(0);
        expect(next.outcome).toBe('shattered');
      },
    ));
  });

  it('rolls big-number face counts and large statistical pools (>256) in O(1) without NaN', async () => {
    await check('fight.bigFacesAndLargePoolsO1', fc.property(
      fc.integer({ min: 1, max: 50_000 }),
      arbHugePositiveBigNum,
      fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
      (seed, hugeCount, parryFrac) => {
        const streamsA = createRunStreams(seed);
        const streamsB = createRunStreams(seed);
        const host = getFixedHostByClass('sorceress');
        const faces = normalizeBigNum(5, 100); // 5e100 faces!

        const runBulk = (rng: SeededRng) => {
          let s = createFightState({
            host,
            enemy: DEFAULT_GRAVE_GOBLIN,
            startingDiceCount: hugeCount,
            startingDieFaces: faces,
          });
          expect(s.dice.length).toBe(0);
          expect(s.bulkPool).not.toBeNull();
          expect(compareBigNum(getTotalPoolCount(s), fromNumber(STATISTICAL_POOL_THRESHOLD))).toBeGreaterThan(0);

          s = rollFightTurn(s, rng);
          s = setFightTrays(s, [], parryFrac);
          return confirmFightTurn(s);
        };

        const resA = runBulk(streamsA.dice);
        const resB = runBulk(streamsB.dice);
        expect(resA).toEqual(resB);
        assertValidNonNegBigNum(resA.resolution.attackDamage);
        assertValidNonNegBigNum(resA.resolution.parryTotal);
        expect(resA.state.outcome).toBe('victory');
      },
    ));
  });

  it('matches SLICE section 3.9 seed-7 warrior worked example verbatim under SeededRng(7).intRange replay', async () => {
    await check('fight.section39WorkedExampleReplay', fc.property(
      fc.constant(7),
      (seed) => {
        const replayRng = new SeededRng(seed);
        const rollDie = () => fromNumber(replayRng.intRange(1, 6));
        const host = getFixedHostByClass('warrior');
        let state = createFightState({ host, enemy: DEFAULT_BARROW_THRALL_ROOM_1 });

        // Turn 1: rolls 1, 1, 6 -> reroll indices [0, 1] -> 5, 4, 6 -> all attack -> 18 dmg
        state = rollFightTurn(state, replayRng, { rollDie });
        expect(state.dice.map((d) => toNumber(d.rolledValue!))).toEqual([1, 1, 6]);
        state = rerollFightDice(state, [0, 1], replayRng, { rollDie });
        expect(state.dice.map((d) => toNumber(d.rolledValue!))).toEqual([5, 4, 6]);
        state = setFightTrays(state, []);
        const t1 = confirmFightTurn(state);
        expect(toNumber(t1.resolution.attackDamage)).toBe(18);
        expect(toNumber(t1.state.enemyHp)).toBe(18);
        expect(toNumber(t1.state.hostHp)).toBe(8);
        expect(toNumber(t1.state.steel)).toBe(40);
        expect(toNumber(t1.state.bladeHeat)).toBe(0);

        // Turn 2: rolls 3, 3, 2 -> reroll [2] -> 3, 3, 4 -> parry [2] -> 8 dmg, absorbed 4, overflow 2, heat 4
        state = rollFightTurn(t1.state, replayRng, { rollDie });
        expect(state.dice.map((d) => toNumber(d.rolledValue!))).toEqual([3, 3, 2]);
        state = rerollFightDice(state, [2], replayRng, { rollDie });
        expect(state.dice.map((d) => toNumber(d.rolledValue!))).toEqual([3, 3, 4]);
        state = setFightTrays(state, [2]);
        const t2 = confirmFightTurn(state);
        expect(toNumber(t2.resolution.attackDamage)).toBe(8);
        expect(toNumber(t2.state.enemyHp)).toBe(10);
        expect(toNumber(t2.state.steel)).toBe(36);
        expect(toNumber(t2.state.hostHp)).toBe(6);
        expect(toNumber(t2.state.bladeHeat)).toBe(4);

        // Turn 3: rolls 5, 2, 1 -> reroll [2, 1] -> 5, 4, 5 -> parry [0] (the 5) -> attack 4,5 (+1 each = 11) * 1.4 = floor(15.4) = 15
        state = rollFightTurn(t2.state, replayRng, { rollDie });
        expect(state.dice.map((d) => toNumber(d.rolledValue!))).toEqual([5, 2, 1]);
        state = rerollFightDice(state, [2, 1], replayRng, { rollDie });
        expect(state.dice.map((d) => toNumber(d.rolledValue!))).toEqual([5, 4, 5]);
        state = setFightTrays(state, [0]);
        const t3 = confirmFightTurn(state);
        expect(toNumber(t3.resolution.attackDamage)).toBe(15);
        expect(t3.state.outcome).toBe('victory');
        expect(toNumber(t3.state.steel)).toBe(36);
        expect(toNumber(t3.state.hostHp)).toBe(6);
        expect(toNumber(getTotalPoolCount(t3.state))).toBe(4);
      },
    ), { numRuns: 1 });
  });

  it('matches Grave Goblin sanity pacing: sensible parry policy wins quickly while always-attack risks host death', async () => {
    await check('fight.graveGoblinSanity', fc.property(
      fc.integer({ min: 1, max: 500 }),
      (baseSeed) => {
        const sampleCount = 30;
        let parryWins = 0;
        let parryTurnsTotal = 0;
        let alwaysAttackHostDeaths = 0;

        for (let i = 0; i < sampleCount; i += 1) {
          const seed = baseSeed + i;

          // Sensible parry policy (Warrior): parry enough to survive incoming intent.
          {
            const streams = createRunStreams(seed);
            let s = createFightState({ host: getFixedHostByClass('warrior'), enemy: DEFAULT_GRAVE_GOBLIN });
            let turns = 0;
            while (s.outcome === 'ongoing' && turns < 30) {
              turns += 1;
              s = rollFightTurn(s, streams.dice);
              const intentAmt = toNumber(s.intent.amount);
              const hp = toNumber(s.hostHp);
              const parryIndices: number[] = [];
              if (hp <= intentAmt + 2) {
                let sum = 0;
                const sorted = s.dice.map((d, idx) => ({ idx, val: toNumber(d.rolledValue!) }))
                  .sort((a, b) => b.val - a.val);
                for (const item of sorted) {
                  if (sum >= intentAmt) break;
                  parryIndices.push(item.idx);
                  sum += item.val;
                }
              }
              s = setFightTrays(s, parryIndices);
              s = confirmFightTurn(s).state;
            }
            if (s.outcome === 'victory') {
              parryWins += 1;
              parryTurnsTotal += turns;
            }
          }

          // Always-attack policy (Sorceress, 8 HP): never parry.
          {
            const streams = createRunStreams(seed);
            let s = createFightState({ host: getFixedHostByClass('sorceress'), enemy: DEFAULT_GRAVE_GOBLIN });
            let turns = 0;
            while (s.outcome === 'ongoing' && turns < 30) {
              turns += 1;
              s = rollFightTurn(s, streams.dice);
              s = setFightTrays(s, []);
              s = confirmFightTurn(s).state;
            }
            if (s.outcome === 'host_fell') {
              alwaysAttackHostDeaths += 1;
            }
          }
        }

        expect(parryWins / sampleCount).toBeGreaterThanOrEqual(0.7);
        const avgTurns = parryTurnsTotal / Math.max(1, parryWins);
        expect(avgTurns).toBeGreaterThanOrEqual(2);
        expect(avgTurns).toBeLessThanOrEqual(8);
        expect(alwaysAttackHostDeaths).toBeGreaterThan(0);
      },
    ), { numRuns: 5 });
  });

  it('loads structured enemy, hostClass, and BigNum faces directly from live content entries', async () => {
    const entriesDir = resolve(import.meta.dirname, '..', 'content', 'entries');
    const loadEntry = (id: string): ContentEntryLike =>
      JSON.parse(readFileSync(resolve(entriesDir, `${id}.json`), 'utf8')) as ContentEntryLike;

    const liveEntries: Record<string, ContentEntryLike> = {
      enemy_grave_goblin: loadEntry('enemy_grave_goblin'),
      host_brannoc: loadEntry('host_brannoc'),
      host_sella: loadEntry('host_sella'),
      host_vesna: loadEntry('host_vesna'),
      die_memory_d6: loadEntry('die_memory_d6'),
    };

    const goblin = getGraveGoblinConfig(liveEntries);
    expect(goblin.id).toBe('enemy_grave_goblin');
    expect(goblin.name).toBe('Grave Goblin');
    expect(toNumber(goblin.maxHp)).toBe(45);
    expect(goblin.intentCycle.map((i) => ({
      name: i.name,
      amount: toNumber(i.amount),
      telegraph: i.telegraph,
      warning: i.warning,
    }))).toEqual([
      { name: 'Stab', amount: 4, telegraph: 'twirl', warning: null },
      { name: 'Feint', amount: 3, telegraph: 'crouch', warning: 'LUNGE NEXT' },
      { name: 'Lunge', amount: 8, telegraph: 'leap', warning: null },
    ]);

    const hosts = listFixedHosts(liveEntries);
    expect(hosts.map((h) => ({
      id: h.id,
      classId: h.classId,
      name: h.name,
      hp: toNumber(h.maxHp),
      ego: h.ego,
      mapDrive: h.mapDrive,
      parryStyle: h.parryStyle,
      trayBonus: h.trayBonus,
    }))).toEqual([
      { id: 'host_brannoc', classId: 'warrior', name: 'Brannoc the Grim', hp: 12, ego: 3, mapDrive: 2, parryStyle: 'parry_brace', trayBonus: 'tray_warrior_heavy_swing' },
      { id: 'host_sella', classId: 'thief', name: 'Sella Ashfinger', hp: 9, ego: 5, mapDrive: 4, parryStyle: 'parry_slip', trayBonus: 'tray_thief_quick_hands' },
      { id: 'host_vesna', classId: 'sorceress', name: 'Vesna Nightcant', hp: 8, ego: 4, mapDrive: 3, parryStyle: 'parry_ward', trayBonus: 'tray_sorceress_spell_edge' },
    ]);

    expect(toNumber(getStartingDieFaces(liveEntries))).toBe(6);

    await check('fight.structuredContentOverrides', fc.property(
      fc.integer({ min: 10, max: 200 }),
      fc.integer({ min: 1, max: 50 }),
      arbHugePositiveBigNum,
      (hp, dmg, hugeFaces) => {
        const overridden: Record<string, ContentEntryLike> = {
          enemy_grave_goblin: {
            id: 'enemy_grave_goblin',
            name: 'Grave Goblin',
            enemy: {
              hp,
              target: 'host',
              intents: [{ name: 'Stab', amount: dmg, telegraph: 'twirl' }],
            },
          },
          die_memory_d6: {
            id: 'die_memory_d6',
            faces: floorBigNum(hugeFaces),
          },
        };
        const cfg = getGraveGoblinConfig(overridden);
        expect(toNumber(cfg.maxHp)).toBe(hp);
        expect(toNumber(cfg.intentCycle[0]!.amount)).toBe(dmg);
        expect(compareBigNum(getStartingDieFaces(overridden), floorBigNum(hugeFaces))).toBe(0);
      },
    ));
  });

  it('ENG-S1: Acid Ooze ignores parry tray, damages Pip steel directly, adds Blade Heat, and shatters at 0 steel', async () => {
    const entriesDir = resolve(import.meta.dirname, '..', 'content', 'entries');
    const acidEntry = JSON.parse(readFileSync(resolve(entriesDir, 'enemy_acid_ooze.json'), 'utf8')) as ContentEntryLike;
    const acid = getAcidOozeConfig({ enemy_acid_ooze: acidEntry });
    expect(acid.id).toBe('enemy_acid_ooze');
    expect(acid.target).toBe('steel');
    expect(toNumber(acid.maxHp)).toBe(30);
    expect(acid.intentCycle[0]!.name).toBe('Acid');
    expect(toNumber(acid.intentCycle[0]!.amount)).toBe(3);

    await check('fight.acidEnemyUnblockableSteelDamage', fc.property(
      fc.integer({ min: 1, max: 10_000 }),
      fc.constantFrom<HostClassId>('warrior', 'thief', 'sorceress'),
      fc.integer({ min: 0, max: 7 }),
      fc.integer({ min: 1, max: 40 }),
      (seed, hostClass, parryMask, startingSteel) => {
        const streams = createRunStreams(seed);
        let state = createFightState({
          host: getFixedHostByClass(hostClass),
          enemy: acid,
          startingSteel,
          maxSteel: 40,
        });
        state = rollFightTurn(state, streams.dice);

        // Place arbitrary dice into parry tray (including all dice!) — Acid must ignore them all.
        const parryIndices: number[] = [];
        for (let i = 0; i < state.dice.length; i += 1) {
          if ((parryMask & (1 << i)) !== 0) parryIndices.push(i);
        }
        state = setFightTrays(state, parryIndices);
        const hostHpBefore = toNumber(state.hostHp);
        const { state: next, resolution } = confirmFightTurn(state);

        if (!resolution.enemyDied) {
          const expectedSteelLost = Math.min(startingSteel, 3);
          expect(toNumber(resolution.absorbed)).toBe(0);
          expect(toNumber(resolution.overflow)).toBe(0);
          expect(resolution.fullParry).toBe(false);
          expect(toNumber(resolution.diceAdded)).toBe(0);
          expect(toNumber(resolution.steelLost)).toBe(expectedSteelLost);
          expect(toNumber(resolution.steelAfter)).toBe(startingSteel - expectedSteelLost);
          expect(toNumber(resolution.bladeHeatAfter)).toBe(expectedSteelLost);
          expect(toNumber(resolution.hostHpAfter)).toBe(hostHpBefore);
          if (startingSteel <= 3) {
            expect(resolution.outcome).toBe('shattered');
            expect(next.phase).toBe('finished');
          } else {
            expect(resolution.outcome).toBe('ongoing');
          }
        }
      },
    ));
    expect(DEFAULT_ACID_OOZE.target).toBe('steel');
  });

  it('ENG-S4: Whetstone grows attack dice +1 face left-to-right up to 6 gains/fight, leaves parry & kill dice intact, and persists across fights', async () => {
    const entriesDir = resolve(import.meta.dirname, '..', 'content', 'entries');
    const whetstoneEntry = JSON.parse(readFileSync(resolve(entriesDir, 'rune_warrior_whetstone.json'), 'utf8')) as ContentEntryLike;
    const cfg = getWhetstoneConfig({ rune_warrior_whetstone: whetstoneEntry });
    expect(cfg).toEqual({ runeId: 'rune_warrior_whetstone', facesPerHit: 1, maxGainsPerFight: 6 });

    // Exact §3.9 Whetstone worked example replay:
    // Turn 1: 3 attack dice hit -> +3 gains (3/6 used) -> [7, 7, 7]
    // Turn 2: 2 attack dice + 1 parry die -> +2 gains (5/6 used) -> [8, 8, 7] (parry die untouched)
    // Turn 3: 2 attack dice kill -> +1 gain (6/6 limit reached on leftmost die) -> [9, 8, 7] + kill die [6]
    const rawRng = new SeededRng(7);
    const rollExact = (_die: unknown, rng: SeededRng) => fromNumber(rng.intRange(1, 6));
    let state = createFightState({
      host: getFixedHostByClass('warrior'),
      enemy: DEFAULT_BARROW_THRALL_ROOM_1,
      edgeRuneId: cfg.runeId,
      whetstoneFacesPerHit: cfg.facesPerHit,
      whetstoneGainsLimit: cfg.maxGainsPerFight,
    });

    // Turn 1: all 3 in attack
    state = rollFightTurn(state, rawRng, { rollDie: rollExact });
    state = rerollFightDice(state, [0, 1], rawRng, { rollDie: rollExact });
    state = setFightTrays(state, []);
    let confirmed = confirmFightTurn(state);
    state = confirmed.state;
    expect(confirmed.resolution.whetstoneFaceGains).toBe(3);
    expect(state.whetstoneGainsUsed).toBe(3);
    expect(state.dice.map((d) => toNumber(d.faces))).toEqual([7, 7, 7]);

    // Turn 2: die 2 in parry, dice 0 and 1 in attack
    state = rollFightTurn(state, rawRng, { rollDie: rollExact });
    state = setFightTrays(state, [2]);
    confirmed = confirmFightTurn(state);
    state = confirmed.state;
    expect(confirmed.resolution.whetstoneFaceGains).toBe(2);
    expect(state.whetstoneGainsUsed).toBe(5);
    expect(state.dice.map((d) => toNumber(d.faces))).toEqual([8, 8, 7]);

    // Turn 3: dice 0 and 1 attack and kill (enemy has <= 10 HP, force roll 5, 5 to guarantee kill)
    state = rollFightTurn(state, rawRng, { rollDie: () => fromNumber(5) });
    state = setFightTrays(state, [2]);
    confirmed = confirmFightTurn(state);
    state = confirmed.state;
    expect(confirmed.resolution.enemyDied).toBe(true);
    expect(confirmed.resolution.whetstoneFaceGains).toBe(1);
    expect(state.whetstoneGainsUsed).toBe(6);
    // Leftmost attack die grew 8->9, second attack die capped at 8, parry die stayed 7, kill die joined at 6!
    expect(state.dice.map((d) => toNumber(d.faces))).toEqual([9, 8, 7, 6]);

    // Next fight carries over face counts and resets per-fight cap to 0!
    const nextFight = createFightState({
      host: getFixedHostByClass('warrior'),
      enemy: DEFAULT_GRAVE_GOBLIN,
      existingDice: state.dice,
      edgeRuneId: cfg.runeId,
      whetstoneFacesPerHit: cfg.facesPerHit,
      whetstoneGainsLimit: cfg.maxGainsPerFight,
    });
    expect(nextFight.whetstoneGainsUsed).toBe(0);
    expect(nextFight.dice.map((d) => toNumber(d.faces))).toEqual([9, 8, 7, 6]);

    // Property test: across arbitrary fights with Whetstone, total face gains per fight never exceed 6,
    // faces never decrease, and max face count stays <= 6 + 6 = 12 (SLICE.md §10 floor 1 band).
    await check('fight.whetstoneBandAndCap', fc.property(
      fc.integer({ min: 1, max: 10_000 }),
      fc.array(fc.integer({ min: 0, max: 15 }), { minLength: 1, maxLength: 10 }),
      (seed, parryMasks) => {
        const streams = createRunStreams(seed);
        let s = createFightState({
          host: getFixedHostByClass('warrior'),
          enemy: DEFAULT_GRAVE_GOBLIN,
          edgeRuneId: 'rune_warrior_whetstone',
          whetstoneFacesPerHit: 1,
          whetstoneGainsLimit: 6,
        });
        let totalGains = 0;
        for (const mask of parryMasks) {
          if (s.outcome !== 'ongoing') break;
          s = rollFightTurn(s, streams.dice);
          const facesBefore = s.dice.map((d) => toNumber(d.faces));
          const parryIndices: number[] = [];
          for (let i = 0; i < s.dice.length; i += 1) {
            if ((mask & (1 << (i % 4))) !== 0) parryIndices.push(i);
          }
          s = setFightTrays(s, parryIndices);
          const res = confirmFightTurn(s);
          totalGains += res.resolution.whetstoneFaceGains ?? 0;
          s = res.state;
          expect(s.whetstoneGainsUsed).toBe(totalGains);
          expect(totalGains).toBeLessThanOrEqual(6);
          for (let i = 0; i < facesBefore.length; i += 1) {
            expect(toNumber(s.dice[i]!.faces)).toBeGreaterThanOrEqual(facesBefore[i]!);
            expect(toNumber(s.dice[i]!.faces)).toBeLessThanOrEqual(12);
          }
        }
      },
    ));
  });
});
