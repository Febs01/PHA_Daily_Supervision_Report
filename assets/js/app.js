
/* Daily Security Supervision Report - Offline (No server)
   Saves data locally + optional File System Access API folder saving.
   PDF: via Print/Save as PDF from browser.
   Word: exports a .doc HTML document.
   Excel: exports .xls (HTML) + CSV (UTF-8 BOM).
*/

const DB_KEY = "dssr_db_v1";
const FOLDER_KEY = "dssr_folder_handle_v1";

const ROLES_AR = {
  system_manager: "مدير النظام",
  department_manager: "مدير الإدارة",
  section_supervisor: "مشرف القسم",
  shift_supervisor: "مشرف الوردية",
  user: "مستخدم"
};

const DAYS_AR = ["الأحد","الإثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"];

let state = {
  deviceId: null,
  currentReport: null,

  lang: "ar",
  session: null,
  folderHandle: null,
  db: null
};

function nowISODate(){
  const d = new Date();
  const tzOffset = d.getTimezoneOffset() * 60000;
  return new Date(d - tzOffset).toISOString().slice(0,10);
}
function dayNameAR(dateStr){
  const d = new Date(dateStr + "T00:00:00");
  return DAYS_AR[d.getDay()];
}
function uuid(){
  return "R-" + Math.random().toString(16).slice(2) + "-" + Date.now().toString(16);
}

function getDeviceId(){
  let id = localStorage.getItem("DSSR_DEVICE_ID");
  if(!id){
    id = "DEV-" + Math.random().toString(16).slice(2) + "-" + Date.now().toString(16);
    localStorage.setItem("DSSR_DEVICE_ID", id);
  }
  return id;
}

function addAudit(r, action, extra){
  r.audit = r.audit || [];
  r.audit.push({
    action,
    extra: extra || null,
    by: state.session?.username || "",
    role: state.session?.role || "",
    at: new Date().toISOString(),
    deviceId: state.deviceId || "",
    userAgent: navigator.userAgent || ""
  });
}


async function sha256(str){
  const data = new TextEncoder().encode(str);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
}

function toast(msg){
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(window.__toastT);
  window.__toastT = setTimeout(()=> el.style.display="none", 2200);
}

function loadDB(){
  const raw = localStorage.getItem(DB_KEY);
  if(raw){
    try { return JSON.parse(raw); } catch(e){}
  }
  return {
    users: [],
    reports: []
  };
}
function saveDB(){
  localStorage.setItem(DB_KEY, JSON.stringify(state.db));
}

function ensureDemoData(){
  if(state.db.users.length === 0){
    // Create default admin user with hashed password
    state.db.users.push({
      username: "admin",
      role: "system_manager",
      passHash: "__PENDING__"
    });
  }
}

async function finalizeDemoHashes(){
  const u = state.db.users.find(x=>x.username==="admin" && x.passHash==="__PENDING__");
  if(u){
    u.passHash = await sha256("admin123");
    saveDB();
  }
}

function setView(showLogin){
  document.getElementById("viewLogin").classList.toggle("hidden", !showLogin);
  document.getElementById("viewApp").classList.toggle("hidden", showLogin);
}

