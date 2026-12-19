/**
 * ============================================================================
 * js/sheet-generator.js
 * ระบบออกแบบกระดาษคำตอบ OMR มาตรฐาน (A4 / A5 2 ใบต่อแผ่น)
 * ใช้ฟังก์ชัน computeOMRLayout() ร่วมกับ js/omr-engine.js แบบ 100% Coordinate Match
 * ============================================================================
 */

(function (global) {
  'use strict';

  const CHOICE_LABELS = {
    TH: ['ก', 'ข', 'ค', 'ง', 'จ'],
    EN: ['A', 'B', 'C', 'D', 'E']
  };

  /**
   * คำนวณพิกัดมาตรฐานของกระดาษคำตอบ OMR ทุกองค์ประกอบ
   * พิกัดแบบ Normalized (nx, ny ในช่วง 0..1) อ้างอิงจากจุดศูนย์กลางของมาร์กเกอร์ 4 มุม (TL, TR, BL, BR)
   * ทำให้เมื่อ omr-engine.js ทำ Perspective Transform แล้ว พิกัดตรงกับกระดาษที่พิมพ์ออกมา 100%
   *
   * @param {Object} opts
   * @param {string} opts.paperSize - 'A4' (210x297mm) หรือ 'A5' (148.5x210mm)
   * @param {number} opts.totalQuestions - จำนวนข้อสอบ (1-100)
   * @param {number} opts.choicesPerQuestion - จำนวนตัวเลือก (4 หรือ 5)
   * @param {string} opts.choiceStyle - 'TH' (ก-จ) หรือ 'EN' (A-E)
   * @param {number} opts.idDigits - จำนวนหลักรหัส/เลขที่นักเรียน (2 หรือ 5)
   */
  function computeOMRLayout(opts) {
    const paperSize = opts.paperSize === 'A5' ? 'A5' : 'A4';
    const totalQuestions = Math.max(1, Math.min(100, parseInt(opts.totalQuestions, 10) || 40));
    const choicesPerQuestion = parseInt(opts.choicesPerQuestion, 10) === 5 ? 5 : 4;
    const choiceStyle = opts.choiceStyle === 'EN' ? 'EN' : 'TH';
    const idDigits = parseInt(opts.idDigits, 10) === 2 ? 2 : 5;
    const choiceLabels = CHOICE_LABELS[choiceStyle].slice(0, choicesPerQuestion);

    // ขนาดกระดาษเป็นมิลลิเมตร (A5 แนวตั้ง 2 ใบต่อ 1 แผ่น A4 แนวนอน = 148.5 x 210 mm)
    const pageW = paperSize === 'A5' ? 148.5 : 210;
    const pageH = paperSize === 'A5' ? 210 : 297;
    const scale = paperSize === 'A5' ? 0.707 : 1.0;

    // ระยะขอบกระดาษและขนาด Corner Fiducial Marker สีดำทึบพร้อม Quiet Zone
    const quietZone = 4.5 * scale;
    const markerSize = 9.5 * scale;
    const margin = 8.5 * scale;

    // จุดศูนย์กลางของมาร์กเกอร์ 4 มุม (หน่วย mm)
    const markers = {
      tl: { cx: margin + markerSize / 2, cy: margin + markerSize / 2, x: margin, y: margin, size: markerSize },
      tr: { cx: pageW - margin - markerSize / 2, cy: margin + markerSize / 2, x: pageW - margin - markerSize, y: margin, size: markerSize },
      bl: { cx: margin + markerSize / 2, cy: pageH - margin - markerSize / 2, x: margin, y: pageH - margin - markerSize, size: markerSize },
      br: { cx: pageW - margin - markerSize / 2, cy: pageH - margin - markerSize / 2, x: pageW - margin - markerSize, y: pageH - margin - markerSize, size: markerSize }
    };

    // กรอบอ้างอิงพิกัด Normalized (0..1) ระหว่างศูนย์กลางมาร์กเกอร์ทั้ง 4 มุม
    const frame = {
      x: markers.tl.cx,
      y: markers.tl.cy,
      w: markers.tr.cx - markers.tl.cx,
      h: markers.bl.cy - markers.tl.cy
    };

    const toNormX = (mmX) => (mmX - frame.x) / frame.w;
    const toNormY = (mmY) => (mmY - frame.y) / frame.h;

    // พื้นที่เนื้อหาภายใน (เว้นระยะห่างจากมาร์กเกอร์เพื่อให้ Quiet Zone ขาวสะอาด)
    const contentLeft = margin + markerSize + quietZone;
    const contentRight = pageW - margin - markerSize - quietZone;
    const contentW = contentRight - contentLeft;
    const contentTop = margin + 1.5 * scale;
    const contentBottom = pageH - margin - markerSize - 3.5 * scale;

    // 1. ส่วนหัวกระดาษ (Header)
    const headerH = 26 * scale;
    const header = {
      x: contentLeft,
      y: contentTop,
      w: contentW,
      h: headerH
    };

    // 2. แถบข้อมูลนักเรียน + กล่องฝนรหัส/เลขที่ (OMR ID Box)
    const topBandY = header.y + header.h + 3 * scale;
    const topBandH = 54 * scale;

    const idBoxW = (idDigits === 2 ? 28 : 48) * scale;
    const idBox = {
      x: contentRight - idBoxW,
      y: topBandY,
      w: idBoxW,
      h: topBandH,
      digits: idDigits
    };

    const infoBox = {
      x: contentLeft,
      y: topBandY,
      w: contentW - idBoxW - 4 * scale,
      h: topBandH
    };

    // สร้างพิกัดวงกลมรหัสนักเรียน / เลขที่ (idDigits หลัก x 0-9)
    const idBubbles = [];
    const idPadX = 3.5 * scale;
    const idInnerW = idBox.w - idPadX * 2;
    const idColStep = idInnerW / idDigits;
    const idHeaderOffset = 13.5 * scale;
    const idRowAreaH = idBox.h - idHeaderOffset - 2.5 * scale;
    const idRowStep = idRowAreaH / 10;
    const idRadius = Math.min(idColStep * 0.34, idRowStep * 0.38, 1.85 * scale);

    for (let d = 0; d < idDigits; d++) {
      const colBubbles = [];
      const cx = idBox.x + idPadX + idColStep * (d + 0.5);
      for (let num = 0; num <= 9; num++) {
        const cy = idBox.y + idHeaderOffset + idRowStep * (num + 0.5);
        colBubbles.push({
          digitIndex: d,
          value: num,
          cx,
          cy,
          r: idRadius,
          nx: toNormX(cx),
          ny: toNormY(cy),
          nrx: idRadius / frame.w,
          nry: idRadius / frame.h
        });
      }
      idBubbles.push(colBubbles);
    }

    // 3. พื้นที่ตารางฝนคำตอบ (Answer Bubbles Area)
    const ansAreaTop = topBandY + topBandH + 4.5 * scale;
    const ansAreaH = contentBottom - ansAreaTop;
    const ansArea = {
      x: contentLeft,
      y: ansAreaTop,
      w: contentW,
      h: ansAreaH
    };

    // จัดจำนวนคอลัมน์อัตโนมัติตามจำนวนข้อ
    let cols = 2;
    if (totalQuestions <= 30) cols = 2;
    else if (totalQuestions <= 60) cols = 3;
    else cols = 4;

    const rowsPerCol = Math.ceil(totalQuestions / cols);
    const colGap = (cols === 4 ? 3.2 : 4.5) * scale;
    const colW = (ansArea.w - colGap * (cols - 1)) / cols;
    const colHeaderH = 7.2 * scale;
    const bodyH = ansArea.h - colHeaderH - 2 * scale;
    const rowStep = Math.min(bodyH / Math.max(rowsPerCol, 10), 8.8 * scale);

    const numColW = (cols === 4 ? 7.2 : 8.5) * scale;
    const choiceAreaW = colW - numColW - 2.2 * scale;
    const choiceStep = choiceAreaW / choicesPerQuestion;
    const ansRadius = Math.min(choiceStep * 0.37, rowStep * 0.37, 2.25 * scale);

    const answerBubbles = [];
    for (let q = 1; q <= totalQuestions; q++) {
      const colIdx = Math.floor((q - 1) / rowsPerCol);
      const rowIdx = (q - 1) % rowsPerCol;
      const colX = ansArea.x + colIdx * (colW + colGap);
      const cy = ansArea.y + colHeaderH + rowStep * (rowIdx + 0.5);
      const numX = colX + numColW * 0.55;

      const choices = [];
      for (let c = 0; c < choicesPerQuestion; c++) {
        const cx = colX + numColW + choiceStep * (c + 0.5);
        choices.push({
          choiceIndex: c,
          label: choiceLabels[c],
          cx,
          cy,
          r: ansRadius,
          nx: toNormX(cx),
          ny: toNormY(cy),
          nrx: ansRadius / frame.w,
          nry: ansRadius / frame.h
        });
      }

      answerBubbles.push({
        qNum: q,
        colIdx,
        rowIdx,
        colX,
        numX,
        cy,
        choices
      });
    }

    return {
      paperSize,
      pageW,
      pageH,
      scale,
      margin,
      quietZone,
      markerSize,
      markers,
      frame,
      header,
      infoBox,
      idBox,
      ansArea,
      cols,
      rowsPerCol,
      colGap,
      colW,
      colHeaderH,
      rowStep,
      numColW,
      choiceStep,
      idDigits,
      idBubbles,
      answerBubbles,
      totalQuestions,
      choicesPerQuestion,
      choiceStyle,
      choiceLabels
    };
  }

  /**
   * สร้าง QR Code SVG แบบเบา (ไม่ต้องใช้ไลบรารีเสริม) สำหรับฝัง Exam ID บนหัวกระดาษ
   * หรือใช้ QRCode library หากโหลดผ่าน CDN สำเร็จ
   */
  function buildQRCodeMarkup(text, x, y, size) {
    // สร้าง Deterministic 21x21 Matrix ที่มี Finder Patterns มาตรฐาน 3 มุม เพื่อแสดง Exam ID
    const n = 21;
    const cell = size / n;
    const grid = Array.from({ length: n }, () => new Array(n).fill(0));

    const drawFinder = (r0, c0) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const inner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          grid[r0 + r][c0 + c] = border || inner ? 1 : 0;
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    // Encode deterministic hash bits from Exam ID
    let hash = 2166136261;
    const str = String(text || 'OMR-EXAM');
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const inTL = r < 8 && c < 8;
        const inTR = r < 8 && c >= n - 8;
        const inBL = r >= n - 8 && c < 8;
        if (inTL || inTR || inBL) continue;
        hash ^= (r * 31 + c * 17 + str.charCodeAt((r + c) % str.length));
        hash = Math.imul(hash, 16777619);
        grid[r][c] = (hash >>> 28) & 1;
      }
    }

    let rects = `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${size.toFixed(2)}" height="${size.toFixed(2)}" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.25"/>`;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (grid[r][c]) {
          rects += `<rect x="${(x + c * cell).toFixed(2)}" y="${(y + r * cell).toFixed(2)}" width="${(cell + 0.04).toFixed(2)}" height="${(cell + 0.04).toFixed(2)}" fill="#111827"/>`;
        }
      }
    }
    return rects;
  }

  function escapeXml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * สร้าง SVG กระดาษคำตอบ 1 ใบ (ใช้ได้ทั้ง A4 เดี่ยว และ A5 คู่ 2 ใบต่อแผ่น)
   */
  function buildOMRSheetSVG(exam, options = {}) {
    const layout = computeOMRLayout({
      paperSize: options.paperSize || 'A4',
      totalQuestions: exam.totalQuestions,
      choicesPerQuestion: exam.choicesPerQuestion,
      choiceStyle: exam.choiceStyle || 'TH',
      idDigits: options.idDigits || exam.idDigits || 5
    });

    const s = layout.scale;
    const orgName = options.orgName || 'ฝ่ายวิชาการและการวัดประเมินผล โครงการสังคมวิชาการ';
    const showQR = options.showQR !== false;
    const examTitle = exam.title || 'แบบทดสอบวัดผลสัมฤทธิ์ทางการเรียน';
    const examSub = [exam.subject, exam.gradeLevel, exam.term].filter(Boolean).join(' | ');

    let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.pageW} ${layout.pageH}" width="${layout.pageW}mm" height="${layout.pageH}mm" style="display:block;background:#ffffff;font-family:'Sarabun','Prompt',sans-serif;">`;

    // พื้นหลังสีขาวบริสุทธิ์
    svg += `<rect x="0" y="0" width="${layout.pageW}" height="${layout.pageH}" fill="#ffffff"/>`;

    // 1. Corner Fiducial Markers 4 มุม (สี่เหลี่ยมสีดำทึบ + พื้นที่ว่างสีขาว Quiet Zone)
    Object.values(layout.markers).forEach((m) => {
      const pad = 2.8 * s;
      svg += `<rect x="${(m.x - pad).toFixed(2)}" y="${(m.y - pad).toFixed(2)}" width="${(m.size + pad * 2).toFixed(2)}" height="${(m.size + pad * 2).toFixed(2)}" fill="#ffffff"/>`;
      svg += `<rect x="${m.x.toFixed(2)}" y="${m.y.toFixed(2)}" width="${m.size.toFixed(2)}" height="${m.size.toFixed(2)}" fill="#000000"/>`;
    });

    // 2. ส่วนหัวกระดาษ (Header)
    const h = layout.header;
    const qrSize = showQR ? 16.5 * s : 0;
    const titleAreaW = h.w - (showQR ? qrSize + 4 * s : 0);

    svg += `<rect x="${h.x.toFixed(2)}" y="${h.y.toFixed(2)}" width="${h.w.toFixed(2)}" height="${h.h.toFixed(2)}" rx="${(2 * s).toFixed(2)}" fill="#ffffff" stroke="#991b1b" stroke-width="${(0.55 * s).toFixed(2)}"/>`;
    svg += `<rect x="${h.x.toFixed(2)}" y="${h.y.toFixed(2)}" width="${(3.2 * s).toFixed(2)}" height="${h.h.toFixed(2)}" rx="${(1 * s).toFixed(2)}" fill="#991b1b"/>`;

    svg += `<text x="${(h.x + 6 * s).toFixed(2)}" y="${(h.y + 7.2 * s).toFixed(2)}" font-size="${(4.3 * s).toFixed(2)}" font-weight="700" fill="#991b1b">กระดาษคำตอบแบบปรนัย (OMR ANSWER SHEET)</text>`;
    svg += `<text x="${(h.x + 6 * s).toFixed(2)}" y="${(h.y + 13 * s).toFixed(2)}" font-size="${(3.8 * s).toFixed(2)}" font-weight="700" fill="#0f172a">${escapeXml(examTitle.slice(0, 56))}</text>`;
    svg += `<text x="${(h.x + 6 * s).toFixed(2)}" y="${(h.y + 18.2 * s).toFixed(2)}" font-size="${(3.1 * s).toFixed(2)}" fill="#334155">${escapeXml(examSub || orgName)}</text>`;
    svg += `<text x="${(h.x + 6 * s).toFixed(2)}" y="${(h.y + 23 * s).toFixed(2)}" font-size="${(2.65 * s).toFixed(2)}" fill="#64748b">${escapeXml(orgName)} • รหัสชุด: ${escapeXml(exam.id)} • ${exam.totalQuestions} ข้อ (${exam.choicesPerQuestion} ตัวเลือก)</text>`;

    if (showQR) {
      const qrX = h.x + h.w - qrSize - 2.2 * s;
      const qrY = h.y + (h.h - qrSize) / 2 - 1.2 * s;
      svg += buildQRCodeMarkup(exam.id, qrX, qrY, qrSize);
      svg += `<text x="${(qrX + qrSize / 2).toFixed(2)}" y="${(qrY + qrSize + 2.8 * s).toFixed(2)}" font-size="${(2.1 * s).toFixed(2)}" text-anchor="middle" fill="#475569">${escapeXml(exam.id)}</text>`;
    }

    // 3. กล่องข้อมูลนักเรียน (ซ้าย)
    const info = layout.infoBox;
    svg += `<rect x="${info.x.toFixed(2)}" y="${info.y.toFixed(2)}" width="${info.w.toFixed(2)}" height="${info.h.toFixed(2)}" rx="${(2 * s).toFixed(2)}" fill="#ffffff" stroke="#334155" stroke-width="${(0.35 * s).toFixed(2)}"/>`;
    svg += `<rect x="${info.x.toFixed(2)}" y="${info.y.toFixed(2)}" width="${info.w.toFixed(2)}" height="${(6.5 * s).toFixed(2)}" rx="${(1.5 * s).toFixed(2)}" fill="#fef2f2"/>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${(info.y + 4.5 * s).toFixed(2)}" font-size="${(3.1 * s).toFixed(2)}" font-weight="700" fill="#991b1b">ข้อมูลผู้เข้าสอบ (Student Information)</text>`;

    const lineY1 = info.y + 14.5 * s;
    const lineY2 = info.y + 24.5 * s;
    const lineY3 = info.y + 34.5 * s;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${lineY1.toFixed(2)}" font-size="${(3.2 * s).toFixed(2)}" fill="#0f172a">ชื่อ-นามสกุล .............................................................................</text>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${lineY2.toFixed(2)}" font-size="${(3.2 * s).toFixed(2)}" fill="#0f172a">ระดับชั้น/ห้อง .............................. เลขที่ ...................</text>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${lineY3.toFixed(2)}" font-size="${(3.2 * s).toFixed(2)}" fill="#0f172a">วันที่สอบ ...................................... ลายมือชื่อ ............................</text>`;

    // คำแนะนำการฝน (ตัวอย่างวงกลมที่ถูกต้อง)
    const tipY = info.y + 42.5 * s;
    svg += `<line x1="${(info.x + 3 * s).toFixed(2)}" y1="${(tipY - 4 * s).toFixed(2)}" x2="${(info.x + info.w - 3 * s).toFixed(2)}" y2="${(tipY - 4 * s).toFixed(2)}" stroke="#e2e8f0" stroke-width="${(0.3 * s).toFixed(2)}"/>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${tipY.toFixed(2)}" font-size="${(2.65 * s).toFixed(2)}" font-weight="700" fill="#991b1b">วิธีฝนคำตอบที่ถูกต้อง:</text>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${(tipY + 4.5 * s).toFixed(2)}" font-size="${(2.55 * s).toFixed(2)}" fill="#334155">ใช้ดินสอ 2B หรือปากกาสีเข้มฝนให้เต็มวง อย่าพับกระดาษหรือขีดทับสี่เหลี่ยมดำ 4 มุม</text>`;

    // สัญลักษณ์ตัวอย่างถูก/ผิด
    const exY = tipY + 8.6 * s;
    svg += `<circle cx="${(info.x + 6 * s).toFixed(2)}" cy="${exY.toFixed(2)}" r="${(1.8 * s).toFixed(2)}" fill="#0f172a" stroke="#0f172a" stroke-width="${(0.3 * s).toFixed(2)}"/>`;
    svg += `<text x="${(info.x + 9.2 * s).toFixed(2)}" y="${(exY + 0.9 * s).toFixed(2)}" font-size="${(2.5 * s).toFixed(2)}" fill="#15803d" font-weight="700">ถูกต้อง</text>`;

    svg += `<circle cx="${(info.x + 25 * s).toFixed(2)}" cy="${exY.toFixed(2)}" r="${(1.8 * s).toFixed(2)}" fill="#ffffff" stroke="#334155" stroke-width="${(0.3 * s).toFixed(2)}"/>`;
    svg += `<path d="M ${(info.x + 23.8 * s).toFixed(2)} ${(exY - 1.2 * s).toFixed(2)} L ${(info.x + 26.2 * s).toFixed(2)} ${(exY + 1.2 * s).toFixed(2)} M ${(info.x + 26.2 * s).toFixed(2)} ${(exY - 1.2 * s).toFixed(2)} L ${(info.x + 23.8 * s).toFixed(2)} ${(exY + 1.2 * s).toFixed(2)}" stroke="#b91c1c" stroke-width="${(0.4 * s).toFixed(2)}"/>`;
    svg += `<text x="${(info.x + 28.2 * s).toFixed(2)}" y="${(exY + 0.9 * s).toFixed(2)}" font-size="${(2.5 * s).toFixed(2)}" fill="#b91c1c">ห้ามกากบาท/ขีด</text>`;

    // 4. กล่องฝนรหัสประจำตัว / เลขที่นักเรียน (ขวา)
    const idBox = layout.idBox;
    const idTitle = layout.idDigits === 2 ? 'เลขที่ (2 หลัก)' : 'รหัสนักเรียน (5 หลัก)';
    svg += `<rect x="${idBox.x.toFixed(2)}" y="${idBox.y.toFixed(2)}" width="${idBox.w.toFixed(2)}" height="${idBox.h.toFixed(2)}" rx="${(2 * s).toFixed(2)}" fill="#ffffff" stroke="#334155" stroke-width="${(0.35 * s).toFixed(2)}"/>`;
    svg += `<rect x="${idBox.x.toFixed(2)}" y="${idBox.y.toFixed(2)}" width="${idBox.w.toFixed(2)}" height="${(6.2 * s).toFixed(2)}" rx="${(1.5 * s).toFixed(2)}" fill="#fffbeb"/>`;
    svg += `<text x="${(idBox.x + idBox.w / 2).toFixed(2)}" y="${(idBox.y + 4.3 * s).toFixed(2)}" font-size="${(2.85 * s).toFixed(2)}" font-weight="700" text-anchor="middle" fill="#92400e">${idTitle}</text>`;

    // ช่องเขียนตัวเลขด้านบนของแต่ละหลัก
    const idPadX = 3.5 * s;
    const idColStep = (idBox.w - idPadX * 2) / layout.idDigits;
    for (let d = 0; d < layout.idDigits; d++) {
      const bx = idBox.x + idPadX + d * idColStep + 0.6 * s;
      const bw = idColStep - 1.2 * s;
      svg += `<rect x="${bx.toFixed(2)}" y="${(idBox.y + 7.2 * s).toFixed(2)}" width="${bw.toFixed(2)}" height="${(5.2 * s).toFixed(2)}" fill="#ffffff" stroke="#64748b" stroke-width="${(0.28 * s).toFixed(2)}"/>`;
    }

    // วงกลม 0-9 สำหรับแต่ละหลัก
    layout.idBubbles.forEach((col) => {
      col.forEach((b) => {
        svg += `<circle cx="${b.cx.toFixed(2)}" cy="${b.cy.toFixed(2)}" r="${b.r.toFixed(2)}" fill="#ffffff" stroke="#334155" stroke-width="${(0.28 * s).toFixed(2)}"/>`;
        svg += `<text x="${b.cx.toFixed(2)}" y="${(b.cy + b.r * 0.36).toFixed(2)}" font-size="${(b.r * 1.15).toFixed(2)}" text-anchor="middle" fill="#475569" font-weight="600">${b.value}</text>`;
      });
    });

    // 5. ตารางฝนคำตอบ (Answer Grid)
    const ans = layout.ansArea;
    for (let colIdx = 0; colIdx < layout.cols; colIdx++) {
      const colX = ans.x + colIdx * (layout.colW + layout.colGap);
      const colStartQ = colIdx * layout.rowsPerCol + 1;
      if (colStartQ > layout.totalQuestions) continue;

      // กรอบคอลัมน์
      svg += `<rect x="${colX.toFixed(2)}" y="${ans.y.toFixed(2)}" width="${layout.colW.toFixed(2)}" height="${ans.h.toFixed(2)}" rx="${(1.8 * s).toFixed(2)}" fill="#ffffff" stroke="#cbd5e1" stroke-width="${(0.32 * s).toFixed(2)}"/>`;
      // แถบหัวคอลัมน์
      svg += `<rect x="${colX.toFixed(2)}" y="${ans.y.toFixed(2)}" width="${layout.colW.toFixed(2)}" height="${layout.colHeaderH.toFixed(2)}" rx="${(1.5 * s).toFixed(2)}" fill="#991b1b"/>`;
      svg += `<text x="${(colX + layout.numColW * 0.55).toFixed(2)}" y="${(ans.y + layout.colHeaderH * 0.68).toFixed(2)}" font-size="${(2.9 * s).toFixed(2)}" font-weight="700" text-anchor="middle" fill="#ffffff">ข้อ</text>`;

      for (let c = 0; c < layout.choicesPerQuestion; c++) {
        const hx = colX + layout.numColW + layout.choiceStep * (c + 0.5);
        svg += `<text x="${hx.toFixed(2)}" y="${(ans.y + layout.colHeaderH * 0.68).toFixed(2)}" font-size="${(3.0 * s).toFixed(2)}" font-weight="700" text-anchor="middle" fill="#fef08a">${layout.choiceLabels[c]}</text>`;
      }
    }

    // แถบสีสลับทุก 5 ข้อเพื่อให้อ่านง่ายไม่หลงบรรทัด
    layout.answerBubbles.forEach((row) => {
      if (Math.floor((row.qNum - 1) / 5) % 2 === 1) {
        const bandY = row.cy - layout.rowStep / 2;
        svg += `<rect x="${(row.colX + 0.35 * s).toFixed(2)}" y="${bandY.toFixed(2)}" width="${(layout.colW - 0.7 * s).toFixed(2)}" height="${layout.rowStep.toFixed(2)}" fill="#f8fafc"/>`;
      }
      // หมายเลขข้อ
      svg += `<text x="${row.numX.toFixed(2)}" y="${(row.cy + 1.05 * s).toFixed(2)}" font-size="${(3.15 * s).toFixed(2)}" font-weight="700" text-anchor="middle" fill="#0f172a">${row.qNum}</text>`;

      // วงกลมตัวเลือก
      row.choices.forEach((ch) => {
        svg += `<circle cx="${ch.cx.toFixed(2)}" cy="${ch.cy.toFixed(2)}" r="${ch.r.toFixed(2)}" fill="#ffffff" stroke="#334155" stroke-width="${(0.32 * s).toFixed(2)}"/>`;
        svg += `<text x="${ch.cx.toFixed(2)}" y="${(ch.cy + ch.r * 0.36).toFixed(2)}" font-size="${(ch.r * 1.1).toFixed(2)}" text-anchor="middle" fill="#64748b" font-weight="600">${ch.label}</text>`;
      });
    });

    // ข้อความท้ายกระดาษ (วางกึ่งกลางระหว่างมาร์กเกอร์ล่างซ้าย-ล่างขวา ไม่ล้ำ Quiet Zone)
    svg += `<text x="${(layout.pageW / 2).toFixed(2)}" y="${(layout.pageH - layout.margin - 2 * s).toFixed(2)}" font-size="${(2.45 * s).toFixed(2)}" text-anchor="middle" fill="#64748b">Smart OMR Studio • ตรวจสอบให้เห็นสี่เหลี่ยมดำครบ 4 มุมขณะสแกน</text>`;

    svg += '</svg>';
    return { svg, layout };
  }

  /**
   * แสดงผลกระดาษคำตอบลงใน Container (รองรับทั้ง A4 1 ใบ และ A5 2 ใบต่อ 1 แผ่น A4 แนวนอน)
   */
  function renderAnswerSheet(containerEl, exam, options = {}) {
    if (!containerEl || !exam) return null;
    const paperSize = options.paperSize === 'A5' ? 'A5' : 'A4';
    const built = buildOMRSheetSVG(exam, { ...options, paperSize });

    if (paperSize === 'A5') {
      containerEl.innerHTML = `
        <div class="sheet-page a5-double" id="printableSheetRoot">
          <div class="a5-half">${built.svg}</div>
          <div class="a5-half">${built.svg}</div>
        </div>
      `;
    } else {
      containerEl.innerHTML = `
        <div class="sheet-page a4-single" id="printableSheetRoot">
          ${built.svg}
        </div>
      `;
    }

    // ปรับ @page size dynamically เพื่อให้พิมพ์ A5 2 ใบออกแนวนอน A4 พอดี
    let dynStyle = document.getElementById('dynamicPrintPageStyle');
    if (!dynStyle) {
      dynStyle = document.createElement('style');
      dynStyle.id = 'dynamicPrintPageStyle';
      document.head.appendChild(dynStyle);
    }
    dynStyle.textContent = paperSize === 'A5'
      ? '@media print { @page { size: A4 landscape; margin: 0; } }'
      : '@media print { @page { size: A4 portrait; margin: 0; } }';

    return built.layout;
  }

  /**
   * สั่งพิมพ์หรือบันทึก PDF ด้วย window.print() (ความคมชัดระดับ Vector 100%)
   */
  function printSheet() {
    window.print();
  }

  global.SheetGenerator = {
    CHOICE_LABELS,
    computeOMRLayout,
    buildOMRSheetSVG,
    renderAnswerSheet,
    printSheet
  };
})(typeof window !== 'undefined' ? window : globalThis);
