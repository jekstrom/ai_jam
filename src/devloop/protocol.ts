/**
 * Dev bridge wire protocol (JSON text frames over WebSocket).
 *
 * Endpoint: ws(s)://<dev server>/__devloop/bridge
 *   game page connects with ?role=game
 *   automation clients connect with ?role=client
 *
 * client -> server : { type: 'request', id, op, input }
 * server -> client : { type: 'response', id, ok: true, output } | { type: 'response', id, ok: false, error }
 * server -> game   : { type: 'call', id, op, input }
 * game -> server   : { type: 'result', id, ok: true, output } | { type: 'result', id, ok: false, error }
 * game -> server   : { type: 'hello', protocol, page }
 * server -> game   : { type: 'welcome', protocol }
 * any -> any       : { type: 'event', name, data }   (reserved)
 */
import { z } from 'zod';
import { ToolErrorSchema } from './errors.ts';

export const BRIDGE_PATH = '/__devloop/bridge';
export const BRIDGE_PROTOCOL = 1;

const id = z.union([z.string(), z.number()]);

export const ClientRequestSchema = z.object({
  type: z.literal('request'),
  id,
  op: z.string().min(1),
  input: z.unknown().optional(),
});

export const GameResultSchema = z.discriminatedUnion('ok', [
  z.object({ type: z.literal('result'), id, ok: z.literal(true), output: z.unknown() }),
  z.object({ type: z.literal('result'), id, ok: z.literal(false), error: ToolErrorSchema }),
]);

export const GameHelloSchema = z.object({
  type: z.literal('hello'),
  protocol: z.number(),
  page: z.string().optional(),
});

export const GameMessageSchema = z.union([GameResultSchema, GameHelloSchema]);

export type ClientRequest = z.infer<typeof ClientRequestSchema>;
export type GameResult = z.infer<typeof GameResultSchema>;

export type ClientResponse =
  | { type: 'response'; id: string | number | null; ok: true; output: unknown }
  | { type: 'response'; id: string | number | null; ok: false; error: z.infer<typeof ToolErrorSchema> };

export type GameCall = { type: 'call'; id: string; op: string; input: unknown };
