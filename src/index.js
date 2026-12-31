import academicData from './data/offline-academic.json';
import offlineCatalog from './data/offline-data.json';
import manifestSummary from './data/manifest-summary.json';

const VERSION = '2.0.51';
const RI_BASE = 'https://repositorio.ifba.edu.br/jspui';
const RI_COLLECTION = `${RI_BASE}/simple-search`;
const OFFICIAL_SCHEDULE_URL = 'https://ifbaedubr-my.sharepoint.com/:x:/g/personal/rodrigobonfim_ifba_edu_br/cQrc5EAKSjEqTohwO5S8ToSiEgUD14pGiVmOs8YInZq8QwJQdQ?rtime=zEjXM4Bc30g';

function dedupeSources(items = [], limit = 3) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.url) continue;
    const rawUrl = String(item.url).trim();
    if (!rawUrl || /^apps\/assistente\/?$/i.test(rawUrl)) continue;
    const key = `${rawUrl.replace(/\/$/, '').toLowerCase()}|${Number(item.page || 0)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title: String(item.title || 'Fonte oficial').trim(),
      url: rawUrl,
      ...(item.pdfUrl ? { pdfUrl: String(item.pdfUrl).trim() } : {}),
      ...(item.page ? { page: Number(item.page) } : {}),
      kind: item.kind || (/\.pdf$/i.test(rawUrl) ? 'document' : /^apps\//i.test(rawUrl) ? 'app' : 'link'),
      verification: item.verification || { verified: true }
    });
    if (out.length >= limit) break;
  }
  return out;
}

function scheduleSources() {
  const url = String(academicData?.source?.url || academicData?.shortcuts?.schedule?.url || OFFICIAL_SCHEDULE_URL).trim();
  const title = String(academicData?.source?.title || academicData?.shortcuts?.schedule?.title || 'Quadro de Horários BSI 2027.1').trim();
  return dedupeSources([{ title, url, kind: 'spreadsheet', verification: { verified: true } }], 1);
}

function calendarSources(cal) {
  const sc = academicData?.shortcuts?.calendar || {};
  const pdfUrl = String(sc.pdfUrl || 'apps/calendario/docs/calendario-academico-ifba-vca-2027.pdf').trim();
  const appUrl = String(sc.url || 'apps/calendario/').trim();
  const sourceTitle = String(sc.sourceTitle || `Calendário Acadêmico IFBA VCA 2027 — Graduação (Processo SEI ${cal?.processoSei || '23281.008223/2026-59'})`).trim();
  return dedupeSources([
    { title: sourceTitle, url: pdfUrl, pdfUrl, kind: 'document', verification: { verified: true } },
    { title: 'App Calendário Acadêmico 2027', url: appUrl, kind: 'app', verification: { verified: true } }
  ], 2);
}

function faqGuideSources(guide) {
  const list = [];
  if (guide?.source?.title && guide?.source?.url) {
    list.push({
      title: guide.source.title,
      url: guide.source.url,
      kind: /\.pdf$/i.test(guide.source.url) ? 'document' : /^apps\//i.test(guide.source.url) ? 'app' : 'link',
      verification: { verified: true }
    });
  }
  for (const extra of Array.isArray(guide?.extraSources) ? guide.extraSources : []) {
    if (extra?.title && extra?.url) {
      list.push({
        title: extra.title,
        url: extra.url,
        kind: extra.kind || (/\.pdf$/i.test(extra.url) ? 'document' : /^apps\//i.test(extra.url) ? 'app' : 'link'),
        verification: { verified: true }
      });
    }
  }
  return dedupeSources(list, 3);
}

const ALLOWED_ORIGINS = new Set([
  'https://felipe-juan.github.io',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
  'http://localhost:8003',
  'http://127.0.0.1:8003',
  'http://localhost:8787',
  'http://127.0.0.1:8787'
]);

function corsHeaders(request, { strict = false } = {}) {
  const origin = request?.headers?.get?.('origin') || '';
  let allowOrigin = 'https://felipe-juan.github.io';
  if (origin && ALLOWED_ORIGINS.has(origin)) allowOrigin = origin;
  else if (!origin && !strict) allowOrigin = '*';
  return {
    'access-control-allow-origin': allowOrigin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Accept',
    'vary': 'Origin',
    'cache-control': 'no-store'
  };
}

function isWriteOriginAllowed(request) {
  const origin = request?.headers?.get?.('origin') || '';
  return !origin || ALLOWED_ORIGINS.has(origin);
}

const CORS = {
  'access-control-allow-origin': 'https://felipe-juan.github.io',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Accept',
  'cache-control': 'no-store'
};

const json = (data, status = 200, request = null) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...(request ? corsHeaders(request) : CORS), 'content-type': 'application/json; charset=utf-8' }
  });

const MAX_WRITE_BYTES = 4096;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_WRITES = 12;
const MESSAGE_RATE_LIMIT_MAX = 60;
const writeBuckets = new Map();

function checkWriteRateLimit(request, bucketKey = 'write', maxWrites = RATE_LIMIT_MAX_WRITES, nowMs = Date.now()) {
  const ip = request?.headers?.get?.('cf-connecting-ip')
    || request?.headers?.get?.('x-forwarded-for')?.split(',')[0]?.trim()
    || 'anon';
  const effectiveMax = bucketKey === 'message' && ip === 'anon' ? 500 : maxWrites;
  const key = `${bucketKey}:${ip}`;
  const entry = writeBuckets.get(key);
  if (!entry || nowMs - entry.start >= RATE_LIMIT_WINDOW_MS) {
    writeBuckets.set(key, { start: nowMs, count: 1 });
    if (writeBuckets.size > 2000) {
      for (const [k, v] of writeBuckets) if (nowMs - v.start >= RATE_LIMIT_WINDOW_MS) writeBuckets.delete(k);
    }
    return true;
  }
  if (entry.count >= effectiveMax) return false;
  entry.count += 1;
  return true;
}

async function readBoundedJson(request, maxBytes = MAX_WRITE_BYTES) {
  const cl = Number(request?.headers?.get?.('content-length') || 0);
  if (cl > maxBytes) return { error: 'Payload muito grande.', status: 413 };
  const raw = await request.text();
  if (raw.length > maxBytes) return { error: 'Payload muito grande.', status: 413 };
  try {
    const parsed = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'JSON inválido.', status: 400 };
    return { body: parsed };
  } catch {
    return { error: 'JSON inválido.', status: 400 };
  }
}

async function recordRadar(env, { query, matched, source, reason = '', route = '', itemRef = '', dataVersion = '', reasonChip = '' }) {
  if (!env?.DB) return;
  const cleanQuery = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 320);
  if (!cleanQuery) return;
  const cleanSource = source === 'fallback' ? 'fallback' : (source === 'downvote' ? 'downvote' : '');
  if (!cleanSource) return;
  const matchedFlag = matched ? 1 : 0;
  const cleanReason = String(reason || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const cleanRoute = String(route || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const cleanItemRef = String(itemRef || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const cleanDataVer = String(dataVersion || '').replace(/\s+/g, ' ').trim().slice(0, 48);
  const cleanChip = String(reasonChip || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  try {
    await env.DB.prepare(
      'INSERT INTO feedback_radar (query, matched_flag, source, reason, route, item_ref, data_version, reason_chip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(cleanQuery, matchedFlag, cleanSource, cleanReason, cleanRoute, cleanItemRef, cleanDataVer, cleanChip).run();
  } catch {
    try {
      await env.DB.prepare(
        'INSERT INTO feedback_radar (query, matched_flag, source, reason) VALUES (?, ?, ?, ?)'
      ).bind(cleanQuery, matchedFlag, cleanSource, cleanReason).run();
    } catch {}
  }
}

const norm = (s = '') =>
  String(s || '')
    .replace(/\[assar\b/gi, 'passar')
    .replace(/(\d+)\s*[ª]/g, '$1a')
    .replace(/(\d+)\s*[º°]/g, '$1o')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\btranacamento\b/g, 'trancamento')
    .replace(/\btrancamneto\b/g, 'trancamento')
    .replace(/\btrancmento\b/g, 'trancamento')
    .replace(/\bmatricual\b/g, 'matricula')
    .replace(/\bmatriucula\b/g, 'matricula')
    .replace(/\bcauculo\b/g, 'calculo')
    .replace(/\bcrecencio\b/g, 'crescencio')
    .replace(/\bcaledario\b/g, 'calendario')
    .replace(/\bfluxogama\b/g, 'fluxograma')
    .replace(/\b(?:estajio|estgio)\b/g, 'estagio')
    .replace(/\b(?:atestdo|atestad)\b/g, 'atestado')
    .replace(/\b(?:protcolo|protoclo)\b/g, 'protocolo')
    .replace(/\b(?:auxilo|auxiilio)\b/g, 'auxilio')
    .replace(/\b(?:bandejao|bandeco)\b/g, 'refeitorio')
    .replace(/\bbusu\b/g, 'buzu')
    .replace(/\bwi[\s-]?fi\b/g, 'eduroam wifi')
    .replace(/\bhj\b/g, 'hoje')
    .replace(/\b(?:amnh|amnha)\b/g, 'amanha')
    .replace(/\bsab\b/g, 'sabado')
    .replace(/\b(?:zap|wpp|whats)\b/g, 'whatsapp')
    .replace(/\b(?:qnt|qnto|qto)\b/g, 'quanto')
    .replace(/\b(?:qts|qtas|qtos)\b/g, 'quantas')
    .replace(/\b(?:discp|diciplina|mteria)\b/g, 'disciplina')
    .replace(/\b(?:diciplinas|mterias)\b/g, 'disciplinas')
    .replace(/\bprofa\b/g, 'professora')
    .replace(/\bprereq(?:uisito)?s?\b/g, 'pre requisito')
    .replace(/\bpre\s+req\b/g, 'pre requisito')
    .replace(/\bq\s+aulas\b/g, 'quais aulas')
    .replace(/\bq\s+aula\b/g, 'qual aula')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const WORKER_STOP = new Set(['a','o','as','os','e','em','de','da','do','das','dos','na','no','nas','nos','ao','aos','um','uma','uns','umas','para','por','com','sem','mais','menos','ate','dia','pode','antes','nome','link','que','se','qual','quais','como','onde','sobre']);
const WORKER_PREFIX = new Set(['pre','pos','co','sub','semi','anti','auto','inter','vice','e']);

const tokens = (s = '') => {
  const raw = String(s || '')
    .replace(/\[assar\b/gi, 'passar')
    .replace(/(\d+)\s*[ª]/g, '$1a')
    .replace(/(\d+)\s*[º°]/g, '$1o')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\btranacamento\b/g, 'trancamento')
    .replace(/\btrancamneto\b/g, 'trancamento')
    .replace(/\btrancmento\b/g, 'trancamento')
    .replace(/\bmatricual\b/g, 'matricula')
    .replace(/\bmatriucula\b/g, 'matricula')
    .replace(/\bcauculo\b/g, 'calculo')
    .replace(/\bcrecencio\b/g, 'crescencio')
    .replace(/\bcaledario\b/g, 'calendario')
    .replace(/\bfluxogama\b/g, 'fluxograma')
    .replace(/\b(?:estajio|estgio)\b/g, 'estagio')
    .replace(/\b(?:atestdo|atestad)\b/g, 'atestado')
    .replace(/\b(?:protcolo|protoclo)\b/g, 'protocolo')
    .replace(/\b(?:auxilo|auxiilio)\b/g, 'auxilio')
    .replace(/\b(?:bandejao|bandeco)\b/g, 'refeitorio')
    .replace(/\bbusu\b/g, 'buzu')
    .replace(/\bwi[\s-]?fi\b/g, 'eduroam wifi')
    .replace(/\bhj\b/g, 'hoje')
    .replace(/\b(?:amnh|amnha)\b/g, 'amanha')
    .replace(/\bsab\b/g, 'sabado')
    .replace(/\b(?:zap|wpp|whats)\b/g, 'whatsapp')
    .replace(/\b(?:qnt|qnto|qto)\b/g, 'quanto')
    .replace(/\b(?:qts|qtas|qtos)\b/g, 'quantas')
    .replace(/\b(?:discp|diciplina|mteria)\b/g, 'disciplina')
    .replace(/\b(?:diciplinas|mterias)\b/g, 'disciplinas')
    .replace(/\bprofa\b/g, 'professora')
    .replace(/\bprereq(?:uisito)?s?\b/g, 'pre-requisito')
    .replace(/\bpre\s+req\b/g, 'pre-requisito')
    .replace(/\bq\s+aulas\b/g, 'quais aulas')
    .replace(/\bq\s+aula\b/g, 'qual aula')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/-{2,}/g, ' ')
    .trim();
  const parts = raw.split(/\s+/).map((t) => t.replace(/^-+|-+$/g, '')).filter(Boolean);
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const t = parts[i];
    if (t.includes('-')) {
      const segs = t.split('-').filter(Boolean);
      if (segs.length >= 2) { out.push(segs.join('-')); continue; }
    }
    if (i < parts.length - 1 && WORKER_PREFIX.has(t) && !WORKER_STOP.has(parts[i + 1]) && parts[i + 1].length >= 4) {
      out.push(`${t}-${parts[i + 1]}`);
      i += 1;
      continue;
    }
    if (WORKER_STOP.has(t)) continue;
    if (t.length >= 3 || ['si','ti','ia','ru','bd','lp','so','ed'].includes(t)) out.push(t);
  }
  return [...new Set(out)];
};

const listFrom = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);

function termMatchesNorm(haystackNorm, term) {
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (term.includes('-')) {
    const [p, s] = term.split('-');
    const stem = s.length >= 5 && s.endsWith('s') ? `${esc(s.slice(0, -1))}s?` : `${esc(s)}s?`;
    return new RegExp(`(?:^| )(?:${esc(p)} ?${stem}|${esc(p)}${stem})(?: |$)`).test(haystackNorm);
  }
  const base = term.length >= 5 && term.endsWith('s') ? term.slice(0, -1) : term;
  return new RegExp(`(?:^| )${esc(base)}s?(?: |$)`).test(haystackNorm);
}

function scoreText(queryTokens, haystack, phraseNorm = '') {
  const h = norm(haystack);
  if (!h || !queryTokens.length) return { score: 0, matched: 0 };
  let score = 0;
  let matched = 0;
  for (const t of queryTokens) {
    if (termMatchesNorm(h, t)) {
      matched += 1;
      score += t.length >= 4 ? 4 : 2;
    }
  }
  if (!matched) return { score: 0, matched: 0 };
  if (phraseNorm && queryTokens.length >= 2 && new RegExp(`(?:^| )${phraseNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: |$)`).test(h)) {
    score += 10;
  }
  if (matched === queryTokens.length) score += 6;
  return { score, matched };
}

function schedulePeriodLabel() {
  const period = academicData?.period || '2027.1';
  if (academicData?.isPreliminary || academicData?.scheduleStatus === 'preliminar') {
    const raw = String(academicData?.source?.version || 'Prévia 16/12/2026').replace(/\(([^)]+)\)/g, '$1').replace(/\s+/g, ' ').trim();
    return `${period} (${raw})`;
  }
  return period;
}

function schedulePrelimNote() {
  if (!academicData?.isPreliminary && academicData?.scheduleStatus !== 'preliminar') return '';
  const raw = String(academicData?.source?.version || 'Prévia 16/12/2026').replace(/\(([^)]+)\)/g, '$1').replace(/\s+/g, ' ').trim();
  return `\n\n⚠️ **${raw}:** salas ainda não informadas; horários e salas podem sofrer ajustes antes do início das aulas.`;
}

function capitalizeLabel(value = '') {
  const text = String(value || '').trim();
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : '';
}

function formatRoomValue(room = '') {
  const clean = String(room || '').trim();
  if (!clean || /^sala\s+n[aã]o\s+informada$/i.test(clean) || /^n[aã]o\s+informada$/i.test(clean)) return 'Não informada';
  return clean.replace(/^sala\s+/i, '');
}

function formatCreditsLabel(credits) {
  const n = Number(credits || 0);
  if (!n) return '';
  return `${n} ${n === 1 ? 'crédito' : 'créditos'}`;
}

function groupOfferRows(rows) {
  const grouped = [];
  const byKey = new Map();
  for (const s of rows) {
    const key = s.offerCode ? `${s.offerCode}|${s.hours || ''}` : `${s.discipline}|${s.semester}|${s.professor}|${s.hours || ''}|${s.day || ''}`;
    const existing = byKey.get(key);
    if (existing) {
      if (s.day && !existing._days.includes(s.day)) existing._days.push(s.day);
    } else {
      const clone = { ...s, _days: s.day ? [s.day] : [] };
      byKey.set(key, clone);
      grouped.push(clone);
    }
  }
  return grouped.map((item) => ({ ...item, day: item._days.join(' e ') || item.day || '' }));
}

function formatScheduleItem(s, { includeProfessor = true, includeSemester = true } = {}) {
  const credits = formatCreditsLabel(s.credits);
  const offerLine = s.offerCode
    ? `- Oferta: \`${s.offerCode}\`${credits ? ` · ${credits}` : ''}`
    : (credits ? `- Carga: ${credits}` : '');
  const classroomCode = String(s.classroomCode || academicData?.classroomCodes?.[s.discipline] || '').trim();
  const dayText = capitalizeLabel(s.day || s.weekday || '');
  const hoursText = String(s.hours || s.time || s.slot || '').trim();
  const timeText = [dayText, hoursText].filter(Boolean).join(', ');
  const professorName = s.professor || s.teacher || '';
  const lines = [
    `**${s.discipline || s.subject || s.name}**${includeSemester && s.semester ? ` (${s.semester})` : ''}`,
    offerLine,
    includeProfessor && professorName ? `- Professor: ${professorName}` : '',
    timeText ? `- Horário: ${timeText}` : '',
    `- Sala: ${formatRoomValue(s.room)}`,
    classroomCode ? `- Classroom: \`${classroomCode}\`` : ''
  ].filter(Boolean);
  return lines.join('\n');
}

function extractSemesterNumber(qNorm, { allowBareNumber = false } = {}) {
  const direct = qNorm.match(/(?:^|\s)(?:semestre|periodo)\s*([1-8])(?:\s|$)|(?:^|\s)([1-8])\s*(?:o\s*)?(?:semestre|sem|periodo)(?:\s|$)/);
  const directNum = Number(direct?.[1] || direct?.[2] || 0);
  if (directNum >= 1 && directNum <= 8) return directNum;
  const words = { primeiro: 1, segundo: 2, terceiro: 3, quarto: 4, quinto: 5, sexto: 6, setimo: 7, oitavo: 8 };
  for (const [word, num] of Object.entries(words)) {
    if (` ${qNorm} `.includes(` ${word} semestre `) || ` ${qNorm} `.includes(` semestre ${word} `)) return num;
    if (allowBareNumber && qNorm === word) return num;
  }
  if (allowBareNumber) {
    const bare = qNorm.match(/^([1-8])\s*o?$/);
    if (bare) return Number(bare[1]);
  }
  return 0;
}

const WEEKDAY_MAP = [
  ['segunda', 'segunda-feira', 'seg'],
  ['terca', 'terça-feira', 'ter'],
  ['quarta', 'quarta-feira', 'qua'],
  ['quinta', 'quinta-feira', 'qui'],
  ['sexta', 'sexta-feira', 'sex'],
  ['sabado', 'sábado', 'sab'],
  ['domingo', 'domingo', 'dom']
];

function extractDayFilter(qNorm) {
  const hasDayCue = /\b(?:aula|aulas|horario|horarios|tem|quais|dia|grade|disciplina|disciplinas)\b/.test(qNorm);
  for (const [key, label, abbr] of WEEKDAY_MAP) {
    if (` ${qNorm} `.includes(` ${key} `) || ` ${qNorm} `.includes(` ${key} feira `)) return label;
    if (hasDayCue && abbr !== 'sab' && ` ${qNorm} `.includes(` ${abbr} `)) return label;
  }
  return '';
}

function resolveBahiaDate(offsetDays = 0, nowMs = Date.now()) {
  const target = new Date(nowMs + offsetDays * 86400_000);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Bahia',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'long'
    }).formatToParts(target);
    const get = (t) => parts.find((p) => p.type === t)?.value || '';
    const yyyy = get('year');
    const mm = get('month');
    const dd = get('day');
    const wdEn = get('weekday').toLowerCase();
    const enToPt = {
      monday: 'segunda-feira',
      tuesday: 'terça-feira',
      wednesday: 'quarta-feira',
      thursday: 'quinta-feira',
      friday: 'sexta-feira',
      saturday: 'sábado',
      sunday: 'domingo'
    };
    const day = enToPt[wdEn] || '';
    return { iso: `${yyyy}-${mm}-${dd}`, ddmmyyyy: `${dd}/${mm}/${yyyy}`, ddmm: `${dd}/${mm}`, year: Number(yyyy), day };
  } catch {
    return { iso: '', ddmmyyyy: '', ddmm: '', year: 0, day: '' };
  }
}

