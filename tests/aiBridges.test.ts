import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { getLiveModelAvailability, getModelAvailability } from '../server/services/aiRegistry.ts';
import {
  analyzeEvidenceImageWithBridge,
  probeEvidenceAnalyzerHealth,
} from '../server/services/evidenceAnalyzerClient.ts';
import { normalizeServiceBaseUrl } from '../server/services/httpBridgeUtils.ts';
import {
  classifyWasteImageWithBridge,
  probeWasteClassifierHealth,
} from '../server/services/wasteClassifierClient.ts';

// Minimal valid 1x1 PNG bytes (passes magic byte MIME verification)
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

async function startTestServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: Buffer) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => handler(req, res, Buffer.concat(chunks)));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral test server');
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

describe('HTTP bridge SSRF URL normalization', () => {
  it('accepts clean http/https URLs and strips trailing slashes', () => {
    assert.equal(normalizeServiceBaseUrl('http://127.0.0.1:8001/'), 'http://127.0.0.1:8001');
    assert.equal(
      normalizeServiceBaseUrl('https://ml.urbanpulse.example/v1///'),
      'https://ml.urbanpulse.example/v1'
    );
  });

  it('rejects placeholders, non-HTTP schemes, embedded credentials, and metadata hosts', () => {
    assert.equal(normalizeServiceBaseUrl(undefined), null);
    assert.equal(normalizeServiceBaseUrl(''), null);
    assert.equal(normalizeServiceBaseUrl('MY_WASTE_URL'), null);
    assert.equal(normalizeServiceBaseUrl('YOUR_OPENCV_URL'), null);
    assert.equal(normalizeServiceBaseUrl('file:///etc/passwd'), null);
    assert.equal(normalizeServiceBaseUrl('ftp://127.0.0.1:8001'), null);
    assert.equal(normalizeServiceBaseUrl('http://user:pass@127.0.0.1:8001'), null);
    assert.equal(normalizeServiceBaseUrl('http://169.254.169.254/latest/meta-data'), null);
    assert.equal(normalizeServiceBaseUrl('http://metadata.google.internal/computeMetadata'), null);
  });
});

