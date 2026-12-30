import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    let idx = line.indexOf('=');
    if (idx === -1) idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!key) continue;
    out[key] = value;
    const norm = key.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    out[norm] = value;
  }
  return out;
}

const env = {
  ...readEnvFile(path.join(__dirname, '..', '.env')),
  ...readEnvFile(path.join(__dirname, '.env')),
  ...process.env,
};

const PORT = Number(env.PORT || 4317);
const DATABASE_URL = env.DATABASE_URL;
const QISCUS_BASE_URL = (env.QISCUS_BASE_URL || 'https://omnichannel.qiscus.com').replace(/\/$/, '');
const QISCUS_APP_ID = env.QISCUS_APP_ID;
const QISCUS_SECRET_KEY = env.QISCUS_SECRET_KEY;
const QISCUS_MIN_INTERVAL_MS = Number(env.QISCUS_MIN_INTERVAL_MS || 4000);
const SYNC_INTERVAL_MS = Number(env.SYNC_INTERVAL_MS || 60000);
const SYNC_LIMIT = Math.min(100, Number(env.QISCUS_SYNC_LIMIT || 50));
const SYNC_PAGES = Math.max(1, Number(env.QISCUS_SYNC_PAGES || 2));
const DETAIL_REFRESH_MS = Number(env.DETAIL_REFRESH_MS || 900000);
const ALLOW_UNSIGNED = env.QISCUS_WEBHOOK_ALLOW_UNSIGNED === 'true';

if (!DATABASE_URL) throw new Error('DATABASE_URL missing in qiscus/pipeline/.env');
if (!QISCUS_APP_ID || !QISCUS_SECRET_KEY) throw new Error('Qiscus credentials missing in qiscus/.env');

const pool = new Pool({
  connectionString: DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 15000,
  connectionTimeoutMillis: 15000,
});

