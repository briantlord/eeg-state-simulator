import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ARCHIVE_LIMIT, makeZip, readZip, sha256, type Entries } from '../src/interchange/archive.ts';

const encode = (s: string) => new TextEncoder().encode(s);

// Independent Python zipfile fixture. ZipInfo('raw/lead.bin') with create_system=0,
// extract_version=10, external_attr=0. CRC-32 of ASCII '123456789' is cbf43926.
const reference = new Uint8Array(Buffer.from(
  '504b03040a0000000000000021002639f4cb09000000090000000c0000007261772f6c6561642e62696e' +
  '313233343536373839' +
  '504b010214000a0000000000000021002639f4cb09000000090000000c0000000000000000000000000000000000' +
  '7261772f6c6561642e62696e504b050600000000010001003a000000330000000000', 'hex'));

test('portable ZIP matches Python zipfile and hashes only the requested bytes', async () => {
  const entries: Entries = new Map([['raw/lead.bin', encode('123456789')]]);
  assert.deepEqual(makeZip(entries), reference);
  const files = readZip(reference);
  assert.deepEqual(files, entries);
  assert.equal(await sha256(files.get('raw/lead.bin')!),
    '15e2b0d3c33891ebb0f1ef609ec419420c20e320ce94c65fbc8c3312448eb225');
});

test('stored files retain binary contents, Unicode event text and empty data inside subarrays', () => {
  const files: Entries = new Map([
    ['README.md', encode('')],
    ['events.json', encode('["β → θ"]')],
    ['source/alpha.f64le', Uint8Array.of(1, 0, 128, 255, 2).subarray(1, 4)],
    ['source/line-noise_60.bin', Uint8Array.of(0x50, 0x4b, 5, 6)],
  ]);
  const zip = makeZip(files);
  const padded = new Uint8Array(zip.byteLength + 8);
  padded.set(zip, 4);
  const imported = readZip(padded.subarray(4, -4));
  assert.deepEqual(imported, files);
  assert.equal(imported.get('source/alpha.f64le')!.buffer, padded.buffer);
  assert.deepEqual(makeZip(imported), zip);
});

test('every one-byte corruption, truncation and trailing data fails closed', () => {
  for (let i = 0; i < reference.length; i++) {
    const corrupt = reference.slice();
    corrupt[i] = corrupt[i]! ^ 1;
    assert.throws(() => readZip(corrupt), 'altered byte ' + i);
    assert.throws(() => readZip(reference.subarray(0, i)), 'length ' + i);
  }
  assert.throws(() => readZip(Uint8Array.of(...reference, 0)));
});

test('package names reject traversal, devices, ambiguous aliases and conflicting directories', () => {
  const zip = (...paths: string[]) => makeZip(new Map(paths.map(path => [path, encode('')])));
  for (const path of ['', '/a', '../x', 'one/../x', 'one/.', 'a//b', 'C:/file', 'a\\b', 'a:ads',
    'bad.', 'dir/', 'a\0b', 'a\nb', 'a b', 'θ', 'con.txt', 'dir/AUX', 'Lpt2/a', 'x'.repeat(201)]) {
    assert.throws(() => zip(path), /Unsafe/);
  }
  for (const [a, b] of [['a', 'A'], ['sub', 'SUB/a'], ['a/b/c', 'a/b']] as const) {
    assert.throws(() => zip(a, b));
  }
  // Same-length substitutions in both headers leave the stored data CRC intact.
  const write = (bytes: Uint8Array, from: string, to: string) =>
    new Uint8Array(Buffer.from(Buffer.from(bytes).toString('latin1').replaceAll(from, to), 'latin1'));
  assert.throws(() => readZip(write(zip('zz/q'), 'zz/q', '../q')), /Unsafe/);
  assert.throws(() => readZip(write(zip('aaa', 'bbb'), 'bbb', 'AAA')), /Duplicate/);
});

test('archive resource limits apply before writing or following untrusted lengths', () => {
  assert.throws(() => makeZip(new Map()), /count/);
  const chunk = new Uint8Array(ARCHIVE_LIMIT / 256);
  const files: Entries = new Map(Array.from({ length: 256 }, (_, i) => [String(i), chunk]));
  assert.throws(() => makeZip(files), /size/); // includes headers
  files.set('extra', chunk);
  assert.throws(() => makeZip(files), /count/);
  const zip = reference.slice();
  new DataView(zip.buffer).setUint32(18, 0xffffffff, true);
  assert.throws(() => readZip(zip), /Damaged/);
});
