/**
 * Turns headless QA simulation records into the same telemetry events the browser
 * game records, so drop-off can be studied in sims. Output is deterministic for
 * the same records. Nothing is sent over the network.
 */
import {
  TELEMETRY_SCHEMA_VERSION,
  TelemetryEventSchema,
  sanitizeNumbers,
  type TelemetryEnv,
  type TelemetryEvent,
} from '../../src/systems/telemetrySchema.ts';
import type { RunRecord } from '../qa/simulate.ts';

const SIM_ENV: TelemetryEnv = { browser: 'other', screen: 'medium', language: 'unknown', embedded: false, build: 'sim' };

function simSessionId(seed: number, masterSeed: number): string {
  return ('sim' + (masterSeed >>> 0).toString(36) + 'x' + (seed >>> 0).toString(36)).padEnd(8, '0').slice(0, 40);
}

export function simulationTelemetryEvents(records: readonly RunRecord[], masterSeed: number): TelemetryEvent[] {
  const out: TelemetryEvent[] = [];
  for (const r of records) {
    const sessionId = simSessionId(r.seed, masterSeed);
    let seq = 0;
    const push = (t: number, name: string, props: Record<string, unknown>) => {
      const parsed = TelemetryEventSchema.safeParse({ schemaVersion: TELEMETRY_SCHEMA_VERSION, sessionId, seq, t: Math.round(t * 10) / 10, env: SIM_ENV, name, props });
      if (parsed.success) {
        out.push(parsed.data);
        seq++;
      }
    };
    const duration = Math.max(0, r.adapterGameTimeSeconds);
    push(0, 'session_start', { reason: 'sim' });
    push(0, 'scene_enter', { scene: 'title', from: 'boot', visit: 1 });
    push(0, 'scene_exit', { scene: 'title', to: 'game', durationSeconds: 0 });
    push(0, 'scene_enter', { scene: 'game', from: 'title', visit: 1 });
    push(0, 'run_start', { runIndex: 1, source: 'sim' });
    push(0, 'funnel_step', { funnel: 'run', step: 'start', index: 0 });
    if (r.beganAtStart) push(0, 'funnel_step', { funnel: 'run', step: 'began_at_start', index: 1 });
    if (r.actions > 0) push(duration / 2, 'funnel_step', { funnel: 'run', step: 'acted', index: 2 });
    if (r.reachedEnding) push(duration, 'funnel_step', { funnel: 'run', step: 'ending', index: 3 });
    const outcome = r.status === 'incomplete' ? 'incomplete' : r.status;
    push(duration, 'run_end', {
      outcome,
      durationSeconds: duration,
      runIndex: 1,
      numbers: sanitizeNumbers({ actions: r.actions, seed: r.seed, ...r.metrics }),
    });
    if (r.reachedEnding) {
      push(duration, 'scene_exit', { scene: 'game', to: 'ending', durationSeconds: duration });
      push(duration, 'scene_enter', { scene: 'ending', from: 'game', visit: 1 });
      push(duration, 'scene_exit', { scene: 'ending', to: null, durationSeconds: 0 });
    } else {
      push(duration, 'scene_exit', { scene: 'game', to: null, durationSeconds: duration });
    }
    push(duration, 'session_end', { durationSeconds: duration, activeSeconds: duration, reason: 'sim' });
  }
  return out;
}

export function eventsToJsonl(events: readonly TelemetryEvent[]): string {
  return events.map((e) => JSON.stringify(e)).join('\n') + (events.length > 0 ? '\n' : '');
}