function calendarNoteForDate(info) {
  const cal = academicData?.calendar2027;
  if (!cal || !info?.iso) return { holiday: '', periodNote: '' };
  let holiday = '';
  if (info.year === 2027 && Array.isArray(cal.feriados)) {
    const hit = cal.feriados.find((f) => String(f).startsWith(info.ddmm));
    if (hit) holiday = hit;
  }
  let periodNote = '';
  if (info.iso < '2027-03-01') {
    periodNote = 'Pelo Calendário 2027, as aulas de **2027.1** começam em **01/03/2027** (os horários abaixo seguem a prévia 2027.1).';
  } else if (info.iso >= '2027-03-25' && info.iso <= '2027-03-27') {
    periodNote = 'Data no período de recesso da **Semana Santa** (25/03 a 27/03/2027).';
  } else if (info.iso >= '2027-06-21' && info.iso <= '2027-06-26') {
    periodNote = 'Data no recesso de **São João** (21/06 a 26/06/2027).';
  } else if (info.iso >= '2027-07-15' && info.iso <= '2027-08-08') {
    periodNote = 'Data entre o encerramento de **2027.1** (14/07) e o início de **2027.2** (09/08/2027).';
  }
  return { holiday, periodNote };
}

function resolveTemporalQuery(qNorm, nowMs = Date.now()) {
  const explicit = extractDayFilter(qNorm);
  if (explicit) {
    return { day: explicit, explicitWeekday: true, isRelative: false, temporalWord: explicit, dateLabel: '', isSunday: explicit === 'domingo', holiday: '', periodNote: '' };
  }
  const hasAmanha = /\bamanha\b/.test(qNorm);
  const hasHoje = /\bhoje\b/.test(qNorm);
  const hasOntem = /\bontem\b/.test(qNorm);
  const hasAgora = /\b(?:agora|proxima\s+aula|proximas\s+aulas)\b/.test(qNorm);
  if (!hasAmanha && !hasHoje && !hasOntem && !hasAgora) return null;
  const offset = hasAmanha ? 1 : hasOntem ? -1 : 0;
  const temporalWord = hasAmanha ? 'amanhã' : hasOntem ? 'ontem' : hasAgora ? 'hoje' : 'hoje';
  const info = resolveBahiaDate(offset, nowMs);
  const { holiday, periodNote } = calendarNoteForDate(info);
  return {
    day: info.day,
    explicitWeekday: false,
    isRelative: true,
    temporalWord,
    dateLabel: info.ddmmyyyy,
    isSunday: info.day === 'domingo',
    holiday,
    periodNote
  };
}

function matchProfessorFromQuery(qNorm, qTokens, professors) {
  const aliasesMap = academicData?.professorAliases || {};
  const professorCue = /\b(?:prof|professor|professora|docente|email|e mail|contato|sala|salas|horario|horarios|aula|aulas)\b/.test(qNorm);
  let exact = null;
  for (const p of professors) {
    const aliases = [p.name, p.identifier, ...(aliasesMap[p.name] || [])]
      .map(norm)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const matched = aliases.find((a) => {
      if (!` ${qNorm} `.includes(` ${a} `)) return false;
      if (a.length <= 4 && qTokens.length > 3 && !professorCue) return false;
      return true;
    });
    if (matched && (!exact || matched.length > exact.alias.length)) exact = { item: p, alias: matched };
  }
  if (exact) return exact.item;

  const profHits = professors
    .map((p) => {
      const text = [p.name, p.fullName, p.email, p.identifier, ...(aliasesMap[p.name] || [])].filter(Boolean).join(' ');
      const res = scoreText(qTokens, text);
      return { item: p, score: res.score };
    })
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score);
  if (profHits.length && (professorCue || profHits[0].score >= 6)) return profHits[0].item;
  return null;
}

const AMBIGUOUS_SHORT_DISCIPLINE_ALIASES = new Set(['so', 'si', 'ma', 'es', 'ca', 'dc']);

function isSafeDisciplineAliasMatch(qNorm, alias, { allowShortStandalone = false } = {}) {
  if (!` ${qNorm} `.includes(` ${alias} `)) return false;
  if (alias.length > 2) return true;
  if (alias === 'si' && /\b(?:curso\s+de\s+si|hub\s+si|bsi|si\s+ifba|si\s+vca)\b/.test(qNorm)) return false;
  if (alias === 'so' && /\bso\s+(?:quero|queria|preciso|precisa|tem|ha|na|no|para|pra|hoje|amanha|um|uma|que|se|o|a|os|as|nao|com|sem|pra)\b/.test(qNorm)) return false;
  if (alias === 'pe' && (/\b(?:a\s+pe|pe\s+de)\b/.test(qNorm) || (/\bde\s+pe\b/.test(qNorm) && !/\b(?:horario|horarios|sala|salas|aula|aulas|professor|professora|prof|disciplina|materia|turma|pre\s+requisito|carga\s+horaria)\s+de\s+pe\b/.test(qNorm)))) return false;
  if (allowShortStandalone && qNorm === alias) return true;
  if (AMBIGUOUS_SHORT_DISCIPLINE_ALIASES.has(alias)) {
    return new RegExp(`(?:^|\\s)(?:horario|horarios|sala|salas|aula|aulas|professor|professora|prof|disciplina|materia|turma|pre\\s+requisito|carga\\s+horaria)\\s+(?:de\\s+|da\\s+|do\\s+)?${alias}(?:\\s|$)|(?:^|\\s)${alias}\\s+(?:horario|horarios|sala|salas|professor|aula|aulas)(?:\\s|$)`).test(qNorm);
  }
  return true;
}

function matchDisciplineFromQuery(qNorm, { allowShortStandalone = false } = {}) {
  const aliasesMap = academicData?.disciplineAliases || {};
  const codesMap = academicData?.disciplineCodes || {};
  let best = null;
  for (const disc of Object.keys(aliasesMap)) {
    const candidates = [disc, codesMap[disc], ...(aliasesMap[disc] || [])]
      .map(norm)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const matched = candidates.find((a) => isSafeDisciplineAliasMatch(qNorm, a, { allowShortStandalone }));
    if (matched && (!best || matched.length > best.alias.length)) best = { discipline: disc, alias: matched };
  }
  if (best) return best.discipline;
  if (` ${qNorm} `.includes(' probabilidade e estatistica ') || ` ${qNorm} `.includes(' estatistica ')) {
    return 'Probabilidade e Estatística';
  }
  return null;
}

function isReligiousExemptionQuery(qNorm) {
  return /\b(?:guarda\s+religiosa|crenca\s+religiosa|motivo\s+religioso|por\s+religiao|prestacao\s+alternativa|adventista|sabatista)\b/.test(qNorm)
    || (/\b(?:religiao|religioso|religiosa|crenca)\b/.test(qNorm) && /\b(?:sabado|aula|prova|falta|faltar|abono|dispensa)\b/.test(qNorm));
}

function isTccSearchQuery(qNorm) {
  if (/\b(?:regras?|regulamento|etapas?|prazo|prazos|notas?|horario|horarios|sala|sup42|sisv34|sisv35)\b/.test(qNorm)) return false;
  return /\b(?:ver|buscar|pesquisar|procurar|encontrar|consultar|listar|exemplos?\s+de)\b.*\b(?:tccs?|monografias?|trabalhos?\s+de\s+conclusao)\b/.test(qNorm)
    || /\b(?:tccs?|monografias?)\b.*\b(?:publicados?|defendidos?|anteriores?|antigos?|sobre|ri\s*ifba|repositorio)\b/.test(qNorm);
}

function matchOptativasFromQuery(qNorm) {
  if (!/\boptativas?\b/.test(qNorm)) return [];
  const letters = new Set();
  const multiRe = /\boptativas?\s+([a-d])(?:\s*(?:e|ou)\s+(?:optativa\s+)?([a-d]))+/g;
  let m;
  while ((m = multiRe.exec(qNorm)) !== null) {
    const seg = m[0].replace(/\boptativas?\b/g, ' ');
    for (const hit of seg.matchAll(/\b([a-d])\b/g)) letters.add(hit[1].toUpperCase());
  }
  for (const hit of qNorm.matchAll(/\boptativa\s*([a-d])\b/g)) {
    letters.add(hit[1].toUpperCase());
  }
  return [...letters].map((l) => `Optativa ${l}`);
}

const OPTATIVA_TITLE_NOTE = '\n\n**Sobre o nome específico das optativas:** na prévia 2027.1 as turmas aparecem apenas como _Optativa A / C / D_; os títulos específicos são definidos pelo Colegiado do BSI (após consulta de oferta) antes da matrícula. Confira o catálogo oficial de optativas do PPC 2024 no app **Fluxogramas**.';

function isSubjectiveRankingQuery(qNorm) {
  return /\b(?:professor(?:es|as?)?|docentes?|materias?|disciplinas?|cadeiras?|aulas?)\b.*\b(?:mais\s+(?:dificil|dificeis|facil|faceis|puxad[oa]s?|pesad[oa]s?|chat[oa]s?|legais?|legal|boas?|bons?)|pior(?:es)?|melhor(?:es)?|carrasco|carrascos|reprova\s+mais)\b/.test(qNorm)
    || /\b(?:mais\s+(?:dificil|dificeis|facil|faceis|puxad[oa]s?|pesad[oa]s?)|pior(?:es)?|melhor(?:es)?|carrasco|carrascos)\b.*\b(?:professor(?:es|as?)?|docentes?|materias?|disciplinas?|cadeiras?)\b/.test(qNorm);
}

function isCalculusHumorQuery(qNorm) {
  return /\b(?:como|dicas?|jeito|forma|segredo)\b[\s\S]{0,90}\b(?:passar|assar|aprovar|aprovado|aprovada)\b[\s\S]{0,70}\b(?:calculo|calc)\b/.test(qNorm)
    || /\b(?:calculo|calc)\b[\s\S]{0,70}\b(?:como|dicas?|jeito|forma|segredo)\b[\s\S]{0,90}\b(?:passar|assar|aprovar|aprovado|aprovada)\b/.test(qNorm);
}

function isGreetingQuery(qNorm) {
  return /^(?:oi|ola|bom\s+dia|boa\s+tarde|boa\s+noite|eae|e\s+ai|salve|hello|hi|tudo\s+bem|obrigado|obrigada|valeu|vlw|tchau|ate\s+mais|perfeito|beleza|blz|ok|okay|certo|entendi|show|massa|legal)$/.test(qNorm);
}

function isHelpOverviewQuery(qNorm) {
  return /^(?:ajuda|help|menu|comandos|o\s+que\s+(?:voce|vc)\s+faz|como\s+funciona|como\s+usar|o\s+que\s+posso\s+perguntar|(?:sobre\s+o\s+)?curso(?:\s+de\s+(?:si|bsi|sistemas(?:\s+de\s+informacao)?))?|bsi|sistemas\s+de\s+informacao)$/.test(qNorm);
}

function scheduleAppComponents() {
  const scheduleUrl = String(academicData?.source?.url || academicData?.shortcuts?.schedule?.url || OFFICIAL_SCHEDULE_URL).trim();
  return [{
    type: 'hub-actions',
    title: 'Ferramentas de horários',
    actions: [
      { id: 'open-grade-app', label: 'Montador de Grade BSI', kind: 'open-url', url: 'apps/grade/' },
      { id: 'open-schedule-sheet', label: 'Quadro de Horários 2027.1 (Planilha)', kind: 'open-url', url: scheduleUrl }
    ]
  }];
}

function buildScheduleClarification({ temporal = null, customIntro = '' } = {}) {
  const periodLabel = schedulePeriodLabel();
  const hasActiveDay = Boolean(temporal?.day && !temporal?.isSunday);
  const dayCap = hasActiveDay ? capitalizeLabel(temporal.day) : '';
  const notes = [];
  if (customIntro) {
    notes.push(customIntro);
  } else if (temporal?.isSunday) {
    const whenText = temporal.dateLabel ? `${capitalizeLabel(temporal.temporalWord)} (${temporal.dateLabel}) é **domingo**` : '**Domingo**';
    notes.push(`${whenText} — não há aulas regulares aos domingos no BSI.`);
  } else if (temporal?.isRelative && temporal?.day) {
    const whenText = temporal.dateLabel ? `${capitalizeLabel(temporal.temporalWord)} (${temporal.dateLabel}) é **${temporal.day}**` : `${capitalizeLabel(temporal.temporalWord)} é **${temporal.day}**`;
    notes.push(`${whenText}.`);
  } else {
    notes.push(`Consulte os horários da prévia **BSI ${periodLabel}**.`);
  }
  if (temporal?.holiday) notes.push(`Feriado no Calendário 2027: **${temporal.holiday}**.`);
  if (temporal?.periodNote) notes.push(temporal.periodNote);
  notes.push('Para mostrar exatamente as suas aulas, informe o **semestre**, a **disciplina** ou o **professor(a)** — ou escolha um semestre abaixo:');
  notes.push('_Dica:_ digite direto um docente ou disciplina (ex.: **"aula Allan"** ou **"Redes"**), ou salve sua grade no **Montador de Grade** para ver **Hoje** e **Amanhã** automaticamente em **Hoje no IFBA**.');

  const options = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
    id: `sem-${n}`,
    label: hasActiveDay ? `${n}º sem. (${dayCap.split('-')[0]})` : `${n}º semestre`,
    value: hasActiveDay ? `Aulas de ${temporal.day} do ${n}º semestre` : `Horários do ${n}º semestre 2027.1`,
    kind: 'choice'
  }));

  return {
    intent: 'clarification',
    cardId: 'schedule-clarification',
    subject: hasActiveDay ? `Aulas de ${temporal.day}` : 'Consultar horários 2027.1',
    text: `**Qual semestre, disciplina ou professor(a)?**\n\n${notes.join('\n\n')}`,
    options,
    components: scheduleAppComponents(),
    sources: scheduleSources(),
    context: {
      kind: 'pending-schedule',
      day: hasActiveDay ? temporal.day : '',
      temporalWord: temporal?.temporalWord || '',
      dateLabel: temporal?.dateLabel || '',
      title: hasActiveDay ? `Aulas de ${temporal.day}` : 'Horários 2027.1'
    }
  };
}

