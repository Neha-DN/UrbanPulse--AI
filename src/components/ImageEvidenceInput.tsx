import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, Upload, X } from 'lucide-react';
import { uploadImageFile, type UploadedImageMeta } from '../services/api.ts';

interface ImageEvidenceInputProps {
  label: string;
  onUploaded: (meta: UploadedImageMeta) => void;
  onCleared?: () => void;
  /** Optional callback fired immediately once a valid file is chosen, so parent can reset stale AI state. */
  onFileSelected?: (file: File) => void;
  /** Optional callback fired immediately with the resized/compressed file before upload finishes, so AI analysis can run in parallel. */
  onOptimizedFileReady?: (file: File) => void;
  /** Optional callback fired if the server upload fails (local preview & optimized file may still be available). */
  onUploadError?: (message: string) => void;
  current?: UploadedImageMeta | null;
}

const MAX_UPLOAD_DIMENSION = 768;
const COMPRESS_SIZE_THRESHOLD_BYTES = 120 * 1024;
const JPEG_QUALITY = 0.72;

/**
 * Downscales large camera photos client-side (max side 1024px, JPEG quality 0.82)
 * to sharply reduce upload payload, server base64 overhead, and Vision latency
 * while preserving visual fidelity for civic and waste classification.
 */
async function optimizeImageForUpload(file: File): Promise<File> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return file;
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('IMAGE_DECODE_FAILED'));
      el.src = objectUrl;
    });

    const maxSide = Math.max(img.width, img.height);
    const shouldResize = maxSide > MAX_UPLOAD_DIMENSION;
    const shouldReencode = shouldResize || file.size > COMPRESS_SIZE_THRESHOLD_BYTES;
    if (!shouldReencode) {
      return file;
    }

    const scale = shouldResize ? MAX_UPLOAD_DIMENSION / maxSide : 1;
    const targetW = Math.max(1, Math.round(img.width * scale));
    const targetH = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;

    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outputMime =
      file.type === 'image/webp' && !shouldResize ? 'image/webp' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, outputMime, JPEG_QUALITY)
    );
    if (!blob || blob.size === 0) return file;

    // Keep original if re-encoding didn't shrink a non-resized image
    if (!shouldResize && blob.size >= file.size) {
      return file;
    }

    const ext = outputMime === 'image/webp' ? '.webp' : '.jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'evidence';
    return new File([blob], `${baseName}${ext}`, {
      type: outputMime,
      lastModified: Date.now(),
    });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Computes transparent preliminary brightness (mean luminance 0-255) and
 * edge sharpness (Laplacian-like variance proxy) on a downscaled canvas.
 * These metrics assist human admin review and NEVER automatically prove fraud.
 */
async function analyzeImageQualityInBrowser(file: File): Promise<{
  brightness: number;
  sharpness: number;
}> {
  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const w = 128;
        const h = Math.max(64, Math.round((img.height / Math.max(1, img.width)) * w));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ brightness: 128, sharpness: 100 });
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        const gray = new Float32Array(w * h);
        let sumLum = 0;
        for (let i = 0; i < w * h; i++) {
          const lum = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
          gray[i] = lum;
          sumLum += lum;
        }
        const brightness = Math.round((sumLum / (w * h)) * 10) / 10;

        let lapSum = 0;
        let lapSqSum = 0;
        let count = 0;
        for (let y = 1; y < h - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const c = gray[y * w + x];
            const lap =
              -4 * c +
              gray[(y - 1) * w + x] +
              gray[(y + 1) * w + x] +
              gray[y * w + (x - 1)] +
              gray[y * w + (x + 1)];
            lapSum += lap;
            lapSqSum += lap * lap;
            count++;
          }
        }
        const meanLap = count > 0 ? lapSum / count : 0;
        const variance = count > 0 ? lapSqSum / count - meanLap * meanLap : 0;
        const sharpness = Math.round(Math.max(0, variance) * 10) / 10;
        resolve({ brightness, sharpness });
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve({ brightness: 128, sharpness: 100 });
    };
    img.src = objectUrl;
  });
}

