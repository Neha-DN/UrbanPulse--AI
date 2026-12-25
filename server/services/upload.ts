import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { detectImageMimeFromBytes } from './civicImageAnalyzer.ts';
import { isSafeUploadStorageKey } from './workflowGuards.ts';

const UPLOAD_ROOT = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOAD_ROOT)) {
  fs.mkdirSync(UPLOAD_ROOT, { recursive: true });
}

const ALLOWED_MIME_TYPES = new Map<string, string>([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);

export const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 8 * 1024 * 1024, // 8 MB max per image
    files: 4,
  },
  fileFilter: (_req, file, cb) => {
    const mime = String(file.mimetype ?? '').toLowerCase();
    const hasValidExt = /\.(jpe?g|png|webp)$/i.test(file.originalname ?? '');
    if (
      ALLOWED_MIME_TYPES.has(mime) ||
      mime === 'image/jpg' ||
      ((!mime || mime === 'application/octet-stream') && hasValidExt)
    ) {
      cb(null, true);
      return;
    }
    cb(new Error('Only JPEG, PNG, and WebP images are permitted.'));
  },
});

export interface SavedUploadFile {
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
}

export function saveUploadedImageBuffer(file: Express.Multer.File): SavedUploadFile {
  const detectedMime = detectImageMimeFromBytes(file.buffer);
  const ext = detectedMime ? ALLOWED_MIME_TYPES.get(detectedMime) : undefined;
  if (!detectedMime || !ext) {
    throw new Error('Uploaded file content is not a valid JPEG, PNG, or WebP image.');
  }

  const storageKey = `${crypto.randomUUID()}${ext}`;
  const targetPath = path.resolve(UPLOAD_ROOT, storageKey);
  if (!targetPath.startsWith(UPLOAD_ROOT + path.sep)) {
    throw new Error('Invalid upload storage path.');
  }

  fs.writeFileSync(targetPath, file.buffer);
  const sha256Hash = crypto.createHash('sha256').update(file.buffer).digest('hex');

  return {
    storageKey,
    originalFilename: path.basename(file.originalname).slice(0, 160),
    mimeType: detectedMime,
    sizeBytes: file.buffer.length,
    sha256Hash,
  };
}

export function resolveUploadPath(storageKey: string): string | null {
  if (!isSafeUploadStorageKey(storageKey)) {
    return null;
  }
  const resolved = path.resolve(UPLOAD_ROOT, storageKey);
  if (!resolved.startsWith(UPLOAD_ROOT + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return resolved;
}
