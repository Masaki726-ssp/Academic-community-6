# Smart OMR Studio — ระบบสร้างกระดาษคำตอบและตรวจข้อสอบ OMR ออนไลน์

เว็บแอปพลิเคชันแบบ **Serverless Static Web App** (Frontend ล้วน 100%) สำหรับสร้างกระดาษคำตอบมาตรฐาน A4/A5 สแกนตรวจข้อสอบผ่านกล้องมือถือหรืออัปโหลดรูปภาพแบบกลุ่ม และวิเคราะห์คุณภาพข้อสอบรายข้อ (ค่าความยากง่าย $p$ และค่าอำนาจจำแนก $r$) พร้อมส่งออกรายงาน Excel (`.xlsx`) และ CSV

ออกแบบให้สามารถอัปโหลดขึ้น **GitHub Pages** หรือ **Vercel** เพื่อใช้งานผ่าน HTTPS ได้ฟรีทันที เปิดกล้องหลังมือถือได้โดยไม่ติดปัญหา `Permission denied` จากการฝัง iframe

---

## โครงสร้างไฟล์โปรเจกต์

```text
omr-scanner-webapp/
├── index.html              # หน้าเว็บหลัก Single Page Application (Responsive)
├── css/
│   └── style.css           # ธีมสีแดง-เหลือง (Academic Red & Gold) + @media print A4/A5
├── js/
│   ├── app.js              # จัดการ State, LocalStorage, Smart Key Import (PDF/Text), JSON Backup
│   ├── sheet-generator.js  # สร้างกระดาษคำตอบ Vector SVG (A4/A5) + พิกัดมาตรฐาน OMR
│   ├── omr-engine.js       # กล้องสด 4-Corner Tracking, Auto-Scan, Perspective Warp, ตรวจวงกลม
│   └── analytics.js        # สถิติ (x̄, S.D.), กราฟ Chart.js, ค่า p/r, ส่งออก Excel/CSV
└── README.md               # คู่มือการติดตั้งและ Deploy
```

---

## ฟีเจอร์หลัก

1. **จัดการชุดข้อสอบและเฉลย (Exams & Answer Key)**
   - รองรับชุดข้อสอบไม่จำกัด (1–100 ข้อ, 4 หรือ 5 ตัวเลือก ก–จ / A–E, กำหนดน้ำหนักคะแนนรายข้อได้)
   - **Smart Answer Key Import:** อัปโหลดไฟล์ PDF เฉลย (รองรับรูปแบบ `โครงการสังคมวิชาการ` และแปลงฟอนต์ไทย PDF อัตโนมัติ) หรือวางข้อความเฉลย (`1.ก 2.ข`, `1) A`, `1-C`, `1ก2ข3ค`)
   - สำรองและย้ายข้อมูลระหว่างเครื่องด้วยปุ่ม **สำรอง JSON / นำเข้า JSON**

2. **ออกแบบและพิมพ์กระดาษคำตอบ (Answer Sheet Designer)**
   - รองรับ **A4 มาตรฐาน** (1 ใบต่อแผ่น) และ **A5 ประหยัดกระดาษ** (2 ใบต่อ 1 แผ่น A4 แนวนอน)
   - มีสี่เหลี่ยมสีดำทึบ 4 มุม (Corner Fiducial Markers + Quiet Zone), ช่องฝนรหัสนักเรียน 5 หลัก หรือเลขที่ 2 หลัก และ QR Code รหัสชุดข้อสอบ
   - พิกัดวงกลมคำนวณจาก `SheetGenerator.computeOMRLayout()` ชุดเดียวกับ `OMREngine` ทำให้ตรงกัน 100%

3. **สแกนและตรวจข้อสอบ OMR (Scanner & Grader)**
   - **โหมดกล้องสด (Live Camera):** เปิดกล้องหลังมือถือ ตรวจจับจุดมาร์ก 4 มุมแบบเรียลไทม์ วาดกรอบสีเขียวและสแกนอัตโนมัติเมื่อล็อกนิ่งครบ 3 เฟรม
   - **โหมดอัปโหลดหลายรูป (Batch Photo Upload):** เลือกภาพกระดาษคำตอบทีละหลายไฟล์เพื่อตรวจรวดเดียว
   - ดัดภาพตรงด้วย Perspective Transform (รองรับทั้ง OpenCV.js และ Canvas CV), แสดงภาพ Overlay (เขียว=ถูก, แดง=ผิด, น้ำเงิน=เฉลย, ส้ม=ฝนเกิน/ว่าง) และให้ครู **Manual Override** แก้ไขคำตอบหรือเลขที่ก่อนบันทึก

4. **รายงานผลและวิเคราะห์ข้อสอบ (Results & Analytics)**
   - นำเข้ารายชื่อนักเรียนจาก Excel/CSV เพื่อจับคู่กับรหัส/เลขที่อัตโนมัติ
   - แสดง $\bar{x}$, S.D., Max, Min, กราฟ Histogram, ค่าความยากง่าย ($p$), ค่าอำนาจจำแนก ($r$ แบบกลุ่มสูง-ต่ำ 27%) และการกระจายตัวลวง
   - ส่งออกรายงาน **Excel (`.xlsx`) แยก 2 ชีต** (สรุปคะแนนนักเรียน + วิเคราะห์ข้อสอบรายข้อ) และ **CSV (UTF-8 BOM)**

---

## วิธีอัปโหลดขึ้น GitHub และเปิดใช้งานผ่าน GitHub Pages

### วิธีที่ 1: อัปโหลดผ่านหน้าเว็บ GitHub (ง่ายที่สุด ไม่ต้องใช้คำสั่ง Git)
1. แตกไฟล์ `.zip` โปรเจกต์นี้ออกมาบนเครื่องของคุณ
2. เข้าสู่ระบบ GitHub กดปุ่ม **`+`** มุมขวาบน > **New repository**
3. ตั้งชื่อ Repository (เช่น `smart-omr-studio`) เลือกเป็น **Public** แล้วกด **Create repository**
4. กดลิงก์ **uploading an existing file** จากนั้นลากไฟล์ทั้งหมด (`index.html`, `README.md`, โฟลเดอร์ `css/` และ `js/`) มาวาง แล้วกด **Commit changes**
5. ไปที่แท็บ **Settings > Pages** ตรง **Branch** เลือก **`main`** โฟลเดอร์ **`/ (root)`** แล้วกด **Save**
6. รอ 1–2 นาที จะได้รับลิงก์ HTTPS เช่น `https://<username>.github.io/smart-omr-studio/` พร้อมเปิดกล้องสแกนบนมือถือได้ทันที

### วิธีที่ 2: Push ด้วยคำสั่ง Git (สำหรับนักพัฒนา)
```bash
git init
git add .
git commit -m "Initial commit: Smart OMR Studio"
git branch -M main
git remote add origin https://github.com/<username>/smart-omr-studio.git
git push -u origin main
```
จากนั้นเปิด GitHub Pages ที่ **Settings > Pages > Branch: main** หรือเชื่อมต่อ Repository นี้กับ **Vercel** (Import Project > Deploy โดยไม่ต้องตั้งค่า Build Command)