export function ImageEvidenceInput({
  label,
  onUploaded,
  onCleared,
  onFileSelected,
  onOptimizedFileReady,
  onUploadError,
  current,
}: ImageEvidenceInputProps) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<{ brightness: number; sharpness: number } | null>(null);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;
    setError(null);
    setMetrics(null);

    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    const hasValidExt = /\.(jpe?g|png|webp)$/i.test(file.name);
    const isAllowedType =
      allowedTypes.includes(file.type.toLowerCase()) ||
      (!file.type && hasValidExt);
    if (!isAllowedType) {
      setError(t('ui.evidence.invalidType'));
      e.target.value = '';
      return;
    }
    if (file.size === 0 || file.size > 8 * 1024 * 1024) {
      setError(t('ui.evidence.invalidSize'));
      e.target.value = '';
      return;
    }

    // Cancel any previous in-flight upload and guard against stale overwrites
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const seq = ++seqRef.current;

    // Immediately notify parent so stale AI results/errors reset before processing begins
    onFileSelected?.(file);

    // Show local preview INSTANTLY before resize or upload finishes
    const localPreview = URL.createObjectURL(file);
    setPreviewUrl(localPreview);

    setUploading(true);

    try {
      // Compute preliminary browser quality check in background without delaying AI analysis or upload
      const qualityPromise = analyzeImageQualityInBrowser(file);
      const optimizedFile = await optimizeImageForUpload(file);

      if (seq !== seqRef.current || controller.signal.aborted) return;

      // Kick off AI analysis immediately, concurrently with server upload
      onOptimizedFileReady?.(optimizedFile);

      const res = await uploadImageFile(optimizedFile, { signal: controller.signal });
      const qualityMetrics = await qualityPromise;
      if (seq !== seqRef.current || controller.signal.aborted) return;

      const meta: UploadedImageMeta = {
        ...res.file,
        url: res.url,
        clientBrightness: qualityMetrics.brightness,
        clientSharpness: qualityMetrics.sharpness,
      };
      setMetrics(qualityMetrics);
      onUploaded(meta);
    } catch (err) {
      if (seq !== seqRef.current || controller.signal.aborted) return;
      if (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError') {
        return;
      }
      const msg = err instanceof Error ? err.message : t('ui.evidence.uploadFailed');
      setError(msg);
      onUploadError?.(msg);
    } finally {
      if (seq === seqRef.current) {
        setUploading(false);
      }
      inputEl.value = '';
    }
  };

  const clear = () => {
    seqRef.current++;
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setUploading(false);
    setPreviewUrl(null);
    setMetrics(null);
    setError(null);
    onCleared?.();
  };

  return (
    <div className="space-y-2.5">
      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{label}</p>
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        className="hidden"
        onChange={handleFile}
      />
      <input
        ref={cameraRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        capture="environment"
        className="hidden"
        onChange={handleFile}
      />

      <div className="flex flex-wrap gap-2.5">
        <button
          type="button"
          onClick={() => cameraRef.current?.click()}
          disabled={uploading}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <Camera className="w-4 h-4" />
          {t('components.takePhoto')}
        </button>
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <Upload className="w-4 h-4" />
          {uploading ? t('common.loading') : t('components.uploadPhoto')}
        </button>
        {(previewUrl || current) && (
          <button
            type="button"
            onClick={clear}
            className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-400 hover:underline"
          >
            <X className="w-3.5 h-3.5" />
            {t('components.removePhoto')}
          </button>
        )}
      </div>

      {previewUrl && (
        <div className="w-48 h-32 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800">
          <img src={previewUrl} alt={t('ui.evidence.previewAlt')} className="w-full h-full object-cover" />
        </div>
      )}

      {metrics && (
        <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
          {t('ui.evidence.qualityCheck', {
            brightness: metrics.brightness,
            sharpness: metrics.sharpness,
          })}
        </p>
      )}
      {error && <p className="text-xs text-red-700 dark:text-red-400">{error}</p>}
    </div>
  );
}
