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

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Accept',
  'cache-control': 'no-store'
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' }
  });

const norm = (s = '') =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\btranacamento\b/g, 'trancamento')
    .replace(/\btrancamneto\b/g, 'trancamento')
    .replace(/\bmatricual\b/g, 'matricula')
    .replace(/\bmatriucula\b/g, 'matricula')
    .replace(/\bcauculo\b/g, 'calculo')
    .replace(/\bcrecencio\b/g, 'crescencio')
    .replace(/\bcaledario\b/g, 'calendario')
    .replace(/\bfluxogama\b/g, 'fluxograma')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const WORKER_STOP = new Set(['a','o','as','os','e','em','de','da','do','das','dos','na','no','nas','nos','ao','aos','um','uma','uns','umas','para','por','com','que','se','qual','quais','como','onde','sobre']);
const WORKER_PREFIX = new Set(['pre','pos','co','sub','semi','anti','auto','inter','vice','e']);

const tokens = (s = '') => {
  const raw = String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\btranacamento\b/g, 'trancamento')
    .replace(/\btrancamneto\b/g, 'trancamento')
    .replace(/\bmatricual\b/g, 'matricula')
    .replace(/\bmatriucula\b/g, 'matricula')
    .replace(/\bcauculo\b/g, 'calculo')
    .replace(/\bcrecencio\b/g, 'crescencio')
    .replace(/\bcaledario\b/g, 'calendario')
    .replace(/\bfluxogama\b/g, 'fluxograma')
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
    if (t.length >= 3 || ['si','ti','ia','ru','bd','lp','so'].includes(t)) out.push(t);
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

function extractSemesterNumber(qNorm) {
  const direct = qNorm.match(/(?:^|\s)(?:semestre|periodo)\s*([1-8])(?:\s|$)|(?:^|\s)([1-8])\s*(?:o\s*)?(?:semestre|periodo)(?:\s|$)/);
  const directNum = Number(direct?.[1] || direct?.[2] || 0);
  if (directNum >= 1 && directNum <= 8) return directNum;
  const words = { primeiro: 1, segundo: 2, terceiro: 3, quarto: 4, quinto: 5, sexto: 6, setimo: 7, oitavo: 8 };
  for (const [word, num] of Object.entries(words)) {
    if (` ${qNorm} `.includes(` ${word} semestre `) || ` ${qNorm} `.includes(` semestre ${word} `)) return num;
  }
  return 0;
}

function extractDayFilter(qNorm) {
  const days = [
    ['segunda', 'segunda-feira'],
    ['terca', 'terça-feira'],
    ['quarta', 'quarta-feira'],
    ['quinta', 'quinta-feira'],
    ['sexta', 'sexta-feira'],
    ['sabado', 'sábado']
  ];
  for (const [key, label] of days) {
    if (` ${qNorm} `.includes(` ${key} `) || ` ${qNorm} `.includes(` ${key} feira `)) return label;
  }
  return '';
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
      return { item: p, score: scoreText(qTokens, text) };
    })
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score);
  if (profHits.length && (professorCue || profHits[0].score >= 6)) return profHits[0].item;
  return null;
}

