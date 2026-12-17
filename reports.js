/* Metrics and report generation: PDF (jsPDF + AutoTable) and Excel (xlsx-js-style).
   xlsx-js-style is SheetJS with cell styling, which the free SheetJS edition lacks.
   Constants (SEVERITIES, UX_KEYS…) and fmtDate/clock/elapsed live in app.js. */
'use strict';

/* ============================================================
   1. Libraries from the CDN
   Pinned version + integrity: the browser rejects the file if it was tampered with.
   The service worker caches these same URLs for offline use.
   ============================================================ */
const LIBS = {
  pdf: [
    ['https://cdn.jsdelivr.net/npm/jspdf@3.0.3/dist/jspdf.umd.min.js', 'sha384-GwHhSt8QjC7J+v0zZ0Flfho/T76YHEcCL9w4rvjTIUHauh6gWJeBSIi3vWXxNhtA'],
    ['https://cdn.jsdelivr.net/npm/jspdf-autotable@5.0.2/dist/jspdf.plugin.autotable.min.js', 'sha384-voAWf+DQNBx+Eya8tGEw2DHSo8aPM0bTyJhi+ZbLLfV6HzrvPV/UqIvc3+ULj7bS']
  ],
  xlsx: [
    ['https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js', 'sha384-OUW9euuUyxyHcAhTqbhI+Iyb8LMssXt/cpz0yXhs9UWG2/R/uaWdakx/4cfww7Vb']
  ]
};
const libCache = {};
function loadScript([src, integrity]) {
  return libCache[src] || (libCache[src] = new Promise((ok, fail) => {
    const s = document.createElement('script');
    Object.assign(s, { src, integrity, crossOrigin: 'anonymous', onload: ok });
    s.onerror = () => { delete libCache[src]; s.remove(); fail(new Error('Could not load ' + src)); };
    document.head.append(s);
  }));
}
/** format: 'pdf' | 'xlsx' | 'both' */
async function loadReportLibs(format) {
  for (const kind of ['pdf', 'xlsx']) {
    if (format !== kind && format !== 'both') continue;
    for (const lib of LIBS[kind]) await loadScript(lib); // in order: AutoTable needs jsPDF
  }
}

/* ============================================================
   2. Metrics and file name
   ============================================================ */
function metrics(s) {
  const count = (list, key, value) => list.filter(x => x[key] === value).length;
  const results = Object.fromEntries(RESULTS.map(k => [k, count(s.cases, 'result', k)]));
  const run = results.pass + results.fail + results.blocked; // "N/A" and not-run flows do not count
  const scores = UX_KEYS.map(k => s.ux[k].score).filter(Boolean);
  const checked = CHECK_KEYS.filter(k => s.checklist[k]).length;
  const ok = CHECK_KEYS.filter(k => s.checklist[k] === 'ok').length;
  return {
    bugs: s.bugs.length,
    openBugs: s.bugs.filter(b => b.status === 'open' || b.status === 'progress').length,
    sev: Object.fromEntries(SEVERITIES.map(k => [k, count(s.bugs, 'severity', k)])),
    results, run, notRun: count(s.cases, 'result', ''),
    passRate: run ? Math.round(results.pass / run * 100) : null,
    uxRated: scores.length,
    uxAvg: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
    checked, ok,
    checkRate: checked ? Math.round(ok / checked * 100) : null
  };
}

/** AppName_vX.X_YYYY-MM-DD */
function fileBase(s) {
  const name = s.general.appName.replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 60) || 'TestLog';
  const version = s.general.version.replace(/^\s*v/i, '').replace(/[^\p{L}\p{N}.]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 30);
  return [name, version && 'v' + version, (s.general.datetime || localISO()).slice(0, 10)].filter(Boolean).join('_');
}

const sortedRecs = s => s.conclusions.recs.filter(r => r.text.trim())
  .sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority));
