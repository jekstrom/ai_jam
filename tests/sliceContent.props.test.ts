import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { fromNumber, normalizeBigNum, MAX_EXP10 } from '../src/game/core/bigNum.ts';
import {
  ContentEntrySchema,
  DieContentSchema,
  DieFacesSchema,
  migrateDieContent,
} from '../src/content/schemas.ts';
import {
  EnemySchema,
  HostClassSchema,
  HostModifierSchema,
  HostPartSchema,
  getEnemyFight,
} from '../src/content/sliceSchemas.ts';
import { renderEntryRulesText } from '../src/content/text.ts';
import { ContentIdSchema } from '../src/content/ids.ts';

const idArb = fc.stringMatching(/^[a-z][a-z0-9_]{1,15}$/).map((s) => ContentIdSchema.parse(s));
const labelArb = fc.stringMatching(/^[A-Z][a-zA-Z ]{0,20}$/);
const positive = fc.integer({ min: 1, max: 10000 });
const nonnegative = fc.integer({ min: 0, max: 10000 });

const facesArb = fc.oneof(
  fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }).map(fromNumber),
  fc.tuple(fc.integer({ min: 1000, max: 9999 }), fc.constantFrom(101, 308, 1000, 1000000, MAX_EXP10))
    .map(([m, e]) => normalizeBigNum(m / 1000, e)),
  fc.constant({ mantissa: 1, exp10: 0 }),
);

const intentArb = fc.record(
  {
    name: labelArb,
    amount: nonnegative,
    telegraph: fc.constantFrom('twirl', 'crouch', 'leap'),
    warning: labelArb,
  },
  { requiredKeys: ['name', 'amount'] },
);

const fightArb = fc.record({
  hp: positive,
  intents: fc.array(intentArb, { minLength: 1, maxLength: 20 }),
});

const enemyArb = fc.record({
  base: fightArb,
  target: fc.constantFrom('host' as const, 'steel' as const),
  variants: fc.array(fightArb, { maxLength: 6 }),
}).map(({ base, target, variants }) => ({
  ...base,
  target,
  ...(variants.length > 0
    ? { roomVariants: variants.map((v, i) => ({ ...v, room: ContentIdSchema.parse('room_' + i) })) }
    : {}),
}));

const hostArb = fc.record({
  class: fc.constantFrom('warrior' as const, 'thief' as const, 'ranger' as const, 'sorceress' as const),
  hp: positive,
  ego: nonnegative,
  mapDrive: nonnegative,
  startLevel: fc.integer({ min: 1, max: 20 }),
  startXp: nonnegative,
  parryStyle: idArb,
  trayBonus: idArb,
  passive: idArb,
});

const modifierArb = fc.oneof(
  fc.constant({ kind: 'none' as const }),
  fc.record({ kind: fc.constant('host_hp' as const), amount: fc.oneof(positive, positive.map((n) => -n)) }),
  fc.record({
    kind: fc.constantFrom(
      'attack_die_bonus' as const,
      'parry_die_bonus' as const,
      'attack_total_bonus' as const,
      'reroll_dice' as const,
      'parry_bonus_if_any' as const,
      'steel_relief' as const,
      'overflow_bonus' as const,
      'absorbed_bonus' as const,
      'steel_repair_after_win' as const,
      'kill_bonus_dice' as const,
      'full_parry_bonus_dice' as const,
    ),
    amount: positive,
  }),
  fc.record({ kind: fc.constant('full_parry_steel_percent' as const), percent: fc.integer({ min: 0, max: 100 }) }),
);

const partArb = fc.oneof(
  fc.record({ kind: fc.constant('trait' as const), trait: fc.constantFrom('boon' as const, 'flaw' as const), modifier: modifierArb }),
  fc.record({ kind: fc.constant('parry' as const), style: fc.constantFrom('brace' as const, 'slip' as const, 'deflect' as const, 'ward' as const), modifier: modifierArb }),
  fc.record({ kind: fc.constantFrom('tray_bonus' as const, 'class_passive' as const), modifier: modifierArb }),
);

