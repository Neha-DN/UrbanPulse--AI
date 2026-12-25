import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  CivicVisionError,
  extractJsonObject,
  mapGeminiError,
} from '../server/services/civicImageAnalyzer.ts';
import {
  analyzeEvidenceWithGemini,
  clearEvidenceGeminiCacheForTests,
  EVIDENCE_GEMINI_MODEL,
} from '../server/services/evidenceGeminiAnalyzer.ts';
import { en } from '../src/i18n/locales/en.ts';
import { hi } from '../src/i18n/locales/hi.ts';
import { kn } from '../src/i18n/locales/kn.ts';
import { ml } from '../src/i18n/locales/ml.ts';
import { ta } from '../src/i18n/locales/ta.ts';
import { te } from '../src/i18n/locales/te.ts';

// Minimal valid JPEG magic bytes header
const FAKE_JPEG_A = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
]);
// Minimal valid PNG magic bytes header
const FAKE_PNG_B = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function validModelOutput(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    visible_content: 'Roadside corner cleared of previously dumped garbage bags with swept pavement.',
    is_relevant_to_complaint: true,
    relevance_status: 'RELEVANT',
    work_evidence_status: 'VISIBLE_PROGRESS',
    before_after_comparison: 'Same street corner; garbage pile visible in image 1 is cleared in image 2.',
    image_issues: [],
    evidence_quality: 'GOOD',
    confidence: 0.91,
    explanation: 'Clear visual progress matching the reported garbage complaint. Submit for human admin review.',
    recommended_admin_action: 'APPROVE_CANDIDATE',
    ...overrides,
  });
}

afterEach(() => {
  clearEvidenceGeminiCacheForTests();
});

describe('extractJsonObject', () => {
  it('returns plain JSON unchanged', () => {
    const raw = '{"ok":true,"n":1}';
    assert.deepEqual(JSON.parse(extractJsonObject(raw)), { ok: true, n: 1 });
  });

  it('strips markdown json fences and surrounding prose', () => {
    const raw = 'Here is the analysis:\n```json\n{"status":"ok","items":[]}\n```\nDone.';
    assert.deepEqual(JSON.parse(extractJsonObject(raw)), { status: 'ok', items: [] });
  });
});

describe('mapGeminiError', () => {
  it('maps 401/403 to GEMINI_API_KEY_INVALID and redacts keys', () => {
    const err = mapGeminiError({ status: 403, message: 'Bad key AIzaSyFAKE1234567890' });
    assert.equal(err.code, 'GEMINI_API_KEY_INVALID');
    assert.equal(err.httpStatus, 503);
    assert.equal(err.message.includes('AIzaSyFAKE'), false);
  });

  it('maps 404 to AI_MODEL_NOT_FOUND', () => {
    const err = mapGeminiError({ status: 404, message: 'model not found' });
    assert.equal(err.code, 'AI_MODEL_NOT_FOUND');
    assert.equal(err.httpStatus, 502);
  });

  it('maps 429 to AI_QUOTA_EXCEEDED', () => {
    const err = mapGeminiError({ status: 429, message: 'quota exhausted' });
    assert.equal(err.code, 'AI_QUOTA_EXCEEDED');
    assert.equal(err.httpStatus, 429);
  });

  it('maps timeout errors to AI_TIMEOUT', () => {
    const err = mapGeminiError(new Error('Gemini request timed out after 45000ms'));
    assert.equal(err.code, 'AI_TIMEOUT');
    assert.equal(err.httpStatus, 504);
  });
});

