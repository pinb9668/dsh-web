/**
 * Length-prefixed, binary-payload frame codec for the DSH tunnel protocol.
 *
 * Wire frame:
 *   uint32BE headerLength | uint32BE dataLength | header UTF-8 JSON | data
 *
 * The control channel carries small JSON messages and raw stream bytes in the
 * data portion of `data` frames, so tunneling stays protocol-transparent:
 * HTTP, WebSocket, SSE and plain TCP all work without re-encoding.
 */

export const PROTOCOL_VERSION = 1;
export const MAX_HEADER_BYTES = 16 * 1024;
export const MAX_DATA_BYTES = 8 * 1024 * 1024;
export const INITIAL_WINDOW = 1024 * 1024;
export const WINDOW_STEP = 64 * 1024;

export function encodeFrame(header, data = Buffer.alloc(0)) {
  const json = Buffer.from(JSON.stringify(header), 'utf8');
  if (json.length > MAX_HEADER_BYTES) throw new Error('tunnel frame header too large');
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data ?? '');
  if (payload.length > MAX_DATA_BYTES) throw new Error('tunnel frame payload too large');
  const frame = Buffer.allocUnsafe(8 + json.length + payload.length);
  frame.writeUInt32BE(json.length, 0);
  frame.writeUInt32BE(payload.length, 4);
  json.copy(frame, 8);
  payload.copy(frame, 8 + json.length);
  return frame;
}

export class FrameCodec {
  constructor(onMessage, limits = {}) {
    this.onMessage = onMessage;
    this.maxHeader = limits.maxHeader ?? MAX_HEADER_BYTES;
    this.maxData = limits.maxData ?? MAX_DATA_BYTES;
    this.buffer = Buffer.alloc(0);
  }

  push(chunk) {
    this.buffer = this.buffer.length === 0
      ? chunk
      : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 8) {
      const headerLength = this.buffer.readUInt32BE(0);
      const dataLength = this.buffer.readUInt32BE(4);
      if (headerLength > this.maxHeader || dataLength > this.maxData) {
        throw new Error('tunnel frame exceeds configured limits');
      }
      const total = 8 + headerLength + dataLength;
      if (this.buffer.length < total) break;
      let header;
      try {
        header = JSON.parse(this.buffer.toString('utf8', 8, 8 + headerLength));
      } catch {
        throw new Error('tunnel frame header is not valid JSON');
      }
      const data = this.buffer.subarray(8 + headerLength, total);
      this.buffer = this.buffer.subarray(total);
      this.onMessage(header, data);
    }
  }
}

export function sendFrame(socket, header, data) {
  if (socket.destroyed || socket.writableEnded) return false;
  return socket.write(encodeFrame(header, data));
}

/** Peek until the end of HTTP headers, returning the peeked bytes and Host header. */
export function createHttpHostSniffer(onHost, options = {}) {
  const maxBytes = options.maxBytes ?? 16 * 1024;
  let buffer = Buffer.alloc(0);
  let done = false;
  return function sniff(chunk) {
    if (done) return chunk;
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    const end = buffer.indexOf('\r\n\r\n', 0, 'ascii');
    if (end >= 0) {
      done = true;
      const head = buffer.toString('latin1', 0, end);
      const match = /^Host:[ \t]*([^\r\n]+)/im.exec(head);
      const rawHost = match ? match[1].trim().toLowerCase() : '';
      const host = rawHost.replace(/:\d+$/, '');
      const peeked = buffer;
      buffer = Buffer.alloc(0);
      onHost(host, peeked);
      return Buffer.alloc(0);
    }
    if (buffer.length >= maxBytes) {
      done = true;
      const peeked = buffer;
      buffer = Buffer.alloc(0);
      onHost('', peeked);
      return Buffer.alloc(0);
    }
    return Buffer.alloc(0);
  };
}

export function randomSubdomain(bytes = 5) {
  // Base32-ish lowercase alphabet; avoids confusing lookalike characters.
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const out = [];
  for (let i = 0; i < bytes; i += 1) out.push(alphabet[Math.floor(Math.random() * alphabet.length)]);
  return out.join('');
}
