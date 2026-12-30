import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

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
    out[key.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')] = value;
  }
  return out;
}

const env = {
  ...readEnvFile(path.join(ROOT, '..', '.env')),
  ...readEnvFile(path.join(ROOT, '.env')),
  ...process.env,
};
const BASE = `http://localhost:${env.PORT || 4317}`;
const SECRET = env.QISCUS_SECRET_KEY;
if (!SECRET) throw new Error('Qiscus secret key missing');
if (!env.DATABASE_URL) throw new Error('DATABASE_URL missing');

const ROOM_ID = '999000111';
const sign = (raw) => crypto.createHmac('sha256', SECRET).update(raw).digest('base64');

function payload(tempId, text, ts) {
  return JSON.stringify({
    event: 'post_comment_mobile',
    payload: {
      room: { id: ROOM_ID, name: 'Webhook Test', type: 'group', options: JSON.stringify({ source: 'wa', channel_details: { channel_id: 5464, name: 'Titik Nol English' } }) },
      from: { email: 'webhook-test-customer@example.com', name: 'Webhook Test' },
      message: { id: 0, unique_temp_id: tempId, text, type: 'text', timestamp: ts, created_at: ts },
    },
  });
}

async function post(raw, signature) {
  const headers = { 'Content-Type': 'application/json' };
  if (signature !== undefined) headers['qiscus-signature-key'] = signature;
  const res = await fetch(`${BASE}/api/qiscus/webhook`, { method: 'POST', headers, body: raw });
  return { status: res.status, body: await res.json() };
}

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  console.log('PASS:', msg);
}