function searchTopicDisambiguationOrClass(query) {
  const qNorm = norm(query);
  if (isReligiousExemptionQuery(qNorm) || isTccSearchQuery(qNorm)) return null;
  const schedules = listFrom(academicData?.scheduleEntries);
  const periodLabel = schedulePeriodLabel();
  const prelimNote = schedulePrelimNote();
  const dayFilter = extractDayFilter(qNorm);
  const scheduleCue = /\b(?:horario|horarios|sala|salas|aula|aulas|dia|dias|prof|professor|professora|docente|quem\s+da|quem\s+ensina|disciplina|disciplinas|turma|turmas|creditos|oferta)\b/.test(qNorm);

  // --- Estágio: disambiguation vs. explicit class schedule (general rules/groups go to FAQ estagio-caens) ---
  const isBaremaEstagio = /\b(?:barema|hora\s+complementar|horas\s+complementares|atividade\s+complementar|atividades\s+complementares)\b/.test(qNorm);
  if (!isBaremaEstagio && (/\bestagios?\b/.test(qNorm) || /\bsisv80\b/.test(qNorm))) {
    const hasGeneralEstagioCue = /\b(?:vaga|vagas|oportunidade|oportunidades|grupo|grupos|whatsapp|iel|ciee|nube|solides|caens|tce|termo|plano|relatorio|60|obrigatorio|nao\s+obrigatorio|regulamento|regras?|documentos?|como\s+(?:funciona|fazer|conseguir|arrumar|achar|encontrar)|quero|onde\s+(?:encontrar|achar|procurar|buscar)|convalida\w*|caracterizacao|clt|mei|pj|trabalho|emprego|autonomo|convenio|prorrogacao)\b/.test(qNorm);
    const isEstagioClass = /\bsisv80\b/.test(qNorm) || (scheduleCue && !hasGeneralEstagioCue);
    if (isEstagioClass) {
      const rows = schedules.filter((s) => s.discipline === 'Estágio Supervisionado' && (!dayFilter || s.day === dayFilter));
      if (rows.length) {
        const blocks = (dayFilter ? rows : groupOfferRows(rows)).map((s) => formatScheduleItem(s)).join('\n\n');
        return {
          intent: 'schedule',
          cardId: 'schedule-discipline',
          subject: 'Estágio Supervisionado',
          text: `**Estágio Supervisionado — ${periodLabel}**\n\n${blocks}${prelimNote}`,
          options: [
            { id: 'estagio-regras-grupos', label: 'Regras, documentos e grupos de estágio', value: 'Regras, documentos e onde encontrar estágio', kind: 'choice' }
          ],
          sources: scheduleSources(),
          context: { kind: 'discipline', discipline: 'Estágio Supervisionado', lastDiscipline: 'Estágio Supervisionado', title: 'Estágio Supervisionado' }
        };
      }
    }
    if (/^(?:estagio|estagios|estagio\s+bsi|sobre\s+estagio|estagio\s+supervisionado|duvida\s+(?:sobre\s+)?estagio)$/.test(qNorm)) {
      return {
        intent: 'disambiguation',
        cardId: 'estagio-disambiguation',
        subject: 'Estágio — escolher assunto',
        text: [
          '**Estágio — o que você procura?**',
          '',
          'Escolha uma das opções abaixo para ir direto ao ponto:',
          '- **Regras, documentos e vagas:** grupos de WhatsApp de estágio, plataformas (IEL, CIEE, Nube, Sólides), CAENS, requisito de 60%, TCE e convalidação',
          '- **Horário da disciplina:** turma de **Estágio Supervisionado** (`SISV80`, 7º sem. / 2027.1)'
        ].join('\n'),
        options: [
          { id: 'estagio-geral', label: 'Regras, documentos e onde encontrar estágio (grupos/vagas)', value: 'Regras, documentos e onde encontrar estágio', kind: 'choice' },
          { id: 'estagio-horario', label: 'Horário de Estágio Supervisionado (7º sem. / 2027.1)', value: 'Horário da disciplina Estágio Supervisionado', kind: 'choice' }
        ],
        sources: [],
        clearsContext: true
      };
    }
  }

  // --- TCC / PFC: disambiguation vs. explicit class schedule ---
  const isTccDeadlineCal = /\b(?:prazo|limite|quando|data|datas)\b/.test(qNorm) && /\b(?:nota|notas|suap|2026\s*2|2027)\b/.test(qNorm);
  if (!isTccDeadlineCal && /\b(?:tcc|pfc|trabalho\s+de\s+conclusao|sup42|sisv34|sisv35)\b/.test(qNorm)) {
    const hasGeneralTccCue = /\b(?:como\s+(?:funciona|fazer)|quero\s+fazer|preciso\s+fazer|regras?|regulamento|etapas?|prazos?|banca|defesa|deposito|orientador|termo\s+de\s+aceite|sumula|monografia|artigo|cep|trocar)\b/.test(qNorm);
    const hasTccCode = /\b(?:sup42|sisv34|sisv35)\b/.test(qNorm);
    const isTcc1 = /\b(?:tcc\s*(?:i|1)|tcci|tcc1|trabalho\s+de\s+conclusao\s+de\s+curso\s*(?:i|1)|sup42|sisv34)\b/.test(qNorm);
    const isTcc2 = /\b(?:tcc\s*(?:ii|2)|tccii|tcc2|trabalho\s+de\s+conclusao\s+de\s+curso\s*(?:ii|2)|sisv35)\b/.test(qNorm);
    if (hasTccCode || (scheduleCue && !hasGeneralTccCue)) {
      let discNames = [];
      if (isTcc1) discNames.push('Trabalho de Conclusão de Curso I');
      if (isTcc2) discNames.push('Trabalho de Conclusão de Curso II');
      if (!discNames.length) discNames = ['Trabalho de Conclusão de Curso I', 'Trabalho de Conclusão de Curso II'];
      let rows = schedules.filter((s) => discNames.includes(s.discipline) && (!dayFilter || s.day === dayFilter));
      if (rows.length > 1) {
        const byCode = rows.filter((s) => s.code && ` ${qNorm} `.includes(` ${norm(s.code)} `));
        if (byCode.length && byCode.length < rows.length) rows = byCode;
      }
      if (rows.length) {
        const blocks = (dayFilter ? rows : groupOfferRows(rows)).map((s) => formatScheduleItem(s)).join('\n\n');
        const heading = discNames.length === 1 ? discNames[0] : 'TCC I e TCC II';
        return {
          intent: 'schedule',
          cardId: 'schedule-discipline',
          subject: heading,
          text: `**${heading} — ${periodLabel}**\n\n${blocks}${prelimNote}`,
          options: [
            { id: 'tcc-regras', label: 'Regras, etapas e prazos do TCC', value: 'Regras e prazos do TCC', kind: 'choice' }
          ],
          sources: scheduleSources(),
          context: { kind: 'discipline', discipline: heading, lastDiscipline: heading, title: heading }
        };
      }
    }
    if (/^(?:tcc|pfc|trabalho\s+de\s+conclusao(?:\s+de\s+curso)?|sobre\s+tcc|duvida\s+(?:sobre\s+)?tcc)$/.test(qNorm)) {
      return {
        intent: 'disambiguation',
        cardId: 'tcc-disambiguation',
        subject: 'TCC / PFC — escolher assunto',
        text: [
          '**TCC / PFC — o que você procura?**',
          '',
          'Escolha uma opção abaixo:',
          '- **Regras, matrícula e prazos:** Termo de Aceite, Súmula, banca, cálculo da nota e prazos 2027',
          '- **Buscar TCCs publicados:** consultar monografias do BSI no Repositório Institucional (RI-IFBA)',
          '- **Horários das disciplinas:** turmas de **TCC I** (`SUP42` / `SISV34`) e **TCC II** (`SISV35`) em 2027.1'
        ].join('\n'),
        options: [
          { id: 'tcc-regras', label: 'Regras, matrícula, banca e prazos do TCC', value: 'Regras e prazos do TCC', kind: 'choice' },
          { id: 'tcc-publicados', label: 'Buscar TCCs publicados do BSI (RI-IFBA)', value: 'Ver TCCs publicados', kind: 'choice' },
          { id: 'tcc-horarios', label: 'Horários de TCC I e TCC II (2027.1)', value: 'Horário de TCC I e TCC II', kind: 'choice' }
        ],
        sources: [],
        clearsContext: true
      };
    }
  }

  // --- ACEX / Extensão: disambiguation vs. explicit class schedule ---
  const isBaremaAcex = /\b(?:barema|hora\s+complementar|horas\s+complementares|atividade\s+complementar|atividades\s+complementares)\b/.test(qNorm);
  if (!isBaremaAcex && /\b(?:acex|extensao|curricularizacao|ext25|ext32|ext39|ext45)\b/.test(qNorm)) {
    const hasGeneralAcexCue = /\b(?:como\s+(?:funciona|fazer)|quero\s+fazer|preciso\s+fazer|regras?|regulamento|o\s+que\s+e|horas?\s+de|comunidade\s+externa|obrigatori\w*)\b/.test(qNorm);
    const hasAcexCode = /\b(?:ext25|ext32|ext39|ext45)\b/.test(qNorm);
    const acexTargets = [];
    if (/\b(?:acex\s*(?:i|1)|ace\s*(?:i|1)|extensao\s*(?:i|1)|ext25)\b/.test(qNorm) && !/\b(?:acex\s*i\s+a\s+iv)\b/.test(qNorm)) acexTargets.push('Atividades Curriculares de Extensão I');
    if (/\b(?:acex\s*(?:ii|2)|ace\s*(?:ii|2)|extensao\s*(?:ii|2)|ext32)\b/.test(qNorm)) acexTargets.push('Atividades Curriculares de Extensão II');
    if (/\b(?:acex\s*(?:iii|3)|ace\s*(?:iii|3)|extensao\s*(?:iii|3)|ext39)\b/.test(qNorm)) acexTargets.push('Atividades Curriculares de Extensão III');
    if (/\b(?:acex\s*(?:iv|4)|ace\s*(?:iv|4)|extensao\s*(?:iv|4)|ext45)\b/.test(qNorm) && !/\b(?:acex\s*i\s+a\s+iv)\b/.test(qNorm)) acexTargets.push('Atividades Curriculares de Extensão IV');
    if (hasAcexCode || (scheduleCue && !hasGeneralAcexCue)) {
      const targetNames = acexTargets.length
        ? acexTargets
        : [
            'Atividades Curriculares de Extensão I',
            'Atividades Curriculares de Extensão II',
            'Atividades Curriculares de Extensão III',
            'Atividades Curriculares de Extensão IV'
          ];
      const rows = schedules.filter((s) => targetNames.includes(s.discipline) && (!dayFilter || s.day === dayFilter));
      if (rows.length) {
        const blocks = (dayFilter ? rows : groupOfferRows(rows)).map((s) => formatScheduleItem(s)).join('\n\n');
        const heading = targetNames.length === 1 ? targetNames[0] : 'ACEX I–IV (Extensão)';
        return {
          intent: 'schedule',
          cardId: 'schedule-discipline',
          subject: heading,
          text: `**${heading} — ${periodLabel}**\n\n${blocks}${prelimNote}`,
          options: [
            { id: 'acex-regras', label: 'Regras da ACEX / Extensão', value: 'Como funciona ACEX / extensão?', kind: 'choice' }
          ],
          sources: scheduleSources(),
          context: { kind: 'discipline', discipline: heading, lastDiscipline: heading, title: heading }
        };
      }
    }
    if (/^(?:acex|extensao|curricularizacao|atividades?\s+curriculares?\s+de\s+extensao|sobre\s+(?:acex|extensao))$/.test(qNorm)) {
      return {
        intent: 'disambiguation',
        cardId: 'acex-disambiguation',
        subject: 'ACEX / Extensão — escolher assunto',
        text: [
          '**ACEX / Extensão — o que você procura?**',
          '',
          'Escolha uma opção abaixo:',
          '- **Regras da ACEX / Extensão:** como funciona a curricularização obrigatória, comunidade externa e relação com o Barema',
          '- **Horários das disciplinas:** turmas de **ACEX I, II, III e IV** na prévia 2027.1'
        ].join('\n'),
        options: [
          { id: 'acex-regras', label: 'Regras da ACEX / Curricularização da Extensão', value: 'Como funciona ACEX / extensão?', kind: 'choice' },
          { id: 'acex-horarios', label: 'Horários de ACEX I–IV (2027.1)', value: 'Horários de ACEX I a IV', kind: 'choice' }
        ],
        sources: [],
        clearsContext: true
      };
    }
  }

  if (/^(?:horas|horas\s+complementares\s+ou\s+extensao|carga\s+horaria\s+complementar)$/.test(qNorm)) {
    return {
      intent: 'disambiguation',
      cardId: 'horas-disambiguation',
      subject: 'Horas — escolher assunto',
      text: '**Horas no BSI — qual categoria você quer consultar?**\n\nEscolha uma opção abaixo:',
      options: [
        { id: 'hrs-acc', label: 'Atividades Complementares / Barema (110h / 200h)', value: 'Como funciona o barema e atividades complementares?', kind: 'choice' },
        { id: 'hrs-acex', label: 'ACEX — Extensão Curricular (330h)', value: 'Como funciona ACEX / extensão?', kind: 'choice' },
        { id: 'hrs-60', label: 'Regra dos 60% (Estágio / Barema)', value: 'Regras, documentos e onde encontrar estágio', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }

  if (/^(?:fluxograma|matriz|matriz\s+curricular|grade\s+curricular)$/.test(qNorm)) {
    return {
      intent: 'disambiguation',
      cardId: 'fluxograma-disambiguation',
      subject: 'Fluxograma — escolher assunto',
      text: '**Fluxograma e Matriz Curricular — o que você procura?**\n\nEscolha uma opção abaixo:',
      options: [
        { id: 'flx-mat', label: 'Fluxograma interativo (PPC 2024 / 2017)', value: 'Diferença entre matriz 2024 e 2017 e optativas', kind: 'choice' },
        { id: 'flx-pre', label: 'Pré-requisitos de uma disciplina', value: 'Qual o pré-requisito?', kind: 'choice' },
        { id: 'flx-grd', label: 'Montador de Grade 2027.1', value: 'grade', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }

  if (/^(?:bolsa|bolsas|bolsas?\s+ifba|bolsas?\s+e\s+auxilios?)$/.test(qNorm)) {
    return {
      intent: 'disambiguation',
      cardId: 'bolsa-disambiguation',
      subject: 'Bolsas — escolher assunto',
      text: '**Bolsas e Auxílios — qual modalidade você procura?**\n\nEscolha uma opção abaixo:',
      options: [
        { id: 'bls-paae', label: 'Auxílios PAAE / Bolsa Estudo (Serviço Social)', value: 'Quais auxílios estudantis existem no PAAE?', kind: 'choice' },
        { id: 'bls-pesq', label: 'PIBIC, PIBITI, Monitoria e Polo de Inovação', value: 'Como participar de PIBIC, PIBITI e monitoria?', kind: 'choice' },
        { id: 'bls-est', label: 'Estágio remunerado e vagas', value: 'Regras, documentos e onde encontrar estágio', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }

  if (/^(?:carteirinha|carteirinhas|carteirinha\s+estudantil|carteirinha\s+de\s+estudante)$/.test(qNorm)) {
    return {
      intent: 'disambiguation',
      cardId: 'carteirinha-disambiguation',
      subject: 'Carteirinha — escolher assunto',
      text: '**Carteirinha e Meia-Entrada — qual documento você precisa?**\n\nEscolha uma opção abaixo:',
      options: [
        { id: 'crt-atuv', label: 'Cartão de ônibus estudantil (ATUV / VoDeBuzu)', value: 'Como funciona o cartão estudantil ATUV e VoDeBuzu?', kind: 'choice' },
        { id: 'crt-cie', label: 'CIE / Meia-entrada (Lei 12.933)', value: 'Como emitir carteirinha CIE meia entrada?', kind: 'choice' },
        { id: 'crt-suap', label: 'Declaração de Matrícula (SUAP)', value: 'Como emitir declaração de matrícula no SUAP?', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }

  if (/^(?:trancamento|trancar|trancar\s+matricula|trancar\s+disciplina)$/.test(qNorm)) {
    return {
      intent: 'disambiguation',
      cardId: 'trancamento-disambiguation',
      subject: 'Trancamento — escolher assunto',
      text: '**Trancamento — o que você quer consultar?**\n\nEscolha uma opção abaixo:',
      options: [
        { id: 'trn-prazos', label: 'Prazos de trancamento no Calendário 2027', value: 'Qual o prazo de trancamento 2027?', kind: 'choice' },
        { id: 'trn-regras', label: 'Regras (total, parcial, 1º semestre)', value: 'Como funciona trancamento total e parcial?', kind: 'choice' },
        { id: 'trn-prot', label: 'Abrir Protocolo oficial', value: 'Como abrir protocolo?', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }

  if (/^(?:biblioteca|livros?)$/.test(qNorm)) {
    return {
      intent: 'disambiguation',
      cardId: 'biblioteca-disambiguation',
      subject: 'Biblioteca — escolher assunto',
      text: '**Biblioteca e Acervos — o que você procura?**\n\nEscolha uma opção abaixo:',
      options: [
        { id: 'bib-perg', label: 'Biblioteca física e Pergamum', value: 'Como funciona o empréstimo na biblioteca Pergamum?', kind: 'choice' },
        { id: 'bib-tcc', label: 'Buscar TCCs publicados (RI-IFBA)', value: 'Ver TCCs publicados', kind: 'choice' },
        { id: 'bib-not', label: 'Repositório BSI 2.0 e provas passadas', value: 'Onde encontro provas passadas do BSI?', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }

  if (/^(?:dp|reprovacao|reprovei|peguei\s+dp|ficar\s+de\s+dp|final|prova\s+final|nota|notas)$/.test(qNorm)) {
    return {
      intent: 'disambiguation',
      cardId: 'prova-disambiguation',
      subject: 'Notas e Provas — escolher assunto',
      text: '**Notas, Prova Final e Reprovação (DP) — o que você precisa ver?**\n\nEscolha uma opção abaixo:',
      options: [
        { id: 'nt-calc', label: 'Quanto preciso tirar na final?', value: 'Quanto preciso tirar na final?', kind: 'choice' },
        { id: 'nt-datas', label: 'Datas das provas finais 2027', value: 'Quando são as provas finais 2027?', kind: 'choice' },
        { id: 'nt-rev', label: 'Segunda chamada e revisão de nota', value: 'Como pedir revisão de nota ou segunda chamada?', kind: 'choice' },
        { id: 'nt-cap', label: 'Limite de faltas (75%) e CAP', value: 'Como funciona o limite de faltas e o CAP?', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }

  if (/^(?:cola|colar)$/.test(qNorm)) {
    return {
      intent: 'disambiguation',
      cardId: 'cola-disambiguation',
      subject: 'Esclarecer assunto',
      text: '**Você quis dizer Colação de Grau ou regras disciplinares (PAPRE)?**\n\nEscolha uma opção abaixo:',
      options: [
        { id: 'cl-grau', label: 'Datas de Colação de Grau 2027', value: 'Quando é a colação de grau 2027?', kind: 'choice' },
        { id: 'cl-papre', label: 'PAPRE / Regulamento Discente (Res. 86/2022)', value: 'O que é PAPRE no regulamento discente 86/2022?', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }

  return null;
}

function searchSpecialShortcuts(query) {
  const qNorm = norm(query);
  if (isGreetingQuery(qNorm)) {
    const isThanks = /^(?:obrigado|obrigada|valeu|vlw|perfeito|beleza|blz|ok|okay|certo|entendi|show|massa|legal|tchau|ate\s+mais)$/.test(qNorm);
    return {
      intent: 'greeting',
      cardId: 'greeting',
      subject: 'Saudação',
      text: isThanks
        ? 'De nada! Se precisar consultar **horários 2027.1**, **calendário acadêmico**, **estágio**, **TCC**, **Barema**, **protocolo** ou **professores**, é só mandar aqui.'
        : 'Olá! Como posso ajudar hoje? Você pode perguntar sobre **horários 2027.1**, **calendário acadêmico**, **estágio**, **TCC**, **Barema**, **protocolo**, **professores** ou **regulamentos do BSI**.',
      sources: [],
      options: [],
      clearsContext: true
    };
  }
  if (isHelpOverviewQuery(qNorm)) {
    return {
      intent: 'greeting',
      cardId: 'help-overview',
      subject: 'Como usar o Assistente do HUB',
      text: [
        '**O que posso responder sobre o BSI — IFBA Vitória da Conquista**',
        '',
        '- **Horários e professores (2027.1):** turmas por semestre, dia da semana, disciplina ou e-mail de docentes',
        '- **Calendário Acadêmico 2027:** datas de matrícula, reajuste, trancamento, feriados, provas finais e colação',
        '- **Regras e procedimentos:** estágio e vagas, TCC I/II, Barema (ACC), ACEX, segunda chamada, notas e frequência',
        '- **Serviços do campus:** Protocolo e SEI, SUAP, auxílios do PAAE, certificados, biblioteca e ônibus (Vodebuzu)'
      ].join('\n'),
      options: [
        { id: 'help-cal', label: 'Calendário 2027', value: 'Calendário acadêmico 2027', kind: 'choice' },
        { id: 'help-hor', label: 'Horários 2027.1', value: 'Quero consultar salas e horários 2027.1', kind: 'choice' },
        { id: 'help-est', label: 'Estágio e vagas', value: 'Regras, documentos e onde encontrar estágio', kind: 'choice' },
        { id: 'help-pro', label: 'Protocolo e setores', value: 'Onde abrir protocolo e contatos dos setores?', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }
  if (isSubjectiveRankingQuery(qNorm)) {
    return {
      intent: 'faq',
      cardId: 'orientacao-dificuldade',
      subject: 'Dificuldade de disciplinas e estudo',
      text: [
        '**Sobre dificuldade de matérias e docentes**',
        '',
        'O Assistente do HUB não faz ranking de professores ou disciplinas, porque a dificuldade varia bastante conforme a base prévia e a rotina de cada estudante.',
        '',
        'Para se planejar melhor no BSI:',
        '- **Pré-requisitos e encadeamento:** veja no app **Fluxogramas** quais matérias travam os semestres seguintes (como _Algoritmos → LP I → LP II / ED_ e _MD I → Cálculo_)',
        '- **Provas passadas e resumos:** consulte o **Repositório BSI 2.0 (Notion)** e o acervo de provas anteriores',
        '- **Apoio acadêmico:** acompanhe editais de **monitoria** e canais gratuitos de revisão de Matemática e Cálculo'
      ].join('\n'),
      components: [{
        type: 'hub-actions',
        title: 'Recursos para se planejar',
        actions: [
          { id: 'dif-flux', label: 'Abrir Fluxogramas BSI', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' },
          { id: 'dif-grade', label: 'Montador de Grade BSI', kind: 'open-url', url: 'apps/grade/' },
          { id: 'dif-notion', label: 'Repositório BSI 2.0 (Notion)', kind: 'open-url', url: 'https://app.notion.com/p/felipejuan/Reposit-rio-BSI-2-0-2d71fedecab280bfb1d6e2a466724fb4' }
        ]
      }],
      options: [
        { id: 'dif-mat', label: 'Canais gratuitos de Cálculo / Matemática', value: 'Onde estudar matemática básica e cálculo?', kind: 'choice' },
        { id: 'dif-provas', label: 'Provas passadas do BSI', value: 'Onde encontro provas passadas do BSI?', kind: 'choice' }
      ],
      sources: dedupeSources([
        { title: 'App Fluxogramas BSI', url: 'apps/fluxogramas/', kind: 'app' },
        { title: 'Repositório BSI 2.0 (Notion)', url: 'https://app.notion.com/p/felipejuan/Reposit-rio-BSI-2-0-2d71fedecab280bfb1d6e2a466724fb4', kind: 'link' }
      ], 2),
      clearsContext: true
    };
  }
  if (isCalculusHumorQuery(qNorm)) {
    const notionUrl = 'https://app.notion.com/p/felipejuan/Reposit-rio-BSI-2-0-2d71fedecab280bfb1d6e2a466724fb4';
    return {
      intent: 'humor',
      cardId: 'calculo-humor',
      subject: 'Como Passar em Cálculo?',
      text: `Depende da sua religião:\n- Se católico, apele para todos os santos;\n- Se evangélico, faça jejum e campanha de oração;\n- Se for umbanda/candomblé, faça despacho pras entidades e pros orixás;\n- Se for ateu, apenas lamento.\n\nMas se estiver sério, acesse o repositório abaixo para dicas e provas anteriores:\n${notionUrl}`,
      attachment: {
        kind: 'gif',
        mime: 'image/gif',
        mimeType: 'image/gif',
        fileName: 'd9luxe-cry.gif',
        alt: 'GIF de humor sobre como passar em Cálculo',
        url: 'https://media1.tenor.com/m/BCrME2FPFTYAAAAd/d9luxe-cry.gif'
      },
      components: [{
        type: 'hub-actions',
        title: 'Atalhos úteis para Cálculo',
        actions: [
          { id: 'calc-flux', label: 'Ver Fluxograma BSI', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' },
          { id: 'calc-media', label: 'Calculadora Média e Final', kind: 'open-url', url: 'index.html#media-final' }
        ]
      }],
      options: [
        { id: 'calc-canais', label: 'Canais gratuitos de Cálculo', value: 'Onde estudar matemática básica e cálculo?', kind: 'choice' }
      ],
      sources: [{ title: 'Repositório BSI 2.0 (Notion)', url: notionUrl, verified: true }],
      clearsContext: true
    };
  }
  if (/^(?:e\s+)?(?:(?:qual|quais)\s+(?:e\s+|seria\s+|serao\s+|sao\s+)?)?(?:o\s+|a\s+|os\s+|as\s+)?(?:nome|nomes|titulo|titulos)(?:\s+(?:real|reais|especifico|especificos|verdadeiro|verdadeiros|oficial|oficiais))?\s+(?:das?\s+)?optativas?(?:\s+(?:[a-d]|2027\s*1))?$/.test(qNorm)) {
    return {
      intent: 'faq',
      cardId: 'optativas-nomes-colegiado',
      subject: 'Nomes das Optativas 2027.1',
      text: [
        '**Nomes das disciplinas optativas (Optativas 2027.1)**',
        '',
        'Na planilha de prévia **2027.1**, as ofertas constam apenas como **Optativa A**, **Optativa C** e **Optativa D** — os títulos específicos ainda não foram divulgados nesta prévia e dependem da definição/consulta de oferta pelo **Colegiado do BSI** antes da matrícula.',
        '',
        'Você pode consultar todas as optativas previstas no PPC 2024 no PDF oficial abaixo ou falar com a Coordenação (`csi.vdc@ifba.edu.br`).'
      ].join('\n'),
      components: [{
        type: 'hub-actions',
        title: 'Optativas BSI',
        actions: [
          { id: 'opt-name-pdf', label: 'Matriz de Optativas 2024 (PDF)', kind: 'open-url', url: 'documents/02_matrizes_curriculares/ifba-vca_bsi_matriz-curricular_optativas_2024.pdf' },
          { id: 'opt-name-flux', label: 'Abrir Fluxogramas BSI', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' }
        ]
      }],
      sources: dedupeSources([
        { title: 'Matriz Curricular de Optativas 2024 (PDF)', url: 'documents/02_matrizes_curriculares/ifba-vca_bsi_matriz-curricular_optativas_2024.pdf', kind: 'document' },
        ...scheduleSources()
      ], 2),
      clearsContext: true
    };
  }
  const isAssistanceQuery = !/\b(?:whatsapp|contato|email|e\s+mail|telefone|ramal|instagram)\b.*\b(?:servico\s+social|assistente\s+social)\b/.test(qNorm)
    && (
      /^(?:auxilio|auxilios|auxilio estudantil|auxilios estudantis|assistencia estudantil|paae|quais auxilios|quais auxilios estudantis|como pedir auxilio|como pedir auxilio estudantil)$/.test(qNorm)
      || /\b(?:paae|auxilio\s+(?:transporte|moradia|alimentacao|oculos|copia|impressao|aquisicoes|estudantil|permanencia)|bolsa\s+(?:estudo|pina|paae))\b/.test(qNorm)
      || /\b(?:como|onde|quais|valor|valores|solicitar|pedir|funciona|edital|inscrever)\b.*\b(?:auxilio|auxilios|assistencia\s+estudantil)\b/.test(qNorm)
    );
  if (isAssistanceQuery) {
    const a = academicData?.assistance || {};
    const sources = dedupeSources([
      a.sourceUrl ? { title: a.sourceTitle || 'Serviço Social — IFBA Vitória da Conquista', url: a.sourceUrl, kind: 'link' } : null,
      a.extraSourceUrl ? { title: a.extraSourceTitle || 'Política de Assistência Estudantil (PDF)', url: a.extraSourceUrl, kind: 'document' } : null
    ], 2);
    return {
      intent: 'assistance',
      cardId: 'auxilios-paae',
      subject: 'Auxílios estudantis',
      text: a.text || 'Consulte o PAAE e o Serviço Social do campus.',
      sources
    };
  }
  return null;
}

function formatPrereqResponse(disc, { usedPrior = false } = {}) {
  const schedules = listFrom(academicData?.scheduleEntries);
  const discRows = schedules.filter((s) => s.discipline === disc);
  const semInfo = discRows[0]?.semester ? ` (${discRows[0].semester})` : '';
  const codeInfo = discRows[0]?.code ? ` · \`${discRows[0].code}\`` : '';
  const prereqsMap = academicData?.prerequisites || {};
  const lookupPrereqs = (matrixKey) => {
    const map = prereqsMap[matrixKey] || {};
    if (Array.isArray(map[disc])) return map[disc];
    const targetNorm = norm(disc).replace(/\balgoritmo\b/, 'algoritmos');
    for (const [k, v] of Object.entries(map)) {
      if (norm(k).replace(/\balgoritmo\b/, 'algoritmos') === targetNorm) return v;
    }
    return null;
  };
  const p2024 = lookupPrereqs('2024');
  const p2017 = lookupPrereqs('2017');
  const formatList = (list) => (list === null ? 'Não consta nesta matriz' : list.length ? list.map((n) => `**${n}**`).join(', ') : 'Nenhum (sem pré-requisito)');
  const lines = [
    `**Pré-requisitos — ${disc}**${semInfo}${codeInfo}`,
    '',
    `- **PPC 2024 (matriz atual):** ${formatList(p2024)}`,
    `- **PPC 2017 (matriz anterior):** ${formatList(p2017)}`,
    '',
    'Confira a árvore completa no app **Fluxogramas** ou filtre automaticamente as disciplinas liberadas no **Montador de Grade BSI**.'
  ];
  return {
    intent: 'faq',
    cardId: 'prereq-discipline',
    subject: `Pré-requisitos — ${disc}`,
    text: lines.join('\n'),
    components: [{
      type: 'hub-actions',
      title: 'Consultar pré-requisitos',
      actions: [
        { id: 'pre-flux-d', label: 'Abrir Fluxogramas (PPC 2024 / 2017)', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' },
        { id: 'pre-grade-d', label: 'Montador de Grade BSI', kind: 'open-url', url: 'apps/grade/' }
      ]
    }],
    sources: dedupeSources([
      { title: 'App Fluxogramas BSI', url: 'apps/fluxogramas/', kind: 'app' },
      { title: 'PPC BSI 2024 (PDF)', url: 'documents/01_ppc/ifba-vca_bsi_ppc_2024.pdf', kind: 'document' }
    ], 2),
    context: { kind: 'discipline', discipline: disc, lastDiscipline: disc, title: disc, ...(usedPrior ? { usedPrior: true } : {}) }
  };
}

function searchAcademic(query, nowMs = Date.now()) {
  const qTokens = tokens(query);
  const qNorm = norm(query);
  if (isReligiousExemptionQuery(qNorm) || isTccSearchQuery(qNorm)) return null;

  // Direct prerequisite lookup for a named discipline (e.g. "pré-requisito de Banco de Dados II")
  if (/\bpre\s+requisitos?\b/.test(qNorm) && !/\bquebra\b/.test(qNorm)) {
    const prereqDisc = matchDisciplineFromQuery(qNorm, { allowShortStandalone: true });
    if (prereqDisc) return formatPrereqResponse(prereqDisc);
  }
  if (/\b(?:trancar|trancamento|jubilamento|jubilad[oa]|jubilar|integralizacao|perda\s+de\s+matricula|cancelamento\s+de\s+matricula|reintegracao|segunda\s+chamada|2a\s+chamada|revisao\s+de\s+(?:prova|exame|nota)|atestado\s+medico|atestado\b.*\b(?:final|falta|protocolo)|exercicios?\s+domiciliares?|atendimento\s+domiciliar|regime\s+domiciliar|abono\s+de\s+faltas?|justificar\s+faltas?|limite\s+de\s+faltas?|teto\s+de\s+faltas?|quantas?\s+faltas?|reprovado\s+por\s+falta|reprovacao\s+direta|frequencia\s+minima|media\s+minima|nota\s+p(?:ra|ara)\s+passar|passar\s+na\s+final|quanto\s+preciso\s+(?:tirar\s+)?(?:na\s+final|pra\s+passar|para\s+passar)|media\s+final|barema|caac|\bacc\b|hora\s+complementar|horas\s+complementares|atividade\s+complementar|sabados?\s+letivos?|provas?\s+(?:passadas?|antigas?|anteriores?)|atividades?\s+(?:passadas?|antigas?)|banco\s+de\s+provas?|ementa|ementas|ementario|plano\s+de\s+ensino|aproveitamento|reaproveitamento|conhecimentos?\s+previos?|\bacp\b|dispensa\s+de\s+(?:disciplina|materia|componente)|transferencia\s+(?:interna|externa)|portador\s+de\s+diploma|caracterizacao\s+de\s+experiencia|convalida\w*\s+(?:de\s+)?estagio|termo\s+de\s+compromisso|grupos?\s+de\s+estagio|vagas?\s+de\s+estagio|lei\s+do\s+estagio|11\.?788|recesso\s+(?:remunerado|do\s+estagio)|10\s+estagiarios|(?:quero|onde|achar|encontrar|procurar|buscar|conseguir|vagas?|grupos?|documentos?|como\s+fazer|regras?)\b[^?!]{0,40}\bestagio|estagio\b[^?!]{0,40}\b(?:vaga|vagas|grupo|grupos|whatsapp|iel|ciee|nube|solides|obrigatorio|nao\s+obrigatorio|clt|trabalho|emprego|autonomo|orientador|convenio|termo|documentos?|regras?|prorrogacao|2024|onde|achar|encontrar)|(?:quero|como|preciso)\s+fazer\s+(?:o\s+)?(?:tcc|pfc|acex|extensao)|termo\s+de\s+aceite|sumula\s+de\s+projeto|trocar\s+(?:de\s+)?orientador|coeficiente\s+de\s+(?:rendimento|aproveitamento)|\bcre\b|\bcap\b|prioridade\s+(?:de\s+|na\s+)?matricula|turma\s+lotada|choque\s+de\s+horario|minimo\s+de\s+disciplinas|co\s*requisito|quebra\s+de\s+pre|capne|napne|acessibilidade|neurodivergent\w*|libras|nome\s+social|ausencia\s+docente|reposicao\s+de\s+aulas?|repor\s+aulas?|professor\s+faltou|docente\s+faltou|btech|b\s+tech|empresa\s+junior|sinistra|atletica|grupy(?:\s*vca)?|comunidade\s+python|coletivo\s+lovelace|lovelace|\benac\b|colegiado|representante\s+discente|\bnde\b|pesquisa\s+publica\s+sei|acompanhar\s+(?:o\s+)?(?:processo|protocolo)|consultar\s+(?:o\s+)?(?:processo|protocolo)|protocolo|protocolar|requerimento|certificados?\s+(?:de|do|da|dos|das)\s+(?:eventos?|week\s*it|sactec|grupy|minicursos?|palestras?|participacao|ifba)|portal\s+(?:de|dos?)\s+certificados?|site\s+(?:de|dos?)\s+certificados?|emitir\s+certificados?|baixar\s+certificados?|certificados\s+conquista|email\s+institucional|e\s+mail\s+institucional|conta\s+institucional|beneficios?\s+(?:do\s+email|estudantis?|de\s+estudante)|github\s+(?:student|education|pack)|jetbrains|office\s*365|microsoft\s*365|azure\s+for\s+students|canva\s+(?:pro|education)|figma\s+education|notion\s+education|eduroam|sem\s+internet|sem\s+conexao|modo\s+offline|funciona\s+offline|usar\s+offline|onibus|buzu|busao|vodebuzu|cittamobi|atuv|\bcie\b|12\.?933|passe\s+estudantil|carteirinha|\bdne\b|meia\s+entrada|refeitorio|cantina|\bru\b|catraca|biometria|quantas?\s+optativas?|grupos?\s+de\s+optativas?|manual\s+(?:de\s+)?sobrevivencia|guia\s+d[eo]s?\s+calouros?|dicas?\s+(?:para|pra)\s+calouros?|manual\s+do\s+dasi|sou\s+calour[oa]|matematica\s+para\s+gente\s+grande|(?:videoaulas?|canal|youtube)\s+(?:do\s+)?(?:prof(?:essor)?\s+)?allan|khan\s+academy|professor\s+ferretto|ferretto|(?:onde\s+estudar|materiais?\s+de\s+estudo|dicas?\s+de\s+estudo|revisar)\b[^?!]{0,40}\b(?:matematica\s+basica|pre\s*calculo|calculo|matematica\s+discreta|mdi|mdii)|papre|regulamento\s+discente|86\/2022|saude\s+mental|apoio\s+psicologico|atendimento\s+psicologico|nuppsi|caps\s*ii|caps[\s-]*ad|\bcvv\b|\b188\b|telefones?\s+(?:de\s+)?emergencia|numeros?\s+(?:de\s+)?emergencia|samu|bombeiros|defesa\s+civil|\b190\b|\b192\b|\b193\b|\b197\b|\b199\b|\b180\b|disque\s+100|endereco\s+do\s+(?:ifba|campus)|zabele|45\.?078[\s-]?900|bloco\s+c|bloco\s+cvt|h408|\bgae\b|pibic|pibiti|polo\s+de\s+inovacao|residencia\s+em\s+tic|arinter|lingoquest|proex|monitoria|canais?\s+de\s+estudo|turno\s+noturno|estudar\s+a\s+noite)\b/.test(qNorm)) return null;

  const professors = listFrom(academicData?.professors);
  const schedules = listFrom(academicData?.scheduleEntries);
  const periodLabel = schedulePeriodLabel();
  const prelimNote = schedulePrelimNote();
  const temporal = resolveTemporalQuery(qNorm, nowMs);
  const dayFilter = temporal && !temporal.isSunday ? temporal.day : '';
  const semesterNum = extractSemesterNumber(qNorm);

  // 1. Match professor (only when not asking about general coordenação/CORES/DASI/secretaria without naming a prof)
  const prof = matchProfessorFromQuery(qNorm, qTokens, professors);
  if (prof) {
    const pName = prof.name || prof.fullName || 'Docente';
    const allProfRows = schedules.filter((s) => (Array.isArray(s.professors) && s.professors.includes(pName)) || norm(s.professor || '') === norm(pName));
    const pSchedules = dayFilter ? allProfRows.filter((s) => s.day === dayFilter) : allProfRows;
    const rowsToShow = dayFilter ? pSchedules : groupOfferRows(pSchedules);
    const wantsContactOnly = /\b(?:email|e\s+mail|contato)\b/.test(qNorm) && !/\b(?:horario|horarios|aula|aulas|sala|salas)\b/.test(qNorm) && !temporal;
    const wantsRoomOnly = /\b(?:sala|salas)\b/.test(qNorm) && !/\b(?:horario|horarios)\b/.test(qNorm);
    const infoLines = [`**${pName}**`, `- E-mail: ${prof.email || 'Não informado'}`];
    if (prof.area || prof.department) infoLines.push(`- Área: ${prof.area || prof.department}`);
    let text = infoLines.join('\n');
    if (!wantsContactOnly) {
      const sectionHeading = wantsRoomOnly ? `**Salas — ${periodLabel}**` : `**Horários — ${periodLabel}**`;
      if (temporal?.isSunday) {
        const regular = groupOfferRows(allProfRows).slice(0, 16).map((s) => formatScheduleItem(s, { includeProfessor: false })).join('\n\n');
        text = `${text}\n\nNão há aulas regulares aos domingos.\n\n${sectionHeading}\n\n${regular}${prelimNote}`;
      } else if (rowsToShow.length) {
        const blocks = rowsToShow.slice(0, 16).map((s) => formatScheduleItem(s, { includeProfessor: false })).join('\n\n');
        const extra = [temporal?.holiday ? `Feriado no Calendário 2027: **${temporal.holiday}**.` : '', temporal?.periodNote || ''].filter(Boolean).join(' ');
        text = `${text}${extra ? `\n\n${extra}` : ''}\n\n${sectionHeading}\n\n${blocks}${prelimNote}`;
      } else if (dayFilter) {
        const regular = groupOfferRows(allProfRows).slice(0, 16).map((s) => formatScheduleItem(s, { includeProfessor: false })).join('\n\n');
        text = `${text}\n\n${sectionHeading}\n\nNão encontrei aulas de **${pName}** em **${dayFilter}** em ${periodLabel}.${regular ? `\n\n**Turmas semanais de ${pName}**\n\n${regular}` : ''}`;
      }
    }
    const profComponents = [{
      type: 'hub-actions',
      title: 'Ferramentas de horários',
      actions: [{ id: 'prof-grade', label: 'Abrir Montador de Grade', kind: 'open-url', url: 'apps/grade/' }]
    }];
    const profOptions = wantsContactOnly
      ? [{ id: 'prof-sched', label: 'Ver horários 2027.1', value: 'Quais horários nesta semana?', kind: 'choice' }]
      : [
          { id: 'prof-today', label: 'Ver aulas de hoje', value: 'Aulas de hoje', kind: 'choice' },
          { id: 'prof-tomorrow', label: 'Ver aulas de amanhã', value: 'Aulas de amanhã', kind: 'choice' }
        ];
    return {
      intent: 'professor',
      cardId: 'professor',
      subject: pName,
      text,
      components: profComponents,
      options: profOptions,
      sources: scheduleSources(),
      context: { kind: 'professor', professor: pName, lastProfessor: pName, title: pName }
    };
  }

  // 1b. Multi-optativa lookup (e.g. "optativa c e d no semestre 2027.1")
  const matchedOptativas = matchOptativasFromQuery(qNorm);
  if (matchedOptativas.length >= 2) {
    const optRows = schedules.filter((s) => matchedOptativas.includes(s.discipline) && (!dayFilter || s.day === dayFilter));
    if (optRows.length) {
      const blocks = (dayFilter ? optRows : groupOfferRows(optRows)).slice(0, 16).map((s) => formatScheduleItem(s)).join('\n\n');
      const heading = matchedOptativas.join(' e ');
      return {
        intent: 'schedule',
        cardId: 'schedule-discipline',
        subject: heading,
        text: `**${heading} — ${periodLabel}**\n\n${blocks}${OPTATIVA_TITLE_NOTE}${prelimNote}`,
        components: [{
          type: 'hub-actions',
          title: 'Optativas e Matriz',
          actions: [
            { id: 'opt-flux', label: 'Abrir Fluxogramas (PPC 2024)', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' },
            { id: 'opt-pdf', label: 'Matriz de Optativas 2024 (PDF)', kind: 'open-url', url: 'documents/02_matrizes_curriculares/ifba-vca_bsi_matriz-curricular_optativas_2024.pdf' }
          ]
        }],
        options: [
          { id: 'opt-real-names', label: 'Qual o nome real das optativas?', value: 'Qual o nome real das optativas?', kind: 'choice' }
        ],
        sources: scheduleSources(),
        context: { kind: 'discipline', discipline: heading, lastDiscipline: matchedOptativas[0], isOptativa: true, title: heading }
      };
    }
  }

  // 2. Match exact discipline / offer code (only when query asks about schedule/room/professor/offer, not general rules)
  const matchedDisc = matchDisciplineFromQuery(qNorm);
  const asksRuleNotSchedule = /\b(?:como\s+funciona|regras?|regulamento|banca|defesa|etapas?|requisitos?|tce|caens|convalidar|comunidade\s+externa)\b/.test(qNorm)
    && !/\b(?:horario|horarios|sala|salas|dia|dias|sup42|sisv34|sisv35|ext25|ext32|ext39|ext45|sisv80)\b/.test(qNorm);
  if (matchedDisc && !asksRuleNotSchedule) {
    let allDiscRows = schedules.filter((s) => (
      s.discipline === matchedDisc
      || (matchedDisc === 'Probabilidade e Estatística' && String(s.discipline || '').startsWith('Probabilidade e Estatística'))
    ));
    if (allDiscRows.length > 1) {
      const byCode = allDiscRows.filter((s) => s.code && ` ${qNorm} `.includes(` ${norm(s.code)} `));
      if (byCode.length && byCode.length < allDiscRows.length) allDiscRows = byCode;
    }
    if (allDiscRows.length) {
      const isOptativa = /^Optativa\s+[A-D]$/i.test(matchedDisc);
      const optNote = isOptativa ? OPTATIVA_TITLE_NOTE : '';
      const redes2Note = matchedDisc === 'Projeto e Administração de Redes' && /\bredes\s*(?:ii|2)\b/i.test(qNorm)
        ? '_(No BSI, a sequência de Redes de Computadores é **Projeto e Administração de Redes** — `SISV65`, 5º semestre.)_\n\n'
        : '';
      const discComponents = isOptativa
        ? [{
            type: 'hub-actions',
            title: 'Optativas e Matriz',
            actions: [
              { id: 'opt-flux', label: 'Abrir Fluxogramas (PPC 2024)', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' },
              { id: 'opt-pdf', label: 'Matriz de Optativas 2024 (PDF)', kind: 'open-url', url: 'documents/02_matrizes_curriculares/ifba-vca_bsi_matriz-curricular_optativas_2024.pdf' }
            ]
          }]
        : [{
            type: 'hub-actions',
            title: 'Grade e Fluxograma',
            actions: [
              { id: 'disc-grade', label: 'Abrir Montador de Grade', kind: 'open-url', url: 'apps/grade/' },
              { id: 'disc-flux', label: 'Abrir Fluxogramas', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' }
            ]
          }];
      const discOptions = isOptativa
        ? [{ id: 'opt-real-names', label: 'Qual o nome real das optativas?', value: 'Qual o nome real das optativas?', kind: 'choice' }]
        : [{ id: 'disc-prereq', label: 'Ver pré-requisitos', value: 'E o pré-requisito?', kind: 'choice' }];
      const discRows = dayFilter ? allDiscRows.filter((s) => s.day === dayFilter) : allDiscRows;
      if (temporal?.isSunday || (dayFilter && !discRows.length)) {
        const regular = groupOfferRows(allDiscRows).slice(0, 16).map((s) => formatScheduleItem(s)).join('\n\n');
        const reason = temporal?.isSunday
          ? 'Não há aulas regulares aos domingos.'
          : `**${matchedDisc}** não tem aula em **${dayFilter}** na prévia ${periodLabel}.`;
        return {
          intent: 'schedule',
          cardId: 'schedule-discipline',
          subject: matchedDisc,
          text: `**${matchedDisc} — ${periodLabel}**\n\n${redes2Note}${reason}\n\n${regular}${optNote}${prelimNote}`,
          components: discComponents,
          options: discOptions,
          sources: scheduleSources(),
          context: { kind: 'discipline', discipline: matchedDisc, lastDiscipline: matchedDisc, isOptativa, title: matchedDisc }
        };
      }
      const rowsToShow = dayFilter ? discRows : groupOfferRows(discRows);
      const blocks = rowsToShow.slice(0, 16).map((s) => formatScheduleItem(s)).join('\n\n');
      const extra = [temporal?.holiday ? `Feriado no Calendário 2027: **${temporal.holiday}**.` : '', temporal?.periodNote || ''].filter(Boolean).join(' ');
      const text = `**${matchedDisc} — ${periodLabel}**${extra ? `\n\n${extra}` : ''}\n\n${redes2Note}${blocks}${optNote}${prelimNote}`;
      return {
        intent: 'schedule',
        cardId: 'schedule-discipline',
        subject: matchedDisc,
        text,
        components: discComponents,
        options: discOptions,
        sources: scheduleSources(),
        context: { kind: 'discipline', discipline: matchedDisc, lastDiscipline: matchedDisc, isOptativa, title: matchedDisc }
      };
    }
  }

  // 3. Match semester schedule (1º to 8º semestre)
  if (semesterNum && /\b(?:horario|horarios|aula|aulas|disciplina|disciplinas|sala|salas|grade|semestre|sem|periodo|quadro|hoje|amanha|ontem|tem|quais)\b/.test(qNorm)) {
    const allSemRows = schedules.filter((s) => Number(s.semesterNumber) === semesterNum);
    if (allSemRows.length) {
      const semComponents = [{
        type: 'hub-actions',
        title: 'Grade e Fluxograma',
        actions: [
          { id: 'sem-grade', label: 'Abrir Montador de Grade', kind: 'open-url', url: 'apps/grade/' },
          { id: 'sem-flux', label: 'Abrir Fluxogramas', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' }
        ]
      }];
      if (temporal?.isSunday) {
        return {
          intent: 'schedule',
          cardId: 'schedule-semester',
          subject: `Horários ${semesterNum}º semestre`,
          text: `**${semesterNum}º semestre — Horários ${periodLabel}**\n\nNão há aulas regulares aos domingos.\n\n${groupOfferRows(allSemRows).slice(0, 20).map((s) => formatScheduleItem(s, { includeSemester: false })).join('\n\n')}${prelimNote}`,
          components: semComponents,
          sources: scheduleSources(),
          context: { kind: 'semester', semester: semesterNum, title: `${semesterNum}º semestre` }
        };
      }
      const semRows = dayFilter ? allSemRows.filter((s) => s.day === dayFilter) : allSemRows;
      if (dayFilter && !semRows.length) {
        return {
          intent: 'schedule',
          cardId: 'schedule-semester',
          subject: `Aulas de ${dayFilter} — ${semesterNum}º semestre`,
          text: `**Aulas de ${dayFilter} — ${semesterNum}º semestre · ${periodLabel}**\n\nNão há aulas do **${semesterNum}º semestre** cadastradas para **${dayFilter}** nesta prévia.\n\nUse o botão abaixo para ver todas as turmas do ${semesterNum}º semestre.${prelimNote}`,
          components: semComponents,
          options: [{ id: `all-sem-${semesterNum}`, label: `Ver semana completa do ${semesterNum}º semestre`, value: `Horários do ${semesterNum}º semestre 2027.1`, kind: 'choice' }],
          sources: scheduleSources(),
          context: { kind: 'semester', semester: semesterNum, title: `${semesterNum}º semestre` }
        };
      }
      const rowsToShow = dayFilter ? semRows : groupOfferRows(semRows);
      const heading = dayFilter
        ? `**Aulas de ${dayFilter} — ${semesterNum}º semestre · ${periodLabel}**`
        : `**${semesterNum}º semestre — Horários ${periodLabel}**`;
      const extra = [temporal?.holiday ? `Feriado no Calendário 2027: **${temporal.holiday}**.` : '', temporal?.periodNote || ''].filter(Boolean).join(' ');
      const blocks = rowsToShow.slice(0, 20).map((s) => formatScheduleItem(s, { includeSemester: false })).join('\n\n');
      const semOptions = dayFilter
        ? [{ id: `all-sem-${semesterNum}`, label: `Ver semana completa do ${semesterNum}º sem.`, value: `Horários do ${semesterNum}º semestre 2027.1`, kind: 'choice' }]
        : [{ id: `sem-${semesterNum}-today`, label: `Aulas de hoje (${semesterNum}º sem.)`, value: `Aula hoje ${semesterNum}º semestre`, kind: 'choice' }];
      return {
        intent: 'schedule',
        cardId: 'schedule-semester',
        subject: `Horários ${semesterNum}º semestre`,
        text: `${heading}${extra ? `\n\n${extra}` : ''}\n\n${blocks}${prelimNote}`,
        components: semComponents,
        options: semOptions,
        sources: scheduleSources(),
        context: { kind: 'semester', semester: semesterNum, title: `${semesterNum}º semestre` }
      };
    }
  }

  // 4. Relative temporal or bare singular Mon-Fri weekday ("aula hoje", "aula amanhã", "aula segunda", "próxima aula", "tem aula domingo")
  const hasScheduleCue = /\b(?:aula|aulas|horario|horarios|disciplina|disciplinas|sala|salas|tem|quais|qual|grade|turma|turmas)\b/.test(qNorm);
  const isBareWeekdayClarify = Boolean(temporal && temporal.explicitWeekday && temporal.day !== 'sábado' && /^(?:(?:tem|qual)\s+)?aula\s+(?:de\s+|na\s+)?(?:segunda|terca|quarta|quinta|sexta)(?:\s+feira)?$/.test(qNorm));
  if (temporal && (temporal.isRelative || temporal.isSunday || isBareWeekdayClarify) && hasScheduleCue) {
    const wantsAllClasses = /\b(?:todas\s+as\s+aulas|todos\s+os\s+semestres|quadro\s+completo|curso\s+inteiro)\b/.test(qNorm);
    if (!wantsAllClasses || temporal.isSunday) {
      return buildScheduleClarification({ temporal });
    }
  }

  // 5. Match explicit day-of-week schedule (e.g. "aula sábado", "quais aulas sábado", "horário sábado", "aulas de segunda feira")
  if (dayFilter && hasScheduleCue) {
    const dayRows = schedules.filter((s) => s.day === dayFilter);
    if (dayRows.length) {
      const heading = `**Aulas de ${dayFilter} — BSI ${periodLabel}**`;
      const blocks = dayRows.slice(0, 20).map((s) => formatScheduleItem(s)).join('\n\n');
      return {
        intent: 'schedule',
        cardId: 'schedule-day',
        subject: `Aulas de ${dayFilter}`,
        text: `${heading}\n\n${blocks}${prelimNote}`,
        sources: scheduleSources(),
        context: { kind: 'day', day: dayFilter, title: `Aulas de ${dayFilter}` }
      };
    }
  }

  // 6. General schedule overview query (e.g. "quadro de horários 2027.1" / "salas e horários")
  if (/\b(?:quadro de horarios?|grade de horarios?|horarios? 2027|horarios? bsi|salas? e horarios?|horarios? e salas?)\b/.test(qNorm)) {
    const offerCount = listFrom(academicData?.offerings).length || 54;
    const text = [
      `**Salas e Horários — BSI ${periodLabel}**`,
      `Estão carregadas **${offerCount} ofertas** (${schedules.length} registros de aula) do **1º ao 8º semestre**. Todas as salas constam como **Não informada** nesta prévia.`,
      '**Como consultar aqui**\n- Por semestre: _"horários do 1º semestre 2027.1"_, _"horários do 7º semestre"_\n- Por dia da semana: _"aulas de sábado"_, _"aulas de segunda-feira"_\n- Por disciplina ou código: _"horário de IHM"_, _"horário de TCC I"_, `SUP42`, `SISV34`\n- Por docente: _"horários do professor Allan"_, _"professora Aline"_'
    ].join('\n\n');
    const overviewGuide = listFrom(academicData?.faqGuides).find((g) => g.id === 'horarios-visao-geral');
    const overviewActions = Array.isArray(overviewGuide?.actions) ? overviewGuide.actions.filter((a) => a?.url) : [];
    const components = overviewActions.length
      ? [{ type: 'hub-actions', title: 'Atalhos de horários', actions: overviewActions.map((item, idx) => ({ id: `horarios-${idx}`, label: item.label || 'Abrir', kind: 'open-url', url: item.url })) }]
      : scheduleAppComponents();
    return { intent: 'schedule', cardId: 'horarios-visao-geral', subject: `Quadro de horários ${academicData?.period || '2027.1'}`, text: `${text}${prelimNote}`, components, sources: scheduleSources(), clearsContext: true };
  }

  // 7. Fallback fuzzy match on schedule entries (never hijack rule/guide queries)
  if (asksRuleNotSchedule) return null;
  const schedHits = schedules
    .map((s) => {
      const res = scoreText(qTokens, [s.discipline, s.offerCode, s.code, s.professor, s.semester, s.day].filter(Boolean).join(' '));
      return { item: s, score: res.score };
    })
    .filter((x) => x.score >= 4)
    .sort((a, b) => b.score - a.score);

  if (schedHits.length && (qNorm.includes('horario') || qNorm.includes('sala') || qNorm.includes('semestre') || qNorm.includes('aula') || schedHits[0].score >= 8)) {
    const rowsToShow = dayFilter
      ? schedHits.map((x) => x.item).filter((s) => s.day === dayFilter)
      : groupOfferRows(schedHits.map((x) => x.item));
    if (rowsToShow.length) {
      const blocks = rowsToShow.slice(0, 12).map((s) => formatScheduleItem(s)).join('\n\n');
      return { intent: 'schedule', subject: query.slice(0, 60), text: `**Horários encontrados — ${periodLabel}**\n\n${blocks}${prelimNote}`, sources: scheduleSources() };
    }
  }

  return null;
}

function searchFaqGuides(query) {
  const guides = [...listFrom(academicData?.faqGuides)].sort((a, b) => Number(b?.priority || 0) - Number(a?.priority || 0));
  if (!guides.length) return null;
  const qNorm = norm(query);
  for (const guide of guides) {
    const excludes = Array.isArray(guide?.exclude) ? guide.exclude : [];
    const excluded = excludes.some((raw) => {
      try { return new RegExp(raw, 'iu').test(qNorm); } catch { return false; }
    });
    if (excluded) continue;
    const patterns = Array.isArray(guide?.patterns) ? guide.patterns : [];
    for (const rawPattern of patterns) {
      try {
        if (new RegExp(rawPattern, 'iu').test(qNorm)) {
          const sources = faqGuideSources(guide);
          const actions = Array.isArray(guide.actions) ? guide.actions.filter((a) => a?.url) : [];
          const components = actions.length
            ? [{ type: 'hub-actions', title: guide.title || 'Atalhos relacionados', actions: actions.map((item, idx) => ({ id: `faq-${guide.id}-${idx}`, label: item.label || 'Abrir', kind: 'open-url', url: item.url })) }]
            : [];
          return {
            intent: guide.id === 'horarios-visao-geral' ? 'schedule' : 'faq',
            cardId: guide.id,
            subject: guide.subject || guide.title || 'Guia do HUB',
            text: guide.text,
            components,
            options: Array.isArray(guide.options) ? guide.options : [],
            sources,
            clearsContext: true
          };
        }
      } catch {}
    }
  }
  return null;
}

function searchCalendar(query) {
  const cal = academicData?.calendar2027;
  if (!cal) return null;
  const qNorm = norm(query);
  const s1 = cal.semesters?.['2027.1'];
  const s2 = cal.semesters?.['2027.2'];
  const rec = cal.recessosEventos || {};
  if (!s1 || !s2) return null;

  // Never hijack religious-exemption, exam-grade-calc, second-call, exam-review, TCC-search, or SUAP-certificate queries
  if (isReligiousExemptionQuery(qNorm) || isTccSearchQuery(qNorm)) return null;
  const isFaqGuidePriority = /\b(?:quanto\s+preciso\s+(?:tirar\s+)?(?:na\s+final|pra\s+passar|para\s+passar)|quanto\s+tira\s+na\s+final|nota\s+p(?:ra|ara)\s+passar|passar\s+na\s+final|nota\s+na\s+final|media\s+final|media\s+minima|reprovacao\s+direta|quantas?\s+faltas?|teto\s+de\s+faltas?|segunda\s+chamada|2a\s+chamada|revisao\s+de\s+(?:prova|exame|nota)|atestado\s+medico|atestado\b.*\b(?:final|falta|protocolo)|exercicios?\s+domiciliares?|atendimento\s+domiciliar|regime\s+domiciliar|quebra\s+de\s+pre|sem\s+pre\s*requisito|co\s*requisito|declaracao\s+de\s+(?:matricula|vinculo)|atestado\s+de\s+matricula|comprovante\s+de\s+(?:matricula|vinculo)|como\s+funciona|onde\s+ver|onde\s+abrir|como\s+pedir|como\s+emitir|aproveitamento|reaproveitamento|conhecimentos?\s+previos?|\bacp\b|dispensa\s+de\s+(?:disciplina|materia|componente)|transferencia\s+(?:interna|externa)|portador\s+de\s+diploma|jubilamento|jubilad[oa]|jubilar|prazo\s+maximo\s+(?:de\s+integralizacao|para\s+(?:formar|concluir))|tempo\s+maximo|integralizacao\s+curricular|perda\s+de\s+matricula|cancelamento\s+de\s+matricula|trancamento\s+(?:total|parcial)|posso\s+trancar|quantos?\s+(?:semestres?|anos?|vezes?)\s+.*\b(?:trancar|trancamento|formar|concluir)|destrancar|provas?\s+(?:passadas?|antigas?|anteriores?)|atividades?\s+(?:passadas?|antigas?)|ementa|ementas|ementario|plano\s+de\s+ensino|caracterizacao\s+de\s+experiencia|aproveitamento\s+profissional|convalida\w*\s+(?:de\s+)?estagio|termo\s+de\s+compromisso|grupos?\s+de\s+estagio|vagas?\s+de\s+estagio|lei\s+do\s+estagio|11\.?788|recesso\s+(?:remunerado|do\s+estagio)|10\s+estagiarios|(?:quero|onde|achar|encontrar|procurar|buscar|conseguir|vagas?|grupos?|documentos?|como\s+fazer|regras?)\b[^?!]{0,40}\bestagio|estagio\b[^?!]{0,40}\b(?:vaga|vagas|grupo|grupos|whatsapp|iel|ciee|nube|solides|obrigatorio|nao\s+obrigatorio|clt|trabalho|emprego|autonomo|orientador|convenio|termo|documentos?|regras?|prorrogacao|2024|onde|achar|encontrar)|(?:quero|como|preciso)\s+fazer\s+(?:o\s+)?(?:tcc|pfc|acex|extensao)|termo\s+de\s+aceite|sumula\s+de\s+projeto|trocar\s+(?:de\s+)?orientador|banca\s+de\s+tcc|coeficiente\s+de\s+(?:rendimento|aproveitamento)|\bcre\b|\bcap\b|prioridade\s+(?:de\s+|na\s+)?matricula|turma\s+lotada|choque\s+de\s+horario|minimo\s+de\s+disciplinas|capne|napne|acessibilidade|neurodivergent\w*|libras|nome\s+social|ausencia\s+docente|reposicao\s+de\s+aulas?|repor\s+aulas?|btech|b\s+tech|empresa\s+junior|sinistra|atletica|grupy(?:\s*vca)?|comunidade\s+python|coletivo\s+lovelace|lovelace|\benac\b|colegiado|representante\s+discente|\bnde\b|caac|\bacc\b|pesquisa\s+publica\s+sei|acompanhar\s+(?:o\s+)?(?:processo|protocolo)|consultar\s+(?:o\s+)?(?:processo|protocolo)|protocolo|protocolar|requerimento|certificados?\s+(?:de|do|da|dos|das)\s+(?:eventos?|week\s*it|sactec|grupy|minicursos?|palestras?|participacao|ifba)|portal\s+(?:de|dos?)\s+certificados?|site\s+(?:de|dos?)\s+certificados?|emitir\s+certificados?|baixar\s+certificados?|certificados\s+conquista|email\s+institucional|e\s+mail\s+institucional|conta\s+institucional|beneficios?\s+(?:do\s+email|estudantis?|de\s+estudante)|github\s+(?:student|education|pack)|jetbrains|office\s*365|microsoft\s*365|azure\s+for\s+students|canva\s+(?:pro|education)|figma\s+education|notion\s+education|eduroam|sem\s+internet|sem\s+conexao|modo\s+offline|funciona\s+offline|usar\s+offline|onibus|buzu|busao|vodebuzu|cittamobi|atuv|\bcie\b|12\.?933|passe\s+estudantil|carteirinha|\bdne\b|meia\s+entrada|refeitorio|cantina|\bru\b|catraca|biometria|quantas?\s+optativas?|grupos?\s+de\s+optativas?|manual\s+(?:de\s+)?sobrevivencia|guia\s+d[eo]s?\s+calouros?|dicas?\s+(?:para|pra)\s+calouros?|manual\s+do\s+dasi|sou\s+calour[oa]|matematica\s+para\s+gente\s+grande|(?:videoaulas?|canal|youtube)\s+(?:do\s+)?(?:prof(?:essor)?\s+)?allan|khan\s+academy|professor\s+ferretto|ferretto|papre|regulamento\s+discente|86\/2022|saude\s+mental|apoio\s+psicologico|atendimento\s+psicologico|nuppsi|caps\s*ii|caps[\s-]*ad|\bcvv\b|\b188\b|telefones?\s+(?:de\s+)?emergencia|numeros?\s+(?:de\s+)?emergencia|samu|bombeiros|defesa\s+civil|\b190\b|\b192\b|\b193\b|\b197\b|\b199\b|\b180\b|disque\s+100|endereco\s+do\s+(?:ifba|campus)|zabele|45\.?078[\s-]?900|bloco\s+c|bloco\s+cvt|h408|\bgae\b|pibic|pibiti|polo\s+de\s+inovacao|residencia\s+em\s+tic|arinter|lingoquest|proex|monitoria|canais?\s+de\s+estudo|turno\s+noturno|estudar\s+a\s+noite)\b/.test(qNorm);
  if (isFaqGuidePriority && !/\bcalendario\b/.test(qNorm)) return null;

  const hasExplicitCalendarKeyword = /\b(?:calendario|feriado|feriados|ferias|recesso|carnaval|semana\s+santa|sao\s+joao|sactec|novembro\s+negro|colacao|formatura|diploma|trancamento|trancar|reintegracao|provas?\s+finais|renovacao|rematricula|reajuste|acolhimento|sabados?\s+letivos?|2028)\b/.test(qNorm)
    || /\b(?:inicio|comeca|comecam|comeco|termino|termina|fim|volta|voltam|retorno)\b.*\b(?:semestre|aulas|ano\s+letivo)\b/.test(qNorm)
    || /\b(?:quando|datas?|prazo)\b.*\b(?:matricula|aulas|provas?\s+finais|ferias)\b/.test(qNorm)
    || /\b(?:ate\s+que\s+dia|quando|prazo|limite|ultimo\s+dia)\b.*\b(?:notas?|resultados?\s+parciais?|media\s+parcial)\b/.test(qNorm)
    || /\b(?:passar|lancar|postar|divulgar|publicar|entregar|sair|saem)\b.*\b(?:notas?|resultados?)\b/.test(qNorm)
    || /\b(?:notas?|pfc|tcc)\b.*\b(?:suap|prazo|limite|2026\s*2|antes\s+da\s+final)\b/.test(qNorm)
    || /\b(?:prazo|limite)\b.*\b(?:notas?|pfc|tcc)\b/.test(qNorm);
  const isScheduleQuery = /\b(?:horario|horarios|quadro|grade|sala|salas|prof|professor|professora|docente|disciplina|disciplinas|oferta|creditos|sup42|sisv34|sisv35)\b/.test(qNorm)
    || extractSemesterNumber(qNorm) > 0
    || Boolean(extractDayFilter(qNorm));
  if (isScheduleQuery && !hasExplicitCalendarKeyword) return null;

  const isCalendarTopic = hasExplicitCalendarKeyword || /\b2027\b/.test(qNorm);
  if (!isCalendarTopic) return null;

  const calSources = calendarSources(cal);
  const sc = academicData?.shortcuts?.calendar || {};
  const appUrl = String(sc.url || 'apps/calendario/').trim();
  const pdfUrl = String(sc.pdfUrl || 'apps/calendario/docs/calendario-academico-ifba-vca-2027.pdf').trim();
  const sourceTitle = String(sc.sourceTitle || `Calendário Acadêmico IFBA VCA 2027 — Graduação (Processo SEI ${cal.processoSei})`).trim();
  const calComponents = [{
    type: 'hub-actions',
    title: 'Calendário Acadêmico 2027',
    actions: [{ id: 'cal-app', label: 'Abrir Calendário Acadêmico', kind: 'open-url', url: appUrl }]
  }];

  if (/\b(?:sabados?\s+letivos?)\b/.test(qNorm)) {
    const text = `**Sábados Letivos — Graduação 2027**\nProcesso SEI \`${cal.processoSei}\`\n\n- **2027.1:** **${s1.sabadosLetivos} sábados letivos** (${s1.diasLetivos} dias letivos, de ${s1.inicio} a ${s1.termino})\n- **2027.2:** **${s2.sabadosLetivos} sábados letivos** (${s2.diasLetivos} dias letivos, de ${s2.inicio} a ${s2.termino})\n\nPara consultar as disciplinas com aula aos sábados na prévia 2027.1, pergunte _"aulas de sábado"_.`;
    return { intent: 'calendar', cardId: 'calendar-sabados', subject: 'Sábados letivos 2027', text, components: calComponents, sources: calSources, clearsContext: true };
  }

  if (/\b(?:feriado|feriados)\b/.test(qNorm)) {
    const text = `**Feriados — Calendário Acadêmico 2027**\n\n${(cal.feriados || []).map((f) => `- ${f}`).join('\n')}`;
    return { intent: 'calendar', cardId: 'calendar-feriados', subject: 'Feriados 2027', text, components: calComponents, sources: calSources, clearsContext: true };
  }

  if (/\b(?:ferias|recesso|carnaval|semana santa|sao joao|sactec|novembro negro)\b/.test(qNorm)) {
    const text = `**Recessos, Férias Docentes e Eventos — 2027**\n\n- Férias docentes (1ª parcela): ${rec.feriasDocentes1}\n- Férias docentes (2ª parcela): ${rec.feriasDocentes2}\n- Carnaval: ${rec.carnaval}\n- Semana Santa: ${rec.semanaSanta}\n- São João: ${rec.saoJoao}\n- SACTEC: ${rec.sactec}\n- Novembro Negro: ${rec.novembroNegro}\n- Previsão de início de 2028.1: **${rec.previsaoInicio2028_1}**`;
    return { intent: 'calendar', cardId: 'calendar-recessos', subject: 'Recessos e eventos 2027', text, components: calComponents, sources: calSources, clearsContext: true };
  }

  if (/\b(?:trancamento|trancar|reintegracao)\b/.test(qNorm)) {
    const text = `**Prazos de Trancamento, ACP e Reintegração — 2027**\nProcesso SEI \`${cal.processoSei}\`\n\n**2027.1**\n- Trancamento (25%) e Conhecimentos Prévios: até **${s1.limiteTrancamento25}**\n- Guarda religiosa: até **${s1.limiteGuardaReligiosa}**\n\n**2027.2**\n- Trancamento (25%) e Conhecimentos Prévios: até **${s2.limiteTrancamento25}**\n- Guarda religiosa: até **${s2.limiteGuardaReligiosa}**\n\n**Reintegração de curso**\n- Para 2027.2: até **18/06/2027**\n- Para 2028.1: até **26/11/2027**`;
    return { intent: 'calendar', cardId: 'calendar-trancamento', subject: 'Prazos de trancamento 2027', text, components: calComponents, sources: calSources, clearsContext: true };
  }

  if (/\b(?:colacao|formatura|diploma)\b/.test(qNorm)) {
    const text = `**Colação de Grau Ordinária — Graduação 2027**\n\n- **1ª Colação de Grau:** **${s1.colacaoGrauOrdinaria}** (requerimento até ${s1.requerimentoColacaoGrau})\n- **2ª Colação de Grau:** **${s2.colacaoGrauOrdinaria}** (requerimento até ${s2.requerimentoColacaoGrau})`;
    return { intent: 'calendar', cardId: 'calendar-colacao', subject: 'Colação de Grau 2027', text, components: calComponents, sources: calSources, clearsContext: true };
  }

  if (/\b(?:prova final|provas finais|notas suap|resultado|resultados|pfc)\b/.test(qNorm)
    || /\b(?:passar|lancar|postar|divulgar|publicar|entregar|sair|saem|ate\s+que\s+dia|prazo|limite)\b.*\b(?:notas?|resultados?\s+parciais?)\b/.test(qNorm)
    || (/\b(?:notas?|resultados?)\b/.test(qNorm) && /\b(?:antes\s+da\s+final|parciais?|suap|final)\b/.test(qNorm))
    || (/\btcc\b/.test(qNorm) && /\b(?:nota|notas|prazo|limite)\b/.test(qNorm))) {
    const text = `**Provas Finais, Resultados e Notas — 2027**\n\n**2027.1**\n- Resultados parciais (antes da final): **${s1.resultadosParciais}**\n- Provas finais: **${s1.provasFinais}**\n- Resultados finais e SUAP: **${s1.resultadosFinais}**\n\n**2027.2**\n- Resultados parciais (antes da final): **${s2.resultadosParciais}**\n- Provas finais: **${s2.provasFinais}**\n- Resultados finais: **${s2.resultadosFinais}**\n- Último dia de notas no SUAP: **${s2.ultimoDiaNotasSuap}**\n\n**Limite de notas de PFC / TCC**\n- 2026.2: até **${s1.limiteNotasPfcTccAnterior2026_2}**\n- 2027.1: até **${s1.limiteNotasPfcTcc}**\n- 2027.2: até **${s2.limiteNotasPfcTcc}**`;
    return { intent: 'calendar', cardId: 'calendar-provas-finais', subject: 'Provas finais e notas 2027', text, components: calComponents, sources: calSources, clearsContext: true };
  }

  if (/\b(?:renovacao|rematricula|reajuste|acolhimento)\b/.test(qNorm) || (/\bmatricula\b/.test(qNorm) && /\b(?:quando|data|datas|prazo|2027)\b/.test(qNorm))) {
    const text = `**Matrículas e Acolhimento — Graduação 2027**\n\n**2027.1**\n- Renovação de matrícula: **${s1.renovacaoMatricula}**\n- Reajustes: **${s1.reajustesMatricula}**\n- Orientação da coordenação: ${s1.orientacaoCoordenacao}\n- Acolhimento de ingressantes: ${s1.acolhimentoIngressantes}\n\n**2027.2**\n- Renovação de matrícula: **${s2.renovacaoMatricula}**\n- Reajustes: **${s2.reajustesMatricula}**\n- Orientação da coordenação: ${s2.orientacaoCoordenacao}\n- Acolhimento de ingressantes: ${s2.acolhimentoIngressantes}`;
    return { intent: 'calendar', cardId: 'calendar-matriculas', subject: 'Matrículas 2027', text, components: calComponents, sources: calSources, clearsContext: true };
  }

  const text = `**Calendário Acadêmico 2027 — Graduação (IFBA VCA)**\nProcesso SEI \`${cal.processoSei}\`\n\n**2027.1** (${s1.diasLetivos} dias letivos)\n- Renovação de matrícula: ${s1.renovacaoMatricula}\n- Reajustes: ${s1.reajustesMatricula}\n- Período de aulas: **${s1.inicio}** a **${s1.termino}**\n- Trancamento (25%) e Conhecimentos Prévios: até **${s1.limiteTrancamento25}**\n- Provas finais: ${s1.provasFinais}\n- Resultados finais e SUAP: ${s1.resultadosFinais}\n- 1ª Colação de Grau: ${s1.colacaoGrauOrdinaria} (requerimento até ${s1.requerimentoColacaoGrau})\n\n**2027.2** (${s2.diasLetivos} dias letivos)\n- Renovação de matrícula: ${s2.renovacaoMatricula}\n- Reajustes: ${s2.reajustesMatricula}\n- Período de aulas: **${s2.inicio}** a **${s2.termino}**\n- Trancamento (25%) e Conhecimentos Prévios: até **${s2.limiteTrancamento25}**\n- Provas finais: ${s2.provasFinais}\n- Resultados finais: ${s2.resultadosFinais} (SUAP até ${s2.ultimoDiaNotasSuap})\n- 2ª Colação de Grau: ${s2.colacaoGrauOrdinaria} (requerimento até ${s2.requerimentoColacaoGrau})\n\n**Recessos e eventos**\n- Férias docentes: ${rec.feriasDocentes1} e ${rec.feriasDocentes2}\n- Carnaval: ${rec.carnaval}\n- Semana Santa: ${rec.semanaSanta}\n- São João: ${rec.saoJoao}\n- SACTEC: ${rec.sactec}\n- Novembro Negro: ${rec.novembroNegro}\n- Previsão de início de 2028.1: **${rec.previsaoInicio2028_1}**`;
  return {
    intent: 'calendar',
    cardId: 'calendar-geral',
    subject: 'Calendário Acadêmico 2027',
    text,
    attachment: {
      kind: 'image',
      mime: 'image/png',
      mimeType: 'image/png',
      fileName: 'calendario-academico-2027.png',
      alt: 'Calendário Acadêmico IFBA Vitória da Conquista 2027 — Graduação',
      url: 'apps/assistente/assets/calendario-academico-2027.png',
      primaryAction: { label: 'Abrir Calendário Acadêmico', url: appUrl },
      secondaryAction: { label: 'Abrir imagem em tela cheia', url: 'apps/assistente/assets/calendario-academico-2027.png' }
    },
    components: [
      { type: 'document', docId: 'canonical-calendar', title: sourceTitle, url: pdfUrl, pdfUrl, page: 1, heading: 'Calendário Acadêmico 2027' },
      ...calComponents
    ],
    sources: calSources,
    clearsContext: true
  };
}

function searchUnderspecifiedOrMeta(query, nowMs = Date.now()) {
  const qNorm = norm(query);
  if (!qNorm) return null;

  // Bare grade / montador de grade
  if (/^(?:grade|montar\s+grade|montador\s+de\s+grade|montar\s+horario|montar\s+minha\s+grade|grade\s+bsi)$/.test(qNorm)) {
    return {
      intent: 'schedule',
      cardId: 'montador-grade',
      subject: 'Montador de Grade BSI 2027.1',
      text: '**Montador de Grade BSI — 2027.1**\n\nMonte sua grade semanal sem choque de horários, marque no fluxograma as disciplinas já cursadas para liberar apenas o que você pode cursar e acompanhe carga horária e teto de faltas diretamente no app **Montador de Grade BSI**.',
      components: scheduleAppComponents(),
      options: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
        id: `grade-sem-${n}`,
        label: `Horários ${n}º sem.`,
        value: `Horários do ${n}º semestre 2027.1`,
        kind: 'choice'
      })),
      sources: dedupeSources([
        { title: 'App Montador de Grade BSI', url: 'apps/grade/', kind: 'app' },
        ...scheduleSources()
      ], 2),
      clearsContext: true
    };
  }

  // Bare schedule / room / class nouns without entity
  if (/^(?:horario|horarios|aula|aulas|minha\s+aula|minhas\s+aulas|qual\s+(?:a\s+)?aula|quais\s+aulas|tem\s+aula|sala|salas|qual\s+a\s+sala|onde\s+e\s+a\s+aula|ensalamento|turma|turmas)$/.test(qNorm)) {
    return buildScheduleClarification();
  }

  // Bare contact / email / professor / room of professor without naming someone
  if (/^(?:email|e\s+mail|qual\s+o\s+email|contato|contatos|whatsapp|telefone|prof|professor|professora|professores|docente|docentes|email\s+(?:do|da|de)\s+professor[ae]?|contato\s+(?:do|da|de)\s+professor[ae]?|sala\s+(?:do|da|de)\s+professor[ae]?|horario\s+(?:do|da|de)\s+professor[ae]?)$/.test(qNorm)) {
    const wantsRoom = /\bsala\b/.test(qNorm);
    return {
      intent: 'clarification',
      cardId: 'contact-clarification',
      subject: wantsRoom ? 'Consultar sala ou horário de docente' : 'Consultar contato ou e-mail',
      text: wantsRoom
        ? '**De qual professor(a) você quer ver a sala ou os horários?**\n\nDigite o nome ou sobrenome do docente (ex.: _"Allan"_, _"Aline"_, _"Luís Paulo"_).'
        : '**De qual professor(a) ou setor você precisa do contato?**\n\nDigite o nome do docente ou escolha um setor oficial abaixo:',
      options: [
        { id: 'ctx-coord', label: 'Coordenação BSI', value: 'E-mail da coordenação', kind: 'choice' },
        { id: 'ctx-cores', label: 'CORES (Secretaria)', value: 'Contato da CORES', kind: 'choice' },
        { id: 'ctx-caens', label: 'CAENS (Estágios)', value: 'Como funciona o estágio supervisionado e o CAENS?', kind: 'choice' },
        { id: 'ctx-capne', label: 'CAPNE', value: 'WhatsApp do CAPNE', kind: 'choice' },
        { id: 'ctx-ss', label: 'Serviço Social', value: 'Contato do serviço social', kind: 'choice' }
      ],
      sources: [],
      context: { kind: 'pending-contact', wantsRoom, title: wantsRoom ? 'Sala de docente' : 'Contato / E-mail' }
    };
  }

  // Bare prerequisite / workload query without discipline
  if (/^(?:pre\s+requisito|pre\s+requisitos|qual\s+(?:e\s+)?o\s+pre\s+requisito|quais\s+(?:sao\s+)?os\s+pre\s+requisitos|requisito|requisitos|carga\s+horaria|creditos)$/.test(qNorm)) {
    return {
      intent: 'clarification',
      cardId: 'prereq-clarification',
      subject: 'Pré-requisitos e carga horária',
      text: '**De qual disciplina você quer consultar o pré-requisito ou a carga horária?**\n\nOs pré-requisitos mudam conforme a matriz (**PPC 2024** vs. **PPC 2017**). Digite o nome da disciplina ou confira o mapa interativo no app **Fluxogramas**.',
      components: [{
        type: 'hub-actions',
        title: 'Matriz e pré-requisitos',
        actions: [
          { id: 'pre-flux', label: 'Abrir Fluxogramas (PPC 2024 / 2017)', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' },
          { id: 'pre-grade', label: 'Montador de Grade BSI', kind: 'open-url', url: 'apps/grade/' }
        ]
      }],
      sources: dedupeSources([{ title: 'App Fluxogramas BSI', url: 'apps/fluxogramas/', kind: 'app' }], 1),
      context: { kind: 'pending-prereq', title: 'Pré-requisitos' }
    };
  }

  // Bare "prova" / "provas" disambiguation
  if (/^(?:prova|provas|avaliacao|avaliacoes)$/.test(qNorm)) {
    return {
      intent: 'disambiguation',
      cardId: 'prova-disambiguation',
      subject: 'Provas — escolher assunto',
      text: [
        '**Provas — o que você procura?**',
        '',
        'Escolha uma opção abaixo:',
        '- **Datas das provas finais 2027:** calendário oficial de 2027.1 e 2027.2',
        '- **Nota na final e média:** fórmula `MF = (2 × MP + PF) / 3` e média mínima',
        '- **Segunda chamada e revisão:** prazos de protocolo e atestado',
        '- **Provas passadas:** acervo do Google Drive com avaliações anteriores'
      ].join('\n'),
      options: [
        { id: 'prv-datas', label: 'Datas das provas finais 2027', value: 'Quando são as provas finais 2027?', kind: 'choice' },
        { id: 'prv-nota', label: 'Quanto preciso na final?', value: 'Quanto preciso tirar na final?', kind: 'choice' },
        { id: 'prv-2ch', label: 'Segunda chamada e revisão', value: 'Perdi a prova, posso fazer segunda chamada?', kind: 'choice' },
        { id: 'prv-drive', label: 'Provas passadas (Drive)', value: 'Onde encontro provas passadas do BSI?', kind: 'choice' }
      ],
      sources: [],
      clearsContext: true
    };
  }

  // Bare yes/no or ultra-short generic words that must never dump random PDFs
  if (/^(?:sim|nao|talvez|n|s|documentos?|links?|apps?|ferramentas?|site|portal)$/.test(qNorm)) {
    return {
      intent: 'clarification',
      cardId: 'generic-clarification',
      subject: 'Escolher assunto',
      text: 'Qual assunto você quer consultar agora? Você pode escolher uma opção rápida abaixo ou digitar o nome de um **professor**, **disciplina**, **semestre** ou **regulamento**.',
      options: [
        { id: 'gen-hor', label: 'Horários 2027.1', value: 'Quero consultar salas e horários 2027.1', kind: 'choice' },
        { id: 'gen-cal', label: 'Calendário 2027', value: 'Calendário acadêmico 2027', kind: 'choice' },
        { id: 'gen-est', label: 'Estágio e vagas', value: 'Regras, documentos e onde encontrar estágio', kind: 'choice' },
        { id: 'gen-pro', label: 'Protocolo e setores', value: 'Onde abrir protocolo e contatos dos setores?', kind: 'choice' }
      ],
      sources: []
    };
  }

  return null;
}

function resolveWithContext(query, priorContext, nowMs = Date.now()) {
  if (!priorContext || typeof priorContext !== 'object') return null;
  const qNorm = norm(query);
  if (!qNorm || qNorm.length > 90) return null;
  const qTokens = tokens(query);
  const professors = listFrom(academicData?.professors);
  const schedules = listFrom(academicData?.scheduleEntries);
  const periodLabel = schedulePeriodLabel();
  const prelimNote = schedulePrelimNote();

  if (priorContext.kind === 'pending-schedule') {
    const dayFilter = String(priorContext.day || '').trim();
    const semNum = extractSemesterNumber(qNorm, { allowBareNumber: true });
    if (semNum) {
      const allSemRows = schedules.filter((s) => Number(s.semesterNumber) === semNum);
      const semRows = dayFilter ? allSemRows.filter((s) => s.day === dayFilter) : allSemRows;
      if (dayFilter && !semRows.length) {
        return {
          intent: 'schedule',
          cardId: 'schedule-semester',
          subject: `Aulas de ${dayFilter} — ${semNum}º semestre`,
          text: `**Aulas de ${dayFilter} — ${semNum}º semestre · ${periodLabel}**\n\nNão há aulas do **${semNum}º semestre** em **${dayFilter}** nesta prévia.\n\nUse o botão abaixo para ver todas as turmas da semana do ${semNum}º semestre.${prelimNote}`,
          options: [{ id: `all-sem-${semNum}`, label: `Ver semana completa do ${semNum}º semestre`, value: `Horários do ${semNum}º semestre 2027.1`, kind: 'choice' }],
          sources: scheduleSources(),
          context: { kind: 'semester', semester: semNum, title: `${semNum}º semestre`, usedPrior: true }
        };
      }
      const rowsToShow = dayFilter ? semRows : groupOfferRows(semRows);
      const heading = dayFilter
        ? `**Aulas de ${dayFilter} — ${semNum}º semestre · ${periodLabel}**`
        : `**${semNum}º semestre — Horários ${periodLabel}**`;
      const blocks = rowsToShow.slice(0, 20).map((s) => formatScheduleItem(s, { includeSemester: false })).join('\n\n');
      return {
        intent: 'schedule',
        cardId: 'schedule-semester',
        subject: `Horários ${semNum}º semestre`,
        text: `${heading}\n\n${blocks}${prelimNote}`,
        sources: scheduleSources(),
        context: { kind: 'semester', semester: semNum, title: `${semNum}º semestre`, usedPrior: true }
      };
    }

    const disc = matchDisciplineFromQuery(qNorm, { allowShortStandalone: true });
    if (disc) {
      const allDiscRows = schedules.filter((s) => (
        s.discipline === disc
        || (disc === 'Probabilidade e Estatística' && String(s.discipline || '').startsWith('Probabilidade e Estatística'))
      ));
      const discRows = dayFilter ? allDiscRows.filter((s) => s.day === dayFilter) : allDiscRows;
      if (allDiscRows.length) {
        const blocks = (discRows.length ? discRows : groupOfferRows(allDiscRows)).slice(0, 16).map((s) => formatScheduleItem(s)).join('\n\n');
        const note = dayFilter && !discRows.length
          ? `**${disc}** não tem aula em **${dayFilter}**. Veja o horário regular em ${periodLabel}:\n\n`
          : '';
        return {
          intent: 'schedule',
          cardId: 'schedule-discipline',
          subject: disc,
          text: `**${disc} — ${periodLabel}**\n\n${note}${blocks}${prelimNote}`,
          sources: scheduleSources(),
          context: { kind: 'discipline', discipline: disc, lastDiscipline: disc, title: disc, usedPrior: true }
        };
      }
    }

    const prof = matchProfessorFromQuery(qNorm, qTokens, professors);
    if (prof) {
      const pName = prof.name || prof.fullName || 'Docente';
      const allProfRows = schedules.filter((s) => (Array.isArray(s.professors) && s.professors.includes(pName)) || norm(s.professor || '') === norm(pName));
      const pRows = dayFilter ? allProfRows.filter((s) => s.day === dayFilter) : allProfRows;
      const blocks = (pRows.length ? pRows : groupOfferRows(allProfRows)).slice(0, 16).map((s) => formatScheduleItem(s, { includeProfessor: false })).join('\n\n');
      const note = dayFilter && !pRows.length
        ? `Não encontrei aulas de **${pName}** em **${dayFilter}**. Turmas semanais em ${periodLabel}:\n\n`
        : '';
      return {
        intent: 'professor',
        cardId: 'professor',
        subject: pName,
        text: `**${pName}**\n- E-mail: ${prof.email || 'Não informado'}\n\n**Horários — ${periodLabel}**\n\n${note}${blocks}${prelimNote}`,
        sources: scheduleSources(),
        context: { kind: 'professor', professor: pName, lastProfessor: pName, title: pName, usedPrior: true }
      };
    }
  }

  if (priorContext.kind === 'pending-contact') {
    const prof = matchProfessorFromQuery(qNorm, qTokens, professors);
    if (prof) {
      const pName = prof.name || prof.fullName || 'Docente';
      const allProfRows = schedules.filter((s) => (Array.isArray(s.professors) && s.professors.includes(pName)) || norm(s.professor || '') === norm(pName));
      let text = `**${pName}**\n- E-mail: ${prof.email || 'Não informado'}`;
      if (priorContext.wantsRoom && allProfRows.length) {
        const blocks = groupOfferRows(allProfRows).slice(0, 12).map((s) => formatScheduleItem(s, { includeProfessor: false })).join('\n\n');
        text = `${text}\n\n**Salas e horários — ${periodLabel}**\n\n${blocks}${prelimNote}`;
      }
      return {
        intent: 'professor',
        cardId: 'professor',
        subject: pName,
        text,
        sources: scheduleSources(),
        context: { kind: 'professor', professor: pName, lastProfessor: pName, title: pName, usedPrior: true }
      };
    }
    if (/\b(?:cores|coordenacao|coordenador|secretaria|dasi|servico\s+social)\b/.test(qNorm)) {
      return searchFaqGuides(`contato ${qNorm}`);
    }
    if (/\bcaens\b/.test(qNorm)) return searchFaqGuides('como funciona estagio caens');
    if (/\bcapne\b/.test(qNorm)) return searchFaqGuides('whatsapp do capne');
    if (/\bcaac\b/.test(qNorm)) return searchFaqGuides('caac barema');
  }

  if (priorContext.kind === 'pending-prereq') {
    const disc = matchDisciplineFromQuery(qNorm, { allowShortStandalone: true });
    if (disc) return formatPrereqResponse(disc, { usedPrior: true });
  }

  // Follow-up asking for the actual name/title of an active discipline/optativa or professor (e.g. "o nome?", "qual o nome real das optativas?")
  const isNameFollowUp = /^(?:e\s+)?(?:(?:qual|quais)\s+(?:e\s+|seria\s+|serao\s+|sao\s+)?)?(?:o\s+|a\s+|os\s+|as\s+)?(?:nome|nomes|titulo|titulos|ementa|assunto)(?:\s+(?:real|reais|especifico|especificos|verdadeiro|verdadeiros|oficial|oficiais))?(?:\s+(?:dela|delas|dele|disso|das?\s+optativas?|da\s+disciplina))?$/.test(qNorm);
  if (isNameFollowUp) {
    const activeDisc = String(priorContext.discipline || priorContext.lastDiscipline || '').trim();
    const activeProf = String(priorContext.professor || priorContext.lastProfessor || '').trim();
    if (priorContext.isOptativa || /\boptativa\b/i.test(activeDisc)) {
      return {
        intent: 'faq',
        cardId: 'optativas-nomes-colegiado',
        subject: 'Nomes das Optativas 2027.1',
        text: [
          `**Nomes das disciplinas optativas (${activeDisc || 'Optativas 2027.1'})**`,
          '',
          'Na planilha de prévia **2027.1**, as ofertas constam apenas como **Optativa A**, **Optativa C** e **Optativa D** — os títulos específicos ainda não foram divulgados nesta prévia e dependem da definição/consulta de oferta pelo **Colegiado do BSI** antes da matrícula.',
          '',
          'Você pode consultar todas as optativas previstas no PPC 2024 no PDF oficial abaixo ou falar com a Coordenação (`csi.vdc@ifba.edu.br`).'
        ].join('\n'),
        components: [{
          type: 'hub-actions',
          title: 'Optativas BSI',
          actions: [
            { id: 'opt-name-pdf', label: 'Matriz de Optativas 2024 (PDF)', kind: 'open-url', url: 'documents/02_matrizes_curriculares/ifba-vca_bsi_matriz-curricular_optativas_2024.pdf' },
            { id: 'opt-name-flux', label: 'Abrir Fluxogramas BSI', kind: 'open-url', url: 'apps/fluxogramas/#sistemas-de-informacao/matriz-2024' }
          ]
        }],
        sources: dedupeSources([
          { title: 'Matriz Curricular de Optativas 2024 (PDF)', url: 'documents/02_matrizes_curriculares/ifba-vca_bsi_matriz-curricular_optativas_2024.pdf', kind: 'document' },
          ...scheduleSources()
        ], 2),
        context: { ...priorContext, usedPrior: true }
      };
    }
    if (activeDisc) {
      const code = academicData?.disciplineCodes?.[activeDisc] || '';
      return {
        intent: 'schedule',
        cardId: 'discipline-name-followup',
        subject: activeDisc,
        text: `A disciplina consultada é **${activeDisc}**${code ? ` (\`${code}\`)` : ''}. Para consultar a ementa completa, abra o **Ementário oficial BSI 2024** no app **Fluxogramas**.`,
        sources: scheduleSources(),
        context: { ...priorContext, usedPrior: true }
      };
    }
    if (activeProf) {
      const pObj = professors.find((p) => p.name === activeProf);
      return {
        intent: 'professor',
        cardId: 'professor',
        subject: activeProf,
        text: `**${activeProf}**\n- E-mail: ${pObj?.email || 'Não informado'}`,
        sources: scheduleSources(),
        context: { ...priorContext, usedPrior: true }
      };
    }
  }

  const turnAge = Number(priorContext.turnAge || 0);
  if (turnAge >= 2) return null;
  const nextAge = turnAge + 1;

  // Follow-up asking for prerequisites of active discipline (e.g. "e o pré-requisito?")
  const isPrereqFollowUp = /^(?:e\s+)?(?:(?:qual|quais|tem|ha|existe|existem|precisa(?:\s+de)?)\s+)?(?:o\s+|os\s+|a\s+|as\s+|de\s+)?pre\s+requisitos?(?:\s+(?:dela|dele|disso|dessa(?:\s+disciplina|\s+materia)?))?$/.test(qNorm);
  if (isPrereqFollowUp) {
    const activeDisc = String(priorContext.discipline || priorContext.lastDiscipline || '').trim();
    if (activeDisc) {
      const res = formatPrereqResponse(activeDisc, { usedPrior: true });
      if (res) return { ...res, context: { ...(res.context || {}), usedPrior: true, turnAge: nextAge } };
    }
  }

  // Follow-up asking for deadline or how-to on active topic (e.g. "qual o prazo?", "como pedir?")
  const isDeadlineOrHow = /^(?:e\s+)?(?:(?:qual|quais|quando)\s+(?:e\s+|sao\s+|fica\s+)?)?(?:o\s+|os\s+)?(?:prazo|prazos|data|datas|limite|ate\s+quando|quando\s+termina|como\s+(?:pedir|solicitar|fazer|abrir|protocolar)|onde\s+(?:pedir|solicitar|abrir|protocolar))(?:\s+(?:disso|dela|dele))?$/.test(qNorm);
  if (isDeadlineOrHow) {
    const topic = String(priorContext.topic || priorContext.title || priorContext.discipline || '').trim();
    if (topic) {
      const res = searchCalendar(`${qNorm} ${topic}`) || searchFaqGuides(`${qNorm} ${topic}`);
      if (res) return { ...res, context: { ...(res.context || priorContext), usedPrior: true, turnAge: nextAge } };
    }
  }

  // Active professor/discipline/semester concise follow-up (e.g. "e o email?", "qual a sala?", "e amanhã?")
  const isFollowUp = /^(?:e\s+)?(?:(?:qual|quais)\s+)?(?:o\s+|a\s+|os\s+|as\s+)?(?:sala|salas|horario|horarios|email|e\s+mail|contato|professor|professora|hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/.test(qNorm);
  if (isFollowUp) {
    const activeProf = String(priorContext.professor || priorContext.lastProfessor || '').trim();
    const activeDisc = String(priorContext.discipline || priorContext.lastDiscipline || '').trim();
    const activeSem = Number(priorContext.semester || 0);
    if (activeProf) {
      const res = searchAcademic(`${qNorm} professor ${activeProf}`, nowMs);
      if (res) return { ...res, context: { ...(res.context || {}), usedPrior: true, turnAge: nextAge } };
    } else if (activeDisc) {
      const res = searchAcademic(`${qNorm} ${activeDisc}`, nowMs);
      if (res) return { ...res, context: { ...(res.context || {}), usedPrior: true, turnAge: nextAge } };
    } else if (activeSem) {
      const res = searchAcademic(`${qNorm} ${activeSem}o semestre`, nowMs);
      if (res) return { ...res, context: { ...(res.context || {}), usedPrior: true, turnAge: nextAge } };
    }
  }

  return null;
}

function searchCatalogAndDocs(query) {
  const qTokens = tokens(query);
  if (!qTokens.length) return null;
  const phraseNorm = norm(query);
  const catalogItems = listFrom(offlineCatalog?.items);
  const docs = listFrom(manifestSummary?.documents || manifestSummary);

  const rawCombined = [
    ...catalogItems
      .filter((i) => !/^apps\/assistente\/?$/i.test(String(i?.url || '').trim()) && i?.id !== 'app-assistente-hub')
      .map((i) => {
        const res = scoreText(qTokens, `${i.title || ''} ${i.summary || ''} ${(i.tags || []).join(' ')} ${i.category || ''}`, phraseNorm);
        return {
          title: i.title || 'Item do HUB',
          summary: i.summary || '',
          url: i.url || '',
          kind: i.kind || 'hub',
          score: res.score,
          matched: res.matched
        };
      }),
    ...docs.map((d) => {
      const res = scoreText(qTokens, `${d.title || ''} ${d.summary || ''} ${(d.tags || []).join(' ')} ${d.type || ''} ${d.category || ''}`, phraseNorm);
      return {
        title: d.title || d.name || d.id || 'Documento oficial',
        summary: d.summary || d.description || '',
        url: d.url || d.path || d.file || '',
        kind: 'document',
        score: res.score,
        matched: res.matched
      };
    })
  ].filter((x) => x.score > 0);

  // Deduplicate merged catalog + manifest entries by normalized URL, preferring human-readable titles over underscored slugs
  const byUrl = new Map();
  const deduped = [];
  const isSlugLike = (title = '') => /[_]|^[a-z0-9-]+(?:_[a-z0-9-]+)+/i.test(String(title || '').trim());
  for (const item of rawCombined) {
    const urlKey = String(item.url || '').trim().replace(/^\.?\//, '').replace(/\/$/, '').toLowerCase();
    const key = urlKey || `title:${norm(item.title)}`;
    const existing = byUrl.get(key);
    if (!existing) {
      byUrl.set(key, item);
      deduped.push(item);
    } else {
      const preferNewTitle = isSlugLike(existing.title) && !isSlugLike(item.title);
      if (item.matched > existing.matched || item.score > existing.score) {
        existing.matched = Math.max(existing.matched, item.matched);
        existing.score = Math.max(existing.score, item.score);
      }
      if (preferNewTitle) existing.title = item.title;
      if (!existing.summary && item.summary) existing.summary = item.summary;
    }
  }

  const strict = qTokens.length >= 2 ? deduped.filter((x) => x.matched === qTokens.length) : deduped;
  const fallbackPool = qTokens.length >= 2 ? deduped.filter((x) => x.matched >= 2 || x.score >= 8) : deduped;
  const combined = (strict.length ? strict : fallbackPool)
    .sort((a, b) => (b.matched - a.matched) || (b.score - a.score))
    .slice(0, 5);

  if (!combined.length) return null;

  const lines = ['Encontrei estes recursos e documentos no HUB:'];
  for (const item of combined) {
    lines.push(`- **${item.title}**${item.summary ? `: ${item.summary.slice(0, 180)}` : ''}`);
  }

  const sources = dedupeSources(
    combined
      .filter((i) => i.url)
      .map((i) => ({ title: i.title, url: i.url, kind: i.kind })),
    3
  );

  return {
    intent: 'catalog',
    subject: combined[0].title.slice(0, 60),
    text: lines.join('\n'),
    sources
  };
}

const POPULAR_WINDOWS = ['24h', '7d', '30d'];
const POPULAR_PERIOD_TO_WINDOW = { today: '24h', '24h': '24h', week: '7d', '7d': '7d', month: '30d', '30d': '30d', all: 'all' };
const POPULAR_WINDOW_TO_PERIOD = { '24h': 'today', '7d': 'week', '30d': 'month', all: 'all' };

function emptyPopularWindows() {
  return { '24h': [], '7d': [], '30d': [] };
}

function buildRollingPopularWindows(rows, limit = 5) {
  const cap = Math.max(1, Math.min(5, Number(limit) || 5));
  const buckets = emptyPopularWindows();
  for (const row of rows || []) {
    const subject = String(row?.subject || '').trim();
    if (!subject || subject.length < 3) continue;
    const c24 = Number(row.count_24h || 0);
    const c7 = Number(row.count_7d || 0);
    const c30 = Number(row.count_30d || 0);
    if (c24 > 0) buckets['24h'].push({ subject, prompt: String(row.prompt_24h || row.prompt_7d || row.prompt_30d || subject).trim(), count: c24 });
    if (c7 > 0) buckets['7d'].push({ subject, prompt: String(row.prompt_7d || row.prompt_30d || subject).trim(), count: c7 });
    if (c30 > 0) buckets['30d'].push({ subject, prompt: String(row.prompt_30d || subject).trim(), count: c30 });
  }
  const sortItems = (list) => list
    .sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject, 'pt-BR'))
    .slice(0, cap);
  return {
    '24h': sortItems(buckets['24h']),
    '7d': sortItems(buckets['7d']),
    '30d': sortItems(buckets['30d'])
  };
}

async function handlePopular(env, rawWindow = 'all', request = null, rawLimit = 5) {
  const normalized = String(rawWindow || 'all').trim().toLowerCase();
  const selectedWindow = POPULAR_PERIOD_TO_WINDOW[normalized] || 'all';
  const cleanPeriod = POPULAR_WINDOW_TO_PERIOD[selectedWindow] || 'all';
  const limit = Math.max(1, Math.min(5, Number(rawLimit) || 5));
  const generatedAt = new Date().toISOString();
  const fallbackPayload = {
    ok: true,
    mode: 'rolling',
    window: selectedWindow,
    period: cleanPeriod,
    generatedAt,
    series: 'human_question_v3',
    windows: emptyPopularWindows(),
    items: []
  };

  if (!env?.DB) return json(fallbackPayload, 200, request);

  try {
    const baseFilter = `
       AND COALESCE(intent, '') NOT IN ('fallback', 'greeting', 'clarification', 'humor')
       AND COALESCE(session_id, '') != ''
       AND COALESCE(session_id, '') NOT LIKE 'anon%'
       AND COALESCE(session_id, '') NOT LIKE 'golden-%'
       AND COALESCE(session_id, '') NOT LIKE 'live-smo%'
       AND COALESCE(session_id, '') NOT LIKE 'verify-%'
       AND COALESCE(session_id, '') NOT IN ('golden-live-smoke', 'live-smoke-check', 'verify-live-2027')
       AND TRIM(COALESCE(normalized_subject, '')) != ''
       AND LENGTH(TRIM(COALESCE(normalized_subject, ''))) >= 3
       AND LOWER(TRIM(normalized_subject)) NOT IN ('gay', 'teste', 'test', 'oi', 'ola', 'olá', 'hi', 'hello', 'bom dia', 'boa tarde', 'boa noite', 'ok', 'obrigado', 'valeu', 'nada', 'ajuda', 'menu')`;
    const rollingSelect = (extraFilter = '') => `
      SELECT
        TRIM(normalized_subject) AS subject,
        MIN(CASE WHEN datetime(created_at) >= datetime('now', '-24 hours') THEN message END) AS prompt_24h,
        MIN(CASE WHEN datetime(created_at) >= datetime('now', '-7 days') THEN message END) AS prompt_7d,
        MIN(message) AS prompt_30d,
        SUM(CASE WHEN datetime(created_at) >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) AS count_24h,
        SUM(CASE WHEN datetime(created_at) >= datetime('now', '-7 days') THEN 1 ELSE 0 END) AS count_7d,
        COUNT(*) AS count_30d
      FROM query_logs
      WHERE created_at >= strftime('%Y-%m-%d', 'now', '-31 days')
        AND datetime(created_at) >= datetime('now', '-30 days')
        ${extraFilter}
        ${baseFilter}
      GROUP BY TRIM(normalized_subject)`;

    let rows;
    try {
      const res = await env.DB.prepare(rollingSelect('AND COALESCE(is_fallback, 0) = 0')).all();
      rows = res?.results || [];
    } catch {
      const res = await env.DB.prepare(rollingSelect('')).all();
      rows = res?.results || [];
    }

    const windows = buildRollingPopularWindows(rows, limit);
    const items = selectedWindow === 'all' ? windows['24h'] : (windows[selectedWindow] || []);

    return json({
      ok: true,
      mode: 'rolling',
      window: selectedWindow,
      period: cleanPeriod,
      generatedAt,
      series: 'human_question_v3',
      windows,
      items
    }, 200, request);
  } catch {
    return json(fallbackPayload, 200, request);
  }
}

const RI_UI = 'https://repositorio.ifba.edu.br';
const RI_API = `${RI_UI}/server/api`;
const VCA_TCCS_SCOPE = '35c1353f-77ce-484f-8d19-9957f860ba49';
const VCA_COLLECTION_URL = `${RI_UI}/collections/${VCA_TCCS_SCOPE}`;

const ACCENT_MAPS = {
  acute: { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', A: 'Á', E: 'É', I: 'Í', O: 'Ó', U: 'Ú' },
  grave: { a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù', A: 'À', E: 'È', I: 'Ì', O: 'Ò', U: 'Ù' },
  circ: { a: 'â', e: 'ê', i: 'î', o: 'ô', u: 'û', A: 'Â', E: 'Ê', I: 'Î', O: 'Ô', U: 'Û' },
  tilde: { a: 'ã', o: 'õ', n: 'ñ', A: 'Ã', O: 'Õ', N: 'Ñ' },
  umlaut: { a: 'ä', e: 'ë', i: 'ï', o: 'ö', u: 'ü', A: 'Ä', E: 'Ë', I: 'Ï', O: 'Ö', U: 'Ü' }
};

function cleanPdfDiacritics(raw = '') {
  let s = String(raw || '');
  if (!s) return '';
  s = s
    .replace(/\r\n?/g, '\n')
    .replace(/\u00ad/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/ﬁ/g, 'fi')
    .replace(/ﬂ/g, 'fl')
    .replace(/ﬀ/g, 'ff')
    .replace(/ﬃ/g, 'ffi')
    .replace(/ﬄ/g, 'ffl');

  // Remove orphaned floating spacing diacritics stranded at line ends by PDF copy-paste
  s = s.replace(/[ \t]+[´ˆ˜¨\u00b4\u02c6\u02dc\u00a8]+(?=[ \t]*(?:\n|$))/g, '');
  // Rejoin hyphenated line breaks (e.g. "to-\nmada", "Bu-\nsiness", "facili-\ntar")
  s = s.replace(/([A-Za-zÀ-ÿ])-[ \t]*\n[ \t]*([a-zà-ÿ])/g, '$1$2');
  // Replace remaining newlines with spaces
  s = s.replace(/\n+/g, ' ');

  // Fix spaced Unicode combining marks (e.g. "a \u0301" or "c \u0327")
  s = s
    .replace(/([A-Za-z])[ \t]+([\u0300-\u0308\u0327])/g, '$1$2')
    .normalize('NFC');

  // Fix dotless-i accent artifacts from LaTeX PDFs (e.g. "acess ´ıvel" -> "acessível")
  s = s
    .replace(/([A-Za-zÀ-ÿ])[ \t]*(?:[´ˆ˜¨\u00b4\u02c6\u02dc\u00a8][ \t]*)*[´\u00b4][ \t]*ı/g, '$1í')
    .replace(/[´\u00b4][ \t]*ı/g, 'í')
    .replace(/ı/g, 'i');

  // Fix broken cedilla artifacts (e.g. "servic¸os", "informac¸ ˜ ao", "c ¸")
  s = s
    .replace(/([cC])[ \t]*[¸\u0327]/g, (_, ch) => (ch === 'C' ? 'Ç' : 'ç'))
    .replace(/[¸\u0327][ \t]*([cC])/g, (_, ch) => (ch === 'C' ? 'Ç' : 'ç'));

  // Fix common Portuguese -ção/-ções where PDF shifted the accent symbol
  s = s
    .replace(/ç[ \t]*[´ˆ˜\u00b4\u02c6\u02dc]?[ \t]*ao\b/g, 'ção')
    .replace(/Ç[ \t]*[´ˆ˜\u00b4\u02c6\u02dc]?[ \t]*AO\b/g, 'ÇÃO')
    .replace(/ç[ \t]*[´ˆ˜\u00b4\u02c6\u02dc]?[ \t]*oes\b/g, 'ções')
    .replace(/Ç[ \t]*[´ˆ˜\u00b4\u02c6\u02dc]?[ \t]*OES\b/g, 'ÇÕES');

  // Fix inline spacing diacritics inside a word (e.g. "efici ´ encia", "padr ˜ oes", "ci ˆ encia")
  s = s
    .replace(/([A-Za-zÀ-ÿ])[ \t]*[˜\u02dc][ \t]*([aA](?=[oeOE])|[oO](?=[eE]))/g, (_, prev, v) => `${prev}${ACCENT_MAPS.tilde[v] || v}`)
    .replace(/([A-Za-zÀ-ÿ])[ \t]*[´\u00b4][ \t]*([aeiouAEIOU])/g, (_, prev, v) => `${prev}${ACCENT_MAPS.acute[v] || v}`)
    .replace(/([A-Za-zÀ-ÿ])[ \t]*[ˆ\u02c6][ \t]*([aeiouAEIOU])/g, (_, prev, v) => `${prev}${ACCENT_MAPS.circ[v] || v}`)
    .replace(/([A-Za-zÀ-ÿ])[ \t]*`[ \t]*([aeiouAEIOU])/g, (_, prev, v) => `${prev}${ACCENT_MAPS.grave[v] || v}`)
    .replace(/([A-Za-zÀ-ÿ])[ \t]*[¨\u00a8][ \t]*([aeiouAEIOU])/g, (_, prev, v) => `${prev}${ACCENT_MAPS.umlaut[v] || v}`);

  // Remove any remaining standalone/stray spacing diacritics (e.g. "tend ˜ encias" -> "tendências" / leftover markers)
  s = s
    .replace(/([A-Za-zÀ-ÿ])[ \t]+[´ˆ˜¨\u00b4\u02c6\u02dc\u00a8][ \t]+([a-zà-ÿ])/g, '$1$2')
    .replace(/(?:^|[ \t])[´ˆ˜¨\u00b4\u02c6\u02dc\u00a8]+(?=[ \t]|$)/g, ' ');

  // Fix common LaTeX accent-type misextraction on -ência/-ância words
  s = s
    .replace(/([A-Za-zÀ-ÿ])iéncia\b/g, '$1iência')
    .replace(/([A-Za-zÀ-ÿ])IÉNCIA\b/g, '$1IÊNCIA')
    .replace(/([A-Za-zÀ-ÿ])éncia\b/g, '$1ência')
    .replace(/([A-Za-zÀ-ÿ])áncia\b/g, '$1ância');

  return s
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const BSI_ADVISOR_NAMES = [
  ...listFrom(academicData?.professors).map((p) => p.name).filter(Boolean),
  'Vivyane Coelho Caires',
  'Mailson Sousa Couto',
  'Lauro Ferraz de Oliveira Flores',
  'Fernando de Azevedo Alves Brito',
  'Claunita Alves',
  'Barbara Silveria Marques dos Santos',
  'Thiago Leonardo Bastos da Silva'
];

const BSI_ADVISOR_TOKEN_SETS = BSI_ADVISOR_NAMES.map((full) =>
  norm(full)
    .split(' ')
    .filter((t) => t.length >= 3 && !['dos', 'das', 'silva', 'santos', 'oliveira', 'souza', 'costa', 'pereira', 'alves', 'jesus'].includes(t))
).filter((set) => set.length >= 1);

function matchesBsiAdvisor(advisorText = '') {
  const advNorm = norm(advisorText);
  if (!advNorm) return false;
  const advWords = new Set(advNorm.split(' ').filter((t) => t.length >= 3));
  for (const full of BSI_ADVISOR_NAMES) {
    const fullTokens = norm(full).split(' ').filter((t) => t.length >= 3 && !['dos', 'das'].includes(t));
    if (fullTokens.length >= 2) {
      const overlap = fullTokens.filter((t) => advWords.has(t));
      if (overlap.length >= 2) return true;
    }
  }
  for (const distinctTokens of BSI_ADVISOR_TOKEN_SETS) {
    if (distinctTokens.length >= 2 && distinctTokens.filter((t) => advWords.has(t)).length >= 2) return true;
    if (distinctTokens.some((t) => ['liojes', 'crijina', 'andrique', 'crescencio', 'stenio', 'vivyane', 'mailson', 'claunita', 'djan', 'ualace'].includes(t) && advWords.has(t))) {
      return true;
    }
  }
  return false;
}

const OTHER_PROGRAM_RE = /\b(?:engenharia\s+(?:civil|eletrica|mecanica|ambiental|de\s+producao)|licenciatura\s+em\s+quimica|bacharelado\s+em\s+(?:quimica|agronomia|administracao|direito)|tecnico\s+em\s+(?:edificacoes|eletromecanica|eletronica|meio\s+ambiente))\b/;
const BSI_EXPLICIT_RE = /\b(?:sistemas?\s+de\s+informacao|bsi|bacharelado\s+em\s+sistemas|coinf|ciencia\s+da\s+computacao)\b/;
const BSI_DEPT_RE = /\b(?:sistemas?\s+de\s+informacao|computacao|informatica|coinf|desup|ensino\s+superior|tecnologia\s+da\s+informacao)\b/;
const BSI_TOPIC_RE = /\b(?:software|sistema\s+web|aplicacao\s+web|aplicativo|mobile|dispositivos\s+moveis|banco\s+de\s+dados|inteligencia\s+artificial|aprendizado\s+de\s+maquina|machine\s+learning|deep\s+learning|engenharia\s+de\s+software|arquitetura\s+de\s+software|qualidade\s+de\s+software|sistemas?\s+distribuidos?|seguranca\s+da\s+informacao|ciberseguranca|redes?\s+de\s+computadores|algoritmos?|desenvolvimento\s+web|interface\s+homem|usabilidade|experiencia\s+do\s+usuario|internet\s+das\s+coisas|mineracao\s+de\s+dados|ciencia\s+de\s+dados|big\s+data|computacao\s+em\s+nuvem|microsservicos|chatbot|blockchain|devops|api\s+rest|sistemas?\s+de\s+apoio\s+a\s+decisao|gestao\s+de\s+ti|governanca\s+de\s+ti|suap|moodle|sigaa)\b/;

function detectBsiConfirmed({ title, program, department, citation, advisor, subjects, abstract }) {
  const progCitationNorm = norm(`${program} ${citation}`);
  const explicitBsi = BSI_EXPLICIT_RE.test(norm(`${title} ${program} ${department} ${citation} ${(subjects || []).join(' ')}`));
  if (explicitBsi) return true;
  if (OTHER_PROGRAM_RE.test(progCitationNorm)) return false;

  const advisorIsBsi = matchesBsiAdvisor(advisor);
  const contentNorm = norm(`${title} ${(subjects || []).join(' ')} ${abstract}`);
  const hasBsiTopic = BSI_TOPIC_RE.test(contentNorm);
  const deptNorm = norm(department);
  const deptCompatible = !deptNorm || BSI_DEPT_RE.test(deptNorm);

  if (advisorIsBsi && (deptCompatible || hasBsiTopic)) return true;
  if (deptCompatible && hasBsiTopic && !OTHER_PROGRAM_RE.test(contentNorm)) return true;
  return false;
}

const metaVals = (meta, ...keys) => {
  const out = [];
  for (const k of keys) {
    for (const entry of meta?.[k] || []) {
      const v = cleanPdfDiacritics(entry?.value || '');
      if (v) out.push(v);
    }
  }
  return out;
};

async function fetchPdfUrl(uuid) {
  try {
    const res = await fetch(`${RI_API}/core/items/${uuid}/bundles?embed=bitstreams`, {
      headers: { accept: 'application/json', 'user-agent': 'HUB-Arquivos-IFBA/2.1' },
      cf: { cacheTtl: 3600 }
    });
    if (!res.ok) return '';
    const data = await res.json();
    const bundles = data?._embedded?.bundles || [];
    const orig = bundles.find((b) => String(b?.name || '').toUpperCase() === 'ORIGINAL') || bundles[0];
    const bitstreams = orig?._embedded?.bitstreams?._embedded?.bitstreams || orig?._embedded?.bitstreams || [];
    const pdfs = bitstreams.filter((b) => /\.pdf$/i.test(String(b?.name || '')));
    const preferred = pdfs.find((b) => !/termo|autoriz/i.test(String(b?.name || ''))) || pdfs[0] || bitstreams[0];
    if (!preferred) return '';
    return preferred?._links?.content?.href || (preferred.uuid ? `${RI_UI}/bitstreams/${preferred.uuid}/download` : '');
  } catch {
    return '';
  }
}

async function handleTccs(url, request = null) {
  const q = (url.searchParams.get('q') || '').trim();
  const advisor = (url.searchParams.get('advisor') || '').trim();
  const author = (url.searchParams.get('author') || '').trim();
  const year = (url.searchParams.get('year') || '').trim();
  const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit') || 10)));

  const userTerms = [q, advisor, author, year].filter(Boolean).join(' ');
  const apiQuery = userTerms || 'Sistemas de Informação';
  const searchUrl = `${RI_UI}/search?scope=${VCA_TCCS_SCOPE}&query=${encodeURIComponent(apiQuery)}`;

  const apiUrl = new URL(`${RI_API}/discover/search/objects`);
  apiUrl.searchParams.set('dsoType', 'ITEM');
  apiUrl.searchParams.set('scope', VCA_TCCS_SCOPE);
  apiUrl.searchParams.set('query', apiQuery);
  apiUrl.searchParams.set('size', String(limit));
  if (!userTerms) apiUrl.searchParams.set('sort', 'dc.date.issued,DESC');

  try {
    const res = await fetch(apiUrl.toString(), {
      headers: { accept: 'application/json', 'user-agent': 'HUB-Arquivos-IFBA/2.1' },
      cf: { cacheTtl: 1800 }
    });
    if (!res.ok) throw new Error(`RI-IFBA HTTP ${res.status}`);
    const payload = await res.json();
    const objects = payload?._embedded?.searchResult?._embedded?.objects || [];

    const results = await Promise.all(
      objects.slice(0, limit).map(async (obj) => {
        const item = obj?._embedded?.indexableObject || {};
        const meta = item.metadata || {};
        const title = metaVals(meta, 'dc.title')[0] || '';
        const itemAuthor = metaVals(meta, 'dc.creator', 'dc.contributor.author').join('; ');
        const itemAdvisor = metaVals(meta, 'dc.contributor.advisor1', 'dc.contributor.advisor', 'dc.contributor.advisor-co1').join('; ');
        const issued = metaVals(meta, 'dc.date.issued', 'dc.date.available')[0] || '';
        const yearMatch = issued.match(/\b(19|20)\d{2}\b/);
        const itemYear = yearMatch ? yearMatch[0] : '';
        const abstract = metaVals(meta, 'dc.description.resumo', 'dc.description.abstract')[0] || '';
        const citation = metaVals(meta, 'dc.identifier.citation')[0] || '';
        const subjects = metaVals(meta, 'dc.subject').slice(0, 6);
        const department = metaVals(meta, 'dc.publisher.department')[0] || '';
        const progMatch = citation.match(/Trabalho de Conclus[aã]o de Curso\s*\(([^)]+)\)/i);
        const program = metaVals(meta, 'dc.publisher.program')[0] || (progMatch ? progMatch[1].trim() : '');
        const recordUrl = item.uuid ? `${RI_UI}/items/${item.uuid}` : (metaVals(meta, 'dc.identifier.uri')[0] || VCA_COLLECTION_URL);
        const pdfUrl = item.uuid ? await fetchPdfUrl(item.uuid) : '';
        const bsiConfirmed = detectBsiConfirmed({
          title,
          program,
          department,
          citation,
          advisor: itemAdvisor,
          subjects,
          abstract
        });

        return {
          title,
          author: itemAuthor,
          advisor: itemAdvisor,
          year: itemYear,
          department,
          program,
          subjects,
          abstract,
          bsiConfirmed,
          recordUrl,
          pdfUrl,
          citation: citation || `${itemAuthor ? `${itemAuthor}. ` : ''}${title}. IFBA — Vitória da Conquista${itemYear ? `, ${itemYear}` : ''}. Disponível em: ${recordUrl}`
        };
      })
    );

    return json({ ok: true, results, searchUrl, collectionUrl: VCA_COLLECTION_URL, cached: false, stale: false }, 200, request);
  } catch {
    return json({ ok: true, results: [], searchUrl, collectionUrl: VCA_COLLECTION_URL, cached: false, stale: true, error: 'Consulta temporariamente indisponível.' }, 200, request);
  }
}

function scheduleBackground(ctx, promise) {
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(promise.catch(() => {}));
    return null;
  }
  return promise.catch(() => {});
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' && (path === '/health' || path === '/hub-assistente/health')) {
      return json({ ok: true, version: VERSION, service: 'hub-assistente-ifba', runtime: 'cloudflare-workers' }, 200, request);
    }

    if (request.method === 'GET' && path.endsWith('/api/assistant/popular')) {
      const rawWindow = url.searchParams.get('window') || url.searchParams.get('period') || 'all';
      const rawLimit = url.searchParams.get('limit') || '5';
      return handlePopular(env, rawWindow, request, rawLimit);
    }

    if (request.method === 'GET' && path.endsWith('/api/assistant/tccs')) {
      return handleTccs(url, request);
    }

    if (request.method === 'POST' && path.endsWith('/api/assistant/reset')) {
      const parsed = await readBoundedJson(request, 4096);
      const body = parsed.body || {};
      return json({ ok: true, sessionId: body.sessionId || crypto.randomUUID() }, 200, request);
    }

    if (request.method === 'POST' && path.endsWith('/api/assistant/context/clear')) {
      return json({ ok: true }, 200, request);
    }

    if (request.method === 'POST' && path.endsWith('/api/assistant/feedback')) {
      if (!isWriteOriginAllowed(request)) {
        return json({ ok: false, error: 'Origem não permitida.' }, 403, request);
      }
      if (!checkWriteRateLimit(request, 'feedback')) {
        return json({ ok: false, error: 'Muitas tentativas. Aguarde um minuto.' }, 429, request);
      }
      const parsed = await readBoundedJson(request);
      if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status, request);
      const body = parsed.body;
      const value = String(body.value || '').trim().toLowerCase();
      if (value !== 'helpful' && value !== 'not-helpful') {
        return json({ ok: false, error: 'Valor de feedback inválido.' }, 400, request);
      }
      const isAnonymous = String(body.telemetryMode || '').trim().toLowerCase() === 'anonymous';
      const sessionId = String(body.sessionId || '').trim().slice(0, 80);
      const msgId = String(body.messageId || '').trim().slice(0, 80);
      const reasonCode = String(body.reasonCode || body.reason_chip || '').trim().slice(0, 60);
      const comment = String(body.comment || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      const queryText = String(body.query || '').replace(/\s+/g, ' ').trim().slice(0, 320);
      const route = String(body.route || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      const itemRef = String(body.item_ref || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const dataVersion = String(body.data_version || '').replace(/\s+/g, ' ').trim().slice(0, 48);
      if (env.DB && !isAnonymous) {
        const writeTask = (async () => {
          if (value === 'not-helpful' && queryText) {
            await recordRadar(env, {
              query: queryText,
              matched: body.matched !== false,
              source: 'downvote',
              reason: comment || reasonCode || 'not-helpful',
              route,
              itemRef,
              dataVersion,
              reasonChip: reasonCode
            });
          }
          try {
            if (msgId) {
              await env.DB.prepare('DELETE FROM feedback_logs WHERE message_id = ?').bind(msgId).run();
            }
            await env.DB.prepare(
              'INSERT INTO feedback_logs (session_id, message_id, value, reason_code, comment) VALUES (?, ?, ?, ?, ?)'
            ).bind(
              sessionId,
              msgId,
              value.slice(0, 30),
              reasonCode,
              comment
            ).run();
          } catch {}
          if (msgId) {
            try {
              await env.DB.prepare(
                'UPDATE query_logs SET feedback = ? WHERE message_id = ?'
              ).bind(value, msgId).run();
            } catch {}
          }
        })();
        const pending = scheduleBackground(ctx, writeTask);
        if (pending) await pending;
      }
      return json({ ok: true, recordedRadar: !isAnonymous && value === 'not-helpful' && Boolean(queryText) }, 200, request);
    }

    if (request.method === 'POST' && path.endsWith('/api/feedback/radar')) {
      if (!isWriteOriginAllowed(request)) {
        return json({ ok: false, error: 'Origem não permitida.' }, 403, request);
      }
      if (!checkWriteRateLimit(request, 'radar')) {
        return json({ ok: false, error: 'Muitas tentativas. Aguarde um minuto.' }, 429, request);
      }
      const parsed = await readBoundedJson(request);
      if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status, request);
      const body = parsed.body;
      const queryText = String(body.query || '').replace(/\s+/g, ' ').trim();
      const source = String(body.source || '').trim();
      if (!queryText || queryText.length > 320) {
        return json({ ok: false, error: 'Consulta inválida (1–320 caracteres).' }, 400, request);
      }
      if (source !== 'fallback' && source !== 'downvote') {
        return json({ ok: false, error: 'Origem inválida (apenas fallback ou downvote).' }, 400, request);
      }
      const isAnonymous = String(body.telemetryMode || '').trim().toLowerCase() === 'anonymous';
      if (!isAnonymous) {
        const radarTask = recordRadar(env, {
          query: queryText,
          matched: Boolean(body.matched),
          source,
          reason: String(body.reason || '').slice(0, 120),
          route: String(body.route || '').slice(0, 160),
          itemRef: String(body.item_ref || '').slice(0, 120),
          dataVersion: String(body.data_version || '').slice(0, 48),
          reasonChip: String(body.reason_chip || '').slice(0, 60)
        });
        const pending = scheduleBackground(ctx, radarTask);
        if (pending) await pending;
      }
      return json({ ok: true }, 201, request);
    }

    if (request.method === 'POST' && path.endsWith('/api/reports')) {
      if (!isWriteOriginAllowed(request)) {
        return json({ ok: false, error: 'Origem não permitida.' }, 403, request);
      }
      if (!checkWriteRateLimit(request, 'report')) {
        return json({ ok: false, error: 'Muitas tentativas. Aguarde um minuto.' }, 429, request);
      }
      const parsed = await readBoundedJson(request);
      if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status, request);
      const body = parsed.body;
      const item = String(body.item || '').replace(/\s+/g, ' ').trim();
      const reasonChip = String(body.reason_chip || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      const rawDesc = String(body.description || '').replace(/\s+/g, ' ').trim();
      const description = rawDesc || reasonChip;
      const pagePath = String(body.route || body.page || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      const itemRef = String(body.item_ref || item).replace(/\s+/g, ' ').trim().slice(0, 120);
      const dataVersion = String(body.data_version || '').replace(/\s+/g, ' ').trim().slice(0, 48);
      if (item.length < 2 || item.length > 140) {
        return json({ ok: false, error: 'Informe qual item ou seção (2–140 caracteres).' }, 400, request);
      }
      if (description.length < 5 || description.length > 500) {
        return json({ ok: false, error: 'Descreva o que mudou ou está errado (5–500 caracteres).' }, 400, request);
      }
      let reportId = null;
      if (env.DB) {
        try {
          const res = await env.DB.prepare(
            'INSERT INTO update_reports (item_section, description, page_path, route, item_ref, data_version, reason_chip) VALUES (?, ?, ?, ?, ?, ?, ?)'
          ).bind(item, description, pagePath, pagePath, itemRef, dataVersion, reasonChip).run();
          reportId = res?.meta?.last_row_id ?? null;
        } catch {
          try {
            const res = await env.DB.prepare(
              'INSERT INTO update_reports (item_section, description, page_path) VALUES (?, ?, ?)'
            ).bind(item, description, pagePath).run();
            reportId = res?.meta?.last_row_id ?? null;
          } catch {
            return json({ ok: false, error: 'Não foi possível registrar o aviso no momento.' }, 503, request);
          }
        }
      }
      return json({ ok: true, id: reportId }, 201, request);
    }

    if (request.method === 'POST' && path.endsWith('/api/assistant/message')) {
      if (!isWriteOriginAllowed(request)) {
        return json({ error: 'Origem não permitida.' }, 403, request);
      }
      if (!checkWriteRateLimit(request, 'message', MESSAGE_RATE_LIMIT_MAX)) {
        return json({ error: 'Muitas mensagens em sequência. Aguarde um minuto.' }, 429, request);
      }
      const parsed = await readBoundedJson(request, 16384);
      if (parsed.error) return json({ error: parsed.error }, parsed.status, request);
      const body = parsed.body;
      const message = String(body.message || '').trim();
      const sessionId = String(body.sessionId || crypto.randomUUID()).slice(0, 80);
      const priorContext = body.context && typeof body.context === 'object' ? body.context : null;
      const nowMs = Number.isFinite(Number(body.now)) ? Number(body.now) : Date.now();
      const isAnonymous = String(body.telemetryMode || '').trim().toLowerCase() === 'anonymous';
      const route = String(body.route || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      const dataVersion = String(body.data_version || VERSION).replace(/\s+/g, ' ').trim().slice(0, 48);
      if (!message) return json({ error: 'Mensagem vazia.' }, 400, request);

      // 1. Standalone high-confidence topic pivots always win over stale context
      // 2. Concise follow-up resolution uses priorContext before bare fallbacks
      // 3. Underspecified/meta clarifications catch bare nouns before catalog fallback
      const match = searchSpecialShortcuts(message)
        || searchTopicDisambiguationOrClass(message)
        || searchCalendar(message)
        || resolveWithContext(message, priorContext, nowMs)
        || searchAcademic(message, nowMs)
        || searchFaqGuides(message)
        || searchUnderspecifiedOrMeta(message, nowMs)
        || searchCatalogAndDocs(message);
      const replyText = match
        ? match.text
        : 'Não encontrei um item exato para essa busca no catálogo atual. Tente mencionar o nome de um professor, disciplina, semestre ou regulamento (ex.: horários do 3º semestre, TCC, estágio, Barema, calendário).';
      const subject = match?.subject || message.slice(0, 60);
      const intent = match?.intent || 'fallback';
      const replyPayload = { id: crypto.randomUUID(), text: replyText };
      if (match?.attachment) replyPayload.attachment = match.attachment;

      const isFallback = intent === 'fallback' ? 1 : 0;
      const disambiguated = (intent === 'disambiguation' || String(match?.cardId || '').includes('disambiguation')) ? 1 : 0;
      const storedResponse = String(replyText || '').slice(0, 3000);

      if (env.DB && !isAnonymous) {
        const logTask = (async () => {
          try {
            await env.DB.prepare(
              'INSERT INTO query_logs (session_id, message_id, message, normalized_subject, intent, response_text, is_fallback, disambiguated, route, data_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).bind(
              sessionId,
              replyPayload.id,
              message.slice(0, 500),
              subject.slice(0, 120),
              intent,
              storedResponse,
              isFallback,
              disambiguated,
              route,
              dataVersion
            ).run();
          } catch {
            try {
              await env.DB.prepare(
                'INSERT INTO query_logs (session_id, message_id, message, normalized_subject, intent, response_text, is_fallback, disambiguated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
              ).bind(
                sessionId,
                replyPayload.id,
                message.slice(0, 500),
                subject.slice(0, 120),
                intent,
                storedResponse,
                isFallback,
                disambiguated
              ).run();
            } catch {
              try {
                await env.DB.prepare(
                  'INSERT INTO query_logs (session_id, message, normalized_subject, intent) VALUES (?, ?, ?, ?)'
                ).bind(sessionId, message.slice(0, 500), subject.slice(0, 120), intent).run();
              } catch {}
            }
          }
          if (intent === 'fallback') {
            await recordRadar(env, {
              query: message,
              matched: false,
              source: 'fallback',
              reason: 'unanswered',
              route,
              itemRef: String(match?.cardId || 'fallback').slice(0, 120),
              dataVersion,
              reasonChip: 'fallback'
            });
          }
        })();
        const pending = scheduleBackground(ctx, logTask);
        if (pending) await pending;
      }

      return json({
        sessionId,
        replies: [replyPayload],
        components: match?.components || [],
        sources: match?.sources || [],
        options: match?.options || [],
        context: match?.context || null,
        clearsContext: Boolean(match?.clearsContext),
        meta: { version: VERSION, intent, cardId: match?.cardId || null }
      }, 200, request);
    }

    return json({ error: 'Not found' }, 404, request);
  }
};
