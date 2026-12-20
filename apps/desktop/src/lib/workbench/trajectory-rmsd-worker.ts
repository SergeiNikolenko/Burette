import { rmsdMatrix, type FrameSet } from "./trajectory-rmsd";

self.onmessage = ({ data }: MessageEvent<FrameSet>) => {
  try {
    const result = rmsdMatrix(data, progress => self.postMessage({ progress }));
    self.postMessage({ ok: true, result });
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
