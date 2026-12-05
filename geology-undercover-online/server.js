/* 地质卧底 · 谁是卧底 —— 联机版 服务端
   零额外依赖（仅需 ws），负责静态托管 + WebSocket 房间同步。
   本地：node server.js
   云端：部署到 Render / Railway / Glitch 等（监听 process.env.PORT）
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const WORDS = require('./public/words');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.resolve(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.ico': 'image/x-icon', '.jpg': 'image/jpeg'
};

/* ---------- 工具 ---------- */
function shuffle(arr){ const a = arr.slice(); for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
function genId(){ return crypto.randomBytes(9).toString('base64url'); }
function genCode(){
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 去掉易混淆字符
  let c = ''; for(let i=0;i<5;i++) c += chars[Math.floor(Math.random()*chars.length)];
  return c;
}
function sanitizeName(name){
  const s = String(name || '').trim().slice(0, 12);
  return s || '玩家';
}

/* ---------- 房间 ---------- */
const rooms = new Map();

function createRoom(name){
  const code = genCode();
  const hostId = genId();
  const room = {
    code,
    players: [ { id: hostId, name: sanitizeName(name), isHost: true, connected: true,
                 ready: false, word: null, isUndercover: false, alive: true, ws: null } ],
    phase: 'lobby',        // lobby | deal | describe | vote | result | end
    round: 1,
    category: '全部',
    undercoverCount: 1,
    pair: null,
    votes: {},             // 投票者 id -> 目标 id（保密）
    lastResult: null,
    winner: null
  };
  rooms.set(code, room);
  return { room, hostId };
}

function locate(ws){
  if(!ws.roomCode) return {};
  const room = rooms.get(ws.roomCode);
  if(!room) return {};
  const player = room.players.find(p => p.id === ws.playerId);
  return { room, player };
}

function attach(ws, code, playerId){
  ws.roomCode = code; ws.playerId = playerId;
  const room = rooms.get(code);
  const p = room && room.players.find(x => x.id === playerId);
  if(p){ p.ws = ws; p.connected = true; }
}

function ensureHost(room){
  const host = room.players.find(p => p.isHost);
  if(host && host.connected) return;
  room.players.forEach(p => p.isHost = false);
  const next = room.players.find(p => p.connected);
  if(next) next.isHost = true;
}

/* ---------- 个性化状态 ---------- */
function stateFor(room, playerId){
  const me = room.players.find(p => p.id === playerId);
  if(!me) return null;
  const reveal = room.phase === 'end';
  return {
    t: 'state',
    phase: room.phase,
    round: room.round,
    code: room.code,
    category: room.category,
    undercoverCount: room.undercoverCount,
    winner: room.winner,
    lastResult: room.lastResult,
    pairCat: room.pair ? room.pair.cat : null,
    totalPlayers: room.players.length,
    aliveCount: room.players.filter(p => p.alive).length,
    readyCount: room.players.filter(p => p.ready).length,
    votedCount: Object.keys(room.votes).length,
    me: {
      id: me.id, name: me.name, isHost: me.isHost, alive: me.alive, connected: me.connected,
      word: me.word, isUndercover: me.isUndercover,
      cat: room.pair ? room.pair.cat : null,
      ready: me.ready,
      voted: !!room.votes[me.id]
    },
    players: room.players.map(p => ({
      id: p.id, name: p.name, isHost: p.isHost, alive: p.alive, connected: p.connected, ready: p.ready,
      word: reveal ? p.word : undefined,
      isUndercover: reveal ? p.isUndercover : undefined
    }))
  };
}

function broadcast(room){
  if(!room) return;
  room.players.forEach(p => {
    if(p.ws && p.ws.readyState === 1){
      const s = stateFor(room, p.id);
      if(s) p.ws.send(JSON.stringify(s));
    }
  });
}

function sendErr(ws, message){ try{ ws.send(JSON.stringify({ t:'error', message })); }catch(e){} }

/* ---------- 投票结算 ---------- */
function resolveVotes(room){
  const alive = room.players.filter(p => p.alive);
  const tally = {};
  alive.forEach(p => { const t = room.votes[p.id]; if(t) tally[t] = (tally[t]||0)+1; });
  const max = Math.max(0, ...Object.values(tally));
  const top = alive.filter(p => (tally[p.id]||0) === max);
  const votes = Object.entries(tally)
    .map(([id,c]) => ({ name: (room.players.find(p=>p.id===id)||{}).name || '?', count: c }))
    .sort((a,b) => b.count - a.count);

  let eliminated = null, tie = false;
  if(max > 0 && top.length === 1) eliminated = top[0];
  else if(max > 0 && top.length > 1) tie = true;

  if(!eliminated){
    room.lastResult = { tie: true, votes };
    room.phase = 'result';
  } else {
    eliminated.alive = false;
    room.lastResult = { tie: false, eliminatedId: eliminated.id, eliminatedName: eliminated.name,
                        wasUndercover: eliminated.isUndercover, votes };
    const spiesLeft = room.players.filter(p => p.isUndercover && p.alive).length;
    const civsLeft = room.players.filter(p => !p.isUndercover && p.alive).length;
    if(spiesLeft === 0){ room.winner = '平民'; room.phase = 'end'; }
    else if(spiesLeft >= civsLeft){ room.winner = '卧底'; room.phase = 'end'; }
    else room.phase = 'result';
  }
  room.votes = {};
  broadcast(room);
}

/* ---------- 消息处理 ---------- */
function handle(ws, msg){
  switch(msg.t){
    case 'create': {
      if(ws.playerId) return;
      const { room, hostId } = createRoom(msg.name);
      attach(ws, room.code, hostId);
      broadcast(room);
      break;
    }
    case 'join': {
      if(ws.playerId) return;
      const code = String(msg.code || '').toUpperCase().trim();
      const room = rooms.get(code);
      if(!room) return sendErr(ws, '房间不存在，请核对房间号');
      if(room.phase !== 'lobby') return sendErr(ws, '游戏已开始，无法加入');
      if(room.players.filter(x => x.connected).length >= 12) return sendErr(ws, '房间已满（最多 12 人）');
      const id = genId();
      room.players.push({ id, name: sanitizeName(msg.name), isHost: false, connected: true,
                          ready: false, word: null, isUndercover: false, alive: true, ws: null });
      attach(ws, code, id);
      broadcast(room);
      break;
    }
    case 'rejoin': {
      if(ws.playerId) return;
      const code = String(msg.code || '').toUpperCase().trim();
      const room = rooms.get(code);
      if(!room) return sendErr(ws, '房间不存在');
      const p = room.players.find(x => x.id === msg.playerId);
      if(!p) return sendErr(ws, '玩家不存在，请重新加入');
      attach(ws, code, p.id);
      broadcast(room);
      break;
    }
    case 'setConfig': {
      const { room, player } = locate(ws); if(!room || !player || !player.isHost) return;
      if(room.phase !== 'lobby') return;
      if(['全部','矿物学','岩石学','构造学'].includes(msg.category)) room.category = msg.category;
      const max = Math.max(1, Math.floor((room.players.length - 1) / 2));
      if(msg.undercoverCount != null){
        room.undercoverCount = Math.min(2, max, Math.max(1, parseInt(msg.undercoverCount)||1));
      } else {
        room.undercoverCount = Math.min(2, max, room.undercoverCount);
      }
      broadcast(room);
      break;
    }
    case 'start': {
      const { room, player } = locate(ws); if(!room || !player || !player.isHost) return;
      if(room.phase !== 'lobby') return;
      // 清理已断开的玩家（仅在线玩家参与本局）
      room.players = room.players.filter(p => p.connected);
      if(room.players.length < 3) return sendErr(ws, '至少需要 3 名在线玩家');
      const max = Math.max(1, Math.floor((room.players.length - 1) / 2));
      room.undercoverCount = Math.min(2, max, room.undercoverCount);
      const pool = room.category === '全部' ? WORDS : WORDS.filter(w => w.cat === room.category);
      const pair = pool[Math.floor(Math.random()*pool.length)];
      const swap = Math.random() < 0.5;
      const civWord = swap ? pair.b : pair.a;
      const spyWord = swap ? pair.a : pair.b;
      const ids = shuffle(room.players.map(p => p.id));
      const spySet = new Set(ids.slice(0, room.undercoverCount));
      room.pair = pair;
      room.players.forEach(p => {
        p.word = spySet.has(p.id) ? spyWord : civWord;
        p.isUndercover = spySet.has(p.id);
        p.alive = true; p.ready = false;
      });
      room.round = 1; room.votes = {}; room.lastResult = null; room.winner = null;
      room.phase = 'deal';
      broadcast(room);
      break;
    }
    case 'ack': {
      const { room, player } = locate(ws); if(!room || !player) return;
      if(room.phase !== 'deal') return;
      player.ready = true;
      if(room.players.every(p => p.ready)){
        room.phase = 'describe';
        room.players.forEach(p => p.ready = false);
      }
      broadcast(room);
      break;
    }
    case 'toVote': {
      const { room, player } = locate(ws); if(!room || !player || !player.isHost) return;
      if(room.phase !== 'describe') return;
      room.phase = 'vote'; room.votes = {};
      broadcast(room);
      break;
    }
    case 'vote': {
      const { room, player } = locate(ws); if(!room || !player) return;
      if(room.phase !== 'vote') return;
      if(!player.alive) return;
      if(room.votes[player.id]) return;
      const target = room.players.find(p => p.id === msg.targetId && p.alive && p.id !== player.id);
      if(!target) return;
      room.votes[player.id] = target.id;
      const alive = room.players.filter(p => p.alive);
      if(alive.every(p => room.votes[p.id])) resolveVotes(room);
      else broadcast(room);
      break;
    }
    case 'forceResult': {
      const { room, player } = locate(ws); if(!room || !player || !player.isHost) return;
      if(room.phase !== 'vote') return;
      resolveVotes(room);
      break;
    }
    case 'next': {
      const { room, player } = locate(ws); if(!room || !player || !player.isHost) return;
      if(room.phase !== 'result') return;
      room.round++; room.phase = 'describe'; room.votes = {};
      broadcast(room);
      break;
    }
    case 'again': {
      const { room, player } = locate(ws); if(!room || !player || !player.isHost) return;
      room.phase = 'lobby'; room.round = 1; room.pair = null; room.votes = {};
      room.lastResult = null; room.winner = null;
      room.players.forEach(p => { p.word = null; p.isUndercover = false; p.alive = true; p.ready = false; });
      broadcast(room);
      break;
    }
    case 'kick': {
      const { room, player } = locate(ws); if(!room || !player || !player.isHost) return;
      if(room.phase !== 'lobby') return;
      const idx = room.players.findIndex(p => p.id === msg.playerId);
      if(idx < 0) return;
      const kicked = room.players[idx];
      if(kicked.isHost) return;
      room.players.splice(idx, 1);
      if(kicked.ws){ try{ kicked.ws.roomCode = null; kicked.ws.close(); }catch(e){} }
      ensureHost(room);
      broadcast(room);
      break;
    }
  }
}

function handleLeave(ws){
  if(!ws.roomCode) return;
  const room = rooms.get(ws.roomCode);
  if(!room) return;
  const p = room.players.find(x => x.id === ws.playerId);
  if(p){ p.ws = null; p.connected = false; }
  // 房间内已无任何在线玩家 → 删除房间
  if(!room.players.some(x => x.connected)){ rooms.delete(room.code); return; }
  ensureHost(room);
  broadcast(room);
}

/* ---------- HTTP 静态服务 ---------- */
const server = http.createServer((req, res) => {
  if(req.method !== 'GET'){ res.writeHead(405); res.end(); return; }
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
  catch(e){ res.writeHead(400); res.end(); return; }
  if(pathname === '/') pathname = '/index.html';
  const file = path.resolve(PUBLIC, '.' + pathname);
  if(!file.startsWith(PUBLIC + path.sep) && file !== PUBLIC){ res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if(err){ res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'}); res.end('404 Not Found'); return; }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url, 'http://x');
  if(pathname === '/ws') wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  else socket.destroy();
});

wss.on('connection', ws => {
  ws.on('message', data => {
    let msg; try { msg = JSON.parse(data); } catch(e){ return; }
    handle(ws, msg);
  });
  ws.on('close', () => handleLeave(ws));
  ws.on('error', () => {});
});

server.listen(PORT, () => {
  console.log('🪨 地质卧底 联机服务已启动');
  console.log('   本机访问:   http://localhost:' + PORT);
  console.log('   局域网访问: http://<本机IP>:' + PORT + '  （同一 WiFi 下手机可访问）');
});