describe('analyzeEvidenceWithGemini', () => {
  it('rejects empty, invalid-format, and oversized images', async () => {
    await assert.rejects(
      () =>
        analyzeEvidenceWithGemini({
          afterBuffer: Buffer.alloc(0),
          complaintId: 1,
          trackingCode: 'UP-1',
          category: 'GARBAGE',
          title: 'Trash',
          description: 'Trash pile',
          client: { interactions: { create: async () => ({ output_text: validModelOutput() }) } },
        }),
      (err: unknown) => err instanceof CivicVisionError && err.code === 'IMAGE_REQUIRED'
    );

    await assert.rejects(
      () =>
        analyzeEvidenceWithGemini({
          afterBuffer: Buffer.from('not-an-image'),
          complaintId: 1,
          trackingCode: 'UP-1',
          category: 'GARBAGE',
          title: 'Trash',
          description: 'Trash pile',
          client: { interactions: { create: async () => ({ output_text: validModelOutput() }) } },
        }),
      (err: unknown) => err instanceof CivicVisionError && err.code === 'INVALID_IMAGE_FILE'
    );

    await assert.rejects(
      () =>
        analyzeEvidenceWithGemini({
          afterBuffer: Buffer.concat([FAKE_JPEG_A, Buffer.alloc(8 * 1024 * 1024 + 10)]),
          complaintId: 1,
          trackingCode: 'UP-1',
          category: 'GARBAGE',
          title: 'Trash',
          description: 'Trash pile',
          client: { interactions: { create: async () => ({ output_text: validModelOutput() }) } },
        }),
      (err: unknown) => err instanceof CivicVisionError && err.code === 'FILE_TOO_LARGE'
    );
  });

  it('fails honestly with MODEL_NOT_AVAILABLE when no API key is configured', async () => {
    const prevKey = process.env['GEMINI_API_KEY'];
    const prevAlt = process.env['GeminiAPIKey'];
    delete process.env['GEMINI_API_KEY'];
    delete process.env['GeminiAPIKey'];
    try {
      await assert.rejects(
        () =>
          analyzeEvidenceWithGemini({
            afterBuffer: FAKE_JPEG_A,
            complaintId: 12,
            trackingCode: 'UP-12',
            category: 'GARBAGE',
            title: 'Garbage overflow',
            description: 'Corner dump near school',
          }),
        (err: unknown) => err instanceof CivicVisionError && err.code === 'MODEL_NOT_AVAILABLE'
      );
    } finally {
      if (prevKey !== undefined) process.env['GEMINI_API_KEY'] = prevKey;
      if (prevAlt !== undefined) process.env['GeminiAPIKey'] = prevAlt;
    }
  });

  it('sends both BEFORE and AFTER images plus complaint context and parses fenced JSON', async () => {
    let capturedParams: Record<string, unknown> | null = null;
    const result = await analyzeEvidenceWithGemini({
      afterBuffer: FAKE_JPEG_A,
      beforeBuffer: FAKE_PNG_B,
      complaintId: 42,
      trackingCode: 'UP-2026-0042',
      category: 'GARBAGE',
      title: 'Overflowing waste bin',
      description: 'Garbage spilling onto sidewalk',
      workerNotes: 'Cleared waste and swept sidewalk',
      language: 'kn',
      client: {
        interactions: {
          create: async (params) => {
            capturedParams = params;
            return { output_text: `\`\`\`json\n${validModelOutput()}\n\`\`\`` };
          },
        },
      },
    });

    assert.ok(capturedParams);
    assert.equal(capturedParams['model'], EVIDENCE_GEMINI_MODEL);
    assert.equal(capturedParams['store'], false);
    const inputBlocks = capturedParams['input'] as Array<Record<string, unknown>>;
    assert.equal(inputBlocks.length, 5); // label1 + before image + label2 + after image + prompt
    assert.equal(inputBlocks[1]['mime_type'], 'image/png');
    assert.equal(inputBlocks[3]['mime_type'], 'image/jpeg');
    const promptText = String(inputBlocks[4]['text']);
    assert.match(promptText, /UP-2026-0042/);
    assert.match(promptText, /Cleared waste and swept sidewalk/);
    assert.match(promptText, /Kannada/);

    assert.equal(result.comparedWithBefore, true);
    assert.equal(result.status, 'COMPLETED');
    assert.equal(result.requires_human_review, true);
    assert.equal(result.can_auto_resolve, false);
    assert.equal(result.recommended_admin_action, 'APPROVE_CANDIDATE');
    assert.equal(result.language, 'kn');
    assert.ok(result.before_after_comparison);
  });

  it('enforces human-review safety invariant when image is unrelated or uncertain', async () => {
    const unrelated = await analyzeEvidenceWithGemini({
      afterBuffer: FAKE_JPEG_A,
      complaintId: 7,
      trackingCode: 'UP-7',
      category: 'POTHOLE_ROAD_DAMAGE',
      title: 'Deep pothole',
      description: 'Dangerous pothole on MG Road',
      client: {
        interactions: {
          create: async () => ({
            output_text: validModelOutput({
              is_relevant_to_complaint: false,
              relevance_status: 'POTENTIALLY_UNRELATED',
              work_evidence_status: 'NO_VISIBLE_CHANGE',
              recommended_admin_action: 'APPROVE_CANDIDATE',
              image_issues: ['POTENTIALLY_UNRELATED'],
            }),
          }),
        },
      },
    });

    assert.equal(unrelated.status, 'UNCERTAIN');
    assert.equal(unrelated.recommended_admin_action, 'REJECT_AND_REWORK');
    assert.equal(unrelated.requires_human_review, true);
    assert.equal(unrelated.can_auto_resolve, false);
  });

  it('fails cleanly on empty response, invalid JSON, and schema mismatch', async () => {
    await assert.rejects(
      () =>
        analyzeEvidenceWithGemini({
          afterBuffer: FAKE_JPEG_A,
          complaintId: 1,
          trackingCode: 'UP-1',
          category: 'GARBAGE',
          title: 'Trash',
          description: 'Trash pile',
          client: { interactions: { create: async () => ({ output_text: '   ' }) } },
        }),
      (err: unknown) => err instanceof CivicVisionError && err.code === 'AI_EMPTY_RESPONSE'
    );

    await assert.rejects(
      () =>
        analyzeEvidenceWithGemini({
          afterBuffer: FAKE_JPEG_A,
          complaintId: 1,
          trackingCode: 'UP-1',
          category: 'GARBAGE',
          title: 'Trash',
          description: 'Trash pile',
          client: { interactions: { create: async () => ({ output_text: 'not json' }) } },
        }),
      (err: unknown) => err instanceof CivicVisionError && err.code === 'AI_INVALID_JSON'
    );

    await assert.rejects(
      () =>
        analyzeEvidenceWithGemini({
          afterBuffer: FAKE_JPEG_A,
          complaintId: 1,
          trackingCode: 'UP-1',
          category: 'GARBAGE',
          title: 'Trash',
          description: 'Trash pile',
          client: { interactions: { create: async () => ({ output_text: '{"confidence": 5}' }) } },
        }),
      (err: unknown) => err instanceof CivicVisionError && err.code === 'AI_SCHEMA_VALIDATION_FAILED'
    );
  });
});

