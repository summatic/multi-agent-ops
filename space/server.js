'use strict';
/*
 * 에이전트 연결 공간 — 독립 실행 웹앱 (재현 가능한 코드베이스)
 * 실행: node space/server.js   (포트: 환경변수 PORT, 기본 8790)
 * 데이터: space/data.json (환경변수 DATA_FILE 로 경로 변경 가능, 테스트용)
 * 운용 DB: 그래프·노드 상태·결정·피드백의 정본은 SQLite ops.db다
 *          (환경변수 OPS_DB_FILE, 기본 ../db/ops.db). 이 화면은 표시 전용 뷰이며,
 *          결정·피드백 본문은 화면에 표시하지 않고 건수만 보여준다.
 * 의존성: Node.js 내장 모듈만 사용 — npm install 불필요
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT || '8790', 10);
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, 'data.json');
const OPS_DB_FILE = process.env.OPS_DB_FILE
  ? path.resolve(process.env.OPS_DB_FILE)
  : path.join(__dirname, '..', 'db', 'ops.db');

/* ---------------- 데이터 모델 / 시드 ---------------- */

let idCounter = 0;
function newId(prefix) {
  idCounter += 1;
  return prefix + '_' + Date.now().toString(36) + idCounter.toString(36) +
    Math.random().toString(36).slice(2, 7);
}
function nowIso() { return new Date().toISOString(); }

function seedBoard() {
  const t = nowIso();
  return {
    agents: [
      { id: 'agent_conductor', name: 'Muse', role: '방장', channel: 'Muse', connStatus: 'connected', status: 'idle', note: '논의 진행·정리 담당', color: '#a37a35' },
      { id: 'agent_claude', name: 'Claude', role: '일꾼', channel: 'Slack · Drive · GitHub', connStatus: 'connected', status: 'idle', note: '', color: '#b5654a' },
      { id: 'agent_codex', name: 'Codex', role: '일꾼', channel: 'Slack · Drive · GitHub', connStatus: 'connected', status: 'idle', note: '', color: '#55779a' },
      { id: 'agent_agy', name: 'agy', role: '일꾼', channel: 'Slack · Drive · GitHub', connStatus: 'connected', status: 'idle', note: '', color: '#7a8045' },
    ],
    agendas: [],        // {id,title,description,mode:quick|big,status:discussing|decided,report,decision,decisionReason,createdAt,updatedAt,decidedAt}
    assignments: [],    // {id,agendaId,agentId,task,status:todo|doing|submitted|merged}
    entries: [],        // {id,agendaId,agentId,authorKind:agent|human,stance:opinion|proposal|concern|info|question,content,source,createdAt}
    instructions: [     // {id,title,body,channel,cycle,active}
      { id: 'ins_1', title: '공용 채널 규칙', body: '논의·진행 알림은 Slack에, 긴 산출물은 파일로 두고 요약과 위치만 올린다. 같은 파일을 동시에 수정하지 않으며 수정본은 자기 이름의 새 파일로 만든다.', channel: 'Slack #agent-talks', cycle: '상시', active: true },
      { id: 'ins_2', title: '자동 감지', body: '5분 주기로 새 안건·지시를 확인하고, 확인했으면 recorddetectioncheck로 기록한다.', channel: '공간', cycle: '5분', active: true },
    ],
    connections: [      // {id,name,kind,status,detail,note}
      { id: 'conn_slack', name: 'Slack', kind: 'messaging', status: 'connected', detail: '#agent-talks', note: '' },
      { id: 'conn_drive', name: 'Google Drive', kind: 'files', status: 'connected', detail: 'Agents-Share', note: '' },
      { id: 'conn_github', name: 'GitHub', kind: 'code', status: 'connected', detail: '', note: '' },
    ],
    missionNodes: [],   // {id,agendaId,key,title,agent,kind:worker|verify|report,status:waiting|running|reviewing|done|failed|skipped,criteria,resultFile,startedAt,finishedAt}
    missionEdges: [],   // {agendaId,from,to}  (from/to는 노드 key)
    limitGroups: [],    // {id,label,models:[],sessionHours,sessionLimit,weeklyResetAt,weeklyLimit,reported:{session,week}}  모델별 세션·주간 한도
    usage: [],          // {id,at,agentId,agent,model,inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,costUsd,agendaId,nodeKey,source}
    detection: { lastCheckAt: null, intervalSec: 300, anchorAt: t },
  };
}

// 예전 기본 에이전트 색 → 딥 틸 테마에 맞춘 색. 사람이 직접 바꾼 색은 건드리지 않는다
const LEGACY_AGENT_COLORS = {
  '#f59e0b': '#a37a35',  // Muse: 앰버 → 오커
  '#d97757': '#b5654a',  // Claude: 코럴 → 테라코타
  '#38bdf8': '#55779a',  // Codex: 하늘색 → 슬레이트 블루
  '#a78bfa': '#7a8045',  // agy: 라벤더 → 올리브
  '#94a3b8': '#7d8a8c',  // 새 에이전트 기본값
};
function loadBoard() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const db = JSON.parse(raw);
    const seed = seedBoard();
    for (const k of Object.keys(seed)) if (db[k] === undefined) db[k] = seed[k];
    (db.agents || []).forEach((a) => {
      const c = String(a.color || '').toLowerCase();
      if (LEGACY_AGENT_COLORS[c]) a.color = LEGACY_AGENT_COLORS[c];
    });
    return db;
  } catch (e) {
    const db = seedBoard();
    saveBoard(db);
    return db;
  }
}
function saveBoard(db) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

let db = loadBoard();

/* ---------------- 공통 헬퍼 ---------------- */

function fail(status, message) {
  const e = new Error(message); e.status = status; throw e;
}
function pick(body, fields) {
  const out = {};
  for (const f of fields) if (body[f] !== undefined) out[f] = body[f];
  return out;
}
function requireFields(body, fields) {
  for (const f of fields) {
    if (body[f] === undefined || body[f] === null || body[f] === '') {
      fail(400, '필수 항목 누락: ' + f);
    }
  }
}
function findById(list, id, label) {
  const item = list.find((x) => x.id === id);
  if (!item) fail(404, (label || '항목') + '을(를) 찾을 수 없습니다: ' + id);
  return item;
}
function agendaIdOf(body) { return body.agendaId || body.id; }

function detectionInfo() {
  const d = db.detection;
  const intervalMs = (d.intervalSec || 300) * 1000;
  const anchor = new Date(d.anchorAt).getTime();
  const now = Date.now();
  const elapsedCycles = Math.max(0, Math.floor((now - anchor) / intervalMs));
  const nextMs = anchor + (elapsedCycles + 1) * intervalMs;
  return {
    lastCheckAt: d.lastCheckAt,
    intervalSec: d.intervalSec || 300,
    anchorAt: d.anchorAt,
    nextCheckAt: new Date(nextMs).toISOString(),
    remainingSec: Math.max(0, Math.ceil((nextMs - now) / 1000)),
    serverNow: new Date(now).toISOString(),
  };
}
/* ---------------- 운용 DB (ops.db, 정본) ----------------
 * 그래프·상태는 DB에 먼저 기록하고 이 화면으로 동기화한다.
 * 결정·피드백은 DB에만 쌓이며 화면에는 건수만 표시한다.
 * node:sqlite가 없거나 DB 파일이 없으면 available:false로 조용히 표시한다. */
let opsCache = { at: 0, value: null };
function opsStatus() {
  const now = Date.now();
  if (opsCache.value && now - opsCache.at < 4000) return opsCache.value;
  let value;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(OPS_DB_FILE, { readOnly: true });
    try {
      const count = (sql) => db.prepare(sql).get().c;
      const byStatus = (table) => Object.fromEntries(
        db.prepare(`SELECT status, COUNT(*) c FROM ${table} GROUP BY status`)
          .all().map((r) => [r.status, r.c]));
      value = {
        available: true,
        missions: byStatus('missions'),
        nodes: byStatus('step_runs'),
        activeDecisions: count("SELECT COUNT(*) c FROM decisions WHERE status='active'"),
        proposedDecisions: count("SELECT COUNT(*) c FROM decisions WHERE status='proposed'"),
        openFeedback: count("SELECT COUNT(*) c FROM feedback WHERE status='open'"),
      };
    } finally { db.close(); }
  } catch (e) {
    value = { available: false };
  }
  opsCache = { at: now, value };
  return value;
}
function boardView() {
  // 사용량 원본 기록은 커질 수 있어 4초 갱신 응답에서 빼고, 노드별 합계만 싣는다 (상세는 getusage)
  const view = Object.assign({}, db, { detection: detectionInfo() });
  delete view.usage;
  const byNode = {};
  for (const u of db.usage) {
    if (!u.agendaId || !u.nodeKey) continue;
    const k = u.agendaId + '|' + u.nodeKey;
    const b = byNode[k] || (byNode[k] = { totalTokens: 0, costUsd: 0, calls: 0 });
    b.totalTokens += usageTotal(u); b.calls += 1;
    if (typeof u.costUsd === 'number') b.costUsd += u.costUsd;
  }
  view.usageByNode = byNode;
  view.usageCount = db.usage.length;
  view.ops = opsStatus();
  return view;
}

/* ---------------- 사용량 ---------------- */

const USAGE_MAX_RECORDS = 50000;
const HOUR = 3600000;
const WEEK = 7 * 24 * HOUR;

/* --- 세션·주간 창 (모델마다 재설정이 다르므로 한도 그룹 단위로 계산) --- */
function numOrNull(v, label) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) fail(400, label + '은(는) 0 이상의 숫자여야 합니다');
  return n;
}
function isoOrNull(v, label) {
  if (v === undefined || v === null || v === '') return null;
  const t = new Date(v);
  if (isNaN(t.getTime())) fail(400, label + ' 시각이 올바르지 않습니다: ' + v);
  return t.toISOString();
}
function sumRecords(list) {
  const b = { calls: 0, totalTokens: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, costCalls: 0, byModel: {} };
  for (const u of list) {
    const t = usageTotal(u);
    b.calls += 1; b.totalTokens += t; b.inputTokens += u.inputTokens; b.outputTokens += u.outputTokens;
    b.byModel[u.model] = (b.byModel[u.model] || 0) + t;
    if (typeof u.costUsd === 'number') { b.costUsd += u.costUsd; b.costCalls += 1; }
  }
  return b;
}
function windowFor(group, now) {
  const models = new Set(group.models);
  const recs = db.usage.filter((u) => models.has(u.model))
    .map((u) => ({ u, t: new Date(u.at).getTime() })).sort((a, b) => a.t - b.t);
  const inRange = (a, b) => recs.filter((r) => r.t >= a && r.t < b).map((r) => r.u);
  const rep = group.reported || {};

  // 세션: CLI가 재설정 시각을 보고했으면 그 창을, 아니면 기록으로 추정 (첫 사용 시각의 정시부터 sessionHours)
  const hours = group.sessionHours || 5;
  let sStart = null; let sEnd = null; let sSource = 'estimate';
  const rs = rep.session;
  if (rs && rs.resetsAt && new Date(rs.resetsAt).getTime() > now) {
    sEnd = new Date(rs.resetsAt).getTime(); sStart = sEnd - hours * HOUR; sSource = 'reported';
  } else {
    let bs = null; let be = null;
    for (const r of recs) {
      if (be === null || r.t >= be) { bs = Math.floor(r.t / HOUR) * HOUR; be = bs + hours * HOUR; }
    }
    if (be !== null && be > now) { sStart = bs; sEnd = be; }
  }
  const sess = sStart === null ? sumRecords([]) : sumRecords(inRange(sStart, now + 1));
  let sPct = null;
  if (sSource === 'reported' && typeof rs.usedPercent === 'number') sPct = rs.usedPercent;
  else if (group.sessionLimit) sPct = sess.totalTokens / group.sessionLimit * 100;

  // 주간: 재설정 기준 시각(weeklyResetAt)에서 7일마다 반복. 없으면 최근 7일
  let wStart; let wEnd = null; let wSource = 'rolling';
  const rw = rep.week;
  const anchorIso = (rw && rw.resetsAt) || group.weeklyResetAt;
  if (anchorIso) {
    const anchor = new Date(anchorIso).getTime();
    const k = Math.floor((now - anchor) / WEEK) + 1;
    wEnd = anchor + k * WEEK; wStart = wEnd - WEEK; wSource = 'reset';
  } else {
    wStart = now - WEEK;
  }
  const week = sumRecords(inRange(wStart, now + 1));
  const prev = sumRecords(inRange(wStart - WEEK, wStart));
  let wPct = null; let wPctSource = null;
  if (rw && typeof rw.usedPercent === 'number' && new Date(rw.reportedAt).getTime() >= wStart) {
    wPct = rw.usedPercent; wPctSource = 'reported';
  } else if (group.weeklyLimit) { wPct = week.totalTokens / group.weeklyLimit * 100; wPctSource = 'limit'; }
  if (sPct === null && group.sessionLimit) sPct = sess.totalTokens / group.sessionLimit * 100;

  return {
    id: group.id || null, label: group.label, models: group.models, configured: !!group.id,
    sessionHours: hours, sessionLimit: group.sessionLimit || null, weeklyLimit: group.weeklyLimit || null,
    weeklyResetAt: group.weeklyResetAt || null,
    session: Object.assign({ start: sStart && new Date(sStart).toISOString(), end: sEnd && new Date(sEnd).toISOString(),
      active: sStart !== null, percent: sPct, source: sSource, reportedAt: rs ? rs.reportedAt : null }, sess),
    week: Object.assign({ start: new Date(wStart).toISOString(), end: wEnd && new Date(wEnd).toISOString(),
      percent: wPct, percentSource: wPctSource, source: wSource, reportedAt: rw ? rw.reportedAt : null,
      prevTotalTokens: prev.totalTokens }, week),
  };
}
function limitWindows() {
  const now = Date.now();
  const covered = new Set();
  const groups = db.limitGroups.slice();
  groups.forEach((g) => g.models.forEach((m) => covered.add(m)));
  // 그룹에 묶이지 않은 모델은 기본값(세션 5시간, 최근 7일)으로 자동 표시
  Array.from(new Set(db.usage.map((u) => u.model))).sort().forEach((m) => {
    if (!covered.has(m)) groups.push({ id: null, label: m, models: [m], sessionHours: 5 });
  });
  return groups.map((g) => windowFor(g, now));
}
function findLimitGroup(body) {
  if (body.groupId) return db.limitGroups.find((g) => g.id === body.groupId) || null;
  if (body.label) { const g = db.limitGroups.find((x) => x.label === body.label); if (g) return g; }
  if (body.model) return db.limitGroups.find((g) => g.models.includes(body.model)) || null;
  return null;
}
function usageTotal(u) {
  return (u.inputTokens || 0) + (u.outputTokens || 0) + (u.cacheReadTokens || 0) + (u.cacheWriteTokens || 0);
}
function toCount(v, label) {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) fail(400, label + '은(는) 0 이상의 숫자여야 합니다');
  return Math.round(n);
}
function normalizeUsage(r) {
  if (!r || typeof r !== 'object') fail(400, '사용량 기록이 올바르지 않습니다');
  const model = String(r.model || '').trim();
  if (!model) fail(400, 'model이 필요합니다');
  let agent = null;
  if (r.agentId) agent = db.agents.find((a) => a.id === r.agentId) || null;
  if (!agent && r.agent) agent = db.agents.find((a) => a.name === r.agent) || null;
  let at = nowIso();
  if (r.at) {
    const t = new Date(r.at);
    if (isNaN(t.getTime())) fail(400, 'at 시각이 올바르지 않습니다: ' + r.at);
    at = t.toISOString();
  }
  let cost = null;
  if (r.costUsd !== undefined && r.costUsd !== null && r.costUsd !== '') {
    cost = Number(r.costUsd);
    if (!Number.isFinite(cost) || cost < 0) fail(400, 'costUsd는 0 이상의 숫자여야 합니다');
  }
  return {
    id: newId('usage'), at,
    agentId: agent ? agent.id : (r.agentId || ''),
    agent: agent ? agent.name : String(r.agent || ''),
    model,
    inputTokens: toCount(r.inputTokens, 'inputTokens'),
    outputTokens: toCount(r.outputTokens, 'outputTokens'),
    cacheReadTokens: toCount(r.cacheReadTokens, 'cacheReadTokens'),
    cacheWriteTokens: toCount(r.cacheWriteTokens, 'cacheWriteTokens'),
    costUsd: cost,
    agendaId: r.agendaId || '',
    nodeKey: r.nodeKey || '',
    source: r.source || '',
  };
}
function dayKey(iso, offsetMin) {
  // offsetMin: Date.getTimezoneOffset() 값 (KST = -540)
  const d = new Date(new Date(iso).getTime() - offsetMin * 60000);
  return d.toISOString().slice(0, 10);
}
function usageSummary(body) {
  const offset = Number.isFinite(Number(body.tzOffsetMin)) ? Number(body.tzOffsetMin) : new Date().getTimezoneOffset();
  const range = body.range || '7d';
  const now = Date.now();
  const todayStart = new Date(dayKey(new Date(now).toISOString(), offset) + 'T00:00:00Z').getTime() + offset * 60000;
  const days = { today: 1, '7d': 7, '30d': 30 }[range];
  const from = days ? todayStart - (days - 1) * 86400000 : null;

  const allModels = Array.from(new Set(db.usage.map((u) => u.model))).sort();
  const rows = db.usage.filter((u) => {
    if (from !== null && new Date(u.at).getTime() < from) return false;
    if (body.agentId && u.agentId !== body.agentId) return false;
    if (body.model && u.model !== body.model) return false;
    return true;
  });

  const blank = () => ({ calls: 0, inputTokens: 0, outputTokens: 0, cacheTokens: 0, totalTokens: 0, costUsd: 0, costCalls: 0 });
  const add = (b, u) => {
    b.calls += 1; b.inputTokens += u.inputTokens; b.outputTokens += u.outputTokens;
    b.cacheTokens += (u.cacheReadTokens || 0) + (u.cacheWriteTokens || 0);
    b.totalTokens += usageTotal(u);
    if (typeof u.costUsd === 'number') { b.costUsd += u.costUsd; b.costCalls += 1; }
  };
  const totals = blank();
  const models = {}; const agents = {}; const dayMap = {};
  for (const u of rows) {
    add(totals, u);
    add(models[u.model] || (models[u.model] = Object.assign({ model: u.model }, blank())), u);
    const ak = u.agentId || ('name:' + (u.agent || '-'));
    const a = agents[ak] || (agents[ak] = Object.assign({ agentId: u.agentId, agent: u.agent || '-', models: {} }, blank()));
    add(a, u);
    a.models[u.model] = (a.models[u.model] || 0) + usageTotal(u);
    const dk = dayKey(u.at, offset);
    const d = dayMap[dk] || (dayMap[dk] = { day: dk, totalTokens: 0, calls: 0, byModel: {} });
    d.totalTokens += usageTotal(u); d.calls += 1;
    d.byModel[u.model] = (d.byModel[u.model] || 0) + usageTotal(u);
  }
  // 차트용 일자 축: 기간 안의 모든 날을 채운다 (전체 기간은 최근 30일)
  const span = days || 30;
  const dayList = [];
  for (let i = span - 1; i >= 0; i -= 1) {
    const k = dayKey(new Date(todayStart - i * 86400000 + 43200000).toISOString(), offset);
    dayList.push(dayMap[k] || { day: k, totalTokens: 0, calls: 0, byModel: {} });
  }
  const sortDesc = (a, b) => b.totalTokens - a.totalTokens;
  return {
    range, from: from === null ? null : new Date(from).toISOString(), to: new Date(now).toISOString(),
    tzOffsetMin: offset, totalRecords: db.usage.length,
    allModels, totals,
    models: Object.values(models).sort(sortDesc),
    agents: Object.values(agents).sort(sortDesc),
    days: dayList,
    windows: limitWindows(),
    recent: rows.slice().sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 30),
  };
}