function matchDisciplineFromQuery(qNorm) {
  const aliasesMap = academicData?.disciplineAliases || {};
  const codesMap = academicData?.disciplineCodes || {};
  let best = null;
  for (const disc of Object.keys(aliasesMap)) {
    const candidates = [disc, codesMap[disc], ...(aliasesMap[disc] || [])]
      .map(norm)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const matched = candidates.find((a) => ` ${qNorm} `.includes(` ${a} `));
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

function isCalculusHumorQuery(qNorm) {
  return /\b(?:como|dicas?|jeito|forma|segredo)\b[\s\S]{0,90}\b(?:passar|aprovar|aprovado|aprovada)\b[\s\S]{0,70}\b(?:calculo|calc)\b/.test(qNorm)
    || /\b(?:calculo|calc)\b[\s\S]{0,70}\b(?:como|dicas?|jeito|forma|segredo)\b[\s\S]{0,90}\b(?:passar|aprovar|aprovado|aprovada)\b/.test(qNorm);
}

function isGreetingQuery(qNorm) {
  return /^(?:oi|ola|bom\s+dia|boa\s+tarde|boa\s+noite|eae|e\s+ai|salve|hello|hi|tudo\s+bem|obrigado|obrigada|valeu|vlw|tchau|ate\s+mais)$/.test(qNorm);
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
            { id: 'estagio-regras-grupos', label: '💼 Regras, documentos e grupos de estágio', value: 'Regras, documentos e onde encontrar estágio', kind: 'choice' }
          ],
          sources: scheduleSources()
        };
      }
    }
    if (/^(?:estagio|estagios|estagio\s+bsi|sobre\s+estagio|estagio\s+supervisionado|duvida\s+(?:sobre\s+)?estagio)$/.test(qNorm)) {
      return {
        intent: 'disambiguation',
        cardId: 'estagio-disambiguation',
        subject: 'Estágio — escolher assunto',
        text: [
          '💼 **Estágio — o que você procura?**',
          '',
          'Escolha uma das opções abaixo para ir direto ao ponto:',
          '- **Regras, documentos e vagas:** grupos de WhatsApp de estágio, plataformas (IEL, CIEE, Nube, Sólides), CAENS, requisito de 60%, TCE e convalidação',
          '- **Horário da disciplina:** turma de **Estágio Supervisionado** (`SISV80`, 7º sem. / 2027.1)'
        ].join('\n'),
        options: [
          { id: 'estagio-geral', label: '💼 Regras, documentos e onde encontrar estágio (grupos/vagas)', value: 'Regras, documentos e onde encontrar estágio', kind: 'choice' },
          { id: 'estagio-horario', label: '🕒 Horário de Estágio Supervisionado (7º sem. / 2027.1)', value: 'Horário da disciplina Estágio Supervisionado', kind: 'choice' }
        ],
        sources: []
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
            { id: 'tcc-regras', label: '📜 Regras, etapas e prazos do TCC', value: 'Regras e prazos do TCC', kind: 'choice' }
          ],
          sources: scheduleSources()
        };
      }
    }
    if (/^(?:tcc|pfc|trabalho\s+de\s+conclusao(?:\s+de\s+curso)?|sobre\s+tcc|duvida\s+(?:sobre\s+)?tcc)$/.test(qNorm)) {
      return {
        intent: 'disambiguation',
        cardId: 'tcc-disambiguation',
        subject: 'TCC / PFC — escolher assunto',
        text: [
          '📜 **TCC / PFC — o que você procura?**',
          '',
          'Escolha uma opção abaixo:',
          '- **Regras, matrícula e prazos:** Termo de Aceite, Súmula, banca, cálculo da nota e prazos 2027',
          '- **Buscar TCCs publicados:** consultar monografias do BSI no Repositório Institucional (RI-IFBA)',
          '- **Horários das disciplinas:** turmas de **TCC I** (`SUP42` / `SISV34`) e **TCC II** (`SISV35`) em 2027.1'
        ].join('\n'),
        options: [
          { id: 'tcc-regras', label: '📜 Regras, matrícula, banca e prazos do TCC', value: 'Regras e prazos do TCC', kind: 'choice' },
          { id: 'tcc-publicados', label: '🔎 Buscar TCCs publicados do BSI (RI-IFBA)', value: 'Ver TCCs publicados', kind: 'choice' },
          { id: 'tcc-horarios', label: '🕒 Horários de TCC I e TCC II (2027.1)', value: 'Horário de TCC I e TCC II', kind: 'choice' }
        ],
        sources: []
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
            { id: 'acex-regras', label: '🤝 Regras da ACEX / Extensão', value: 'Como funciona ACEX / extensão?', kind: 'choice' }
          ],
          sources: scheduleSources()
        };
      }
    }
    if (/^(?:acex|extensao|curricularizacao|atividades?\s+curriculares?\s+de\s+extensao|sobre\s+(?:acex|extensao))$/.test(qNorm)) {
      return {
        intent: 'disambiguation',
        cardId: 'acex-disambiguation',
        subject: 'ACEX / Extensão — escolher assunto',
        text: [
          '🤝 **ACEX / Extensão — o que você procura?**',
          '',
          'Escolha uma opção abaixo:',
          '- **Regras da ACEX / Extensão:** como funciona a curricularização obrigatória, comunidade externa e relação com o Barema',
          '- **Horários das disciplinas:** turmas de **ACEX I, II, III e IV** na prévia 2027.1'
        ].join('\n'),
        options: [
          { id: 'acex-regras', label: '🤝 Regras da ACEX / Curricularização da Extensão', value: 'Como funciona ACEX / extensão?', kind: 'choice' },
          { id: 'acex-horarios', label: '🕒 Horários de ACEX I–IV (2027.1)', value: 'Horários de ACEX I a IV', kind: 'choice' }
        ],
        sources: []
      };
    }
  }

  return null;
}