const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
try {
  await pool.query('DELETE FROM webhook_events WHERE room_id = $1', [ROOM_ID]);
  await pool.query('DELETE FROM conversations WHERE room_id = $1', [ROOM_ID]);

  const p1 = payload('test-temp-1', 'Halo, tanya harga program IELTS', '2026-12-29T06:00:00Z');
  const bad = await post(p1, 'not-a-valid-signature');
  assert(bad.status === 401, 'unsigned/invalid signature rejected with 401');

  const first = await post(p1, sign(p1));
  assert(first.status === 200 && first.body.ok && first.body.duplicate === false, 'signed webhook accepted');
  assert(first.body.message_inserted === true, 'first message inserted');

  const dup = await post(p1, sign(p1));
  assert(dup.status === 200 && dup.body.duplicate === true, 'same webhook payload deduplicated');

  const p2 = payload('test-temp-2', 'Baik, saya mau daftar dan bayar DP', '2026-12-29T06:01:00Z');
  const second = await post(p2, sign(p2));
  assert(second.status === 200 && second.body.duplicate === false && second.body.message_inserted === true, 'second message inserted');

  const conv = await pool.query('SELECT * FROM conversations WHERE room_id = $1', [ROOM_ID]);
  assert(conv.rowCount === 1, 'exactly one conversation row for room');
  const msgs = await pool.query('SELECT * FROM messages WHERE room_id = $1', [ROOM_ID]);
  assert(msgs.rowCount === 2, 'exactly two messages stored');
  assert(conv.rows[0].category === 'Enrollment', 'Enrollment category derived from message keywords');

  const resolved = JSON.stringify({
    event: 'mark_as_resolved',
    payload: {
      service: { room_id: ROOM_ID, is_resolved: true, notes: 'CLOSING ONLINE JANUARI', source: 'wa' },
      customer: { name: 'Webhook Test', user_id: 'webhook-test-customer@example.com' },
      channel: { id: 5464, name: 'Titik Nol English' },
    },
  });
  const res = await post(resolved, sign(resolved));
  assert(res.status === 200 && res.body.duplicate === false, 'resolved webhook accepted');
  const conv2 = await pool.query('SELECT * FROM conversations WHERE room_id = $1', [ROOM_ID]);
  assert(conv2.rows[0].is_resolved === true && conv2.rows[0].stage === 'untagged', 'resolved webhook leaves untagged room in untagged stage');

  const detail = await (await fetch(`${BASE}/api/conversations/${ROOM_ID}`)).json();
  assert(detail.conversation.room_id === ROOM_ID && detail.messages.length === 2, 'detail API returns conversation and messages');

  const dash = await (await fetch(`${BASE}/api/dashboard?q=${ROOM_ID}`)).json();
  assert(dash.total >= 1 && dash.cards.untagged.some((c) => c.room_id === ROOM_ID) && dash.untaggedCount >= 1, 'untagged webhook room lands in untagged column');

  const move = await fetch(`${BASE}/api/conversations/${ROOM_ID}/stage`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: 'konsultasi' }),
  });
  const moveBody = await move.json();
  assert(move.status === 200 && moveBody.conversation?.stage === 'konsultasi' && moveBody.conversation?.manual_stage === 'konsultasi', 'manual stage move persists');

  const badMove = await fetch(`${BASE}/api/conversations/${ROOM_ID}/stage`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: 'bogus' }),
  });
  assert(badMove.status === 400, 'invalid stage move rejected');

  const p3 = payload('test-temp-3', 'Follow up after manual move', '2026-12-29T06:02:00Z');
  await post(p3, sign(p3));
  const conv3 = await pool.query('SELECT stage, manual_stage FROM conversations WHERE room_id = $1', [ROOM_ID]);
  assert(conv3.rows[0].stage === 'konsultasi' && conv3.rows[0].manual_stage === 'konsultasi', 'manual stage survives later webhook upsert');

  const listRes = await (await fetch(`${BASE}/api/conversations?q=${ROOM_ID}&page=1&limit=10`)).json();
  assert(listRes.total >= 1 && listRes.items.some((c) => c.room_id === ROOM_ID), 'database list API returns filtered room');

  const calMonth = '2026-12';
  const calRes = await (await fetch(`${BASE}/api/calendar?month=${calMonth}&q=${ROOM_ID}`)).json();
  assert(calRes.days['2026-12-29']?.total >= 1, 'calendar API groups room on activity date');

  const sseAbort = new AbortController();
  const sseRes = await fetch(`${BASE}/api/events`, { signal: sseAbort.signal });
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  const sseUpdate = (async () => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      if (sseBuffer.includes('event: update')) return true;
    }
    throw new Error('SSE update timed out');
  })();

  const tagPayload = JSON.stringify({
    event: 'ROOM_TAG_ADDED',
    payload: {
      room: { room_id: ROOM_ID, channel_id: 5464, source: 'wa' },
      tag: { name: 'Closing' },
      customer: { name: 'Webhook Test', user_id: 'webhook-test-customer@example.com' },
    },
  });
  const tagRes = await post(tagPayload, sign(tagPayload));
  assert(tagRes.status === 200 && tagRes.body.duplicate === false, 'room tag webhook accepted');
  await sseUpdate;
  assert(true, 'SSE broadcast received after webhook');
  sseAbort.abort();
  const tagged = await pool.query('SELECT tags, qiscus_tags, stage FROM conversations WHERE room_id = $1', [ROOM_ID]);
  assert(tagged.rows[0].tags.includes('Closing') && tagged.rows[0].qiscus_tags.includes('Closing'), 'Qiscus tag stored on conversation');
  assert(tagged.rows[0].stage === 'closing', 'exact Closing tag moves room to closing stage');

  const beforeMeta = await pool.query('SELECT stage FROM conversations WHERE room_id = $1', [ROOM_ID]);
  const metaRes = await fetch(`${BASE}/api/conversations/${ROOM_ID}/meta`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dashboard_tags: ['Prioritas'], dashboard_notes: 'Follow up besok pagi' }),
  });
  const metaBody = await metaRes.json();
  assert(metaRes.status === 200 && metaBody.conversation?.dashboard_notes === 'Follow up besok pagi', 'dashboard notes saved');
  const combined = await pool.query('SELECT tags, qiscus_tags, dashboard_tags, notes, stage FROM conversations WHERE room_id = $1', [ROOM_ID]);
  assert(combined.rows[0].tags.includes('Closing') && combined.rows[0].tags.includes('Prioritas'), 'Qiscus and dashboard tags combined');
  assert(combined.rows[0].notes === 'CLOSING ONLINE JANUARI' && combined.rows[0].stage === beforeMeta.rows[0].stage, 'dashboard edit keeps Qiscus notes and stage');

  const removePayload = JSON.stringify({
    event: 'ROOM_TAG_REMOVED',
    payload: { room: { room_id: ROOM_ID }, tag: { name: 'Closing' } },
  });
  await post(removePayload, sign(removePayload));
  const untagged = await pool.query('SELECT tags, qiscus_tags, dashboard_tags FROM conversations WHERE room_id = $1', [ROOM_ID]);
  assert(!untagged.rows[0].tags.includes('Closing') && untagged.rows[0].tags.includes('Prioritas'), 'Qiscus tag removal keeps dashboard tag');

  await pool.query('DELETE FROM webhook_events WHERE room_id = $1', [ROOM_ID]);
  await pool.query('DELETE FROM conversations WHERE room_id = $1', [ROOM_ID]);
  console.log('ALL WEBHOOK CHECKS PASSED');
} finally {
  await pool.end();
}
