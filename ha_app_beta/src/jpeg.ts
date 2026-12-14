/** Bounded JPEG framing for arbitrarily fragmented FFmpeg stdout. */
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const MAX_BUFFER_BYTES = 1_048_576;
const MAX_FRAME_BYTES = 256_000;

export class JpegFramer {
  private readonly chunks: Buffer[] = [];
  private frameBytes = 0;
  private lastByte = -1;
  private inFrame = false;
  private trailingFf = false;
  constructor(private readonly emit: (jpeg: Buffer) => void) {}
  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    const pending = this.inFrame ? this.frameBytes : (this.trailingFf ? 1 : 0);
    if (pending + chunk.length > MAX_BUFFER_BYTES) throw new Error("Encoder frame exceeds limit");
    let offset = 0;
    while (offset < chunk.length) {
      if (!this.inFrame) {
        if (this.trailingFf && offset === 0 && chunk[0] === 0xd8) {
          this.inFrame = true;
          this.trailingFf = false;
          this.chunks.push(SOI);
          this.frameBytes = 2;
          this.lastByte = 0xd8;
          offset = 1;
          continue;
        }
        this.trailingFf = false;
        const start = chunk.indexOf(SOI, offset);
        if (start < 0) {
          this.trailingFf = chunk[chunk.length - 1] === 0xff;
          return;
        }
        const end = chunk.indexOf(EOI, start + 2);
        if (end < 0) {
          const tail = chunk.subarray(start);
          this.inFrame = true;
          this.chunks.push(tail);
          this.frameBytes = tail.length;
          this.lastByte = tail[tail.length - 1]!;
          return;
        }
        const slice = chunk.subarray(start, end + 2);
        offset = end + 2;
        if (slice.length > MAX_FRAME_BYTES) throw new Error("JPEG exceeds transport limit");
        // Copy out of larger read buffers so retained snapshots do not pin the whole slab.
        this.emit(slice.buffer.byteLength > slice.length ? Buffer.from(slice) : slice);
        continue;
      }
      let endOffset = -1;
      if (offset === 0 && this.lastByte === 0xff && chunk[0] === 0xd9) {
        endOffset = 1;
      } else {
        const end = chunk.indexOf(EOI, offset);
        if (end >= 0) endOffset = end + 2;
      }
      if (endOffset < 0) {
        const tail = offset === 0 ? chunk : chunk.subarray(offset);
        this.chunks.push(tail);
        this.frameBytes += tail.length;
        this.lastByte = tail[tail.length - 1]!;
        return;
      }
      const part = chunk.subarray(offset, endOffset);
      const total = this.frameBytes + part.length;
      const frame = Buffer.concat([...this.chunks, part], total);
      this.chunks.length = 0;
      this.frameBytes = 0;
      this.lastByte = -1;
      this.inFrame = false;
      offset = endOffset;
      if (frame.length > MAX_FRAME_BYTES) throw new Error("JPEG exceeds transport limit");
      this.emit(frame);
    }
  }
}