function searchSpecialShortcuts(query) {
  const qNorm = norm(query);
  if (isGreetingQuery(qNorm)) {
    return {
      intent: 'greeting',
      cardId: 'greeting',
      subject: 'Saudação',
      text: 'Olá! Como posso ajudar hoje? Você pode perguntar sobre **horários 2027.1**, **calendário acadêmico**, **estágio**, **TCC**, **Barema**, **protocolo**, **professores** ou **regulamentos do BSI**.',
      sources: [],
      options: []
    };
  }
  if (isCalculusHumorQuery(qNorm)) {
    return {
      intent: 'humor',
      cardId: 'calculo-humor',
      subject: 'Como Passar em Cálculo?',
      text: 'Depende da sua religião:\n- Se católico, apele para todos os santos;\n- Se evangélico, faça jejum e campanha de oração;\n- Se for umbanda/candomblé, faça despacho pras entidades e pros orixás;\n- Se for ateu, apenas lamento.',
      sources: []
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

function searchAcademic(query) {
  const qTokens = tokens(query);
  const qNorm = norm(query);
  if (isReligiousExemptionQuery(qNorm) || isTccSearchQuery(qNorm)) return null;
  if (/\b(?:trancar|trancamento|jubilamento|jubilad[oa]|jubilar|integralizacao|perda\s+de\s+matricula|cancelamento\s+de\s+matricula|reintegracao|segunda\s+chamada|2a\s+chamada|revisao\s+de\s+(?:prova|exame|nota)|atestado\s+medico|atestado\b.*\b(?:final|falta|protocolo)|exercicios?\s+domiciliares?|atendimento\s+domiciliar|regime\s+domiciliar|abono\s+de\s+faltas?|justificar\s+faltas?|limite\s+de\s+faltas?|teto\s+de\s+faltas?|quantas?\s+faltas?|reprovado\s+por\s+falta|reprovacao\s+direta|frequencia\s+minima|media\s+minima|nota\s+p(?:ra|ara)\s+passar|passar\s+na\s+final|quanto\s+preciso\s+tirar|media\s+final|barema|caac|\bacc\b|hora\s+complementar|horas\s+complementares|atividade\s+complementar|sabados?\s+letivos?|provas?\s+(?:passadas?|antigas?|anteriores?)|atividades?\s+(?:passadas?|antigas?)|banco\s+de\s+provas?|ementa|ementas|ementario|plano\s+de\s+ensino|aproveitamento|reaproveitamento|conhecimentos?\s+previos?|\bacp\b|dispensa\s+de\s+(?:disciplina|materia|componente)|transferencia\s+(?:interna|externa)|portador\s+de\s+diploma|caracterizacao\s+de\s+experiencia|convalida\w*\s+(?:de\s+)?estagio|termo\s+de\s+compromisso|grupos?\s+de\s+estagio|vagas?\s+de\s+estagio|(?:quero|onde|achar|encontrar|procurar|buscar|conseguir|vagas?|grupos?|documentos?|como\s+fazer|regras?)\b[^?!]{0,40}\bestagio|estagio\b[^?!]{0,40}\b(?:vaga|vagas|grupo|grupos|whatsapp|iel|ciee|nube|solides|obrigatorio|nao\s+obrigatorio|clt|trabalho|emprego|autonomo|orientador|convenio|termo|documentos?|regras?|prorrogacao|2024|onde|achar|encontrar)|(?:quero|como|preciso)\s+fazer\s+(?:o\s+)?(?:tcc|pfc|acex|extensao)|termo\s+de\s+aceite|sumula\s+de\s+projeto|trocar\s+(?:de\s+)?orientador|coeficiente\s+de\s+(?:rendimento|aproveitamento)|\bcre\b|\bcap\b|prioridade\s+(?:de\s+|na\s+)?matricula|turma\s+lotada|choque\s+de\s+horario|minimo\s+de\s+disciplinas|co\s*requisito|quebra\s+de\s+pre|capne|napne|acessibilidade|nome\s+social|ausencia\s+docente|reposicao\s+de\s+aulas?|repor\s+aulas?|professor\s+faltou|docente\s+faltou|btech|b\s+tech|empresa\s+junior|sinistra|atletica|grupy(?:\s*vca)?|comunidade\s+python|coletivo\s+lovelace|lovelace|\benac\b|colegiado|representante\s+discente|\bnde\b|pesquisa\s+publica\s+sei|acompanhar\s+(?:o\s+)?(?:processo|protocolo)|consultar\s+(?:o\s+)?(?:processo|protocolo)|protocolo|protocolar|requerimento|certificados?\s+(?:de|do|da|dos|das)\s+(?:eventos?|week\s*it|sactec|grupy|minicursos?|palestras?|participacao|ifba)|portal\s+(?:de|dos?)\s+certificados?|site\s+(?:de|dos?)\s+certificados?|emitir\s+certificados?|baixar\s+certificados?|certificados\s+conquista|email\s+institucional|e\s+mail\s+institucional|conta\s+institucional|beneficios?\s+(?:do\s+email|estudantis?|de\s+estudante)|github\s+(?:student|education|pack)|jetbrains|office\s*365|microsoft\s*365|azure\s+for\s+students|canva\s+(?:pro|education)|figma\s+education|notion\s+education|eduroam|onibus|buzu|busao|vodebuzu|passe\s+estudantil|carteirinha|\bdne\b|meia\s+entrada|refeitorio|cantina|\bru\b|catraca|biometria|quantas?\s+optativas?|grupos?\s+de\s+optativas?|manual\s+(?:de\s+)?sobrevivencia|guia\s+d[eo]s?\s+calouros?|dicas?\s+(?:para|pra)\s+calouros?|manual\s+do\s+dasi|sou\s+calour[oa]|matematica\s+para\s+gente\s+grande|(?:videoaulas?|canal|youtube)\s+(?:do\s+)?(?:prof(?:essor)?\s+)?allan|khan\s+academy|professor\s+ferretto|ferretto|(?:onde\s+estudar|materiais?\s+de\s+estudo|dicas?\s+de\s+estudo|revisar)\b[^?!]{0,40}\b(?:matematica\s+basica|pre\s*calculo|calculo|matematica\s+discreta|mdi|mdii))\b/.test(qNorm)) return null;

  const professors = listFrom(academicData?.professors);
  const schedules = listFrom(academicData?.scheduleEntries);
  const periodLabel = schedulePeriodLabel();
  const prelimNote = schedulePrelimNote();
  const dayFilter = extractDayFilter(qNorm);
  const semesterNum = extractSemesterNumber(qNorm);

  // 1. Match professor (only when not asking about general coordenação/CORES/DASI/secretaria without naming a prof)
  const prof = matchProfessorFromQuery(qNorm, qTokens, professors);
  if (prof) {
    const pName = prof.name || prof.fullName || 'Docente';
    const pSchedules = schedules.filter((s) => {
      const teaches = (Array.isArray(s.professors) && s.professors.includes(pName)) || norm(s.professor || '') === norm(pName);
      return teaches && (!dayFilter || s.day === dayFilter);
    });
    const rowsToShow = dayFilter ? pSchedules : groupOfferRows(pSchedules);
    const wantsContactOnly = /\b(?:email|e\s+mail|contato)\b/.test(qNorm) && !/\b(?:horario|horarios|aula|aulas|sala|salas)\b/.test(qNorm) && !dayFilter;
    const wantsRoomOnly = /\b(?:sala|salas)\b/.test(qNorm) && !/\b(?:horario|horarios)\b/.test(qNorm);
    const infoLines = [`**${pName}**`, `- E-mail: ${prof.email || 'Não informado'}`];
    if (prof.area || prof.department) infoLines.push(`- Área: ${prof.area || prof.department}`);
    let text = infoLines.join('\n');
    if (!wantsContactOnly) {
      const sectionHeading = wantsRoomOnly ? `**Salas — ${periodLabel}**` : `**Horários — ${periodLabel}**`;
      if (rowsToShow.length) {
        const blocks = rowsToShow.slice(0, 16).map((s) => formatScheduleItem(s, { includeProfessor: false })).join('\n\n');
        text = `${text}\n\n${sectionHeading}\n\n${blocks}${prelimNote}`;
      } else if (dayFilter) {
        text = `${text}\n\n${sectionHeading}\n\nNão encontrei aulas de ${pName} em ${dayFilter} em ${periodLabel}.`;
      }
    }
    return { intent: 'professor', cardId: 'professor', subject: pName, text, sources: scheduleSources() };
  }

  // 2. Match exact discipline / offer code (only when query asks about schedule/room/professor/offer, not general rules)
  const matchedDisc = matchDisciplineFromQuery(qNorm);
  const asksRuleNotSchedule = /\b(?:como\s+funciona|regras?|regulamento|banca|defesa|etapas?|requisitos?|tce|caens|convalidar|comunidade\s+externa)\b/.test(qNorm)
    && !/\b(?:horario|horarios|sala|salas|dia|dias|sup42|sisv34|sisv35|ext25|ext32|ext39|ext45|sisv80)\b/.test(qNorm);
  if (matchedDisc && !asksRuleNotSchedule) {
    let discRows = schedules.filter((s) => {
      const sameDisc = s.discipline === matchedDisc
        || (matchedDisc === 'Probabilidade e Estatística' && String(s.discipline || '').startsWith('Probabilidade e Estatística'));
      return sameDisc && (!dayFilter || s.day === dayFilter);
    });
    if (discRows.length > 1) {
      const byCode = discRows.filter((s) => s.code && ` ${qNorm} `.includes(` ${norm(s.code)} `));
      if (byCode.length && byCode.length < discRows.length) discRows = byCode;
    }
    if (discRows.length) {
      const rowsToShow = dayFilter ? discRows : groupOfferRows(discRows);
      const blocks = rowsToShow.slice(0, 16).map((s) => formatScheduleItem(s)).join('\n\n');
      const text = `**${matchedDisc} — ${periodLabel}**\n\n${blocks}${prelimNote}`;
      return { intent: 'schedule', cardId: 'schedule-discipline', subject: matchedDisc, text, sources: scheduleSources() };
    }
  }

  // 3. Match semester schedule (1º to 8º semestre)
  if (semesterNum && /\b(?:horario|horarios|aula|aulas|disciplina|disciplinas|sala|salas|grade|semestre|periodo|quadro)\b/.test(qNorm)) {
    const semRows = schedules.filter((s) => Number(s.semesterNumber) === semesterNum && (!dayFilter || s.day === dayFilter));
    if (semRows.length) {
      const rowsToShow = dayFilter ? semRows : groupOfferRows(semRows);
      const heading = dayFilter
        ? `**Aulas de ${dayFilter} — ${semesterNum}º semestre · ${periodLabel}**`
        : `**${semesterNum}º semestre — Horários ${periodLabel}**`;
      const blocks = rowsToShow.slice(0, 20).map((s) => formatScheduleItem(s, { includeSemester: false })).join('\n\n');
      return { intent: 'schedule', cardId: 'schedule-semester', subject: `Horários ${semesterNum}º semestre`, text: `${heading}\n\n${blocks}${prelimNote}`, sources: scheduleSources() };
    }
  }

  // 4. Match day-of-week schedule (e.g. "aula sábado", "quais aulas sábado", "horário sábado", "aulas de segunda feira")
  if (dayFilter && /\b(?:aula|aulas|horario|horarios|disciplina|disciplinas|sala|salas|tem|quais)\b/.test(qNorm)) {
    const dayRows = schedules.filter((s) => s.day === dayFilter);
    if (dayRows.length) {
      const heading = `**Aulas de ${dayFilter} — BSI ${periodLabel}**`;
      const blocks = dayRows.slice(0, 20).map((s) => formatScheduleItem(s)).join('\n\n');
      return { intent: 'schedule', cardId: 'schedule-day', subject: `Aulas de ${dayFilter}`, text: `${heading}\n\n${blocks}${prelimNote}`, sources: scheduleSources() };
    }
  }

  // 5. General schedule overview query (e.g. "quadro de horários 2027.1" / "salas e horários")
  if (/\b(?:quadro de horarios?|grade de horarios?|horarios? 2027|horarios? bsi|salas? e horarios?|horarios? e salas?)\b/.test(qNorm)) {
    const offerCount = listFrom(academicData?.offerings).length || 54;
    const text = [
      `🕒 **Salas e Horários — BSI ${periodLabel}**`,
      `Estão carregadas **${offerCount} ofertas** (${schedules.length} registros de aula) do **1º ao 8º semestre**. Todas as salas constam como **Não informada** nesta prévia.`,
      '**Como consultar aqui**',
      '- Por semestre: _"horários do 1º semestre 2027.1"_, _"horários do 7º semestre"_',
      '- Por dia da semana: _"aulas de sábado"_, _"aulas de segunda-feira"_',
      '- Por disciplina ou código: _"horário de IHM"_, _"horário de TCC I"_, `SUP42`, `SISV34`',
      '- Por docente: _"horários do professor Allan"_, _"professora Aline"_'
    ].join('\n\n').replace('\n\n- Por dia', '\n- Por dia').replace('\n\n- Por disciplina', '\n- Por disciplina').replace('\n\n- Por docente', '\n- Por docente').replace('**Como consultar aqui**\n\n- Por semestre', '**Como consultar aqui**\n- Por semestre');
    const overviewGuide = listFrom(academicData?.faqGuides).find((g) => g.id === 'horarios-visao-geral');
    const overviewActions = Array.isArray(overviewGuide?.actions) ? overviewGuide.actions.filter((a) => a?.url) : [];
    const components = overviewActions.length
      ? [{ type: 'hub-actions', title: 'Atalhos de horários', actions: overviewActions.map((item, idx) => ({ id: `horarios-${idx}`, label: item.label || 'Abrir', kind: 'open-url', url: item.url })) }]
      : [];
    return { intent: 'schedule', cardId: 'horarios-visao-geral', subject: `Quadro de horários ${academicData?.period || '2027.1'}`, text: `${text}${prelimNote}`, components, sources: scheduleSources() };
  }

  // 6. Fallback fuzzy match on schedule entries (never hijack rule/guide queries)
  if (asksRuleNotSchedule) return null;
  const schedHits = schedules
    .map((s) => ({
      item: s,
      score: scoreText(qTokens, [s.discipline, s.offerCode, s.code, s.professor, s.semester, s.day].filter(Boolean).join(' '))
    }))
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score);

  if (schedHits.length && (qNorm.includes('horario') || qNorm.includes('sala') || qNorm.includes('semestre') || qNorm.includes('aula') || schedHits[0].score >= 6)) {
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
            sources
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
  const isFaqGuidePriority = /\b(?:quanto\s+preciso\s+tirar|quanto\s+tira\s+na\s+final|nota\s+p(?:ra|ara)\s+passar|passar\s+na\s+final|nota\s+na\s+final|media\s+final|media\s+minima|reprovacao\s+direta|quantas?\s+faltas?|teto\s+de\s+faltas?|segunda\s+chamada|2a\s+chamada|revisao\s+de\s+(?:prova|exame|nota)|atestado\s+medico|atestado\b.*\b(?:final|falta|protocolo)|exercicios?\s+domiciliares?|atendimento\s+domiciliar|regime\s+domiciliar|quebra\s+de\s+pre|sem\s+pre\s*requisito|co\s*requisito|declaracao\s+de\s+(?:matricula|vinculo)|atestado\s+de\s+matricula|comprovante\s+de\s+(?:matricula|vinculo)|como\s+funciona|onde\s+ver|onde\s+abrir|como\s+pedir|como\s+emitir|aproveitamento|reaproveitamento|conhecimentos?\s+previos?|\bacp\b|dispensa\s+de\s+(?:disciplina|materia|componente)|transferencia\s+(?:interna|externa)|portador\s+de\s+diploma|jubilamento|jubilad[oa]|jubilar|prazo\s+maximo\s+(?:de\s+integralizacao|para\s+(?:formar|concluir))|tempo\s+maximo|integralizacao\s+curricular|perda\s+de\s+matricula|cancelamento\s+de\s+matricula|trancamento\s+(?:total|parcial)|posso\s+trancar|quantos?\s+(?:semestres?|anos?|vezes?)\s+.*\b(?:trancar|trancamento|formar|concluir)|destrancar|provas?\s+(?:passadas?|antigas?|anteriores?)|atividades?\s+(?:passadas?|antigas?)|ementa|ementas|ementario|plano\s+de\s+ensino|caracterizacao\s+de\s+experiencia|aproveitamento\s+profissional|convalida\w*\s+(?:de\s+)?estagio|termo\s+de\s+compromisso|grupos?\s+de\s+estagio|vagas?\s+de\s+estagio|(?:quero|onde|achar|encontrar|procurar|buscar|conseguir|vagas?|grupos?|documentos?|como\s+fazer|regras?)\b[^?!]{0,40}\bestagio|estagio\b[^?!]{0,40}\b(?:vaga|vagas|grupo|grupos|whatsapp|iel|ciee|nube|solides|obrigatorio|nao\s+obrigatorio|clt|trabalho|emprego|autonomo|orientador|convenio|termo|documentos?|regras?|prorrogacao|2024|onde|achar|encontrar)|(?:quero|como|preciso)\s+fazer\s+(?:o\s+)?(?:tcc|pfc|acex|extensao)|termo\s+de\s+aceite|sumula\s+de\s+projeto|trocar\s+(?:de\s+)?orientador|banca\s+de\s+tcc|coeficiente\s+de\s+(?:rendimento|aproveitamento)|\bcre\b|\bcap\b|prioridade\s+(?:de\s+|na\s+)?matricula|turma\s+lotada|choque\s+de\s+horario|minimo\s+de\s+disciplinas|capne|napne|acessibilidade|nome\s+social|ausencia\s+docente|reposicao\s+de\s+aulas?|repor\s+aulas?|btech|b\s+tech|empresa\s+junior|sinistra|atletica|grupy(?:\s*vca)?|comunidade\s+python|coletivo\s+lovelace|lovelace|\benac\b|colegiado|representante\s+discente|\bnde\b|caac|\bacc\b|pesquisa\s+publica\s+sei|acompanhar\s+(?:o\s+)?(?:processo|protocolo)|consultar\s+(?:o\s+)?(?:processo|protocolo)|protocolo|protocolar|requerimento|certificados?\s+(?:de|do|da|dos|das)\s+(?:eventos?|week\s*it|sactec|grupy|minicursos?|palestras?|participacao|ifba)|portal\s+(?:de|dos?)\s+certificados?|site\s+(?:de|dos?)\s+certificados?|emitir\s+certificados?|baixar\s+certificados?|certificados\s+conquista|email\s+institucional|e\s+mail\s+institucional|conta\s+institucional|beneficios?\s+(?:do\s+email|estudantis?|de\s+estudante)|github\s+(?:student|education|pack)|jetbrains|office\s*365|microsoft\s*365|azure\s+for\s+students|canva\s+(?:pro|education)|figma\s+education|notion\s+education|eduroam|onibus|buzu|busao|vodebuzu|passe\s+estudantil|carteirinha|\bdne\b|meia\s+entrada|refeitorio|cantina|\bru\b|catraca|biometria|quantas?\s+optativas?|grupos?\s+de\s+optativas?|manual\s+(?:de\s+)?sobrevivencia|guia\s+d[eo]s?\s+calouros?|dicas?\s+(?:para|pra)\s+calouros?|manual\s+do\s+dasi|sou\s+calour[oa]|matematica\s+para\s+gente\s+grande|(?:videoaulas?|canal|youtube)\s+(?:do\s+)?(?:prof(?:essor)?\s+)?allan|khan\s+academy|professor\s+ferretto|ferretto)\b/.test(qNorm);
  if (isFaqGuidePriority && !/\bcalendario\b/.test(qNorm)) return null;

  const hasExplicitCalendarKeyword = /\b(?:calendario|feriado|feriados|ferias|recesso|carnaval|semana\s+santa|sao\s+joao|sactec|novembro\s+negro|colacao|formatura|diploma|trancamento|trancar|reintegracao|provas?\s+finais|renovacao|rematricula|reajuste|acolhimento|sabados?\s+letivos?|2028)\b/.test(qNorm)
    || /\b(?:inicio|comeca|comecam|comeco|termino|termina|fim|volta|voltam|retorno)\b.*\b(?:semestre|aulas|ano\s+letivo)\b/.test(qNorm)
    || /\b(?:quando|datas?|prazo)\b.*\b(?:matricula|aulas|provas?\s+finais|ferias)\b/.test(qNorm)
    || /\b(?:notas?|pfc|tcc)\b.*\b(?:suap|prazo|limite|2026\s*2)\b/.test(qNorm)
    || /\b(?:prazo|limite)\b.*\b(?:notas?|pfc|tcc)\b/.test(qNorm);
  const isScheduleQuery = /\b(?:horario|horarios|quadro|grade|sala|salas|prof|professor|professora|docente|disciplina|disciplinas|oferta|creditos|sup42|sisv34|sisv35)\b/.test(qNorm)
    || extractSemesterNumber(qNorm) > 0
    || Boolean(extractDayFilter(qNorm));
  if (isScheduleQuery && !hasExplicitCalendarKeyword) return null;

  const isCalendarTopic = hasExplicitCalendarKeyword || /\b2027\b/.test(qNorm);
  if (!isCalendarTopic) return null;

  const calSources = calendarSources(cal);

  if (/\b(?:sabados?\s+letivos?)\b/.test(qNorm)) {
    const text = `📅 **Sábados Letivos — Graduação 2027**\nProcesso SEI \`${cal.processoSei}\`\n\n- **2027.1:** **${s1.sabadosLetivos} sábados letivos** (${s1.diasLetivos} dias letivos, de ${s1.inicio} a ${s1.termino})\n- **2027.2:** **${s2.sabadosLetivos} sábados letivos** (${s2.diasLetivos} dias letivos, de ${s2.inicio} a ${s2.termino})\n\nPara consultar as disciplinas com aula aos sábados na prévia 2027.1, pergunte _"aulas de sábado"_.`;
    return { intent: 'calendar', cardId: 'calendar-sabados', subject: 'Sábados letivos 2027', text, sources: calSources };
  }

  if (/\b(?:feriado|feriados)\b/.test(qNorm)) {
    const text = `📅 **Feriados — Calendário Acadêmico 2027**\n\n${(cal.feriados || []).map((f) => `- ${f}`).join('\n')}`;
    return { intent: 'calendar', cardId: 'calendar-feriados', subject: 'Feriados 2027', text, sources: calSources };
  }

  if (/\b(?:ferias|recesso|carnaval|semana santa|sao joao|sactec|novembro negro)\b/.test(qNorm)) {
    const text = `📅 **Recessos, Férias Docentes e Eventos — 2027**\n\n- Férias docentes (1ª parcela): ${rec.feriasDocentes1}\n- Férias docentes (2ª parcela): ${rec.feriasDocentes2}\n- Carnaval: ${rec.carnaval}\n- Semana Santa: ${rec.semanaSanta}\n- São João: ${rec.saoJoao}\n- SACTEC: ${rec.sactec}\n- Novembro Negro: ${rec.novembroNegro}\n- Previsão de início de 2028.1: **${rec.previsaoInicio2028_1}**`;
    return { intent: 'calendar', cardId: 'calendar-recessos', subject: 'Recessos e eventos 2027', text, sources: calSources };
  }

  if (/\b(?:trancamento|trancar|reintegracao)\b/.test(qNorm)) {
    const text = `⏸️ **Prazos de Trancamento, ACP e Reintegração — 2027**\nProcesso SEI \`${cal.processoSei}\`\n\n**2027.1**\n- Trancamento (25%) e Conhecimentos Prévios: até **${s1.limiteTrancamento25}**\n- Guarda religiosa: até **${s1.limiteGuardaReligiosa}**\n\n**2027.2**\n- Trancamento (25%) e Conhecimentos Prévios: até **${s2.limiteTrancamento25}**\n- Guarda religiosa: até **${s2.limiteGuardaReligiosa}**\n\n**Reintegração de curso**\n- Para 2027.2: até **18/06/2027**\n- Para 2028.1: até **26/11/2027**`;
    return { intent: 'calendar', cardId: 'calendar-trancamento', subject: 'Prazos de trancamento 2027', text, sources: calSources };
  }

  if (/\b(?:colacao|formatura|diploma)\b/.test(qNorm)) {
    const text = `🎓 **Colação de Grau Ordinária — Graduação 2027**\n\n- **1ª Colação de Grau:** **${s1.colacaoGrauOrdinaria}** (requerimento até ${s1.requerimentoColacaoGrau})\n- **2ª Colação de Grau:** **${s2.colacaoGrauOrdinaria}** (requerimento até ${s2.requerimentoColacaoGrau})`;
    return { intent: 'calendar', cardId: 'calendar-colacao', subject: 'Colação de Grau 2027', text, sources: calSources };
  }

  if (/\b(?:prova final|provas finais|notas suap|resultado|resultados|pfc)\b/.test(qNorm) || (/\btcc\b/.test(qNorm) && /\b(?:nota|notas|prazo|limite)\b/.test(qNorm))) {
    const text = `📝 **Provas Finais, Resultados e Notas — 2027**\n\n**2027.1**\n- Resultados parciais: ${s1.resultadosParciais}\n- Provas finais: **${s1.provasFinais}**\n- Resultados finais e SUAP: **${s1.resultadosFinais}**\n\n**2027.2**\n- Resultados parciais: ${s2.resultadosParciais}\n- Provas finais: **${s2.provasFinais}**\n- Resultados finais: **${s2.resultadosFinais}**\n- Último dia de notas no SUAP: **${s2.ultimoDiaNotasSuap}**\n\n**Limite de notas de PFC / TCC**\n- 2026.2: até **${s1.limiteNotasPfcTccAnterior2026_2}**\n- 2027.1: até **${s1.limiteNotasPfcTcc}**\n- 2027.2: até **${s2.limiteNotasPfcTcc}**`;
    return { intent: 'calendar', cardId: 'calendar-provas-finais', subject: 'Provas finais e notas 2027', text, sources: calSources };
  }

  if (/\b(?:renovacao|rematricula|reajuste|acolhimento)\b/.test(qNorm) || (/\bmatricula\b/.test(qNorm) && /\b(?:quando|data|datas|prazo|2027)\b/.test(qNorm))) {
    const text = `📅 **Matrículas e Acolhimento — Graduação 2027**\n\n**2027.1**\n- Renovação de matrícula: **${s1.renovacaoMatricula}**\n- Reajustes: **${s1.reajustesMatricula}**\n- Orientação da coordenação: ${s1.orientacaoCoordenacao}\n- Acolhimento de ingressantes: ${s1.acolhimentoIngressantes}\n\n**2027.2**\n- Renovação de matrícula: **${s2.renovacaoMatricula}**\n- Reajustes: **${s2.reajustesMatricula}**\n- Orientação da coordenação: ${s2.orientacaoCoordenacao}\n- Acolhimento de ingressantes: ${s2.acolhimentoIngressantes}`;
    return { intent: 'calendar', cardId: 'calendar-matriculas', subject: 'Matrículas 2027', text, sources: calSources };
  }

  const text = `📅 **Calendário Acadêmico 2027 — Graduação (IFBA VCA)**\nProcesso SEI \`${cal.processoSei}\`\n\n**2027.1** (${s1.diasLetivos} dias letivos)\n- Renovação de matrícula: ${s1.renovacaoMatricula}\n- Reajustes: ${s1.reajustesMatricula}\n- Período de aulas: **${s1.inicio}** a **${s1.termino}**\n- Trancamento (25%) e Conhecimentos Prévios: até **${s1.limiteTrancamento25}**\n- Provas finais: ${s1.provasFinais}\n- Resultados finais e SUAP: ${s1.resultadosFinais}\n- 1ª Colação de Grau: ${s1.colacaoGrauOrdinaria} (requerimento até ${s1.requerimentoColacaoGrau})\n\n**2027.2** (${s2.diasLetivos} dias letivos)\n- Renovação de matrícula: ${s2.renovacaoMatricula}\n- Reajustes: ${s2.reajustesMatricula}\n- Período de aulas: **${s2.inicio}** a **${s2.termino}**\n- Trancamento (25%) e Conhecimentos Prévios: até **${s2.limiteTrancamento25}**\n- Provas finais: ${s2.provasFinais}\n- Resultados finais: ${s2.resultadosFinais} (SUAP até ${s2.ultimoDiaNotasSuap})\n- 2ª Colação de Grau: ${s2.colacaoGrauOrdinaria} (requerimento até ${s2.requerimentoColacaoGrau})\n\n**Recessos e eventos**\n- Férias docentes: ${rec.feriasDocentes1} e ${rec.feriasDocentes2}\n- Carnaval: ${rec.carnaval}\n- Semana Santa: ${rec.semanaSanta}\n- São João: ${rec.saoJoao}\n- SACTEC: ${rec.sactec}\n- Novembro Negro: ${rec.novembroNegro}\n- Previsão de início de 2028.1: **${rec.previsaoInicio2028_1}**`;
  return { intent: 'calendar', cardId: 'calendar-geral', subject: 'Calendário Acadêmico 2027', text, sources: calSources };
}

function searchCatalogAndDocs(query) {
  const qTokens = tokens(query);
  if (!qTokens.length) return null;
  const phraseNorm = norm(query);
  const catalogItems = listFrom(offlineCatalog?.items);
  const docs = listFrom(manifestSummary?.documents || manifestSummary);

  const rawCombined = [
    ...catalogItems.map((i) => {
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

  const strict = qTokens.length >= 2 ? rawCombined.filter((x) => x.matched === qTokens.length) : rawCombined;
  const combined = (strict.length ? strict : rawCombined)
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

async function handlePopular(env, period) {
  const clean = ['today', 'week', 'month'].includes(period) ? period : 'today';
  const hours = clean === 'month' ? 24 * 30 : clean === 'week' ? 24 * 7 : 24;
  const now = Date.now();
  const startIso = new Date(now - hours * 3600_000).toISOString();
  const prevStartIso = new Date(now - hours * 2 * 3600_000).toISOString();

  if (!env.DB) return json({ ok: true, period: clean, startIso, series: 'human_question_v2', items: [] });

  const curr = await env.DB.prepare(
    `SELECT normalized_subject AS subject, MIN(message) AS prompt, COUNT(*) AS count
     FROM query_logs WHERE created_at >= ? GROUP BY normalized_subject ORDER BY count DESC LIMIT 8`
  ).bind(startIso).all();

  const prev = await env.DB.prepare(
    `SELECT normalized_subject AS subject, COUNT(*) AS count
     FROM query_logs WHERE created_at >= ? AND created_at < ? GROUP BY normalized_subject`
  ).bind(prevStartIso, startIso).all();

  const prevMap = new Map((prev.results || []).map((r) => [r.subject, Number(r.count || 0)]));
  const items = (curr.results || []).map((r) => {
    const count = Number(r.count || 0);
    return {
      subject: r.subject,
      prompt: r.prompt || r.subject,
      count,
      trend: count - (prevMap.get(r.subject) || 0)
    };
  });

  return json({ ok: true, period: clean, startIso, series: 'human_question_v2', items });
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

async function handleTccs(url) {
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

    return json({ ok: true, results, searchUrl, collectionUrl: VCA_COLLECTION_URL, cached: false, stale: false });
  } catch (err) {
    return json({ ok: true, results: [], searchUrl, collectionUrl: VCA_COLLECTION_URL, cached: false, stale: true, error: String(err) });
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' && (path === '/health' || path === '/hub-assistente/health')) {
      return json({ ok: true, version: VERSION, service: 'hub-assistente-ifba', runtime: 'cloudflare-workers' });
    }

    if (request.method === 'GET' && path.endsWith('/api/assistant/popular')) {
      return handlePopular(env, url.searchParams.get('period') || 'today');
    }

    if (request.method === 'GET' && path.endsWith('/api/assistant/tccs')) {
      return handleTccs(url);
    }

    if (request.method === 'POST' && path.endsWith('/api/assistant/reset')) {
      const body = await request.json().catch(() => ({}));
      return json({ ok: true, sessionId: body.sessionId || crypto.randomUUID() });
    }

    if (request.method === 'POST' && path.endsWith('/api/assistant/context/clear')) {
      return json({ ok: true });
    }

    if (request.method === 'POST' && path.endsWith('/api/assistant/feedback')) {
      const body = await request.json().catch(() => ({}));
      if (env.DB) {
        await env.DB.prepare(
          'INSERT INTO feedback_logs (session_id, message_id, value, reason_code, comment) VALUES (?, ?, ?, ?, ?)'
        ).bind(
          String(body.sessionId || ''),
          String(body.messageId || ''),
          String(body.value || ''),
          String(body.reasonCode || ''),
          String(body.comment || '').slice(0, 500)
        ).run();
      }
      return json({ ok: true });
    }

    if (request.method === 'POST' && path.endsWith('/api/assistant/message')) {
      const body = await request.json().catch(() => ({}));
      const message = String(body.message || '').trim();
      const sessionId = String(body.sessionId || crypto.randomUUID());
      if (!message) return json({ error: 'Mensagem vazia.' }, 400);

      const match = searchSpecialShortcuts(message) || searchTopicDisambiguationOrClass(message) || searchCalendar(message) || searchAcademic(message) || searchFaqGuides(message) || searchCatalogAndDocs(message);
      const replyText = match
        ? match.text
        : 'Não encontrei um item exato para essa busca no catálogo atual. Tente mencionar o nome de um professor, disciplina, sala ou regulamento (ex.: TCC, estágio, atividades complementares, calendário).';
      const subject = match?.subject || message.slice(0, 60);
      const intent = match?.intent || 'fallback';

      if (env.DB) {
        await env.DB.prepare(
          'INSERT INTO query_logs (session_id, message, normalized_subject, intent) VALUES (?, ?, ?, ?)'
        ).bind(sessionId, message.slice(0, 500), subject.slice(0, 120), intent).run();
      }

      return json({
        sessionId,
        replies: [{ id: crypto.randomUUID(), text: replyText }],
        components: match?.components || [],
        sources: match?.sources || [],
        options: match?.options || [],
        meta: { version: VERSION, intent, cardId: match?.cardId || null }
      });
    }

    return json({ error: 'Not found' }, 404);
  }
};