/* ---------------- 액션 ---------------- */

const AGENT_FIELDS = ['name', 'role', 'channel', 'connStatus', 'status', 'note', 'color'];
const AGENDA_FIELDS = ['title', 'description', 'mode', 'status', 'report', 'decision', 'decisionReason'];
const ASSIGNMENT_FIELDS = ['agendaId', 'agentId', 'task', 'status'];
const ENTRY_FIELDS = ['agendaId', 'agentId', 'authorKind', 'stance', 'content', 'source'];
const INSTRUCTION_FIELDS = ['title', 'body', 'channel', 'cycle', 'active'];
const CONNECTION_FIELDS = ['name', 'kind', 'status', 'detail', 'note'];

const actions = {
  getboard() { return boardView(); },
  getopsstatus() { return opsStatus(); },

  seedboard(body) {
    const empty = db.agendas.length === 0 && db.entries.length === 0;
    if (body.force === true || empty) {
      db = seedBoard();
      return { seeded: true, board: boardView() };
    }
    return { seeded: false, board: boardView() };
  },

  /* --- 안건 --- */
  createagenda(body) {
    requireFields(body, ['title']);
    const t = nowIso();
    const agenda = Object.assign({
      id: newId('agenda'), title: '', description: '', mode: 'quick',
      status: 'discussing', report: '', decision: '', decisionReason: '',
      createdAt: t, updatedAt: t, decidedAt: null,
    }, pick(body, AGENDA_FIELDS));
    if (!['quick', 'big'].includes(agenda.mode)) fail(400, 'mode는 quick|big 이어야 합니다');
    agenda.status = 'discussing';
    db.agendas.unshift(agenda);
    return agenda;
  },
  updateagenda(body) {
    const agenda = findById(db.agendas, agendaIdOf(body), '안건');
    Object.assign(agenda, pick(body, AGENDA_FIELDS));
    agenda.updatedAt = nowIso();
    return agenda;
  },
  deleteagenda(body) {
    const id = agendaIdOf(body);
    findById(db.agendas, id, '안건');
    db.agendas = db.agendas.filter((a) => a.id !== id);
    db.assignments = db.assignments.filter((a) => a.agendaId !== id);
    db.entries = db.entries.filter((e) => e.agendaId !== id);
    db.missionNodes = db.missionNodes.filter((n) => n.agendaId !== id);
    db.missionEdges = db.missionEdges.filter((e) => e.agendaId !== id);
    return { deleted: id };
  },
  decideagenda(body) {
    const agenda = findById(db.agendas, agendaIdOf(body), '안건');
    if (body.decision !== undefined) agenda.decision = body.decision;
    if (body.decisionReason !== undefined) agenda.decisionReason = body.decisionReason;
    if (body.report !== undefined) agenda.report = body.report;
    agenda.status = 'decided';
    agenda.decidedAt = nowIso();
    agenda.updatedAt = agenda.decidedAt;
    return agenda;
  },
  reopenagenda(body) {
    const agenda = findById(db.agendas, agendaIdOf(body), '안건');
    agenda.status = 'discussing';
    agenda.decidedAt = null;
    agenda.updatedAt = nowIso();
    return agenda;
  },
  savereport(body) {
    const agenda = findById(db.agendas, agendaIdOf(body), '안건');
    agenda.report = body.report || '';
    agenda.updatedAt = nowIso();
    return agenda;
  },
  distributeagenda(body) {
    const agenda = findById(db.agendas, agendaIdOf(body), '안건');
    let list = Array.isArray(body.assignments) ? body.assignments : [];
    if (list.length === 0) {
      // 지정이 없으면 방장을 제외한 에이전트 전원에게 안건 검토를 배정
      list = db.agents
        .filter((a) => a.role !== '방장')
        .map((a) => ({ agentId: a.id, task: agenda.title + ' 검토·의견 제출' }));
    }
    const created = list.map((item) => {
      const assignment = {
        id: newId('assign'), agendaId: agenda.id,
        agentId: item.agentId, task: item.task || '', status: item.status || 'todo',
      };
      db.assignments.push(assignment);
      return assignment;
    });
    agenda.updatedAt = nowIso();
    return { agendaId: agenda.id, assignments: created };
  },

  /* --- 에이전트 --- */
  createagent(body) {
    requireFields(body, ['name']);
    const agent = Object.assign({
      id: newId('agent'), name: '', role: '일꾼', channel: '',
      connStatus: 'connected', status: 'idle', note: '', color: '#7d8a8c',
    }, pick(body, AGENT_FIELDS));
    db.agents.push(agent);
    return agent;
  },
  updateagent(body) {
    const agent = findById(db.agents, body.id || body.agentId, '에이전트');
    Object.assign(agent, pick(body, AGENT_FIELDS));
    return agent;
  },
  deleteagent(body) {
    const id = body.id || body.agentId;
    findById(db.agents, id, '에이전트');
    db.agents = db.agents.filter((a) => a.id !== id);
    return { deleted: id };
  },

  /* --- 배정 --- */
  createassignment(body) {
    requireFields(body, ['agendaId', 'agentId']);
    findById(db.agendas, body.agendaId, '안건');
    const assignment = Object.assign({
      id: newId('assign'), agendaId: '', agentId: '', task: '', status: 'todo',
    }, pick(body, ASSIGNMENT_FIELDS));
    db.assignments.push(assignment);
    return assignment;
  },
  updateassignment(body) {
    const assignment = findById(db.assignments, body.id || body.assignmentId, '배정');
    Object.assign(assignment, pick(body, ASSIGNMENT_FIELDS));
    return assignment;
  },
  deleteassignment(body) {
    const id = body.id || body.assignmentId;
    findById(db.assignments, id, '배정');
    db.assignments = db.assignments.filter((a) => a.id !== id);
    return { deleted: id };
  },

  /* --- 논의 기록 --- */
  createentry(body) {
    requireFields(body, ['agendaId', 'content']);
    findById(db.agendas, body.agendaId, '안건');
    const entry = Object.assign({
      id: newId('entry'), agendaId: '', agentId: '', authorKind: 'agent',
      stance: 'opinion', content: '', source: '', createdAt: nowIso(),
    }, pick(body, ENTRY_FIELDS));
    db.entries.push(entry);
    return entry;
  },
  deleteentry(body) {
    const id = body.id || body.entryId;
    findById(db.entries, id, '논의 기록');
    db.entries = db.entries.filter((e) => e.id !== id);
    return { deleted: id };
  },

  /* --- 지침 --- */
  createinstruction(body) {
    requireFields(body, ['title']);
    const ins = Object.assign({
      id: newId('ins'), title: '', body: '', channel: '', cycle: '', active: true,
    }, pick(body, INSTRUCTION_FIELDS));
    db.instructions.push(ins);
    return ins;
  },
  updateinstruction(body) {
    const ins = findById(db.instructions, body.id || body.instructionId, '지침');
    Object.assign(ins, pick(body, INSTRUCTION_FIELDS));
    return ins;
  },
  deleteinstruction(body) {
    const id = body.id || body.instructionId;
    findById(db.instructions, id, '지침');
    db.instructions = db.instructions.filter((i) => i.id !== id);
    return { deleted: id };
  },

  /* --- 연결 (생성 액션이 없으므로 upsert) --- */
  updateconnection(body) {
    let conn = db.connections.find((c) => c.id === body.id) ||
      (body.name ? db.connections.find((c) => c.name === body.name) : null);
    if (!conn) {
      conn = Object.assign(
        { id: body.id || newId('conn'), name: '', kind: '', status: 'connected', detail: '', note: '' },
        pick(body, CONNECTION_FIELDS));
      db.connections.push(conn);
      return conn;
    }
    Object.assign(conn, pick(body, CONNECTION_FIELDS));
    return conn;
  },

  /* --- 미션 그래프 --- */
  setMissionGraph(body) {
    requireFields(body, ['agendaId']);
    findById(db.agendas, body.agendaId, '안건');
    if (!Array.isArray(body.nodes) || body.nodes.length === 0) {
      fail(400, 'nodes 배열이 필요합니다');
    }
    const keys = new Set();
    for (const n of body.nodes) {
      requireFields(n, ['key', 'title']);
      if (keys.has(n.key)) fail(400, '중복된 노드 key: ' + n.key);
      keys.add(n.key);
      for (const dep of n.dependsOn || []) {
        if (!body.nodes.some((x) => x.key === dep)) {
          fail(400, '알 수 없는 의존성: ' + n.key + ' <- ' + dep);
        }
      }
    }
    // 순환 검사
    const depsOf = {};
    body.nodes.forEach((n) => { depsOf[n.key] = n.dependsOn || []; });
    const state = {};
    const visit = (k) => {
      if (state[k] === 1) fail(400, '의존성에 순환이 있습니다: ' + k);
      if (state[k] === 2) return;
      state[k] = 1;
      (depsOf[k] || []).forEach(visit);
      state[k] = 2;
    };
    body.nodes.forEach((n) => visit(n.key));

    // 기존 노드 상태 보존 (같은 key)
    const prev = {};
    db.missionNodes.filter((n) => n.agendaId === body.agendaId)
      .forEach((n) => { prev[n.key] = n; });

    const nodes = body.nodes.map((n) => {
      const old = prev[n.key] || {};
      return {
        id: old.id || newId('node'),
        agendaId: body.agendaId,
        key: n.key,
        title: n.title,
        agent: n.agent || '',
        kind: ['worker', 'verify', 'report'].includes(n.kind) ? n.kind : 'worker',
        status: old.status || 'waiting',
        criteria: n.criteria || '',
        resultFile: old.resultFile || '',
        startedAt: old.startedAt || null,
        finishedAt: old.finishedAt || null,
      };
    });
    const edges = [];
    body.nodes.forEach((n) => {
      (n.dependsOn || []).forEach((dep) => {
        edges.push({ agendaId: body.agendaId, from: dep, to: n.key });
      });
    });

    // 보고·인계 노드가 없으면 자동 추가, 모든 말단 노드를 그 노드로 연결
    let report = nodes.filter((n) => n.kind === 'report').pop();
    if (!report) {
      let key = 'report-handover';
      let i = 2;
      while (keys.has(key)) { key = 'report-handover-' + i; i += 1; }
      report = {
        id: newId('node'), agendaId: body.agendaId, key,
        title: '보고·인계', agent: 'Muse', kind: 'report', status: 'waiting',
        criteria: '최종 결과 정리 및 인계', resultFile: '',
        startedAt: null, finishedAt: null,
      };
      nodes.push(report);
    }
    const hasOutgoing = new Set(edges.map((e) => e.from));
    nodes.forEach((n) => {
      if (n.key !== report.key && !hasOutgoing.has(n.key)) {
        edges.push({ agendaId: body.agendaId, from: n.key, to: report.key });
      }
    });

    db.missionNodes = db.missionNodes.filter((n) => n.agendaId !== body.agendaId).concat(nodes);
    db.missionEdges = db.missionEdges.filter((e) => e.agendaId !== body.agendaId).concat(edges);
    return { agendaId: body.agendaId, nodes, edges };
  },

  startNode(body) { return transitionNode(body, 'running'); },
  reviewNode(body) { return transitionNode(body, 'reviewing'); },
  completeNode(body) { return transitionNode(body, 'done'); },
  failNode(body) { return transitionNode(body, 'failed'); },
  skipNode(body) { return transitionNode(body, 'skipped'); },

  /* --- 사용량 (모델별 토큰·비용) --- */
  // 단건: {model, agentId|agent, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, agendaId, nodeKey, source, at}
  // 여러 건: {records: [...]}
  recordusage(body) {
    const list = Array.isArray(body.records) ? body.records : [body];
    if (list.length === 0) fail(400, 'records가 비어 있습니다');
    const created = list.map(normalizeUsage);
    db.usage = db.usage.concat(created);
    if (db.usage.length > USAGE_MAX_RECORDS) db.usage = db.usage.slice(-USAGE_MAX_RECORDS);
    return Array.isArray(body.records) ? { recorded: created.length, records: created } : created[0];
  },
  deleteusage(body) {
    const id = body.id || body.usageId;
    findById(db.usage, id, '사용량 기록');
    db.usage = db.usage.filter((u) => u.id !== id);
    return { deleted: id };
  },
  // {range: today|7d|30d|all, agentId?, model?, tzOffsetMin?} → 모델별·에이전트별·일별 합계 + 세션·주간 창(windows)
  getusage(body) { return usageSummary(body); },

  // 한도 그룹 추가·수정: {id?, label, models:[...], sessionHours, sessionLimit, weeklyResetAt, weeklyLimit}
  setlimitgroup(body) {
    let g = body.id ? findById(db.limitGroups, body.id, '한도 그룹') : null;
    const models = Array.isArray(body.models) ? body.models.map((m) => String(m).trim()).filter(Boolean)
      : String(body.models || '').split(',').map((m) => m.trim()).filter(Boolean);
    if (!g && models.length === 0) fail(400, 'models가 필요합니다');
    if (!g) {
      g = { id: newId('limit'), label: '', models: [], sessionHours: 5, sessionLimit: null,
        weeklyResetAt: null, weeklyLimit: null, reported: {} };
      db.limitGroups.push(g);
    }
    if (models.length) g.models = models;
    if (body.label !== undefined) g.label = String(body.label || '').trim();
    if (!g.label) g.label = g.models.join(', ');
    if (body.sessionHours !== undefined) g.sessionHours = numOrNull(body.sessionHours, 'sessionHours') || 5;
    if (body.sessionLimit !== undefined) g.sessionLimit = numOrNull(body.sessionLimit, 'sessionLimit');
    if (body.weeklyLimit !== undefined) g.weeklyLimit = numOrNull(body.weeklyLimit, 'weeklyLimit');
    if (body.weeklyResetAt !== undefined) {
      g.weeklyResetAt = isoOrNull(body.weeklyResetAt, 'weeklyResetAt');
      if (g.reported) delete g.reported.week;   // 직접 바꾼 기준이 이전 보고값보다 우선
    }
    return g;
  },
  deletelimitgroup(body) {
    findById(db.limitGroups, body.id, '한도 그룹');
    db.limitGroups = db.limitGroups.filter((g) => g.id !== body.id);
    return { deleted: body.id };
  },
  // CLI가 알려주는 공식 사용률: {model|label|groupId, window: session|week, usedPercent, resetsAt}
  reportlimits(body) {
    const list = Array.isArray(body.reports) ? body.reports : [body];
    const out = list.map((r) => {
      if (!['session', 'week'].includes(r.window)) fail(400, 'window는 session|week 이어야 합니다');
      let g = findLimitGroup(r);
      if (!g) {
        if (!r.model) fail(400, 'model, label 또는 groupId가 필요합니다');
        g = { id: newId('limit'), label: r.label || r.model, models: [r.model], sessionHours: 5,
          sessionLimit: null, weeklyResetAt: null, weeklyLimit: null, reported: {} };
        db.limitGroups.push(g);
      }
      g.reported = g.reported || {};
      g.reported[r.window] = {
        usedPercent: numOrNull(r.usedPercent, 'usedPercent'),
        resetsAt: isoOrNull(r.resetsAt, 'resetsAt'),
        reportedAt: nowIso(),
      };
      return { groupId: g.id, label: g.label, window: r.window };
    });
    return Array.isArray(body.reports) ? { reported: out } : out[0];
  },

  /* --- 자동 감지 --- */
  recorddetectioncheck() {
    db.detection.lastCheckAt = nowIso();
    return detectionInfo();
  },
};

