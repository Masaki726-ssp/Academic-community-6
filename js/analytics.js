/**
 * ============================================================================
 * js/analytics.js
 * ระบบวิเคราะห์คะแนน, สถิติพื้นฐาน (x̄, S.D., Max, Min), กราฟ Histogram (Chart.js),
 * วิเคราะห์ข้อสอบรายข้อ (ค่าความยากง่าย p, ค่าอำนาจจำแนก r, การกระจายตัวลวง)
 * และส่งออกรายงาน Excel (.xlsx 2 ชีต) และ CSV (UTF-8 BOM)
 * ============================================================================
 */

(function (global) {
  'use strict';

  let histogramChart = null;
  let itemPChart = null;

  /**
   * คำนวณสถิติภาพรวมของชุดข้อสอบ
   */
  function computeSummaryStats(results, maxScore) {
    const n = results.length;
    if (n === 0) {
      return { n: 0, mean: 0, sd: 0, max: 0, min: 0, passCount: 0, passRate: 0, avgPercent: 0 };
    }
    const scores = results.map((r) => Number(r.score) || 0);
    const sum = scores.reduce((a, b) => a + b, 0);
    const mean = sum / n;
    const variance = scores.reduce((acc, s) => acc + Math.pow(s - mean, 2), 0) / n;
    const sd = Math.sqrt(variance);
    const max = Math.max(...scores);
    const min = Math.min(...scores);
    const passThreshold = (maxScore || 1) * 0.5;
    const passCount = scores.filter((s) => s >= passThreshold).length;

    return {
      n,
      mean: Math.round(mean * 100) / 100,
      sd: Math.round(sd * 100) / 100,
      max: Math.round(max * 100) / 100,
      min: Math.round(min * 100) / 100,
      passCount,
      passRate: Math.round((passCount / n) * 1000) / 10,
      avgPercent: maxScore > 0 ? Math.round((mean / maxScore) * 1000) / 10 : 0
    };
  }

  /**
   * คำนวณ Item Analysis รายข้อ:
   * - ค่าความยากง่าย p = จำนวนคนตอบถูก / จำนวนผู้เข้าสอบทั้งหมด (ช่วง 0.00 - 1.00)
   * - ค่าอำนาจจำแนก r (วิธีกลุ่มสูง-กลุ่มต่ำ 27% ของ Kelley) = (R_U - R_L) / N_group
   * - จำนวนผู้เลือกแต่ละตัวเลือก (ก, ข, ค, ง, จ) และเว้นว่าง/ฝนเกิน
   */
  function computeItemAnalysis(exam, results) {
    const n = results.length;
    const totalQ = exam.totalQuestions;
    const numChoices = exam.choicesPerQuestion;
    const labels = (global.SheetGenerator ? global.SheetGenerator.CHOICE_LABELS[exam.choiceStyle || 'TH'] : ['ก', 'ข', 'ค', 'ง', 'จ']).slice(0, numChoices);

    // จัดกลุ่มสูง 27% และกลุ่มต่ำ 27% สำหรับคำนวณค่าอำนาจจำแนก r
    const sorted = [...results].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
    const groupSize = n >= 4 ? Math.max(1, Math.round(n * 0.27)) : 0;
    const upperGroup = groupSize > 0 ? sorted.slice(0, groupSize) : [];
    const lowerGroup = groupSize > 0 ? sorted.slice(n - groupSize) : [];

    const items = [];
    for (let q = 1; q <= totalQ; q++) {
      const keyIdx = exam.answerKey && exam.answerKey[q] !== undefined ? Number(exam.answerKey[q]) : null;
      const choiceCounts = new Array(numChoices).fill(0);
      let blankOrMulti = 0;
      let correctTotal = 0;

      results.forEach((res) => {
        const ans = res.answers ? res.answers[q] : null;
        if (ans === null || ans === undefined || ans < 0 || ans >= numChoices) {
          blankOrMulti++;
        } else {
          choiceCounts[ans]++;
          if (keyIdx !== null && Number(ans) === keyIdx) {
            correctTotal++;
          }
        }
      });

      const p = n > 0 ? correctTotal / n : 0;

      let r = null;
      if (groupSize > 0 && keyIdx !== null) {
        const ru = upperGroup.filter((res) => res.answers && Number(res.answers[q]) === keyIdx).length;
        const rl = lowerGroup.filter((res) => res.answers && Number(res.answers[q]) === keyIdx).length;
        r = (ru - rl) / groupSize;
      }

      // แปลผลค่า p
      let pLabel = 'ปานกลาง (เหมาะสม)';
      if (n === 0) pLabel = '-';
      else if (p > 0.80) pLabel = 'ง่ายมาก';
      else if (p >= 0.60) pLabel = 'ค่อนข้างง่าย';
      else if (p < 0.20) pLabel = 'ยากมาก';
      else if (p < 0.40) pLabel = 'ค่อนข้างยาก';

      // แปลผลค่า r
      let rLabel = '-';
      if (r !== null) {
        if (r >= 0.40) rLabel = 'จำแนกดีมาก';
        else if (r >= 0.20) rLabel = 'จำแนกใช้ได้';
        else if (r >= 0.0) rLabel = 'จำแนกต่ำ (ควรปรับปรุง)';
        else rLabel = 'จำแนกติดลบ (ตรวจสอบเฉลย)';
      }

      const meta = (exam.questionMeta && exam.questionMeta[q]) || {};

      items.push({
        qNum: q,
        keyIndex: keyIdx,
        keyLabel: keyIdx !== null && labels[keyIdx] ? labels[keyIdx] : '-',
        standard: meta.standard || '',
        correctTotal,
        choiceCounts,
        blankOrMulti,
        p: Math.round(p * 100) / 100,
        r: r !== null ? Math.round(r * 100) / 100 : null,
        pLabel,
        rLabel,
        labels
      });
    }

    return items;
  }

  /**
   * วาดกราฟ Histogram การกระจายตัวของคะแนนด้วย Chart.js
   */
  function renderScoreHistogram(canvasEl, results, maxScore) {
    if (!canvasEl || typeof global.Chart === 'undefined') return;
    if (histogramChart) {
      histogramChart.destroy();
      histogramChart = null;
    }

    const bins = ['0-20%', '21-40%', '41-60%', '61-80%', '81-100%'];
    const counts = [0, 0, 0, 0, 0];

    results.forEach((r) => {
      const pct = maxScore > 0 ? ((Number(r.score) || 0) / maxScore) * 100 : 0;
      if (pct <= 20) counts[0]++;
      else if (pct <= 40) counts[1]++;
      else if (pct <= 60) counts[2]++;
      else if (pct <= 80) counts[3]++;
      else counts[4]++;
    });

    histogramChart = new global.Chart(canvasEl.getContext('2d'), {
      type: 'bar',
      data: {
        labels: bins,
        datasets: [
          {
            label: 'จำนวนนักเรียน (คน)',
            data: counts,
            backgroundColor: ['#dc2626', '#ea580c', '#d97706', '#eab308', '#16a34a'],
            borderRadius: 8,
            borderWidth: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => ` ${ctx.parsed.y} คน`
            }
          }
        },
        scales: {
          y: {
            beginAtZero: true,
            ticks: { stepSize: 1, precision: 0, font: { family: 'Sarabun' } }
          },
          x: {
            ticks: { font: { family: 'Prompt', size: 12 } }
          }
        }
      }
    });
  }

  /**
   * วาดกราฟอัตราการตอบถูกรายข้อ (ค่าความยากง่าย p)
   */
  function renderItemPChart(canvasEl, itemAnalysis) {
    if (!canvasEl || typeof global.Chart === 'undefined') return;
    if (itemPChart) {
      itemPChart.destroy();
      itemPChart = null;
    }

    const labels = itemAnalysis.map((it) => `ข้อ ${it.qNum}`);
    const data = itemAnalysis.map((it) => Math.round(it.p * 100));
    const colors = itemAnalysis.map((it) => {
      if (it.p < 0.2) return '#dc2626';
      if (it.p > 0.8) return '#16a34a';
      return '#d97706';
    });

    itemPChart = new global.Chart(canvasEl.getContext('2d'), {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'ร้อยละผู้ตอบถูก (%)',
            data,
            backgroundColor: colors,
            borderRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => ` ตอบถูก ${ctx.parsed.y}% (p = ${(ctx.parsed.y / 100).toFixed(2)})`
            }
          }
        },
        scales: {
          y: {
            beginAtZero: true,
            max: 100,
            ticks: { callback: (v) => v + '%', font: { family: 'Sarabun' } }
          },
          x: {
            ticks: { maxRotation: 0, autoSkip: true, font: { family: 'Sarabun', size: 11 } }
          }
        }
      }
    });
  }

  /**
   * ส่งออกรายงาน Excel (.xlsx) แยกเป็น 2 ชีต:
   * ชีต 1: สรุปคะแนนนักเรียน
   * ชีต 2: วิเคราะห์ข้อสอบรายข้อ (p, r, การกระจายตัวลวง)
   */
  function exportExcelReport(exam, results, itemAnalysis) {
    if (typeof global.XLSX === 'undefined') {
      throw new Error('ไม่สามารถโหลดไลบรารี SheetJS (XLSX) ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
    }

    const labels = (global.SheetGenerator ? global.SheetGenerator.CHOICE_LABELS[exam.choiceStyle || 'TH'] : ['ก', 'ข', 'ค', 'ง', 'จ']).slice(0, exam.choicesPerQuestion);

    // ชีต 1: สรุปคะแนนนักเรียน
    const sheet1Rows = results.map((r, idx) => {
      const row = {
        'ลำดับ': idx + 1,
        'รหัส/เลขที่': r.studentId || '-',
        'ชื่อ-นามสกุล': r.studentName || '-',
        'ห้อง/กลุ่ม': r.classroom || '-',
        'คะแนนที่ได้': r.score,
        'คะแนนเต็ม': r.maxScore,
        'ร้อยละ (%)': r.percentage,
        'ตอบถูก (ข้อ)': r.correctCount,
        'ตอบผิด (ข้อ)': r.wrongCount,
        'เว้นว่าง/ฝนเกิน': (r.blankCount || 0) + (r.multiCount || 0),
        'สถานะ': r.percentage >= 50 ? 'ผ่านเกณฑ์' : 'ไม่ผ่านเกณฑ์',
        'เวลาตรวจ': r.scannedAt ? new Date(r.scannedAt).toLocaleString('th-TH') : '-'
      };
      return row;
    });

    // ชีต 2: วิเคราะห์ข้อสอบรายข้อ
    const sheet2Rows = itemAnalysis.map((it) => {
      const row = {
        'ข้อที่': it.qNum,
        'เฉลย': it.keyLabel,
        'ตัวชี้วัด/มาตรฐาน': it.standard || '-',
        'จำนวนคนตอบถูก': it.correctTotal,
        'ค่าความยากง่าย (p)': it.p,
        'ระดับความยากง่าย': it.pLabel,
        'ค่าอำนาจจำแนก (r)': it.r !== null ? it.r : '-',
        'ระดับอำนาจจำแนก': it.rLabel
      };
      labels.forEach((lbl, idx) => {
        row[`เลือก ${lbl} (คน)`] = it.choiceCounts[idx] || 0;
      });
      row['เว้นว่าง/ฝนเกิน'] = it.blankOrMulti;
      return row;
    });

    const wb = global.XLSX.utils.book_new();
    const ws1 = global.XLSX.utils.json_to_sheet(
      sheet1Rows.length ? sheet1Rows : [{ 'หมายเหตุ': 'ยังไม่มีข้อมูลผลคะแนนนักเรียน' }]
    );
    const ws2 = global.XLSX.utils.json_to_sheet(sheet2Rows);

    global.XLSX.utils.book_append_sheet(wb, ws1, 'สรุปคะแนนนักเรียน');
    global.XLSX.utils.book_append_sheet(wb, ws2, 'วิเคราะห์ข้อสอบรายข้อ');

    const safeTitle = (exam.title || exam.id).replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    global.XLSX.writeFile(wb, `OMR_Report_${safeTitle}.xlsx`);
  }

  /**
   * ส่งออกไฟล์ CSV (UTF-8 BOM เปิดใน Excel ภาษาไทยไม่เพี้ยน)
   */
  function exportCSVReport(exam, results) {
    const headers = [
      'ลำดับ', 'รหัส/เลขที่', 'ชื่อ-นามสกุล', 'ห้อง/กลุ่ม',
      'คะแนนที่ได้', 'คะแนนเต็ม', 'ร้อยละ (%)', 'ตอบถูก', 'ตอบผิด', 'เว้นว่าง/ฝนเกิน', 'สถานะ', 'เวลาตรวจ'
    ];

    const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [headers.map(esc).join(',')];

    results.forEach((r, idx) => {
      lines.push([
        idx + 1,
        r.studentId || '',
        r.studentName || '',
        r.classroom || '',
        r.score,
        r.maxScore,
        r.percentage,
        r.correctCount,
        r.wrongCount,
        (r.blankCount || 0) + (r.multiCount || 0),
        r.percentage >= 50 ? 'ผ่านเกณฑ์' : 'ไม่ผ่านเกณฑ์',
        r.scannedAt ? new Date(r.scannedAt).toLocaleString('th-TH') : ''
      ].map(esc).join(','));
    });

    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeTitle = (exam.title || exam.id).replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    a.href = url;
    a.download = `OMR_Scores_${safeTitle}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  global.OMRAnalytics = {
    computeSummaryStats,
    computeItemAnalysis,
    renderScoreHistogram,
    renderItemPChart,
    exportExcelReport,
    exportCSVReport
  };
})(typeof window !== 'undefined' ? window : globalThis);
