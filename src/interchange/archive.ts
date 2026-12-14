/**
 * Deterministic, single-disk ZIP with stored files (PKWARE APPNOTE 4.3.7,
 * 4.3.12 and 4.3.16). Accept exactly this layout on import. No extraction to
 * disk, decompression, optional fields, descriptors, links or external paths.
 * @lit-ok-file ZIP field widths, signatures, CRC-32, hex and resource limits.
 */
type Bytes = Uint8Array<ArrayBuffer>;
export type Entries = Map<string, Bytes>;
export const ARCHIVE_LIMIT = 192 * 1024 * 1024;
const MAX_FILES = 256;
const MAX_PATH = 200;
const LOCAL = 30, CENTRAL = 46, END = 22;
const encoder = new TextEncoder();

export async function sha256(bytes: Bytes): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Package checksums need Web Crypto. Use HTTPS, localhost or the offline simulator.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}

const table = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  return c;
});

function crc32(data: Bytes): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = table[(c ^ data[i]!) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Reject ambiguous names even on a case-insensitive Windows filesystem. */
function pathChecker() {
  const files = new Set<string>();
  const dirs = new Set<string>();
  return (name: string) => {
    const parts = name.split('/');
    if (name.length > MAX_PATH || parts.some(part =>
      !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part) || part.endsWith('.') ||
      /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(part))) {
      throw new Error('Unsafe package file name.');
    }
    const path = name.toLowerCase();
    if (files.has(path) || dirs.has(path)) throw new Error('Duplicate or conflicting package file.');
    for (let end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1)) {
      const prefix = path.slice(0, end);
      if (files.has(prefix)) throw new Error('Package file conflicts with a directory.');
      dirs.add(prefix);
    }
    files.add(path);
  };
}

function headers(name: string, data: Bytes, offset: number) {
  const path = encoder.encode(name);
  const local = new Uint8Array(LOCAL + path.length);
  const l = new DataView(local.buffer);
  l.setUint32(0, 0x04034b50, true);
  l.setUint16(4, 10, true); // ZIP 1.0, no flags, method 0
  l.setUint16(12, 0x0021, true); // DOS 1980-01-01 00:00
  l.setUint32(14, crc32(data), true);
  l.setUint32(18, data.length, true);
  l.setUint32(22, data.length, true);
  l.setUint16(26, path.length, true);
  local.set(path, LOCAL);

  const central = new Uint8Array(CENTRAL + path.length);
  const c = new DataView(central.buffer);
  c.setUint32(0, 0x02014b50, true);
  c.setUint16(4, 20, true); // DOS ZIP 2.0 writer
  central.set(local.subarray(4, LOCAL), 6);
  c.setUint32(42, offset, true);
  central.set(path, CENTRAL);
  return { local, central };
}

function footer(count: number, offset: number, size: number) {
  const bytes = new Uint8Array(END);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, count, true);
  v.setUint16(10, count, true);
  v.setUint32(12, size, true);
  v.setUint32(16, offset, true);
  return bytes;
}

export function makeZip(files: Entries): Bytes {
  if (!files.size || files.size > MAX_FILES) throw new Error('Invalid package file count.');
  const check = pathChecker();
  let offset = 0, size = 0;
  for (const [name, data] of files) {
    check(name);
    offset += LOCAL + name.length + data.length;
    size += CENTRAL + name.length;
  }
  if (offset + size + END > ARCHIVE_LIMIT) throw new Error('Package exceeds the archive size limit.');
  const bytes = new Uint8Array(offset + size + END);
  let file = 0, dir = offset;
  for (const [name, data] of files) {
    const { local, central } = headers(name, data, file);
    bytes.set(local, file);
    bytes.set(data, file + local.length);
    bytes.set(central, dir);
    file += local.length + data.length;
    dir += central.length;
  }
  bytes.set(footer(files.size, offset, size), dir);
  return bytes;
}

/** Returned entries are views over the input. Only scan contiguous, bounded
 * ranges, and compare both headers to canonical bytes derived from each file. */
export function readZip(bytes: Bytes): Entries {
  const requireValid = (valid: boolean) => {
    if (!valid) throw new Error('Damaged or unsupported experiment ZIP. Open the original exported package.');
  };
  const matches = (at: number, expected: Bytes) => expected.every((b, i) => b === bytes[at + i]);
  const end = bytes.length - END;
  requireValid(end >= 0 && bytes.length <= ARCHIVE_LIMIT);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const count = view.getUint16(end + 10, true);
  const offset = view.getUint32(end + 16, true);
  requireValid(count > 0 && count <= MAX_FILES && offset <= end &&
    matches(end, footer(count, offset, end - offset)));
  const check = pathChecker();
  const files: Entries = new Map();
  let file = 0, dir = offset;
  for (let i = 0; i < count; i++) {
    requireValid(file + LOCAL <= offset && dir + CENTRAL <= end);
    const length = view.getUint16(file + 26, true);
    const start = file + LOCAL + length;
    const next = start + view.getUint32(file + 18, true);
    requireValid(length <= MAX_PATH && next <= offset && dir + CENTRAL + length <= end);
    const name = String.fromCharCode(...bytes.subarray(file + LOCAL, start));
    check(name);
    const data = bytes.subarray(start, next);
    const { local, central } = headers(name, data, file);
    requireValid(matches(file, local) && matches(dir, central));
    files.set(name, data);
    file = next;
    dir += central.length;
  }
  requireValid(file === offset && dir === end);
  return files;
}