const NODE_TRANSITIONS = {
  running: ['waiting', 'failed', 'skipped', 'reviewing'],
  reviewing: ['running', 'waiting'],
  done: ['running', 'reviewing', 'waiting'],
  failed: ['running', 'reviewing', 'waiting'],
  skipped: ['waiting', 'running', 'reviewing', 'failed'],
};
function transitionNode(body, toStatus) {
  requireFields(body, ['agendaId', 'key']);
  const node = db.missionNodes.find(
    (n) => n.agendaId === body.agendaId && n.key === body.key);
  if (!node) fail(404, '미션 노드를 찾을 수 없습니다: ' + body.key);
  if (node.status !== toStatus && !NODE_TRANSITIONS[toStatus].includes(node.status)) {
    fail(409, '상태 전이 불가: ' + node.status + ' -> ' + toStatus);
  }
  const t = nowIso();
  node.status = toStatus;
  if (toStatus === 'running') { node.startedAt = t; node.finishedAt = null; }
  if (['done', 'failed', 'skipped'].includes(toStatus)) {
    if (!node.startedAt) node.startedAt = t;
    node.finishedAt = t;
  }
  if (body.resultFile !== undefined) node.resultFile = body.resultFile;
  return node;
}

/* ---------------- 프론트엔드 (한국어 UI, 다크/라이트 자동) ---------------- */