function setTab(tab){
  document.querySelectorAll(".tab").forEach(b=> b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll("[data-view]").forEach(s=> s.classList.toggle("hidden", s.dataset.view !== tab));
  document.getElementById("viewPreview").classList.add("hidden");
  if(tab==="newreport" && typeof updateWorkflowUI==="function") updateWorkflowUI();
  if(tab==="reports" && typeof renderAuditLog==="function") renderAuditLog(state.currentReport);
}

function canManageUsers(role){
  return role === "system_manager" || role === "department_manager";
}

function roleLabel(role){ return ROLES_AR[role] || role; }

function shiftLabel(shift){
  if(shift==="A") return "Shift A (صباحي 6ص – 2م)";
  if(shift==="B") return "Shift B (مسائي 2م – 10م)";
  if(shift==="C") return "Shift C (ليلي 10م – 6ص)";
  return shift;
}

function monthKey(dateStr){
  return dateStr.slice(0,7); // YYYY-MM
}

function filterReports({from,to,shift}){
  return state.db.reports.filter(r=>{
    if(from && r.date < from) return false;
    if(to && r.date > to) return false;
    if(shift && r.shift !== shift) return false;
    return true;
  }).sort((a,b)=> (a.date+a.shift).localeCompare(b.date+b.shift));
}


/* ===== Approval, Rejection, Return & Audit Lock ===== */
function canApprove(role){
  return role === "system_manager" || role === "department_manager" || role === "section_supervisor";
}
function isLocked(r){
  if(!r) return false;
  if(r.status === "returned") return false;
  return (r.status === "submitted" || r.status === "approved" || r.status === "rejected");
}
function canEditCurrent(){
  const r = state.currentReport;
  if(!r) return true;
  if(!isLocked(r)) return true;
  if(r.status === "returned"){
    return state.session?.role === "shift_supervisor" || state.session?.role === "system_manager";
  }
  return false;
}
function setFormDisabled(disabled){
  document.querySelectorAll('#viewApp [data-view="newreport"] input, #viewApp [data-view="newreport"] textarea, #viewApp [data-view="newreport"] select')
    .forEach(el=>{
      if(el.id === "approverSigFile") return;
      el.disabled = !!disabled;
    });
}
function updateWorkflowUI(){
  const pill = document.getElementById("reportStatusPill");
  const lockPill = document.getElementById("reportLockPill");
  const hint = document.getElementById("workflowHint");
  const r = state.currentReport;

  const status = r?.status || "draft";
  const map = {
    draft:"مسودة",
    submitted:"مُرسل للاعتماد",
    returned:"مُعاد لمشرف الوردية",
    rejected:"مرفوض",
    approved:"معتمد نهائيًا"
  };
  if(pill) pill.textContent = map[status] || status;
  const locked = r ? isLocked(r) : false;
  if(lockPill) lockPill.textContent = locked ? "مقفول" : "غير مقفول";

  const role = state.session?.role || "user";
  const approver = canApprove(role);

  const btnSubmit = document.getElementById("btnSubmitReport");
  const btnApprove = document.getElementById("btnApproveReport");
  const btnReject = document.getElementById("btnRejectReport");
  const btnReturn = document.getElementById("btnReturnReport");

  if(!btnSubmit) return;

  btnSubmit.disabled = false;
  btnApprove.disabled = true;
  btnReject.disabled = true;
  btnReturn.disabled = true;

  if(!r){
    if(hint) hint.textContent = "احفظ التقرير ثم أرسله للاعتماد.";
    btnSubmit.disabled = true;
    setFormDisabled(false);
    return;
  }

  const editable = canEditCurrent();
  setFormDisabled(!editable);

  if(status === "draft" || status === "returned"){
    if(hint) hint.textContent = "بعد اكتمال البيانات اضغط إرسال للاعتماد.";
    btnSubmit.disabled = false;
  }
  if(status === "submitted"){
    if(hint) hint.textContent = approver ? "يمكنك الاعتماد النهائي أو الرفض أو الإعادة لمشرف الوردية." : "بانتظار اعتماد المعتمد.";
    btnSubmit.disabled = true;
    btnApprove.disabled = !approver;
    btnReject.disabled = !approver;
    btnReturn.disabled = !approver;
  }
  if(status === "rejected"){
    if(hint) hint.textContent = approver ? "التقرير مرفوض. يمكنك إعادته لمشرف الوردية للتعديل." : "التقرير مرفوض. انتظر الإعادة للتعديل.";
    btnSubmit.disabled = true;
    btnReturn.disabled = !approver;
  }
  if(status === "approved"){
    if(hint) hint.textContent = "التقرير معتمد نهائيًا ومقفول.";
    btnSubmit.disabled = true;
  }
}

function submitReport(r){
  r.status = "submitted";
  r.submittedAt = new Date().toISOString();
  addAudit(r, "SUBMIT", null);
  saveDB();
  if(base){
    r.status = base.status;
    r.submittedAt = base.submittedAt;
    r.rejectedAt = base.rejectedAt;
    r.rejectReason = base.rejectReason;
    r.returnedAt = base.returnedAt;
    r.returnNotes = base.returnNotes;
    r.approved = base.approved;
    r.approvedAt = base.approvedAt;
    r.approver = base.approver || r.approver;
    r.audit = base.audit || r.audit;
  }
  return r;
}
function approveReport(r){
  r.status = "approved";
  r.approved = true;
  r.approvedAt = new Date().toISOString();
  addAudit(r, "APPROVE", null);
  saveDB();
  if(base){
    r.status = base.status;
    r.submittedAt = base.submittedAt;
    r.rejectedAt = base.rejectedAt;
    r.rejectReason = base.rejectReason;
    r.returnedAt = base.returnedAt;
    r.returnNotes = base.returnNotes;
    r.approved = base.approved;
    r.approvedAt = base.approvedAt;
    r.approver = base.approver || r.approver;
    r.audit = base.audit || r.audit;
  }
  return r;
}
function rejectReport(r, reason){
  r.status = "rejected";
  r.rejectedAt = new Date().toISOString();
  r.rejectReason = reason || "";
  addAudit(r, "REJECT", {reason:r.rejectReason});
  saveDB();
  if(base){
    r.status = base.status;
    r.submittedAt = base.submittedAt;
    r.rejectedAt = base.rejectedAt;
    r.rejectReason = base.rejectReason;
    r.returnedAt = base.returnedAt;
    r.returnNotes = base.returnNotes;
    r.approved = base.approved;
    r.approvedAt = base.approvedAt;
    r.approver = base.approver || r.approver;
    r.audit = base.audit || r.audit;
  }
  return r;
}
function returnToShiftSupervisor(r, notes){
  r.status = "returned";
  r.returnedAt = new Date().toISOString();
  r.returnNotes = notes || "";
  addAudit(r, "RETURN", {notes:r.returnNotes});
  saveDB();
  if(base){
    r.status = base.status;
    r.submittedAt = base.submittedAt;
    r.rejectedAt = base.rejectedAt;
    r.rejectReason = base.rejectReason;
    r.returnedAt = base.returnedAt;
    r.returnNotes = base.returnNotes;
    r.approved = base.approved;
    r.approvedAt = base.approvedAt;
    r.approver = base.approver || r.approver;
    r.audit = base.audit || r.audit;
  }
  return r;
}


/* ===== Folder handle ===== */
async function loadFolderHandle(){
  const raw = localStorage.getItem(FOLDER_KEY);
  if(!raw) return null;
  try{
    const handle = await window.navigator.storage.getDirectory?.(); // just to check availability
  }catch(e){}
  // In Chrome, handles can't be revived from JSON; we store via structured clone using IndexedDB normally.
  // For simplicity, we ask user to pick folder each session if needed.
  return null;
}

async function pickFolder(){
  if(!window.showDirectoryPicker){
    toast("المتصفح لا يدعم اختيار مجلد. سيتم الحفظ داخل المتصفح فقط.");
    return null;
  }
  const handle = await window.showDirectoryPicker({mode:"readwrite"});
  state.folderHandle = handle;
  document.getElementById("folderStatus").textContent = "مجلد محفوظ: " + (handle.name || "Selected");
  toast("تم اختيار مجلد الحفظ");
  return handle;
}

function clearFolder(){
  state.folderHandle = null;
  document.getElementById("folderStatus").textContent = "لم يتم اختيار مجلد";
  toast("تم إلغاء ربط المجلد");
}

/* ===== Build dynamic rows ===== */
function initTruckRows(){
  const tbody = document.getElementById("truckRows");
  tbody.innerHTML = "";
  for(let i=0;i<3;i++){
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><input class="inp" data-k="cargo_${i}" /></td>
      <td><input class="inp" data-k="vendor_${i}" /></td>
      <td><input class="inp" data-k="inTime_${i}" placeholder="مثال: 09:15" /></td>
      <td>
        <label style="display:inline-flex;gap:6px;align-items:center;margin-inline-end:10px">
          <input type="radio" name="papers_${i}" value="yes" checked> نعم
        </label>
        <label style="display:inline-flex;gap:6px;align-items:center">
          <input type="radio" name="papers_${i}" value="no"> لا
        </label>
      </td>
      <td><input class="inp" data-k="truckNote_${i}" /></td>
    `;
    tbody.appendChild(tr);
  }
}

const CUSTODY_ITEMS = [
  "سيارة دورية",
  "جهاز حاسب آلي الكاميرا",
  "ريموت البوابة",
  "مفاتيح المكتب",
  "أجهزة البرافو مع الشواحن"
];

function initCustodyRows(){
  const tbody = document.getElementById("custodyRows");
  tbody.innerHTML = "";
  CUSTODY_ITEMS.forEach((name, i)=>{
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${name}</td>
      <td style="text-align:center"><input type="radio" name="cust_${i}" value="ok" checked></td>
      <td style="text-align:center"><input type="radio" name="cust_${i}" value="bad"></td>
      <td style="text-align:center"><input type="radio" name="cust_${i}" value="none"></td>
      <td><input class="inp" data-k="custNote_${i}" /></td>
    `;
    tbody.appendChild(tr);
  });
}

