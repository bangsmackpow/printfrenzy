import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log } from "@/utils/logger";
import { isRateLimited } from "@/utils/rateLimiter";
import { R2_PUBLIC_URL } from "@/utils/config";
import { sanitizeError as sharedSanitizeError } from "@/utils/sanitizeError";
import { getDB, getBucket } from "@/utils/cloudflare";
import { verifySameOrigin } from "@/utils/csrf";

const MAX_FILE_SIZE = 20 * 1024 * 1024;
const MAX_SVG_SIZE = 512 * 1024; // 512KB cap to prevent Worker regex CPU/OOM exhaustion
const ISOBMFF_ALLOWED_BRANDS = new Set([
  'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis'
]);

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
};

type MagicSignature = { bytes: number[]; offset: number };
const MAGIC_BYTES: Record<string, MagicSignature[]> = {
  'image/png': [{ bytes: [0x89, 0x50, 0x4e, 0x47], offset: 0 }],
  'image/jpeg': [{ bytes: [0xff, 0xd8, 0xff], offset: 0 }],
  'image/webp': [{ bytes: [0x52, 0x49, 0x46, 0x46], offset: 0 }, { bytes: [0x57, 0x45, 0x42, 0x50], offset: 8 }],
  'image/gif': [{ bytes: [0x47, 0x49, 0x46, 0x38], offset: 0 }],
  'image/bmp': [{ bytes: [0x42, 0x4d], offset: 0 }],
  'image/tiff': [{ bytes: [0x49, 0x49, 0x2a, 0x00], offset: 0 }, { bytes: [0x4d, 0x4d, 0x00, 0x2a], offset: 0 }],
  'application/pdf': [{ bytes: [0x25, 0x50, 0x44, 0x46], offset: 0 }], // %PDF
};

const sanitizeError = (e: unknown, context: Record<string, unknown> = {}) =>
  sharedSanitizeError(e, 'Upload process failed', { route: '/api/upload', ...context });

function validateMagicBytes(buffer: ArrayBuffer, mimeType: string): boolean {
  const bytes = new Uint8Array(buffer);

  // ISOBMFF containers (HEIC/HEIF/AVIF) carry "ftyp" at bytes 4..7 and major brand at 8..11.
  if (mimeType === 'image/heic' || mimeType === 'image/heif' || mimeType === 'image/avif') {
    if (bytes.length < 12) return false;
    const isFtyp = bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
    if (!isFtyp) return false;
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    return ISOBMFF_ALLOWED_BRANDS.has(brand);
  }

  if (mimeType === 'image/svg+xml') {
    if (bytes.length > MAX_SVG_SIZE) return false;
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return /<svg[\s>]/i.test(text);
  }

  const signatures = MAGIC_BYTES[mimeType];
  if (!signatures) return false;

  const allMatch = (sigs: MagicSignature[]) => sigs.every((sig) => {
    if (bytes.length < sig.offset + sig.bytes.length) return false;
    for (let i = 0; i < sig.bytes.length; i++) {
      if (bytes[sig.offset + i] !== sig.bytes[i]) return false;
    }
    return true;
  });

  if (mimeType === 'image/webp') {
    return allMatch(signatures);
  }
  return signatures.some((sig) => allMatch([sig]));
}

function sanitizeSvg(svgText: string): string {
  let prev = '';
  let current = svgText;
  for (let pass = 0; pass < 5 && current !== prev; pass++) {
    prev = current;
    current = current
      .replace(/<\?[\s\S]*?\?>/g, '')
      .replace(/<(script|foreignObject|iframe|object|embed|link|meta|style|animate|set|use)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<(script|foreignObject|iframe|object|embed|link|meta|style|animate|set|use)\b[^>]*\/?>/gi, '')
      .replace(/(?:^|[\s"'`])on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ' ')
      .replace(/(?:^|[\s"'`])(?:xlink:href|href|src|action)\s*=\s*(?:"[^"]*(?:javascript:|vbscript:|data:|&#)[^"]*"|'[^']*(?:javascript:|vbscript:|data:|&#)[^']*')/gi, ' ');
  }
  return current;
}

export async function POST(req: NextRequest) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userEmail = user.email;

  const contentLength = Number(req.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_FILE_SIZE + 1024 * 1024) {
    return NextResponse.json({ error: `File too large (max ${MAX_FILE_SIZE / (1024 * 1024)}MB)` }, { status: 413 });
  }

  try {
    const db = await getDB();
    if (db) {
      const limited = await isRateLimited(db, req, "upload", 10, 60, false, `user:${user.id}`);
      if (limited) {
        return NextResponse.json({ error: "Too many upload requests. Please wait a minute." }, { status: 429 });
      }
    }

    const formData = await req.formData();
    const rawEntry = formData.get("file");

    if (!(rawEntry instanceof File)) {
      await log.warn("Upload attempt with no file", { userEmail });
      return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
    }
    const file = rawEntry;

    const fileContext = {
      filename: file.name,
      size: file.size,
      type: file.type,
      userEmail
    };

    await log.info("Upload started", fileContext);

    if (file.size > MAX_FILE_SIZE) {
      await log.warn("Upload rejected: File too large", fileContext);
      return NextResponse.json({ error: `File too large (max ${MAX_FILE_SIZE / (1024 * 1024)}MB)` }, { status: 400 });
    }

    const ext = MIME_TO_EXT[file.type];
    if (!ext) {
      await log.warn("Upload rejected: Invalid type", fileContext);
      return NextResponse.json({ error: "File type not allowed" }, { status: 400 });
    }

    const isSvg = file.type === 'image/svg+xml';
    if (isSvg && file.size > MAX_SVG_SIZE) {
      await log.warn("Upload rejected: SVG too large", fileContext);
      return NextResponse.json({ error: "SVG files must be 512KB or smaller" }, { status: 400 });
    }

    const bucket = await getBucket();
    if (!bucket) {
      await log.error("R2 Bucket binding missing", fileContext);
      return NextResponse.json({ error: "Configuration error" }, { status: 500 });
    }

    const rawBuffer = await file.arrayBuffer();
    if (!validateMagicBytes(rawBuffer, file.type)) {
      await log.warn("Upload rejected: Magic byte mismatch", fileContext);
      return NextResponse.json({ error: "File content does not match declared type" }, { status: 400 });
    }

    let uploadBody: ArrayBuffer | string = rawBuffer;
    if (isSvg) {
      uploadBody = sanitizeSvg(new TextDecoder('utf-8', { fatal: false }).decode(rawBuffer));
    }

    const forceDownload = isSvg || file.type === 'application/pdf';
    const key = `uploads/${crypto.randomUUID()}.${ext}`;

    await bucket.put(key, uploadBody, {
      httpMetadata: {
        contentType: file.type,
        cacheControl: 'public, max-age=31536000, immutable',
        ...(forceDownload ? { contentDisposition: 'attachment' } : {}),
      }
    });

    const publicUrl = `${R2_PUBLIC_URL}/${key}`;

    await log.info("Upload successful", { ...fileContext, key, publicUrl });

    return NextResponse.json({ success: true, publicUrl });
  } catch (error: unknown) {
    return sanitizeError(error, { userEmail });
  }
}
