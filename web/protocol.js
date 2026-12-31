// The qrft wire format: turns a file into packets and packets back into a file.
// Used by the sender page, the receiver page and the tests.
//
// The file is wrapped in a payload:
//
//   sha256(file)[32] | flags[1] | nameLen[2] | name | file bytes (maybe gzipped)
//
// The payload is zero-padded and cut into K blocks. Each packet is:
//
//   magic[1] | session[4] | payloadLen[4] | packetID[4] | block | crc32[4]
//
// Packets 0..K-1 carry the blocks themselves. Later packets are repairs: blocks
// are split into groups of about GROUP, and a repair carries the XOR of a
// pseudo-random subset of one group, both chosen by its ID. A group that missed
// m blocks is completed by about m+2 repairs, whichever ones arrive. Grouping
// keeps the receiver's work per packet constant however big the file is.
// A payloadLen of 0 marks practice packets: random blocks that belong to no file,
// sent while finding the best setting (see tune.js).
// All integers are big-endian. grid.js turns packets into images.
(function (root) {
  'use strict';
  const PACKET = 828; // must match PACKET in grid.js
  const MAX_FILE = 256 << 20; // both ends hold the whole file in memory
  const MAGIC = 0xf2, HEADER = 13, BLOCK = PACKET - HEADER - 4, FLAG_GZIP = 1, GROUP = 2048, MAX_PAYLOAD = 300 << 20;

  const CRC_TABLE = new Uint32Array(256).map((_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  function crc32(bytes) {
    let c = 0xffffffff;
    for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // Scrambles a number, so that consecutive ones give unrelated results (murmur3
  // finalizer).
  function scramble(s) {
    s = Math.imul(s ^ (s >>> 16), 0x85ebca6b);
    s = Math.imul(s ^ (s >>> 13), 0xc2b2ae35);
    return s ^ (s >>> 16);
  }

  // Returns the bitset of the n blocks in a group that are XORed into repair
  // packet id. The ID is scrambled so consecutive packets get unrelated
  // streams, then mulberry32 generates the bits.
  function coefficients(id, n) {
    let s = scramble(id ^ 0x71726674);
    const out = new Uint32Array(Math.ceil(n / 32));
    let any = 0;
    for (let i = 0; i < out.length; i++) {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      out[i] = t ^ (t >>> 14);
      if (i === out.length - 1 && n % 32) out[i] &= (1 << n % 32) - 1;
      any |= out[i];
    }
    if (!any) {
      const c = id % n;
      out[c >>> 5] |= 1 << (c & 31);
    }
    return out;
  }

  // --- Sending ---

  async function gzip(data) {
    const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');

  // Produces an endless stream of packets for one file.
  class Encoder {
    static async create(name, data) {
      if (data.length > MAX_FILE) throw new Error('files can be at most 256 MB');
      const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
      const label = new TextEncoder().encode(name);
      if (label.length > 0xffff) throw new Error('the file name is too long');
      const zipped = await gzip(data);
      const small = zipped.length < data.length;
      const body = small ? zipped : data;
      const payload = new Uint8Array(35 + label.length + body.length);
      payload.set(sum);
      payload.set([small ? FLAG_GZIP : 0, label.length >> 8, label.length & 0xff], 32);
      payload.set(label, 35);
      payload.set(body, 35 + label.length);
      return new Encoder(payload, hex(sum));
    }

    constructor(payload, sha256) {
      this.sha256 = sha256;
      this.length = payload.length;
      this.session = crc32(payload);
      this.k = Math.ceil(payload.length / BLOCK);
      this.groups = Math.ceil(this.k / GROUP);
      // Blocks are stored word-aligned, so repairs can XOR a word at a time.
      this.stride = Math.ceil(BLOCK / 4);
      this.words = new Uint32Array(this.k * this.stride);
      const bytes = new Uint8Array(this.words.buffer);
      for (let i = 0; i < this.k; i++) {
        bytes.set(payload.subarray(i * BLOCK, (i + 1) * BLOCK), i * this.stride * 4);
      }
    }

    // Maps a position in the endless transmission to a packet ID. Every block is
    // sent once, then only new repairs: repeated blocks would mostly be ones the
    // receiver has. Both go round all the groups, so that joining late or looking
    // away costs every group the same. Each turn starts from a different group.
    // Otherwise a group could always land on the same band of the grid, and never
    // arrive if the camera can't read that band.
    packetID(seq) {
      const { k, groups } = this, size = Math.floor(k / groups), even = size * groups;
      const pick = n => (n + (scramble(Math.floor(n / groups)) >>> 0)) % groups;
      if (seq < even) return Math.floor(pick(seq) * k / groups) + Math.floor(seq / groups);
      if (seq < k) { // the last block of each group that has one more than the others
        const end = Math.ceil((seq - even + 1) * groups / (k - even));
        return Math.floor(end * k / groups) - 1;
      }
      const n = seq - k;
      return k + n - n % groups + pick(n);
    }

    packet(id) {
      const out = new Uint8Array(PACKET), view = new DataView(out.buffer), { k, stride, words } = this;
      out[0] = MAGIC;
      view.setUint32(1, this.session);
      view.setUint32(5, this.length);
      view.setUint32(9, id);
      let block = words.subarray(id * stride, (id + 1) * stride);
      if (id >= k) {
        const g = (id - k) % this.groups;
        const start = Math.floor(g * k / this.groups), end = Math.floor((g + 1) * k / this.groups);
        const coef = coefficients(id, end - start);
        block = new Uint32Array(stride);
        const chosen = [];
        for (let c = 0; c < end - start; c++) if (coef[c >>> 5] >>> (c & 31) & 1) chosen.push((start + c) * stride);
        let n = 0;
        for (; n + 4 <= chosen.length; n += 4) { // four at a time is about twice as fast
          const a = chosen[n], b = chosen[n + 1], c = chosen[n + 2], d = chosen[n + 3];
          for (let i = 0; i < stride; i++) block[i] ^= words[a + i] ^ words[b + i] ^ words[c + i] ^ words[d + i];
        }
        for (; n < chosen.length; n++) for (let i = 0, at = chosen[n]; i < stride; i++) block[i] ^= words[at + i];
      }
      out.set(new Uint8Array(block.buffer, block.byteOffset, BLOCK), HEADER);
      view.setUint32(PACKET - 4, crc32(out.subarray(0, PACKET - 4)));
      return out;
    }
  }

  // Stands in for an Encoder when there is no file yet.
  class Practice {
    packetID(seq) {
      return seq;
    }

    packet(id) {
      const out = crypto.getRandomValues(new Uint8Array(PACKET)), view = new DataView(out.buffer);
      out[0] = MAGIC;
      view.setUint32(1, 0);
      view.setUint32(5, 0);
      view.setUint32(9, id);
      view.setUint32(PACKET - 4, crc32(out.subarray(0, PACKET - 4)));
      return out;
    }
  }

  // --- Receiving ---

  // Returns null unless raw is an intact packet. Practice packets have length 0.
  function parsePacket(raw) {
    if (raw.length <= HEADER + 4 || raw[0] !== MAGIC) return null;
    const view = new DataView(raw.buffer, raw.byteOffset, raw.length);
    const end = raw.length - 4;
    if (view.getUint32(end) !== crc32(raw.subarray(0, end))) return null;
    const session = view.getUint32(1), length = view.getUint32(5), id = view.getUint32(9);
    if (length > MAX_PAYLOAD) return null;
    return { key: `${session}/${length}`, length, id, block: raw.slice(HEADER, end) };
  }

  function xorInto(dst, src, from) {
    for (let i = from; i < dst.length; i++) dst[i] ^= src[i];
  }

  // Solves one group of n blocks by online Gaussian elimination over GF(2).
  // rows[c] is { coef, data } with c as its lowest set coefficient. A null coef
  // means the row is block c alone, which is the common case.
  class Group {
    constructor(n) {
      this.n = n;
      this.rank = 0;
      this.rows = new Array(n);
    }

    // Both return true if the packet taught us something new.
    addBlock(c, data) {
      if (!this.rows[c]) return this.store(c, null, data);
      if (!this.rows[c].coef) return false;
      const coef = new Uint32Array(Math.ceil(this.n / 32));
      coef[c >>> 5] = 1 << (c & 31);
      return this.addRepair(coef, data);
    }

    addRepair(coef, data) {
      for (let w = 0; w < coef.length; w++) {
        while (coef[w]) {
          const c = w * 32 + 31 - Math.clz32(coef[w] & -coef[w]);
          const row = this.rows[c];
          if (!row) return this.store(c, coef, data);
          if (row.coef) xorInto(coef, row.coef, w);
          else coef[w] &= coef[w] - 1;
          xorInto(data, row.data, 0);
        }
      }
      return false;
    }

    store(c, coef, data) {
      this.rows[c] = { coef, data };
      if (++this.rank === this.n) this.solve();
      return true;
    }

    // Back-substitution: afterwards rows[c].data is block c.
    solve() {
      const mixed = this.rows.filter(row => row.coef);
      for (let c = this.n - 1; c > 0; c--) {
        const w = c >>> 5, bit = 1 << (c & 31), src = this.rows[c];
        for (const row of mixed) {
          if (row !== src && row.coef[w] & bit) xorInto(row.data, src.data, 0);
        }
      }
      for (const row of mixed) row.coef = null;
    }
  }

  class Decoder {
    constructor(packet) {
      this.key = packet.key;
      this.length = packet.length;
      this.blockSize = packet.block.length;
      this.k = Math.ceil(this.length / this.blockSize);
      this.rank = 0;
      this.groups = [];
      const groups = Math.ceil(this.k / GROUP);
      this.starts = Array.from({ length: groups + 1 }, (_, g) => Math.floor(g * this.k / groups));
      for (let g = 0; g < groups; g++) this.groups.push(new Group(this.starts[g + 1] - this.starts[g]));
    }

    get done() { return this.rank === this.k; }

    // Returns true if the packet taught us something new.
    add({ id, block }) {
      let g;
      if (id < this.k) {
        g = Math.floor(id * this.groups.length / this.k);
        while (id >= this.starts[g + 1]) g++;
      } else {
        g = (id - this.k) % this.groups.length;
      }
      const group = this.groups[g];
      if (group.rank === group.n) return false;
      const data = new Uint32Array(Math.ceil(this.blockSize / 4)); // XOR a word at a time
      new Uint8Array(data.buffer).set(block);
      const fresh = id < this.k
        ? group.addBlock(id - this.starts[g], data)
        : group.addRepair(coefficients(id, group.n), data);
      if (fresh) this.rank++;
      return fresh;
    }

    // Unpacks and verifies the file.
    async finish() {
      const padded = new Uint8Array(this.k * this.blockSize);
      this.groups.forEach((group, g) => group.rows.forEach((row, c) =>
        padded.set(new Uint8Array(row.data.buffer, 0, this.blockSize), (this.starts[g] + c) * this.blockSize)));
      return unpack(padded.subarray(0, this.length));
    }
  }

  async function unpack(payload) {
    if (payload.length < 35) throw new Error('payload is truncated');
    const nameEnd = 35 + (payload[33] << 8 | payload[34]);
    const name = new TextDecoder().decode(payload.subarray(35, nameEnd));
    let data = payload.slice(nameEnd);
    if (payload[32] & FLAG_GZIP) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    if (sum.some((b, i) => b !== payload[i])) throw new Error('SHA-256 mismatch');
    return { name, data, sha256: hex(sum) };
  }

  root.qrft = { PACKET, BLOCK, MAX_FILE, Encoder, Practice, parsePacket, Decoder };
})(globalThis);