/* ===== Collect form ===== */
function formToReport(){
  if(state.currentReport && state.currentReport.approved){
    toast('التقرير معتمد ومقفول (Audit Lock)');
    return state.currentReport;
  }

    const base = state.currentReport ? state.currentReport : null;
  const date = document.getElementById("fDate").value || nowISODate();
  const shift = document.getElementById("fShift").value;
  const day = dayNameAR(date);

  const trucks = [];
  document.querySelectorAll("#truckRows tr").forEach((tr,i)=>{
    const cargo = tr.querySelector(`[data-k="cargo_${i}"]`).value.trim();
    const vendor = tr.querySelector(`[data-k="vendor_${i}"]`).value.trim();
    const inTime = tr.querySelector(`[data-k="inTime_${i}"]`).value.trim();
    const papers = tr.querySelector(`input[name="papers_${i}"]:checked`)?.value === "yes";
    const note = tr.querySelector(`[data-k="truckNote_${i}"]`).value.trim();
    trucks.push({cargo,vendor,inTime,papers,note});
  });

  const custody = CUSTODY_ITEMS.map((name,i)=>({
    item:name,
    status: document.querySelector(`input[name="cust_${i}"]:checked`)?.value || "ok",
    note: document.querySelector(`[data-k="custNote_${i}"]`).value.trim()
  }));

  const r = {
    status:'draft',
    submittedAt:null,
    rejectedAt:null,
    rejectReason:null,
    returnedAt:null,
    returnNotes:null,
    approved:false,
    approvedAt:null,
    approver:{name:'فيصل بن عبدالعزيز العمار', title:'مشرف عام الأمن', signatureImg:null},

    id: base?.id || uuid(),
    createdAt: base?.createdAt || new Date().toISOString(),
    date,
    day,
    shift,
    trucks,
    custody,
    custodyOther: document.getElementById("fCustodyOther").value.trim(),
    siteNotes: document.getElementById("siteNotes").value.trim(),
    attendanceNotes: document.getElementById("attendanceNotes").value.trim(),
    guardActual: +document.getElementById("guardActual").value || 0,
    guardPresent: +document.getElementById("guardPresent").value || 0,
    guardRest: +document.getElementById("guardRest").value || 0,
    guardAbsent: +document.getElementById("guardAbsent").value || 0,
    guardWithdraw: +document.getElementById("guardWithdraw").value || 0,
    substitute: {
      name: document.getElementById("subName").value.trim(),
      sign: document.getElementById("subSign").value.trim(),
      approve: document.getElementById("subApprove").value.trim()
    },
    incidents: {
      violence: document.getElementById("iViolence").checked,
      threat: document.getElementById("iThreat").checked,
      other: document.getElementById("iOtherChk").checked,
      otherText: document.getElementById("iOtherTxt").value.trim()
    },
    patrolNote: document.getElementById("patrolNote").value.trim(),
    performance: {
      coop: document.getElementById("pCoop").checked,
      disc: document.getElementById("pDisc").checked,
      good: document.getElementById("pGood").checked,
      other: document.getElementById("pOther").value.trim()
    },
    entry: {
      workId: document.getElementById("eWorkId").checked,
      visitors: document.getElementById("eVisitors").checked,
      vehicle: document.getElementById("eVehicle").checked,
      devices: document.getElementById("eDevices").checked
    },
    signatures: {
      shiftSupervisor: document.getElementById("shiftSupervisor").value.trim(),
      shiftSupervisorSign: document.getElementById("shiftSupervisorSign").value.trim(),
      secSupervisor: document.getElementById("secSupervisor").value.trim(),
      secSupervisorSign: document.getElementById("secSupervisorSign").value.trim(),
      secDeptAck: document.getElementById("secDeptAck").value.trim()
    },
    createdBy: base?.createdBy || (state.session?.username || ""),
    audit: base?.audit || []
  };

  if(base){
    r.status = base.status;
    r.submittedAt = base.submittedAt;
    r.rejectedAt = base.rejectedAt;
    r.rejectReason = base.rejectReason;
    r.returnedAt = base.returnedAt;
    r.returnNotes = base.returnNotes;
    r.approved = base.approved;
    r.approvedAt = base.approvedAt;
    r.approver = base.approver || r.approver;
    r.audit = base.audit || r.audit;
  }
  return r;
}

/* ===== Render printable (identical structure) ===== */
function statusAR(s){
  if(s==="ok") return "سليم";
  if(s==="bad") return "غير سليم";
  if(s==="none") return "لا يوجد";
  return s;
}
function papersAR(b){ return b ? "نعم" : "لا"; }

