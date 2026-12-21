#!/usr/bin/env node
/**
 * Permanent Assistente Golden-Prompt Verification Runner.
 *
 * Modes:
 *   Default (dual-engine): Runs all golden scenarios against the Offline Frontend Engine
 *                          AND (when ~/hub-assistente-ifba is present or --worker-dir is passed)
 *                          the Cloudflare Worker handler, enforcing full parity + DOM/asset checks.
 *   --worker-only          Runs the Worker handler standalone (for ~/hub-assistente-ifba CI/predeploy).
 *   --require-worker       Fails if the Worker source cannot be found.
 *   --live                 Runs all liveEligible scenarios against the deployed production Worker.
 *   --live-url <url>       Override live Worker base URL.
 *   --spec <path>          Override path to assistente-golden-prompts.json.
 *   --root <path>          Override path to hub-arquivos-ifba root.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_LIVE_URL = 'https://hub-assistente-ifba.felipejuan.workers.dev';
const args = process.argv.slice(2);
let rootDir = path.resolve(__dirname, '..');
let workerDir = '';
let specPath = '';
let workerOnly = false;
let requireWorker = false;
let liveMode = false;
let liveUrl = DEFAULT_LIVE_URL;

for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--root' && args[i + 1]) rootDir = path.resolve(args[++i]);
  else if (a === '--worker-dir' && args[i + 1]) workerDir = path.resolve(args[++i]);
  else if (a === '--spec' && args[i + 1]) specPath = path.resolve(args[++i]);
  else if (a === '--worker-only') workerOnly = true;
  else if (a === '--require-worker') requireWorker = true;
  else if (a === '--live') liveMode = true;
  else if (a === '--live-url' && args[i + 1]) { liveMode = true; liveUrl = String(args[++i]).replace(/\/+$/, ''); }
}

if (!specPath) {
  const localSpec = path.join(rootDir, 'scripts', 'assistente-golden-prompts.json');
  const scriptSpec = path.join(__dirname, 'assistente-golden-prompts.json');
  specPath = fs.existsSync(localSpec) ? localSpec : scriptSpec;
}
if (!workerDir) {
  const selfWorker = path.join(rootDir, 'src', 'index.js');
  const siblingWorker = path.resolve(rootDir, '..', 'hub-assistente-ifba');
  if (fs.existsSync(selfWorker)) workerDir = rootDir;
  else if (fs.existsSync(path.join(siblingWorker, 'src', 'index.js'))) workerDir = siblingWorker;
}

const SPEC = JSON.parse(fs.readFileSync(specPath, 'utf8'));
const CONSTANTS = SPEC.constants || {};
const DEFAULT_NOW_MS = Date.parse(SPEC.defaults?.mockNowBahia || '2027-03-08T19:00:00-03:00');
const DEFAULT_INVARIANTS = SPEC.defaults?.invariants || {};

function resolveConst(value) {
  if (typeof value !== 'string') return value;
  if (value.startsWith('$')) {
    const key = value.slice(1);
    if (key in CONSTANTS) return CONSTANTS[key];
  }
  return value;
}

function parsePngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function loadFrontendEngine(root) {
  const appPath = path.join(root, 'apps', 'assistente', 'app.js');
  const academicPath = path.join(root, 'apps', 'assistente', 'offline-academic.json');
  const catalogPath = path.join(root, 'apps', 'assistente', 'offline-data.json');
  const resolverPath = path.join(root, 'sidebar', 'hub-url-resolver.js');
  const src = fs.readFileSync(appPath, 'utf8');
  const academic = JSON.parse(fs.readFileSync(academicPath, 'utf8'));
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const resolverSrc = fs.existsSync(resolverPath) ? fs.readFileSync(resolverPath, 'utf8') : '';

  const marker = 'bootstrap().catch(error => {';
  const idx = src.lastIndexOf(marker);
  assert.ok(idx > 0, 'bootstrap() hook marker not found in apps/assistente/app.js');
  const instrumented = `${src.slice(0, idx)}\n  globalThis.__ASSISTANT_GOLDEN__ = { state, localAcademicAnswer, offlineAnswer, renderInline, formatMessage, messageHtml, safeExternalUrl };\n})();\n`;

  const noop = () => {};
  const storage = new Map();
  const sandbox = {
    console, Date, Intl, Math, Map, Set, RegExp, JSON, Number, String, Boolean, Array, Object, Promise, Error, URL, URLSearchParams,
    setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop, requestAnimationFrame: noop,
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    navigator: { onLine: false },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    document: {
      scripts: [{ src: 'https://felipe-juan.github.io/hub-arquivos-ifba/sidebar/hub-url-resolver.js' }],
      getElementById: () => null, querySelectorAll: () => [], querySelector: () => null, addEventListener: noop,
      documentElement: { style: { setProperty: noop }, clientHeight: 800, dataset: {} },
      body: { classList: { toggle: noop } }, hidden: false
    },
    location: { search: '', pathname: '/hub-arquivos-ifba/apps/assistente/', hash: '', href: 'https://felipe-juan.github.io/hub-arquivos-ifba/apps/assistente/' },
    history: { replaceState: noop },
    matchMedia: () => ({ matches: false })
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.addEventListener = noop;
  sandbox.window.HUB_ASSISTANT_CONFIG = { apiBaseUrl: '' };

  if (resolverSrc) vm.runInNewContext(resolverSrc, sandbox, { filename: resolverPath });
  vm.runInNewContext(instrumented, sandbox, { filename: appPath });
  const hook = sandbox.__ASSISTANT_GOLDEN__;
  hook.state.offlineAcademic = academic;
  hook.state.offlineCatalog = catalog;
  hook.state.conversation = { id: 'golden', sessionId: 'golden', title: 'Golden', messages: [] };
  hook.state.conversations = [hook.state.conversation];
  hook.state.currentId = 'golden';

  return {
    name: 'offline',
    runTurn: async (query, { context = null, nowMs = DEFAULT_NOW_MS } = {}) => {
      const res = hook.localAcademicAnswer(query, { allowShortcuts: true, context, nowMs });
      if (res) {
        return {
          intent: res.intent || 'unknown',
          cardId: res.cardId || null,
          text: String(res.text || ''),
          attachment: res.attachment || null,
          context: res.context || null,
          clearsContext: Boolean(res.clearsContext),
          components: Array.isArray(res.components) ? res.components : [],
          options: Array.isArray(res.options) ? res.options : [],
          sources: Array.isArray(res.sources) ? res.sources : (res.knowledge?.source?.url ? [res.knowledge.source] : [])
        };
      }
      const off = hook.offlineAnswer(query);
      return {
        intent: 'catalog',
        cardId: null,
        text: String(off?.text || ''),
        attachment: null,
        context: null,
        clearsContext: false,
        components: Array.isArray(off?.components) ? off.components : [],
        options: [],
        sources: Array.isArray(off?.sources) ? off.sources : []
      };
    },
    formatMessage: hook.formatMessage,
    renderInline: hook.renderInline,
    messageHtml: hook.messageHtml,
    safeExternalUrl: hook.safeExternalUrl,
    resolveAtBase: (assetPath, baseHref) => {
      const sub = {
        window: {},
        location: { href: baseHref, origin: new URL(baseHref).origin },
        document: { scripts: [{ src: new URL('../../sidebar/hub-url-resolver.js', baseHref).href }] },
        URL
      };
      sub.globalThis = sub;
      if (resolverSrc) vm.runInNewContext(resolverSrc, sub, { filename: resolverPath });
      return sub.window.HUB_URLS?.resolve?.(assetPath, { root: sub.window.HUB_URLS.root }) || '';
    }
  };
}

async function loadLocalWorker(dir) {
  const entryPath = path.join(dir, 'src', 'index.js');
  assert.ok(fs.existsSync(entryPath), `Worker entrypoint not found: ${entryPath}`);
  let src = fs.readFileSync(entryPath, 'utf8');
  const tmpFile = path.join(os.tmpdir(), `hub-worker-golden-${process.pid}-${Date.now()}.mjs`);
  // Rewrite static JSON imports to synchronous fs.readFileSync for zero-dependency execution
  src = `import __fs from 'node:fs';\n` + src.replace(
    /^import\s+([A-Za-z_$][\w$]*)\s+from\s+['"](\.[^'"]+\.json)['"];?/gm,
    (_, ident, rel) => {
      const abs = path.resolve(path.dirname(entryPath), rel);
      return `const ${ident} = JSON.parse(__fs.readFileSync(${JSON.stringify(abs)}, 'utf8'));`;
    }
  );
  fs.writeFileSync(tmpFile, src, 'utf8');
  const mod = await import(pathToFileURL(tmpFile).href);
  const worker = mod.default;
  assert.ok(worker && typeof worker.fetch === 'function', 'Invalid Worker default export');

  // Lightweight deterministic D1 mock harness (records queries in memory, zero network)
  const queryLogs = [];
  const env = {
    DB: {
      prepare: (sql) => ({
        bind: (...params) => ({
          run: async () => { queryLogs.push({ sql, params }); return { success: true }; },
          all: async () => ({ results: [] })
        })
      })
    }
  };

  return {
    name: 'worker',
    cleanup: () => { try { fs.unlinkSync(tmpFile); } catch {} },
    runTurn: async (query, { context = null, nowMs = DEFAULT_NOW_MS } = {}) => {
      const req = new Request(`${DEFAULT_LIVE_URL}/api/assistant/message`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message: query,
          sessionId: 'golden-test',
          ...(context ? { context } : {}),
          now: nowMs
        })
      });
      const res = await worker.fetch(req, env);
      assert.equal(res.status, 200, `Worker HTTP ${res.status} for "${query}"`);
      const data = await res.json();
      return {
        intent: data?.meta?.intent || 'unknown',
        cardId: data?.meta?.cardId || null,
        text: String(data?.replies?.[0]?.text || ''),
        attachment: data?.replies?.[0]?.attachment || null,
        context: data?.context || null,
        clearsContext: Boolean(data?.clearsContext),
        components: Array.isArray(data?.components) ? data.components : [],
        options: Array.isArray(data?.options) ? data.options : [],
        sources: Array.isArray(data?.sources) ? data.sources : []
      };
    }
  };
}

function createLiveWorkerClient(baseUrl) {
  return {
    name: 'live',
    runTurn: async (query, { context = null } = {}) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch(`${baseUrl}/api/assistant/message`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            message: query,
            sessionId: 'golden-live-smoke',
            ...(context ? { context } : {})
          }),
          signal: controller.signal
        });
        assert.equal(res.status, 200, `Live Worker HTTP ${res.status} for "${query}"`);
        const data = await res.json();
        return {
          intent: data?.meta?.intent || 'unknown',
          cardId: data?.meta?.cardId || null,
          text: String(data?.replies?.[0]?.text || ''),
          attachment: data?.replies?.[0]?.attachment || null,
          context: data?.context || null,
          clearsContext: Boolean(data?.clearsContext),
          components: Array.isArray(data?.components) ? data.components : [],
          options: Array.isArray(data?.options) ? data.options : [],
          sources: Array.isArray(data?.sources) ? data.sources : []
        };
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

function collectAllUrls(result) {
  const urls = [];
  for (const s of result.sources || []) {
    if (s?.url) urls.push(String(s.url));
    if (s?.pdfUrl) urls.push(String(s.pdfUrl));
  }
  for (const c of result.components || []) {
    if (c?.url) urls.push(String(c.url));
    if (c?.pdfUrl) urls.push(String(c.pdfUrl));
    for (const a of c?.actions || []) if (a?.url) urls.push(String(a.url));
    for (const it of c?.items || []) if (it?.url) urls.push(String(it.url));
  }
  if (result.attachment?.url) urls.push(String(result.attachment.url));
  if (result.attachment?.primaryAction?.url) urls.push(String(result.attachment.primaryAction.url));
  if (result.attachment?.secondaryAction?.url) urls.push(String(result.attachment.secondaryAction.url));
  const inlineMatches = String(result.text || '').match(/https?:\/\/[^\s)>\]]+/g) || [];
  urls.push(...inlineMatches);
  return urls;
}

function checkTurn(engineName, testCase, turnIndex, turn, result, frontendTools) {
  const errors = [];
  const expect = turn.expect || {};
  const invariants = { ...DEFAULT_INVARIANTS, ...(expect.invariants || {}) };
  const text = String(result.text || '');
  const textLower = text.toLowerCase();

  if (expect.intent && result.intent !== expect.intent) {
    errors.push(`intent="${result.intent}" (expected "${expect.intent}")`);
  }
  if (expect.cardId && result.cardId !== expect.cardId) {
    errors.push(`cardId="${result.cardId}" (expected "${expect.cardId}")`);
  }
  if (expect.minOptions && (!Array.isArray(result.options) || result.options.length < expect.minOptions)) {
    errors.push(`options.length=${result.options?.length || 0} (expected >= ${expect.minOptions})`);
  }
  for (const rawInc of expect.mustInclude || []) {
    const inc = resolveConst(rawInc);
    if (!textLower.includes(String(inc).toLowerCase())) {
      errors.push(`missing required text "${inc}"`);
    }
  }
  for (const rawForb of expect.mustNotInclude || []) {
    const forb = resolveConst(rawForb);
    if (textLower.includes(String(forb).toLowerCase())) {
      errors.push(`contained forbidden text "${forb}"`);
    }
  }

  const allUrls = collectAllUrls(result);
  for (const rawUrl of expect.mustIncludeUrls || []) {
    const expectedUrl = resolveConst(rawUrl);
    if (!allUrls.some((u) => u.includes(expectedUrl))) {
      errors.push(`missing expected URL "${expectedUrl}" (found: ${allUrls.slice(0, 4).join(', ') || 'none'})`);
    }
  }

  for (const mediaSpec of expect.mustIncludeMedia || []) {
    const att = result.attachment;
    const expectedUrlPart = resolveConst(mediaSpec.urlIncludes || '');
    const expectedPrimary = resolveConst(mediaSpec.primaryActionUrl || '');
    const localFile = resolveConst(mediaSpec.localFile || '');
    if (!att || !att.url) {
      errors.push(`missing expected media attachment (kind=${mediaSpec.kind})`);
    } else {
      if (mediaSpec.kind && att.kind !== mediaSpec.kind) {
        errors.push(`attachment.kind="${att.kind}" (expected "${mediaSpec.kind}")`);
      }
      if (expectedUrlPart && !String(att.url).includes(expectedUrlPart)) {
        errors.push(`attachment.url="${att.url}" missing "${expectedUrlPart}"`);
      }
      if (expectedPrimary && !String(att.primaryAction?.url || '').includes(expectedPrimary)) {
        errors.push(`attachment.primaryAction.url="${att.primaryAction?.url || ''}" missing "${expectedPrimary}"`);
      }
    }
    if (localFile && !workerOnly && !liveMode) {
      const absAsset = path.join(rootDir, localFile);
      if (!fs.existsSync(absAsset)) {
        errors.push(`local media file missing on disk: ${localFile}`);
      } else if (/\.png$/i.test(localFile)) {
        const dims = parsePngDimensions(absAsset);
        if (!dims || dims.width <= 0 || dims.height <= 0) {
          errors.push(`invalid PNG dimensions for ${localFile}`);
        }
      }
      if (frontendTools?.resolveAtBase) {
        const rLocal = frontendTools.resolveAtBase(localFile, 'http://localhost:8003/apps/assistente/');
        const rPages = frontendTools.resolveAtBase(localFile, 'https://felipe-juan.github.io/hub-arquivos-ifba/apps/assistente/');
        if (!rLocal.endsWith(`/${localFile}`)) errors.push(`root resolution failed at /apps/assistente/: got "${rLocal}"`);
        if (!rPages.endsWith(`/hub-arquivos-ifba/${localFile}`)) errors.push(`Pages resolution failed at /hub-arquivos-ifba/apps/assistente/: got "${rPages}"`);
      }
    }
  }

  // DOM mediaFirst assertion when frontend renderer is available
  if (expect.mediaFirst && frontendTools?.messageHtml) {
    const html = frontendTools.messageHtml({
      id: `golden-${testCase.id}-${turnIndex}`,
      role: 'assistant',
      text: result.text,
      attachment: result.attachment,
      components: result.components,
      sources: result.sources,
      options: result.options
    });
    const figPos = html.indexOf('<figure class="attachment-preview"');
    const barPos = html.indexOf('attachment-action-bar');
    const textPos = html.indexOf('data-assistant-text');
    if (!(figPos > 0 && textPos > figPos)) {
      errors.push('mediaFirst violated: <figure class="attachment-preview"> must render BEFORE body text');
    }
    if (result.attachment?.primaryAction && !(barPos > figPos && textPos > barPos)) {
      errors.push('mediaFirst violated: attachment-action-bar must render AFTER image and BEFORE body text');
    }
  }

  // Global invariants
  if (invariants.noDuplicateDocumentBullets) {
    const docBullets = text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^-\s+\*\*[^*]+\*\*/.test(l));
    const seen = new Set();
    for (const b of docBullets) {
      const titleMatch = b.match(/^-\s+\*\*([^*]+)\*\*/);
      const normKey = (titleMatch ? titleMatch[1] : b).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (seen.has(normKey)) {
        errors.push(`duplicate document/item bullet detected: "${b.slice(0, 80)}"`);
        break;
      }
      seen.add(normKey);
    }
  }

  if (invariants.noHeadingEmojis) {
    const headingLines = text.split('\n').map((l) => l.trim()).filter((l) => /^[\p{Extended_Pictographic}\uFE0F\u200D]+\s+\*\*/u.test(l));
    const nonCallout = headingLines.filter((l) => !l.startsWith('⚠️'));
    if (nonCallout.length) {
      errors.push(`leading UI-chrome emoji in heading: "${nonCallout[0].slice(0, 60)}"`);
    }
  }

  if (frontendTools?.formatMessage) {
    const rendered = frontendTools.formatMessage(text);
    if (invariants.noUnderscoreItalics && /<em>[a-z0-9-]+<\/em>/i.test(rendered) && /[a-z0-9]+_[a-z0-9]+_[a-z0-9]+/i.test(text)) {
      errors.push('broken underscore italics detected in rendered HTML');
    }
    if (invariants.noLiteralAsterisks) {
      const visible = rendered.replace(/<[^>]+>/g, '');
      if (visible.includes('*')) errors.push('rendered HTML leaked literal "*"');
    }
  }

  // Source URL deduplication invariant
  const sourceUrls = (result.sources || []).map((s) => String(s?.url || '').trim().replace(/\/$/, '').toLowerCase()).filter(Boolean);
  if (sourceUrls.length !== new Set(sourceUrls).size) {
    errors.push(`duplicate source URLs: ${sourceUrls.join(', ')}`);
  }

  return errors;
}