describe('evidence analysis 6-locale parity', () => {
  const locales = { en, kn, hi, te, ta, ml };
  const requiredEvidenceKeys = [
    'retryAnalysis',
    'analyzingEvidence',
    'evidenceAnalysisTitle',
    'visibleContentLabel',
    'relevanceLabel',
    'workEvidenceLabel',
    'beforeAfterLabel',
    'noBeforeImageNote',
    'imageIssuesLabel',
    'evidenceQualityLabel',
    'recommendedActionLabel',
    'humanReviewMandatoryNotice',
    'savedToDbNotice',
    'adminAiRecordsTitle',
  ] as const;

  const requiredErrorCodes = [
    'AI_MODEL_NOT_FOUND',
    'AI_TIMEOUT',
    'AI_EMPTY_RESPONSE',
    'AI_INVALID_JSON',
    'AI_SCHEMA_VALIDATION_FAILED',
    'AI_QUOTA_EXCEEDED',
    'GEMINI_API_KEY_INVALID',
    'FILE_TOO_LARGE',
  ] as const;

  it('defines all new evidence keys and error codes in all 6 languages', () => {
    for (const [code, bundle] of Object.entries(locales)) {
      const ev = bundle.ui.evidence as Record<string, unknown>;
      for (const k of requiredEvidenceKeys) {
        assert.equal(typeof ev[k], 'string', `${code}.ui.evidence.${k} missing`);
        assert.ok(String(ev[k]).length > 0, `${code}.ui.evidence.${k} empty`);
      }
      const errs = bundle.apiErrors as Record<string, unknown>;
      for (const e of requiredErrorCodes) {
        assert.equal(typeof errs[e], 'string', `${code}.apiErrors.${e} missing`);
        assert.ok(String(errs[e]).length > 0, `${code}.apiErrors.${e} empty`);
      }
    }
  });
});