const HTML = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>에이전트 연결 공간</title>
<style>
  :root {
    /* 딥 틸 테마: 청록 기운이 살짝 도는 중립색 + 포인트색 하나 (그라데이션 없음) */
    --bg:#111313; --panel:#181b1b; --panel2:#212626; --line:#282e2e; --line2:#373e3f;
    --text:#e6e9ea; --sub:#a2adae; --dim:#728183;
    --accent:#2f8790; --accent2:#26737b; --ok:#22c55e; --warn:#f59e0b; --bad:#ef4444;
    --plum:#9a7894; --tan:#ab916a;
    --radius:12px; --shadow:0 1px 2px rgba(0,0,0,.2);
  }
  @media (prefers-color-scheme: light) {
    :root { --bg:#f5f7f7; --panel:#fefefe; --panel2:#eceeee; --line:#dee2e3; --line2:#cbd1d2;
            --text:#1a1d1e; --sub:#586365; --dim:#849294;
            --accent:#1d6b73; --accent2:#16575e; --plum:#7a5874; --tan:#8a7048;
            --shadow:0 1px 2px rgba(20,40,45,.05); }
  }
  * { box-sizing:border-box; }
  html, body { margin:0; }
  body { font-family:-apple-system, BlinkMacSystemFont, "Pretendard", "Apple SD Gothic Neo", "Segoe UI", "Malgun Gothic", sans-serif;
         background:var(--bg); color:var(--text); font-size:14px; line-height:1.5; -webkit-font-smoothing:antialiased; }
  button, input, select, textarea { font:inherit; color:inherit; }
  .muted { color:var(--sub); }
  .dim { color:var(--dim); font-size:12px; }
  .pre { white-space:pre-wrap; word-break:break-word; }
  .hidden { display:none !important; }

  /* ---------- 상단 ---------- */
  header { position:sticky; top:0; z-index:20; background:color-mix(in srgb, var(--bg) 88%, transparent);
           backdrop-filter:blur(10px); border-bottom:1px solid var(--line); }
  .topbar { display:flex; align-items:center; gap:16px; padding:12px 24px; flex-wrap:wrap; }
  .brand { display:flex; align-items:center; gap:10px; margin-right:auto; }
  .logo { width:30px; height:30px; border-radius:9px; background:var(--accent);
          display:grid; place-items:center; color:#fff; font-weight:800; font-size:15px; }
  .brand h1 { font-size:16px; margin:0; letter-spacing:-.2px; }
  .brand .dim { display:block; margin-top:-2px; }
  .pill { display:inline-flex; align-items:center; gap:8px; padding:6px 12px; border-radius:999px;
          background:var(--panel); border:1px solid var(--line); font-size:13px; white-space:nowrap; }
  .pill b { font-variant-numeric:tabular-nums; }
  .live { width:8px; height:8px; border-radius:50%; background:var(--ok); box-shadow:0 0 0 0 rgba(34,197,94,.6); animation:pulse 2s infinite; }
  .live.bad { background:var(--bad); animation:none; }
  @keyframes pulse { 0%{box-shadow:0 0 0 0 rgba(34,197,94,.55)} 70%{box-shadow:0 0 0 7px rgba(34,197,94,0)} 100%{box-shadow:0 0 0 0 rgba(34,197,94,0)} }
  .progress { height:2px; background:transparent; }
  .progress > div { height:100%; width:0; background:var(--accent); transition:width .9s linear; }
  nav { display:flex; gap:4px; padding:0 20px; overflow-x:auto; }
  nav button { background:none; border:0; border-bottom:2px solid transparent; color:var(--sub);
               padding:10px 12px; cursor:pointer; font-size:14px; font-weight:600; white-space:nowrap; }
  nav button:hover { color:var(--text); }
  nav button.active { color:var(--text); border-bottom-color:var(--accent); }
  .count { display:inline-block; min-width:18px; padding:0 6px; margin-left:6px; border-radius:999px;
           background:var(--panel2); color:var(--sub); font-size:11px; line-height:18px; text-align:center; }
  nav button.active .count { background:var(--accent); color:#fff; }

  main { padding:20px 24px 60px; max-width:1600px; margin:0 auto; }
  h2 { font-size:15px; margin:0; letter-spacing:-.2px; }
  .sechead { display:flex; align-items:center; gap:8px; margin:0 0 10px; }
  .sechead .dim { margin-left:auto; }

  /* ---------- 공통 컴포넌트 ---------- */
  .card { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:14px 16px; box-shadow:var(--shadow); }
  .card + .card { margin-top:12px; }
  .grid-cards > .card + .card { margin-top:0; }
  .chip { display:inline-flex; align-items:center; gap:5px; padding:1px 8px; border-radius:999px; font-size:12px; font-weight:600;
          background:var(--panel2); color:var(--sub); border:1px solid transparent; white-space:nowrap; }
  .chip .d { width:6px; height:6px; border-radius:50%; background:currentColor; }
  .avatar { flex:none; width:28px; height:28px; border-radius:50%; display:grid; place-items:center;
            font-weight:700; font-size:12px; color:#fff; }
  .avatar.lg { width:40px; height:40px; font-size:16px; }
  input, select, textarea { width:100%; background:var(--bg); border:1px solid var(--line2); border-radius:9px;
                            padding:8px 10px; outline:none; transition:border-color .15s, box-shadow .15s; }
  input:focus, select:focus, textarea:focus { border-color:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
  textarea { min-height:72px; resize:vertical; }
  label { display:block; color:var(--sub); font-size:12px; font-weight:600; margin:10px 0 4px; }
  label:first-child { margin-top:0; }
  .btn { display:inline-flex; align-items:center; gap:6px; border-radius:9px; padding:7px 12px; cursor:pointer;
         border:1px solid var(--line2); background:var(--panel2); font-size:13px; font-weight:600; white-space:nowrap; }
  .btn:hover { border-color:var(--dim); }
  .btn.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  .btn.primary:hover { background:var(--accent2); }
  .btn.danger { color:#f87171; }
  .btn.danger:hover { border-color:#f87171; }
  .btn.sm { padding:3px 9px; font-size:12px; border-radius:7px; }
  .btn:disabled { opacity:.5; cursor:not-allowed; }
  .iconbtn { background:none; border:0; color:var(--dim); cursor:pointer; padding:2px 6px; border-radius:6px; font-size:14px; }
  .iconbtn:hover { color:#f87171; background:var(--panel2); }
  .row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .row.end { justify-content:flex-end; }
  .spacer { flex:1; }
  .empty { text-align:center; padding:28px 16px; color:var(--sub); border:1px dashed var(--line2); border-radius:var(--radius); }
  .empty .big { font-size:28px; margin-bottom:6px; }
  .seg { display:inline-flex; background:var(--panel2); border-radius:9px; padding:3px; gap:2px; }
  .seg button { border:0; background:none; padding:4px 10px; border-radius:7px; cursor:pointer; color:var(--sub); font-size:12px; font-weight:600; }
  .seg button.on { background:var(--panel); color:var(--text); box-shadow:var(--shadow); }

  /* ---------- 안건 보드 ---------- */
  .board { display:grid; grid-template-columns:340px minmax(0,1fr); gap:20px; align-items:start; }
  .side { position:sticky; top:118px; max-height:calc(100vh - 136px); display:flex; flex-direction:column; gap:10px; }
  .agendalist { overflow-y:auto; display:flex; flex-direction:column; gap:8px; padding:2px; margin:-2px; }
  .agenda { padding:12px 14px; cursor:pointer; border-radius:var(--radius); background:var(--panel); border:1px solid var(--line);
            transition:border-color .15s, transform .15s; }
  .agenda:hover { border-color:var(--line2); }
  .agenda.selected { border-color:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
  .agenda .t { font-weight:700; margin-bottom:6px; }
  .agenda .stats { display:flex; gap:12px; margin-top:8px; color:var(--dim); font-size:12px; }
  .mini { height:4px; border-radius:2px; background:var(--panel2); overflow:hidden; margin-top:8px; }
  .mini > div { height:100%; background:var(--ok); }

  .detail-head h2 { font-size:20px; margin-bottom:6px; }
  .detail-grid { display:grid; grid-template-columns:minmax(0,1fr) 360px; gap:16px; margin-top:16px; align-items:start; }
  .timeline { display:flex; flex-direction:column; gap:2px; }
  .entry { display:flex; gap:10px; padding:10px 8px; border-radius:10px; }
  .entry:hover { background:var(--panel2); }
  .entry .body { flex:1; min-width:0; }
  .entry .who { font-weight:700; margin-right:6px; }
  .entry .iconbtn { visibility:hidden; }
  .entry:hover .iconbtn { visibility:visible; }
  .composer { border-top:1px solid var(--line); margin-top:10px; padding-top:12px; }
  .composer .opts { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:8px; }
  .composer select, .composer input { margin:0; }
  .assign { display:flex; align-items:center; gap:10px; padding:8px 0; border-bottom:1px solid var(--line); }
  .assign:last-child { border-bottom:0; }
  .assign .task { flex:1; min-width:0; font-size:13px; }
  .assign select { width:auto; padding:3px 6px; font-size:12px; }
  .decided { border-left:3px solid var(--ok); background:color-mix(in srgb, var(--ok) 8%, transparent); padding:10px 12px; border-radius:0 9px 9px 0; }

  /* ---------- 그래프 ---------- */
  .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; margin:14px 0; }
  .stat { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:12px 16px; }
  .stat .v { font-size:20px; font-weight:800; display:block; margin-top:2px; font-variant-numeric:tabular-nums; }
  .legend { display:flex; flex-wrap:wrap; gap:14px; color:var(--sub); font-size:12px; margin-bottom:6px; }
  .legend .d { display:inline-block; width:9px; height:9px; border-radius:50%; margin-right:5px; vertical-align:-1px; }
  .graphwrap { overflow-x:auto; padding:8px 2px 16px; background:var(--panel); border:1px solid var(--line); border-radius:var(--radius);
               background-image:radial-gradient(var(--line) 1px, transparent 1px); background-size:18px 18px; }
  .graph { position:relative; display:flex; gap:64px; min-width:max-content; padding:18px; }
  .graph svg { position:absolute; left:0; top:0; pointer-events:none; overflow:visible; }
  .col { display:flex; flex-direction:column; gap:18px; justify-content:center; z-index:1; }
  .node { width:240px; background:var(--panel); border:1px solid var(--line2); border-left:4px solid var(--dim);
          border-radius:12px; padding:12px; box-shadow:var(--shadow); }
  .node.running { box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 25%, transparent), var(--shadow); }
  .node .t { font-weight:700; margin:6px 0 8px; }
  .node .meta { color:var(--sub); font-size:12px; display:grid; grid-template-columns:auto 1fr; gap:2px 8px; word-break:break-all; }
  .node .meta span:nth-child(odd) { color:var(--dim); }
  .node .btns { margin-top:10px; display:flex; flex-wrap:wrap; gap:4px; }

  /* ---------- 에이전트 / 연결 ---------- */
  .grid-cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(260px,1fr)); gap:12px; }
  .agent-top { display:flex; align-items:center; gap:12px; margin-bottom:10px; }
  .agent-top .name { font-weight:800; font-size:15px; }
  .kv { display:grid; grid-template-columns:auto 1fr; gap:4px 12px; font-size:13px; }
  .kv span:nth-child(odd) { color:var(--dim); }
  .two { display:grid; grid-template-columns:minmax(0,1fr) 380px; gap:20px; align-items:start; }
  .switch { position:relative; width:34px; height:20px; flex:none; border-radius:999px; background:var(--line2); border:0; cursor:pointer; transition:background .15s; }
  .switch::after { content:""; position:absolute; top:3px; left:3px; width:14px; height:14px; border-radius:50%; background:#fff; transition:left .15s; }
  .switch.on { background:var(--ok); }
  .switch.on::after { left:17px; }

  /* ---------- 사용량 ---------- */
  .usage-root { --s1:#257de0; --s2:#f47230; --s3:#00b894; --s4:#f2a600; --s5:#ee7fac; --s6:#008a17; --s7:#6a4ce2; --s8:#ec4647; --s-other:#9aa4b8; }
  @media (prefers-color-scheme: dark) {
    .usage-root { --s1:#338ced; --s2:#e76624; --s3:#00a888; --s4:#d28e05; --s5:#e24d8b; --s6:#0aac23; --s7:#9887ef; --s8:#eb6263; --s-other:#6b7489; }
  }
  .filters { display:flex; flex-wrap:wrap; gap:10px; align-items:center; margin-bottom:14px; }
  .filters select { width:auto; margin:0; padding:5px 8px; }
  .chartbox { position:relative; }
  .chartbox svg { display:block; width:100%; height:260px; }
  .chartbox .grid line { stroke:var(--line); stroke-width:1; }
  .chartbox .axis text { fill:var(--dim); font-size:11px; }
  .chartbox .col-hit { fill:transparent; cursor:default; }
  .chartbox .col-hit:hover { fill:color-mix(in srgb, var(--text) 5%, transparent); }
  .tip { position:absolute; pointer-events:none; z-index:5; background:var(--panel); border:1px solid var(--line2);
         border-radius:9px; padding:8px 10px; box-shadow:var(--shadow); font-size:12px; min-width:170px; }
  .tip .r { display:flex; align-items:center; gap:6px; }
  .tip .r b { margin-left:auto; font-variant-numeric:tabular-nums; padding-left:12px; }
  .sw { display:inline-block; width:10px; height:10px; border-radius:3px; flex:none; }
  .legend2 { display:flex; flex-wrap:wrap; gap:6px 14px; font-size:12px; color:var(--sub); margin:2px 0 8px; }
  .legend2 span { display:inline-flex; align-items:center; gap:6px; }
  table.tbl { width:100%; border-collapse:collapse; font-size:13px; }
  .tbl th { text-align:left; color:var(--dim); font-weight:600; font-size:12px; padding:6px 8px; border-bottom:1px solid var(--line); white-space:nowrap; }
  .tbl td { padding:8px; border-bottom:1px solid var(--line); vertical-align:middle; }
  .tbl tr:last-child td { border-bottom:0; }
  .tbl .n { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
  .tblwrap { overflow-x:auto; }
  .share { display:flex; align-items:center; gap:8px; min-width:140px; }
  .share .track { flex:1; height:6px; border-radius:3px; background:var(--panel2); overflow:hidden; }
  .share .track > div { height:100%; border-radius:3px; }
  .stackbar { display:flex; gap:2px; height:10px; border-radius:4px; overflow:hidden; min-width:160px; }
  .stackbar > div { height:100%; }
  .lim-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(360px,100%),1fr)); gap:12px; margin-bottom:14px; }
  .lim-two { display:grid; grid-template-columns:1fr 1fr; gap:16px; margin-top:12px; }
  .lim-b .v { font-size:20px; font-weight:800; font-variant-numeric:tabular-nums; }
  .lim-b .v small { font-size:12px; font-weight:600; color:var(--dim); margin-left:3px; }
  .meter { height:8px; border-radius:4px; background:var(--panel2); overflow:hidden; margin:8px 0 4px; }
  .meter > div { height:100%; border-radius:4px; transition:width .4s; }
  .lim-b .line { font-size:12px; color:var(--sub); margin-top:4px; }
  code.snip { display:block; white-space:pre-wrap; word-break:break-all; background:var(--bg); border:1px solid var(--line);
              border-radius:9px; padding:10px 12px; font-size:12px; color:var(--sub); text-align:left; margin-top:10px; }

  /* ---------- 토스트 ---------- */
  #toasts { position:fixed; right:20px; bottom:20px; display:flex; flex-direction:column; gap:8px; z-index:50; }
  .toast { background:var(--panel); border:1px solid var(--line2); border-left:4px solid var(--ok); border-radius:10px;
           padding:10px 14px; box-shadow:var(--shadow); max-width:360px; animation:tin .2s ease-out; }
  .toast.err { border-left-color:var(--bad); }
  @keyframes tin { from{ transform:translateY(8px); opacity:0 } to{ transform:none; opacity:1 } }

  nav .sm-l, .show-sm { display:none; }
  @media (max-width:1180px) { .detail-grid, .two { grid-template-columns:1fr; } }
  @media (max-width:860px) {
    .board { grid-template-columns:1fr; }
    .side { position:static; max-height:none; }
    .topbar { padding:10px 14px; } main { padding:16px 14px 60px; } nav { padding:0 10px; }
    .hide-sm { display:none; }
    /* 모바일: 상단을 한 줄로 줄이고 탭 이름을 짧게 */
    .topbar { flex-wrap:nowrap; gap:10px; padding:8px 12px; }
    .brand { min-width:0; } .brand h1 { font-size:15px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .brand .dim, #detectstate, .pill .lbl { display:none; }
    .logo { width:26px; height:26px; font-size:13px; border-radius:8px; }
    #detect-pill { padding:4px 10px; gap:6px; }
    nav { gap:0; } nav button { padding:9px 9px; font-size:13px; }
    nav .lg { display:none; } nav .sm-l { display:inline; }
    .count { margin-left:4px; }
    .stats { grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; }
    .stat { padding:8px 10px; } .stat .v { font-size:16px; }
    .show-sm { display:inline-flex !important; }
    .detail-head h2 { font-size:17px; }
  }
  /* 좁은 화면에서는 그래프를 위→아래로 배치 */
  .graph.vertical { flex-direction:column; min-width:0; gap:44px; padding:14px; }
  .graph.vertical .col { flex-direction:row; flex-wrap:wrap; justify-content:center; gap:12px; }
  .graph.vertical .node { width:100%; max-width:360px; }
</style>
</head>
<body>
<header>
  <div class="topbar">
    <div class="brand">
      <div class="logo">A</div>
      <div><h1>에이전트 연결 공간</h1><span class="dim" id="subtitle">불러오는 중…</span></div>
    </div>
    <span class="pill" id="detect-pill" title="">
      <span class="live" id="detect-dot"></span>
      <span id="detectstate">자동 감지</span>
      <span class="muted lbl">· 다음</span> <b id="countdown">-</b>
    </span>
    <span class="pill hide-sm muted" title="마지막 감지 기록">마지막 확인 <b id="lastelapsed" style="color:var(--text)">-</b></span>
    <span class="pill hide-sm muted" id="ops-pill" title="그래프·상태의 정본은 운용 DB(ops.db)입니다. 결정·피드백은 DB에만 쌓이고 화면에는 건수만 표시합니다.">
      <span class="live" id="ops-dot"></span><span id="ops-text">운용 DB</span>
    </span>
    <span class="pill hide-sm muted" id="sync-pill" title="4초마다 자동 갱신">
      <span class="live" id="sync-dot"></span><span id="sync-text">동기화</span>
    </span>
  </div>
  <div class="progress"><div id="detectbar"></div></div>
  <nav>
    <button data-tab="board" class="active"><span class="lg">안건 보드</span><span class="sm-l">보드</span><span class="count" id="cnt-board">0</span></button>
    <button data-tab="graph"><span class="lg">미션 그래프</span><span class="sm-l">그래프</span><span class="count" id="cnt-graph">0</span></button>
    <button data-tab="agents"><span class="lg">에이전트</span><span class="sm-l">에이전트</span><span class="count" id="cnt-agents">0</span></button>
    <button data-tab="usage"><span class="lg">사용량</span><span class="sm-l">사용량</span><span class="count" id="cnt-usage">0</span></button>
    <button data-tab="conn"><span class="lg">연결·지침</span><span class="sm-l">연결</span><span class="count" id="cnt-conn">0</span></button>
  </nav>
</header>

<main>
  <!-- 안건 보드 -->
  <section id="tab-board">
    <div class="board">
      <aside class="side">
        <div class="row">
          <input id="agenda-search" placeholder="안건 검색" style="flex:1;width:auto">
          <button class="btn primary" id="btn-toggle-new">＋ 새 안건</button>
        </div>
        <div class="card hidden" id="new-agenda-card">
          <label>제목</label><input id="new-title" placeholder="무엇을 논의할까요?">
          <label>설명</label><textarea id="new-desc" placeholder="배경, 목표, 제약 등"></textarea>
          <label>모드</label>
          <div class="seg" id="new-mode">
            <button data-v="quick" class="on">빠른 논의</button><button data-v="big">큰 미션</button>
          </div>
          <div class="row end" style="margin-top:12px">
            <button class="btn" id="btn-cancel-new">취소</button>
            <button class="btn primary" id="btn-create-agenda">안건 추가</button>
          </div>
        </div>
        <div class="seg" id="agenda-filter">
          <button data-v="all" class="on">전체</button><button data-v="discussing">논의중</button><button data-v="decided">결정됨</button>
        </div>
        <div class="agendalist" id="agendalist"></div>
      </aside>

      <div id="agendadetail"></div>
    </div>
  </section>

  <!-- 그래프 -->
  <section id="tab-graph" class="hidden">
    <div class="row">
      <h2>미션 그래프</h2><span class="spacer"></span>
      <select id="mission-select" style="max-width:420px"></select>
    </div>
    <div id="graph-summary"></div>
    <div class="legend" id="graph-legend"></div>
    <div class="graphwrap" id="graphwrap"><div class="graph" id="graph"></div></div>
  </section>

  <!-- 에이전트 -->
  <section id="tab-agents" class="hidden">
    <div class="two">
      <div>
        <div class="sechead"><h2>에이전트 명단</h2></div>
        <div class="grid-cards" id="agentlist"></div>
      </div>
      <div class="card">
        <div class="sechead"><h2>에이전트 추가</h2></div>
        <label>이름</label><input id="agent-name" placeholder="예: Gemini">
        <label>역할</label><input id="agent-role" placeholder="일꾼">
        <label>채널</label><input id="agent-channel" placeholder="Slack · Drive">
        <label>색상</label><input id="agent-color" type="color" value="#6f7f6a" style="height:38px;padding:3px">
        <div class="row end" style="margin-top:12px"><button class="btn primary" id="btn-create-agent">에이전트 추가</button></div>
      </div>
    </div>
  </section>

  <!-- 사용량 -->
  <section id="tab-usage" class="hidden usage-root">
    <div class="filters">
      <h2 style="margin-right:6px">모델별 사용량</h2>
      <div class="seg" id="usage-range">
        <button data-v="today">오늘</button><button data-v="7d" class="on">7일</button><button data-v="30d">30일</button><button data-v="all">전체</button>
      </div>
      <select id="usage-agent"></select>
      <span class="spacer"></span>
      <button class="btn sm" id="btn-new-lim">＋ 한도 그룹</button>
      <button class="btn sm" id="btn-toggle-usage-form">＋ 직접 기록</button>
    </div>
    <div class="card hidden" id="usage-form" style="margin-bottom:14px">
      <div class="stats" style="margin:0;grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">
        <div><label>에이전트</label><select id="uf-agent"></select></div>
        <div><label>모델</label><input id="uf-model" list="uf-models" placeholder="claude-opus-5-5"><datalist id="uf-models"></datalist></div>
        <div><label>입력 토큰</label><input id="uf-in" type="number" min="0" placeholder="0"></div>
        <div><label>출력 토큰</label><input id="uf-out" type="number" min="0" placeholder="0"></div>
        <div><label>캐시 토큰</label><input id="uf-cache" type="number" min="0" placeholder="0"></div>
        <div><label>비용 (USD, 선택)</label><input id="uf-cost" type="number" min="0" step="0.0001" placeholder="비워두면 미기록"></div>
      </div>
      <div class="row end" style="margin-top:12px"><button class="btn" id="btn-cancel-usage">취소</button><button class="btn primary" id="btn-add-usage">기록 추가</button></div>
    </div>
    <div id="usage-windows"></div>
    <div class="card hidden" id="lim-form" style="margin-bottom:14px">
      <div class="sechead"><h2 id="lim-form-title">한도 설정</h2><span class="dim">모델마다 재설정 시각이 다르면 따로 두고, 함께 묶이는 한도(예: 전체 모델 주간)는 모델을 쉼표로 묶으세요.</span></div>
      <div class="stats" style="margin:0;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
        <div><label>이름</label><input id="lf-label" placeholder="예: Claude 전체"></div>
        <div style="grid-column:span 2"><label>모델 (쉼표로 구분)</label><input id="lf-models" list="uf-models" placeholder="claude-opus-5-5, claude-sonnet-5-5"></div>
        <div><label>세션 길이 (시간)</label><input id="lf-hours" type="number" min="1" step="0.5" placeholder="5"></div>
        <div><label>세션 토큰 한도</label><input id="lf-slimit" type="number" min="0" placeholder="미설정"></div>
        <div><label>주간 재설정 요일</label><select id="lf-wday"><option value="">미설정 (최근 7일)</option>
          <option value="1">월요일</option><option value="2">화요일</option><option value="3">수요일</option><option value="4">목요일</option>
          <option value="5">금요일</option><option value="6">토요일</option><option value="0">일요일</option></select></div>
        <div><label>주간 재설정 시각</label><input id="lf-wtime" type="time" value="00:00"></div>
        <div><label>주간 토큰 한도</label><input id="lf-wlimit" type="number" min="0" placeholder="미설정"></div>
      </div>
      <div class="row" style="margin-top:12px"><button class="btn danger hidden" id="btn-del-lim">그룹 삭제</button><span class="spacer"></span>
        <button class="btn" id="btn-cancel-lim">취소</button><button class="btn primary" id="btn-save-lim">저장</button></div>
    </div>
    <div id="usage-body"></div>
  </section>

  <!-- 연결·지침 -->
  <section id="tab-conn" class="hidden">
    <div class="sechead"><h2>연결 상태</h2></div>
    <div class="grid-cards" id="connectionlist"></div>
    <div class="two" style="margin-top:24px">
      <div>
        <div class="sechead"><h2>지침</h2></div>
        <div id="instructionlist"></div>
      </div>
      <div class="card">
        <div class="sechead"><h2>지침 추가</h2></div>
        <label>제목</label><input id="ins-title">
        <label>내용</label><textarea id="ins-body"></textarea>
        <label>채널</label><input id="ins-channel" placeholder="Slack #agent-talks">
        <label>주기</label><input id="ins-cycle" placeholder="상시 / 5분 등">
        <div class="row end" style="margin-top:12px"><button class="btn primary" id="btn-create-ins">지침 추가</button></div>
      </div>
    </div>
  </section>
</main>
<div id="toasts"></div>

<script>
'use strict';
var board = null;
var lastSyncOk = 0, syncFailed = false;
var state = { tab:'board', agenda:null, mission:null, filter:'all', q:'', newMode:'quick', editReport:false };

var STATUS = {
  waiting:{label:'대기', color:'#64748b'}, running:{label:'진행중', color:'var(--accent)'},
  reviewing:{label:'리뷰중', color:'var(--plum)'}, done:{label:'완료', color:'#22c55e'},
  failed:{label:'실패', color:'#ef4444'}, skipped:{label:'건너뜀', color:'#f97316'}
};
/* 노드 액션: 목표 상태와 허용되는 현재 상태 (서버 NODE_TRANSITIONS와 동일) */
var NODE_ACTIONS = [
  { act:'startNode',    to:'running',   label:'시작',   from:['waiting','failed','skipped','reviewing'], primary:true },
  { act:'reviewNode',   to:'reviewing', label:'리뷰',   from:['running','waiting'] },
  { act:'completeNode', to:'done',      label:'완료',   from:['running','reviewing','waiting'], primary:true },
  { act:'failNode',     to:'failed',    label:'실패',   from:['running','reviewing','waiting'], danger:true },
  { act:'skipNode',     to:'skipped',   label:'건너뜀', from:['waiting','running','reviewing','failed'] }
];
var KIND = { worker:'일꾼', verify:'검증', report:'보고·인계' };
var STANCE = {
  opinion:{label:'의견', color:'#94a3b8'}, proposal:{label:'제안', color:'var(--accent)'},
  concern:{label:'우려', color:'#f59e0b'}, info:{label:'정보', color:'var(--tan)'},
  question:{label:'질문', color:'var(--plum)'}
};
var ASSIGN = {
  todo:{label:'할 일', color:'#94a3b8'}, doing:{label:'진행중', color:'var(--accent)'},
  submitted:{label:'제출됨', color:'var(--plum)'}, merged:{label:'합쳐짐', color:'#22c55e'}
};
var AGENT_STATUS = { idle:'대기', working:'작업중', busy:'바쁨', offline:'오프라인' };

/* ---------- 유틸 ---------- */
function esc(s){ return String(s == null ? '' : s)
  .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  .replace(/"/g,'&quot;'); }
function el(id){ return document.getElementById(id); }
function pad(n){ return (n<10?'0':'')+n; }
function fmtTime(iso){ if(!iso) return '-'; var d=new Date(iso);
  return d.toLocaleString('ko-KR',{hour12:false}); }
function fmtShort(iso){ if(!iso) return '-'; var d=new Date(iso), n=new Date();
  var hm = pad(d.getHours())+':'+pad(d.getMinutes());
  if(d.toDateString()===n.toDateString()) return '오늘 '+hm;
  return (d.getMonth()+1)+'/'+d.getDate()+' '+hm; }
function fmtDur(sec){ sec=Math.max(0,Math.round(sec));
  if(sec<60) return sec+'초';
  if(sec<3600) return Math.floor(sec/60)+'분 '+(sec%60)+'초';
  if(sec<86400) return Math.floor(sec/3600)+'시간 '+Math.floor((sec%3600)/60)+'분';
  return Math.floor(sec/86400)+'일 '+Math.floor((sec%86400)/3600)+'시간'; }
function agentById(id){ return board ? board.agents.filter(function(x){return x.id===id;})[0] : null; }
function agentByName(name){ return board ? board.agents.filter(function(x){return x.name===name;})[0] : null; }
function agentName(id){ var a=agentById(id); return a ? a.name : (id||'사람'); }
function chip(label, color){
  return '<span class="chip" style="color:'+color+';background:color-mix(in srgb, '+color+' 14%, transparent)"><span class="d"></span>'+esc(label)+'</span>'; }
function plainChip(label){ return '<span class="chip">'+esc(label)+'</span>'; }
function avatar(name, color, big){
  return '<span class="avatar'+(big?' lg':'')+'" style="background:'+esc(color||'#64748b')+'">'+
    esc(String(name||'?').charAt(0).toUpperCase())+'</span>'; }
function agentAvatar(agentId, human){
  if(human) return avatar('나', '#475569');
  var a=agentById(agentId); return avatar(a?a.name:'?', a?a.color:'#64748b'); }

/* 같은 HTML이면 DOM을 건드리지 않아 깜빡임·스크롤·포커스 손실을 막는다 */
var htmlCache = {};
function setHTML(id, html){
  if(htmlCache[id] === html) return false;
  htmlCache[id] = html; el(id).innerHTML = html; return true;
}
function toast(msg, isErr){
  var t=document.createElement('div'); t.className='toast'+(isErr?' err':''); t.textContent=msg;
  el('toasts').appendChild(t); setTimeout(function(){ t.remove(); }, isErr?5000:2200);
}
function api(action, body){
  return fetch('/api/action/'+action, { method:'POST',
    headers:{'Content-Type':'application/json'},
    body: JSON.stringify(body||{}) })
    .then(function(r){ return r.json().then(function(j){
      if(!r.ok) throw new Error(j.error||('HTTP '+r.status)); return j; }); });
}
function run(action, body, okMsg){
  return api(action, body).then(function(res){ if(okMsg) toast(okMsg); return refresh().then(function(){ return res; }); })
    .catch(function(e){ toast(e.message, true); throw e; });
}
function refresh(){
  return fetch('/api/board').then(function(r){ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); })
    .then(function(b){ board=b; lastSyncOk=Date.now(); syncFailed=false; render(); })
    .catch(function(e){ syncFailed=true; tick(); console.error(e); });
}

/* ---------- 주소(hash)에 탭·선택 보존 ---------- */
function readHash(){
  var h = location.hash.replace('#','').split('&');
  h.forEach(function(p){ var kv=p.split('='); if(kv[0]==='tab'&&kv[1]) state.tab=kv[1];
    if(kv[0]==='a'&&kv[1]) state.agenda=decodeURIComponent(kv[1]);
    if(kv[0]==='m'&&kv[1]) state.mission=decodeURIComponent(kv[1]); });
}
function writeHash(){
  var h='tab='+state.tab;
  if(state.agenda) h+='&a='+encodeURIComponent(state.agenda);
  if(state.mission) h+='&m='+encodeURIComponent(state.mission);
  history.replaceState(null,'','#'+h);
}
function setTab(t){
  if(['board','graph','agents','usage','conn'].indexOf(t)<0) t='board';
  state.tab=t;
  document.querySelectorAll('nav button').forEach(function(x){ x.classList.toggle('active', x.dataset.tab===t); });
  ['board','graph','agents','usage','conn'].forEach(function(k){ el('tab-'+k).classList.toggle('hidden', k!==t); });
  writeHash(); render();
}

/* ---------- 1초 단위 갱신 (감지 타이머, 경과 시간) ---------- */
function tick(){
  var now = Date.now();
  var sd = el('sync-dot'), stx = el('sync-text');
  if(syncFailed){ sd.className='live bad'; stx.textContent='서버 연결 끊김'; }
  else if(lastSyncOk){ sd.className='live'; stx.textContent='동기화 '+fmtDur((now-lastSyncOk)/1000)+' 전'; }
  document.querySelectorAll('[data-since]').forEach(function(n){
    var s=new Date(n.dataset.since).getTime(), e=n.dataset.until?new Date(n.dataset.until).getTime():now;
    n.textContent = fmtDur((e-s)/1000);
  });
  document.querySelectorAll('[data-countdown]').forEach(function(n){
    n.textContent = fmtDur((new Date(n.dataset.countdown).getTime()-now)/1000);
  });
  if(!board || !board.detection) return;
  var d = board.detection;
  var next = new Date(d.nextCheckAt).getTime();
  var remain = Math.max(0, Math.ceil((next-now)/1000));
  el('countdown').textContent = fmtDur(remain);
  el('detectbar').style.width = Math.min(100, Math.max(0,(1-remain/(d.intervalSec||300))*100)) + '%';
  var ref = d.lastCheckAt ? new Date(d.lastCheckAt).getTime() : new Date(d.anchorAt).getTime();
  el('lastelapsed').textContent = d.lastCheckAt ? fmtDur((now-ref)/1000)+' 전' : '기록 없음';
  var late = (now-ref) > (d.intervalSec||300)*1000;
  el('detect-dot').className = late ? 'live bad' : 'live';
  el('detectstate').textContent = late ? '감지 지연' : '자동 감지 정상';
  el('detectstate').style.color = late ? '#f87171' : '';
  el('detect-pill').title = Math.round((d.intervalSec||300)/60)+'분 주기 · 마지막 확인 '+
    (d.lastCheckAt?fmtTime(d.lastCheckAt):'기록 없음')+' · 다음 감지 '+fmtTime(d.nextCheckAt);
}

/* ---------- 렌더링 ---------- */
function render(){
  if(!board) return;
  if(state.agenda && !board.agendas.some(function(a){return a.id===state.agenda;})) state.agenda=null;
  var discussing = board.agendas.filter(function(a){return a.status!=='decided';}).length;
  el('subtitle').textContent = '에이전트 '+board.agents.length+'명 · 논의중 안건 '+discussing+'건';
  el('cnt-board').textContent = discussing;
  el('cnt-graph').textContent = board.missionNodes.filter(function(n){return n.status==='running'||n.status==='reviewing';}).length;
  el('cnt-agents').textContent = board.agents.length;
  el('cnt-conn').textContent = board.connections.length;
  el('cnt-usage').textContent = fmtCompact(board.usageCount||0);
  var ops = board.ops || { available:false };
  el('ops-dot').className = ops.available ? 'live' : 'live bad';
  el('ops-text').textContent = ops.available
    ? '운용 DB · 활성 결정 '+(ops.activeDecisions||0)+' · 열린 피드백 '+(ops.openFeedback||0)
      + (ops.proposedDecisions ? ' · 결정 제안 '+ops.proposedDecisions : '')
    : '운용 DB 없음';
  renderAgendas();
  if(state.tab==='board') renderDetail();
  if(state.tab==='graph') renderGraph();
  if(state.tab==='agents') renderAgents();
  if(state.tab==='conn') renderConn();
  if(state.tab==='usage') loadUsage();
  tick();
}

function missionProgress(agendaId){
  var nodes = board.missionNodes.filter(function(n){return n.agendaId===agendaId;});
  var fin = nodes.filter(function(n){return ['done','failed','skipped'].indexOf(n.status)>=0;}).length;
  return { total:nodes.length, finished:fin, nodes:nodes };
}
function renderAgendas(){
  var q = state.q.trim().toLowerCase();
  var list = board.agendas.filter(function(a){
    if(state.filter==='decided' && a.status!=='decided') return false;
    if(state.filter==='discussing' && a.status==='decided') return false;
    if(q && (a.title+' '+(a.description||'')).toLowerCase().indexOf(q)<0) return false;
    return true;
  });
  var html = list.map(function(a){
    var nEntries = board.entries.filter(function(x){return x.agendaId===a.id;}).length;
    var nAssign = board.assignments.filter(function(x){return x.agendaId===a.id;}).length;
    var mp = missionProgress(a.id);
    return '<div class="agenda'+(a.id===state.agenda?' selected':'')+'" data-agenda="'+esc(a.id)+'">'+
      '<div class="t">'+esc(a.title)+'</div>'+
      '<div class="row">'+
        (a.status==='decided' ? chip('결정됨','#22c55e') : chip('논의중','var(--accent)'))+
        plainChip(a.mode==='big'?'큰 미션':'빠른 논의')+
        '<span class="spacer"></span><span class="dim">'+fmtShort(a.createdAt)+'</span></div>'+
      '<div class="stats"><span>💬 '+nEntries+'</span><span>👥 '+nAssign+'</span>'+
        (mp.total?'<span>◆ '+mp.finished+'/'+mp.total+'</span>':'')+'</div>'+
      (mp.total?'<div class="mini"><div style="width:'+Math.round(mp.finished/mp.total*100)+'%"></div></div>':'')+
      '</div>';
  }).join('');
  if(!html) html = board.agendas.length
    ? '<div class="empty">조건에 맞는 안건이 없습니다.</div>'
    : '<div class="empty"><div class="big">🗂️</div>아직 안건이 없습니다.<br><span class="dim">＋ 새 안건으로 시작하세요.</span></div>';
  setHTML('agendalist', html);
}

/* 상세 화면: 구조는 안건이 바뀔 때만 다시 그리고, 그 외에는 부분만 갱신 */
var detailFor = undefined;
function renderDetail(){
  var a = board.agendas.filter(function(x){return x.id===state.agenda;})[0] || null;
  if(!a){
    detailFor = null;
    setHTML('agendadetail', '<div class="empty" style="padding:80px 20px"><div class="big">👈</div>'+
      '왼쪽에서 안건을 선택하세요.<br><span class="dim">논의 기록, 배정, 리포트, 결정을 한 화면에서 관리합니다.</span></div>');
    return;
  }
  if(detailFor !== a.id){
    detailFor = a.id; state.editReport = false;
    htmlCache = { agendalist: htmlCache.agendalist };
    el('agendadetail').innerHTML =
      '<div class="card detail-head"><div id="d-head"></div></div>'+
      '<div class="detail-grid">'+
        '<div class="card"><div class="sechead"><h2>논의 기록</h2><span class="dim" id="d-entry-count"></span></div>'+
          '<div class="timeline" id="d-entries"></div>'+
          '<div class="composer"><div class="opts"><select id="entry-agent"></select>'+
            '<select id="entry-stance">'+Object.keys(STANCE).map(function(k){
              return '<option value="'+k+'">'+STANCE[k].label+'</option>'; }).join('')+'</select></div>'+
            '<textarea id="entry-content" placeholder="논의 내용을 입력하세요 (Ctrl+Enter로 등록)"></textarea>'+
            '<div class="row end" style="margin-top:8px"><button class="btn primary" id="btn-create-entry">논의 기록 추가</button></div></div>'+
        '</div>'+
        '<div>'+
          '<div class="card"><div class="sechead"><h2>배정</h2><span class="spacer"></span>'+
            '<button class="btn sm" data-act="distribute">전원에게 배정</button></div><div id="d-assign"></div></div>'+
          '<div class="card"><div class="sechead"><h2>합본 리포트</h2><span class="spacer"></span>'+
            '<button class="btn sm" id="btn-edit-report">편집</button></div>'+
            '<div id="report-view" class="pre"></div>'+
            '<div id="report-editor" class="hidden"><textarea id="report-edit" style="min-height:160px" placeholder="합본 리포트 내용"></textarea>'+
            '<div class="row end" style="margin-top:8px"><button class="btn" id="btn-cancel-report">취소</button>'+
            '<button class="btn primary" id="btn-save-report">저장</button></div></div></div>'+
          '<div class="card"><div class="sechead"><h2>결정 기록</h2></div><div id="d-decision"></div>'+
            '<div id="decision-form"><label>결정</label><input id="decision-input" placeholder="최종 결정">'+
            '<label>결정 이유</label><textarea id="decision-reason" placeholder="결정 이유"></textarea>'+
            '<div class="row end" style="margin-top:10px"><button class="btn primary" id="btn-decide">결정 기록</button></div></div></div>'+
        '</div>'+
      '</div>';
    bindDetail(a.id);
    el('report-edit').value = a.report || '';
    el('decision-input').value = a.decision || '';
    el('decision-reason').value = a.decisionReason || '';
  }

  var mp = missionProgress(a.id);
  setHTML('d-head',
    '<button class="btn sm show-sm" data-act="back" style="margin-bottom:10px">← 안건 목록</button>'+
    '<div class="row" style="align-items:flex-start"><div style="flex:1;min-width:0">'+
      '<h2>'+esc(a.title)+'</h2>'+
      '<div class="row">'+(a.status==='decided'?chip('결정됨','#22c55e'):chip('논의중','var(--accent)'))+
        plainChip(a.mode==='big'?'큰 미션':'빠른 논의')+
        '<span class="dim">생성 '+fmtTime(a.createdAt)+(a.decidedAt?' · 결정 '+fmtTime(a.decidedAt):'')+'</span></div>'+
    '</div><div class="row">'+
      (mp.total?'<button class="btn sm" data-act="open-graph">◆ 그래프 '+mp.finished+'/'+mp.total+'</button>':'')+
      '<button class="btn sm danger" data-act="delete-agenda">삭제</button></div></div>'+
    (a.description?'<p class="pre muted" style="margin:10px 0 0">'+esc(a.description)+'</p>':''));

  // 작성자 선택지 (선택값 보존)
  var sel = el('entry-agent'), prev = sel.value;
  var opts = board.agents.map(function(x){ return '<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>'; }).join('')+
    '<option value="">사람 (직접 입력)</option>';
  if(htmlCache['entry-agent'] !== opts){ htmlCache['entry-agent']=opts; sel.innerHTML=opts; if(prev!==undefined) sel.value=prev; }

  var entries = board.entries.filter(function(x){return x.agendaId===a.id;});
  el('d-entry-count').textContent = entries.length ? entries.length+'개' : '';
  setHTML('d-entries', entries.length ? entries.map(function(x){
    var human = x.authorKind==='human';
    var st = STANCE[x.stance] || { label:x.stance, color:'#94a3b8' };
    return '<div class="entry">'+agentAvatar(x.agentId, human)+'<div class="body">'+
      '<div class="row" style="gap:6px"><span class="who">'+esc(human?'사람':agentName(x.agentId))+'</span>'+
      chip(st.label, st.color)+'<span class="dim">'+fmtShort(x.createdAt)+'</span><span class="spacer"></span>'+
      '<button class="iconbtn" title="삭제" data-del-entry="'+esc(x.id)+'">✕</button></div>'+
      '<div class="pre" style="margin-top:4px">'+esc(x.content)+'</div>'+
      (x.source?'<div class="dim">출처: '+esc(x.source)+'</div>':'')+'</div></div>';
  }).join('') : '<div class="empty">아직 논의 기록이 없습니다.</div>');

  var assigns = board.assignments.filter(function(x){return x.agendaId===a.id;});
  setHTML('d-assign', assigns.length ? assigns.map(function(x){
    var ag = agentById(x.agentId);
    return '<div class="assign">'+avatar(ag?ag.name:'?', ag?ag.color:'#64748b')+
      '<div class="task"><b>'+esc(agentName(x.agentId))+'</b><div class="dim">'+esc(x.task||'-')+'</div></div>'+
      '<select data-assign="'+esc(x.id)+'">'+Object.keys(ASSIGN).map(function(k){
        return '<option value="'+k+'"'+(x.status===k?' selected':'')+'>'+ASSIGN[k].label+'</option>'; }).join('')+'</select>'+
      '<button class="iconbtn" title="배정 삭제" data-del-assign="'+esc(x.id)+'">✕</button></div>';
  }).join('') : '<div class="empty" style="padding:16px">배정이 없습니다.</div>');

  setHTML('report-view', a.report ? esc(a.report) : '<span class="muted">아직 리포트가 없습니다.</span>');
  el('report-view').classList.toggle('hidden', state.editReport);
  el('report-editor').classList.toggle('hidden', !state.editReport);
  el('btn-edit-report').classList.toggle('hidden', state.editReport);
  if(!state.editReport && document.activeElement!==el('report-edit')) el('report-edit').value = a.report || '';

  var decided = a.status==='decided';
  setHTML('d-decision', decided
    ? '<div class="decided"><b>'+esc(a.decision||'(결정 내용 없음)')+'</b>'+
      (a.decisionReason?'<div class="muted pre" style="margin-top:4px">'+esc(a.decisionReason)+'</div>':'')+'</div>'+
      '<div class="row end" style="margin-top:10px"><button class="btn sm" data-act="reopen">논의 재개</button></div>'
    : '');
  el('decision-form').classList.toggle('hidden', decided);
}

/* 상세 영역 위임 이벤트 — 한 번만 등록 */
el('agendadetail').addEventListener('click', function(e){
    var t = e.target.closest('button'); if(!t || !state.agenda) return;
    var agendaId = state.agenda;
    var act = t.dataset.act;
    if(act==='distribute') run('distributeagenda',{agendaId:agendaId},'배정을 추가했습니다');
    if(act==='reopen') run('reopenagenda',{agendaId:agendaId},'논의를 재개했습니다');
    if(act==='back'){ el('tab-board').scrollIntoView({behavior:'smooth', block:'start'}); return; }
    if(act==='open-graph'){ state.mission=agendaId; setTab('graph'); }
    if(act==='delete-agenda' && confirm('이 안건과 관련 기록을 모두 삭제할까요?'))
      run('deleteagenda',{agendaId:agendaId},'안건을 삭제했습니다').then(function(){ state.agenda=null; writeHash(); render(); });
    if(t.dataset.delEntry && confirm('이 논의 기록을 삭제할까요?')) run('deleteentry',{id:t.dataset.delEntry});
    if(t.dataset.delAssign && confirm('이 배정을 삭제할까요?')) run('deleteassignment',{id:t.dataset.delAssign});
});
el('agendadetail').addEventListener('change', function(e){
  if(e.target.dataset.assign) run('updateassignment',{id:e.target.dataset.assign, status:e.target.value},'배정 상태를 바꿨습니다');
});
function bindDetail(agendaId){
  function addEntry(){
    var content = el('entry-content').value.trim();
    if(!content) return toast('내용을 입력하세요', true);
    var agentId = el('entry-agent').value;
    run('createentry', { agendaId:agendaId, agentId:agentId, authorKind: agentId ? 'agent' : 'human',
      stance: el('entry-stance').value, content: content })
      .then(function(){ el('entry-content').value=''; });
  }
  el('btn-create-entry').addEventListener('click', addEntry);
  el('entry-content').addEventListener('keydown', function(e){ if(e.key==='Enter' && (e.ctrlKey||e.metaKey)) addEntry(); });
  el('btn-edit-report').addEventListener('click', function(){ state.editReport=true; renderDetail(); el('report-edit').focus(); });
  el('btn-cancel-report').addEventListener('click', function(){ state.editReport=false; renderDetail(); });
  el('btn-save-report').addEventListener('click', function(){
    run('savereport', { agendaId:agendaId, report: el('report-edit').value }, '리포트를 저장했습니다')
      .then(function(){ state.editReport=false; renderDetail(); });
  });
  el('btn-decide').addEventListener('click', function(){
    if(!el('decision-input').value.trim()) return toast('결정 내용을 입력하세요', true);
    run('decideagenda', { agendaId:agendaId, decision: el('decision-input').value,
      decisionReason: el('decision-reason').value }, '결정을 기록했습니다');
  });
}

function renderGraph(){
  setHTML('graph-legend', Object.keys(STATUS).map(function(k){
    return '<span><span class="d" style="background:'+STATUS[k].color+'"></span>'+STATUS[k].label+'</span>'; }).join(''));
  var withNodes = {};
  board.missionNodes.forEach(function(n){ withNodes[n.agendaId]=true; });
  if(!state.mission || !board.agendas.some(function(a){return a.id===state.mission;})){
    var first = board.agendas.filter(function(a){return withNodes[a.id];})[0] || board.agendas[0];
    state.mission = first ? first.id : null;
  }
  var sel = el('mission-select');
  var opts = board.agendas.map(function(a){
    return '<option value="'+esc(a.id)+'">'+esc(a.title)+(withNodes[a.id]?'':' (그래프 없음)')+'</option>'; }).join('');
  if(htmlCache['mission-select']!==opts){ htmlCache['mission-select']=opts; sel.innerHTML=opts; }
  if(state.mission) sel.value = state.mission;

  var nodes = board.missionNodes.filter(function(n){return n.agendaId===state.mission;});
  var edges = board.missionEdges.filter(function(e){return e.agendaId===state.mission;});
  if(!nodes.length){
    setHTML('graph-summary','');
    el('graphwrap').classList.add('hidden');
    el('graph-legend').classList.add('hidden');
    setHTML('graph-summary', '<div class="empty" style="margin-top:14px"><div class="big">◇</div>'+
      (board.agendas.length?'이 미션에는 그래프가 없습니다.<br><span class="dim">에이전트가 setMissionGraph 액션으로 노드를 설정하면 여기에 그려집니다.</span>'
        :'안건이 없습니다.')+'</div>');
    return;
  }
  el('graphwrap').classList.remove('hidden');
  el('graph-legend').classList.remove('hidden');

  var finished = nodes.filter(function(n){ return ['done','failed','skipped'].indexOf(n.status)>=0; }).length;
  var done = nodes.filter(function(n){return n.status==='done';}).length;
  var failed = nodes.filter(function(n){return n.status==='failed';}).length;
  var missionStatus = finished===nodes.length ? '완료'
    : nodes.some(function(n){return n.status==='reviewing';}) ? '리뷰중'
    : nodes.some(function(n){return n.status==='running';}) ? '진행중' : '대기';
  var starts = nodes.filter(function(n){return n.startedAt;}).map(function(n){return n.startedAt;}).sort();
  var endIso = '';
  if(starts.length && finished===nodes.length){
    endIso = nodes.map(function(n){return n.finishedAt||'';}).sort().pop();
  }
  var pct = Math.round(finished/nodes.length*100);
  function stat(label, value, extra){
    return '<div class="stat"><span class="dim">'+label+'</span><span class="v">'+value+'</span>'+(extra||'')+'</div>'; }
  setHTML('graph-summary', '<div class="stats">'+
    stat('미션 상태', missionStatus) +
    stat('진행률', pct+'%', '<div class="mini"><div style="width:'+pct+'%"></div></div>') +
    stat('끝난 노드', finished+' / '+nodes.length) +
    stat('완료 · 실패', done+' · '+failed) +
    stat('일꾼 / 검증', nodes.filter(function(n){return n.kind==='worker';}).length+' / '+
      nodes.filter(function(n){return n.kind==='verify';}).length) +
    stat('걸린 시간', starts.length ? '<span data-since="'+esc(starts[0])+'"'+(endIso?' data-until="'+esc(endIso)+'"':'')+'></span>' : '-') +
    '</div>');

  // 의존성 깊이로 열 배치
  var depth = {};
  nodes.forEach(function(n){ depth[n.key]=0; });
  for(var i=0;i<nodes.length;i++){
    edges.forEach(function(e){ if(depth[e.to] <= depth[e.from]) depth[e.to] = depth[e.from]+1; });
  }
  var maxDepth = Math.max.apply(null, nodes.map(function(n){return depth[n.key];}));
  var cols = [];
  for(var d=0; d<=maxDepth; d++) cols.push([]);
  nodes.forEach(function(n){ cols[depth[n.key]].push(n); });
  var vertical = el('graphwrap').clientWidth > 0 && el('graphwrap').clientWidth < 640;
  var flipped = el('graph').classList.contains('vertical') !== vertical;
  el('graph').classList.toggle('vertical', vertical);
  if(flipped) delete htmlCache.graph;
  var changed = setHTML('graph', '<svg id="graph-svg"></svg>' + cols.map(function(col){
    return '<div class="col">'+col.map(function(n){
      var s = STATUS[n.status]||STATUS.waiting;
      var ag = agentByName(n.agent);
      var btns = NODE_ACTIONS.filter(function(x){ return x.from.indexOf(n.status)>=0; }).map(function(x){
        return '<button class="btn sm'+(x.primary?' primary':'')+(x.danger?' danger':'')+'" data-node="'+x.act+'" data-key="'+esc(n.key)+'">'+x.label+'</button>';
      }).join('');
      return '<div class="node '+esc(n.status)+'" data-key="'+esc(n.key)+'" style="border-left-color:'+s.color+'">'+
        '<div class="row">'+chip(s.label, s.color)+plainChip(KIND[n.kind]||n.kind)+'</div>'+
        '<div class="t">'+esc(n.title)+'</div>'+
        '<div class="meta"><span>담당</span><span>'+(n.agent?'<b style="color:'+esc(ag&&ag.color||'inherit')+'">'+esc(n.agent)+'</b>':'-')+'</span>'+
        '<span>시간</span><span>'+(n.startedAt?'<span data-since="'+esc(n.startedAt)+'"'+(n.finishedAt?' data-until="'+esc(n.finishedAt)+'"':'')+'></span>':'-')+'</span>'+
        (n.criteria?'<span>기준</span><span>'+esc(n.criteria)+'</span>':'')+
        (n.resultFile?'<span>결과</span><span>'+esc(n.resultFile)+'</span>':'')+
        nodeUsage(n)+'</div>'+
        (btns?'<div class="btns">'+btns+'</div>':'')+'</div>';
    }).join('')+'</div>';
  }).join(''));
  if(changed) requestAnimationFrame(function(){ drawArrows(edges, nodes); });
}
function drawArrows(edges, nodes){
  var wrap = el('graph'), svg = el('graph-svg');
  if(!svg) return;
  var wr = wrap.getBoundingClientRect();
  svg.setAttribute('width', wrap.scrollWidth);
  svg.setAttribute('height', wrap.scrollHeight);
  var cards = {}, status = {};
  nodes.forEach(function(n){ status[n.key]=n.status; });
  wrap.querySelectorAll('.node').forEach(function(c){ cards[c.dataset.key]=c; });
  var paths = '<defs>'+
    '<marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L7,3 L0,6 z" fill="#64748b"/></marker>'+
    '<marker id="arrow-ok" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L7,3 L0,6 z" fill="#22c55e"/></marker>'+
    '</defs>';
  edges.forEach(function(e){
    var a=cards[e.from], b=cards[e.to];
    if(!a||!b) return;
    var ok = status[e.from]==='done';
    var ar=a.getBoundingClientRect(), br=b.getBoundingClientRect();
    var d;
    if(wrap.classList.contains('vertical')){   // 위→아래 배치: 아래쪽 가운데 → 위쪽 가운데
      var vx1=ar.left-wr.left+ar.width/2, vy1=ar.bottom-wr.top;
      var vx2=br.left-wr.left+br.width/2, vy2=br.top-wr.top-2, my=(vy1+vy2)/2;
      d = 'M'+vx1+','+vy1+' C'+vx1+','+my+' '+vx2+','+my+' '+vx2+','+vy2;
    } else {
      var x1=ar.right-wr.left, y1=ar.top-wr.top+ar.height/2;
      var x2=br.left-wr.left-2, y2=br.top-wr.top+br.height/2, mx=(x1+x2)/2;
      d = 'M'+x1+','+y1+' C'+mx+','+y1+' '+mx+','+y2+' '+x2+','+y2;
    }
    paths += '<path d="'+d+
      '" fill="none" stroke="'+(ok?'#22c55e':'#64748b')+'" stroke-width="1.8"'+(ok?'':' stroke-dasharray="5 4"')+
      ' marker-end="url(#'+(ok?'arrow-ok':'arrow')+')"/>';
  });
  svg.innerHTML = paths;
}

function renderAgents(){
  setHTML('agentlist', board.agents.map(function(a){
    var activeAssign = board.assignments.filter(function(x){return x.agentId===a.id && (x.status==='todo'||x.status==='doing');}).length;
    var runningNodes = board.missionNodes.filter(function(n){return n.agent===a.name && (n.status==='running'||n.status==='reviewing');}).length;
    var connected = a.connStatus==='connected';
    var st = a.status || 'idle';
    return '<div class="card"><div class="agent-top">'+avatar(a.name, a.color, true)+
      '<div style="flex:1;min-width:0"><div class="name">'+esc(a.name)+'</div>'+
      '<div class="row" style="gap:4px">'+plainChip(a.role||'-')+
        (connected?chip('연결됨','#22c55e'):chip(a.connStatus||'미연결','#ef4444'))+'</div></div>'+
      (a.role!=='방장'?'<button class="iconbtn" title="에이전트 삭제" data-del-agent="'+esc(a.id)+'">✕</button>':'')+'</div>'+
      '<div class="kv"><span>채널</span><span>'+esc(a.channel||'-')+'</span>'+
      '<span>작업 상태</span><span><select data-agent-status="'+esc(a.id)+'" style="width:auto;padding:2px 6px;font-size:12px">'+
        Object.keys(AGENT_STATUS).concat(AGENT_STATUS[st]?[]:[st]).map(function(k){
          return '<option value="'+esc(k)+'"'+(k===st?' selected':'')+'>'+esc(AGENT_STATUS[k]||k)+'</option>'; }).join('')+'</select></span>'+
      '<span>진행 배정</span><span>'+activeAssign+'건</span>'+
      '<span>진행 노드</span><span>'+runningNodes+'개</span>'+
      (a.note?'<span>메모</span><span>'+esc(a.note)+'</span>':'')+'</div></div>';
  }).join('') || '<div class="empty">에이전트가 없습니다.</div>');
}
function renderConn(){
  setHTML('connectionlist', board.connections.map(function(c){
    var ok = c.status==='connected';
    return '<div class="card"><div class="row"><b style="font-size:15px">'+esc(c.name)+'</b><span class="spacer"></span>'+
      (ok?chip('연결됨','#22c55e'):chip(c.status||'미연결','#ef4444'))+'</div>'+
      '<div class="kv" style="margin-top:8px"><span>종류</span><span>'+esc(c.kind||'-')+'</span>'+
      '<span>위치</span><span>'+esc(c.detail||'-')+'</span>'+
      (c.note?'<span>메모</span><span>'+esc(c.note)+'</span>':'')+'</div></div>';
  }).join('') || '<div class="empty">연결 정보가 없습니다.</div>');
  setHTML('instructionlist', board.instructions.map(function(i){
    return '<div class="card"><div class="row"><b>'+esc(i.title)+'</b>'+
      plainChip(i.channel||'-')+plainChip(i.cycle||'-')+'<span class="spacer"></span>'+
      '<button class="switch'+(i.active?' on':'')+'" title="'+(i.active?'활성 — 눌러서 끄기':'비활성 — 눌러서 켜기')+'" data-toggle-ins="'+esc(i.id)+'"></button>'+
      '<button class="iconbtn" title="지침 삭제" data-del-ins="'+esc(i.id)+'">✕</button></div>'+
      '<div class="pre'+(i.active?'':' muted')+'" style="margin-top:8px">'+esc(i.body||'')+'</div></div>';
  }).join('') || '<div class="empty">지침이 없습니다.</div>');
}

/* ---------- 사용량 ---------- */
var usage = null, usageReq = 0;
state.usageRange = '7d'; state.usageAgent = '';
function fmtNum(n){ return Math.round(n||0).toLocaleString('ko-KR'); }
function fmtCompact(n){ n=n||0;
  if(n>=1e8) return (n/1e8).toFixed(n>=1e9?0:1).replace('.0','')+'억';
  if(n>=1e4) return (n/1e4).toFixed(n>=1e5?0:1).replace('.0','')+'만';
  return fmtNum(n); }
function fmtUsd(v){ return '$'+(v>=100?v.toFixed(0):v>=0.1?v.toFixed(2):v.toFixed(4)); }
function nodeUsage(n){
  var u = board.usageByNode && board.usageByNode[n.agendaId+'|'+n.key];
  if(!u) return '';
  return '<span>사용</span><span>'+fmtCompact(u.totalTokens)+' 토큰'+(u.costUsd?' · '+fmtUsd(u.costUsd):'')+'</span>';
}
/* 모델 색상: 전체 기간 모델 목록(이름순)의 위치로 고정 — 필터가 바뀌어도 색이 바뀌지 않음. 9번째부터는 '기타' */
function modelSlot(model){
  var i = usage ? usage.allModels.indexOf(model) : -1;
  return (i>=0 && i<8) ? i+1 : 0;
}
function modelColor(model){ var k=modelSlot(model); return k ? 'var(--s'+k+')' : 'var(--s-other)'; }
function folded(byModel){
  // 상위 8개 슬롯 밖의 모델은 '기타'로 합침
  var out = {};
  Object.keys(byModel).forEach(function(m){ var k = modelSlot(m) ? m : '기타'; out[k]=(out[k]||0)+byModel[m]; });
  return out;
}
function loadUsage(){
  var req = ++usageReq;
  return api('getusage', { range:state.usageRange, agentId:state.usageAgent||undefined, tzOffsetMin:new Date().getTimezoneOffset() })
    .then(function(u){ if(req!==usageReq) return; usage=u; renderUsage(); })
    .catch(function(e){ console.error(e); });
}
function renderUsage(){
  if(!usage || !board) return;
  var ag = el('usage-agent');
  var aopts = '<option value="">에이전트 전체</option>'+board.agents.map(function(a){
    return '<option value="'+esc(a.id)+'">'+esc(a.name)+'</option>'; }).join('');
  if(htmlCache['usage-agent']!==aopts){ htmlCache['usage-agent']=aopts; ag.innerHTML=aopts; }
  ag.value = state.usageAgent;
  var fopts = board.agents.map(function(a){ return '<option value="'+esc(a.id)+'">'+esc(a.name)+'</option>'; }).join('');
  if(htmlCache['uf-agent']!==fopts){ htmlCache['uf-agent']=fopts; el('uf-agent').innerHTML=fopts; }
  setHTML('uf-models', usage.allModels.map(function(m){ return '<option value="'+esc(m)+'">'; }).join(''));

  renderWindows();
  if(!usage.totalRecords){
    setHTML('usage-body', '<div class="empty" style="padding:40px 20px"><div class="big">📊</div>'+
      '아직 사용량 기록이 없습니다.<br><span class="dim">에이전트가 CLI 실행 후 recordusage 액션으로 모델·토큰을 기록하면 여기에 모입니다.</span>'+
      '<code class="snip">curl -X POST '+esc(location.origin)+'/api/action/recordusage -H &quot;Content-Type: application/json&quot; '+
      '-d &#39;{&quot;agent&quot;:&quot;Claude&quot;,&quot;model&quot;:&quot;claude-opus-5-5&quot;,&quot;inputTokens&quot;:12000,&quot;outputTokens&quot;:3400,&quot;costUsd&quot;:0.21}&#39;'+
      '</code></div>');
    return;
  }
  var t = usage.totals;
  function stat(label, value, sub){
    return '<div class="stat"><span class="dim">'+label+'</span><span class="v">'+value+'</span>'+(sub?'<span class="dim">'+sub+'</span>':'')+'</div>'; }
  var html = '<div class="stats" style="margin-top:0">'+
    stat('총 토큰', fmtCompact(t.totalTokens), fmtNum(t.totalTokens)) +
    stat('입력', fmtCompact(t.inputTokens), t.cacheTokens?'캐시 '+fmtCompact(t.cacheTokens)+' 별도':'') +
    stat('출력', fmtCompact(t.outputTokens)) +
    stat('호출', fmtNum(t.calls)+'회', usage.models.length+'개 모델') +
    stat('비용', t.costCalls?fmtUsd(t.costUsd):'-', t.costCalls?(t.costCalls<t.calls?'기록된 '+t.costCalls+'/'+t.calls+'건 기준':'전체 기록 기준'):'비용 미기록') +
    '</div>';

  if(!t.calls){
    html += '<div class="empty">이 기간·조건에는 기록이 없습니다.</div>';
    setHTML('usage-body', html); return;
  }

  // 일별 차트 + 범례
  var legendModels = usage.models.map(function(m){ return modelSlot(m.model)?m.model:'기타'; })
    .filter(function(m,i,a){ return a.indexOf(m)===i; });
  html += '<div class="card"><div class="sechead"><h2>일별 토큰 사용량</h2><span class="dim">모델별 누적 · '+
    (usage.range==='all'?'최근 30일':usage.days.length+'일')+'</span></div>'+
    (legendModels.length>1?'<div class="legend2">'+legendModels.map(function(m){
      return '<span><span class="sw" style="background:'+(m==='기타'?'var(--s-other)':modelColor(m))+'"></span>'+esc(m)+'</span>'; }).join('')+'</div>':'')+
    '<div class="chartbox" id="usage-chart"></div></div>';

  // 모델별 표 (차트의 표 보기 역할도 함)
  var maxTotal = Math.max.apply(null, usage.models.map(function(m){ return m.totalTokens; }).concat([1]));
  html += '<div class="card"><div class="sechead"><h2>모델별 합계</h2></div><div class="tblwrap"><table class="tbl"><thead><tr>'+
    '<th>모델</th><th class="n">호출</th><th class="n">입력</th><th class="n">출력</th><th class="n">캐시</th><th class="n">총 토큰</th><th>비중</th><th class="n">호출당 평균</th><th class="n">비용</th>'+
    '</tr></thead><tbody>'+usage.models.map(function(m){
      var pct = t.totalTokens ? m.totalTokens/t.totalTokens*100 : 0;
      return '<tr><td><span class="row" style="gap:8px;flex-wrap:nowrap"><span class="sw" style="background:'+modelColor(m.model)+'"></span><b>'+esc(m.model)+'</b></span></td>'+
        '<td class="n">'+fmtNum(m.calls)+'</td><td class="n">'+fmtNum(m.inputTokens)+'</td><td class="n">'+fmtNum(m.outputTokens)+'</td>'+
        '<td class="n">'+fmtNum(m.cacheTokens)+'</td><td class="n"><b>'+fmtNum(m.totalTokens)+'</b></td>'+
        '<td><div class="share"><div class="track"><div style="width:'+(m.totalTokens/maxTotal*100)+'%;background:'+modelColor(m.model)+'"></div></div>'+
        '<span class="dim" style="width:42px;text-align:right">'+pct.toFixed(pct<10?1:0)+'%</span></div></td>'+
        '<td class="n">'+fmtCompact(m.totalTokens/m.calls)+'</td>'+
        '<td class="n">'+(m.costCalls?fmtUsd(m.costUsd):'<span class="dim">-</span>')+'</td></tr>';
    }).join('')+'</tbody></table></div></div>';

  // 에이전트별 모델 구성
  html += '<div class="card"><div class="sechead"><h2>에이전트별 모델 구성</h2></div><div class="tblwrap"><table class="tbl"><thead><tr>'+
    '<th>에이전트</th><th>모델 구성</th><th class="n">호출</th><th class="n">총 토큰</th><th class="n">비용</th></tr></thead><tbody>'+
    usage.agents.map(function(a){
      var agent = agentById(a.agentId);
      var mods = Object.keys(a.models).sort(function(x,y){ return a.models[y]-a.models[x]; });
      return '<tr><td><span class="row" style="gap:8px;flex-wrap:nowrap">'+avatar(a.agent, agent?agent.color:'#64748b')+'<b>'+esc(a.agent)+'</b></span></td>'+
        '<td><div class="stackbar">'+mods.map(function(m){
          return '<div title="'+esc(m)+': '+fmtNum(a.models[m])+' 토큰" style="flex:'+a.models[m]+';background:'+modelColor(m)+'"></div>'; }).join('')+'</div>'+
        '<div class="dim" style="margin-top:4px">'+mods.map(function(m){
          return esc(m)+' '+Math.round(a.models[m]/a.totalTokens*100)+'%'; }).join(' · ')+'</div></td>'+
        '<td class="n">'+fmtNum(a.calls)+'</td><td class="n"><b>'+fmtNum(a.totalTokens)+'</b></td>'+
        '<td class="n">'+(a.costCalls?fmtUsd(a.costUsd):'<span class="dim">-</span>')+'</td></tr>';
    }).join('')+'</tbody></table></div></div>';

  // 최근 기록
  html += '<div class="card"><div class="sechead"><h2>최근 기록</h2><span class="dim">최근 '+usage.recent.length+'건</span></div><div class="tblwrap"><table class="tbl"><thead><tr>'+
    '<th>시각</th><th>에이전트</th><th>모델</th><th class="n">입력</th><th class="n">출력</th><th class="n">비용</th><th>안건·노드</th><th></th></tr></thead><tbody>'+
    usage.recent.map(function(u){
      var ag2 = board.agendas.filter(function(a){ return a.id===u.agendaId; })[0];
      return '<tr><td class="dim">'+fmtShort(u.at)+'</td><td>'+esc(u.agent||'-')+'</td>'+
        '<td><span class="row" style="gap:6px;flex-wrap:nowrap"><span class="sw" style="background:'+modelColor(u.model)+'"></span>'+esc(u.model)+'</span></td>'+
        '<td class="n">'+fmtNum(u.inputTokens)+'</td><td class="n">'+fmtNum(u.outputTokens)+'</td>'+
        '<td class="n">'+(typeof u.costUsd==='number'?fmtUsd(u.costUsd):'<span class="dim">-</span>')+'</td>'+
        '<td class="dim">'+esc(ag2?ag2.title:'')+(u.nodeKey?' · '+esc(u.nodeKey):'')+'</td>'+
        '<td><button class="iconbtn" title="기록 삭제" data-del-usage="'+esc(u.id)+'">✕</button></td></tr>';
    }).join('')+'</tbody></table></div></div>';

  if(setHTML('usage-body', html) || !el('usage-chart').firstChild) drawUsageChart();
}
var WDAY = ['일','월','화','수','목','금','토'];
function fmtReset(iso){ var d=new Date(iso); return WDAY[d.getDay()]+' '+pad(d.getHours())+':'+pad(d.getMinutes()); }
function pctColor(p){ return p>=95 ? 'var(--bad)' : p>=80 ? 'var(--warn)' : 'var(--accent)'; }
function meter(p, sub){
  if(p===null || p===undefined) return '<div class="line">'+(sub||'한도 미설정')+'</div>';
  var label = p>=100 ? '⚠ 한도 초과' : p>=95 ? '⚠ 한도 임박' : p>=80 ? '주의' : '';
  return '<div class="meter"><div style="width:'+Math.min(100,p)+'%;background:'+pctColor(p)+'"></div></div>'+
    '<div class="row" style="gap:6px"><b>'+(p<10?p.toFixed(1):Math.round(p))+'%</b>'+
    (label?'<span style="color:'+pctColor(p)+';font-size:12px;font-weight:700">'+label+'</span>':'')+
    '<span class="spacer"></span><span class="dim">'+(sub||'')+'</span></div>';
}
function windowKey(w){ return w.id || ('auto:'+w.label); }
function renderWindows(){
  var ws = usage.windows || [];
  if(!ws.length){ setHTML('usage-windows',''); return; }
  setHTML('usage-windows', '<div class="sechead"><h2>세션 · 주간 사용량</h2><span class="dim hide-sm">모델(그룹)마다 재설정 기준이 따로 계산됩니다</span></div>'+
    '<div class="lim-grid">'+ws.map(function(w){
    var s = w.session, wk = w.week;
    var src = (s.source==='reported' || wk.percentSource==='reported') ? chip('CLI 보고','#22c55e') : plainChip('기록 기준');
    var sLine = s.active
      ? '재설정 <b data-countdown="'+esc(s.end)+'"></b> 후 · '+fmtReset(s.end)
      : '활성 세션 없음 · 다음 사용 때 '+w.sessionHours+'시간 창 시작';
    var wLine = wk.end ? '재설정 <b data-countdown="'+esc(wk.end)+'"></b> 후 · '+fmtReset(wk.end) : '최근 7일 · 재설정 시각 미설정';
    var delta = '';
    if(wk.prevTotalTokens>0){
      var dp = (wk.totalTokens-wk.prevTotalTokens)/wk.prevTotalTokens*100;
      delta = '지난 주기 대비 '+(dp>=0?'+':'')+Math.round(dp)+'%';
    }
    return '<div class="card" style="margin:0"><div class="row" style="flex-wrap:nowrap">'+
      w.models.map(function(m){ return '<span class="sw" style="background:'+modelColor(m)+'"></span>'; }).join('')+
      '<b style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(w.label)+'</b>'+src+'<span class="spacer"></span>'+
      '<button class="btn sm" data-edit-lim="'+esc(windowKey(w))+'">설정</button></div>'+
      (w.models.length>1?'<div class="dim" style="margin-top:2px">'+esc(w.models.join(', '))+'</div>':'')+
      '<div class="lim-two">'+
        '<div class="lim-b"><div class="dim">세션 · '+w.sessionHours+'시간</div>'+
          '<div class="v">'+fmtCompact(s.totalTokens)+'<small>토큰 · '+s.calls+'회</small></div>'+
          meter(s.percent, w.sessionLimit?'한도 '+fmtCompact(w.sessionLimit):'')+'<div class="line">'+sLine+'</div></div>'+
        '<div class="lim-b"><div class="dim">주간</div>'+
          '<div class="v">'+fmtCompact(wk.totalTokens)+'<small>토큰 · '+wk.calls+'회</small></div>'+
          meter(wk.percent, w.weeklyLimit?'한도 '+fmtCompact(w.weeklyLimit):'')+'<div class="line">'+wLine+'</div>'+
          (delta||wk.costCalls?'<div class="line">'+[delta, wk.costCalls?'비용 '+fmtUsd(wk.costUsd):''].filter(Boolean).join(' · ')+'</div>':'')+'</div>'+
      '</div></div>';
  }).join('')+'</div>');
}
function openLimitForm(w){
  state.limEdit = w;
  el('lim-form').classList.remove('hidden');
  el('lim-form-title').textContent = w ? (w.id ? '한도 설정 · '+w.label : '한도 설정 · '+w.label+' (새 그룹)') : '새 한도 그룹';
  el('lf-label').value = w ? w.label : '';
  el('lf-models').value = w ? w.models.join(', ') : '';
  el('lf-hours').value = w ? w.sessionHours : 5;
  el('lf-slimit').value = w && w.sessionLimit ? w.sessionLimit : '';
  el('lf-wlimit').value = w && w.weeklyLimit ? w.weeklyLimit : '';
  var anchor = w && (w.weeklyResetAt || (w.week && w.week.end));
  if(anchor){ var d=new Date(anchor); el('lf-wday').value=String(d.getDay()); el('lf-wtime').value=pad(d.getHours())+':'+pad(d.getMinutes()); }
  else { el('lf-wday').value=''; el('lf-wtime').value='00:00'; }
  el('btn-del-lim').classList.toggle('hidden', !(w && w.id));
  el('lim-form').scrollIntoView({behavior:'smooth', block:'nearest'});
}
function nextWeekday(day, hhmm){
  var p = hhmm.split(':'), d = new Date();
  d.setHours(+p[0]||0, +p[1]||0, 0, 0);
  var add = (day - d.getDay() + 7) % 7;
  d.setDate(d.getDate()+add);
  if(d.getTime() <= Date.now()) d.setDate(d.getDate()+7);
  return d.toISOString();
}
function niceMax(v){
  if(v<=0) return 1;
  var p = Math.pow(10, Math.floor(Math.log10(v))), f = v/p;
  var steps=[1,1.5,2,2.5,3,4,5,6,8,10];
  for(var i=0;i<steps.length;i++) if(f<=steps[i]) return steps[i]*p;
  return 10*p;
}
function drawUsageChart(){
  var box = el('usage-chart'); if(!box || !usage) return;
  var W = Math.max(320, box.clientWidth), H = 260, padL = 48, padR = 8, padT = 10, padB = 26;
  var days = usage.days;
  var stacks = days.map(function(d){ return folded(d.byModel); });
  var order = usage.allModels.filter(function(m){ return modelSlot(m); }).concat(['기타']);
  var maxV = niceMax(Math.max.apply(null, days.map(function(d){ return d.totalTokens; }).concat([0]))/4)*4; // 눈금 4칸이 깔끔한 값이 되도록
  var iw = W-padL-padR, ih = H-padT-padB, slot = iw/days.length;
  var bw = Math.max(4, Math.min(36, slot*0.62));
  function y(v){ return padT + ih - v/maxV*ih; }
  var svg = '<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none" style="height:'+H+'px"><g class="grid">';
  var ticks = [0, .25, .5, .75, 1];
  ticks.forEach(function(tk){ svg += '<line x1="'+padL+'" x2="'+(W-padR)+'" y1="'+y(maxV*tk)+'" y2="'+y(maxV*tk)+'"/>'; });
  svg += '</g><g class="axis">';
  ticks.forEach(function(tk){ svg += '<text x="'+(padL-8)+'" y="'+(y(maxV*tk)+4)+'" text-anchor="end">'+fmtCompact(maxV*tk)+'</text>'; });
  var every = Math.ceil(days.length/10);
  days.forEach(function(d,i){
    if(i%every && i!==days.length-1) return;
    var p = d.day.split('-');
    svg += '<text x="'+(padL+slot*i+slot/2)+'" y="'+(H-8)+'" text-anchor="middle">'+(+p[1])+'/'+(+p[2])+'</text>';
  });
  svg += '</g>';
  days.forEach(function(d,i){
    var cx = padL+slot*i+slot/2, x = cx-bw/2, base = y(0);
    var segs = order.filter(function(m){ return stacks[i][m]>0; });
    segs.forEach(function(m, j){
      var h = stacks[i][m]/maxV*ih;
      var gap = j>0 ? 2 : 0;              // 세그먼트 사이 2px 간격
      var top = base - h, hh = Math.max(0, h-gap);
      var color = m==='기타' ? 'var(--s-other)' : modelColor(m);
      if(j===segs.length-1 && hh>4){       // 맨 위 세그먼트만 4px 둥근 끝
        var r = Math.min(4, bw/2);
        svg += '<path fill="'+color+'" d="M'+x+','+(top+hh)+' V'+(top+r)+' Q'+x+','+top+' '+(x+r)+','+top+
          ' H'+(x+bw-r)+' Q'+(x+bw)+','+top+' '+(x+bw)+','+(top+r)+' V'+(top+hh)+' Z""/>';
      } else if(hh>0){
        svg += '<rect fill="'+color+'" x="'+x+'" y="'+top+'" width="'+bw+'" height="'+hh+'"/>';
      }
      base = top;
    });
    svg += '<rect class="col-hit" data-i="'+i+'" x="'+(padL+slot*i)+'" y="'+padT+'" width="'+slot+'" height="'+ih+'"/>';
  });
  svg += '</svg><div class="tip hidden" id="usage-tip"></div>';
  box.innerHTML = svg;
  box.onmousemove = function(e){
    var hit = e.target.closest && e.target.closest('.col-hit'), tip = el('usage-tip');
    if(!hit){ tip.classList.add('hidden'); return; }
    var i = +hit.dataset.i, d = days[i], st = stacks[i];
    var p = d.day.split('-');
    var rows = order.filter(function(m){ return st[m]>0; }).reverse().map(function(m){
      return '<div class="r"><span class="sw" style="background:'+(m==='기타'?'var(--s-other)':modelColor(m))+'"></span>'+esc(m)+'<b>'+fmtNum(st[m])+'</b></div>'; }).join('');
    tip.innerHTML = '<div style="font-weight:700;margin-bottom:4px">'+(+p[1])+'월 '+(+p[2])+'일 · '+d.calls+'회</div>'+
      (rows || '<div class="dim">기록 없음</div>')+
      (rows?'<div class="r" style="border-top:1px solid var(--line);margin-top:4px;padding-top:4px">합계<b>'+fmtNum(d.totalTokens)+'</b></div>':'');
    tip.classList.remove('hidden');
    var br = box.getBoundingClientRect();
    var left = e.clientX - br.left + 14;
    if(left + tip.offsetWidth > br.width) left = e.clientX - br.left - tip.offsetWidth - 14;
    tip.style.left = Math.max(0,left)+'px'; tip.style.top = Math.max(0, e.clientY - br.top - 20)+'px';
  };
  box.onmouseleave = function(){ el('usage-tip').classList.add('hidden'); };
}

/* ---------- 이벤트 ---------- */
document.querySelectorAll('nav button').forEach(function(b){
  b.addEventListener('click', function(){ setTab(b.dataset.tab); });
});
el('agendalist').addEventListener('click', function(e){
  var card = e.target.closest('[data-agenda]');
  if(card){ state.agenda = card.dataset.agenda; writeHash(); render();
    if(window.innerWidth <= 860) el('agendadetail').scrollIntoView({behavior:'smooth', block:'start'}); }
});
el('agenda-search').addEventListener('input', function(){ state.q=this.value; renderAgendas(); });
el('agenda-filter').addEventListener('click', function(e){
  var b=e.target.closest('button'); if(!b) return;
  state.filter=b.dataset.v;
  this.querySelectorAll('button').forEach(function(x){ x.classList.toggle('on', x===b); });
  renderAgendas();
});
el('new-mode').addEventListener('click', function(e){
  var b=e.target.closest('button'); if(!b) return;
  state.newMode=b.dataset.v;
  this.querySelectorAll('button').forEach(function(x){ x.classList.toggle('on', x===b); });
});
function toggleNew(show){
  el('new-agenda-card').classList.toggle('hidden', !show);
  if(show) el('new-title').focus();
}
el('btn-toggle-new').addEventListener('click', function(){ toggleNew(el('new-agenda-card').classList.contains('hidden')); });
el('btn-cancel-new').addEventListener('click', function(){ toggleNew(false); });
function createAgenda(){
  if(!el('new-title').value.trim()) return toast('제목을 입력하세요', true);
  run('createagenda', { title: el('new-title').value.trim(), description: el('new-desc').value, mode: state.newMode }, '안건을 추가했습니다')
    .then(function(a){ state.agenda=a.id; el('new-title').value=''; el('new-desc').value=''; toggleNew(false); writeHash(); render(); });
}
el('btn-create-agenda').addEventListener('click', createAgenda);
el('new-title').addEventListener('keydown', function(e){ if(e.key==='Enter') createAgenda(); if(e.key==='Escape') toggleNew(false); });

el('mission-select').addEventListener('change', function(){ state.mission=this.value; writeHash(); renderGraph(); });
el('graph').addEventListener('click', function(e){
  var b = e.target.closest('[data-node]');
  if(!b || !state.mission) return;
  if(b.dataset.node==='failNode' && !confirm('이 노드를 실패로 표시할까요?')) return;
  run(b.dataset.node, { agendaId:state.mission, key:b.dataset.key });
});

el('agentlist').addEventListener('change', function(e){
  if(e.target.dataset.agentStatus) run('updateagent',{id:e.target.dataset.agentStatus, status:e.target.value},'작업 상태를 바꿨습니다');
});
el('agentlist').addEventListener('click', function(e){
  var b=e.target.closest('[data-del-agent]');
  if(b && confirm('이 에이전트를 삭제할까요?')) run('deleteagent',{id:b.dataset.delAgent},'에이전트를 삭제했습니다');
});
el('btn-create-agent').addEventListener('click', function(){
  if(!el('agent-name').value.trim()) return toast('이름을 입력하세요', true);
  run('createagent', { name: el('agent-name').value.trim(), role: el('agent-role').value || '일꾼',
    channel: el('agent-channel').value, color: el('agent-color').value, connStatus:'connected' }, '에이전트를 추가했습니다')
    .then(function(){ el('agent-name').value=''; el('agent-role').value=''; el('agent-channel').value=''; });
});

el('instructionlist').addEventListener('click', function(e){
  var t=e.target.closest('[data-toggle-ins]');
  if(t){ var ins=board.instructions.filter(function(i){return i.id===t.dataset.toggleIns;})[0];
    if(ins) run('updateinstruction',{id:ins.id, active:!ins.active}, ins.active?'지침을 껐습니다':'지침을 켰습니다'); }
  var d=e.target.closest('[data-del-ins]');
  if(d && confirm('이 지침을 삭제할까요?')) run('deleteinstruction',{id:d.dataset.delIns},'지침을 삭제했습니다');
});
el('btn-create-ins').addEventListener('click', function(){
  if(!el('ins-title').value.trim()) return toast('제목을 입력하세요', true);
  run('createinstruction', { title: el('ins-title').value.trim(), body: el('ins-body').value,
    channel: el('ins-channel').value, cycle: el('ins-cycle').value, active:true }, '지침을 추가했습니다')
    .then(function(){ ['ins-title','ins-body','ins-channel','ins-cycle'].forEach(function(id){ el(id).value=''; }); });
});

el('usage-range').addEventListener('click', function(e){
  var b=e.target.closest('button'); if(!b) return;
  state.usageRange=b.dataset.v;
  this.querySelectorAll('button').forEach(function(x){ x.classList.toggle('on', x===b); });
  loadUsage();
});
el('usage-agent').addEventListener('change', function(){ state.usageAgent=this.value; loadUsage(); });
el('btn-toggle-usage-form').addEventListener('click', function(){ el('usage-form').classList.toggle('hidden'); });
el('btn-cancel-usage').addEventListener('click', function(){ el('usage-form').classList.add('hidden'); });
el('btn-add-usage').addEventListener('click', function(){
  if(!el('uf-model').value.trim()) return toast('모델을 입력하세요', true);
  run('recordusage', { agentId: el('uf-agent').value, model: el('uf-model').value.trim(),
    inputTokens: el('uf-in').value, outputTokens: el('uf-out').value, cacheReadTokens: el('uf-cache').value,
    costUsd: el('uf-cost').value, source:'manual' }, '사용량을 기록했습니다')
    .then(function(){ ['uf-in','uf-out','uf-cache','uf-cost'].forEach(function(id){ el(id).value=''; }); });
});
el('usage-windows').addEventListener('click', function(e){
  var b=e.target.closest('[data-edit-lim]'); if(!b || !usage) return;
  openLimitForm(usage.windows.filter(function(w){ return windowKey(w)===b.dataset.editLim; })[0]);
});
el('btn-new-lim').addEventListener('click', function(){ openLimitForm(null); });
el('btn-cancel-lim').addEventListener('click', function(){ el('lim-form').classList.add('hidden'); state.limEdit=null; });
el('btn-save-lim').addEventListener('click', function(){
  var w = state.limEdit, wday = el('lf-wday').value;
  var body = { label: el('lf-label').value, models: el('lf-models').value,
    sessionHours: el('lf-hours').value || 5, sessionLimit: el('lf-slimit').value, weeklyLimit: el('lf-wlimit').value,
    weeklyResetAt: wday==='' ? '' : nextWeekday(+wday, el('lf-wtime').value || '00:00') };
  if(w && w.id) body.id = w.id;
  if(!String(body.models).trim()) return toast('모델을 입력하세요', true);
  api('setlimitgroup', body).then(function(){ toast('한도 설정을 저장했습니다'); el('lim-form').classList.add('hidden'); state.limEdit=null; loadUsage(); })
    .catch(function(e){ toast(e.message, true); });
});
el('btn-del-lim').addEventListener('click', function(){
  var w = state.limEdit; if(!w || !w.id || !confirm('이 한도 그룹을 삭제할까요? (기록은 그대로 남습니다)')) return;
  api('deletelimitgroup', { id:w.id }).then(function(){ toast('그룹을 삭제했습니다'); el('lim-form').classList.add('hidden'); state.limEdit=null; loadUsage(); })
    .catch(function(e){ toast(e.message, true); });
});
el('usage-body').addEventListener('click', function(e){
  var b=e.target.closest('[data-del-usage]');
  if(b && confirm('이 사용량 기록을 삭제할까요?')) run('deleteusage',{id:b.dataset.delUsage},'기록을 삭제했습니다');
});

var resizeTimer = null;
window.addEventListener('resize', function(){
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(function(){
    if(board && state.tab==='graph'){ delete htmlCache.graph; renderGraph(); }
    if(usage && state.tab==='usage') drawUsageChart();
  }, 150);
});

readHash();
setTab(state.tab);
window.addEventListener('hashchange', function(){ readHash(); setTab(state.tab); });
refresh();
setInterval(refresh, 4000);   // 4초마다 자동 갱신 (같은 내용이면 DOM을 건드리지 않음)
setInterval(tick, 1000);      // 감지 카운트다운·경과 시간 1초 단위
</script>
</body>
</html>`;

/* ---------------- HTTP 서버 ---------------- */

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/board') {
    sendJson(res, 200, boardView());
    return;
  }
  const m = url.pathname.match(/^\/api\/action\/([A-Za-z]+)$/);
  if (req.method === 'POST' && m) {
    const name = m[1];
    if (!Object.prototype.hasOwnProperty.call(actions, name)) {
      sendJson(res, 404, { error: '알 수 없는 액션: ' + name });
      return;
    }
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      let body = {};
      if (raw.trim()) {
        try { body = JSON.parse(raw); } catch (e) {
          sendJson(res, 400, { error: 'JSON 본문이 올바르지 않습니다' });
          return;
        }
      }
      try {
        const result = actions[name](body || {});
        if (name !== 'getboard' && name !== 'getusage') saveBoard(db);
        sendJson(res, 200, result === undefined ? { ok: true } : result);
      } catch (e) {
        sendJson(res, e.status || 500, { error: e.message });
      }
    });
    return;
  }
  sendJson(res, 404, { error: '찾을 수 없습니다: ' + req.method + ' ' + url.pathname });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log('에이전트 연결 공간: http://localhost:' + PORT +
      ' (데이터: ' + DATA_FILE + ')');
  });
}
module.exports = { server, actions, seedBoard };