async function main() {
  const cases = Array.isArray(SPEC.cases) ? SPEC.cases : [];
  assert.ok(cases.length >= 35, `Expected at least 35 golden scenarios, found ${cases.length}`);

  const engines = [];
  let frontendTools = null;
  let workerHandle = null;

  try {
    if (liveMode) {
      engines.push(createLiveWorkerClient(liveUrl));
    } else {
      if (!workerOnly) {
        const fe = loadFrontendEngine(rootDir);
        frontendTools = fe;
        engines.push(fe);
      }
      if (workerDir && fs.existsSync(path.join(workerDir, 'src', 'index.js'))) {
        workerHandle = await loadLocalWorker(workerDir);
        engines.push(workerHandle);
      } else if (requireWorker || workerOnly) {
        throw new Error(`Worker source not found (checked ${workerDir || 'default sibling hub-assistente-ifba'}). Pass --worker-dir <path>.`);
      }
    }

    const activeCases = liveMode ? cases.filter((c) => c.liveEligible !== false) : cases;
    const categoryStats = new Map();
    const failures = [];
    let totalTurns = 0;

    for (const testCase of activeCases) {
      const cat = testCase.category || 'general';
      if (!categoryStats.has(cat)) categoryStats.set(cat, { total: 0, passed: 0 });
      const stats = categoryStats.get(cat);
      stats.total += 1;

      const nowMs = Date.parse(testCase.mockNowBahia || SPEC.defaults?.mockNowBahia || '2027-03-08T19:00:00-03:00');
      const engineOutputs = new Map();
      let caseFailed = false;

      for (const engine of engines) {
        let activeContext = null;
        const turnResults = [];
        for (let tIdx = 0; tIdx < testCase.turns.length; tIdx += 1) {
          const turn = testCase.turns[tIdx];
          if (engine === engines[0]) totalTurns += 1;
          const res = await engine.runTurn(turn.user, { context: activeContext, nowMs });
          turnResults.push(res);
          activeContext = res.clearsContext ? null : (res.context || null);
          const errs = checkTurn(engine.name, testCase, tIdx, turn, res, frontendTools);
          if (errs.length) {
            caseFailed = true;
            failures.push({
              id: testCase.id,
              turn: tIdx + 1,
              user: turn.user,
              engine: engine.name,
              errors: errs,
              preview: String(res.text || '').replace(/\s+/g, ' ').slice(0, 140)
            });
          }
        }
        engineOutputs.set(engine.name, turnResults);
      }

      // Worker vs. Offline parity check
      if (engineOutputs.has('offline') && engineOutputs.has('worker')) {
        const feTurns = engineOutputs.get('offline');
        const wkTurns = engineOutputs.get('worker');
        for (let tIdx = 0; tIdx < testCase.turns.length; tIdx += 1) {
          const fe = feTurns[tIdx];
          const wk = wkTurns[tIdx];
          const parityErrs = [];
          if (fe.intent !== wk.intent || fe.cardId !== wk.cardId) {
            parityErrs.push(`intent/cardId drift: offline=${fe.intent}/${fe.cardId} vs worker=${wk.intent}/${wk.cardId}`);
          }
          if ((fe.attachment?.kind || '') !== (wk.attachment?.kind || '') || (fe.attachment?.url || '') !== (wk.attachment?.url || '')) {
            parityErrs.push(`attachment drift: offline=${fe.attachment?.url || 'none'} vs worker=${wk.attachment?.url || 'none'}`);
          }
          if (parityErrs.length) {
            caseFailed = true;
            failures.push({
              id: testCase.id,
              turn: tIdx + 1,
              user: testCase.turns[tIdx].user,
              engine: 'parity',
              errors: parityErrs,
              preview: `offline="${fe.text.replace(/\s+/g, ' ').slice(0, 60)}" | worker="${wk.text.replace(/\s+/g, ' ').slice(0, 60)}"`
            });
          }
        }
      }

      if (!caseFailed) stats.passed += 1;
    }

    const modeLabel = liveMode ? `live (${liveUrl})` : engines.map((e) => e.name).join(' + ');
    console.log(`\nAssistente Golden-Prompt Verification [${modeLabel}]`);
    console.log(`Spec: ${path.relative(process.cwd(), specPath) || specPath} (${activeCases.length} scenarios, ${totalTurns} turns)\n`);
    console.log('Category'.padEnd(18) + 'Result');
    console.log('-'.repeat(30));
    let totalPassed = 0;
    for (const [cat, st] of categoryStats.entries()) {
      totalPassed += st.passed;
      const badge = st.passed === st.total ? 'PASS' : 'FAIL';
      console.log(`${cat.padEnd(18)}${st.passed}/${st.total} (${badge})`);
    }
    console.log('-'.repeat(30));
    console.log(`${'TOTAL'.padEnd(18)}${totalPassed}/${activeCases.length}\n`);

    if (failures.length) {
      console.error(`FAILED (${failures.length} assertion failure(s)):`);
      for (const f of failures) {
        console.error(`  [${f.engine}] ${f.id} (turn ${f.turn}: "${f.user}")`);
        for (const e of f.errors) console.error(`    - ${e}`);
        console.error(`    preview: ${f.preview}`);
      }
      process.exit(1);
    }

    console.log(`Golden-Prompt Verification OK (${totalPassed}/${activeCases.length} scenarios, ${totalTurns} turns on ${modeLabel}).`);
  } finally {
    workerHandle?.cleanup?.();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