function baseEntry(id: string, tags: string[] = []) {
  return { schemaVersion: 1, id, kind: 'entity', name: 'Test entry', tags, stats: {}, effects: [], refs: [] };
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

describe('slice content schemas', () => {
  it('round-trips enemies, host classes and host parts and generates rules text', async () => {
    await check('slice-content.roundtrip', fc.property(idArb, enemyArb, hostArb, partArb, facesArb, (id, enemy, hostClass, hostPart, faces) => {
      expect(EnemySchema.parse(clone(enemy))).toEqual(enemy);
      expect(HostClassSchema.parse(clone(hostClass))).toEqual(hostClass);
      expect(HostPartSchema.parse(clone(hostPart))).toEqual(hostPart);
      const entry = ContentEntrySchema.parse({ ...baseEntry(id), enemy, hostClass, hostPart, faces });
      expect(ContentEntrySchema.parse(clone(entry))).toEqual(entry);
      const text = renderEntryRulesText(entry);
      expect(text.length).toBeGreaterThanOrEqual(4);
      for (const line of text) {
        expect(line.length).toBeGreaterThan(0);
        expect(line).not.toContain('undefined');
      }
      expect(getEnemyFight(entry.enemy!, 'missing_room')).toEqual({ hp: enemy.hp, intents: enemy.intents });
      for (const v of entry.enemy!.roomVariants ?? []) {
        expect(getEnemyFight(entry.enemy!, v.room)).toEqual({ hp: v.hp, intents: v.intents });
      }
    }));
  });

  it('applies host defaults and rejects invalid enemy and host values', async () => {
    await check('slice-content.invalid', fc.property(enemyArb, hostArb, fc.integer({ min: -1000, max: 0 }), positive, (enemy, host, bad, good) => {
      const rest: Partial<typeof host> = { ...host };
      delete rest.startLevel;
      delete rest.startXp;
      const parsed = HostClassSchema.parse(rest);
      expect(parsed.startLevel).toBe(1);
      expect(parsed.startXp).toBe(0);
      expect(HostClassSchema.safeParse({ ...host, hp: bad }).success).toBe(false);
      expect(HostClassSchema.safeParse({ ...host, startLevel: 21 + good }).success).toBe(false);
      expect(EnemySchema.safeParse({ ...enemy, hp: bad }).success).toBe(false);
      expect(EnemySchema.safeParse({ ...enemy, intents: [] }).success).toBe(false);
      expect(EnemySchema.safeParse({ ...enemy, target: 'unknown' }).success).toBe(false);
      expect(EnemySchema.safeParse({ ...enemy, intents: [{ name: 'Stab', amount: bad - 1 }] }).success).toBe(false);
      expect(EnemySchema.safeParse({ ...enemy, intents: [{ name: 'Stab', amount: good + 0.5 }] }).success).toBe(false);
      const variant = { room: 'room_a', hp: good, intents: [{ name: 'Stab', amount: good }] };
      expect(EnemySchema.safeParse({ ...enemy, roomVariants: [variant, variant] }).success).toBe(false);
      expect(HostModifierSchema.safeParse({ kind: 'host_hp', amount: 0 }).success).toBe(false);
      expect(HostModifierSchema.safeParse({ kind: 'attack_die_bonus', amount: bad }).success).toBe(false);
    }));
  });

  it('stores die faces as big numbers, including values past 1e100', async () => {
    await check('slice-content.faces', fc.property(idArb, facesArb, positive, (id, faces, small) => {
      const entry = ContentEntrySchema.parse({ ...baseEntry(id, ['die']), faces });
      expect(entry.faces).toEqual(faces);
      expect(migrateDieContent(clone(entry))).toEqual(DieContentSchema.parse(clone(entry)));
      expect(ContentEntrySchema.parse(clone(entry))).toEqual(entry);
      const numeric = DieContentSchema.parse({ ...baseEntry(id), faces: small });
      expect(numeric.faces).toEqual(fromNumber(small));
      expect(DieContentSchema.parse(clone({ ...baseEntry(id), faces: 1 })).faces).toEqual({ mantissa: 1, exp10: 0 });
    }));
  });

  it('rejects dice with fewer than one face and malformed face counts', async () => {
    await check('slice-content.faces-invalid', fc.property(
      idArb,
      nonnegative,
      fc.double({ min: 0.01, max: 0.99, noNaN: true }),
      (id, n, fraction) => {
        const invalid: unknown[] = [
          -n,
          n + fraction,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          { mantissa: 1, exp10: -1 - n },
          { mantissa: -(1 + fraction), exp10: n },
          { mantissa: fraction * 0.99, exp10: 0 },
          { mantissa: 1 + fraction, exp10: MAX_EXP10 + 1 + n },
          { mantissa: 10 + n, exp10: 0 },
          { mantissa: 6, exp10: 0, extra: true },
          String(n + 1),
        ];
        for (const faces of invalid) {
          expect(DieFacesSchema.safeParse(faces).success).toBe(false);
          expect(ContentEntrySchema.safeParse({ ...baseEntry(id, ['die']), faces }).success).toBe(false);
          expect(DieContentSchema.safeParse({ ...baseEntry(id), faces }).success).toBe(false);
        }
      },
    ));
  });

  it('migrates old die entries without changing non-die entries or the input', async () => {
    await check('slice-content.migration', fc.property(idArb, fc.integer({ min: 1, max: 40 }), positive, (id, count, other) => {
      const missing = baseEntry(id, ['die']);
      expect(ContentEntrySchema.parse(missing).faces).toEqual({ mantissa: 6, exp10: 0 });
      expect(migrateDieContent(baseEntry(id)).faces).toEqual({ mantissa: 6, exp10: 0 });
      expect(ContentEntrySchema.parse(baseEntry(id)).faces).toBeUndefined();

      const stats: Record<string, number> = { faces: count };
      for (let i = 1; i <= count; i++) stats['face_' + i] = i;
      const legacy = { ...baseEntry(id, ['die']), stats };
      const before = clone(legacy);
      const migrated = ContentEntrySchema.parse(legacy);
      expect(migrated.faces).toEqual(fromNumber(count));
      expect(migrated.stats).toEqual({});
      expect(legacy).toEqual(before);
      expect(ContentEntrySchema.parse(clone(migrated))).toEqual(migrated);
      expect(migrateDieContent(legacy)).toEqual(migrated);

      const custom = { ...baseEntry(id, ['die']), stats: { faces: count, power: other } };
      expect(ContentEntrySchema.parse(custom).stats).toEqual({ power: other });
      expect(ContentEntrySchema.parse({ ...baseEntry(id), stats: { faces: count } }).stats).toEqual({ faces: count });

      expect(ContentEntrySchema.safeParse({ ...missing, stats: { faces: 0 } }).success).toBe(false);
      expect(ContentEntrySchema.safeParse({ ...legacy, faces: count + 1 }).success).toBe(false);
    }));
  });

  it('loads every stored content entry and produces rules text for migrated entries', async () => {
    const dir = new URL('../content/entries/', import.meta.url);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    await check('slice-content.catalog', fc.property(fc.constantFrom(...files), (file) => {
      const raw: unknown = JSON.parse(fs.readFileSync(new URL(file, dir), 'utf8'));
      const entry = ContentEntrySchema.parse(raw);
      expect(renderEntryRulesText(entry).length).toBeGreaterThan(0);
    }));
  });
});
