/**
 * ============================================================================
 * js/omr-engine.js
 * เอนจินประมวลผลภาพ OMR (Live Camera + 4-Corner Fiducial Tracking + Auto-Scan
 * + Batch Photo Upload + Adaptive Threshold + Perspective Transform + Bubble Grading)
 * รองรับทั้ง OpenCV.js (เมื่อโหลดพร้อม) และ Pure Canvas Computer Vision (ทำงานทันที)
 * ============================================================================
 */

(function (global) {
  'use strict';

  const WARP_W = 1000;
  const WARP_H = 1414; // อัตราส่วนมาตรฐาน A4 / A5 (1 : sqrt(2))

  let mediaStream = null;
  let trackingRafId = null;
  let stableFrames = 0;
  let lastCorners = null;
  let isAutoScanning = false;
  let cvReady = false;

  // ตรวจสอบสถานะ OpenCV.js แบบอัตโนมัติ
  function checkOpenCVReady() {
    if (typeof global.cv !== 'undefined' && global.cv && typeof global.cv.Mat === 'function') {
      cvReady = true;
      return true;
    }
    return false;
  }

  // เสียง Beep แจ้งเตือนเมื่อสแกนสำเร็จ (Web Audio API)
  function playBeep(freq = 880, durationMs = 110) {
    try {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.16, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + durationMs / 1000);
    } catch (_) {
      // ไม่ต้องแจ้ง error หากเบราว์เซอร์ปิดเสียง
    }
  }

  /**
   * 1. แปลงภาพ RGBA เป็น Grayscale (Luminance) + วัดความสว่างเฉลี่ยเพื่อเตือนกรณีแสงมืดเกินไป
   */
  function rgbaToGrayscale(rgba, width, height) {
    const len = width * height;
    const gray = new Uint8Array(len);
    let sum = 0;
    for (let i = 0, p = 0; i < len; i++, p += 4) {
      const g = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
      gray[i] = g;
      sum += g;
    }
    return { gray, meanBrightness: sum / len };
  }

  /**
   * 2. Box/Gaussian Blur 3x3 อย่างรวดเร็วเพื่อลด Noise ก่อนทำ Adaptive Threshold
   */
  function blur3x3(gray, w, h) {
    const out = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        const val =
          gray[i - w - 1] + 2 * gray[i - w] + gray[i - w + 1] +
          2 * gray[i - 1] + 4 * gray[i] + 2 * gray[i + 1] +
          gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
        out[i] = val >> 4;
      }
    }
    return out;
  }

  /**
   * 3. Bradley-Roth Integral Image Adaptive Thresholding
   * คืนค่า Uint8Array (1 = พิกเซลสีดำ/หมึก/ดินสอ, 0 = พื้นหลังสีขาว)
   * แก้ปัญหาแสงเงาไม่สม่ำเสมอเวลาถ่ายภาพในห้องเรียน
   */
  function adaptiveThreshold(gray, w, h, blockRadius = 14, offsetC = 12) {
    const integral = new Int32Array((w + 1) * (h + 1));
    const stride = w + 1;
    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      const gRow = y * w;
      const iRow = (y + 1) * stride;
      const pRow = y * stride;
      for (let x = 0; x < w; x++) {
        rowSum += gray[gRow + x];
        integral[iRow + x + 1] = integral[pRow + x + 1] + rowSum;
      }
    }

    const bin = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - blockRadius);
      const y2 = Math.min(h - 1, y + blockRadius);
      const gRow = y * w;
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - blockRadius);
        const x2 = Math.min(w - 1, x + blockRadius);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * stride + (x2 + 1)] -
          integral[y1 * stride + (x2 + 1)] -
          integral[(y2 + 1) * stride + x1] +
          integral[y1 * stride + x1];
        const mean = sum / area;
        bin[gRow + x] = gray[gRow + x] < (mean - offsetC) ? 1 : 0;
      }
    }
    return bin;
  }

  /**
   * 4. ค้นหา Corner Fiducial Markers 4 มุม (Quiet-Zone Verified Connected Component Detector)
   * ค้นหากลุ่มพิกเซลสีดำทรงสี่เหลี่ยมจัตุรัสในแต่ละมุมของภาพ พร้อมตรวจว่าล้อมรอบด้วยขอบสีขาว (Quiet Zone)
   */
  function detectFourCornerMarkers(bin, w, h) {
    const visited = new Uint8Array(w * h);
    const minSide = Math.max(6, Math.round(Math.min(w, h) * 0.018));
    const maxSide = Math.round(Math.min(w, h) * 0.14);
    const minArea = minSide * minSide * 0.55;
    const maxArea = maxSide * maxSide * 1.15;

    const searchRegions = [
      { key: 'tl', x0: 0, y0: 0, x1: Math.floor(w * 0.44), y1: Math.floor(h * 0.40), targetX: 0, targetY: 0 },
      { key: 'tr', x0: Math.floor(w * 0.56), y0: 0, x1: w - 1, y1: Math.floor(h * 0.40), targetX: w, targetY: 0 },
      { key: 'bl', x0: 0, y0: Math.floor(h * 0.60), x1: Math.floor(w * 0.44), y1: h - 1, targetX: 0, targetY: h },
      { key: 'br', x0: Math.floor(w * 0.56), y0: Math.floor(h * 0.60), x1: w - 1, y1: h - 1, targetX: w, targetY: h }
    ];

    const queue = new Int32Array(w * h);
    const found = {};

    for (const reg of searchRegions) {
      let best = null;
      let bestScore = -1e9;

      for (let y = reg.y0; y <= reg.y1; y += 2) {
        const rowOffset = y * w;
        for (let x = reg.x0; x <= reg.x1; x += 2) {
          const idx = rowOffset + x;
          if (bin[idx] !== 1 || visited[idx]) continue;

          // BFS Connected Component
          let qHead = 0, qTail = 0;
          queue[qTail++] = idx;
          visited[idx] = 1;

          let minX = x, maxX = x, minY = y, maxY = y;
          let count = 0, sumX = 0, sumY = 0;

          while (qHead < qTail) {
            const curr = queue[qHead++];
            const cy = Math.floor(curr / w);
            const cx = curr - cy * w;
            count++;
            sumX += cx;
            sumY += cy;
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy;
            if (cy > maxY) maxY = cy;

            if (count > maxArea * 1.6) continue;

            // 4-neighbors
            if (cx > 0 && bin[curr - 1] === 1 && !visited[curr - 1]) {
              visited[curr - 1] = 1; queue[qTail++] = curr - 1;
            }
            if (cx < w - 1 && bin[curr + 1] === 1 && !visited[curr + 1]) {
              visited[curr + 1] = 1; queue[qTail++] = curr + 1;
            }
            if (cy > 0 && bin[curr - w] === 1 && !visited[curr - w]) {
              visited[curr - w] = 1; queue[qTail++] = curr - w;
            }
            if (cy < h - 1 && bin[curr + w] === 1 && !visited[curr + w]) {
              visited[curr + w] = 1; queue[qTail++] = curr + w;
            }
          }

          const bw = maxX - minX + 1;
          const bh = maxY - minY + 1;
          if (bw < minSide || bh < minSide || bw > maxSide || bh > maxSide) continue;
          if (count < minArea || count > maxArea) continue;

          const aspect = bw / bh;
          if (aspect < 0.62 || aspect > 1.6) continue;

          const fillRatio = count / (bw * bh);
          if (fillRatio < 0.58) continue;

          // ตรวจสอบ Quiet Zone สีขาวล้อมรอบสี่เหลี่ยมสีดำ
          const ringPad = Math.max(2, Math.round(Math.min(bw, bh) * 0.22));
          const rx0 = Math.max(0, minX - ringPad);
          const ry0 = Math.max(0, minY - ringPad);
          const rx1 = Math.min(w - 1, maxX + ringPad);
          const ry1 = Math.min(h - 1, maxY + ringPad);
          let ringTotal = 0, ringWhite = 0;
          for (let ry = ry0; ry <= ry1; ry++) {
            for (let rx = rx0; rx <= rx1; rx++) {
              if (rx >= minX && rx <= maxX && ry >= minY && ry <= maxY) continue;
              ringTotal++;
              if (bin[ry * w + rx] === 0) ringWhite++;
            }
          }
          const quietRatio = ringTotal > 0 ? ringWhite / ringTotal : 0;
          if (quietRatio < 0.55) continue;

          const cx = sumX / count;
          const cy = sumY / count;
          const distToCorner = Math.hypot(cx - reg.targetX, cy - reg.targetY) / Math.hypot(w, h);
          const squareness = 1 - Math.abs(1 - aspect);
          const score = fillRatio * 2.2 + quietRatio * 1.8 + squareness * 1.2 - distToCorner * 1.4;

          if (score > bestScore) {
            bestScore = score;
            best = { x: Math.round(cx), y: Math.round(cy), w: bw, h: bh, score };
          }
        }
      }

      if (best) found[reg.key] = best;
    }

    const keys = ['tl', 'tr', 'bl', 'br'];
    const foundCount = keys.filter((k) => Boolean(found[k])).length;

    // ตรวจสอบความสมเหตุสมผลทางเรขาคณิตเมื่อพบครบ 4 มุม
    let geometryValid = false;
    if (foundCount === 4) {
      const topW = Math.hypot(found.tr.x - found.tl.x, found.tr.y - found.tl.y);
      const botW = Math.hypot(found.br.x - found.bl.x, found.br.y - found.bl.y);
      const leftH = Math.hypot(found.bl.x - found.tl.x, found.bl.y - found.tl.y);
      const rightH = Math.hypot(found.br.x - found.tr.x, found.br.y - found.tr.y);
      const wRatio = Math.min(topW, botW) / Math.max(topW, botW, 1);
      const hRatio = Math.min(leftH, rightH) / Math.max(leftH, rightH, 1);
      if (topW > w * 0.35 && leftH > h * 0.35 && wRatio > 0.65 && hRatio > 0.65) {
        geometryValid = true;
      }
    }

    const corners = [
      found.tl || null,
      found.tr || null,
      found.bl || null,
      found.br || null
    ];

    return {
      corners,
      foundMap: found,
      foundCount,
      allFound: foundCount === 4 && geometryValid
    };
  }

  /**
   * 5. คำนวณ Homography Matrix 3x3 (8-DOF Perspective Transform)
   * แปลงพิกัดจากภาพปลายทาง (dst: สี่เหลี่ยมผืนผ้าตรง) -> ภาพต้นฉบับ (src: กระดาษที่ถ่ายเอียง)
   */
  function computeHomography(dstPts, srcPts) {
    // แก้ระบบสมการเชิงเส้น A * h = b ด้วย Gaussian Elimination
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const x = dstPts[i].x, y = dstPts[i].y;
      const u = srcPts[i].x, v = srcPts[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
      b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
      b.push(v);
    }

    const n = 8;
    for (let i = 0; i < n; i++) {
      let maxRow = i;
      for (let k = i + 1; k < n; k++) {
        if (Math.abs(A[k][i]) > Math.abs(A[maxRow][i])) maxRow = k;
      }
      [A[i], A[maxRow]] = [A[maxRow], A[i]];
      [b[i], b[maxRow]] = [b[maxRow], b[i]];

      const pivot = A[i][i] || 1e-12;
      for (let j = i; j < n; j++) A[i][j] /= pivot;
      b[i] /= pivot;

      for (let k = 0; k < n; k++) {
        if (k === i) continue;
        const factor = A[k][i];
        for (let j = i; j < n; j++) A[k][j] -= factor * A[i][j];
        b[k] -= factor * b[i];
      }
    }
    return [b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1];
  }

  /**
   * 6. ดัดภาพกระดาษคำตอบให้ตรง (Warp Perspective) ขนาด 1000 x 1414 px
   * ใช้ OpenCV.js หากโหลดพร้อมแล้ว มิฉะนั้นใช้ Pure JS Bilinear Homography Warp
   */
  function warpPerspectiveToCanvas(srcCanvas, corners, outW = WARP_W, outH = WARP_H) {
    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;

    // เส้นทางที่ 1: OpenCV.js (cv.getPerspectiveTransform + cv.warpPerspective)
    if (checkOpenCVReady()) {
      try {
        const srcMat = global.cv.imread(srcCanvas);
        const dstMat = new global.cv.Mat();
        const srcTri = global.cv.matFromArray(4, 1, global.cv.CV_32FC2, [
          corners[0].x, corners[0].y,
          corners[1].x, corners[1].y,
          corners[2].x, corners[2].y,
          corners[3].x, corners[3].y
        ]);
        const dstTri = global.cv.matFromArray(4, 1, global.cv.CV_32FC2, [
          0, 0,
          outW, 0,
          0, outH,
          outW, outH
        ]);
        const M = global.cv.getPerspectiveTransform(srcTri, dstTri);
        global.cv.warpPerspective(
          srcMat,
          dstMat,
          M,
          new global.cv.Size(outW, outH),
          global.cv.INTER_LINEAR,
          global.cv.BORDER_CONSTANT,
          new global.cv.Scalar(255, 255, 255, 255)
        );
        global.cv.imshow(outCanvas, dstMat);
        srcMat.delete();
        dstMat.delete();
        srcTri.delete();
        dstTri.delete();
        M.delete();
        return { canvas: outCanvas, engine: 'OpenCV.js' };
      } catch (err) {
        console.warn('OpenCV.js warp fallback:', err);
      }
    }

    // เส้นทางที่ 2: Pure JS Bilinear Homography Warp (ทำงานได้ทันที 100%)
    const sCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    const sw = srcCanvas.width;
    const sh = srcCanvas.height;
    const sData = sCtx.getImageData(0, 0, sw, sh).data;

    const dCtx = outCanvas.getContext('2d');
    const dImg = dCtx.createImageData(outW, outH);
    const dData = dImg.data;

    const dstPts = [
      { x: 0, y: 0 },
      { x: outW - 1, y: 0 },
      { x: 0, y: outH - 1 },
      { x: outW - 1, y: outH - 1 }
    ];
    const H = computeHomography(dstPts, corners);

    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        const denom = H[6] * x + H[7] * y + H[8];
        const sx = (H[0] * x + H[1] * y + H[2]) / denom;
        const sy = (H[3] * x + H[4] * y + H[5]) / denom;

        const ix = Math.floor(sx);
        const iy = Math.floor(sy);
        const dstIdx = (y * outW + x) * 4;

        if (ix >= 0 && ix < sw - 1 && iy >= 0 && iy < sh - 1) {
          const fx = sx - ix;
          const fy = sy - iy;
          const p00 = (iy * sw + ix) * 4;
          const p10 = p00 + 4;
          const p01 = p00 + sw * 4;
          const p11 = p01 + 4;

          for (let c = 0; c < 3; c++) {
            const top = sData[p00 + c] * (1 - fx) + sData[p10 + c] * fx;
            const bot = sData[p01 + c] * (1 - fx) + sData[p11 + c] * fx;
            dData[dstIdx + c] = top * (1 - fy) + bot * fy;
          }
          dData[dstIdx + 3] = 255;
        } else {
          dData[dstIdx] = 255;
          dData[dstIdx + 1] = 255;
          dData[dstIdx + 2] = 255;
          dData[dstIdx + 3] = 255;
        }
      }
    }

    dCtx.putImageData(dImg, 0, 0);
    return { canvas: outCanvas, engine: 'Canvas CV' };
  }

  /**
   * 7. วัดความเข้มของพิกเซลสีดำภายในวงกลม (Fill Ratio 0..1)
   * เจาะเฉพาะพื้นที่ด้านในวงกลม (รัศมี 72% เพื่อไม่ให้เส้นขอบวงกลมรบกวนผล)
   */
  function measureBubbleFill(bin, w, h, cx, cy, rx, ry) {
    const innerRx = Math.max(2, rx * 0.72);
    const innerRy = Math.max(2, ry * 0.72);
    const x0 = Math.max(0, Math.floor(cx - innerRx));
    const x1 = Math.min(w - 1, Math.ceil(cx + innerRx));
    const y0 = Math.max(0, Math.floor(cy - innerRy));
    const y1 = Math.min(h - 1, Math.ceil(cy + innerRy));

    let total = 0;
    let dark = 0;
    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) / innerRy;
      const dy2 = dy * dy;
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / innerRx;
        if (dx * dx + dy2 <= 1.0) {
          total++;
          if (bin[row + x] === 1) dark++;
        }
      }
    }
    return total > 0 ? dark / total : 0;
  }

  /**
   * 8. ประมวลผลและตรวจข้อสอบจากภาพ (HTMLImageElement / HTMLCanvasElement / HTMLVideoElement)
   */
  function gradeImageSource(sourceEl, exam, options = {}) {
    const fillThreshold = typeof options.fillThreshold === 'number' ? options.fillThreshold : 0.36;
    const adaptiveOffset = typeof options.adaptiveOffset === 'number' ? options.adaptiveOffset : 12;
    const paperSize = options.paperSize || 'A4';
    const idDigits = options.idDigits || exam.idDigits || 5;

    // วาดภาพต้นฉบับลง Canvas (ย่อขนาดด้านยาวไม่เกิน 1400px เพื่อความเร็ว)
    const srcW = sourceEl.videoWidth || sourceEl.naturalWidth || sourceEl.width;
    const srcH = sourceEl.videoHeight || sourceEl.naturalHeight || sourceEl.height;
    if (!srcW || !srcH) {
      throw new Error('ไม่พบข้อมูลภาพจากกล้องหรือไฟล์ที่เลือก');
    }

    const maxDim = 1400;
    const ratio = Math.min(1, maxDim / Math.max(srcW, srcH));
    const workCanvas = document.createElement('canvas');
    workCanvas.width = Math.round(srcW * ratio);
    workCanvas.height = Math.round(srcH * ratio);
    const wCtx = workCanvas.getContext('2d', { willReadFrequently: true });
    wCtx.drawImage(sourceEl, 0, 0, workCanvas.width, workCanvas.height);

    // ย่อลงอีกระดับ (ความกว้าง ~480px) สำหรับหา Corner Markers ให้เร็วและแม่น
    const detScale = Math.min(1, 480 / workCanvas.width);
    const detCanvas = document.createElement('canvas');
    detCanvas.width = Math.round(workCanvas.width * detScale);
    detCanvas.height = Math.round(workCanvas.height * detScale);
    const dCtx = detCanvas.getContext('2d', { willReadFrequently: true });
    dCtx.drawImage(workCanvas, 0, 0, detCanvas.width, detCanvas.height);

    const detRgba = dCtx.getImageData(0, 0, detCanvas.width, detCanvas.height).data;
    const { gray: detGray, meanBrightness } = rgbaToGrayscale(detRgba, detCanvas.width, detCanvas.height);

    if (meanBrightness < 42) {
      throw new Error('แสงสว่างน้อยเกินไป (ภาพมืด) กรุณาเปิดไฟหรือเพิ่มแสงแล้วลองสแกนใหม่อีกครั้ง');
    }

    const detBlur = blur3x3(detGray, detCanvas.width, detCanvas.height);
    const detBin = adaptiveThreshold(detBlur, detCanvas.width, detCanvas.height, 13, adaptiveOffset);
    const markerRes = detectFourCornerMarkers(detBin, detCanvas.width, detCanvas.height);

    if (!markerRes.allFound) {
      throw new Error(
        `ตรวจพบจุดมาร์กมุมกระดาษเพียง ${markerRes.foundCount}/4 มุม กรุณาวางกระดาษบนพื้นเรียบให้เห็นสี่เหลี่ยมดำครบทั้ง 4 มุมโดยไม่มีเงาบัง`
      );
    }

    // ขยายพิกัดมุมกลับไปยังขนาด workCanvas
    const scaledCorners = markerRes.corners.map((c) => ({
      x: c.x / detScale,
      y: c.y / detScale
    }));

    // ดัดภาพให้ตรง (Perspective Transform)
    const warped = warpPerspectiveToCanvas(workCanvas, scaledCorners, WARP_W, WARP_H);
    const warpCanvas = warped.canvas;
    const warpCtx = warpCanvas.getContext('2d', { willReadFrequently: true });
    const warpRgba = warpCtx.getImageData(0, 0, WARP_W, WARP_H).data;
    const { gray: warpGray } = rgbaToGrayscale(warpRgba, WARP_W, WARP_H);
    const warpBlur = blur3x3(warpGray, WARP_W, WARP_H);
    const warpBin = adaptiveThreshold(warpBlur, WARP_W, WARP_H, 16, adaptiveOffset);

    // ดึงพิกัด Normalized จาก SheetGenerator (ตรงกัน 100%)
    const layout = global.SheetGenerator.computeOMRLayout({
      paperSize,
      totalQuestions: exam.totalQuestions,
      choicesPerQuestion: exam.choicesPerQuestion,
      choiceStyle: exam.choiceStyle || 'TH',
      idDigits
    });

    // อ่านรหัสนักเรียน / เลขที่
    let studentId = '';
    const idOverlays = [];
    layout.idBubbles.forEach((col) => {
      let bestDigit = null;
      let bestFill = 0;
      col.forEach((b) => {
        const px = b.nx * WARP_W;
        const py = b.ny * WARP_H;
        const rx = b.nrx * WARP_W;
        const ry = b.nry * WARP_H;
        const fill = measureBubbleFill(warpBin, WARP_W, WARP_H, px, py, rx, ry);
        if (fill >= fillThreshold && fill > bestFill) {
          bestFill = fill;
          bestDigit = { value: b.value, px, py, rx, ry, fill };
        }
      });
      if (bestDigit) {
        studentId += String(bestDigit.value);
        idOverlays.push(bestDigit);
      } else {
        studentId += '?';
      }
    });

    // ตรวจข้อสอบทุกข้อ
    const rules = exam.rules || { multiMarkZero: true, blankZero: true };
    const answers = {};
    const details = [];
    let totalScore = 0;
    let maxScore = 0;
    let correctCount = 0;
    let wrongCount = 0;
    let blankCount = 0;
    let multiCount = 0;

    layout.answerBubbles.forEach((row) => {
      const qNum = row.qNum;
      const keyVal = exam.answerKey && exam.answerKey[qNum] !== undefined ? Number(exam.answerKey[qNum]) : null;
      const weight = (exam.questionWeights && Number(exam.questionWeights[qNum])) || Number(exam.scorePerItem) || 1;
      maxScore += weight;

      const measured = row.choices.map((ch) => {
        const px = ch.nx * WARP_W;
        const py = ch.ny * WARP_H;
        const rx = ch.nrx * WARP_W;
        const ry = ch.nry * WARP_H;
        const fill = measureBubbleFill(warpBin, WARP_W, WARP_H, px, py, rx, ry);
        return { ...ch, px, py, rx, ry, fill };
      });

      const marked = measured.filter((m) => m.fill >= fillThreshold);
      let status = 'blank';
      let selectedChoice = null;
      let earned = 0;

      if (marked.length === 0) {
        status = 'blank';
        blankCount++;
        earned = rules.blankZero ? 0 : 0;
      } else if (marked.length > 1) {
        // กรณีฝนมากกว่า 1 วง: ถ้ารอยเข้มที่สุดทิ้งห่างอันดับ 2 ชัดเจน (>0.22) อาจเป็นรอยลบไม่สะอาด
        const sorted = [...marked].sort((a, b) => b.fill - a.fill);
        if (!rules.multiMarkZero && sorted[0].fill - sorted[1].fill > 0.22) {
          selectedChoice = sorted[0].choiceIndex;
          if (keyVal !== null && selectedChoice === keyVal) {
            status = 'correct';
            correctCount++;
            earned = weight;
          } else {
            status = 'wrong';
            wrongCount++;
          }
        } else {
          status = 'multi';
          multiCount++;
          earned = 0;
        }
      } else {
        selectedChoice = marked[0].choiceIndex;
        if (keyVal !== null && selectedChoice === keyVal) {
          status = 'correct';
          correctCount++;
          earned = weight;
        } else {
          status = 'wrong';
          wrongCount++;
        }
      }

      totalScore += earned;
      answers[qNum] = selectedChoice;
      details.push({
        qNum,
        selectedChoice,
        correctChoice: keyVal,
        status,
        weight,
        earned,
        measured
      });
    });

    // วาด Visual Feedback ซ้อนทับลงบนภาพที่ดัดตรงแล้ว
    warpCtx.lineWidth = 3.5;

    // วงกลมสีม่วงสำหรับรหัสนักเรียน
    idOverlays.forEach((b) => {
      warpCtx.strokeStyle = '#7c3aed';
      warpCtx.fillStyle = 'rgba(124, 58, 237, 0.22)';
      warpCtx.beginPath();
      warpCtx.ellipse(b.px, b.py, b.rx * 1.15, b.ry * 1.15, 0, 0, Math.PI * 2);
      warpCtx.fill();
      warpCtx.stroke();
    });

    // วงกลมสีเขียว=ถูก, แดง=ผิด (+น้ำเงินบอกข้อถูก), ส้ม=ฝนเกิน/เว้นว่าง
    details.forEach((d) => {
      if (d.status === 'correct') {
        const m = d.measured[d.selectedChoice];
        warpCtx.strokeStyle = '#16a34a';
        warpCtx.fillStyle = 'rgba(22, 163, 74, 0.28)';
        warpCtx.beginPath();
        warpCtx.ellipse(m.px, m.py, m.rx * 1.25, m.ry * 1.25, 0, 0, Math.PI * 2);
        warpCtx.fill();
        warpCtx.stroke();
      } else if (d.status === 'wrong') {
        const m = d.measured[d.selectedChoice];
        warpCtx.strokeStyle = '#dc2626';
        warpCtx.fillStyle = 'rgba(220, 38, 38, 0.26)';
        warpCtx.beginPath();
        warpCtx.ellipse(m.px, m.py, m.rx * 1.25, m.ry * 1.25, 0, 0, Math.PI * 2);
        warpCtx.fill();
        warpCtx.stroke();

        if (d.correctChoice !== null && d.measured[d.correctChoice]) {
          const c = d.measured[d.correctChoice];
          warpCtx.strokeStyle = '#2563eb';
          warpCtx.beginPath();
          warpCtx.ellipse(c.px, c.py, c.rx * 1.35, c.ry * 1.35, 0, 0, Math.PI * 2);
          warpCtx.stroke();
        }
      } else {
        // multi หรือ blank -> สีส้ม + วงสีน้ำเงินตรงเฉลย
        d.measured
          .filter((m) => m.fill >= fillThreshold)
          .forEach((m) => {
            warpCtx.strokeStyle = '#ea580c';
            warpCtx.fillStyle = 'rgba(234, 88, 12, 0.26)';
            warpCtx.beginPath();
            warpCtx.ellipse(m.px, m.py, m.rx * 1.25, m.ry * 1.25, 0, 0, Math.PI * 2);
            warpCtx.fill();
            warpCtx.stroke();
          });

        if (d.correctChoice !== null && d.measured[d.correctChoice]) {
          const c = d.measured[d.correctChoice];
          warpCtx.strokeStyle = '#2563eb';
          warpCtx.beginPath();
          warpCtx.ellipse(c.px, c.py, c.rx * 1.35, c.ry * 1.35, 0, 0, Math.PI * 2);
          warpCtx.stroke();
        }
      }
    });

    playBeep(880, 120);

    return {
      studentId: studentId.includes('?') ? studentId.replace(/\?/g, '') : studentId,
      rawStudentId: studentId,
      score: Math.round(totalScore * 100) / 100,
      maxScore: Math.round(maxScore * 100) / 100,
      percentage: maxScore > 0 ? Math.round((totalScore / maxScore) * 10000) / 100 : 0,
      correctCount,
      wrongCount,
      blankCount,
      multiCount,
      answers,
      details,
      engineUsed: warped.engine,
      gradedImageDataUrl: warpCanvas.toDataURL('image/jpeg', 0.88)
    };
  }

  /**
   * 9. เปิดกล้องหลังแบบ Live Camera + ลูปตรวจจับจุดมาร์ก 4 มุมแบบเรียลไทม์
   */
  async function startLiveCamera(videoEl, overlayCanvas, callbacks = {}) {
    stopLiveCamera();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('เบราว์เซอร์นี้ไม่รองรับการเปิดกล้องสด กรุณาเปิดผ่าน HTTPS (เช่น GitHub Pages) หรือใช้โหมดอัปโหลดรูปภาพแทน');
    }

    const constraintsList = [
      { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false },
      { video: { facingMode: 'environment' }, audio: false },
      { video: true, audio: false }
    ];

    let stream = null;
    let lastErr = null;
    for (const c of constraintsList) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(c);
        break;
      } catch (e) {
        lastErr = e;
      }
    }

    if (!stream) {
      const msg = lastErr && lastErr.name === 'NotAllowedError'
        ? 'เบราว์เซอร์ปฏิเสธสิทธิ์การเข้าถึงกล้อง กรุณากดอนุญาตกล้องที่แถบที่อยู่ด้านบนแล้วลองใหม่'
        : `ไม่สามารถเปิดกล้องได้ (${lastErr ? lastErr.message : 'ไม่พบอุปกรณ์กล้อง'})`;
      throw new Error(msg);
    }

    mediaStream = stream;
    videoEl.srcObject = stream;
    videoEl.setAttribute('playsinline', 'true');
    await videoEl.play();

    stableFrames = 0;
    lastCorners = null;
    isAutoScanning = false;

    const procCanvas = document.createElement('canvas');
    const pCtx = procCanvas.getContext('2d', { willReadFrequently: true });
    let lastCheckTime = 0;

    const loop = (now) => {
      if (!mediaStream) return;
      trackingRafId = requestAnimationFrame(loop);

      if (videoEl.readyState < 2 || !videoEl.videoWidth) return;
      if (now - lastCheckTime < 140) return; // ตรวจจับ ~7 เฟรม/วินาที เพื่อประหยัดแบตมือถือ
      lastCheckTime = now;

      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      if (overlayCanvas.width !== vw || overlayCanvas.height !== vh) {
        overlayCanvas.width = vw;
        overlayCanvas.height = vh;
      }

      const oCtx = overlayCanvas.getContext('2d');
      oCtx.clearRect(0, 0, vw, vh);

      // วาดกรอบเล็งเป้าหมาย 4 มุม (Guideline สีเหลืองทอง)
      const padX = vw * 0.08;
      const padY = vh * 0.07;
      const len = Math.min(vw, vh) * 0.075;
      oCtx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
      oCtx.lineWidth = Math.max(3, vw * 0.0045);

      const drawBracket = (x, y, dx, dy) => {
        oCtx.beginPath();
        oCtx.moveTo(x + dx * len, y);
        oCtx.lineTo(x, y);
        oCtx.lineTo(x, y + dy * len);
        oCtx.stroke();
      };
      drawBracket(padX, padY, 1, 1);
      drawBracket(vw - padX, padY, -1, 1);
      drawBracket(padX, vh - padY, 1, -1);
      drawBracket(vw - padX, vh - padY, -1, -1);

      // ตรวจจับจุดมาร์ก 4 มุมแบบเรียลไทม์
      const detW = 320;
      const detH = Math.round((vh / vw) * detW);
      procCanvas.width = detW;
      procCanvas.height = detH;
      pCtx.drawImage(videoEl, 0, 0, detW, detH);

      const rgba = pCtx.getImageData(0, 0, detW, detH).data;
      const { gray, meanBrightness } = rgbaToGrayscale(rgba, detW, detH);
      const blurred = blur3x3(gray, detW, detH);
      const offsetVal = callbacks.getAdaptiveOffset ? callbacks.getAdaptiveOffset() : 12;
      const bin = adaptiveThreshold(blurred, detW, detH, 11, offsetVal);
      const det = detectFourCornerMarkers(bin, detW, detH);

      const sx = vw / detW;
      const sy = vh / detH;
      const labels = ['TL', 'TR', 'BL', 'BR'];

      det.corners.forEach((pt, idx) => {
        if (!pt) return;
        const cx = pt.x * sx;
        const cy = pt.y * sy;
        oCtx.fillStyle = 'rgba(34, 197, 94, 0.32)';
        oCtx.strokeStyle = '#22c55e';
        oCtx.lineWidth = 4;
        oCtx.beginPath();
        oCtx.arc(cx, cy, Math.max(12, vw * 0.018), 0, Math.PI * 2);
        oCtx.fill();
        oCtx.stroke();

        oCtx.fillStyle = '#ffffff';
        oCtx.font = `bold ${Math.max(14, Math.round(vw * 0.018))}px Prompt, sans-serif`;
        oCtx.fillText(labels[idx], cx + 14, cy + 5);
      });

      if (det.allFound) {
        const [tl, tr, bl, br] = det.corners.map((p) => ({ x: p.x * sx, y: p.y * sy }));
        oCtx.strokeStyle = '#22c55e';
        oCtx.lineWidth = 4;
        oCtx.fillStyle = 'rgba(34, 197, 94, 0.10)';
        oCtx.beginPath();
        oCtx.moveTo(tl.x, tl.y);
        oCtx.lineTo(tr.x, tr.y);
        oCtx.lineTo(br.x, br.y);
        oCtx.lineTo(bl.x, bl.y);
        oCtx.closePath();
        oCtx.fill();
        oCtx.stroke();

        // ตรวจสอบความนิ่งของมุมทั้ง 4 มุมเทียบกับเฟรมก่อนหน้า
        let isSteady = false;
        if (lastCorners) {
          const maxDrift = Math.max(
            ...det.corners.map((p, i) => Math.hypot(p.x - lastCorners[i].x, p.y - lastCorners[i].y))
          );
          if (maxDrift < 12) isSteady = true;
        }
        lastCorners = det.corners;
        stableFrames = isSteady ? stableFrames + 1 : 1;

        if (callbacks.onStatus) {
          callbacks.onStatus({
            locked: true,
            foundCount: 4,
            stableFrames,
            meanBrightness,
            text: `ล็อกครบ 4 มุมแล้ว! (${Math.min(stableFrames, 3)}/3)`
          });
        }

        const autoEnabled = callbacks.isAutoScanEnabled ? callbacks.isAutoScanEnabled() : true;
        if (autoEnabled && stableFrames >= 3 && !isAutoScanning) {
          isAutoScanning = true;
          stableFrames = 0;
          if (callbacks.onAutoCapture) {
            callbacks.onAutoCapture(videoEl);
          }
          setTimeout(() => { isAutoScanning = false; }, 1800);
        }
      } else {
        stableFrames = 0;
        lastCorners = null;
        if (callbacks.onStatus) {
          const darkWarn = meanBrightness < 45 ? ' (แสงน้อยเกินไป)' : '';
          callbacks.onStatus({
            locked: false,
            foundCount: det.foundCount,
            stableFrames: 0,
            meanBrightness,
            text: `กำลังหาจุดมาร์ก ${det.foundCount}/4 มุม${darkWarn}`
          });
        }
      }
    };

    trackingRafId = requestAnimationFrame(loop);
  }

  function stopLiveCamera(videoEl, overlayCanvas) {
    if (trackingRafId) {
      cancelAnimationFrame(trackingRafId);
      trackingRafId = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
    if (overlayCanvas) {
      const ctx = overlayCanvas.getContext('2d');
      ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    }
    stableFrames = 0;
    lastCorners = null;
    isAutoScanning = false;
  }

  function isCameraActive() {
    return Boolean(mediaStream);
  }

  global.OMREngine = {
    WARP_W,
    WARP_H,
    checkOpenCVReady,
    rgbaToGrayscale,
    blur3x3,
    adaptiveThreshold,
    detectFourCornerMarkers,
    computeHomography,
    warpPerspectiveToCanvas,
    measureBubbleFill,
    gradeImageSource,
    startLiveCamera,
    stopLiveCamera,
    isCameraActive,
    playBeep
  };
})(typeof window !== 'undefined' ? window : globalThis);