describe('MobileNetV3-Small waste classifier bridge', () => {
  let mode: 'ready' | 'unloaded' | 'uncertain' | 'invalid_class' | '503' = 'ready';
  let lastPredictBody = '';
  let server: { url: string; close: () => Promise<void> };

  before(async () => {
    server = await startTestServer((req, res, body) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            mode === 'unloaded'
              ? { status: 'MODEL_NOT_AVAILABLE', checkpoint_loaded: false, reason: 'Checkpoint missing' }
              : {
                  status: 'AVAILABLE',
                  checkpoint_loaded: true,
                  model_name: 'MobileNetV3-Small',
                  model_version: 'v1.0-test',
                }
          )
        );
        return;
      }

      if (req.url === '/predict' && req.method === 'POST') {
        lastPredictBody = body.toString('utf8');
        if (mode === '503') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'MODEL_NOT_AVAILABLE', explanation: 'No checkpoint loaded' }));
          return;
        }
        if (mode === 'invalid_class') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 'COMPLETED',
              predicted_category: 'OTHER', // Illegal: OTHER must never be predicted
              confidence: 0.99,
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: mode === 'uncertain' ? 'UNCERTAIN' : 'COMPLETED',
            predicted_category: 'PLASTIC',
            confidence: mode === 'uncertain' ? 0.42 : 0.91,
            top_predictions: [
              { category: 'PLASTIC', confidence: mode === 'uncertain' ? 0.42 : 0.91 },
              { category: 'PAPER', confidence: 0.06 },
            ],
            probabilities: {
              PLASTIC: mode === 'uncertain' ? 0.42 : 0.91,
              PAPER: 0.06,
              OTHER: 0.01, // Must be stripped from persisted probabilities
            },
            model_name: 'MobileNetV3-Small',
            model_version: 'v1.0-test',
            uncertainty_flag: mode === 'uncertain',
            requires_manual_review: mode === 'uncertain',
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  after(async () => {
    await server.close();
  });

  it('strictly blocks manual OTHER without calling remote service', async () => {
    const res = await classifyWasteImageWithBridge({
      buffer: TINY_PNG,
      isManualOther: true,
      baseUrl: server.url,
    });
    assert.equal(res.available, false);
    assert.equal(res.error, 'MANUAL_OTHER_EXCLUDED');
    assert.equal(res.predictedClass, null);
  });

  it('rejects non-image spoofed bytes before hitting remote service', async () => {
    const res = await classifyWasteImageWithBridge({
      buffer: Buffer.from('not a real image at all'),
      baseUrl: server.url,
    });
    assert.equal(res.available, false);
    assert.equal(res.error, 'INVALID_IMAGE_FILE');
  });

  it('reports MODEL_NOT_AVAILABLE when service URL is unset', async () => {
    const prev = process.env['WASTE_CLASSIFIER_SERVICE_URL'];
    delete process.env['WASTE_CLASSIFIER_SERVICE_URL'];
    try {
      const health = await probeWasteClassifierHealth();
      assert.equal(health.status, 'MODEL_NOT_AVAILABLE');
      const pred = await classifyWasteImageWithBridge({ buffer: TINY_PNG });
      assert.equal(pred.status, 'MODEL_NOT_AVAILABLE');
      assert.equal(pred.predictedClass, null);
    } finally {
      if (prev !== undefined) process.env['WASTE_CLASSIFIER_SERVICE_URL'] = prev;
    }
  });

  it('probes health honestly (unloaded vs checkpoint loaded)', async () => {
    mode = 'unloaded';
    const unloaded = await probeWasteClassifierHealth({ baseUrl: server.url });
    assert.equal(unloaded.status, 'MODEL_NOT_AVAILABLE');
    assert.equal(unloaded.reachable, true);

    mode = 'ready';
    const ready = await probeWasteClassifierHealth({ baseUrl: server.url });
    assert.equal(ready.status, 'AVAILABLE');
    assert.equal(ready.modelVersion, 'v1.0-test');
  });

  it('sends multipart image bytes, parses valid predictions, and strips OTHER from probabilities', async () => {
    mode = 'ready';
    const pred = await classifyWasteImageWithBridge({
      buffer: TINY_PNG,
      filename: 'bottle.png',
      baseUrl: server.url,
    });
    assert.equal(pred.available, true);
    assert.equal(pred.status, 'COMPLETED');
    assert.equal(pred.predictedClass, 'PLASTIC');
    assert.equal(pred.confidenceScore, 0.91);
    assert.equal(pred.probabilities?.['PLASTIC'], 0.91);
    assert.equal(pred.probabilities?.['OTHER'], undefined);
    assert.match(lastPredictBody, /is_manual_other/);
    assert.match(lastPredictBody, /bottle\.png/);
  });

  it('marks low-confidence outputs as UNCERTAIN requiring manual review', async () => {
    mode = 'uncertain';
    const pred = await classifyWasteImageWithBridge({ buffer: TINY_PNG, baseUrl: server.url });
    assert.equal(pred.available, true);
    assert.equal(pred.status, 'UNCERTAIN');
    assert.equal(pred.uncertaintyFlag, true);
    assert.equal(pred.requiresManualReview, true);
  });

  it('rejects illegal predicted_category=OTHER and handles 503 honestly', async () => {
    mode = 'invalid_class';
    const bad = await classifyWasteImageWithBridge({ buffer: TINY_PNG, baseUrl: server.url });
    assert.equal(bad.available, false);
    assert.equal(bad.error, 'INVALID_CLASSIFIER_RESPONSE');

    mode = '503';
    const unavailable = await classifyWasteImageWithBridge({ buffer: TINY_PNG, baseUrl: server.url });
    assert.equal(unavailable.available, false);
    assert.equal(unavailable.status, 'MODEL_NOT_AVAILABLE');
  });
});

