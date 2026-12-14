/**
 * Bounded single-GOP replay buffer for an active live video stream.
 *
 * Keeps the latest keyframe and its following delta chunks so an on-demand
 * JPEG encoder (WebRTC fallback, late JPEG viewer, snapshot refresh, or
 * end-of-session idle snapshot) can decode immediately without waiting for the
 * next camera keyframe. Never copies chunk payloads and caps buffered bytes
 * strictly at `maxBytes`.
 */
export const MAX_GOP_BYTES = 2 * 1024 * 1024;
const MAX_PARAM_BYTES = 4096;

type NalKind = 'reset' | 'sps' | 'pps' | 'idr' | 'other';

const MAX_HEADER_SCAN = 128;

function classifyNal(codec: 'h264' | 'hevc', header: number): NalKind | 'skip' {
  if (codec === 'h264') {
    const type = header & 0x1f;
    if (type === 9 || type === 6) return 'skip'; // AUD or SEI before SPS/IDR.
    if (type === 7) return 'reset'; // SPS always starts a new parameter-set sequence.
    if (type === 8) return 'pps';
    if (type === 5) return 'idr';
    return 'other';
  }
  const type = (header >> 1) & 0x3f;
  if (type === 35 || type === 39) return 'skip'; // HEVC AUD or prefix SEI.
  if (type === 32) return 'reset'; // HEVC VPS always starts a new parameter-set sequence.
  if (type === 33) return 'sps'; // HEVC SPS resets only after frame data (not right after VPS).
  if (type === 34) return 'pps';
  if (type >= 16 && type <= 21) return 'idr'; // BLA / IDR / CRA IRAP.
  return 'other';
}

function containsFrameNal(codec: 'h264' | 'hevc', chunk: Buffer): boolean {
  let i = 0;
  while (i + 3 < chunk.length) {
    let headerOffset = -1;
    if (chunk[i] === 0 && chunk[i + 1] === 0) {
      if (chunk[i + 2] === 1) headerOffset = i + 3;
      else if (chunk[i + 2] === 0 && i + 4 < chunk.length && chunk[i + 3] === 1) headerOffset = i + 4;
    }
    if (headerOffset < 0) { i++; continue; }
    const kind = classifyNal(codec, chunk[headerOffset]!);
    if (kind === 'idr' || kind === 'other') return true;
    i = headerOffset + 1;
  }
  return false;
}

function leadingNalKind(codec: 'h264' | 'hevc', chunk: Buffer): NalKind {
  let offset = -1;
  if (chunk.length >= 4 && chunk[0] === 0 && chunk[1] === 0 && chunk[2] === 1) offset = 3;
  else if (chunk.length >= 5 && chunk[0] === 0 && chunk[1] === 0 && chunk[2] === 0 && chunk[3] === 1) offset = 4;
  if (offset < 0) return 'other';
  const limit = Math.min(chunk.length, MAX_HEADER_SCAN);
  while (offset < limit) {
    const kind = classifyNal(codec, chunk[offset]!);
    if (kind !== 'skip') return kind;
    let next = -1;
    for (let i = offset + 1; i + 3 < limit; i++) {
      if (chunk[i] === 0 && chunk[i + 1] === 0) {
        if (chunk[i + 2] === 1) { next = i + 3; break; }
        if (chunk[i + 2] === 0 && i + 4 < limit && chunk[i + 3] === 1) { next = i + 4; break; }
      }
    }
    if (next < 0) return 'other';
    offset = next;
  }
  return 'other';
}

export class GopBuffer {
  private gop: Buffer[] = [];
  private gopBytes = 0;
  private params: Buffer[] = [];
  private paramBytes = 0;
  private collectingParams = false;
  private hasFrame = false;
  private overflow = false;

  constructor(
    private readonly codec: 'h264' | 'hevc',
    private readonly maxBytes = MAX_GOP_BYTES,
  ) {}

  get bytes(): number {
    return this.gopBytes;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    const kind = leadingNalKind(this.codec, chunk);
    if (kind === 'reset' || (kind === 'sps' && (this.hasFrame || this.gop.length === 0))) {
      this.resetTo(chunk);
      return;
    }
    if (kind === 'sps' || kind === 'pps') {
      if (this.collectingParams && this.paramBytes + chunk.length <= MAX_PARAM_BYTES && !containsFrameNal(this.codec, chunk)) {
        this.params.push(chunk);
        this.paramBytes += chunk.length;
      } else {
        if (this.collectingParams) {
          this.params = [];
          this.paramBytes = 0;
        }
        this.collectingParams = false;
        if (containsFrameNal(this.codec, chunk)) this.hasFrame = true;
      }
      this.append(chunk);
      return;
    }
    if (kind === 'idr') {
      if ((this.hasFrame || this.gop.length === 0) && this.params.length > 0) {
        const total = this.paramBytes + chunk.length;
        if (total <= this.maxBytes) {
          this.gop = [...this.params, chunk];
          this.gopBytes = total;
          this.overflow = false;
          this.hasFrame = true;
          this.collectingParams = false;
          return;
        }
        this.dropOverflow();
        return;
      }
      this.collectingParams = false;
      this.hasFrame = true;
      this.append(chunk);
      return;
    }
    this.collectingParams = false;
    if (this.gop.length > 0) this.hasFrame = true;
    this.append(chunk);
  }

  private resetTo(chunk: Buffer): void {
    this.overflow = false;
    if (chunk.length <= MAX_PARAM_BYTES && !containsFrameNal(this.codec, chunk)) {
      this.params = [chunk];
      this.paramBytes = chunk.length;
      this.collectingParams = true;
      this.hasFrame = false;
    } else {
      // Bundled parameter sets + frame in a single chunk: ready as a standalone GOP.
      this.params = [];
      this.paramBytes = 0;
      this.collectingParams = false;
      this.hasFrame = true;
    }
    if (chunk.length > this.maxBytes) {
      this.dropOverflow();
      return;
    }
    this.gop = [chunk];
    this.gopBytes = chunk.length;
  }

  private append(chunk: Buffer): void {
    if (this.overflow || this.gop.length === 0) return;
    if (this.gopBytes + chunk.length > this.maxBytes) {
      this.dropOverflow();
      return;
    }
    this.gop.push(chunk);
    this.gopBytes += chunk.length;
  }

  private dropOverflow(): void {
    this.gop = [];
    this.gopBytes = 0;
    this.overflow = true;
  }

  /** Return the buffered GOP chunks and clear the active GOP (preserving standalone parameter sets). */
  drain(): Buffer[] {
    const out = this.gop;
    this.gop = [];
    this.gopBytes = 0;
    this.hasFrame = false;
    this.overflow = false;
    return out;
  }

  clear(): void {
    this.gop = [];
    this.gopBytes = 0;
    this.params = [];
    this.paramBytes = 0;
    this.collectingParams = false;
    this.hasFrame = false;
    this.overflow = false;
  }
}
