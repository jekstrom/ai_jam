import { z } from 'zod';
import { SeededRng, hashSeed } from '../../engine/rng.ts';

// Re-export core big-number types and schema for downstream core consumers.
export { BigNumSchema, type BigNum } from './bigNum.ts';

// Domain prefix and non-zero fallback used when deriving 32-bit stream seeds.
const STREAM_SEED_DOMAIN = 'oath:v1';
const FALLBACK_STREAM_SEED = 0x9e3779b9;

// Fixed set of independent PRNG streams owned by a single run.
export const RUN_STREAM_NAMES = ['dice', 'offers', 'hosts', 'rooms'] as const;

export const RunStreamNameSchema = z.enum(RUN_STREAM_NAMES);
export type RunStreamName = z.infer<typeof RunStreamNameSchema>;

// A run seed is either a finite integer or a non-empty string.
export const RunSeedSchema = z.union([z.number().int(), z.string().min(1)]);
export type RunSeed = z.infer<typeof RunSeedSchema>;

// JSON-serializable snapshot of all four independent run PRNG streams.
export const RunStreamsStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  seed: RunSeedSchema,
  states: z.strictObject({
    dice: z.number().int(),
    offers: z.number().int(),
    hosts: z.number().int(),
    rooms: z.number().int(),
  }),
});
export type RunStreamsState = z.infer<typeof RunStreamsStateSchema>;

// Container exposing the four isolated PRNG streams for a run.
export interface RunStreams {
  readonly seed: RunSeed;
  readonly dice: SeededRng;
  readonly offers: SeededRng;
  readonly hosts: SeededRng;
  readonly rooms: SeededRng;
  get(name: RunStreamName): SeededRng;
  snapshot(): RunStreamsState;
  clone(): RunStreams;
}

// Normalizes a numeric or string run seed into a deterministic string key.
export function normalizeRunSeedKey(seed: RunSeed): string {
  if (typeof seed === 'number') {
    if (!Number.isFinite(seed)) {
      throw new RangeError('Run seed number must be finite.');
    }
    const truncated = Math.trunc(seed);
    return String(truncated === 0 ? 0 : truncated);
  }
  if (seed.length === 0) {
    throw new RangeError('Run seed string must not be empty.');
  }
  return seed;
}

// Derives a non-zero unsigned 32-bit seed for one stream from the run seed.
export function deriveStreamSeed(seed: RunSeed, stream: RunStreamName): number {
  const validStream = RunStreamNameSchema.parse(stream);
  const normalizedKey = normalizeRunSeedKey(seed);
  const hashed = hashSeed(`${STREAM_SEED_DOMAIN}:${validStream}:${normalizedKey}`) >>> 0;
  return hashed || FALLBACK_STREAM_SEED;
}

// Builds a frozen RunStreams facade over four independent SeededRng instances.
function buildRunStreams(
  seed: RunSeed,
  dice: SeededRng,
  offers: SeededRng,
  hosts: SeededRng,
  rooms: SeededRng,
): RunStreams {
  const normalizedSeed: RunSeed = typeof seed === 'number' && seed === 0 ? 0 : seed;
  const streamByName: Readonly<Record<RunStreamName, SeededRng>> = {
    dice,
    offers,
    hosts,
    rooms,
  };

  const streams: RunStreams = {
    seed: normalizedSeed,
    dice,
    offers,
    hosts,
    rooms,
    get(name: RunStreamName): SeededRng {
      return streamByName[RunStreamNameSchema.parse(name)];
    },
    snapshot(): RunStreamsState {
      return snapshotRunStreams(streams);
    },
    clone(): RunStreams {
      return restoreRunStreams(snapshotRunStreams(streams));
    },
  };

  return Object.freeze(streams);
}

// Creates a SeededRng and restores its exact internal integer state.
function createRestoredStream(seed: RunSeed, stream: RunStreamName, savedState: number): SeededRng {
  const rng = new SeededRng(deriveStreamSeed(seed, stream));
  rng.state = savedState;
  return rng;
}

// Creates a fresh set of four independent PRNG streams from a single run seed.
export function createRunStreams(seed: RunSeed): RunStreams {
  const parsedSeed = RunSeedSchema.parse(seed);
  return buildRunStreams(
    parsedSeed,
    new SeededRng(deriveStreamSeed(parsedSeed, 'dice')),
    new SeededRng(deriveStreamSeed(parsedSeed, 'offers')),
    new SeededRng(deriveStreamSeed(parsedSeed, 'hosts')),
    new SeededRng(deriveStreamSeed(parsedSeed, 'rooms')),
  );
}

// Captures the exact serializable state of all four streams.
export function snapshotRunStreams(streams: RunStreams): RunStreamsState {
  const snapshot: RunStreamsState = {
    schemaVersion: 1,
    seed: streams.seed,
    states: {
      dice: streams.dice.state,
      offers: streams.offers.state,
      hosts: streams.hosts.state,
      rooms: streams.rooms.state,
    },
  };
  return RunStreamsStateSchema.parse(snapshot);
}

// Validates a saved snapshot and restores all four streams with exact continuity.
export function restoreRunStreams(state: RunStreamsState): RunStreams {
  const parsed = RunStreamsStateSchema.parse(state);
  return buildRunStreams(
    parsed.seed,
    createRestoredStream(parsed.seed, 'dice', parsed.states.dice),
    createRestoredStream(parsed.seed, 'offers', parsed.states.offers),
    createRestoredStream(parsed.seed, 'hosts', parsed.states.hosts),
    createRestoredStream(parsed.seed, 'rooms', parsed.states.rooms),
  );
}

// Derives a detached RNG from a stream's current state and salt without advancing the source stream.
export function forkRunStream(streams: RunStreams, stream: RunStreamName, salt: string): SeededRng {
  const validStream = RunStreamNameSchema.parse(stream);
  const source = streams.get(validStream);
  const forkKey = `${STREAM_SEED_DOMAIN}:fork:${validStream}:${source.state}:${salt}`;
  const forkSeed = (hashSeed(forkKey) >>> 0) || FALLBACK_STREAM_SEED;
  return new SeededRng(forkSeed);
}