function renderPrintable(r){
  const printedAt = new Date();
  const pad = (n)=> String(n).padStart(2,"0");
  const printedStr = `${printedAt.getFullYear()}-${pad(printedAt.getMonth()+1)}-${pad(printedAt.getDate())} ${pad(printedAt.getHours())}:${pad(printedAt.getMinutes())}`;

  const shiftTimes = {
    A:"صباحي (6 ص – 2 م)",
    B:"مسائي (2 م – 10 م)",
    C:"ليلي (10 م – 6 ص)"
  };

  const truckRows = r.trucks.map(t=>`
    <tr>
      <td>${escapeHtml(t.cargo)}</td>
      <td>${escapeHtml(t.vendor)}</td>
      <td>${escapeHtml(t.inTime)}</td>
      <td style="text-align:center">${papersAR(t.papers)} ${t.papers? '◉':'○'} / ${!t.papers? '◉':'○'} </td>
      <td>${escapeHtml(t.note)}</td>
    </tr>
  `).join("");

  const custodyRows = r.custody.map(c=>`
    <tr>
      <td>${escapeHtml(c.item)}</td>
      <td style="text-align:center">${c.status==="ok"?"◉":"○"}</td>
      <td style="text-align:center">${c.status==="bad"?"◉":"○"}</td>
      <td style="text-align:center">${c.status==="none"?"◉":"○"}</td>
      <td>${escapeHtml(c.note)}</td>
    </tr>
  `).join("");

  const perf = r.performance;
  const inc = r.incidents;
  const entry = r.entry;

  const html = `
  <div class="paper" id="paperReport">
    <div class="headgrid">
      <div class="box right">
        <div><b>الإدارة التنفيذية للمشاريع والشؤون الهندسية</b></div>
        <div><b>إدارة الأمن والسلامة</b></div>
      </div>

      <div class="center">
        <div class="logo-row">
          <img src="assets/assets/logo.svg" alt="Logo" style="height:52px" />
        </div>
        <h1>تقرير الإشراف الأمني اليومي بهيئة الصحة العامة (وقاية)</h1>
      </div>

      <div class="box">
        <div><b>اليوم:</b> ${escapeHtml(r.day)}</div>
        <div><b>التاريخ:</b> ${escapeHtml(r.date)}</div>
      </div>
    </div>

    <div class="shiftrow">
      <label><span>${r.shift==="A"?"☑":"☐"}</span> ${shiftTimes.A}</label>
      <label><span>${r.shift==="B"?"☑":"☐"}</span> ${shiftTimes.B}</label>
      <label><span>${r.shift==="C"?"☑":"☐"}</span> ${shiftTimes.C}</label>
    </div>

    <div class="section-title">تفتيش الشاحنات عند بوابة الدخول الرئيسية:</div>
    <table>
      <thead>
        <tr>
          <th>نوع الحمولة</th>
          <th>الشركة الموردة</th>
          <th>وقت الدخول</th>
          <th>هل توجد أوراق رسمية</th>
          <th>ملاحظات</th>
        </tr>
      </thead>
      <tbody>${truckRows}</tbody>
    </table>

    <div class="twoCols">
      <div>
        <div class="section-title">العهدة</div>
        <table>
          <thead>
            <tr>
              <th>العهدة</th>
              <th>سليم</th>
              <th>غير سليم</th>
              <th>لا يوجد</th>
              <th>ملاحظات</th>
            </tr>
          </thead>
          <tbody>${custodyRows}</tbody>
        </table>
        <div style="font-size:12px;margin-top:6px"><b>أخرى:</b> ${escapeHtml(r.custodyOther)}</div>
      </div>

      <div>
        <div class="section-title">مستوى أداء أفراد الحراسات الأمنية</div>
        <div style="font-size:12px;line-height:1.8">
          <div>${perf.coop?"☑":"☐"} متعاون</div>
          <div>${perf.disc?"☑":"☐"} منضبط</div>
          <div>${perf.good?"☑":"☐"} جيد</div>
          <div>أخرى: ${escapeHtml(perf.other)}</div>
        </div>

        <div class="section-title" style="margin-top:10px">الحوادث الأمنية</div>
        <div style="font-size:12px;line-height:1.8">
          <div>${inc.violence?"☑":"☐"} عنف / اعتداء</div>
          <div>${inc.threat?"☑":"☐"} تهديد أمني</div>
          <div>${inc.other?"☑":"☐"} أخرى: ${escapeHtml(inc.otherText)}</div>
        </div>

        <div style="font-size:12px;margin-top:8px"><b>الدورية الأمنية تقوم بمهامها الميدانية داخل وخارج المركز:</b> ${escapeHtml(r.patrolNote)}</div>
      </div>
    </div>

    <div class="threeCols" style="margin-top:10px">
      <div>
        <div class="section-title">ملاحظات الموقع:</div>
        <div style="white-space:pre-wrap;font-size:12px;border:1px solid var(--paperline);padding:8px;min-height:90px">${escapeHtml(r.siteNotes)}</div>
      </div>
      <div>
        <div class="section-title">ملاحظات الحضور:</div>
        <div style="white-space:pre-wrap;font-size:12px;border:1px solid var(--paperline);padding:8px;min-height:90px">${escapeHtml(r.attendanceNotes)}</div>
      </div>
      <div>
        <div class="section-title">تحضير أفراد الحراسات الأمنية</div>
        <table>
          <tbody>
            <tr><th>العدد الفعلي بالوردية</th><td style="text-align:center">${r.guardActual}</td></tr>
            <tr><th>الحضور</th><td style="text-align:center">${r.guardPresent}</td></tr>
            <tr><th>الراحة</th><td style="text-align:center">${r.guardRest}</td></tr>
            <tr><th>الغياب</th><td style="text-align:center">${r.guardAbsent}</td></tr>
            <tr><th>الانسحاب</th><td style="text-align:center">${r.guardWithdraw}</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="section-title">توفير البديل في الحالة الخاصة:</div>
    <table>
      <thead>
        <tr><th>اسم البديل</th><th>التوقيع</th><th>اعتماد المشرف العام</th></tr>
      </thead>
      <tbody>
        <tr>
          <td>${escapeHtml(r.substitute.name)}</td>
          <td>${escapeHtml(r.substitute.sign)}</td>
          <td>${escapeHtml(r.substitute.approve)}</td>
        </tr>
      </tbody>
    </table>

    <div class="section-title">تطبيق إجراءات الدخول</div>
    <div style="font-size:12px;line-height:1.9">
      <div>${entry.workId?"☑":"☐"} يتم التأكد من بطاقة العمل</div>
      <div>${entry.visitors?"☑":"☐"} يتم تسجيل الزوار بالسجل المخصص</div>
      <div>${entry.vehicle?"☑":"☐"} تسجيل بيانات المركبة في حال السماح لها بالدخول</div>
      <div>${entry.devices?"☑":"☐"} التأكد من الأجهزة الشخصية (البتوب- كاميرات- أيباد)</div>
    </div>

    <div class="paperline"></div>
    <div class="siggrid">
      <div class="sigbox">
        <b>مشرف الوردية:</b> ${escapeHtml(r.signatures.shiftSupervisor)}<br>
        <b>التوقيع:</b> ${escapeHtml(r.signatures.shiftSupervisorSign)}
      </div>
      <div class="sigbox">
        <b>مشرف الأمن:</b> ${escapeHtml(r.signatures.secSupervisor)}<br>
        <b>التوقيع:</b> ${escapeHtml(r.signatures.secSupervisorSign)}
      </div>
      <div class="sigbox">
        <b>إدارة الأمن والسلامة - إطلاع:</b> ${escapeHtml(r.signatures.secDeptAck)}
      </div>
    </div>

    
    <div class="footerstrip">
      <div class="muted" style="font-size:12px">تاريخ ووقت الطباعة: ${printedStr}</div>
      <div style="display:flex;align-items:center;gap:10px">
        ${r.status==="approved" ? `
          <div class="stamp">
            APPROVED BY<br>
            ${r.approver?.name || ""}<br>
            ${r.approver?.title || ""}<br>
            تاريخ الاعتماد: ${(r.approvedAt||"").slice(0,10)}
          </div>` : ``}
        ${r.status==="rejected" ? `
          <div class="stamp" style="border-color:#b91c1c;color:#b91c1c;transform:rotate(2deg)">
            REJECTED<br>
            السبب: ${escapeHtml(r.rejectReason||"")}
          </div>` : ``}
      </div>
    </div>

    <div class="paperline"></div>
    <div class="section-title">توقيع المعتمد داخل مربع توقيع رسمي</div>
    <div class="sigbox" style="min-height:120px;display:flex;align-items:center;justify-content:center">
      ${r.approver?.signatureImg ? `<img src="${r.approver.signatureImg}" alt="Signature" style="max-height:110px;max-width:100%;object-fit:contain">`
        : `<span style="color:#6b7280;font-size:12px">لا يوجد توقيع محفوظ</span>`}
    </div>

  </div>`;
  return html;
}

