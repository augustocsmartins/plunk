const DURATION_MS = 1600;
const COLORS = ['#f97316', '#14b8a6', '#8b5cf6', '#ec4899', '#eab308'];

/**
 * A short burst of confetti over the page, drawn on a canvas that removes itself. Does nothing for people who prefer
 * reduced motion. Returns what stops it early.
 */
export function fireCelebration(): () => void {
  if (typeof window === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return () => {};
  const canvas = document.createElement('canvas');
  canvas.dataset.testid = 'confetti-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = window.innerWidth || 800;
  canvas.height = window.innerHeight || 600;
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999';
  document.body.appendChild(canvas);

  let context: CanvasRenderingContext2D | null = null;
  try {
    // jsdom has no 2D canvas (and logs when asked for one): the element still shows, nothing is drawn.
    context = /jsdom/i.test(navigator.userAgent) ? null : canvas.getContext('2d');
  } catch {
    context = null;
  }
  const pieces = Array.from({length: 90}, (_, index) => ({
    x: canvas.width / 2, y: canvas.height / 3, vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 12 - 2,
    size: 4 + (index % 4), color: COLORS[index % COLORS.length]!,
  }));
  const started = Date.now();
  let frame = 0;
  let stopped = false;

  const stop = () => {
    stopped = true;
    if (frame) cancelAnimationFrame(frame);
    canvas.remove();
  };
  const draw = () => {
    if (stopped) return;
    if (Date.now() - started >= DURATION_MS) return stop();
    if (context) {
      context.clearRect(0, 0, canvas.width, canvas.height);
      for (const piece of pieces) {
        piece.x += piece.vx;
        piece.vy += 0.35;
        piece.y += piece.vy;
        context.fillStyle = piece.color;
        context.fillRect(piece.x, piece.y, piece.size, piece.size);
      }
    }
    frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);
  window.setTimeout(stop, DURATION_MS + 50);
  return stop;
}
