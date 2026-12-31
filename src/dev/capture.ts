/**
 * Dev-only capture mode: records the canvas (and optional WebAudio MediaStream tap)
 * to WebM with MediaRecorder at 60 fps.
 * Loaded only when import.meta.env.DEV is true, so release builds drop it.
 * See docs/TRAILER.md.
 */
export interface CanvasRecorderOptions {
  fps?: number;
  getAudioStream?: () => MediaStream | null;
}

export class CanvasRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private recordingWithAudio = false;
  readonly canvas: HTMLCanvasElement;
  readonly fps: number;
  private readonly getAudioStream?: () => MediaStream | null;

  constructor(canvas: HTMLCanvasElement, fpsOrOptions: number | CanvasRecorderOptions = 60) {
    this.canvas = canvas;
    if (typeof fpsOrOptions === 'number') {
      this.fps = fpsOrOptions;
    } else {
      this.fps = fpsOrOptions.fps ?? 60;
      this.getAudioStream = fpsOrOptions.getAudioStream;
    }
  }

  static supported(): boolean {
    return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  }

  get isRecording(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording';
  }

  get hasAudio(): boolean {
    return this.recordingWithAudio;
  }

  get elapsedSeconds(): number {
    return this.isRecording ? (performance.now() - this.startedAt) / 1000 : 0;
  }

  start(): boolean {
    if (this.isRecording || !CanvasRecorder.supported()) return false;
    const videoStream = this.canvas.captureStream(this.fps);
    const audioStream = this.getAudioStream?.() ?? null;
    const audioTracks = audioStream ? audioStream.getAudioTracks() : [];

    const stream = audioTracks.length > 0
      ? new MediaStream([...videoStream.getVideoTracks(), ...audioTracks])
      : videoStream;
    this.recordingWithAudio = audioTracks.length > 0;

    const candidates = this.recordingWithAudio
      ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
      : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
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

  /** Stops recording and resolves with the WebM blob, duration, mimeType, and audio flag (no download). */
  stopToBlob(): Promise<{ blob: Blob; seconds: number; mimeType: string; hasAudio: boolean } | null> {
    const recorder = this.recorder;
    if (!recorder) return Promise.resolve(null);
    const seconds = (performance.now() - this.startedAt) / 1000;
    const hadAudio = this.recordingWithAudio;
    return new Promise((resolve) => {
      recorder.onstop = () => {
        const mimeType = recorder.mimeType || 'video/webm';
        const blob = new Blob(this.chunks, { type: mimeType });
        this.recorder = null;
        this.chunks = [];
        this.recordingWithAudio = false;
        resolve({ blob, seconds, mimeType, hasAudio: hadAudio });
      };
      recorder.stop();
    });
  }

  /** Stops recording and downloads the WebM. Resolves with the file name, duration, and audio flag. */
  async stop(): Promise<{ fileName: string; seconds: number; hasAudio: boolean } | null> {
    const stopped = await this.stopToBlob();
    if (!stopped) return null;
    const { blob, seconds, hasAudio } = stopped;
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
    return { fileName, seconds, hasAudio };
  }
}
