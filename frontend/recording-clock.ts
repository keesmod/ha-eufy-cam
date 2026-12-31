// Small, hand-drawn digit masks for the white HH:MM:SS stamp. Only the six
// digit boxes are scored, in the two layouts verified on recorded video.
const clockMasks = [
  '011110 010010 110011 110011 110011 110011 010010 011110',
  '001100 011100 000100 000100 000100 000100 000100 011111',
  '011110 010010 000010 000110 000100 001000 011000 011110',
  '011110 010010 000010 001100 000110 000010 010010 011110',
  '000110 000110 001110 001010 010010 111111 000010 000010',
  '011110 010000 010000 011100 000110 000010 010010 011110',
  '001110 011000 010000 111110 110010 110011 010010 011110',
  '011110 000010 000010 000100 000100 001000 001000 011000',
  '011110 010010 010010 001100 011110 110011 010010 011110',
  '011110 010010 110011 110011 011110 000010 000110 011100',
].map((mask) => clockContrast(Array.from(mask.replaceAll(' ', ''), Number)));

function clockContrast(values: number[]) {
  const mean = values.reduce((a, b) => a + b) / values.length;
  const centered = values.map((x) => x - mean);
  const magnitude = Math.max(1, Math.hypot(...centered));
  return centered.map((x) => x / magnitude);
}

function pictureSeconds(stamp: ImageData) {
  const { width, height, data } = stamp;
  const cells = new Array<number>(48 * 8).fill(0);
  const count = new Array<number>(48 * 8).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      const cell = Math.floor(((y + 0.5) * 8) / height) * 48 + Math.floor(((x + 0.5) * 48) / width);
      cells[cell] += data[i + 1];
      count[cell]++;
    }
  }
  const digits: number[] = [];
  let total = 0;
  for (const column of [0, 1, 3, 4, 6, 7]) {
    const values = Array.from({ length: 48 }, (_, i) => {
      const cell = Math.floor(i / 6) * 48 + column * 6 + (i % 6);
      return Math.max(0, cells[cell] / count[cell] - 125);
    });
    const pixels = clockContrast(values);
    const matches = clockMasks.map((mask) => mask.reduce((sum, w, i) => sum + w * pixels[i], 0));
    const score = Math.max(...matches);
    if (!Number.isFinite(score) || score < 0.45) return;
    digits.push(matches.indexOf(score));
    total += score;
  }
  const [a, b, c, d, e, f] = digits;
  if (total < 6 * 0.62 || a * 10 + b >= 24 || c >= 6 || e >= 6) return;
  return (a * 10 + b) * 3600 + (c * 10 + d) * 60 + e * 10 + f;
}

interface PictureReading {
  stamp: number;
  time: number;
}
function pictureOffset(start: number, readings: PictureReading[]) {
  // A whole-second display bounds the first frame to a one-second interval.
  // Intersect those bounds and allow one frame either side of the change.
  if (readings.length < 4 || new Set(readings.map((r) => r.stamp)).size < 3) return;
  const offsets = readings.map((r) => r.stamp - start - r.time);
  const low = Math.max(...offsets),
    high = 1 + Math.min(...offsets);
  if (low < -12 || high > 2 || high - low < -0.15 || high - low > 0.6) return;
  return Math.round((low + high) * 500) / 1000;
}

// The bridge writes fast-start MP4. Read the video media duration, excluding
// trailing audio. Ignore fragments, unfamiliar layouts and incomplete headers.
function pictureHeader(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  function box(type: string, start = 0, end = view.byteLength) {
    for (let p = start; p + 8 <= end; p += view.getUint32(p)) {
      const size = view.getUint32(p);
      if (size < 8) return;
      if (String.fromCharCode(...new Uint8Array(bytes, p + 4, 4)) === type)
        return { start: p + 8, end: Math.min(end, p + size) };
    }
  }
  const movie = box('moov');
  const track = movie && box('trak', movie.start, movie.end);
  const media = track && box('mdia', track.start, track.end);
  if (!media) return;
  const handler = box('hdlr', media.start, media.end),
    header = box('mdhd', media.start, media.end);
  if (
    !handler ||
    handler.start + 12 > handler.end ||
    view.getUint32(handler.start + 8) !== 0x76696465 ||
    !header ||
    header.start + 20 > header.end ||
    view.getUint8(header.start) !== 0
  )
    return;
  const duration = view.getUint32(header.start + 16) / view.getUint32(header.start + 12);
  if (Number.isFinite(duration) && duration > 0) return duration;
}

async function pictureDuration(url: string, signal: AbortSignal) {
  try {
    const response = await fetch(url, { headers: { Range: 'bytes=0-4095' }, signal, redirect: 'error' });
    const size = Number(response.headers.get('Content-Length'));
    if (response.status === 206 && size > 0 && size <= 4096) return pictureHeader(await response.arrayBuffer());
    await response.body?.cancel();
  } catch {
    /* Fall back to the HomeBase interval if the video duration is unknown. */
  }
}

interface PictureTiming {
  offset: number;
  duration: number;
}

/** Probe a prepared track clip locally. Never play audio or open a new HomeBase transfer. */
async function pictureClock(url: string, start: number, owner: AbortSignal): Promise<PictureTiming | undefined> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  if (!AbortSignal.any || !AbortSignal.timeout) return;
  const signal = AbortSignal.any([owner, AbortSignal.timeout(3000)]);
  const wait = (event: string, action: () => void) =>
    new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener(event, ok);
        video.removeEventListener('error', fail);
        signal.removeEventListener('abort', fail);
      };
      const ok = () => {
        cleanup();
        resolve();
      };
      const fail = () => {
        cleanup();
        reject();
      };
      signal.throwIfAborted();
      signal.addEventListener('abort', fail);
      video.addEventListener(event, ok);
      video.addEventListener('error', fail);
      action();
    });
  try {
    await wait('loadedmetadata', () => {
      video.src = url;
    });
    const { videoWidth: w, videoHeight: h, duration } = video;
    const region =
      w === 1920 && h === 1080 ? [1680, 27, 192, 32] : w === 1600 && h === 2300 ? [1340, 57, 160, 26] : undefined;
    if (!region || !Number.isFinite(duration) || duration < 4.8) return;
    const [x, y, width, height] = region;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const readings: PictureReading[] = [];
    for (let i = 0; i < 6; i++) {
      const time = 1.625 + i * 0.75;
      if (time >= duration - 0.1) break;
      await wait('seeked', () => {
        video.currentTime = time;
      });
      ctx.drawImage(video, x, y, width, height, 0, 0, width, height);
      const stamp = pictureSeconds(ctx.getImageData(0, 0, width, height));
      if (stamp !== undefined) readings.push({ stamp, time: video.currentTime });
    }
    const offset = pictureOffset(start, readings);
    if (offset === undefined || !Number.isFinite(offset)) return;
    const seconds = await pictureDuration(url, signal);
    // A longer audio stream does not extend the picture interval.
    if (seconds === undefined || seconds < 4.8 || seconds > duration + 0.15) return;
    return { offset, duration: seconds };
  } catch {
    /* No readable time. The ordinary HomeBase timeline stays usable. */
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
