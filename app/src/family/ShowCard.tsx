// Reads a child's card with the camera. The picture stays in this page: only
// the text of a QR code leaves it, for the app to look up.
import { useEffect, useRef, useState } from 'react';
import { decodeQR } from 'qr/decode.js';

const LOOK_EVERY_MS = 150;
/** Wide enough to read a card held at arm's length, small enough to read in time. */
const WIDTH = 640;

/** The text of a QR code in what the camera sees now. */
function read(video: HTMLVideoElement, canvas: HTMLCanvasElement): string | null {
  if (!video.videoWidth) return null;
  canvas.width = WIDTH;
  canvas.height = Math.round((WIDTH * video.videoHeight) / video.videoWidth);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  try {
    return decodeQR(context.getImageData(0, 0, canvas.width, canvas.height));
  } catch {
    return null;
  }
}

export function ShowCard({ name, onCard, onCancel }: { name: string; onCard: (text: string) => Promise<void>; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [blind, setBlind] = useState(false);
  const show = useRef(onCard);
  show.current = onCard;
  useEffect(() => {
    let live = true;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const canvas = document.createElement('canvas');
    let refused: string | null = null;
    const look = async () => {
      const text = video.current && read(video.current, canvas);
      // The same card is asked about once: it is held up for many looks.
      if (text && text !== refused) {
        try {
          await show.current(text);
          return;
        } catch (e) {
          refused = text;
          if (live) setError(String(e));
        }
      }
      if (live) timer = setTimeout(() => void look(), LOOK_EVERY_MS);
    };
    const open = async () => {
      if (!navigator.mediaDevices) throw new Error('no camera');
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 } }, audio: false });
      if (!live || !video.current) return stream.getTracks().forEach((track) => track.stop());
      video.current.srcObject = stream;
      await video.current.play();
      void look();
    };
    open().catch(() => live && setBlind(true));
    return () => {
      live = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  return (
    <div className="family center">
      <h3>Hold up {name}’s card</h3>
      {blind ? (
        <p className="wrong" role="alert">Bounce House can’t use a camera here. Check that one is plugged in and that this computer allows it. An adult can change how {name} starts on their phone.</p>
      ) : (
        <video ref={video} className="camera" muted playsInline aria-label="What the camera sees" />
      )}
      {error && !blind && <p className="wrong" role="alert">{error}</p>}
      <button type="button" className="plain" onClick={onCancel}>Cancel</button>
    </div>
  );
}