const bugCode = i => 'BUG-' + String(i + 1).padStart(2, '0');
const versionLabel = s => (s.general.version ? 'v' + s.general.version.replace(/^\s*v/i, '') : '');
const generalRows = s => {
  const g = s.general, ms = elapsed(s);
  return [
    [t('f.appName'), g.appName], [t('f.version'), g.version],
    [t('f.platform'), g.platform && t('platform.' + g.platform)],
    [t('f.device'), g.device], [t('f.os'), g.os],
    [t('f.network'), g.network && t('network.' + g.network)],
    [t('f.datetime'), fmtDate(g.datetime)], [t('f.tester'), g.tester],
    [t('f.duration'), ms >= 1000 ? clock(ms) : ''], [t('f.goal'), g.goal]
  ].map(([k, v]) => [k, v || t('common.empty')]);
};

/* ============================================================
   3. PDF
   ============================================================ */
const INK = [21, 26, 38], GREY = [84, 93, 112], LINE = [223, 227, 235], PALE = [243, 245, 249], BLUE = [42, 111, 219];
const SEV_RGB = { critical: [220, 60, 61], high: [241, 138, 89], medium: [251, 179, 21], low: [138, 148, 166] };
const OK_RGB = [11, 107, 53], BAD_RGB = [180, 35, 42], WARN_RGB = [122, 74, 0];
const RESULT_RGB = { pass: OK_RGB, fail: BAD_RGB, blocked: WARN_RGB };
const VERDICT_RGB = { approved: OK_RGB, observations: WARN_RGB, rejected: BAD_RGB };