describe('OpenCV evidence quality analyzer bridge', () => {
  let mode: 'ready' | 'unloaded' = 'ready';
  let lastAnalyzeBody = '';
  let server: { url: string; close: () => Promise<void> };

  before(async () => {
    server = await startTestServer((req, res, body) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            mode === 'unloaded'
              ? { status: 'MODEL_NOT_AVAILABLE', opencv_loaded: false }
              : {
                  status: 'AVAILABLE',
                  opencv_loaded: true,
                  model_name: 'OpenCV Evidence Quality Analyzer',
                  model_version: '4.10',
                }
          )
        );
        return;
      }

      if (req.url === '/analyze' && req.method === 'POST') {
        lastAnalyzeBody = body.toString('utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'FLAGGED',
            quality_status: 'FLAGGED',
            model_name: 'OpenCV Evidence Quality Analyzer',
            model_version: '4.10',
            blur_score: 21.5,
            brightness_score: 112.4,
            resolution: { width: 640, height: 480 },
            sha256_hash: 'abc123',
            perceptual_hash: '00ff00ff00ff00ff',
            duplicate_warning: true,
            duplicate_matches: [
              { source: 'BEFORE_IMAGE', match_type: 'PERCEPTUAL_DHASH', hamming_distance: 2 },
            ],
            flags: ['POTENTIALLY_BLURRY_IMAGE', 'NEAR_DUPLICATE_OF_BEFORE_IMAGE'],
            reasons: ['Blur score below threshold', 'Perceptual hash close to before image'],
            // Even if remote wrongly claims auto-resolve, client must force human review
            requires_human_review: false,
            can_auto_resolve: true,
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  after(async () => {
    await server.close();
  });

  it('always keeps requiresHumanReview=true and canAutoResolve=false', async () => {
    const result = await analyzeEvidenceImageWithBridge({
      afterBuffer: TINY_PNG,
      afterFilename: 'after.png',
      beforeBuffer: TINY_PNG,
      beforeFilename: 'before.png',
      beforeSha256: 'deadbeef',
      knownHashes: [{ label: 'prior.jpg', sha256: 'aaa', dhash: 'bbb' }],
      baseUrl: server.url,
    });
    assert.equal(result.available, true);
    assert.equal(result.status, 'FLAGGED');
    assert.equal(result.blurScore, 21.5);
    assert.equal(result.duplicateWarning, true);
    assert.equal(result.perceptualHash, '00ff00ff00ff00ff');
    assert.deepEqual(result.flags, ['POTENTIALLY_BLURRY_IMAGE', 'NEAR_DUPLICATE_OF_BEFORE_IMAGE']);
    assert.equal(result.requiresHumanReview, true);
    assert.equal(result.canAutoResolve, false);
    assert.match(lastAnalyzeBody, /before_sha256/);
    assert.match(lastAnalyzeBody, /known_hashes/);
    assert.match(lastAnalyzeBody, /before\.png/);
  });

  it('live registry reflects actual microservice health probes honestly', async () => {
    // Sync registry remains conservative even if URLs exist
    const sync = getModelAvailability();
    assert.equal(sync.find((m) => m.domain === 'WASTE_CLASSIFICATION')?.status, 'MODEL_NOT_AVAILABLE');
    assert.equal(sync.find((m) => m.domain === 'EVIDENCE_QUALITY')?.status, 'MODEL_NOT_AVAILABLE');

    mode = 'unloaded';
    const unloaded = await getLiveModelAvailability({
      wasteBaseUrl: 'http://127.0.0.1:1', // Unreachable port
      evidenceBaseUrl: server.url,
      timeoutMs: 500,
    });
    assert.equal(unloaded.find((m) => m.domain === 'WASTE_CLASSIFICATION')?.status, 'MODEL_NOT_AVAILABLE');
    assert.equal(unloaded.find((m) => m.domain === 'EVIDENCE_QUALITY')?.status, 'MODEL_NOT_AVAILABLE');

    mode = 'ready';
    const loaded = await getLiveModelAvailability({
      wasteBaseUrl: 'http://127.0.0.1:1',
      evidenceBaseUrl: server.url,
      timeoutMs: 500,
    });
    assert.equal(loaded.find((m) => m.domain === 'WASTE_CLASSIFICATION')?.status, 'MODEL_NOT_AVAILABLE');
    assert.equal(loaded.find((m) => m.domain === 'EVIDENCE_QUALITY')?.status, 'AVAILABLE');
    assert.equal(loaded.find((m) => m.domain === 'EVIDENCE_QUALITY')?.manualFallbackRequired, true);
  });

  it('returns honest MODEL_NOT_AVAILABLE when OpenCV URL is unset', async () => {
    const prev = process.env['EVIDENCE_CHECKER_SERVICE_URL'];
    delete process.env['EVIDENCE_CHECKER_SERVICE_URL'];
    try {
      const h = await probeEvidenceAnalyzerHealth();
      assert.equal(h.status, 'MODEL_NOT_AVAILABLE');
      const r = await analyzeEvidenceImageWithBridge({ afterBuffer: TINY_PNG });
      assert.equal(r.available, false);
      assert.equal(r.status, 'MODEL_NOT_AVAILABLE');
      assert.equal(r.requiresHumanReview, true);
      assert.equal(r.canAutoResolve, false);
    } finally {
      if (prev !== undefined) process.env['EVIDENCE_CHECKER_SERVICE_URL'] = prev;
    }
  });
});
