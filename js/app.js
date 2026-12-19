/**
 * ============================================================================
 * js/app.js
 * จัดการ State, LocalStorage Persistence, SPA Navigation, Smart Answer Key Parser
 * (รองรับทั้งข้อความและไฟล์ PDF เฉลยโครงการสังคมวิชาการ), Batch Photo Grading,
 * Manual Override, Student Roster Import และ JSON Backup
 * ============================================================================
 */

(function (global) {
  'use strict';

  const STORAGE_KEY = 'smart_omr_studio_v1';

  // แผนผังแปลงรหัสฟอนต์ไทยแบบเก่า (Thai PUA ใน PDF เช่น \uF700-\uF71A) เป็น Unicode มาตรฐาน
  const THAI_PUA_MAP = {
    '\uF700': '\u0E10', '\uF701': '\u0E34', '\uF702': '\u0E35', '\uF703': '\u0E36',
    '\uF704': '\u0E37', '\uF705': '\u0E48', '\uF706': '\u0E49', '\uF707': '\u0E4A',
    '\uF708': '\u0E4B', '\uF709': '\u0E4C', '\uF70A': '\u0E48', '\uF70B': '\u0E49',
    '\uF70C': '\u0E4A', '\uF70D': '\u0E4B', '\uF70E': '\u0E4C', '\uF70F': '\u0E0D',
    '\uF710': '\u0E31', '\uF711': '\u0E4D', '\uF712': '\u0E47', '\uF713': '\u0E48',
    '\uF714': '\u0E49', '\uF715': '\u0E4A', '\uF716': '\u0E4B', '\uF717': '\u0E4C',
    '\uF718': '\u0E38', '\uF719': '\u0E39', '\uF71A': '\u0E3A'
  };

  function normalizeThaiPDFText(raw) {
    let text = String(raw || '');
    text = text.replace(/[\uF700-\uF71A]/g, (ch) => THAI_PUA_MAP[ch] || ch);
    text = text.replace(/\u0E4D\u0E32/g, '\u0E33'); // ํ + า -> ำ
    return text.replace(/\r\n/g, '\n');
  }

  function choiceCharToIndex(ch, maxChoices = 5) {
    const map = {
      'ก': 0, 'ข': 1, 'ค': 2, 'ง': 3, 'จ': 4,
      'A': 0, 'B': 1, 'C': 2, 'D': 3, 'E': 4,
      'a': 0, 'b': 1, 'c': 2, 'd': 3, 'e': 4,
      '1': 0, '2': 1, '3': 2, '4': 3, '5': 4
    };
    const idx = map[String(ch || '').trim()];
    if (idx === undefined || idx >= maxChoices) return null;
    return idx;
  }

  /**
   * Smart Answer Key Parser:
   * รองรับทุกรูปแบบทั้งไฟล์ PDF โครงการสังคมวิชาการ (`ข้อที่ 1. [EXM-...] ... ตัวชี้วัด: ... | เฉลย: ข`)
   * และข้อความเฉลยสั้น (`1.ก 2.ข`, `1) A`, `1-C`, `ข้อ 1 ตอบ ค`, หรือพิมพ์ติดกัน `1ก2ข3ค`)
   */
  function parseSmartAnswerKey(rawText, maxChoices = 4) {
    const text = normalizeThaiPDFText(rawText);
    const answers = {};
    const meta = {};
    const skipped = [];

    // รูปแบบที่ 1: รูปแบบข้อสอบโครงการสังคมวิชาการ (`ข้อที่ N. [EXM-XXXXXX] ... ตัวชี้วัด: ... | เฉลย: <ก-จ|A-E>`)
    const examBlockRegex = /ข้อที่\s*(\d+)\s*\.?\s*(?:\[(EXM-[A-Z0-9]+)\])?[\s\S]*?(?=ข้อที่\s*\d+\s*\.?|$)/g;
    let blockMatch;
    let matchedStructured = 0;

    while ((blockMatch = examBlockRegex.exec(text)) !== null) {
      const qNum = parseInt(blockMatch[1], 10);
      const itemCode = blockMatch[2] || '';
      const block = blockMatch[0];
      if (!qNum || qNum > 200) continue;

      const stdMatch = block.match(/ตัวชี้วัด\s*:\s*([^|\n]+)/);
      const ansMatch = block.match(/เฉลย[ \t]*:[ \t]*([กขคงจA-Ea-e])(?![ก-ฮA-Za-z])/);

      if (ansMatch) {
        const idx = choiceCharToIndex(ansMatch[1], maxChoices);
        if (idx !== null) {
          answers[qNum] = idx;
          meta[qNum] = {
            code: itemCode,
            standard: stdMatch ? stdMatch[1].trim() : ''
          };
          matchedStructured++;
        }
      } else if (/อัตนัย|พื้นที่สำหรับเขียนคำตอบ|เฉลย\s*:\s*$/m.test(block)) {
        skipped.push(qNum);
      }
    }

    if (matchedStructured > 0) {
      return { answers, meta, skipped, mode: 'structured' };
    }

    // รูปแบบที่ 2: รูปแบบข้อความทั่วไป เช่น `1.ก`, `1) A`, `1-C`, `ข้อ 1 ตอบ ค`, `1: ง`, หรือติดกัน `1ก2ข3ค`
    const generalRegex = /(?:ข้อ(?:ที่)?\s*)?(\d{1,3})\s*(?:[\.\)\-\:\s]|ตอบ\s*)*([กขคงจA-Ea-e])(?![ก-ฮA-Za-z])/g;
    let m;
    while ((m = generalRegex.exec(text)) !== null) {
      const qNum = parseInt(m[1], 10);
      const idx = choiceCharToIndex(m[2], maxChoices);
      if (qNum >= 1 && qNum <= 100 && idx !== null) {
        answers[qNum] = idx;
      }
    }

    return { answers, meta, skipped, mode: 'general' };
  }

  // โครงสร้างข้อมูลเริ่มต้นใน LocalStorage (พร้อมชุดข้อสอบตัวอย่างโครงการสังคมวิชาการ)
  function createDefaultState() {
    const sampleKey = {
      1: 1, 2: 0, 3: 1, 4: 0, 5: 3, 6: 1, 7: 2, 8: 3, 9: 0, 10: 1,
      11: 3, 12: 3, 13: 1, 14: 3, 15: 2, 16: 0, 17: 3, 18: 3, 19: 0, 20: 2
    };
    return {
      exams: [
        {
          id: 'SOC-2569-01',
          title: 'แบบทดสอบโครงการสังคมวิชาการ (ชุดตัวอย่าง 20 ข้อ)',
          subject: 'สังคมศึกษา ศาสนา และวัฒนธรรม',
          gradeLevel: 'มัธยมศึกษาตอนต้น',
          term: 'ภาคเรียนที่ 2/2569',
          totalQuestions: 20,
          choicesPerQuestion: 4,
          choiceStyle: 'TH',
          idDigits: 5,
          scorePerItem: 1,
          questionWeights: {},
          rules: { multiMarkZero: true, blankZero: true },
          answerKey: sampleKey,
          questionMeta: {
            1: { standard: 'มาตรฐาน 1.1 (ความจำ)' },
            2: { standard: 'มาตรฐาน 1.1 (ความเข้าใจ)' },
            7: { standard: 'มาตรฐาน 4.1 (ความเข้าใจ)' }
          },
          createdAt: new Date().toISOString()
        }
      ],
      results: [],
      students: [],
      activeExamId: 'SOC-2569-01',
      settings: {
        orgName: 'ฝ่ายวิชาการและการวัดประเมินผล โครงการสังคมวิชาการ',
        paperSize: 'A4',
        fillThreshold: 0.36,
        adaptiveOffset: 12,
        autoScan: true
      }
    };
  }

  let state = loadState();
  let activeTab = 'exams';
  let editingExamId = null;
  let pendingScanResult = null; // ผลสแกนล่าสุดที่รอครูตรวจสอบ/แก้ไขก่อนบันทึก

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultState();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed.exams) || parsed.exams.length === 0) {
        return createDefaultState();
      }
      return {
        ...createDefaultState(),
        ...parsed,
        settings: { ...createDefaultState().settings, ...(parsed.settings || {}) }
      };
    } catch (_) {
      return createDefaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.error('LocalStorage save failed:', e);
    }
  }

  function getActiveExam() {
    return state.exams.find((e) => e.id === state.activeExamId) || state.exams[0] || null;
  }

  function lookupStudentById(studentId) {
    if (!studentId) return null;
    const clean = String(studentId).trim();
    const padded = clean.replace(/^0+/, '');
    return state.students.find((s) => {
      const sid = String(s.studentId || '').trim();
      return sid === clean || (padded && sid.replace(/^0+/, '') === padded);
    }) || null;
  }

  function toast(icon, title, text = '') {
    if (typeof global.Swal !== 'undefined') {
      global.Swal.fire({
        icon,
        title,
        text,
        confirmButtonColor: '#991b1b',
        timer: icon === 'success' ? 2200 : undefined,
        showConfirmButton: icon !== 'success'
      });
    } else {
      alert(title + (text ? '\n' + text : ''));
    }
  }

  // ==========================================================================
  // 1. Navigation & Global Exam Selector
  // ==========================================================================
  function switchTab(tabName) {
    activeTab = tabName;
    if (tabName !== 'scanner' && global.OMREngine && global.OMREngine.isCameraActive()) {
      stopScannerCameraUI();
    }

    document.querySelectorAll('.tab-section').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== `tab-${tabName}`);
    });
    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
    });

    if (tabName === 'exams') renderExamList();
    if (tabName === 'sheet') renderSheetTab();
    if (tabName === 'scanner') renderScannerTab();
    if (tabName === 'analytics') renderAnalyticsTab();
  }

  function syncGlobalExamSelectors() {
    const selectors = ['globalExamSelect', 'sheetExamSelect', 'scannerExamSelect', 'analyticsExamSelect'];
    selectors.forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = state.exams
        .map((ex) => `<option value="${ex.id}" ${ex.id === state.activeExamId ? 'selected' : ''}>${escapeHtml(ex.title)} (${ex.totalQuestions} ข้อ)</option>`)
        .join('');
    });
  }

  function setActiveExam(examId) {
    state.activeExamId = examId;
    saveState();
    syncGlobalExamSelectors();
    if (activeTab === 'sheet') renderSheetTab();
    if (activeTab === 'scanner') renderScannerTab();
    if (activeTab === 'analytics') renderAnalyticsTab();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ==========================================================================
  // 2. Tab 1: จัดการชุดข้อสอบและเฉลย (Exams & Answer Key)
  // ==========================================================================
  let draftAnswerKey = {};
  let draftWeights = {};
  let draftMeta = {};

  function renderExamList() {
    const container = document.getElementById('examListContainer');
    if (!container) return;

    if (state.exams.length === 0) {
      container.innerHTML = `<div class="text-center py-8 text-slate-400">ยังไม่มีชุดข้อสอบ กดสร้างชุดข้อสอบใหม่ด้านบน</div>`;
      return;
    }

    container.innerHTML = state.exams.map((ex) => {
      const countRes = state.results.filter((r) => r.examId === ex.id).length;
      const keyedCount = Object.keys(ex.answerKey || {}).length;
      const isActive = ex.id === state.activeExamId;
      return `
        <div class="p-4 rounded-xl border ${isActive ? 'border-red-700 bg-red-50/40' : 'border-slate-200 bg-white'} flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2 py-0.5 text-xs font-bold rounded bg-red-800 text-amber-200">${escapeHtml(ex.id)}</span>
              <h4 class="font-heading font-semibold text-slate-900">${escapeHtml(ex.title)}</h4>
            </div>
            <p class="text-sm text-slate-600 mt-1">
              ${escapeHtml(ex.subject || '-')} • ${escapeHtml(ex.gradeLevel || '-')} • ${escapeHtml(ex.term || '-')}
            </p>
            <p class="text-xs text-slate-500 mt-1">
              ${ex.totalQuestions} ข้อ (${ex.choicesPerQuestion} ตัวเลือก ${ex.choiceStyle === 'EN' ? 'A-E' : 'ก-จ'}) • เฉลยแล้ว ${keyedCount}/${ex.totalQuestions} ข้อ • ตรวจแล้ว ${countRes} คน
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" class="btn-secondary text-xs py-1.5 px-3" onclick="OMRApp.loadExamToEditor('${ex.id}')">แก้ไขเฉลย</button>
            <button type="button" class="btn-gold text-xs py-1.5 px-3" onclick="OMRApp.openExamInSheet('${ex.id}')">พิมพ์กระดาษ</button>
            <button type="button" class="btn-primary text-xs py-1.5 px-3" onclick="OMRApp.openExamInScanner('${ex.id}')">สแกนตรวจ</button>
            <button type="button" class="px-2.5 py-1.5 rounded-lg text-xs font-medium text-red-700 hover:bg-red-100 border border-red-200" onclick="OMRApp.deleteExam('${ex.id}')">ลบ</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function resetExamEditor() {
    editingExamId = null;
    draftAnswerKey = {};
    draftWeights = {};
    draftMeta = {};
    document.getElementById('examEditorHeading').textContent = 'สร้างชุดข้อสอบใหม่';
    document.getElementById('examTitleInput').value = '';
    document.getElementById('examSubjectInput').value = 'สังคมศึกษา ศาสนา และวัฒนธรรม';
    document.getElementById('examGradeInput').value = 'มัธยมศึกษาตอนต้น';
    document.getElementById('examTermInput').value = 'ภาคเรียนที่ 2/2569';
    document.getElementById('examTotalQInput').value = '40';
    document.getElementById('examChoicesInput').value = '4';
    document.getElementById('examChoiceStyleInput').value = 'TH';
    document.getElementById('examIdDigitsInput').value = '5';
    document.getElementById('examScorePerItemInput').value = '1';
    document.getElementById('ruleMultiMarkZero').checked = true;
    document.getElementById('ruleBlankZero').checked = true;
    document.getElementById('smartKeyTextarea').value = '';
    renderAnswerKeyGrid();
  }

  function loadExamToEditor(examId) {
    const ex = state.exams.find((e) => e.id === examId);
    if (!ex) return;
    editingExamId = ex.id;
    draftAnswerKey = { ...(ex.answerKey || {}) };
    draftWeights = { ...(ex.questionWeights || {}) };
    draftMeta = { ...(ex.questionMeta || {}) };

    document.getElementById('examEditorHeading').textContent = `แก้ไขชุดข้อสอบ (${ex.id})`;
    document.getElementById('examTitleInput').value = ex.title || '';
    document.getElementById('examSubjectInput').value = ex.subject || '';
    document.getElementById('examGradeInput').value = ex.gradeLevel || '';
    document.getElementById('examTermInput').value = ex.term || '';
    document.getElementById('examTotalQInput').value = String(ex.totalQuestions || 40);
    document.getElementById('examChoicesInput').value = String(ex.choicesPerQuestion || 4);
    document.getElementById('examChoiceStyleInput').value = ex.choiceStyle || 'TH';
    document.getElementById('examIdDigitsInput').value = String(ex.idDigits || 5);
    document.getElementById('examScorePerItemInput').value = String(ex.scorePerItem || 1);
    document.getElementById('ruleMultiMarkZero').checked = ex.rules ? ex.rules.multiMarkZero !== false : true;
    document.getElementById('ruleBlankZero').checked = ex.rules ? ex.rules.blankZero !== false : true;

    renderAnswerKeyGrid();
    document.getElementById('examEditorCard').scrollIntoView({ behavior: 'smooth' });
  }

  function renderAnswerKeyGrid() {
    const grid = document.getElementById('answerKeyGrid');
    if (!grid) return;

    const totalQ = Math.max(1, Math.min(100, parseInt(document.getElementById('examTotalQInput').value, 10) || 40));
    const numChoices = parseInt(document.getElementById('examChoicesInput').value, 10) === 5 ? 5 : 4;
    const style = document.getElementById('examChoiceStyleInput').value === 'EN' ? 'EN' : 'TH';
    const defaultWeight = parseFloat(document.getElementById('examScorePerItemInput').value) || 1;
    const labels = global.SheetGenerator.CHOICE_LABELS[style].slice(0, numChoices);

    let html = '';
    for (let q = 1; q <= totalQ; q++) {
      const selected = draftAnswerKey[q];
      const w = draftWeights[q] !== undefined ? draftWeights[q] : defaultWeight;
      const btns = labels.map((lbl, idx) => `
        <button type="button"
          class="key-choice-btn ${selected === idx ? 'selected' : ''}"
          onclick="OMRApp.setDraftAnswer(${q}, ${idx})">${lbl}</button>
      `).join('');

      html += `
        <div class="flex items-center justify-between gap-2 p-2 rounded-lg border border-slate-200 bg-slate-50/70">
          <div class="flex items-center gap-2">
            <span class="w-7 text-right font-heading font-bold text-sm text-slate-700">${q}.</span>
            <div class="flex items-center gap-1">${btns}</div>
          </div>
          <input type="number" min="0.5" max="100" step="0.5" value="${w}"
            title="น้ำหนักคะแนนข้อ ${q}"
            onchange="OMRApp.setDraftWeight(${q}, this.value)"
            class="w-14 text-center text-xs py-1 px-1 rounded border border-slate-300 bg-white"/>
        </div>
      `;
    }

    grid.innerHTML = html;
    const filled = Object.keys(draftAnswerKey).filter((k) => Number(k) <= totalQ).length;
    const badge = document.getElementById('answerKeyCountBadge');
    if (badge) badge.textContent = `กรอกเฉลยแล้ว ${filled} / ${totalQ} ข้อ`;
  }

  function setDraftAnswer(qNum, choiceIdx) {
    draftAnswerKey[qNum] = choiceIdx;
    renderAnswerKeyGrid();
  }

  function setDraftWeight(qNum, val) {
    const num = parseFloat(val);
    if (!isNaN(num) && num > 0) {
      draftWeights[qNum] = num;
    }
  }

  function applySmartKeyImport() {
    const raw = document.getElementById('smartKeyTextarea').value;
    if (!raw.trim()) {
      toast('warning', 'กรุณาวางข้อความเฉลยก่อน');
      return;
    }
    const numChoices = parseInt(document.getElementById('examChoicesInput').value, 10) === 5 ? 5 : 4;
    const parsed = parseSmartAnswerKey(raw, numChoices);
    const keys = Object.keys(parsed.answers).map(Number);

    if (keys.length === 0) {
      toast('error', 'ไม่พบรูปแบบเฉลยในข้อความ', 'ลองวางรูปแบบเช่น 1.ก 2.ข 3.ค หรือ 1) A 2) B หรือคัดลอกข้อความจากไฟล์เฉลย');
      return;
    }

    const maxQ = Math.min(100, Math.max(...keys));
    const currentTotal = parseInt(document.getElementById('examTotalQInput').value, 10) || 40;
    if (maxQ > currentTotal || parsed.mode === 'structured') {
      document.getElementById('examTotalQInput').value = String(maxQ);
    }

    draftAnswerKey = { ...draftAnswerKey, ...parsed.answers };
    draftMeta = { ...draftMeta, ...parsed.meta };
    renderAnswerKeyGrid();

    const skipNote = parsed.skipped.length ? ` (ข้ามข้ออัตนัย: ข้อ ${parsed.skipped.join(', ')})` : '';
    toast('success', `นำเข้าเฉลยสำเร็จ ${keys.length} ข้อ!`, `ระบบดึงเฉลยลงตารางเรียบร้อยแล้ว${skipNote}`);
  }

  async function handleExamPDFImport(file) {
    if (!file) return;
    if (typeof global.pdfjsLib === 'undefined') {
      toast('error', 'ไม่สามารถโหลด PDF.js ได้', 'กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ต หรือก๊อปปี้ข้อความมาวางในช่อง Smart Import แทน');
      return;
    }
    try {
      const arrayBuf = await file.arrayBuffer();
      const pdf = await global.pdfjsLib.getDocument({ data: arrayBuf }).promise;
      let fullText = '';
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        fullText += content.items.map((it) => it.str).join(' ') + '\n';
      }

      const numChoices = parseInt(document.getElementById('examChoicesInput').value, 10) === 5 ? 5 : 4;
      const parsed = parseSmartAnswerKey(fullText, numChoices);
      const keys = Object.keys(parsed.answers).map(Number);

      if (keys.length === 0) {
        toast('warning', 'ไม่พบเฉลยในไฟล์ PDF นี้', 'ไฟล์อาจเป็นภาพสแกนที่ไม่มีข้อความ หรือรูปแบบเฉลยไม่ตรงกับมาตรฐาน');
        return;
      }

      const maxQ = Math.min(100, Math.max(...keys));
      document.getElementById('examTotalQInput').value = String(maxQ);
      if (!document.getElementById('examTitleInput').value.trim()) {
        document.getElementById('examTitleInput').value = file.name.replace(/\.pdf$/i, '');
      }
      draftAnswerKey = { ...parsed.answers };
      draftMeta = { ...parsed.meta };
      renderAnswerKeyGrid();

      const skipNote = parsed.skipped.length ? ` และข้ามข้ออัตนัยข้อ ${parsed.skipped.join(', ')} อัตโนมัติ` : '';
      toast('success', `อ่านไฟล์ PDF สำเร็จ! พบเฉลย ${keys.length} ข้อ`, `ปรับจำนวนข้อเป็น ${maxQ} ข้อ${skipNote}`);
    } catch (err) {
      toast('error', 'อ่านไฟล์ PDF ไม่สำเร็จ', err.message);
    }
  }

  function saveExamFromEditor(e) {
    if (e) e.preventDefault();
    const title = document.getElementById('examTitleInput').value.trim();
    if (!title) {
      toast('warning', 'กรุณาระบุชื่อชุดข้อสอบ');
      return;
    }

    const totalQuestions = Math.max(1, Math.min(100, parseInt(document.getElementById('examTotalQInput').value, 10) || 40));
    const choicesPerQuestion = parseInt(document.getElementById('examChoicesInput').value, 10) === 5 ? 5 : 4;
    const choiceStyle = document.getElementById('examChoiceStyleInput').value === 'EN' ? 'EN' : 'TH';
    const idDigits = parseInt(document.getElementById('examIdDigitsInput').value, 10) === 2 ? 2 : 5;
    const scorePerItem = parseFloat(document.getElementById('examScorePerItemInput').value) || 1;

    // ตัดเฉลยที่เกินจำนวนข้อออก
    const cleanKey = {};
    for (let q = 1; q <= totalQuestions; q++) {
      if (draftAnswerKey[q] !== undefined && draftAnswerKey[q] < choicesPerQuestion) {
        cleanKey[q] = draftAnswerKey[q];
      }
    }

    const examObj = {
      id: editingExamId || `EXM-${Date.now().toString(36).toUpperCase().slice(-6)}`,
      title,
      subject: document.getElementById('examSubjectInput').value.trim(),
      gradeLevel: document.getElementById('examGradeInput').value.trim(),
      term: document.getElementById('examTermInput').value.trim(),
      totalQuestions,
      choicesPerQuestion,
      choiceStyle,
      idDigits,
      scorePerItem,
      questionWeights: { ...draftWeights },
      rules: {
        multiMarkZero: document.getElementById('ruleMultiMarkZero').checked,
        blankZero: document.getElementById('ruleBlankZero').checked
      },
      answerKey: cleanKey,
      questionMeta: { ...draftMeta },
      createdAt: new Date().toISOString()
    };

    const idx = state.exams.findIndex((ex) => ex.id === examObj.id);
    if (idx >= 0) {
      state.exams[idx] = examObj;
    } else {
      state.exams.unshift(examObj);
    }

    state.activeExamId = examObj.id;
    saveState();
    syncGlobalExamSelectors();
    renderExamList();
    toast('success', 'บันทึกชุดข้อสอบเรียบร้อยแล้ว!', `${examObj.title} (${Object.keys(cleanKey).length}/${totalQuestions} เฉลย)`);
  }

  function deleteExam(examId) {
    if (state.exams.length <= 1) {
      toast('warning', 'ต้องมีชุดข้อสอบอย่างน้อย 1 ชุดในระบบ');
      return;
    }
    const doDelete = () => {
      state.exams = state.exams.filter((e) => e.id !== examId);
      state.results = state.results.filter((r) => r.examId !== examId);
      if (state.activeExamId === examId) {
        state.activeExamId = state.exams[0].id;
      }
      saveState();
      syncGlobalExamSelectors();
      renderExamList();
      toast('success', 'ลบชุดข้อสอบแล้ว');
    };

    if (typeof global.Swal !== 'undefined') {
      global.Swal.fire({
        icon: 'warning',
        title: 'ยืนยันการลบชุดข้อสอบ?',
        text: 'ผลคะแนนทั้งหมดของชุดข้อสอบนี้จะถูกลบไปด้วย',
        showCancelButton: true,
        confirmButtonColor: '#b91c1c',
        confirmButtonText: 'ลบเลย',
        cancelButtonText: 'ยกเลิก'
      }).then((res) => { if (res.isConfirmed) doDelete(); });
    } else if (confirm('ยืนยันการลบชุดข้อสอบ?')) {
      doDelete();
    }
  }

  function openExamInSheet(examId) {
    setActiveExam(examId);
    switchTab('sheet');
  }

  function openExamInScanner(examId) {
    setActiveExam(examId);
    switchTab('scanner');
  }

  // ==========================================================================
  // 3. Tab 2: ออกแบบและพิมพ์กระดาษคำตอบ (Answer Sheet Designer)
  // ==========================================================================
  function renderSheetTab() {
    syncGlobalExamSelectors();
    const exam = getActiveExam();
    const container = document.getElementById('sheetPreviewContainer');
    if (!exam || !container) return;

    const paperSize = document.getElementById('sheetPaperSizeSelect').value || state.settings.paperSize || 'A4';
    const orgName = document.getElementById('sheetOrgNameInput').value || state.settings.orgName;
    const showQR = document.getElementById('sheetShowQRCheckbox').checked;

    state.settings.paperSize = paperSize;
    state.settings.orgName = orgName;
    saveState();

    global.SheetGenerator.renderAnswerSheet(container, exam, {
      paperSize,
      orgName,
      showQR,
      idDigits: exam.idDigits || 5
    });
  }

  // ==========================================================================
  // 4. Tab 3: สแกนและตรวจข้อสอบด้วย OMR (Live Camera + Batch Photo Upload)
  // ==========================================================================
  function renderScannerTab() {
    syncGlobalExamSelectors();
    const exam = getActiveExam();
    const infoEl = document.getElementById('scannerActiveExamInfo');
    if (infoEl && exam) {
      infoEl.textContent = `${exam.title} • ${exam.totalQuestions} ข้อ (${exam.choicesPerQuestion} ตัวเลือก • รหัส ${exam.idDigits || 5} หลัก)`;
    }

    const cvBadge = document.getElementById('cvEngineBadge');
    if (cvBadge) {
      const ready = global.OMREngine.checkOpenCVReady();
      cvBadge.textContent = ready ? 'OpenCV.js พร้อมใช้งาน' : 'Canvas CV พร้อมใช้งาน (กำลังโหลด OpenCV.js...)';
      cvBadge.className = ready
        ? 'text-xs font-semibold px-2.5 py-1 rounded-full bg-green-100 text-green-800'
        : 'text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800';
    }
  }

  async function startScannerCameraUI() {
    const videoEl = document.getElementById('cameraVideo');
    const overlayCanvas = document.getElementById('liveOverlayCanvas');
    const placeholder = document.getElementById('cameraPlaceholder');
    const statusPill = document.getElementById('scannerStatusPill');

    try {
      await global.OMREngine.startLiveCamera(videoEl, overlayCanvas, {
        getAdaptiveOffset: () => parseInt(document.getElementById('adaptiveOffsetSlider').value, 10) || 12,
        isAutoScanEnabled: () => document.getElementById('autoScanCheckbox').checked,
        onStatus: (st) => {
          if (!statusPill) return;
          statusPill.textContent = st.text;
          statusPill.classList.toggle('locked', st.locked);
          statusPill.classList.remove('hidden');
        },
        onAutoCapture: (vid) => {
          captureAndGradeFromVideo(vid);
        }
      });

      if (placeholder) placeholder.classList.add('hidden');
      document.getElementById('btnStartCamera').classList.add('hidden');
      document.getElementById('btnCaptureNow').classList.remove('hidden');
      document.getElementById('btnStopCamera').classList.remove('hidden');
    } catch (err) {
      toast('error', 'ไม่สามารถเปิดกล้องได้', err.message);
    }
  }

  function stopScannerCameraUI() {
    const videoEl = document.getElementById('cameraVideo');
    const overlayCanvas = document.getElementById('liveOverlayCanvas');
    const placeholder = document.getElementById('cameraPlaceholder');
    const statusPill = document.getElementById('scannerStatusPill');

    global.OMREngine.stopLiveCamera(videoEl, overlayCanvas);
    if (placeholder) placeholder.classList.remove('hidden');
    if (statusPill) statusPill.classList.add('hidden');
    document.getElementById('btnStartCamera').classList.remove('hidden');
    document.getElementById('btnCaptureNow').classList.add('hidden');
    document.getElementById('btnStopCamera').classList.add('hidden');
  }

  function getScanOptions() {
    const fillThreshold = (parseInt(document.getElementById('fillThresholdSlider').value, 10) || 36) / 100;
    const adaptiveOffset = parseInt(document.getElementById('adaptiveOffsetSlider').value, 10) || 12;
    const paperSize = document.getElementById('scannerPaperSizeSelect').value || 'A4';
    return { fillThreshold, adaptiveOffset, paperSize };
  }

  function captureAndGradeFromVideo(videoEl) {
    const exam = getActiveExam();
    if (!exam) return;
    const vid = videoEl || document.getElementById('cameraVideo');
    try {
      const result = global.OMREngine.gradeImageSource(vid, exam, getScanOptions());
      showPendingScanResult(result, exam);
    } catch (err) {
      toast('warning', 'ตรวจจับกระดาษคำตอบยังไม่สมบูรณ์', err.message);
    }
  }

  async function handleBatchPhotoUpload(fileList) {
    const exam = getActiveExam();
    if (!exam || !fileList || fileList.length === 0) return;

    const files = Array.from(fileList);
    if (files.length === 1) {
      // รูปเดียว -> แสดงหน้าตรวจสอบและ Manual Override ทันที
      try {
        const img = await loadImageFromFile(files[0]);
        const result = global.OMREngine.gradeImageSource(img, exam, getScanOptions());
        showPendingScanResult(result, exam);
      } catch (err) {
        toast('error', `ตรวจภาพ "${files[0].name}" ไม่สำเร็จ`, err.message);
      }
      return;
    }

    // หลายรูป (Batch Grading) -> ตรวจรวดเดียวแล้วบันทึกอัตโนมัติพร้อมรายงานสรุป
    let successCount = 0;
    const failedFiles = [];
    let lastResult = null;

    for (const file of files) {
      try {
        const img = await loadImageFromFile(file);
        const res = global.OMREngine.gradeImageSource(img, exam, getScanOptions());
        const stu = lookupStudentById(res.studentId);
        state.results.unshift({
          scanId: `SCN-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          examId: exam.id,
          studentId: res.studentId || file.name.replace(/\.[^.]+$/, ''),
          studentName: stu ? stu.studentName : `นักเรียน (${res.studentId || file.name})`,
          classroom: stu ? stu.classroom : '',
          score: res.score,
          maxScore: res.maxScore,
          percentage: res.percentage,
          correctCount: res.correctCount,
          wrongCount: res.wrongCount,
          blankCount: res.blankCount,
          multiCount: res.multiCount,
          answers: res.answers,
          scannedAt: new Date().toISOString()
        });
        successCount++;
        lastResult = res;
      } catch (err) {
        failedFiles.push(`${file.name}: ${err.message}`);
      }
    }

    saveState();
    if (lastResult) showPendingScanResult(lastResult, exam, true);

    const failText = failedFiles.length
      ? `ไม่ผ่าน ${failedFiles.length} รูป:\n${failedFiles.slice(0, 3).join('\n')}`
      : 'บันทึกผลคะแนนทั้งหมดลงฐานข้อมูลเรียบร้อยแล้ว';
    toast(failedFiles.length ? 'warning' : 'success', `ตรวจแบบกลุ่มเสร็จสิ้น: สำเร็จ ${successCount}/${files.length} รูป`, failText);
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('ไฟล์รูปภาพเสียหายหรือไม่รองรับ'));
      };
      img.src = url;
    });
  }

  function showPendingScanResult(result, exam, alreadySaved = false) {
    pendingScanResult = { ...result, examId: exam.id, alreadySaved };
    const panel = document.getElementById('scanResultPanel');
    if (panel) panel.classList.remove('hidden');

    document.getElementById('gradedPreviewImg').src = result.gradedImageDataUrl;
    document.getElementById('scanScoreDisplay').textContent = `${result.score} / ${result.maxScore}`;
    document.getElementById('scanPercentDisplay').textContent = `${result.percentage}%`;
    document.getElementById('scanBreakdownDisplay').textContent =
      `ถูก ${result.correctCount} • ผิด ${result.wrongCount} • เว้นว่าง/ฝนเกิน ${result.blankCount + result.multiCount} (${result.engineUsed})`;

    const stu = lookupStudentById(result.studentId);
    document.getElementById('overrideStudentId').value = result.studentId || '';
    document.getElementById('overrideStudentName').value = stu ? stu.studentName : '';
    document.getElementById('overrideClassroom').value = stu ? (stu.classroom || '') : '';

    renderManualOverrideGrid(exam, pendingScanResult);
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderManualOverrideGrid(exam, res) {
    const grid = document.getElementById('manualOverrideGrid');
    if (!grid) return;
    const labels = global.SheetGenerator.CHOICE_LABELS[exam.choiceStyle || 'TH'].slice(0, exam.choicesPerQuestion);

    let html = '';
    for (let q = 1; q <= exam.totalQuestions; q++) {
      const stuAns = res.answers[q];
      const keyAns = exam.answerKey ? exam.answerKey[q] : null;
      const isCorrect = keyAns !== null && keyAns !== undefined && Number(stuAns) === Number(keyAns);
      const badgeColor = stuAns === null || stuAns === undefined
        ? 'bg-orange-100 text-orange-800 border-orange-300'
        : isCorrect
          ? 'bg-green-100 text-green-800 border-green-300'
          : 'bg-red-100 text-red-800 border-red-300';

      const options = [`<option value="">เว้นว่าง</option>`].concat(
        labels.map((lbl, idx) => `<option value="${idx}" ${Number(stuAns) === idx ? 'selected' : ''}>${lbl}</option>`)
      ).join('');

      html += `
        <div class="flex items-center justify-between gap-1 px-2 py-1 rounded border text-xs ${badgeColor}">
          <span class="font-bold">ข้อ ${q}</span>
          <select onchange="OMRApp.overrideAnswer(${q}, this.value)" class="bg-white border border-slate-300 rounded px-1 py-0.5 text-slate-900 font-semibold">
            ${options}
          </select>
        </div>
      `;
    }
    grid.innerHTML = html;
  }

  function overrideAnswer(qNum, val) {
    if (!pendingScanResult) return;
    const exam = state.exams.find((e) => e.id === pendingScanResult.examId) || getActiveExam();
    pendingScanResult.answers[qNum] = val === '' ? null : parseInt(val, 10);

    // คำนวณคะแนนใหม่ทันทีหลังครูแก้ไข
    let score = 0, maxScore = 0, correct = 0, wrong = 0, blank = 0;
    for (let q = 1; q <= exam.totalQuestions; q++) {
      const w = (exam.questionWeights && Number(exam.questionWeights[q])) || Number(exam.scorePerItem) || 1;
      maxScore += w;
      const ans = pendingScanResult.answers[q];
      const key = exam.answerKey && exam.answerKey[q] !== undefined ? Number(exam.answerKey[q]) : null;
      if (ans === null || ans === undefined) {
        blank++;
      } else if (key !== null && Number(ans) === key) {
        correct++;
        score += w;
      } else {
        wrong++;
      }
    }

    pendingScanResult.score = Math.round(score * 100) / 100;
    pendingScanResult.maxScore = Math.round(maxScore * 100) / 100;
    pendingScanResult.percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
    pendingScanResult.correctCount = correct;
    pendingScanResult.wrongCount = wrong;
    pendingScanResult.blankCount = blank;
    pendingScanResult.multiCount = 0;

    document.getElementById('scanScoreDisplay').textContent = `${pendingScanResult.score} / ${pendingScanResult.maxScore}`;
    document.getElementById('scanPercentDisplay').textContent = `${pendingScanResult.percentage}%`;
    document.getElementById('scanBreakdownDisplay').textContent =
      `ถูก ${correct} • ผิด ${wrong} • เว้นว่าง ${blank} (แก้ไขโดยครูแล้ว)`;
    renderManualOverrideGrid(exam, pendingScanResult);
  }

  function savePendingScanResult() {
    if (!pendingScanResult) return;
    const studentId = document.getElementById('overrideStudentId').value.trim() || 'ไม่ระบุ';
    const studentName = document.getElementById('overrideStudentName').value.trim() || `นักเรียน (${studentId})`;
    const classroom = document.getElementById('overrideClassroom').value.trim();

    state.results.unshift({
      scanId: `SCN-${Date.now().toString(36)}`,
      examId: pendingScanResult.examId,
      studentId,
      studentName,
      classroom,
      score: pendingScanResult.score,
      maxScore: pendingScanResult.maxScore,
      percentage: pendingScanResult.percentage,
      correctCount: pendingScanResult.correctCount,
      wrongCount: pendingScanResult.wrongCount,
      blankCount: pendingScanResult.blankCount,
      multiCount: pendingScanResult.multiCount,
      answers: { ...pendingScanResult.answers },
      scannedAt: new Date().toISOString()
    });

    saveState();
    pendingScanResult = null;
    document.getElementById('scanResultPanel').classList.add('hidden');
    toast('success', 'บันทึกผลคะแนนเรียบร้อยแล้ว!', `${studentName} ได้ ${state.results[0].score}/${state.results[0].maxScore} คะแนน`);
  }

  // ==========================================================================
  // 5. Tab 4: รายงานผลและวิเคราะห์ข้อสอบ (Results & Analytics)
  // ==========================================================================
  function renderAnalyticsTab() {
    syncGlobalExamSelectors();
    const exam = getActiveExam();
    if (!exam) return;

    const results = state.results.filter((r) => r.examId === exam.id);
    let maxScore = 0;
    for (let q = 1; q <= exam.totalQuestions; q++) {
      maxScore += (exam.questionWeights && Number(exam.questionWeights[q])) || Number(exam.scorePerItem) || 1;
    }

    const stats = global.OMRAnalytics.computeSummaryStats(results, maxScore);
    const items = global.OMRAnalytics.computeItemAnalysis(exam, results);

    document.getElementById('statN').textContent = stats.n;
    document.getElementById('statMean').textContent = `${stats.mean} (${stats.avgPercent}%)`;
    document.getElementById('statSD').textContent = stats.sd;
    document.getElementById('statMaxMin').textContent = `${stats.max} / ${stats.min}`;

    // ตารางผลคะแนนนักเรียน
    const tbody = document.getElementById('resultsTableBody');
    if (results.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center py-8 text-slate-400">ยังไม่มีผลการตรวจสำหรับชุดข้อสอบนี้</td></tr>`;
    } else {
      tbody.innerHTML = results.map((r, idx) => `
        <tr class="border-b border-slate-100 hover:bg-slate-50">
          <td class="py-2.5 px-3 text-slate-500">${idx + 1}</td>
          <td class="py-2.5 px-3 font-mono font-semibold text-slate-800">${escapeHtml(r.studentId)}</td>
          <td class="py-2.5 px-3 font-medium text-slate-900">${escapeHtml(r.studentName)}</td>
          <td class="py-2.5 px-3 text-slate-600">${escapeHtml(r.classroom || '-')}</td>
          <td class="py-2.5 px-3 text-right font-bold text-red-800">${r.score} / ${r.maxScore}</td>
          <td class="py-2.5 px-3 text-right">
            <span class="px-2 py-0.5 rounded-full text-xs font-semibold ${r.percentage >= 50 ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}">
              ${r.percentage}%
            </span>
          </td>
          <td class="py-2.5 px-3 text-right">
            <button type="button" class="text-xs text-red-600 hover:underline" onclick="OMRApp.deleteResult('${r.scanId}')">ลบ</button>
          </td>
        </tr>
      `).join('');
    }

    // ตารางวิเคราะห์ข้อสอบรายข้อ (p, r, การกระจายตัวลวง)
    const labels = global.SheetGenerator.CHOICE_LABELS[exam.choiceStyle || 'TH'].slice(0, exam.choicesPerQuestion);
    const itemHead = document.getElementById('itemAnalysisHead');
    itemHead.innerHTML = `
      <tr class="bg-red-900 text-white text-xs">
        <th class="py-2.5 px-2 text-center">ข้อ</th>
        <th class="py-2.5 px-2 text-center">เฉลย</th>
        <th class="py-2.5 px-2 text-center">ค่า p (ยากง่าย)</th>
        <th class="py-2.5 px-2 text-center">ค่า r (จำแนก)</th>
        ${labels.map((l) => `<th class="py-2.5 px-2 text-center">เลือก ${l}</th>`).join('')}
        <th class="py-2.5 px-2 text-left">การแปลผล / ตัวชี้วัด</th>
      </tr>
    `;

    const itemBody = document.getElementById('itemAnalysisBody');
    itemBody.innerHTML = items.map((it) => {
      const pBadge = it.p < 0.2 ? 'text-red-700 font-bold' : it.p > 0.8 ? 'text-green-700 font-bold' : 'text-amber-700 font-semibold';
      const rText = it.r !== null ? it.r.toFixed(2) : '-';
      return `
        <tr class="border-b border-slate-100 hover:bg-slate-50 text-xs">
          <td class="py-2 px-2 text-center font-bold text-slate-800">${it.qNum}</td>
          <td class="py-2 px-2 text-center"><span class="inline-block w-6 h-6 leading-6 rounded-full bg-red-800 text-white font-bold">${it.keyLabel}</span></td>
          <td class="py-2 px-2 text-center ${pBadge}">${it.p.toFixed(2)}</td>
          <td class="py-2 px-2 text-center font-semibold text-slate-700">${rText}</td>
          ${it.choiceCounts.map((cnt, idx) => `
            <td class="py-2 px-2 text-center ${idx === it.keyIndex ? 'bg-green-50 font-bold text-green-800' : 'text-slate-600'}">${cnt}</td>
          `).join('')}
          <td class="py-2 px-2 text-slate-600">
            <div>${it.pLabel}${it.r !== null ? ` • ${it.rLabel}` : ''}</div>
            ${it.standard ? `<div class="text-[11px] text-slate-400">${escapeHtml(it.standard)}</div>` : ''}
          </td>
        </tr>
      `;
    }).join('');

    global.OMRAnalytics.renderScoreHistogram(document.getElementById('scoreHistogramCanvas'), results, maxScore);
    global.OMRAnalytics.renderItemPChart(document.getElementById('itemPChartCanvas'), items);
  }

  function deleteResult(scanId) {
    state.results = state.results.filter((r) => r.scanId !== scanId);
    saveState();
    renderAnalyticsTab();
  }

  function triggerExportExcel() {
    const exam = getActiveExam();
    if (!exam) return;
    const results = state.results.filter((r) => r.examId === exam.id);
    const items = global.OMRAnalytics.computeItemAnalysis(exam, results);
    try {
      global.OMRAnalytics.exportExcelReport(exam, results, items);
    } catch (err) {
      toast('error', 'ส่งออก Excel ไม่สำเร็จ', err.message);
    }
  }

  function triggerExportCSV() {
    const exam = getActiveExam();
    if (!exam) return;
    const results = state.results.filter((r) => r.examId === exam.id);
    global.OMRAnalytics.exportCSVReport(exam, results);
  }

  // ==========================================================================
  // 6. นำเข้ารายชื่อนักเรียน (Excel/CSV) และ Export/Import JSON Backup
  // ==========================================================================
  async function handleStudentRosterImport(file) {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const wb = global.XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = global.XLSX.utils.sheet_to_json(ws, { defval: '' });

      const imported = [];
      rows.forEach((row) => {
        const keys = Object.keys(row);
        const idKey = keys.find((k) => /รหัส|เลขที่|id|no/i.test(k)) || keys[0];
        const nameKey = keys.find((k) => /ชื่อ|name|student/i.test(k)) || keys[1];
        const roomKey = keys.find((k) => /ห้อง|ชั้น|class|room/i.test(k)) || keys[2];
        const sid = String(row[idKey] || '').trim();
        const sname = String(row[nameKey] || '').trim();
        if (sid && sname) {
          imported.push({
            studentId: sid,
            studentName: sname,
            classroom: roomKey ? String(row[roomKey] || '').trim() : ''
          });
        }
      });

      if (imported.length === 0) {
        toast('warning', 'ไม่พบรายชื่อนักเรียนในไฟล์', 'กรุณาให้คอลัมน์มีหัวตาราง เช่น รหัสนักเรียน, ชื่อ-นามสกุล, ห้อง');
        return;
      }

      state.students = imported;
      // อัปเดตชื่อนักเรียนในผลคะแนนเดิมที่เลขที่ตรงกัน
      state.results.forEach((r) => {
        const stu = lookupStudentById(r.studentId);
        if (stu) {
          r.studentName = stu.studentName;
          if (stu.classroom) r.classroom = stu.classroom;
        }
      });
      saveState();
      renderAnalyticsTab();
      toast('success', `นำเข้ารายชื่อนักเรียน ${imported.length} คนเรียบร้อย!`);
    } catch (err) {
      toast('error', 'นำเข้าไฟล์รายชื่อไม่สำเร็จ', err.message);
    }
  }

  function exportJSONBackup() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SmartOMR_Backup_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function importJSONBackup(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!Array.isArray(data.exams)) {
        throw new Error('โครงสร้างไฟล์สำรองไม่ถูกต้อง');
      }
      state = { ...createDefaultState(), ...data };
      saveState();
      syncGlobalExamSelectors();
      switchTab(activeTab);
      toast('success', 'กู้คืนข้อมูลจากไฟล์ JSON สำเร็จ!', `โหลด ${state.exams.length} ชุดข้อสอบ และ ${state.results.length} ผลคะแนน`);
    } catch (err) {
      toast('error', 'นำเข้าไฟล์ JSON ไม่สำเร็จ', err.message);
    }
  }

  // ==========================================================================
  // 7. Initialization
  // ==========================================================================
  function init() {
    if (typeof global.pdfjsLib !== 'undefined') {
      global.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }

    // Bind navigation
    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
    });

    // Bind exam selectors
    ['globalExamSelect', 'sheetExamSelect', 'scannerExamSelect', 'analyticsExamSelect'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', (e) => setActiveExam(e.target.value));
    });

    // Bind Exam Editor dynamic fields
    ['examTotalQInput', 'examChoicesInput', 'examChoiceStyleInput', 'examScorePerItemInput'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', renderAnswerKeyGrid);
    });

    const examForm = document.getElementById('examEditorForm');
    if (examForm) examForm.addEventListener('submit', saveExamFromEditor);

    const pdfInput = document.getElementById('examPdfFileInput');
    if (pdfInput) {
      pdfInput.addEventListener('change', (e) => {
        if (e.target.files[0]) handleExamPDFImport(e.target.files[0]);
        e.target.value = '';
      });
    }

    // Bind Sheet Designer controls
    ['sheetPaperSizeSelect', 'sheetOrgNameInput', 'sheetShowQRCheckbox'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', renderSheetTab);
    });
    const orgInput = document.getElementById('sheetOrgNameInput');
    if (orgInput) orgInput.value = state.settings.orgName || '';

    // Bind Scanner sliders & inputs
    const fillSlider = document.getElementById('fillThresholdSlider');
    const fillVal = document.getElementById('fillThresholdVal');
    if (fillSlider && fillVal) {
      fillSlider.addEventListener('input', () => { fillVal.textContent = `${fillSlider.value}%`; });
    }
    const offSlider = document.getElementById('adaptiveOffsetSlider');
    const offVal = document.getElementById('adaptiveOffsetVal');
    if (offSlider && offVal) {
      offSlider.addEventListener('input', () => { offVal.textContent = offSlider.value; });
    }

    const batchInput = document.getElementById('batchPhotoInput');
    if (batchInput) {
      batchInput.addEventListener('change', (e) => {
        if (e.target.files.length) handleBatchPhotoUpload(e.target.files);
        e.target.value = '';
      });
    }

    const overrideIdInput = document.getElementById('overrideStudentId');
    if (overrideIdInput) {
      overrideIdInput.addEventListener('input', (e) => {
        const stu = lookupStudentById(e.target.value);
        if (stu) {
          document.getElementById('overrideStudentName').value = stu.studentName;
          document.getElementById('overrideClassroom').value = stu.classroom || '';
        }
      });
    }

    // Bind Roster & Backup inputs
    const rosterInput = document.getElementById('studentRosterInput');
    if (rosterInput) {
      rosterInput.addEventListener('change', (e) => {
        if (e.target.files[0]) handleStudentRosterImport(e.target.files[0]);
        e.target.value = '';
      });
    }
    const jsonInput = document.getElementById('jsonBackupInput');
    if (jsonInput) {
      jsonInput.addEventListener('change', (e) => {
        if (e.target.files[0]) importJSONBackup(e.target.files[0]);
        e.target.value = '';
      });
    }

    syncGlobalExamSelectors();
    resetExamEditor();
    renderExamList();
    switchTab('exams');

    // เช็ก OpenCV.js เมื่อโหลดเสร็จแบบ async
    const cvPoll = setInterval(() => {
      if (global.OMREngine && global.OMREngine.checkOpenCVReady()) {
        clearInterval(cvPoll);
        if (activeTab === 'scanner') renderScannerTab();
      }
    }, 1000);
    setTimeout(() => clearInterval(cvPoll), 30000);
  }

  document.addEventListener('DOMContentLoaded', init);

  global.OMRApp = {
    normalizeThaiPDFText,
    parseSmartAnswerKey,
    switchTab,
    resetExamEditor,
    loadExamToEditor,
    setDraftAnswer,
    setDraftWeight,
    applySmartKeyImport,
    deleteExam,
    openExamInSheet,
    openExamInScanner,
    renderSheetTab,
    startScannerCameraUI,
    stopScannerCameraUI,
    captureAndGradeFromVideo,
    overrideAnswer,
    savePendingScanResult,
    deleteResult,
    triggerExportExcel,
    triggerExportCSV,
    exportJSONBackup
  };
})(typeof window !== 'undefined' ? window : globalThis);
