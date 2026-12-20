#!/usr/bin/env node
// Zero-dependency 8-bit RGB/RGBA PNG pixel diff & stacked Before/After HTML report.
// Usage:
//   node tests/app/visual-diff.mjs --before <a.png> --after <b.png>
//     [--diff-out <diff.png>] [--html-out <report.html>] [--threshold <0-255>]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function fail(msg) {
  console.error(`[visual-diff] ${msg}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = {
    before: null,
    after: null,
    diffOut: null,
    htmlOut: null,
    threshold: 0,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case '--before':
        opts.before = path.resolve(next());
        break;
      case '--after':
        opts.after = path.resolve(next());
        break;
      case '--diff-out':
        opts.diffOut = path.resolve(next());
        break;
      case '--html-out':
        opts.htmlOut = path.resolve(next());
        break;
      case '--threshold': {
        const val = Number(next());
        if (!Number.isInteger(val) || val < 0 || val > 255) {
          fail('--threshold must be an integer between 0 and 255');
        }
        opts.threshold = val;
        break;
      }
      case '--help':
      case '-h':
        console.log(
          'Usage: node tests/app/visual-diff.mjs --before <a.png> --after <b.png> [--diff-out <diff.png>] [--html-out <report.html>] [--threshold <0-255>]',
        );
        process.exit(0);
      default:
        fail(`unknown argument: ${arg}`);
    }
  }
  if (!opts.before || !opts.after) {
    fail('both --before and --after are required');
  }
  return opts;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buffer, label) {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`${label} is not a valid PNG file`);
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let sawIhdr = false;
  const idatChunks = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`${label} has truncated PNG chunk "${type}"`);
    }
    const data = buffer.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;

    if (type === 'IHDR') {
      if (length !== 13) throw new Error(`${label} has invalid IHDR length ${length}`);
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      const compression = data[10];
      const filterMethod = data[11];
      interlace = data[12];
      sawIhdr = true;
      if (bitDepth !== 8) {
        throw new Error(`${label}: unsupported bit depth ${bitDepth} (expected 8)`);
      }
      if (colorType !== 2 && colorType !== 6) {
        throw new Error(`${label}: unsupported color type ${colorType} (expected 2 RGB or 6 RGBA)`);
      }
      if (compression !== 0 || filterMethod !== 0) {
        throw new Error(`${label}: unsupported PNG compression/filter method`);
      }
      if (interlace !== 0) {
        throw new Error(`${label}: interlaced PNGs are not supported`);
      }
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (!sawIhdr || width <= 0 || height <= 0) {
    throw new Error(`${label}: missing or invalid IHDR`);
  }
  if (idatChunks.length === 0) {
    throw new Error(`${label}: missing IDAT chunks`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const expectedLen = height * (1 + stride);
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  if (raw.length < expectedLen) {
    throw new Error(`${label}: decompressed data too short (${raw.length} < ${expectedLen})`);
  }

  const reconstructed = Buffer.allocUnsafe(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (1 + stride)];
    const srcRow = y * (1 + stride) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const byte = raw[srcRow + x];
      const left = x >= bpp ? reconstructed[dstRow + x - bpp] : 0;
      const up = y > 0 ? reconstructed[prevRow + x] : 0;
      const upLeft = y > 0 && x >= bpp ? reconstructed[prevRow + x - bpp] : 0;

      let value;
      switch (filter) {
        case 0: // None
          value = byte;
          break;
        case 1: // Sub
          value = (byte + left) & 0xff;
          break;
        case 2: // Up
          value = (byte + up) & 0xff;
          break;
        case 3: // Average
          value = (byte + ((left + up) >> 1)) & 0xff;
          break;
        case 4: // Paeth
          value = (byte + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`${label}: unknown PNG scanline filter ${filter} at row ${y}`);
      }
      reconstructed[dstRow + x] = value;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    rgba.set(reconstructed.subarray(0, width * height * 4));
  } else {
    for (let i = 0, p = 0; i < width * height * 3; i += 3, p += 4) {
      rgba[p] = reconstructed[i];
      rgba[p + 1] = reconstructed[i + 1];
      rgba[p + 2] = reconstructed[i + 2];
      rgba[p + 3] = 255;
    }
  }

  return { width, height, rgba };
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // standard filtering
  ihdr[12] = 0; // no interlace

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    raw[y * (1 + stride)] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (1 + stride) + 1);
  }
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function buildHtmlReport({ beforeBuf, afterBuf, diffBuf, beforePath, afterPath, stats, threshold }) {
  const beforeUri = `data:image/png;base64,${beforeBuf.toString('base64')}`;
  const afterUri = `data:image/png;base64,${afterBuf.toString('base64')}`;
  const diffSection = diffBuf
    ? `<section><h2>Diff (red = changed, threshold ${threshold})</h2><img src="data:image/png;base64,${diffBuf.toString('base64')}" alt="Diff"></section>`
    : '';
  const dimLabel = stats.sameDimensions
    ? `${stats.width} × ${stats.height}`
    : `${stats.before.width} × ${stats.before.height} vs ${stats.after.width} × ${stats.after.height} (mismatch)`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Visual Diff Report</title>
<style>
  :root { color-scheme: dark light; font-family: system-ui, -apple-system, Segoe UI, sans-serif; }
  body { margin: 0; padding: 24px; background: #141416; color: #f2f2f7; }
  h1 { margin: 0 0 12px; font-size: 20px; }
  h2 { margin: 24px 0 8px; font-size: 14px; font-weight: 600; color: #b4b4bd; }
  table { border-collapse: collapse; margin-bottom: 20px; font-size: 13px; background: #1e1e22; border-radius: 8px; overflow: hidden; }
  th, td { padding: 8px 14px; border-bottom: 1px solid #2e2e34; text-align: left; }
  th { color: #9c9ca6; font-weight: 500; }
  section { margin-bottom: 20px; }
  img { display: block; width: 100%; max-width: 100%; height: auto; border: 1px solid #32323a; border-radius: 6px; background: #000; }
  code { font-size: 12px; color: #d8d8df; }
</style>
</head>
<body>
  <h1>Visual Diff Report</h1>
  <table>
    <tr><th>Dimensions</th><td>${escapeHtml(dimLabel)}</td></tr>
    <tr><th>Total Pixels</th><td>${stats.totalPixels.toLocaleString('en-US')}</td></tr>
    <tr><th>Diff Pixels</th><td>${stats.diffPixels.toLocaleString('en-US')} (${stats.diffPercent}%)</td></tr>
    <tr><th>Max Channel Delta</th><td>${stats.maxChannelDelta}</td></tr>
    <tr><th>Threshold</th><td>${threshold}</td></tr>
    <tr><th>Before</th><td><code>${escapeHtml(path.basename(beforePath))}</code></td></tr>
    <tr><th>After</th><td><code>${escapeHtml(path.basename(afterPath))}</code></td></tr>
  </table>
  <section><h2>Before</h2><img src="${beforeUri}" alt="Before"></section>
  <section><h2>After</h2><img src="${afterUri}" alt="After"></section>
  ${diffSection}
</body>
</html>
`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const beforeBuf = fs.readFileSync(opts.before);
  const afterBuf = fs.readFileSync(opts.after);

  const imgA = decodePng(beforeBuf, opts.before);
  const imgB = decodePng(afterBuf, opts.after);

  const sameDimensions = imgA.width === imgB.width && imgA.height === imgB.height;
  const width = Math.max(imgA.width, imgB.width);
  const height = Math.max(imgA.height, imgB.height);
  const totalPixels = width * height;

  const needDiffBuf = Boolean(opts.diffOut);
  const diffRgba = needDiffBuf ? new Uint8Array(totalPixels * 4) : null;

  let diffPixels = 0;
  let maxChannelDelta = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const outIdx = (y * width + x) * 4;
      const inA = x < imgA.width && y < imgA.height;
      const inB = x < imgB.width && y < imgB.height;

      if (!inA || !inB) {
        diffPixels += 1;
        if (maxChannelDelta < 255) maxChannelDelta = 255;
        if (diffRgba) {
          diffRgba[outIdx] = 255;
          diffRgba[outIdx + 1] = 0;
          diffRgba[outIdx + 2] = 64;
          diffRgba[outIdx + 3] = 255;
        }
        continue;
      }

      const idxA = (y * imgA.width + x) * 4;
      const idxB = (y * imgB.width + x) * 4;
      const dr = Math.abs(imgA.rgba[idxA] - imgB.rgba[idxB]);
      const dg = Math.abs(imgA.rgba[idxA + 1] - imgB.rgba[idxB + 1]);
      const db = Math.abs(imgA.rgba[idxA + 2] - imgB.rgba[idxB + 2]);
      const da = Math.abs(imgA.rgba[idxA + 3] - imgB.rgba[idxB + 3]);
      const delta = Math.max(dr, dg, db, da);
      if (delta > maxChannelDelta) maxChannelDelta = delta;

      if (delta > opts.threshold) {
        diffPixels += 1;
        if (diffRgba) {
          diffRgba[outIdx] = 255;
          diffRgba[outIdx + 1] = 0;
          diffRgba[outIdx + 2] = 64;
          diffRgba[outIdx + 3] = 255;
        }
      } else if (diffRgba) {
        // Dim matching pixels so red changes stand out immediately.
        const luma = Math.round(
          (0.299 * imgB.rgba[idxB] + 0.587 * imgB.rgba[idxB + 1] + 0.114 * imgB.rgba[idxB + 2]) * 0.45,
        );
        diffRgba[outIdx] = luma;
        diffRgba[outIdx + 1] = luma;
        diffRgba[outIdx + 2] = luma;
        diffRgba[outIdx + 3] = 255;
      }
    }
  }

  const diffPercent = totalPixels > 0 ? Math.round((diffPixels / totalPixels) * 10000) / 100 : 0;
  const stats = {
    sameDimensions,
    width,
    height,
    ...(sameDimensions
      ? {}
      : {
          before: { width: imgA.width, height: imgA.height },
          after: { width: imgB.width, height: imgB.height },
        }),
    totalPixels,
    diffPixels,
    diffPercent,
    maxChannelDelta,
  };

  let diffBuf = null;
  if (opts.diffOut && diffRgba) {
    fs.mkdirSync(path.dirname(opts.diffOut), { recursive: true });
    diffBuf = encodeRgbaPng(width, height, diffRgba);
    fs.writeFileSync(opts.diffOut, diffBuf);
  }

  if (opts.htmlOut) {
    fs.mkdirSync(path.dirname(opts.htmlOut), { recursive: true });
    const html = buildHtmlReport({
      beforeBuf,
      afterBuf,
      diffBuf,
      beforePath: opts.before,
      afterPath: opts.after,
      stats,
      threshold: opts.threshold,
    });
    fs.writeFileSync(opts.htmlOut, html, 'utf8');
  }

  console.log(JSON.stringify(stats));
}

try {
  main();
} catch (err) {
  fail(err?.message || String(err));
}