/** Standard PDF fonts only cover Latin script: adapt everything else so it does not come out garbled. */
function pdfText(v) {
  return String(v == null ? '' : v).normalize('NFC')
    .replace(/→/g, '->').replace(/←/g, '<-').replace(/[✓✔]/g, 'OK').replace(/[‐‑−]/g, '-').replace(/[   \t]/g, ' ').replace(/\r/g, '')
    .replace(/[\p{Extended_Pictographic}‍️]/gu, c => (c.charCodeAt(0) < 256 ? c : ''))
    .replace(/[^\n\x20-\x7e\xa1-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/gu, c => {
      const base = c.normalize('NFKD').replace(/[^\x20-\x7e]/g, '');
      return base || '?';
    });
}

function buildPDF(s) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const W = 210, H = 297, M = 18, CW = W - 2 * M, TOP = 28, BOTTOM = H - 22;
  const m = metrics(s), g = s.general;
  let y = TOP;

  const font = (size, style = 'normal', color = INK) => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(...color); };
  const lines = (text, width) => doc.splitTextToSize(pdfText(text), width);
  const newPage = () => { doc.addPage(); y = TOP; };
  const ensure = need => { if (y + need > BOTTOM) newPage(); };
  const section = (title, need = 34) => {
    if (y > TOP) y += 12;
    ensure(need);
    font(16, 'bold'); doc.text(pdfText(title), M, y + 4);
    y += 11;
  };
  const note = text => { font(10, 'normal', GREY); const l = lines(text, CW); doc.text(l, M, y + 2); y += l.length * 4.6 + 2; };

  /** Table with the report's shared style. */
  const table = opts => {
    const { headColor = INK, ...rest } = opts;
    const clean = cell => (cell && typeof cell === 'object' ? { ...cell, content: pdfText(cell.content) } : pdfText(cell));
    doc.autoTable({
      theme: 'plain', startY: y, margin: { top: TOP, bottom: H - BOTTOM, left: M, right: M }, rowPageBreak: 'avoid',
      styles: { font: 'helvetica', fontSize: 9, cellPadding: { top: 2.6, bottom: 2.6, left: 3, right: 3 }, textColor: INK, lineColor: LINE, lineWidth: { bottom: 0.2 }, overflow: 'linebreak', valign: 'top' },
      headStyles: { fillColor: headColor, textColor: 255, fontStyle: 'bold', lineWidth: 0 },
      ...rest,
      head: rest.head && rest.head.map(r => r.map(clean)),
      body: rest.body.map(r => r.map(clean))
    });
    y = doc.lastAutoTable.finalY;
  };

  /** Horizontal bars with their value at the end. */
  const bars = (x, top, width, labelWidth, title, rows, max) => {
    font(10, 'bold'); doc.text(pdfText(title), x, top);
    const track = width - labelWidth - 10;
    rows.forEach((r, i) => {
      const by = top + 5 + i * 7;
      font(9, 'normal', GREY); doc.text(pdfText(r.label), x, by + 3);
      if (r.value) { doc.setFillColor(...r.color); doc.rect(x + labelWidth, by, Math.max(0.6, track * r.value / max), 3.6, 'F'); }
      font(9, 'bold'); doc.text(String(r.text), x + labelWidth + (r.value ? track * r.value / max : 0) + 2, by + 3);
    });
    return top + 5 + rows.length * 7;
  };

  /* --- Cover --- */
  doc.setFillColor(...INK); doc.rect(0, 0, W, 158, 'F');
  font(11, 'bold', [255, 255, 255]); doc.text('TestLog', M, 26);
  font(11, 'normal', [190, 198, 214]); doc.text(pdfText(t('rep.kind')), M, 78);
  let size = 40, title;
  do { font(size, 'bold', [255, 255, 255]); title = lines(g.appName, CW); size -= 4; } while (title.length > 2 && size > 18);
  title = title.slice(0, 3);
  doc.text(title, M, 94);
  if (g.version) {
    font(16, 'normal', [190, 198, 214]);
    doc.text(lines(versionLabel(s), CW)[0], M, 94 + (title.length - 1) * (size + 4) * 0.406 + 12);
  }

  const cover = [
    [t('rep.date'), fmtDate(g.datetime)], [t('f.tester'), g.tester],
    [t('f.platform'), g.platform && t('platform.' + g.platform)], [t('f.device'), [g.device, g.os].filter(Boolean).join(', ')]
  ];
  cover.forEach(([label, value], i) => {
    const x = M + (i % 2) * (CW / 2), cy = 178 + Math.floor(i / 2) * 24;
    font(9, 'normal', GREY); doc.text(pdfText(label), x, cy);
    font(12, 'bold'); doc.text(lines(value || t('common.empty'), CW / 2 - 8).slice(0, 2), x, cy + 6);
  });
  const verdict = s.conclusions.verdict;
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(M, 226, W - M, 226);
  font(9, 'normal', GREY); doc.text(pdfText(t('rep.verdict')), M, 238);
  font(20, 'bold', VERDICT_RGB[verdict] || GREY); doc.text(pdfText(t('verdict.' + (verdict || 'none'))), M, 247);

  /* --- Executive summary --- */
  newPage();
  section(t('rep.exec'));
  note(`${t('f.goal')}: ${g.goal || t('common.empty')}`); y += 4;
  ensure(125);
  const tiles = [
    [m.bugs, t('m.bugs'), t('m.openBugs', { n: m.openBugs })],
    [m.passRate === null ? '–' : m.passRate + '%', t('m.passRate'), t('m.ofRun', { a: m.results.pass, b: m.run })],
    [m.uxAvg === null ? '–' : m.uxAvg.toFixed(1) + ' / 5', t('m.uxAvg'), t('m.ofRated', { a: m.uxRated, b: UX_KEYS.length })],
    [m.checkRate === null ? '–' : m.checkRate + '%', t('m.check'), t('m.ofReviewed', { a: m.checked, b: CHECK_KEYS.length })]
  ];
  const tw = (CW - 12) / 4;
  tiles.forEach(([value, label, sub], i) => {
    const x = M + i * (tw + 4);
    doc.setFillColor(...PALE); doc.roundedRect(x, y, tw, 31, 2.5, 2.5, 'F');
    font(8.5, 'normal', GREY); doc.text(pdfText(label), x + 4, y + 7);
    font(19, 'bold'); doc.text(String(value), x + 4, y + 18);
    font(8, 'normal', GREY); doc.text(pdfText(sub), x + 4, y + 25.500);
  });
  y += 44;
  const maxSev = Math.max(1, ...Object.values(m.sev));
  bars(M, y, 66, 16, t('m.bugsBySeverity'), SEVERITIES.map(k => ({ label: t('severity.' + k), value: m.sev[k], text: m.sev[k], color: SEV_RGB[k] })), maxSev);
  y = bars(M + 78, y, CW - 78, 42, t('m.uxByCriterion'), UX_KEYS.map(k => ({ label: t('ux.' + k), value: s.ux[k].score, text: s.ux[k].score || '–', color: BLUE })), 5);
  y += 6;
  note(t('m.passNote'));

  /* --- General information --- */
  section(t('step.general'));
  table({ body: generalRows(s).slice(0, -1), columnStyles: { 0: { cellWidth: 48, textColor: GREY }, 1: { fontStyle: 'bold' } } });

  /* --- Cases --- */
  section(t('rep.casesSheet'));
  if (!s.cases.length) note(t('rep.noCases'));
  else table({
    head: [['#', t('case.name'), t('case.desc'), t('case.result'), t('case.notes')]],
    body: s.cases.map((c, i) => [i + 1, c.name || t('case.n', { n: i + 1 }), c.desc, t('result.' + (c.result || 'none')), c.notes]),
    columnStyles: { 0: { cellWidth: 9 }, 1: { cellWidth: 38, fontStyle: 'bold' }, 3: { cellWidth: 25, fontStyle: 'bold' } },
    didParseCell: d => {
      if (d.section === 'body' && d.column.index === 3) d.cell.styles.textColor = RESULT_RGB[s.cases[d.row.index].result] || GREY;
    }
  });

  /* --- Bugs: one card per bug with its screenshots below --- */
  section(t('step.bugs'), s.bugs.length && s.bugs[0].shots.length ? 185 : 60);
  if (!s.bugs.length) note(t('rep.noBugs'));
  s.bugs.forEach((b, i) => {
    if (i) y += 8;
    const empty = t('common.empty');
    if (b.shots.length) {
      // If the card and its first row of screenshots fit on one page, keep them together.
      font(9);
      const text = [b.desc, b.steps, b.expected, b.actual].reduce((h, v) => h + lines(v || empty, CW - 48).length * 3.7 + 5.4, 0);
      const need = 30 + text + 4 + Math.max(...b.shots.map(x => x.h * Math.min(84 / x.w, 78 / x.h))) + 10;
      if (need <= BOTTOM - TOP) ensure(need);
    }
    table({
      pageBreak: 'avoid',
      head: [[{ content: `${bugCode(i)}   ${b.title || t('bug.untitled')}`, colSpan: 2 }]],
      body: [
        [t('bug.severity'), `${t('severity.' + b.severity)}`],
        [`${t('bug.frequency')} / ${t('bug.status').toLowerCase()}`, `${t('frequency.' + b.frequency)} / ${t('status.' + b.status)}`],
        [t('bug.desc'), b.desc || empty], [t('bug.steps'), b.steps || empty],
        [t('bug.expected'), b.expected || empty], [t('bug.actual'), b.actual || empty]
      ],
      columnStyles: { 0: { cellWidth: 42, textColor: GREY } },
      didParseCell: d => {
        if (d.section === 'body' && d.row.index === 0 && d.column.index === 1) { d.cell.styles.cellPadding = { top: 2.6, bottom: 2.6, left: 8, right: 3 }; d.cell.styles.fontStyle = 'bold'; }
      },
      didDrawCell: d => {
        if (d.section === 'body' && d.row.index === 0 && d.column.index === 1) {
          doc.setFillColor(...SEV_RGB[b.severity]);
          doc.roundedRect(d.cell.x + 3, d.cell.y + 2.900, 3, 3, 0.6, 0.6, 'F');
        }
      }
    });
    // Screenshots in rows, undistorted, labelled in case they land on the next page.
    let x = M, rowH = 0;
    b.shots.forEach((shot, n) => {
      const k = Math.min(84 / shot.w, 78 / shot.h), w = shot.w * k, h = shot.h * k, cell = Math.max(w, 34);
      if (x > M && x + cell > W - M) { x = M; y += rowH + 4; rowH = 0; }
      if (x === M) { ensure(h + 12); y += n ? 0 : 4; }
      else if (y + h + 8 > BOTTOM) { newPage(); x = M; rowH = 0; }
      doc.addImage(shot.data, shot.data.startsWith('data:image/png') ? 'PNG' : 'JPEG', x, y, w, h, shot.id, 'FAST');
      doc.setDrawColor(...LINE); doc.setLineWidth(0.2); doc.rect(x, y, w, h);
      font(8, 'normal', GREY); doc.text(pdfText(`${bugCode(i)}, ${t('bug.shot', { n: n + 1 }).toLowerCase()}`), x, y + h + 4);
      x += cell + 5; rowH = Math.max(rowH, h + 5);
    });
    y += rowH;
  });

  /* --- UX evaluation --- */
  section(t('rep.uxSheet'), 100);
  table({
    head: [[t('ux.criterion'), t('ux.score'), t('ux.comment')]],
    body: UX_KEYS.map(k => [t('ux.' + k), s.ux[k].score ? t('ux.stars', { n: s.ux[k].score }) : t('ux.unrated'), s.ux[k].comment]),
    columnStyles: { 0: { cellWidth: 52, fontStyle: 'bold' }, 1: { cellWidth: 28 } }
  });

  /* --- Checklist --- */
  section(t('step.checklist'), 50);
  table({
    bodyStyles: { cellPadding: { top: 1.9, bottom: 1.9, left: 3, right: 3 } },
    head: [[t('check.area'), t('check.item'), t('case.result')]],
    body: CHECK_KEYS.map(k => [t(NIELSEN_KEYS.includes(k) ? 'group.nielsen' : 'group.a11y'), t('check.' + k), t('check.' + (s.checklist[k] || 'none'))]),
    columnStyles: { 0: { cellWidth: 50, textColor: GREY }, 2: { cellWidth: 30, fontStyle: 'bold' } },
    didParseCell: d => {
      if (d.section === 'body' && d.column.index === 2) d.cell.styles.textColor = { ok: OK_RGB, fail: BAD_RGB }[s.checklist[CHECK_KEYS[d.row.index]]] || GREY;
    }
  });

  /* --- Conclusions --- */
  section(t('step.conclusions'), 60);
  const recs = sortedRecs(s);
  table({
    body: [
      [t('rep.verdict'), t('verdict.' + (verdict || 'none'))],
      [t('con.strengths'), s.conclusions.strengths || t('common.empty')],
      [t('con.improvements'), s.conclusions.improvements || t('common.empty')]
    ],
    columnStyles: { 0: { cellWidth: 42, textColor: GREY } },
    didParseCell: d => { if (d.row.index === 0 && d.column.index === 1) { d.cell.styles.fontStyle = 'bold'; d.cell.styles.textColor = VERDICT_RGB[verdict] || GREY; } }
  });
  if (recs.length) {
    y += 8; ensure(24);
    table({
      head: [['#', t('con.recCol'), t('con.priority')]],
      body: recs.map((r, i) => [i + 1, r.text, t('severity.' + r.priority)]),
      columnStyles: { 0: { cellWidth: 9 }, 2: { cellWidth: 28, fontStyle: 'bold' } }
    });
  }

  /* --- Header and footer on every page except the cover --- */
  const total = doc.getNumberOfPages();
  const runningTitle = lines([g.appName, versionLabel(s)].filter(Boolean).join(' '), 100)[0];
  for (let p = 2; p <= total; p++) {
    doc.setPage(p);
    font(8.5, 'bold', GREY); doc.text(runningTitle, M, 14);
    font(8.5, 'normal', GREY); doc.text(pdfText(t('rep.kind')), W - M, 14, { align: 'right' });
    doc.setDrawColor(...LINE); doc.setLineWidth(0.2); doc.line(M, 17.500, W - M, 17.500);
    doc.text(pdfText([g.tester, fmtDate(g.datetime, false)].filter(Boolean).join(', ')), M, H - 11);
    doc.text(pdfText(t('rep.page', { n: p, total })), W - M, H - 11, { align: 'right' });
  }
  doc.setProperties({ title: fileBase(s), author: pdfText(g.tester), creator: 'TestLog' });
  return doc.output('blob');
}