function escapeHtml(s){
  return (s||"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}

/* ===== Save to folder ===== */
async function writeFileToHandle(dirHandle, filename, content, isBinary=false){
  const fileHandle = await dirHandle.getFileHandle(filename, {create:true});
  const writable = await fileHandle.createWritable();
  if(isBinary) await writable.write(content);
  else await writable.write(new Blob([content], {type:"text/plain;charset=utf-8"}));
  await writable.close();
}

async function ensureDir(root, name){
  const handle = await root.getDirectoryHandle(name, {create:true});
  return handle;
}

function reportFileBase(r){
  // Daily_Supervision_YYYY-MM-DD_ShiftA_1234
  const suffix = r.id.split("-")[1] || "0000";
  return `Daily_Supervision_${r.date}_Shift${r.shift}_${suffix}`;
}

async function saveReportFiles(r){
  if(!state.folderHandle){
    toast("لم يتم اختيار مجلد. سيتم حفظ البيانات داخل المتصفح فقط.");
    return;
  }
  const month = monthKey(r.date); // YYYY-MM
  const root = state.folderHandle;

  const monthDir = await ensureDir(root, month);
  const shiftDir = await ensureDir(monthDir, `Shift_${r.shift}`);
  const baseName = reportFileBase(r);

  // JSON record
  await writeFileToHandle(shiftDir, `${baseName}.json`, JSON.stringify(r, null, 2));

  // Printable HTML
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${baseName}</title>
    <link rel="stylesheet" href="../_style.css"></head><body>${renderPrintable(r)}</body></html>`;
  // write style file once per month
  const styleHandle = await monthDir.getFileHandle("_style.css", {create:true});
  const styleFile = await styleHandle.getFile();
  if(styleFile.size === 0){
    // write minimal print CSS for standalone report
    const css = `
      body{margin:18px;font-family:Arial,Helvetica,sans-serif}
      .paper{max-width:900px;margin:0 auto}
      @media print {.stamp{display:inline-block}}
    `;
    const w = await styleHandle.createWritable();
    await w.write(new Blob([css], {type:"text/css;charset=utf-8"}));
    await w.close();
  }
  await writeFileToHandle(shiftDir, `${baseName}.html`, html);

  // Word (.doc) HTML wrapper
  const wordHtml = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"></head><body>${renderPrintable(r)}</body></html>`;
  await writeFileToHandle(shiftDir, `${baseName}.doc`, wordHtml);

  // Append month register CSV
  const csv = buildCSV([r]);
  const regName = `Monthly_Register_${month}.csv`;
  // read existing
  let existing = "";
  try{
    const regHandle = await monthDir.getFileHandle(regName);
    const f = await regHandle.getFile();
    existing = await f.text();
  }catch(e){}
  // if empty, write header
  let out = existing;
  if(!existing){
    out = csv;
  }else{
    // remove header from new csv
    const lines = csv.split("\n");
    out = existing.trimEnd() + "\n" + lines.slice(1).join("\n");
  }
  await writeFileToHandle(monthDir, regName, out);

  toast(`تم حفظ ملفات التقرير داخل ${month}/Shift_${r.shift}`);
}

/* ===== Export helpers ===== */
function buildFlatRows(reports){
  return reports.map(r=>({
    id: r.id,
    date: r.date,
    day: r.day,
    shift: r.shift,
    shift_label: shiftLabel(r.shift),
    shiftSupervisor: r.signatures.shiftSupervisor,
    createdBy: r.createdBy,
    guardActual: r.guardActual,
    guardPresent: r.guardPresent,
    guardRest: r.guardRest,
    guardAbsent: r.guardAbsent,
    guardWithdraw: r.guardWithdraw,
    incidents: [
      r.incidents.violence ? "عنف/اعتداء" : "",
      r.incidents.threat ? "تهديد أمني" : "",
      (r.incidents.other ? ("أخرى:" + (r.incidents.otherText||"")) : "")
    ].filter(Boolean).join(" | "),
    siteNotes: r.siteNotes.replaceAll("\n"," | "),
    attendanceNotes: r.attendanceNotes.replaceAll("\n"," | ")
  }));
}

function buildCSV(reports){
  const rows = buildFlatRows(reports);
  const headers = Object.keys(rows[0] || {
    id:"",date:"",day:"",shift:"",shift_label:"",shiftSupervisor:"",createdBy:""
  });
  const esc = (v)=>{
    const s = String(v ?? "");
    if(/[,"\n]/.test(s)) return `"${s.replaceAll('"','""')}"`;
    return s;
  };
  const lines = [];
  lines.push(headers.map(esc).join(","));
  rows.forEach(r=>{
    lines.push(headers.map(h=>esc(r[h])).join(","));
  });
  // UTF-8 BOM
  return "\uFEFF" + lines.join("\n");
}

function buildXLS(reports, title){
  // Excel HTML file (saved as .xls)
  const rows = buildFlatRows(reports);
  const headers = Object.keys(rows[0] || {id:"",date:"",day:"",shift:""});
  const th = headers.map(h=>`<th>${escapeHtml(h)}</th>`).join("");
  const trs = rows.map(r=>`<tr>${headers.map(h=>`<td>${escapeHtml(r[h])}</td>`).join("")}</tr>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <table border="1"><caption>${escapeHtml(title||"Reports")}</caption>
      <thead><tr>${th}</tr></thead><tbody>${trs}</tbody>
    </table></body></html>`;
}

function downloadText(filename, content, mime="text/plain;charset=utf-8"){
  const blob = new Blob([content], {type:mime});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(()=> URL.revokeObjectURL(a.href), 2000);
}

/* ===== UI bind ===== */
function updateWhoami(){
  const w = document.getElementById("whoami");
  if(!state.session){ w.textContent = ""; return; }
  w.textContent = `${state.session.username} • ${roleLabel(state.session.role)}`;
}

function updateKpis(){
  const today = nowISODate();
  const m = today.slice(0,7);
  const y = today.slice(0,4);
  const reps = state.db.reports;
  document.getElementById("kpiToday").textContent = reps.filter(r=>r.date===today).length;
  document.getElementById("kpiMonth").textContent = reps.filter(r=>r.date.startsWith(m)).length;
  document.getElementById("kpiYear").textContent = reps.filter(r=>r.date.startsWith(y)).length;
}

function renderReportsTable(){
  const from = document.getElementById("filterFrom").value;
  const to = document.getElementById("filterTo").value;
  const shift = document.getElementById("filterShift").value;

  const list = filterReports({from,to,shift});
  const tbody = document.getElementById("reportsTable");
  tbody.innerHTML = "";
  list.forEach(r=>{
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${r.date}</td>
      <td>${r.day}</td>
      <td>${r.shift}</td>
      <td>${escapeHtml(r.signatures.shiftSupervisor||"")}</td>
      <td class="no-print">
        <button class="btn btn-small" data-act="view" data-id="${r.id}">عرض</button>
        <button class="btn btn-small btn-danger" data-act="del" data-id="${r.id}">حذف</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll("button").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      const id = btn.dataset.id;
      const act = btn.dataset.act;
      const r = state.db.reports.find(x=>x.id===id);
      if(!r) return;
      if(act==="view"){
        loadReportToForm(r);
        setTab("newreport");
      }else if(act==="del"){
        if(r.status==="approved"){ alert("لا يمكن حذف تقرير معتمد"); return; }
        if(!confirm("حذف التقرير؟")) return;
        state.db.reports = state.db.reports.filter(x=>x.id!==id);
        saveDB();
        updateKpis();
        renderReportsTable();
        toast("تم حذف التقرير");
      }
    });
  });
}

function renderUsersTable(){
  const tbody = document.getElementById("usersTable");
  tbody.innerHTML = "";
  state.db.users.sort((a,b)=>a.username.localeCompare(b.username)).forEach(u=>{
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(u.username)}</td>
      <td>${escapeHtml(roleLabel(u.role))}</td>
      <td class="no-print">
        <button class="btn btn-small btn-danger" data-u="${u.username}">حذف</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll("button").forEach(b=>{
    b.addEventListener("click", async ()=>{
      const uname = b.dataset.u;
      if(uname==="admin"){ alert("لا يمكن حذف admin"); return; }
      if(!confirm("حذف المستخدم؟")) return;
      state.db.users = state.db.users.filter(x=>x.username!==uname);
      saveDB();
      renderUsersTable();
      toast("تم حذف المستخدم");
    });
  });
}

function enforceRoleUI(){
  const role = state.session?.role || "user";
  const tabUsers = document.getElementById("tabUsers");
  tabUsers.style.display = canManageUsers(role) ? "" : "none";
  document.getElementById("userPermHint").textContent = canManageUsers(role) ? "يمكنك إضافة/حذف المستخدمين" : "ليس لديك صلاحية إدارة المستخدمين";
}


function setSigPreview(dataUrl){
  const box = document.getElementById("sigPreviewBox");
  if(!box) return;
  box.innerHTML = "";
  if(dataUrl){
    const img = document.createElement("img");
    img.src = dataUrl;
    img.style.maxHeight = "80px";
    img.style.maxWidth = "100%";
    img.style.objectFit = "contain";
    box.appendChild(img);
  }else{
    const span = document.createElement("span");
    span.className = "smallnote";
    span.textContent = "لا يوجد توقيع بعد";
    box.appendChild(span);
  }
}

function loadReportToForm(r){
  state.currentReport = r;

  document.getElementById("fDate").value = r.date;
  document.getElementById("fDay").value = r.day;
  document.getElementById("fShift").value = r.shift;

  document.querySelectorAll("#truckRows tr").forEach((tr,i)=>{
    tr.querySelector(`[data-k="cargo_${i}"]`).value = r.trucks?.[i]?.cargo || "";
    tr.querySelector(`[data-k="vendor_${i}"]`).value = r.trucks?.[i]?.vendor || "";
    tr.querySelector(`[data-k="inTime_${i}"]`).value = r.trucks?.[i]?.inTime || "";
    const papers = r.trucks?.[i]?.papers ? "yes" : "no";
    const radio = tr.querySelector(`input[name="papers_${i}"][value="${papers}"]`);
    if(radio) radio.checked = true;
    tr.querySelector(`[data-k="truckNote_${i}"]`).value = r.trucks?.[i]?.note || "";
  });

  r.custody?.forEach((c,i)=>{
    const radio = document.querySelector(`input[name="cust_${i}"][value="${c.status}"]`);
    if(radio) radio.checked = true;
    const note = document.querySelector(`[data-k="custNote_${i}"]`);
    if(note) note.value = c.note || "";
  });
  document.getElementById("fCustodyOther").value = r.custodyOther || "";

  document.getElementById("siteNotes").value = r.siteNotes || "";
  document.getElementById("attendanceNotes").value = r.attendanceNotes || "";
  document.getElementById("guardActual").value = r.guardActual || 0;
  document.getElementById("guardPresent").value = r.guardPresent || 0;
  document.getElementById("guardRest").value = r.guardRest || 0;
  document.getElementById("guardAbsent").value = r.guardAbsent || 0;
  document.getElementById("guardWithdraw").value = r.guardWithdraw || 0;

  document.getElementById("subName").value = r.substitute?.name || "";
  document.getElementById("subSign").value = r.substitute?.sign || "";
  document.getElementById("subApprove").value = r.substitute?.approve || "";

  document.getElementById("iViolence").checked = !!r.incidents?.violence;
  document.getElementById("iThreat").checked = !!r.incidents?.threat;
  document.getElementById("iOtherChk").checked = !!r.incidents?.other;
  document.getElementById("iOtherTxt").value = r.incidents?.otherText || "";
  document.getElementById("patrolNote").value = r.patrolNote || "";

  document.getElementById("pCoop").checked = !!r.performance?.coop;
  document.getElementById("pDisc").checked = !!r.performance?.disc;
  document.getElementById("pGood").checked = !!r.performance?.good;
  document.getElementById("pOther").value = r.performance?.other || "";

  document.getElementById("eWorkId").checked = !!r.entry?.workId;
  document.getElementById("eVisitors").checked = !!r.entry?.visitors;
  document.getElementById("eVehicle").checked = !!r.entry?.vehicle;
  document.getElementById("eDevices").checked = !!r.entry?.devices;

  document.getElementById("shiftSupervisor").value = r.signatures?.shiftSupervisor || "";
  document.getElementById("shiftSupervisorSign").value = r.signatures?.shiftSupervisorSign || "";
  document.getElementById("secSupervisor").value = r.signatures?.secSupervisor || "";
  document.getElementById("secSupervisorSign").value = r.signatures?.secSupervisorSign || "";
  document.getElementById("secDeptAck").value = r.signatures?.secDeptAck || "";

  setSigPreview(r.approver?.signatureImg || null);
  updateWorkflowUI();
}


/* ===== Preview & Print ===== */
function showPreview(r){
  const area = document.getElementById("previewArea");
  area.innerHTML = renderPrintable(r);
  document.getElementById("viewPreview").classList.remove("hidden");
  document.querySelectorAll("[data-view]").forEach(s=> s.classList.add("hidden"));
  document.querySelectorAll(".tab").forEach(b=> b.classList.remove("active"));
}
function closePreview(){
  document.getElementById("viewPreview").classList.add("hidden");
  setTab("reports");
}
function printCurrent(){
  window.print();
}

/* ===== Backup ===== */
function backupJSON(){
  downloadText(`DSSR_Backup_${nowISODate()}.json`, JSON.stringify(state.db, null, 2), "application/json;charset=utf-8");
}
function restoreJSON(file){
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = ()=>{
      try{
        const obj = JSON.parse(reader.result);
        if(!obj.users || !obj.reports) throw new Error("Invalid");
        state.db = obj;
        saveDB();
        resolve();
      }catch(e){ reject(e); }
    };
    reader.onerror = reject;
    reader.readAsText(file, "utf-8");
  });
}

/* ===== Login ===== */
async function doLogin(){
  const u = document.getElementById("loginUser").value.trim();
  const p = document.getElementById("loginPass").value;
  if(!u || !p){ toast("أدخل اسم المستخدم وكلمة المرور"); return; }
  const user = state.db.users.find(x=>x.username===u);
  if(!user){ toast("بيانات الدخول غير صحيحة"); return; }
  const hash = await sha256(p);
  if(hash !== user.passHash){ toast("بيانات الدخول غير صحيحة"); return; }
  state.session = {username:user.username, role:user.role};
  setView(false);
  updateWhoami();
  enforceRoleUI();
  updateKpis();
  setTab("dashboard");
  renderReportsTable();
  renderUsersTable();
  updateWorkflowUI();
  toast("تم تسجيل الدخول");
}

function logout(){
  state.session = null;
  setView(true);
  document.getElementById("loginPass").value = "";
}

/* ===== Init ===== */
function fillNow(){
  const d = nowISODate();
  document.getElementById("fDate").value = d;
  document.getElementById("fDay").value = dayNameAR(d);
}

function attachHandlers(){
  document.getElementById("btnLogin").addEventListener("click", doLogin);
  document.getElementById("btnLogout").addEventListener("click", logout);
  document.getElementById("btnResetDemo").addEventListener("click", ()=>{
    if(!confirm("سيتم حذف كل البيانات التجريبية والمحلية. متابعة؟")) return;
    localStorage.removeItem(DB_KEY);
    location.reload();
  });

  document.querySelectorAll(".tab").forEach(b=>{
    b.addEventListener("click", ()=> setTab(b.dataset.tab));
  });

  document.getElementById("btnPickFolder").addEventListener("click", pickFolder);
  document.getElementById("btnPickFolder2").addEventListener("click", pickFolder);
  document.getElementById("btnClearFolder").addEventListener("click", clearFolder);

  document.getElementById("btnLoadNow").addEventListener("click", fillNow);
  document.getElementById("fDate").addEventListener("change", ()=>{
    const date = document.getElementById("fDate").value;
    document.getElementById("fDay").value = date ? dayNameAR(date) : "";
  });

  document.getElementById("btnPreview").addEventListener("click", ()=>{
    const r = formToReport();
    showPreview(r);
  });
  document.getElementById("btnClosePreview").addEventListener("click", closePreview);
  document.getElementById("btnPrintPreview").addEventListener("click", printCurrent);
  document.getElementById("btnPrintShell").addEventListener("click", printCurrent);

  document.getElementById("btnPrintReport").addEventListener("click", ()=>{
    const r = formToReport();
    showPreview(r);
    setTimeout(()=>window.print(), 50);
  });

  document.getElementById("btnSaveWord").addEventListener("click", ()=>{
    const r = formToReport();
    const name = reportFileBase(r) + ".doc";
    const content = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"></head><body>${renderPrintable(r)}</body></html>`;
    downloadText(name, content, "application/msword");
    toast("تم تنزيل ملف Word");
  });

  document.getElementById("btnSaveReport").addEventListener("click", async ()=>{
    const r = formToReport();
    // Basic validation
    if(!r.signatures.shiftSupervisor){
      if(!confirm("اسم مشرف الوردية فارغ. حفظ على أي حال؟")) return;
    }
    if(state.currentReport){
      const idx = state.db.reports.findIndex(x=>x.id===state.currentReport.id);
      if(idx >= 0) state.db.reports[idx] = r;
      state.currentReport = r;
      addAudit(state.currentReport, "SAVE_EDIT", null);
    }else{
      state.db.reports.push(r);
      state.currentReport = r;
      addAudit(state.currentReport, "SAVE_NEW", null);
      if(state.__tempSig){
        state.currentReport.approver = state.currentReport.approver || {name:'فيصل بن عبدالعزيز العمار', title:'مشرف عام الأمن', signatureImg:null};
        state.currentReport.approver.signatureImg = state.__tempSig;
        state.__tempSig = null;
      }
    }
    saveDB();
    updateKpis();
    renderReportsTable();
    await saveReportFiles(r);
    toast("تم حفظ التقرير (محلياً + ملفات إذا تم اختيار مجلد)");
    setTab("reports");
  });

  document.getElementById("btnRefreshReports").addEventListener("click", renderReportsTable);

  document.getElementById("btnExportFilteredCSV").addEventListener("click", ()=>{
    const from = document.getElementById("filterFrom").value;
    const to = document.getElementById("filterTo").value;
    const shift = document.getElementById("filterShift").value;
    const list = filterReports({from,to,shift});
    const csv = buildCSV(list);
    const name = `DSSR_Filtered_${from||"all"}_${to||"all"}_${shift||"ALL"}.csv`;
    downloadText(name, csv, "text/csv;charset=utf-8");
  });

  document.getElementById("btnExportMonthCSV").addEventListener("click", ()=>{
    const today = nowISODate();
    const m = today.slice(0,7);
    const list = state.db.reports.filter(r=>r.date.startsWith(m));
    downloadText(`DSSR_${m}.csv`, buildCSV(list), "text/csv;charset=utf-8");
  });
  document.getElementById("btnExportYearCSV").addEventListener("click", ()=>{
    const today = nowISODate();
    const y = today.slice(0,4);
    const list = state.db.reports.filter(r=>r.date.startsWith(y));
    downloadText(`DSSR_${y}.csv`, buildCSV(list), "text/csv;charset=utf-8");
  });
  document.getElementById("btnExportMonthXLS").addEventListener("click", ()=>{
    const today = nowISODate();
    const m = today.slice(0,7);
    const list = state.db.reports.filter(r=>r.date.startsWith(m));
    const xls = buildXLS(list, `DSSR ${m}`);
    downloadText(`DSSR_${m}.xls`, xls, "application/vnd.ms-excel");
  });

  // Users
  document.getElementById("btnAddUser").addEventListener("click", async ()=>{
    if(!canManageUsers(state.session.role)){
      alert("ليس لديك صلاحية إدارة المستخدمين");
      return;
    }
    const uname = document.getElementById("uName").value.trim();
    const upass = document.getElementById("uPass").value;
    const role = document.getElementById("uRole").value;
    if(!uname || !upass){ alert("أدخل اسم المستخدم وكلمة المرور"); return; }
    const passHash = await sha256(upass);
    const existing = state.db.users.find(x=>x.username===uname);
    if(existing){
      existing.role = role;
      existing.passHash = passHash;
    }else{
      state.db.users.push({username:uname, role, passHash});
    }
    saveDB();
    renderUsersTable();
    toast("تم حفظ المستخدم");
    document.getElementById("uName").value="";
    document.getElementById("uPass").value="";
  });

  // Backup
  document.getElementById("btnBackup").addEventListener("click", backupJSON);
  document.getElementById("btnRestore").addEventListener("click", async ()=>{
    const f = document.getElementById("restoreFile").files[0];
    if(!f){ alert("اختر ملف JSON"); return; }
    try{
      await restoreJSON(f);
      renderUsersTable();
      renderReportsTable();
      updateKpis();
      toast("تم الاستيراد");
    }catch(e){
      alert("فشل الاستيراد");
    }
  });

  // ===== Signature upload =====
  const sigFile = document.getElementById("approverSigFile");
  sigFile.addEventListener("change", ()=>{
    const f = sigFile.files[0];
    if(!f) return;
    const reader = new FileReader();
    reader.onload = ()=>{
      const dataUrl = reader.result;
      if(!state.currentReport){
        state.__tempSig = dataUrl;
      }else{
        state.currentReport.approver = state.currentReport.approver || {name:'فيصل بن عبدالعزيز العمار', title:'مشرف عام الأمن', signatureImg:null};
        state.currentReport.approver.signatureImg = dataUrl;
        addAudit(state.currentReport, "SIGNATURE_UPLOAD", null);
        saveDB();
      }
      setSigPreview(dataUrl);
      toast("تم حفظ صورة التوقيع");
    };
    reader.readAsDataURL(f);
  });

  document.getElementById("btnClearSig").addEventListener("click", ()=>{
    if(state.currentReport){
      state.currentReport.approver = state.currentReport.approver || {name:'فيصل بن عبدالعزيز العمار', title:'مشرف عام الأمن', signatureImg:null};
      state.currentReport.approver.signatureImg = null;
      addAudit(state.currentReport, "SIGNATURE_CLEAR", null);
      saveDB();
    }
    state.__tempSig = null;
    sigFile.value = "";
    setSigPreview(null);
    toast("تم مسح التوقيع");
  });

  // ===== Canvas signature =====
  const modal = document.getElementById("canvasModal");
  const canvas = document.getElementById("sigCanvas");
  const ctx = canvas.getContext("2d");
  let drawing = false;
  function canvasPos(e){
    const rect = canvas.getBoundingClientRect();
    const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
    const y = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
    return {x: x * (canvas.width/rect.width), y: y * (canvas.height/rect.height)};
  }
  function startDraw(e){ drawing = true; const p=canvasPos(e); ctx.beginPath(); ctx.moveTo(p.x,p.y); e.preventDefault(); }
  function moveDraw(e){ if(!drawing) return; const p=canvasPos(e); ctx.lineTo(p.x,p.y); ctx.strokeStyle="#111"; ctx.lineWidth=3; ctx.lineCap="round"; ctx.stroke(); e.preventDefault(); }
  function endDraw(e){ drawing=false; e.preventDefault(); }

  ["mousedown","touchstart"].forEach(ev=> canvas.addEventListener(ev, startDraw, {passive:false}));
  ["mousemove","touchmove"].forEach(ev=> canvas.addEventListener(ev, moveDraw, {passive:false}));
  ["mouseup","mouseleave","touchend","touchcancel"].forEach(ev=> canvas.addEventListener(ev, endDraw, {passive:false}));

  document.getElementById("btnOpenCanvas").addEventListener("click", ()=>{
    modal.classList.remove("hidden");
  });
  document.getElementById("btnCloseCanvas").addEventListener("click", ()=> modal.classList.add("hidden"));
  document.getElementById("btnClearCanvas").addEventListener("click", ()=>{
    ctx.clearRect(0,0,canvas.width,canvas.height);
  });
  document.getElementById("btnSaveCanvas").addEventListener("click", ()=>{
    const dataUrl = canvas.toDataURL("image/png");
    if(!state.currentReport){
      state.__tempSig = dataUrl;
    }else{
      state.currentReport.approver = state.currentReport.approver || {name:'فيصل بن عبدالعزيز العمار', title:'مشرف عام الأمن', signatureImg:null};
      state.currentReport.approver.signatureImg = dataUrl;
      addAudit(state.currentReport, "SIGNATURE_DRAW", null);
      saveDB();
    }
    setSigPreview(dataUrl);
    modal.classList.add("hidden");
    toast("تم حفظ التوقيع");
  });

  // ===== Workflow buttons =====
  document.getElementById("btnSubmitReport").addEventListener("click", ()=>{
    if(!state.currentReport){ alert("احفظ التقرير أولاً"); return; }
    if(state.currentReport.status === "submitted"){ toast("تم الإرسال مسبقاً"); return; }
    if(!(state.session.role === "shift_supervisor" || state.session.role === "user" || state.session.role === "system_manager")){
      alert("هذه الصلاحية لمشرف الوردية/المستخدم");
      return;
    }
    submitReport(state.currentReport);
    updateWorkflowUI();
    toast("تم إرسال التقرير للاعتماد");
  });

  document.getElementById("btnApproveReport").addEventListener("click", ()=>{
    if(!state.currentReport){ alert("اختر تقريراً"); return; }
    if(!canApprove(state.session.role)){ alert("غير مصرح لك بالاعتماد"); return; }
    if(state.currentReport.status !== "submitted"){ alert("لا يمكن الاعتماد إلا بعد الإرسال"); return; }
    if(state.__tempSig){
      state.currentReport.approver = state.currentReport.approver || {name:'فيصل بن عبدالعزيز العمار', title:'مشرف عام الأمن', signatureImg:null};
      state.currentReport.approver.signatureImg = state.__tempSig;
      state.__tempSig = null;
    }
    if(!state.currentReport.approver?.signatureImg){
      if(!confirm("لا يوجد توقيع محفوظ. اعتماد بدون توقيع؟")) return;
    }
    if(!confirm("اعتماد نهائي وقفل التقرير؟")) return;
    approveReport(state.currentReport);
    updateWorkflowUI();
    toast("تم الاعتماد النهائي");
  });

  document.getElementById("btnRejectReport").addEventListener("click", ()=>{
    if(!state.currentReport){ alert("اختر تقريراً"); return; }
    if(!canApprove(state.session.role)){ alert("غير مصرح لك بالرفض"); return; }
    if(state.currentReport.status !== "submitted"){ alert("لا يمكن الرفض إلا بعد الإرسال"); return; }
    const reason = prompt("سبب الرفض:");
    if(!reason) return;
    rejectReport(state.currentReport, reason);
    updateWorkflowUI();
    toast("تم رفض التقرير");
  });

  document.getElementById("btnReturnReport").addEventListener("click", ()=>{
    if(!state.currentReport){ alert("اختر تقريراً"); return; }
    if(!canApprove(state.session.role)){ alert("غير مصرح لك بالإعادة"); return; }
    if(!(state.currentReport.status === "submitted" || state.currentReport.status === "rejected")){
      alert("يمكن الإعادة فقط للتقارير المرسلة أو المرفوضة");
      return;
    }
    const notes = prompt("ملاحظات الإعادة لمشرف الوردية:");
    if(notes === null) return;
    returnToShiftSupervisor(state.currentReport, notes);
    updateWorkflowUI();
    toast("تمت الإعادة لمشرف الوردية ويمكنه التعديل وإعادة الإرسال");
  });


  // ===== Audit panel actions =====
  const btnExpAudit = document.getElementById("btnExportAuditCsv");
  if(btnExpAudit){
    btnExpAudit.addEventListener("click", ()=>{
      exportAuditCsv(state.currentReport);
    });
  }
  const btnClearAudit = document.getElementById("btnClearAuditView");
  if(btnClearAudit){
    btnClearAudit.addEventListener("click", ()=>{
      renderAuditLog(null);
    });
  }

}


/* ===== Audit Log View ===== */
function fmtDT(iso){
  if(!iso) return "";
  try{
    const d = new Date(iso);
    return d.toLocaleString("ar-SA");
  }catch(e){ return iso; }
}
function escapeJson(x){
  try{ return JSON.stringify(x); }catch(e){ return String(x||""); }
}
function setAuditHeader(r){
  const idEl = document.getElementById("auditReportId");
  const stEl = document.getElementById("auditReportStatus");
  if(idEl) idEl.textContent = r ? ("Report: " + (r.ref || r.id)) : "—";
  if(stEl) stEl.textContent = r ? ("Status: " + (r.status||"")) : "—";
}
function renderAuditLog(r){
  const body = document.getElementById("auditRows");
  if(!body) return;
  body.innerHTML = "";
  if(!r || !r.audit || r.audit.length===0){
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="6" class="muted">لا يوجد سجل تدقيق لهذا التقرير</td>`;
    body.appendChild(tr);
    setAuditHeader(r);
    return;
  }
  setAuditHeader(r);
  r.audit.slice().reverse().forEach(a=>{
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(a.action||"")}</td>
      <td>${escapeHtml(a.by||"")}</td>
      <td>${escapeHtml(a.role||"")}</td>
      <td>${escapeHtml(fmtDT(a.at))}</td>
      <td>${escapeHtml(a.deviceId||"")}</td>
      <td style="max-width:340px;white-space:normal">${escapeHtml(escapeJson(a.extra))}</td>
    `;
    body.appendChild(tr);
  });
}

function exportAuditCsv(r){
  if(!r || !r.audit || r.audit.length===0){ alert("لا يوجد سجل تدقيق"); return; }
  const rows = [["action","by","role","at","deviceId","userAgent","extra"]];
  r.audit.forEach(a=>{
    rows.push([a.action||"", a.by||"", a.role||"", a.at||"", a.deviceId||"", a.userAgent||"", escapeJson(a.extra)]);
  });
  const csv = rows.map(rw=>rw.map(x=>`"${String(x).replaceAll('"','""')}"`).join(",")).join("\n");
  downloadBlob(csv, `audit_${(r.ref||r.id)}.csv`, "text/csv;charset=utf-8");
}


async function init(){
  state.deviceId = getDeviceId();
  state.db = loadDB();
  ensureDemoData();
  await finalizeDemoHashes();

  initTruckRows();
  initCustodyRows();
  fillNow();
  if(typeof setSigPreview==='function') setSigPreview(null);
  if(typeof updateWorkflowUI==='function') updateWorkflowUI();

  setView(true);
  attachHandlers();

  // set folder status
  document.getElementById("folderStatus").textContent = "لم يتم اختيار مجلد";

  // hide users tab if no session
  document.getElementById("tabUsers").style.display = "none";
}

init();

/* ===== Approval & Audit Lock ===== */
function approveReport(r){
  if(r.approved) return r;
  r.approved = true;
  r.approvedAt = new Date().toISOString();
  saveDB();
  if(base){
    r.status = base.status;
    r.submittedAt = base.submittedAt;
    r.rejectedAt = base.rejectedAt;
    r.rejectReason = base.rejectReason;
    r.returnedAt = base.returnedAt;
    r.returnNotes = base.returnNotes;
    r.approved = base.approved;
    r.approvedAt = base.approvedAt;
    r.approver = base.approver || r.approver;
    r.audit = base.audit || r.audit;
  }
  return r;
}

function isLocked(r){
  return !!r.approved;
}

document.getElementById?.("btnApproveReport")?.addEventListener?.("click", ()=>{
  const r = formToReport();
  if(!confirm("اعتماد التقرير وقفل التعديل؟")) return;
  const approved = approveReport(r);
  toast("تم اعتماد التقرير وقفل التعديل");
});
