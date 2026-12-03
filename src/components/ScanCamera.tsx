import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../lib/i18n';
import { IconCamera } from './Icons';

/** Width / height of the guide box: the three printed lines (batch number, PRD, EXP) fit it when held level. */
const BOX_ASPECT = 2.4;
/** Box width as a share of the camera view. */
const BOX_WIDTH = 0.84;

/**
 * Live back-camera view with a guide box. Staff fit the batch number and the PRD / EXP lines in the box and tap
 * Capture; only the box (plus a small margin) is handed on, at full camera resolution.
 * Calls onFail when there is no camera or permission was refused.
 */
export function ScanCamera({ onCapture, onCancel, onFail }: { onCapture: (box: HTMLCanvasElement) => void; onCancel: () => void; onFail: () => void }) {
  const { t } = useI18n();
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let gone = false;
    navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      })
      .then(async (s) => {
        if (gone) return s.getTracks().forEach((tr) => tr.stop());
        stream = s;
        const v = videoRef.current!;
        v.srcObject = s;
        await v.play();
        setReady(true);
      })
      .catch(() => !gone && onFail());
    return () => {
      gone = true;
      stream?.getTracks().forEach((tr) => tr.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const capture = () => {
    const v = videoRef.current;
    const wrap = wrapRef.current;
    const box = boxRef.current;
    if (!v || !wrap || !box || !v.videoWidth) return;
    // the video fills the view (object-fit: cover): map the box from screen to camera pixels
    const W = wrap.getBoundingClientRect();
    const B = box.getBoundingClientRect();
    const k = Math.max(W.width / v.videoWidth, W.height / v.videoHeight);
    const ox = (W.width - v.videoWidth * k) / 2;
    const oy = (W.height - v.videoHeight * k) / 2;
    const mx = B.width * 0.06;
    const my = B.height * 0.1;
    const sx = Math.max(0, (B.left - W.left - mx - ox) / k);
    const sy = Math.max(0, (B.top - W.top - my - oy) / k);
    const sw = Math.min(v.videoWidth - sx, (B.width + 2 * mx) / k);
    const sh = Math.min(v.videoHeight - sy, (B.height + 2 * my) / k);
    const out = Math.min(1, 1600 / sw);
    const c = document.createElement('canvas');
    c.width = Math.round(sw * out);
    c.height = Math.round(sh * out);
    c.getContext('2d')!.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
    onCapture(c);
  };

  return (
    <div className="scan-cam-wrap">
      <p className="scan-cam-hint">{t.scanHint}</p>
      <div className="scan-cam" ref={wrapRef}>
        <video ref={videoRef} playsInline muted />
        <div
          className="scan-cam-box"
          ref={boxRef}
          style={{
            width: `${BOX_WIDTH * 100}%`,
            aspectRatio: String(BOX_ASPECT),
          }}
        />
      </div>
      <div className="scan-cam-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          {t.cancel}
        </button>
        <button type="button" className="btn btn-primary btn-lg" disabled={!ready} onClick={capture}>
          <IconCamera /> {t.scanCapture}
        </button>
      </div>
    </div>
  );
}
