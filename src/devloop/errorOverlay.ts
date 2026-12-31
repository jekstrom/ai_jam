/** Clear error overlay for invalid debug-jump parameters (never crashes the game). */
export function showJumpError(error: { code: string; message: string; details?: unknown } | null): void {
  const id = 'devloop-jump-error';
  document.getElementById(id)?.remove();
  if (!error) return;
  const el = document.createElement('div');
  el.id = id;
  el.setAttribute('role', 'alert');
  el.style.cssText = [
    'position:fixed', 'left:50%', 'top:12px', 'transform:translateX(-50%)', 'z-index:9999',
    'max-width:min(640px,90vw)', 'background:#4a1020', 'color:#ffd6de', 'border:2px solid #ff5c7a',
    'border-radius:6px', 'padding:10px 14px', 'font:14px/1.4 system-ui,sans-serif', 'white-space:pre-wrap',
  ].join(';');
  const details = Array.isArray(error.details) ? '\n' + error.details.map(String).join('\n') : '';
  el.textContent = `Debug jump error [${error.code}]: ${error.message}${details}\nThe game continues with its normal start.`;
  document.body.appendChild(el);
}