/* ============================================================
   4. Excel
   ============================================================ */
function buildXLSX(s) {
  const X = window.XLSX, m = metrics(s), wb = X.utils.book_new();
  const border = { bottom: { style: 'thin', color: { rgb: 'DFE3EB' } } };
  const base = { font: { name: 'Calibri', sz: 11, color: { rgb: '151A26' } }, alignment: { vertical: 'top', wrapText: true }, border };
  const head = { font: { name: 'Calibri', sz: 11, bold: true, color: { rgb: 'FFFFFF' } }, fill: { patternType: 'solid', fgColor: { rgb: '151A26' } }, alignment: { vertical: 'center', wrapText: true } };
  const SEV_FILL = { critical: 'F9D5D5', high: 'FCE2D5', medium: 'FEEFC9', low: 'E6E9EE' };
  const GOOD = 'E4F5EA', BAD = 'FDECEC', WARN = 'FFF2D9';

  /** Cell: text or number. Excel allows up to 32,767 characters per cell. */
  const cell = (v, style = base) => (typeof v === 'number' ? { t: 'n', v, s: style } : { t: 's', v: String(v == null ? '' : v).slice(0, 32000), s: style });
  const tint = rgb => ({ ...base, font: { ...base.font, bold: true }, fill: { patternType: 'solid', fgColor: { rgb } } });

  const toSheet = (rows, widths) => {
    const ws = {};
    rows.forEach((row, r) => row.forEach((c, i) => { if (c) ws[X.utils.encode_cell({ r, c: i })] = c; }));
    ws['!ref'] = X.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: widths.length - 1 } });
    ws['!cols'] = widths.map(wch => ({ wch }));
    return ws;
  };
  /** Sheet with headers in row 1, columns sized to content and filters on. */
  const tableSheet = (name, headers, rows) => {
    const cells = rows.map(r => r.map(v => (v && typeof v === 'object' ? v : cell(v))));
    const widths = headers.map((h, i) => {
      const longest = Math.max(h.length + 5, ...cells.map(r => Math.max(...String(r[i].v).split('\n').map(l => l.length)) + 2));
      return Math.min(52, Math.max(8, longest));
    });
    const ws = toSheet([headers.map(h => cell(h, head)), ...cells], widths);
    ws['!rows'] = [{ hpt: 24 }];
    ws['!autofilter'] = { ref: X.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(1, rows.length), c: headers.length - 1 } }) };
    X.utils.book_append_sheet(wb, ws, name);
  };

  /* Summary */
  const label = { ...base, font: { ...base.font, color: { rgb: '545D70' } } };
  const strong = { ...base, font: { ...base.font, bold: true }, alignment: { ...base.alignment, horizontal: 'left' } };
  const none = t('common.empty');
  const rows = [[cell(s.general.appName + (s.general.version ? ' ' + versionLabel(s) : ''), { font: { name: 'Calibri', sz: 18, bold: true, color: { rgb: '151A26' } } })], []];
  const block = (title, value, pairs) => {
    rows.push([cell(title, head), cell(value, head)]);
    for (const [k, v, numFmt] of pairs) rows.push([cell(k, label), cell(v, numFmt ? { ...strong, numFmt } : strong)]);
    rows.push([]);
  };
  block(t('rep.metric'), t('rep.value'), [
    [t('rep.verdict'), t('verdict.' + (s.conclusions.verdict || 'none'))],
    [t('m.bugs'), m.bugs],
    ...SEVERITIES.map(k => [`${t('bug.severity')}: ${t('severity.' + k)}`, m.sev[k]]),
    [t('m.passRate'), m.passRate === null ? none : m.results.pass / m.run, '0%'],
    ...RESULTS.map(k => [`${t('case.result')}: ${t('result.' + k)}`, m.results[k]]),
    [`${t('case.result')}: ${t('result.none')}`, m.notRun],
    [t('m.uxAvg'), m.uxAvg === null ? none : m.uxAvg, '0.0'],
    [t('m.check'), m.checkRate === null ? none : m.ok / m.checked, '0%']
  ]);
  block(t('step.general'), '', generalRows(s));
  block(t('step.conclusions'), '', [
    [t('con.strengths'), s.conclusions.strengths || none],
    [t('con.improvements'), s.conclusions.improvements || none],
    ...sortedRecs(s).map(r => [`${t('con.recCol')} (${t('severity.' + r.priority).toLowerCase()})`, r.text])
  ]);
  rows.pop();
  X.utils.book_append_sheet(wb, toSheet(rows, [34, 62]), t('rep.summarySheet'));

  /* Test cases */
  const resultTint = { pass: GOOD, fail: BAD, blocked: WARN };
  tableSheet(t('rep.casesSheet'), ['#', t('case.name'), t('case.desc'), t('case.result'), t('case.notes')],
    s.cases.map((c, i) => [i + 1, c.name || t('case.n', { n: i + 1 }), c.desc, cell(t('result.' + (c.result || 'none')), c.result && resultTint[c.result] ? tint(resultTint[c.result]) : base), c.notes]));

  /* Bugs */
  tableSheet(t('rep.bugsSheet'),
    [t('rep.id'), t('bug.title'), t('bug.severity'), t('bug.frequency'), t('bug.status'), t('bug.desc'), t('bug.steps'), t('bug.expected'), t('bug.actual'), t('rep.shotsCount')],
    s.bugs.map((b, i) => [bugCode(i), b.title || t('bug.untitled'), cell(t('severity.' + b.severity), tint(SEV_FILL[b.severity])), t('frequency.' + b.frequency), t('status.' + b.status),
      b.desc, b.steps, b.expected, b.actual, b.shots.length ? t('rep.shotsNote', { n: b.shots.length }) : 0]));

  /* UX evaluation */
  tableSheet(t('rep.uxSheet'), [t('ux.criterion'), t('ux.score'), t('ux.comment')],
    UX_KEYS.map(k => [t('ux.' + k), s.ux[k].score || t('ux.unrated'), s.ux[k].comment]));

  /* Checklist */
  tableSheet(t('rep.checkSheet'), [t('check.area'), t('check.item'), t('case.result')],
    CHECK_KEYS.map(k => {
      const v = s.checklist[k];
      return [t(NIELSEN_KEYS.includes(k) ? 'group.nielsen' : 'group.a11y'), t('check.' + k), cell(t('check.' + (v || 'none')), v ? tint(v === 'ok' ? GOOD : BAD) : base)];
    }));

  wb.Props = { Title: fileBase(s), Author: s.general.tester };
  return new Blob([X.write(wb, { bookType: 'xlsx', type: 'array' })]);
}