const CHANNEL_NAMES = new Map([
  [5464, 'Titik Nol English'],
  [6638, 'Titik Nol English Course - Titik Dua'],
]);
const STAGES = ['untagged', 'baru', 'konsultasi', 'closing'];
const TAG_REFRESH_MS = Number(env.TAG_REFRESH_MS || 1800000);
const TAG_MAP_REFRESH_MS = Number(env.TAG_MAP_REFRESH_MS || 300000);
const AGENT_REFRESH_MS = Number(env.AGENT_REFRESH_MS || 1800000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeTags(value) {
  if (!value) return [];
  let arr = value;
  if (typeof value === 'string') {
    try { arr = JSON.parse(value); } catch { arr = value.split(','); }
  }
  if (!Array.isArray(arr)) return [];
  const names = arr.map((t) => {
    if (typeof t === 'string') return t.trim();
    if (t && typeof t === 'object') return String(t.name || t.tag || t.label || '').trim();
    return '';
  }).filter(Boolean);
  return [...new Set(names)];
}

function mergeTags(...lists) {
  const seen = new Map();
  for (const list of lists) {
    for (const tag of normalizeTags(list)) {
      const key = tag.toLowerCase();
      if (!seen.has(key)) seen.set(key, tag);
    }
  }
  return [...seen.values()];
}

function deriveStage(room) {
  const tags = mergeTags(room.qiscus_tags, room.dashboard_tags, room.tags).map((t) => t.toLowerCase());
  if (tags.includes('closing')) return 'closing';
  if (tags.includes('konsultasi')) return 'konsultasi';
  if (tags.includes('baru')) return 'baru';
  return 'untagged';
}

function deriveCategory(room) {
  const text = [room.notes, room.dashboard_notes, room.last_message, room.last_customer_message].filter(Boolean).join(' ').toUpperCase();
  if (/CLOSING|\bDP\b|SUDAH LUNAS|DAFTAR/.test(text)) return 'Enrollment';
  if (/PLACEMENT|LEVEL|KELAS|PROGRAM|KURSUS|HARGA|BIAYA|JADWAL|IELTS|TOEFL|ENGLISH|GENERAL/.test(text)) return 'Program Inquiry';
  if (/KOMPLAIN|COMPLAINT|REFUND|RESCHEDULE|KENDALA|BATAL|ERROR|SALAH/.test(text)) return 'Support';
  return 'General';
}

function asDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

async function initSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS conversations (
      room_id TEXT PRIMARY KEY,
      channel_id INTEGER,
      channel_name TEXT,
      source TEXT,
      customer_name TEXT,
      user_id TEXT,
      room_type TEXT,
      is_resolved BOOLEAN NOT NULL DEFAULT FALSE,
      is_waiting BOOLEAN NOT NULL DEFAULT FALSE,
      is_agent_replied BOOLEAN NOT NULL DEFAULT FALSE,
      is_handled_by_bot BOOLEAN NOT NULL DEFAULT FALSE,
      notes TEXT,
      notes_updated_at TIMESTAMPTZ,
      tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      qiscus_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      dashboard_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      dashboard_notes TEXT,
      detail_synced_at TIMESTAMPTZ,
      tags_synced_at TIMESTAMPTZ,
      category TEXT NOT NULL DEFAULT 'General',
      stage TEXT,
      manual_stage TEXT,
      last_message TEXT,
      last_message_sender TEXT,
      last_message_sender_type TEXT,
      last_message_at TIMESTAMPTZ,
      last_customer_message TEXT,
      last_customer_message_at TIMESTAMPTZ,
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      qiscus_updated_at TIMESTAMPTZ
    );
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS manual_stage TEXT;
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS qiscus_tags JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS dashboard_tags JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS dashboard_notes TEXT;
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS detail_synced_at TIMESTAMPTZ;
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS tags_synced_at TIMESTAMPTZ;
    ALTER TABLE conversations ALTER COLUMN stage SET DEFAULT 'untagged';
    UPDATE conversations SET qiscus_tags = tags
      WHERE qiscus_tags = '[]'::jsonb AND tags <> '[]'::jsonb AND dashboard_tags = '[]'::jsonb;
    UPDATE conversations SET manual_stage = NULL
      WHERE manual_stage IS NOT NULL AND manual_stage NOT IN ('untagged', 'baru', 'konsultasi', 'closing');
    UPDATE conversations SET stage = COALESCE(manual_stage,
      CASE
        WHEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags) AS t WHERE lower(t) = 'closing') THEN 'closing'
        WHEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags) AS t WHERE lower(t) = 'konsultasi') THEN 'konsultasi'
        WHEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags) AS t WHERE lower(t) = 'baru') THEN 'baru'
        ELSE 'untagged'
      END);
    UPDATE conversations SET stage = 'untagged' WHERE stage IS NULL;
    ALTER TABLE conversations ALTER COLUMN stage SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_conversations_stage ON conversations (stage);
    CREATE INDEX IF NOT EXISTS idx_conversations_category ON conversations (category);
    CREATE INDEX IF NOT EXISTS idx_conversations_last_message_at ON conversations (last_message_at DESC NULLS LAST);
    CREATE INDEX IF NOT EXISTS idx_conversations_tags ON conversations USING GIN (tags);
    CREATE INDEX IF NOT EXISTS idx_conversations_lead_key ON conversations ((COALESCE(NULLIF(user_id, ''), NULLIF(customer_name, ''), room_id)));

    CREATE TABLE IF NOT EXISTS messages (
      id BIGSERIAL PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES conversations(room_id) ON DELETE CASCADE,
      message_key TEXT NOT NULL,
      qiscus_message_id TEXT,
      direction TEXT,
      sender_name TEXT,
      sender_email TEXT,
      message_type TEXT,
      text TEXT,
      payload JSONB,
      created_at TIMESTAMPTZ,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (room_id, message_key)
    );
    CREATE INDEX IF NOT EXISTS idx_messages_room_created ON messages (room_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS webhook_events (
      id BIGSERIAL PRIMARY KEY,
      event_key TEXT UNIQUE NOT NULL,
      event_type TEXT,
      room_id TEXT,
      payload JSONB,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_events_room ON webhook_events (room_id);

    CREATE TABLE IF NOT EXISTS sync_state (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function getConversation(roomId) {
  const r = await pool.query('SELECT * FROM conversations WHERE room_id = $1', [String(roomId)]);
  return r.rows[0] || null;
}

async function upsertConversation(input) {
  const existing = await getConversation(input.room_id);
  const base = existing || {};
  const qiscusTagsChanged = input.qiscus_tags !== undefined
    && JSON.stringify(normalizeTags(input.qiscus_tags)) !== JSON.stringify(normalizeTags(base.qiscus_tags));
  const merged = {
    room_id: String(input.room_id),
    channel_id: input.channel_id ?? base.channel_id ?? null,
    channel_name: input.channel_name ?? base.channel_name ?? (input.channel_id ? CHANNEL_NAMES.get(Number(input.channel_id)) || null : null),
    source: input.source ?? base.source ?? null,
    customer_name: input.customer_name ?? base.customer_name ?? null,
    user_id: input.user_id ?? base.user_id ?? null,
    room_type: input.room_type ?? base.room_type ?? null,
    is_resolved: input.is_resolved ?? base.is_resolved ?? false,
    is_waiting: input.is_waiting ?? base.is_waiting ?? false,
    is_agent_replied: input.is_agent_replied ?? base.is_agent_replied ?? false,
    is_handled_by_bot: input.is_handled_by_bot ?? base.is_handled_by_bot ?? false,
    notes: input.notes !== undefined ? input.notes : (base.notes ?? null),
    notes_updated_at: input.notes_updated_at !== undefined ? input.notes_updated_at : (base.notes_updated_at ?? null),
    qiscus_tags: input.qiscus_tags !== undefined ? normalizeTags(input.qiscus_tags) : normalizeTags(base.qiscus_tags),
    dashboard_tags: input.dashboard_tags !== undefined ? normalizeTags(input.dashboard_tags) : normalizeTags(base.dashboard_tags),
    dashboard_notes: input.dashboard_notes !== undefined ? input.dashboard_notes : (base.dashboard_notes ?? null),
    detail_synced_at: input.detail_synced_at !== undefined ? input.detail_synced_at : (base.detail_synced_at ?? null),
    tags_synced_at: input.tags_synced_at !== undefined ? input.tags_synced_at : (base.tags_synced_at ?? null),
    last_message: input.last_message !== undefined ? input.last_message : (base.last_message ?? null),
    last_message_sender: input.last_message_sender !== undefined ? input.last_message_sender : (base.last_message_sender ?? null),
    last_message_sender_type: input.last_message_sender_type !== undefined ? input.last_message_sender_type : (base.last_message_sender_type ?? null),
    last_message_at: input.last_message_at !== undefined ? input.last_message_at : (base.last_message_at ?? null),
    last_customer_message: input.last_customer_message !== undefined ? input.last_customer_message : (base.last_customer_message ?? null),
    last_customer_message_at: input.last_customer_message_at !== undefined ? input.last_customer_message_at : (base.last_customer_message_at ?? null),
    qiscus_updated_at: input.qiscus_updated_at ?? base.qiscus_updated_at ?? null,
    manual_stage: qiscusTagsChanged ? null : (input.manual_stage !== undefined ? input.manual_stage : (base.manual_stage ?? null)),
  };
  merged.manual_stage = STAGES.includes(merged.manual_stage) ? merged.manual_stage : null;
  merged.tags = mergeTags(merged.qiscus_tags, merged.dashboard_tags);
  merged.stage = merged.manual_stage || deriveStage(merged);
  merged.category = deriveCategory(merged);

  const sql = `
    INSERT INTO conversations (
      room_id, channel_id, channel_name, source, customer_name, user_id, room_type,
      is_resolved, is_waiting, is_agent_replied, is_handled_by_bot,
      notes, notes_updated_at, tags, qiscus_tags, dashboard_tags, dashboard_notes,
      category, stage, manual_stage,
      last_message, last_message_sender, last_message_sender_type, last_message_at,
      last_customer_message, last_customer_message_at, qiscus_updated_at, detail_synced_at, tags_synced_at, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16::jsonb,$17,
      $18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,NOW()
    )
    ON CONFLICT (room_id) DO UPDATE SET
      channel_id = EXCLUDED.channel_id,
      channel_name = EXCLUDED.channel_name,
      source = EXCLUDED.source,
      customer_name = EXCLUDED.customer_name,
      user_id = EXCLUDED.user_id,
      room_type = EXCLUDED.room_type,
      is_resolved = EXCLUDED.is_resolved,
      is_waiting = EXCLUDED.is_waiting,
      is_agent_replied = EXCLUDED.is_agent_replied,
      is_handled_by_bot = EXCLUDED.is_handled_by_bot,
      notes = EXCLUDED.notes,
      notes_updated_at = EXCLUDED.notes_updated_at,
      tags = EXCLUDED.tags,
      qiscus_tags = EXCLUDED.qiscus_tags,
      dashboard_tags = EXCLUDED.dashboard_tags,
      dashboard_notes = EXCLUDED.dashboard_notes,
      category = EXCLUDED.category,
      stage = EXCLUDED.stage,
      manual_stage = EXCLUDED.manual_stage,
      last_message = EXCLUDED.last_message,
      last_message_sender = EXCLUDED.last_message_sender,
      last_message_sender_type = EXCLUDED.last_message_sender_type,
      last_message_at = EXCLUDED.last_message_at,
      last_customer_message = EXCLUDED.last_customer_message,
      last_customer_message_at = EXCLUDED.last_customer_message_at,
      qiscus_updated_at = EXCLUDED.qiscus_updated_at,
      detail_synced_at = EXCLUDED.detail_synced_at,
      tags_synced_at = EXCLUDED.tags_synced_at,
      updated_at = NOW()
    RETURNING *
  `;
  const values = [
    merged.room_id, merged.channel_id, merged.channel_name, merged.source, merged.customer_name, merged.user_id, merged.room_type,
    merged.is_resolved, merged.is_waiting, merged.is_agent_replied, merged.is_handled_by_bot,
    merged.notes, merged.notes_updated_at, JSON.stringify(merged.tags), JSON.stringify(merged.qiscus_tags), JSON.stringify(merged.dashboard_tags), merged.dashboard_notes,
    merged.category, merged.stage, merged.manual_stage,
    merged.last_message, merged.last_message_sender, merged.last_message_sender_type, merged.last_message_at,
    merged.last_customer_message, merged.last_customer_message_at, merged.qiscus_updated_at, merged.detail_synced_at, merged.tags_synced_at,
  ];
  const r = await pool.query(sql, values);
  return r.rows[0];
}

async function saveMessage(msg) {
  const r = await pool.query(`
    INSERT INTO messages (room_id, message_key, qiscus_message_id, direction, sender_name, sender_email, message_type, text, payload, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
    ON CONFLICT (room_id, message_key) DO NOTHING
    RETURNING id
  `, [
    String(msg.room_id), String(msg.message_key), msg.qiscus_message_id || null, msg.direction || null,
    msg.sender_name || null, msg.sender_email || null, msg.message_type || null, msg.text || null,
    JSON.stringify(msg.payload || null), msg.created_at || null,
  ]);
  return r.rowCount > 0;
}

function roomFromApi(rm) {
  return {
    room_id: String(rm.room_id),
    channel_id: rm.channel_id ? Number(rm.channel_id) : null,
    channel_name: rm.channel_id ? (CHANNEL_NAMES.get(Number(rm.channel_id)) || null) : null,
    source: rm.source || null,
    customer_name: rm.name || null,
    user_id: rm.user_id ? String(rm.user_id) : null,
    room_type: rm.room_type || null,
    is_resolved: Boolean(rm.is_resolved),
    is_waiting: Boolean(rm.is_waiting),
    is_agent_replied: Boolean(rm.is_agent_replied),
    is_handled_by_bot: Boolean(rm.is_handled_by_bot),
    last_message: rm.last_comment_text ?? null,
    last_message_sender: rm.last_comment_sender ?? null,
    last_message_sender_type: rm.last_comment_sender_type ?? null,
    last_message_at: asDate(rm.last_comment_timestamp),
    last_customer_message: rm.last_customer_comment_text ?? null,
    last_customer_message_at: asDate(rm.last_customer_timestamp),
    qiscus_updated_at: asDate(rm.last_comment_timestamp || rm.last_customer_timestamp),
  };
}

function roomFromDetail(rm) {
  const base = roomFromApi(rm);
  return {
    ...base,
    notes: rm.notes ?? null,
    notes_updated_at: asDate(rm.notes_updated_at),
    qiscus_tags: normalizeTags(rm.room_log_tags),
    detail_synced_at: new Date().toISOString(),
  };
}

let nextQiscusAt = 0;
async function throttleQiscus() {
  const now = Date.now();
  const wait = Math.max(0, nextQiscusAt - now);
  if (wait > 0) await sleep(wait);
  nextQiscusAt = Date.now() + QISCUS_MIN_INTERVAL_MS;
}

async function qiscusGet(pathname, params = {}, options = {}) {
  const retries = options.retries ?? 3;
  const url = new URL(QISCUS_BASE_URL + pathname);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  for (let attempt = 0; attempt <= retries; attempt++) {
    await throttleQiscus();
    let res;
    try {
      res = await fetch(url, {
        headers: { 'Qiscus-App-Id': QISCUS_APP_ID, 'Qiscus-Secret-Key': QISCUS_SECRET_KEY, Accept: 'application/json' },
        signal: AbortSignal.timeout(25000),
      });
    } catch (err) {
      if (attempt === retries) throw new Error(`Qiscus network error: ${err.message}`);
      await sleep(3000 * (attempt + 1));
      continue;
    }
    if (res.status === 429) {
      if (attempt === retries) throw new Error('Qiscus rate limit (429)');
      const retryAfter = Number(res.headers.get('retry-after'));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 12000 * (attempt + 1);
      await sleep(delay);
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Qiscus ${res.status}: ${text.slice(0, 200)}`);
    }
    return res.json();
  }
  throw new Error('Qiscus request failed');
}

let QISCUS_APP_CODE = env.QISCUS_APP_CODE || '';
const ANALYTICS_BASE = 'https://multichannel-api.qiscus.com';
const FRT_CACHE_MS = 5 * 60 * 1000;
const frtCache = new Map();
const frtPending = new Map();
let analyticsToken = null;

async function loadChannels() {
  try {
    const j = await qiscusGet('/api/v2/channels', {}, { retries: 1 });
    const data = j.data || {};
    const qch = (data.qiscus_channels || []).find((ch) => ch && ch.app_code);
    if (qch) QISCUS_APP_CODE = qch.app_code;
    for (const key of ['wa_channels', 'qiscus_channels', 'fb_channels', 'ig_channels', 'line_channels', 'custom_channels']) {
      for (const ch of data[key] || []) {
        if (ch.id && ch.name) CHANNEL_NAMES.set(Number(ch.id), ch.name);
      }
    }
    for (const ch of data.wa_channels || []) {
      if (ch.id && ch.name) CHANNEL_NAMES.set(Number(ch.id), ch.name);
    }
  } catch (err) {
    console.error('channel load skipped:', err.message);
  }
}

async function getAnalyticsToken() {
  if (analyticsToken && Date.now() - analyticsToken.at < 10 * 60 * 1000) return analyticsToken;
  if (!QISCUS_APP_CODE) await loadChannels();
  if (!QISCUS_APP_CODE) throw new Error('Qiscus app code missing');
  const url = new URL(ANALYTICS_BASE + '/api/v1/analytics');
  url.searchParams.set('app_code', QISCUS_APP_CODE);
  url.searchParams.set('type', 'agent-performance');
  const res = await fetch(url, {
    headers: { 'Qiscus-App-Id': QISCUS_APP_ID, 'Qiscus-Secret-Key': QISCUS_SECRET_KEY, Accept: 'application/json' },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`Qiscus analytics ${res.status}`);
  const j = await res.json();
  const signed = j?.data?.analytics_url;
  if (!signed) throw new Error('Qiscus analytics URL missing');
  const u = new URL(signed);
  analyticsToken = { origin: u.origin, token: u.pathname.split('/').pop(), at: Date.now() };
  return analyticsToken;
}

async function queryAnalyticsCard(auth, dashcardId, cardId, params, singleDate) {
  const qs = new URLSearchParams({ parameters: JSON.stringify(params), single_date: singleDate });
  const url = `${auth.origin}/api/embed/dashboard/${auth.token}/dashcard/${dashcardId}/card/${cardId}?${qs}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Qiscus analytics card ${res.status}`);
  const j = await res.json();
  return j?.data?.rows || [];
}

function jakartaDate(offsetDays = 0) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(now);
}

function formatAnalyticsDay(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function frtRange(query) {
  const fromRaw = /^\d{4}-\d{2}-\d{2}$/.test(String(query.from || '')) ? String(query.from) : '';
  const toRaw = /^\d{4}-\d{2}-\d{2}$/.test(String(query.to || '')) ? String(query.to) : '';
  const today = jakartaDate();
  let dateValue;
  let label;
  if (fromRaw && toRaw) {
    dateValue = `${fromRaw}~${toRaw}`;
    label = `${formatAnalyticsDay(fromRaw)} to ${formatAnalyticsDay(toRaw)}`;
  } else if (fromRaw) {
    dateValue = `${fromRaw}~${today}`;
    label = `${formatAnalyticsDay(fromRaw)} to today`;
  } else if (toRaw) {
    dateValue = `2024-01-01~${toRaw}`;
    label = `Up to ${formatAnalyticsDay(toRaw)}`;
  } else {
    dateValue = 'thismonth';
    label = 'This month';
  }
  return {
    params: { timezone_from_utc: '7', date_filter: dateValue, date: dateValue, division: null },
    label,
    singleDate: today,
  };
}

async function getQiscusFrt(query = {}) {
  const range = frtRange(query);
  const key = range.params.date_filter;
  const cached = frtCache.get(key);
  if (cached && Date.now() - cached.at < FRT_CACHE_MS) return cached.data;
  if (frtPending.has(key)) return frtPending.get(key);
  const promise = (async () => {
    try {
      const auth = await getAnalyticsToken();
      const [frtRows, countRows] = await Promise.all([
        queryAnalyticsCard(auth, 1581, 314, range.params, range.singleDate),
        queryAnalyticsCard(auth, 3373, 165, range.params, range.singleDate),
      ]);
      const counts = new Map(countRows.map((r) => [String(r[0] || '').trim().toLowerCase(), Number(r[2]) || 0]));
      const agents = frtRows.map((r) => {
        const name = String(r[0] || '').trim();
        const seconds = Number(r[2]);
        return {
          name,
          division: r[1] || null,
          seconds: Number.isFinite(seconds) ? Math.round(seconds) : null,
          display: r[3] || null,
          rooms: counts.get(name.toLowerCase()) || 0,
        };
      }).filter((a) => a.name && a.seconds !== null);
      const weighted = agents.filter((a) => a.rooms > 0);
      const weightTotal = weighted.reduce((sum, a) => sum + a.rooms, 0);
      const avgSeconds = weightTotal
        ? Math.round(weighted.reduce((sum, a) => sum + a.seconds * a.rooms, 0) / weightTotal)
        : null;
      const result = { agents, avgSeconds, timeframe: range.label, dateFilter: range.params.date_filter, fetchedAt: new Date().toISOString() };
      frtCache.set(key, { at: Date.now(), data: result });
      return result;
    } catch (err) {
      console.error('Qiscus FRT fetch skipped:', err.message);
      return { agents: [], avgSeconds: null, timeframe: range.label, error: err.message };
    } finally {
      frtPending.delete(key);
    }
  })();
  frtPending.set(key, promise);
  return promise;
}

const AGENT_NAMES = new Map();
let lastAgentLoadAt = 0;
let agentLoadPromise = null;

async function loadAgents() {
  if (agentLoadPromise) return agentLoadPromise;
  agentLoadPromise = (async () => {
    try {
      for (let page = 1; page <= 20; page++) {
        const j = await qiscusGet('/api/v2/admin/agents', { limit: 100, page }, { retries: 1 });
        const agents = j.data?.agents || [];
        for (const a of agents) {
          const name = String(a.name || '').trim();
          if (!name) continue;
          for (const key of [a.email, a.sdk_email]) {
            if (key) AGENT_NAMES.set(String(key).toLowerCase(), name);
          }
        }
        if (!agents.length || page >= (j.meta?.total_page || 1)) break;
      }
      lastAgentLoadAt = Date.now();
    } catch (err) {
      console.error('agent load skipped:', err.message);
    } finally {
      agentLoadPromise = null;
    }
  })();
  return agentLoadPromise;
}

async function setSyncState(key, value) {
  await pool.query(`
    INSERT INTO sync_state (key, value, updated_at) VALUES ($1,$2,NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `, [key, value]);
}

let syncing = false;
let lastSyncResult = null;

async function syncQiscus({ pages = SYNC_PAGES, limit = SYNC_LIMIT, notify = true, includeResolved = true, full = false } = {}) {
  if (syncing) return { skipped: true, reason: 'sync already running' };
  syncing = true;
  const started = Date.now();
  let fetched = 0, upserted = 0;
  try {
    if (CHANNEL_NAMES.size <= 2) await loadChannels();
    const statuses = includeResolved ? ['unresolved', 'resolved'] : ['unresolved'];
    let saved = null;
    if (full) {
      const st = await pool.query(`SELECT value FROM sync_state WHERE key = 'full_sync'`);
      try { saved = st.rows[0]?.value ? JSON.parse(st.rows[0].value) : null; } catch { saved = null; }
    }
    const startStatusIdx = saved ? Math.max(0, statuses.indexOf(saved.status)) : 0;
    for (let si = startStatusIdx; si < statuses.length; si++) {
      const status = statuses[si];
      let cursor = saved && saved.status === status ? saved.cursor || null : null;
      for (let page = 0; page < pages; page++) {
        const params = { limit, status };
        if (cursor) params.cursor_after = cursor;
        const j = await qiscusGet('/api/v2/customer_rooms', params, { retries: full ? 6 : 3 });
        const rooms = j.data?.customer_rooms || [];
        fetched += rooms.length;
        for (const rm of rooms) {
          await upsertConversation(roomFromApi(rm));
          upserted++;
        }
        const nextCursor = j.meta?.cursor_after || null;
        const done = !rooms.length || !nextCursor;
        if (full) {
          if (!done) await setSyncState('full_sync', JSON.stringify({ status, cursor: nextCursor, at: new Date().toISOString() }));
          else if (si < statuses.length - 1) await setSyncState('full_sync', JSON.stringify({ status: statuses[si + 1], cursor: null, at: new Date().toISOString() }));
        }
        if (done) break;
        cursor = nextCursor;
        if (full) {
          await sleep(3000);
          if (page % 5 === 4) broadcast('update');
        }
      }
    }
    if (full) await pool.query(`DELETE FROM sync_state WHERE key = 'full_sync'`);
    await setSyncState('last_sync', new Date().toISOString());
    await setSyncState('last_error', '');
    lastSyncResult = { ok: true, fetched, upserted, ms: Date.now() - started, at: new Date().toISOString() };
    if (notify) broadcast('update');
    return lastSyncResult;
  } catch (err) {
    await setSyncState('last_error', err.message).catch(() => {});
    lastSyncResult = { ok: false, error: err.message, fetched, upserted, ms: Date.now() - started, at: new Date().toISOString() };
    if (notify) broadcast('update');
    throw err;
  } finally {
    syncing = false;
  }
}

// SSE clients
const sseClients = new Set();
function broadcast(event = 'update') {
  const payload = `event: ${event}\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}
setInterval(() => {
  for (const res of sseClients) {
    try { res.write(`: ping ${Date.now()}\n\n`); } catch { sseClients.delete(res); }
  }
}, 25000).unref();

function verifyQiscusSignature(rawBody, signature) {
  if (ALLOW_UNSIGNED) return true;
  if (!signature) return false;
  const expected = crypto.createHmac('sha256', QISCUS_SECRET_KEY).update(rawBody).digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function messageKeyFrom(message, roomId) {
  const candidates = [message?.id_str, message?.id, message?.unique_temp_id, message?.unique_id];
  for (const c of candidates) {
    if (c !== undefined && c !== null && String(c) !== '' && String(c) !== '0') return String(c);
  }
  return crypto.createHash('sha256').update(JSON.stringify({ roomId, t: message?.timestamp || message?.created_at, text: message?.text })).digest('hex');
}

function parseOptions(options) {
  if (!options) return {};
  if (typeof options === 'object') return options;
  try { return JSON.parse(options); } catch { return {}; }
}

function senderDirection(from) {
  const email = String(from?.email || '').toLowerCase();
  if (!email) return 'customer';
  if (email.includes('@qismo.com') || email.includes('_admin@') || email.includes('admin')) return 'agent';
  return 'customer';
}

async function handlePostComment(payload, type) {
  const p = payload.payload || payload;
  const room = p.room || {};
  const msg = p.message || {};
  const from = p.from || {};
  const opts = parseOptions(room.options);
  const channelDetails = opts.channel_details || {};
  const roomId = String(room.id_str || room.id || opts.room_id || '');
  if (!roomId) throw new Error('room id missing in webhook payload');
  const existing = await getConversation(roomId);
  const direction = senderDirection(from);
  const customerEmail = existing?.user_id || room.participants?.[0]?.email || from.email || null;
  const roomRecord = await upsertConversation({
    room_id: roomId,
    channel_id: channelDetails.channel_id || payload.channel?.id || null,
    channel_name: channelDetails.name || payload.channel?.name || null,
    source: opts.source || payload.channel?.source || null,
    customer_name: room.name || existing?.customer_name || from.name || null,
    user_id: customerEmail ? String(customerEmail) : null,
    room_type: room.type || null,
    is_resolved: opts.is_resolved === undefined ? undefined : Boolean(opts.is_resolved),
    is_waiting: opts.is_waiting === undefined ? undefined : Boolean(opts.is_waiting),
    last_message: msg.text ?? null,
    last_message_sender: from.name || from.email || null,
    last_message_sender_type: direction === 'agent' ? 'agent' : 'customer',
    last_message_at: asDate(msg.created_at || msg.timestamp || Date.now()),
    last_customer_message: direction === 'customer' ? (msg.text ?? null) : undefined,
    last_customer_message_at: direction === 'customer' ? asDate(msg.created_at || msg.timestamp || Date.now()) : undefined,
    qiscus_updated_at: asDate(msg.created_at || msg.timestamp || Date.now()),
  });
  const messageKey = messageKeyFrom(msg, roomId);
  const inserted = await saveMessage({
    room_id: roomId,
    message_key: messageKey,
    qiscus_message_id: String(msg.id_str || msg.id || ''),
    direction,
    sender_name: from.name || null,
    sender_email: from.email || null,
    message_type: msg.type || 'text',
    text: msg.text || null,
    payload: msg.payload || null,
    created_at: asDate(msg.created_at || msg.timestamp || Date.now()),
  });
  return { room: roomRecord, message_inserted: inserted };
}

async function handleResolved(payload) {
  const p = payload.payload || payload;
  const service = p.service || {};
  const customer = p.customer || {};
  const channel = p.channel || {};
  const roomId = String(service.room_id || '');
  if (!roomId) throw new Error('room id missing in resolved webhook');
  const existing = await getConversation(roomId);
  const room = await upsertConversation({
    room_id: roomId,
    channel_id: channel.id ?? existing?.channel_id,
    channel_name: channel.name ?? existing?.channel_name,
    source: service.source ?? existing?.source,
    customer_name: customer.name ?? existing?.customer_name,
    user_id: customer.user_id ? String(customer.user_id) : existing?.user_id,
    is_resolved: Boolean(service.is_resolved ?? true),
    is_waiting: false,
    notes: service.notes !== undefined && service.notes !== null ? String(service.notes) : undefined,
    notes_updated_at: service.notes ? new Date().toISOString() : undefined,
  });
  return { room };
}

async function handleNewSession(payload) {
  const p = payload.payload || payload;
  const room = p.room || {};
  const msg = p.message || {};
  const from = p.from || {};
  const log = payload.room_log || {};
  const opts = parseOptions(room.options);
  const channelDetails = opts.channel_details || {};
  const roomId = String(log.room_id || room.id_str || room.id || '');
  if (!roomId) throw new Error('room id missing in new session webhook');
  const roomRecord = await upsertConversation({
    room_id: roomId,
    channel_id: log.channel_id || channelDetails.channel_id || payload.channel?.id || null,
    channel_name: channelDetails.name || payload.channel?.name || null,
    source: log.source || opts.source || payload.channel?.source || null,
    customer_name: log.name || room.name || from.name || null,
    user_id: log.user_id || from.email || null,
    room_type: room.type || null,
    is_resolved: false,
    is_waiting: Boolean(log.is_waiting ?? true),
    is_agent_replied: false,
    last_message: msg.text ?? null,
    last_message_sender: from.name || from.email || null,
    last_message_sender_type: 'customer',
    last_message_at: asDate(msg.created_at || msg.timestamp || Date.now()),
    last_customer_message: msg.text ?? null,
    last_customer_message_at: asDate(msg.created_at || msg.timestamp || Date.now()),
    qiscus_updated_at: asDate(msg.created_at || msg.timestamp || Date.now()),
  });
  const inserted = await saveMessage({
    room_id: roomId,
    message_key: messageKeyFrom(msg, roomId),
    qiscus_message_id: String(msg.id_str || msg.id || ''),
    direction: 'customer',
    sender_name: from.name || null,
    sender_email: from.email || null,
    message_type: msg.type || 'text',
    text: msg.text || null,
    payload: msg.payload || null,
    created_at: asDate(msg.created_at || msg.timestamp || Date.now()),
  });
  return { room: roomRecord, message_inserted: inserted };
}

async function handleTagEvent(payload, eventType) {
  const p = payload.payload || payload;
  const room = p.room || {};
  const roomId = String(room.room_id || room.id || '');
  if (!roomId) throw new Error('room id missing in tag webhook');
  const existing = await getConversation(roomId);
  const qiscusTags = normalizeTags(existing?.qiscus_tags);
  const name = String(p.tag?.name || '').trim();
  const removed = eventType === 'ROOM_TAG_REMOVED' || p.event === 'ROOM_TAG_REMOVED';
  if (name) {
    if (removed) {
      const idx = qiscusTags.findIndex((t) => t.toLowerCase() === name.toLowerCase());
      if (idx >= 0) qiscusTags.splice(idx, 1);
    } else if (!qiscusTags.some((t) => t.toLowerCase() === name.toLowerCase())) {
      qiscusTags.push(name);
    }
  }
  const roomRecord = await upsertConversation({
    room_id: roomId,
    channel_id: room.channel_id ?? existing?.channel_id,
    channel_name: room.channel_name ?? existing?.channel_name,
    source: room.source ?? existing?.source,
    customer_name: p.customer?.name || room.name || existing?.customer_name,
    user_id: p.customer?.user_id ? String(p.customer.user_id) : existing?.user_id,
    is_resolved: room.resolved === undefined ? undefined : Boolean(room.resolved),
    is_waiting: room.is_waiting === undefined ? undefined : Boolean(room.is_waiting),
    qiscus_tags: qiscusTags,
  });
  return { room: roomRecord };
}

async function ingestWebhook(eventType, payload, rawBody) {
  const p = payload.payload || payload;
  const roomId = String(
    p?.room?.room_id || p?.room?.id_str || p?.room?.id ||
    p?.service?.room_id || payload.room_log?.room_id || p?.room_id || ''
  ) || null;
  const dedupeSeed = {
    eventType,
    roomId,
    message: p?.message ? messageKeyFrom(p.message, roomId) : null,
    tag: p?.tag ? { id: p.tag.id, name: p.tag.name, removed: p.tag.removed_at } : null,
    service: p?.service ? { last_comment_id: p.service.last_comment_id, is_resolved: p.service.is_resolved } : null,
    ts: p?.message?.timestamp || payload.timestamp || p?.timestamp || null,
  };
  const eventKey = crypto.createHash('sha256').update(JSON.stringify(dedupeSeed)).digest('hex');
  const ins = await pool.query(`
    INSERT INTO webhook_events (event_key, event_type, room_id, payload)
    VALUES ($1,$2,$3,$4::jsonb)
    ON CONFLICT (event_key) DO NOTHING
    RETURNING id
  `, [eventKey, eventType, roomId, JSON.stringify(payload)]);
  if (ins.rowCount === 0) return { duplicate: true, eventKey };

  let result = {};
  const type = String(eventType || '');
  if (type === 'ROOM_TAG_ADDED' || type === 'ROOM_TAG_REMOVED' || p?.event === 'ROOM_TAG_ADDED' || p?.event === 'ROOM_TAG_REMOVED') {
    result = await handleTagEvent(payload, type);
  } else if (p?.service && p.service.room_id) {
    result = await handleResolved(payload);
  } else if (payload.webhook_type === 'NEW_SESSION_WEBHOOK' || payload.is_new_session || type === 'NEW_SESSION_WEBHOOK') {
    result = await handleNewSession(payload);
  } else if (p?.room && p?.message) {
    result = await handlePostComment(payload, type);
  }
  broadcast('update');
  return { duplicate: false, eventKey, ...result };
}

async function fetchRoomTags(roomId, retries = 0) {
  const j = await qiscusGet(`/api/v2/room_tags/${encodeURIComponent(roomId)}`, {}, { retries });
  return normalizeTags((j.data || []).map((t) => t?.name));
}

async function fetchAndStoreDetail(roomId, options = {}) {
  try {
    const j = await qiscusGet(`/api/v2/customer_rooms/${encodeURIComponent(roomId)}`, {}, { retries: options.retries ?? 0 });
    const rm = j.data?.customer_room;
    if (rm) {
      const detail = roomFromDetail(rm);
      try {
        const tagNames = await fetchRoomTags(roomId, options.retries ?? 0);
        detail.qiscus_tags = mergeTags(detail.qiscus_tags, tagNames);
        detail.tags_synced_at = new Date().toISOString();
      } catch (err) {
        delete detail.qiscus_tags;
        console.error('tag sync skipped:', err.message);
      }
      await upsertConversation(detail);
      if (options.broadcast !== false) broadcast('update');
      return true;
    }
  } catch (err) {
    console.error('detail sync skipped:', err.message);
  }
  return false;
}

let tagsSyncing = false;
async function syncTags({ limit = 3 } = {}) {
  if (tagsSyncing) return { skipped: true, reason: 'tag sync already running' };
  tagsSyncing = true;
  const started = Date.now();
  let attempted = 0;
  let updated = 0;
  try {
    const staleBefore = new Date(Date.now() - TAG_REFRESH_MS).toISOString();
    const rows = await pool.query(
      `SELECT room_id FROM conversations
       WHERE tags_synced_at IS NULL OR tags_synced_at < $1
       ORDER BY tags_synced_at ASC NULLS FIRST, COALESCE(last_message_at, updated_at) DESC
       LIMIT $2`,
      [staleBefore, limit],
    );
    for (const row of rows.rows) {
      attempted++;
      try {
        const tagNames = await fetchRoomTags(row.room_id, 1);
        await upsertConversation({ room_id: row.room_id, qiscus_tags: tagNames, tags_synced_at: new Date().toISOString() });
        updated++;
        if (updated % 10 === 0) broadcast('update');
      } catch (err) {
        console.error('tag sync skipped:', row.room_id, err.message);
      }
    }
    if (updated) broadcast('update');
    return { ok: true, attempted, updated, ms: Date.now() - started };
  } finally {
    tagsSyncing = false;
  }
}

let tagMapSyncing = false;
let lastTagMapAt = 0;
async function syncTagMap() {
  if (tagMapSyncing) return { skipped: true, reason: 'tag map sync already running' };
  tagMapSyncing = true;
  try {
    const tagsRes = await qiscusGet('/api/v2/tags', {}, { retries: 1 });
    const tags = (tagsRes.data || []).filter((t) => t && t.id && t.name && !t.deleted_at);
    const known = new Set(tags.map((t) => String(t.name).toLowerCase()));
    const roomTags = new Map();
    for (const tag of tags) {
      let cursor = null;
      for (let page = 0; page < 5; page++) {
        const params = { limit: 100, 'tag_ids[]': tag.id };
        if (cursor) params.cursor_after = cursor;
        const j = await qiscusGet('/api/v2/customer_rooms', params, { retries: 1 });
        const rooms = j.data?.customer_rooms || [];
        for (const rm of rooms) {
          const rid = String(rm.room_id);
          if (!roomTags.has(rid)) roomTags.set(rid, []);
          roomTags.get(rid).push(String(tag.name));
        }
        cursor = j.meta?.cursor_after || null;
        if (!rooms.length || !cursor) break;
      }
    }
    const rows = await pool.query('SELECT room_id, qiscus_tags FROM conversations');
    let updated = 0;
    for (const row of rows.rows) {
      const prev = normalizeTags(row.qiscus_tags);
      const legacy = prev.filter((t) => !known.has(t.toLowerCase()));
      const next = mergeTags(roomTags.get(row.room_id) || [], legacy);
      if (JSON.stringify(next) !== JSON.stringify(prev)) {
        await upsertConversation({ room_id: row.room_id, qiscus_tags: next, tags_synced_at: new Date().toISOString() });
        updated++;
      }
    }
    lastTagMapAt = Date.now();
    if (updated) broadcast('update');
    return { ok: true, tags: tags.length, updated };
  } finally {
    tagMapSyncing = false;
  }
}

let detailSyncing = false;
async function syncDetails({ limit = 3 } = {}) {
  if (detailSyncing) return { skipped: true, reason: 'detail sync already running' };
  detailSyncing = true;
  const started = Date.now();
  let attempted = 0;
  let updated = 0;
  try {
    const staleBefore = new Date(Date.now() - DETAIL_REFRESH_MS).toISOString();
    const rows = await pool.query(
      `SELECT room_id FROM conversations
       WHERE detail_synced_at IS NULL OR detail_synced_at < $1
       ORDER BY is_resolved ASC, detail_synced_at ASC NULLS FIRST
       LIMIT $2`,
      [staleBefore, limit],
    );
    for (const row of rows.rows) {
      attempted++;
      const ok = await fetchAndStoreDetail(row.room_id, { retries: 1, broadcast: false });
      if (ok) updated++;
    }
    if (updated) broadcast('update');
    return { ok: true, attempted, updated, ms: Date.now() - started };
  } finally {
    detailSyncing = false;
  }
}

async function updateConversationMeta(roomId, input) {
  const existing = await getConversation(roomId);
  if (!existing) return { notFound: true };
  const conversation = await upsertConversation({
    room_id: roomId,
    dashboard_tags: input.dashboard_tags !== undefined ? input.dashboard_tags : undefined,
    dashboard_notes: input.dashboard_notes !== undefined ? input.dashboard_notes : undefined,
  });
  broadcast('update');
  return { conversation };
}

function buildFilters(query) {
  const where = [];
  const params = [];
  const add = (value) => { params.push(value); return `$${params.length}`; };
  if (query.q) {
    const p = add(`%${String(query.q).trim()}%`);
    where.push(`(room_id ILIKE ${p} OR COALESCE(customer_name,'') ILIKE ${p} OR COALESCE(user_id,'') ILIKE ${p} OR COALESCE(last_message,'') ILIKE ${p} OR COALESCE(notes,'') ILIKE ${p} OR tags::text ILIKE ${p})`);
  }
  if (query.category) where.push(`category = ${add(String(query.category))}`);
  if (query.channel) where.push(`COALESCE(channel_name, CASE WHEN source = 'wa' THEN 'WhatsApp' ELSE 'Unknown channel' END) = ${add(String(query.channel))}`);
  if (query.stage && STAGES.includes(String(query.stage))) where.push(`stage = ${add(String(query.stage))}`);
  const addTag = (value) => {
    const p = add(String(value));
    where.push(`EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags) AS t WHERE lower(t) = lower(${p}))`);
  };
  for (const key of ['lead_type', 'leads', 'branch', 'other_tag', 'tag']) {
    if (query[key]) addTag(query[key]);
  }
  const jakartaDayStart = (value) => {
    const v = String(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T00:00:00+07:00`).toISOString();
    return asDate(v);
  };
  if (query.from) {
    const from = jakartaDayStart(query.from);
    if (from) where.push(`COALESCE(last_message_at, updated_at) >= ${add(from)}`);
  }
  if (query.to) {
    const toRaw = String(query.to);
    let to;
    if (/^\d{4}-\d{2}-\d{2}$/.test(toRaw)) {
      const next = new Date(`${toRaw}T00:00:00+07:00`);
      next.setUTCDate(next.getUTCDate() + 1);
      to = next.toISOString();
    } else {
      to = asDate(toRaw);
    }
    if (to) where.push(`COALESCE(last_message_at, updated_at) < ${add(to)}`);
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

async function listConversations(query) {
  const f = buildFilters(query);
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const totalRes = await pool.query(`SELECT COUNT(*)::int AS n FROM conversations ${f.sql}`, f.params);
  const total = totalRes.rows[0]?.n || 0;
  const offset = (page - 1) * limit;
  const rows = await pool.query(
    `SELECT * FROM conversations ${f.sql} ORDER BY COALESCE(last_message_at, updated_at) DESC, room_id DESC LIMIT $${f.params.length + 1} OFFSET $${f.params.length + 2}`,
    [...f.params, limit, offset],
  );
  return { items: rows.rows, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}

function cleanAgentName(raw) {
  const s = String(raw || '');
  const idx = s.indexOf('_');
  const stripped = idx > 0 && idx < 16 && s.slice(idx + 1).includes('@') ? s.slice(idx + 1) : s;
  return AGENT_NAMES.get(s.toLowerCase()) || AGENT_NAMES.get(stripped.toLowerCase()) || stripped;
}

async function getOverview(query = {}) {
  if (!AGENT_NAMES.size) await loadAgents();
  const frtPromise = getQiscusFrt(query);
  const f = buildFilters(query);
  if (query.agent) {
    const p = `$${f.params.length + 1}`;
    const agentName = String(query.agent).trim();
    const ids = [...AGENT_NAMES.entries()].filter(([, name]) => name === agentName).map(([key]) => key);
    if (ids.length) {
      f.params.push(ids);
      const cond = `last_message_sender_type IN ('agent', 'admin') AND (lower(last_message_sender) = ANY(${p}) OR regexp_replace(lower(COALESCE(last_message_sender, '')), '^[^_]{1,15}_', '') = ANY(${p}))`;
      f.sql = f.sql ? `${f.sql} AND ${cond}` : `WHERE ${cond}`;
    } else {
      f.params.push(agentName);
      const cond = `last_message_sender_type IN ('agent', 'admin') AND regexp_replace(COALESCE(last_message_sender, ''), '^[^_]{1,15}_', '') = ${p}`;
      f.sql = f.sql ? `${f.sql} AND ${cond}` : `WHERE ${cond}`;
    }
  }
  const where = (extra) => (f.sql ? `${f.sql} AND ${extra}` : `WHERE ${extra}`);
  const convRes = await pool.query(`
    SELECT COUNT(*)::int AS total_rooms,
      COUNT(DISTINCT COALESCE(NULLIF(user_id, ''), NULLIF(customer_name, ''), room_id))::int AS total_leads,
      COUNT(*) FILTER (WHERE is_resolved)::int AS resolved,
      COUNT(*) FILTER (WHERE is_waiting)::int AS waiting
    FROM conversations ${f.sql}
  `, f.params);
  const stageRes = await pool.query(`SELECT stage, COUNT(*)::int AS n FROM conversations ${f.sql} GROUP BY stage`, f.params);
  const stages = Object.fromEntries(STAGES.map((s) => [s, 0]));
  for (const row of stageRes.rows) if (STAGES.includes(row.stage)) stages[row.stage] = row.n;

  const agentWhere = `last_message_sender_type IN ('agent', 'admin')
      AND last_message_sender IS NOT NULL AND last_message_sender <> ''
      AND last_message_sender NOT ILIKE '%@qismo.com'`;
  const agentRes = await pool.query(`
    SELECT last_message_sender AS agent,
      COUNT(*)::int AS handled,
      COUNT(*) FILTER (WHERE is_resolved)::int AS resolved,
      COUNT(*) FILTER (WHERE is_waiting)::int AS waiting,
      COUNT(*) FILTER (WHERE stage = 'closing')::int AS closing,
      COUNT(*) FILTER (WHERE stage = 'konsultasi')::int AS konsultasi,
      COUNT(*) FILTER (WHERE stage = 'baru')::int AS baru,
      COUNT(*) FILTER (WHERE stage = 'untagged')::int AS untagged,
      MAX(COALESCE(last_message_at, updated_at)) AS last_activity,
      COUNT(*) FILTER (WHERE last_customer_message_at IS NOT NULL AND last_message_at >= last_customer_message_at)::int AS lag_samples,
      ROUND(AVG(EXTRACT(EPOCH FROM (last_message_at - last_customer_message_at))) FILTER (WHERE last_customer_message_at IS NOT NULL AND last_message_at >= last_customer_message_at))::int AS avg_lag_sec
    FROM conversations
    ${where(agentWhere)}
    GROUP BY last_message_sender
    ORDER BY handled DESC
    LIMIT 30
  `, f.params);
  const agents = agentRes.rows.map((row) => ({ ...row, name: cleanAgentName(row.agent) }));

  const lagRes = await pool.query(`
    SELECT ROUND(AVG(EXTRACT(EPOCH FROM (last_message_at - last_customer_message_at))) FILTER (WHERE last_customer_message_at IS NOT NULL AND last_message_at >= last_customer_message_at))::int AS avg_lag_sec,
      COUNT(*) FILTER (WHERE last_customer_message_at IS NOT NULL AND last_message_at >= last_customer_message_at)::int AS samples
    FROM conversations
    ${where(agentWhere)}
  `, f.params);
  const channelRes = await pool.query(`
    SELECT COALESCE(channel_name, CASE WHEN source = 'wa' THEN 'WhatsApp' ELSE 'Unknown channel' END) AS channel, COUNT(*)::int AS n
    FROM conversations ${f.sql} GROUP BY 1 ORDER BY n DESC LIMIT 6
  `, f.params);
  const syncRes = await pool.query(`SELECT key, value FROM sync_state WHERE key IN ('last_sync', 'last_error')`);
  const sync = Object.fromEntries(syncRes.rows.map((r) => [r.key, r]));
  const handledTotal = agents.reduce((sum, a) => sum + a.handled, 0);
  const frt = await frtPromise;

  return {
    summary: {
      ...convRes.rows[0],
      handledTotal,
      avgLagSec: lagRes.rows[0]?.avg_lag_sec ?? null,
      lagSamples: lagRes.rows[0]?.samples ?? 0,
    },
    stages,
    agents,
    channels: channelRes.rows,
    frt,
    lastSync: sync.last_sync?.value || null,
    lastError: sync.last_error?.value || '',
  };
}

async function listLeads(query) {
  const f = buildFilters(query);
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const leadKey = `COALESCE(NULLIF(user_id, ''), NULLIF(customer_name, ''), room_id)`;
  const totalRes = await pool.query(`SELECT COUNT(DISTINCT ${leadKey})::int AS n FROM conversations ${f.sql}`, f.params);
  const total = totalRes.rows[0]?.n || 0;
  const offset = (page - 1) * limit;
  const rows = await pool.query(`
    SELECT
      ${leadKey} AS lead_key,
      COUNT(*)::int AS room_count,
      MAX(COALESCE(last_message_at, updated_at)) AS last_activity,
      (ARRAY_AGG(customer_name ORDER BY COALESCE(last_message_at, updated_at) DESC NULLS LAST, room_id DESC))[1] AS customer_name,
      (ARRAY_AGG(user_id ORDER BY COALESCE(last_message_at, updated_at) DESC NULLS LAST, room_id DESC))[1] AS user_id,
      (ARRAY_AGG(room_id ORDER BY COALESCE(last_message_at, updated_at) DESC NULLS LAST, room_id DESC))[1] AS room_id,
      (ARRAY_AGG(COALESCE(channel_name, CASE WHEN source = 'wa' THEN 'WhatsApp' ELSE 'Unknown channel' END) ORDER BY COALESCE(last_message_at, updated_at) DESC NULLS LAST, room_id DESC))[1] AS channel,
      (ARRAY_AGG(category ORDER BY COALESCE(last_message_at, updated_at) DESC NULLS LAST, room_id DESC))[1] AS category,
      jsonb_agg(tags) AS tag_lists,
      CASE MAX(CASE stage WHEN 'closing' THEN 3 WHEN 'konsultasi' THEN 2 WHEN 'baru' THEN 1 ELSE 0 END)
        WHEN 3 THEN 'closing' WHEN 2 THEN 'konsultasi' WHEN 1 THEN 'baru' ELSE 'untagged' END AS stage
    FROM conversations ${f.sql}
    GROUP BY ${leadKey}
    ORDER BY last_activity DESC NULLS LAST, lead_key DESC
    LIMIT $${f.params.length + 1} OFFSET $${f.params.length + 2}
  `, [...f.params, limit, offset]);
  const items = rows.rows.map((row) => {
    const { tag_lists: tagLists, ...rest } = row;
    return { ...rest, tags: mergeTags(...(tagLists || []).map((list) => (Array.isArray(list) ? list : []))) };
  });
  return { items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}

async function getCalendar(query) {
  const month = /^\d{4}-\d{2}$/.test(String(query.month || '')) ? String(query.month) : new Date().toISOString().slice(0, 7);
  const [year, monthIndex] = month.split('-').map(Number);
  const jakartaOffsetMs = 7 * 60 * 60 * 1000;
  const start = new Date(Date.UTC(year, monthIndex - 1, 1) - jakartaOffsetMs).toISOString();
  const end = new Date(Date.UTC(year, monthIndex, 1) - jakartaOffsetMs).toISOString();
  const f = buildFilters({ ...query, from: undefined, to: undefined });
  const params = [...f.params, start, end];
  const dateSql = `COALESCE(last_message_at, updated_at) >= $${f.params.length + 1} AND COALESCE(last_message_at, updated_at) < $${f.params.length + 2}`;
  const whereSql = f.sql ? `${f.sql} AND ${dateSql}` : `WHERE ${dateSql}`;
  const dayExpr = `to_char(COALESCE(last_message_at, updated_at) AT TIME ZONE 'Asia/Jakarta','YYYY-MM-DD')`;
  const countRows = await pool.query(
    `SELECT ${dayExpr} AS day, stage, COUNT(*)::int AS n FROM conversations ${whereSql} GROUP BY 1,2`,
    params,
  );
  const itemRows = await pool.query(`
    WITH filtered AS (
      SELECT * FROM conversations ${whereSql}
    ), ranked AS (
      SELECT *, ${dayExpr} AS day,
        ROW_NUMBER() OVER (PARTITION BY ${dayExpr} ORDER BY COALESCE(last_message_at, updated_at) DESC, room_id DESC) AS rn
      FROM filtered
    )
    SELECT * FROM ranked WHERE rn <= 2
  `, params);
  const days = {};
  let total = 0;
  const emptyDay = () => ({ total: 0, counts: Object.fromEntries(STAGES.map((s) => [s, 0])), items: [] });
  for (const row of countRows.rows) {
    if (!days[row.day]) days[row.day] = emptyDay();
    if (STAGES.includes(row.stage)) days[row.day].counts[row.stage] = row.n;
    days[row.day].total += row.n;
    total += row.n;
  }
  for (const row of itemRows.rows) {
    if (!days[row.day]) days[row.day] = emptyDay();
    const { day, rn, ...item } = row;
    days[row.day].items.push(item);
  }
  return { month, days, total, stages: STAGES };
}

async function moveStage(roomId, stage) {
  if (!STAGES.includes(stage)) return { error: 'invalid stage' };
  const r = await pool.query(
    'UPDATE conversations SET manual_stage = $2, stage = $2, updated_at = NOW() WHERE room_id = $1 RETURNING *',
    [String(roomId), stage],
  );
  if (!r.rowCount) return { notFound: true };
  broadcast('update');
  return { conversation: r.rows[0] };
}

async function getDashboard(query) {
  const f = buildFilters(query);
  const countRows = await pool.query(`SELECT stage, COUNT(*)::int AS n FROM conversations ${f.sql} GROUP BY stage`, f.params);
  const stageCounts = Object.fromEntries(STAGES.map((s) => [s, 0]));
  for (const row of countRows.rows) {
    if (STAGES.includes(row.stage)) stageCounts[row.stage] = row.n;
  }
  const untaggedCount = stageCounts.untagged;
  const flagRes = await pool.query(`SELECT COUNT(*) FILTER (WHERE is_resolved)::int AS resolved, COUNT(*) FILTER (WHERE is_waiting)::int AS waiting FROM conversations ${f.sql}`, f.params);

  const cardsRes = await pool.query(`
    WITH filtered AS (
      SELECT * FROM conversations ${f.sql}
    ), ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY stage ORDER BY COALESCE(last_message_at, updated_at) DESC, room_id DESC) AS rn
      FROM filtered
    )
    SELECT * FROM ranked WHERE rn <= 50
  `, f.params);
  const cards = Object.fromEntries(STAGES.map((s) => [s, []]));
  for (const row of cardsRes.rows) {
    if (cards[row.stage]) cards[row.stage].push(row);
  }

  const recentRes = await pool.query(`
    SELECT * FROM conversations ${f.sql}
    ORDER BY COALESCE(last_message_at, updated_at) DESC, room_id DESC
    LIMIT 60
  `, f.params);

  const categoryRes = await pool.query(`SELECT category, COUNT(*)::int AS n FROM conversations GROUP BY category ORDER BY n DESC`);
  const channelRes = await pool.query(`SELECT COALESCE(channel_name, CASE WHEN source = 'wa' THEN 'WhatsApp' ELSE 'Unknown channel' END) AS channel, COUNT(*)::int AS n FROM conversations GROUP BY 1 ORDER BY n DESC`);
  const tagRes = await pool.query(`
    SELECT tag, COUNT(*)::int AS n
    FROM conversations, jsonb_array_elements_text(tags) AS tag
    GROUP BY tag ORDER BY n DESC LIMIT 100
  `);
  const syncRes = await pool.query(`SELECT key, value, updated_at FROM sync_state WHERE key IN ('last_sync','last_error')`);
  const sync = Object.fromEntries(syncRes.rows.map((r) => [r.key, r]));
  const totalRes = await pool.query('SELECT COUNT(*)::int AS n FROM conversations');

  return {
    stageCounts,
    cards,
    recent: recentRes.rows,
    categories: categoryRes.rows,
    channels: channelRes.rows,
    tags: tagRes.rows,
    total: totalRes.rows[0]?.n || 0,
    resolvedCount: flagRes.rows[0]?.resolved || 0,
    waitingCount: flagRes.rows[0]?.waiting || 0,
    filteredTotal: Object.values(stageCounts).reduce((a, b) => a + b, 0),
    untaggedCount,
    lastSync: sync.last_sync?.value || null,
    lastError: sync.last_error?.value || '',
    syncing,
    lastSyncResult,
    stages: STAGES,
  };
}

async function getConversationDetail(roomId, { refresh = true } = {}) {
  let conv = await getConversation(roomId);
  if (!conv) {
    await fetchAndStoreDetail(roomId, { retries: 0, broadcast: false });
    conv = await getConversation(roomId);
  } else if (refresh) {
    const syncedAt = conv.detail_synced_at ? new Date(conv.detail_synced_at).getTime() : 0;
    if (Date.now() - syncedAt > 30000) {
      fetchAndStoreDetail(roomId, { retries: 1, broadcast: true }).catch(() => {});
    }
  }
  if (!conv) return null;
  const msgs = await pool.query('SELECT * FROM messages WHERE room_id = $1 ORDER BY COALESCE(created_at, received_at) DESC, id DESC LIMIT 30', [String(roomId)]);
  return { conversation: conv, messages: msgs.rows.reverse() };
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(data);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('payload too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
    if (url.pathname === '/api/health') {
      const r = await pool.query('SELECT NOW() AS now');
      return sendJson(res, 200, { ok: true, db: r.rows[0].now, qiscus: Boolean(QISCUS_APP_ID && QISCUS_SECRET_KEY), lastSync: lastSyncResult });
    }
    if (url.pathname === '/api/dashboard' && req.method === 'GET') {
      const data = await getDashboard(Object.fromEntries(url.searchParams.entries()));
      return sendJson(res, 200, data);
    }
    if (url.pathname === '/api/conversations' && req.method === 'GET') {
      const data = await listConversations(Object.fromEntries(url.searchParams.entries()));
      return sendJson(res, 200, data);
    }
    if (url.pathname === '/api/leads' && req.method === 'GET') {
      const data = await listLeads(Object.fromEntries(url.searchParams.entries()));
      return sendJson(res, 200, data);
    }
    if (url.pathname === '/api/overview' && req.method === 'GET') {
      const data = await getOverview(Object.fromEntries(url.searchParams.entries()));
      return sendJson(res, 200, data);
    }
    if (url.pathname === '/api/calendar' && req.method === 'GET') {
      const data = await getCalendar(Object.fromEntries(url.searchParams.entries()));
      return sendJson(res, 200, data);
    }
    const stageMatch = url.pathname.match(/^\/api\/conversations\/([^/]+)\/stage$/);
    if (stageMatch && req.method === 'PATCH') {
      const roomId = decodeURIComponent(stageMatch[1]);
      if (!/^[0-9A-Za-z_-]+$/.test(roomId)) return sendJson(res, 400, { error: 'invalid room id' });
      let body;
      try { body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8')); } catch { return sendJson(res, 400, { error: 'invalid json' }); }
      const result = await moveStage(roomId, String(body?.stage || ''));
      if (result.error) return sendJson(res, 400, { error: result.error });
      if (result.notFound) return sendJson(res, 404, { error: 'conversation not found' });
      return sendJson(res, 200, { ok: true, conversation: result.conversation });
    }
    const metaMatch = url.pathname.match(/^\/api\/conversations\/([^/]+)\/meta$/);
    if (metaMatch && req.method === 'PATCH') {
      const roomId = decodeURIComponent(metaMatch[1]);
      if (!/^[0-9A-Za-z_-]+$/.test(roomId)) return sendJson(res, 400, { error: 'invalid room id' });
      let body;
      try { body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8')); } catch { return sendJson(res, 400, { error: 'invalid json' }); }
      const patch = {};
      if (body?.dashboard_tags !== undefined) {
        if (!Array.isArray(body.dashboard_tags)) return sendJson(res, 400, { error: 'dashboard_tags must be an array' });
        const tags = body.dashboard_tags
          .map((t) => String(t ?? '').trim().slice(0, 50))
          .filter(Boolean);
        patch.dashboard_tags = [...new Set(tags)].slice(0, 30);
      }
      if (body?.dashboard_notes !== undefined) {
        if (typeof body.dashboard_notes !== 'string') return sendJson(res, 400, { error: 'dashboard_notes must be a string' });
        patch.dashboard_notes = body.dashboard_notes.trim().slice(0, 5000) || null;
      }
      if (!Object.keys(patch).length) return sendJson(res, 400, { error: 'nothing to update' });
      const result = await updateConversationMeta(roomId, patch);
      if (result.notFound) return sendJson(res, 404, { error: 'conversation not found' });
      return sendJson(res, 200, { ok: true, conversation: result.conversation });
    }
    if (url.pathname === '/api/sync/details' && req.method === 'POST') {
      if (detailSyncing) return sendJson(res, 200, { ok: true, skipped: true, reason: 'detail sync already running' });
      const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit'), 10) || 5));
      syncDetails({ limit }).catch((err) => console.error('detail sync failed:', err.message));
      return sendJson(res, 202, { ok: true, started: true, limit });
    }
    if (url.pathname === '/api/sync/tags' && req.method === 'POST') {
      if (tagsSyncing) return sendJson(res, 200, { ok: true, skipped: true, reason: 'tag sync already running' });
      const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit'), 10) || 5));
      syncTags({ limit }).catch((err) => console.error('tag sync failed:', err.message));
      return sendJson(res, 202, { ok: true, started: true, limit });
    }
    if (url.pathname === '/api/sync/tag-map' && req.method === 'POST') {
      if (tagMapSyncing) return sendJson(res, 200, { ok: true, skipped: true, reason: 'tag map sync already running' });
      syncTagMap().catch((err) => console.error('tag map sync failed:', err.message));
      return sendJson(res, 202, { ok: true, started: true });
    }
    if (url.pathname.startsWith('/api/conversations/') && req.method === 'GET') {
      const roomId = decodeURIComponent(url.pathname.split('/').pop());
      if (!/^[0-9A-Za-z_-]+$/.test(roomId)) return sendJson(res, 400, { error: 'invalid room id' });
      const detail = await getConversationDetail(roomId, { refresh: url.searchParams.get('cached') !== '1' });
      if (!detail) return sendJson(res, 404, { error: 'conversation not found' });
      return sendJson(res, 200, detail);
    }
    if (url.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(`: connected ${new Date().toISOString()}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (url.pathname === '/api/sync' && req.method === 'POST') {
      if (syncing) return sendJson(res, 200, { ok: true, skipped: true, reason: 'sync already running' });
      const full = url.searchParams.get('full') === '1';
      const run = full
        ? syncQiscus({ pages: 1000, limit: 100, includeResolved: true, full: true })
        : syncQiscus({ pages: Math.min(SYNC_PAGES, 2) });
      run.catch((err) => console.error('manual sync failed:', err.message));
      if (!full) syncTagMap().catch((err) => console.error('tag map sync failed:', err.message));
      return sendJson(res, 202, { ok: true, started: true, full });
    }
    if (url.pathname === '/api/qiscus/webhook' && req.method === 'POST') {
      const raw = await readBody(req);
      const signature = req.headers['qiscus-signature-key'];
      if (!verifyQiscusSignature(raw, signature)) return sendJson(res, 401, { error: 'invalid signature' });
      let payload;
      try { payload = JSON.parse(raw.toString('utf8')); } catch { return sendJson(res, 400, { error: 'invalid json' }); }
      const eventType = payload.event || payload.webhook_type || payload.type || 'unknown';
      try {
        const result = await ingestWebhook(eventType, payload, raw);
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        console.error('webhook ingest error:', err.message);
        return sendJson(res, 500, { error: err.message });
      }
    }
    if (url.pathname === '/api/qiscus/webhook' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, message: 'Qiscus webhook endpoint. POST signed payloads here.' });
    }

    // Static files
    let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
    if (filePath.includes('..')) return sendJson(res, 400, { error: 'bad path' });
    const full = path.join(__dirname, 'public', filePath);
    if (!full.startsWith(path.join(__dirname, 'public'))) return sendJson(res, 400, { error: 'bad path' });
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const ext = path.extname(full);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(full).pipe(res);
    }
    return sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    console.error('request error:', err);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    else res.end();
  }
});

let pollCount = 0;
async function pollLoop() {
  const includeResolved = pollCount % 5 === 0;
  pollCount++;
  try {
    const res = await syncQiscus({ includeResolved });
    if (res && res.skipped) {
      setTimeout(pollLoop, 15000).unref();
      return;
    }
  } catch (err) {
    console.error('poll sync failed:', err.message);
  }
  try {
    await syncDetails({ limit: 1 });
  } catch (err) {
    console.error('detail poll failed:', err.message);
  }
  try {
    await syncTags({ limit: 2 });
  } catch (err) {
    console.error('tag poll failed:', err.message);
  }
  if (Date.now() - lastTagMapAt > TAG_MAP_REFRESH_MS && !tagMapSyncing) {
    syncTagMap().catch((err) => console.error('tag map poll failed:', err.message));
  }
  if (Date.now() - lastAgentLoadAt > AGENT_REFRESH_MS && !agentLoadPromise) {
    loadAgents().catch((err) => console.error('agent poll failed:', err.message));
  }
  const failed = lastSyncResult && lastSyncResult.ok === false;
  const delay = failed ? Math.min(SYNC_INTERVAL_MS * 3, 600000) : SYNC_INTERVAL_MS;
  setTimeout(pollLoop, delay).unref();
}

async function start() {
  await initSchema();
  loadAgents().catch((err) => console.error('agent load failed:', err.message));
  server.listen(PORT, () => {
    console.log(`Qiscus pipeline dashboard listening on http://localhost:${PORT}`);
  });
  const fsRow = await pool.query(`SELECT value FROM sync_state WHERE key = 'full_sync'`);
  if (fsRow.rows[0]?.value) {
    console.log('resuming full Qiscus backfill');
    syncQiscus({ pages: 1000, limit: 100, includeResolved: true, full: true }).catch((err) => console.error('resume full sync failed:', err.message));
    setTimeout(pollLoop, 15000);
  } else {
    pollLoop();
  }
}

start().catch((err) => {
  console.error('startup failed:', err);
  process.exit(1);
});
