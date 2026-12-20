import academicData from './data/offline-academic.json';
import offlineCatalog from './data/offline-data.json';
import manifestSummary from './data/manifest-summary.json';

const VERSION = '2.0.50';
const RI_BASE = 'https://repositorio.ifba.edu.br/jspui';
const RI_COLLECTION = `${RI_BASE}/simple-search`;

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
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const tokens = (s = '') =>
  norm(s)
    .split(' ')
    .filter((t) => t.length >= 2 && !['de', 'da', 'do', 'das', 'dos', 'em', 'na', 'no', 'para', 'com', 'que', 'qual', 'quais', 'como', 'onde', 'sobre', 'uma', 'uns', 'por'].includes(t));

const listFrom = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);

function scoreText(queryTokens, haystack) {
  const h = norm(haystack);
  if (!h || !queryTokens.length) return 0;
  let score = 0;
  for (const t of queryTokens) {
    if (h.includes(t)) score += t.length >= 4 ? 3 : 1;
  }
  return score;
}

function searchAcademic(query) {
  const qTokens = tokens(query);
  const qNorm = norm(query);
  const professors = listFrom(academicData?.professors);
  const schedules = listFrom(academicData?.scheduleEntries);

  // Match professor
  const profHits = professors
    .map((p) => {
      const text = [p.name, p.fullName, p.email, ...(p.aliases || []), ...(p.disciplines || [])].filter(Boolean).join(' ');
      return { item: p, score: scoreText(qTokens, text) };
    })
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score);

  if (profHits.length && (qNorm.includes('prof') || qNorm.includes('email') || qNorm.includes('e-mail') || profHits[0].score >= 6)) {
    const p = profHits[0].item;
    const pName = p.name || p.fullName || 'Docente';
    const pSchedules = schedules.filter((s) => norm(JSON.stringify(s)).includes(norm(pName)));
    const lines = [`**${pName}**`];
    if (p.email) lines.push(`E-mail: ${p.email}`);
    if (p.area || p.department) lines.push(`Área: ${p.area || p.department}`);
    if (pSchedules.length) {
      lines.push('\nHorários registrados (2026.2):');
      for (const s of pSchedules.slice(0, 6)) {
        const label = [s.discipline || s.subject || s.name, s.day || s.weekday, s.time || s.slot, s.room ? `Sala ${s.room}` : ''].filter(Boolean).join(' · ');
        if (label) lines.push(`- ${label}`);
      }
    }
    return { intent: 'professor', subject: pName, text: lines.join('\n'), sources: [] };
  }

  // Match schedule / discipline
  const schedHits = schedules
    .map((s) => ({ item: s, score: scoreText(qTokens, JSON.stringify(s)) }))
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score);

  if (schedHits.length && (qNorm.includes('horario') || qNorm.includes('sala') || qNorm.includes('semestre') || qNorm.includes('aula') || schedHits[0].score >= 6)) {
    const lines = ['Encontrei estes horários/disciplinas (2026.2):'];
    for (const { item: s } of schedHits.slice(0, 6)) {
      const label = [s.discipline || s.subject || s.name, s.professor || s.teacher, s.day || s.weekday, s.time || s.slot, s.room ? `Sala ${s.room}` : ''].filter(Boolean).join(' · ');
      if (label) lines.push(`- ${label}`);
    }
    return { intent: 'schedule', subject: query.slice(0, 60), text: lines.join('\n'), sources: [] };
  }

  return null;
}

function searchCatalogAndDocs(query) {
  const qTokens = tokens(query);
  const catalogItems = listFrom(offlineCatalog?.items);
  const docs = listFrom(manifestSummary?.documents || manifestSummary);

  const combined = [
    ...catalogItems.map((i) => ({
      title: i.title || 'Item do HUB',
      summary: i.summary || '',
      url: i.url || '',
      kind: i.kind || 'hub',
      score: scoreText(qTokens, `${i.title || ''} ${i.summary || ''} ${(i.tags || []).join(' ')} ${i.category || ''}`)
    })),
    ...docs.map((d) => ({
      title: d.title || d.name || d.id || 'Documento oficial',
      summary: d.summary || d.description || '',
      url: d.url || d.path || d.file || '',
      kind: 'document',
      score: scoreText(qTokens, `${d.title || ''} ${d.summary || ''} ${(d.tags || []).join(' ')} ${d.type || ''} ${d.category || ''}`)
    }))
  ]
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  if (!combined.length) return null;

  const lines = ['Encontrei estes recursos e documentos no HUB:'];
  for (const item of combined) {
    lines.push(`- **${item.title}**${item.summary ? `: ${item.summary.slice(0, 180)}` : ''}`);
  }

  const sources = combined
    .filter((i) => i.url)
    .map((i) => ({ title: i.title, url: i.url, kind: i.kind }));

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

const metaVals = (meta, ...keys) => {
  const out = [];
  for (const k of keys) {
    for (const entry of meta?.[k] || []) {
      const v = String(entry?.value || '').trim();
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
        const evidence = `${title} ${program} ${department} ${citation} ${subjects.join(' ')}`;
        const bsiConfirmed = /sistemas de informa|\bbsi\b/i.test(evidence);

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

      const match = searchAcademic(message) || searchCatalogAndDocs(message);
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
        sources: match?.sources || [],
        options: [],
        meta: { version: VERSION, intent }
      });
    }

    return json({ error: 'Not found' }, 404);
  }
};
