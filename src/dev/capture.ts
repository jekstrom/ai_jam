/**
 * Dev-only capture mode: records the canvas to WebM with MediaRecorder at 60 fps.
 * Loaded only when import.meta.env.DEV is true, so release builds drop it.
 * See docs/TRAILER.md.
 */
export class CanvasRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  readonly canvas: HTMLCanvasElement;
  readonly fps: number;

  constructor(canvas: HTMLCanvasElement, fps = 60) {
    this.canvas = canvas;
    this.fps = fps;
  }

  static supported(): boolean {
    return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  }

  get isRecording(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording';
  }

  get elapsedSeconds(): number {
    return this.isRecording ? (performance.now() - this.startedAt) / 1000 : 0;
  }

  start(): boolean {
    if (this.isRecording || !CanvasRecorder.supported()) return false;
    const stream = this.canvas.captureStream(this.fps);
    const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m));
    this.chunks = [];
    const recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: 12_000_000,
    });
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this.chunks.push(e.data);
    };
    recorder.start(250);
    this.recorder = recorder;
    this.startedAt = performance.now();
    return true;
  }

  /** Stops recording and downloads the WebM. Resolves with the file name and duration. */
  stop(): Promise<{ fileName: string; seconds: number } | null> {
    const recorder = this.recorder;
    if (!recorder) return Promise.resolve(null);
    const seconds = (performance.now() - this.startedAt) / 1000;
    return new Promise((resolve) => {
      recorder.onstop = () => {
        const blob = new Blob(this.chunks, { type: recorder.mimeType || 'video/webm' });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const fileName = `capture-${stamp}.webm`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        this.recorder = null;
        this.chunks = [];
        resolve({ fileName, seconds });
      };
      recorder.stop();
    });
  }
}
