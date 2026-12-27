/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Dedicated Web Worker running js-aruco2 AR.Detector off the main UI thread.
 * Loads unmodified vendored cv.js and aruco.js copied from node_modules/js-aruco2.
 *
 * Dictionary definitions (ARUCO_MIP_36h12, ARUCO_4X4_250) are registered at init
 * directly from src/ar/dictionaryData.ts so there is a single source of truth.
 */

/* global importScripts, AR */

var workerReady = false;
var detectorCache = {};
var mirrorBuffer = null;
var mirrorBufferByteLength = 0;

try {
  importScripts('./cv.js', './aruco.js');
  workerReady = typeof AR !== 'undefined' && typeof AR.Detector === 'function';
} catch (err) {
  self.postMessage({
    type: 'fatal',
    error: 'Failed to load js-aruco2 in worker: ' + (err && err.message ? err.message : String(err)),
  });
}

function getOrCreateDetector(dictionaryName, maxHammingDistance) {
  var cacheKey = dictionaryName + ':' + String(maxHammingDistance);
  if (!detectorCache[cacheKey]) {
    detectorCache[cacheKey] = new AR.Detector({
      dictionaryName: dictionaryName,
      maxHammingDistance: maxHammingDistance,
    });
  }
  return detectorCache[cacheKey];
}

function ensureMirrorBuffer(byteLength) {
  if (!mirrorBuffer || mirrorBufferByteLength < byteLength) {
    mirrorBuffer = new Uint8ClampedArray(byteLength);
    mirrorBufferByteLength = byteLength;
  }
  return mirrorBuffer.subarray(0, byteLength);
}

function flipRgbaHorizontally(src, dst, width, height) {
  var rowBytes = width * 4;
  for (var y = 0; y < height; y++) {
    var rowOffset = y * rowBytes;
    for (var x = 0; x < width; x++) {
      var srcIdx = rowOffset + x * 4;
      var dstIdx = rowOffset + (width - 1 - x) * 4;
      dst[dstIdx] = src[srcIdx];
      dst[dstIdx + 1] = src[srcIdx + 1];
      dst[dstIdx + 2] = src[srcIdx + 2];
      dst[dstIdx + 3] = src[srcIdx + 3];
    }
  }
}

function serializeMarkers(rawMarkers, mirrored, width) {
  var out = new Array(rawMarkers.length);
  for (var i = 0; i < rawMarkers.length; i++) {
    var m = rawMarkers[i];
    var corners = new Array(4);
    for (var c = 0; c < 4; c++) {
      var pt = m.corners[c];
      corners[c] = {
        x: mirrored ? width - 1 - pt.x : pt.x,
        y: pt.y,
      };
    }
    out[i] = {
      id: m.id,
      hammingDistance: typeof m.hammingDistance === 'number' ? m.hammingDistance : 0,
      corners: corners,
      mirrored: mirrored,
    };
  }
  return out;
}

function countMatchedExpected(rawMarkers, expectedSet) {
  var seen = {};
  var count = 0;
  for (var i = 0; i < rawMarkers.length; i++) {
    var id = rawMarkers[i].id;
    if (expectedSet[id] && !seen[id]) {
      seen[id] = true;
      count++;
    }
  }
  return count;
}

self.onmessage = function (event) {
  var msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'init') {
    if (!workerReady) {
      self.postMessage({
        type: 'error',
        error: 'ArUco detector worker failed to initialize js-aruco2.',
      });
      return;
    }

    try {
      var dictionaries = msg.dictionaries || {};
      var keys = Object.keys(dictionaries);
      for (var i = 0; i < keys.length; i++) {
        var dictId = keys[i];
        var def = dictionaries[dictId];
        AR.DICTIONARIES[dictId] = {
          nBits: def.nBits,
          tau: def.tau,
          codeList: def.hexCodes,
        };
      }
      detectorCache = {};
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({
        type: 'error',
        error: 'Failed to register ArUco dictionaries: ' + (err && err.message ? err.message : String(err)),
      });
    }
    return;
  }

  if (msg.type === 'detect') {
    var requestId = msg.requestId;
    if (!workerReady) {
      self.postMessage({
        type: 'result',
        requestId: requestId,
        error: 'Detector not ready',
        markers: [],
        usedMirrorPass: false,
        processingMs: 0,
      });
      return;
    }

    var start = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    try {
      var width = msg.width;
      var height = msg.height;
      var dictionaryId = msg.dictionaryId;
      var maxHammingDistance = msg.maxHammingDistance;
      var expectedIds = msg.expectedIds || [];
      var enableMirrorFallback = msg.enableMirrorFallback !== false;

      var srcData = new Uint8ClampedArray(msg.buffer);
      var detector = getOrCreateDetector(dictionaryId, maxHammingDistance);

      var expectedSet = {};
      for (var e = 0; e < expectedIds.length; e++) {
        expectedSet[expectedIds[e]] = true;
      }

      var normalRaw = detector.detect({ width: width, height: height, data: srcData });
      var normalMarkers = serializeMarkers(normalRaw, false, width);
      var normalMatched = countMatchedExpected(normalRaw, expectedSet);

      var combinedMarkers = normalMarkers;
      var usedMirrorPass = false;

      // Only run the mirrored fallback pass when fewer than 4 expected board markers
      // are visible in the normal orientation. This keeps steady-state overhead low
      // while supporting horizontally flipped overhead webcam feeds automatically.
      if (enableMirrorFallback && normalMatched < 4) {
        var dstMirror = ensureMirrorBuffer(srcData.byteLength);
        flipRgbaHorizontally(srcData, dstMirror, width, height);
        var mirrorRaw = detector.detect({ width: width, height: height, data: dstMirror });
        usedMirrorPass = true;
        var mirrorMatched = countMatchedExpected(mirrorRaw, expectedSet);

        if (mirrorRaw.length > 0 && mirrorMatched > 0) {
          var mirrorMarkers = serializeMarkers(mirrorRaw, true, width);
          if (normalMatched === 0) {
            combinedMarkers = mirrorMarkers;
          } else {
            // Merge so mixed normal + mirrored detections are surfaced and flagged as ambiguous
            combinedMarkers = normalMarkers.concat(mirrorMarkers);
          }
        }
      }

      var end = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
      self.postMessage({
        type: 'result',
        requestId: requestId,
        width: width,
        height: height,
        markers: combinedMarkers,
        usedMirrorPass: usedMirrorPass,
        processingMs: end - start,
      });
    } catch (err) {
      var errEnd = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
      self.postMessage({
        type: 'result',
        requestId: requestId,
        error: err && err.message ? err.message : String(err),
        markers: [],
        usedMirrorPass: false,
        processingMs: errEnd - start,
      });
    }
  }
};
