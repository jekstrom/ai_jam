// Writes a GitHub Actions job summary for the release workflow.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';

const Result = z.object({
  ok: z.boolean(),
  data: z.object({
    sha256: z.string(),
    sizeBytes: z.number(),
    uploaded: z.boolean(),
    blockers: z.array(z.string()),
  }).optional(),
  error: z.object({
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }).optional(),
});

const path = 'reports/release-result.json';
const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (existsSync(path) && summaryPath) {
  const parsed = Result.safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (parsed.success) {
    const r = parsed.data;
    const lines = ['## itch.io release', ''];
    const hash = r.data?.sha256 ?? r.error?.details?.sha256;
    const size = r.data?.sizeBytes ?? r.error?.details?.sizeBytes;
    if (typeof hash === 'string') lines.push('- SHA-256: ' + String.fromCharCode(96) + hash + String.fromCharCode(96));
    if (typeof size === 'number') lines.push('- Size: ' + String(size) + ' bytes');
    if (r.ok && r.data) {
      lines.push('- Uploaded: ' + String(r.data.uploaded));
      for (const b of r.data.blockers) lines.push('- Blocked: ' + b);
    } else {
      lines.push('- Error: ' + (r.error?.message ?? 'unknown'));
    }
    lines.push('', 'If this entry was already submitted to the jam, changing the build requires resubmitting it for scanning and review.');
    appendFileSync(summaryPath, lines.join('\n') + '\n');
  }
}
