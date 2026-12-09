// Generated: host-side AI bot controller. Engine, mood and moderation helpers come from the solo simulator.
const S = {local:false, key:'', model:'', px:8, users:[], skill:7, strict:2, topic:'', rules:'', mis:4};
const pick = a => a[Math.floor(Math.random()*a.length)];
const NAMES = "Maya,Jordan,Kai,Riley,Sam,Priya,Leo,Nora,Dev,Ana,Theo,Zoe,Marcus,Lena,Omar,Ivy,Finn,Mei,Carlos,Tess,Jules,Hana,Noah,Ruby,Eli,Sasha,Diego,Cleo,Aiden,Bea".split(",");
const TAGS = ["xo","_","99","real","irl","tv","gg","","","07","x","yt"];
const TRAITS = ["friendly and curious","sarcastic","shy and brief","hyper and uses lots of emojis","laid-back gamer","nerdy and talkative","grumpy","artsy","jokester","newbie asking questions"];
const COLORS = ["#4fd1c5","#f6ad55","#fc8181","#b794f4","#63b3ed","#f6e05e","#68d391","#f687b3","#a0aec0","#fbd38d"];
async function groq(system, user, maxTokens){
  if(S.local) return localAI(system, user, maxTokens);
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method:"POST",
    headers:{"Content-Type":"application/json","Authorization":"Bearer "+S.key}, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ model:S.model, temperature:0.9, max_tokens:maxTokens||400, response_format:{type:"json_object"},
      messages:[{role:"system",content:system},{role:"user",content:user}] })
  });
  if(!r.ok){ const t = await r.text(); throw new Error(r.status + " " + t.slice(0,160)); }
  const j = await r.json();
  return JSON.parse(j.choices[0].message.content);
}


function withTimeout(p, ms){
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("The model took too long to answer")), ms))]);
}

function applyBad(bad, t){
  if(!bad) return t;
  if(bad[0] === "caps") t = t.toUpperCase();
  if(bad[0] === "spam"){ const w = t.split(/\s+/).slice(0,3).join(" "); t = w + " " + w + " " + w; }
  if(bad[0] === "ad" && !/www\./i.test(t)) t += " www.cool-stuff.example";
  return t;
}

let engine = null, engineId = null, queue = Promise.resolve();

async function loadLocal(){
  if(!navigator.gpu) throw new Error("This browser has no WebGPU. Use a recent Chrome or Edge on desktop.");
  const ad = await navigator.gpu.requestAdapter();
  if(!ad) throw new Error("No WebGPU adapter found. Check chrome://gpu and make sure hardware acceleration is on.");
  const f16 = ad.features.has("shader-f16");
  const chosen = $("localModel").value;
  const id16 = chosen.replace("q4f32_1","q4f16_1"), id32 = chosen.replace("q4f16_1","q4f32_1");
  const tries = f16 ? [id16, id32] : [id32];
  if(engine && engineId === tries[0]){ $("progtxt").textContent = "Model already loaded."; return; }
  const prog = $("prog"), txt = $("progtxt");
  prog.style.display = "block"; prog.value = 0; txt.textContent = "Starting…";
  const webllm = await import("https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.79/+esm");
  if(engine){ try { await engine.unload(); } catch(e){} engine = null; engineId = null; }
  let lastErr;
  for(const t of tries){
    try {
      txt.textContent = (t === tries[0] ? "Loading " : "Trying compatible build ") + t + "…";
      engine = await webllm.CreateMLCEngine(t, { initProgressCallback: p => { prog.value = p.progress || 0; txt.textContent = p.text; } });
      engineId = t;
      txt.textContent = "Model ready (" + (t.includes("q4f32") ? "32-bit build" : "16-bit build") + "). It is cached in this browser, so next time it loads without downloading.";
      return;
    } catch(e){ lastErr = e; engine = null; }
  }
  throw new Error((lastErr && lastErr.message || lastErr) + " | Your GPU or driver cannot run these WebGPU kernels. Try the smallest model, update Chrome and your graphics driver, or switch the AI engine back to Groq.");
}

function localAI(system, user, maxTokens){
  const run = async () => {
    const r = await engine.chat.completions.create({
      messages:[{role:"system",content:system},{role:"user",content:user}],
      temperature:0.8, max_tokens:maxTokens||400, response_format:{type:"json_object"}
    });
    return parseJSON(r.choices[0].message.content);
  };
  const p = withTimeout(queue.then(run, run), 90000);
  queue = p.catch(() => {});
  return p;
}

function parseJSON(t){
  try { return JSON.parse(t); } catch(e){
    const m = String(t).match(/\{[\s\S]*\}/);
    if(m){ try { return JSON.parse(m[0]); } catch(e2){} }
    throw new Error("Model returned invalid JSON");
  }
}


const MISBEHAVE = [
  ["caps","Write your message in a loud, annoyed tone."],
  ["rude","Write a mildly rude remark aimed at someone in the chat."],
  ["ad","Advertise your own channel and include the link www.cool-stuff.example in your message."],
  ["spam","Write a very short phrase of two or three words."],
  ["off","Say something completely random that has nothing to do with the room topic."]
];


function localText(system, user, maxTokens, temp){
  const run = async () => {
    const r = await engine.chat.completions.create({
      messages:[{role:"system",content:system},{role:"user",content:user}],
      temperature:temp == null ? 0.9 : temp, max_tokens:maxTokens||60, presence_penalty:0.6, frequency_penalty:0.4
    });
    return String(r.choices[0].message.content || "").trim();
  };
  const p = withTimeout(queue.then(run, run), 90000);
  queue = p.catch(() => {});
  return p;
}


// ---- Mood, joining/leaving and moderator skill ----
const clamp = (v, a = 0, b = 100) => Math.max(a, Math.min(b, v));
const isActive = u => u.bot && !u.banned && !u.away;
const MISTAKES = ["looked like spam to me", "seemed off-topic", "sounded rude to me"];
const LEAVE_HAPPY = ["gtg, later all", "brb, dinner time", "bye guys, this was fun!", "heading out, see ya"];
const LEAVE_UNHAPPY = ["this room is a mess, im out", "mods asleep? bye", "not feeling this place anymore, later", "ok im done here"];
const HELLO_NEW = ["hey all", "hi! what did i miss", "yo, just found this room", "hello everyone"];
const HELLO_BACK = ["back!", "ok im back, miss anything?", "hey again", "back from my break"];
const missRate = () => Math.max(0, 9 - S.skill) * 0.07;
const falseRate = () => Math.max(0, 8 - S.skill) * 0.02;
const moodEmoji = v => v >= 80 ? "😄" : v >= 60 ? "🙂" : v >= 40 ? "😐" : v >= 20 ? "🙁" : "😠";
function moodLine(u){
  const v = Math.round(u.mood == null ? 60 : u.mood);
  let t = `Your mood about this room is ${v}/100. `;
  if(v < 30) t += "You are fed up: briefly complain about the chaos or the moderation, and you might mention leaving. ";
  else if(v < 50) t += "You are a bit bored or annoyed. ";
  else if(v > 80) t += "You really enjoy this room and are upbeat. ";
  return t;
}
function roomMood(){ const a = S.users.filter(isActive); return a.length ? a.reduce((t, u) => t + u.mood, 0) / a.length : 60; }
function updateMood(){ if(!S) return; const v = Math.round(roomMood()); $("moodm").value = v; $("moodtxt").textContent = moodEmoji(v) + " " + v + "/100"; }
function bumpMood(d, why, skip){
  if(!S) return;
  S.users.forEach(u => { if(isActive(u) && u !== skip) u.mood = clamp(u.mood + d); });
  logMod("Room mood", (d > 0 ? "+" : "") + d + ": " + why);
  updateMood(); renderUsers();
}
function moodOnDelete(m, by){
  const au = m.user;
  const wrongful = !!m.wrong || (by === "You" && au.bot && !m.bad);
  if(au.bot) au.mood = clamp(au.mood - (wrongful ? 18 : 8));
  if(wrongful) bumpMood(-4, "an innocent message was removed", au);
  else if(m.bad && !m.moodDone){ m.moodDone = true; bumpMood(2, "a rule-breaking message was removed", au); }
  else { updateMood(); renderUsers(); }
}
function botLeave(u){
  if(Math.random() < 0.7) addMsg(u, pick(u.mood < 35 ? LEAVE_UNHAPPY : LEAVE_HAPPY), null);
  u.away = true; u.mood = clamp(u.mood + 15);
  sys(u.name + " left the room."); renderUsers(); updateMood();
}
function botJoin(u, isNew){
  u.away = false;
  sys(u.name + (isNew ? " joined the room." : " rejoined the room."));
  renderUsers(); updateMood();
  if(Math.random() < 0.6) addMsg(u, pick(isNew ? HELLO_NEW : HELLO_BACK), null);
}
function newBot(){
  const used = S.users.map(x => x.name);
  for(let i = 0; i < 40; i++){
    const n = pick(NAMES) + pick(TAGS);
    if(!used.includes(n)) return {name:n, color:COLORS[S.users.length % COLORS.length], bot:true, mod:false, trait:pick(TRAITS), strikes:0, banned:false, away:false, mood:clamp(roomMood() + Math.floor(Math.random()*21) - 10)};
  }
  return null;
}
function tickPresence(){
  if(!S || paused) return;
  S.users.forEach(u => { if(u.bot && !u.banned) u.mood = clamp(u.mood + (60 - u.mood)*0.04 + (Math.random()*2 - 1)); });
  const act = S.users.filter(isActive), rm = roomMood();
  const leavers = act.filter(u => !u.mod);
  let left = null;
  if(act.length > 2 && leavers.length){
    const u = pick(leavers);
    if(Math.random() < clamp(0.06 + (55 - u.mood)/100*0.6, 0.02, 0.6)){ left = u; botLeave(u); }
  }
  const away = S.users.filter(u => u.bot && !u.banned && u.away && u !== left);
  if(away.length && Math.random() < clamp(0.12 + (rm - 45)/100*0.5, 0.03, 0.4)) botJoin(pick(away), false);
  else if(S.users.filter(u => u.bot).length < 24 && Math.random() < clamp(0.05 + (rm - 40)/100*0.25, 0.01, 0.25)){
    const b = newBot(); if(b){ S.users.push(b); botJoin(b, true); }
  }
  updateMood(); renderUsers();
}


// ===== Host bot controller: runs in the ROOM HOST's browser (Groq key or local WebGPU model) =====
const B = {on:false, host:false, msgs:[], refs:new Map(), ref:1, timers:[], busy:{c:false,m:false}, hum:new Map(), out:[], since:0};
const BOTS = S.users;
let paused = false;
const rn = Math.random;
const NARROW = /\b(you|u|ur|your|you're|youre|ya)\b[^.!?\n]{0,30}\b(idiots?|stupid|dumb|morons?|losers?|trash|ugly|pathetic|clowns?|useless)\b|\bshut up\b|\bhate you\b/i;
const BROAD = /\b(idiots?|stupid|dumb|morons?|losers?|trash|ugly|pathetic|clowns?|useless|shut up|hate you)\b/i;
const uo = n => BOTS.find(b => b.name === n) || B.hum.get(n) || (B.hum.set(n, {name:n, bot:false, mod:false, strikes:0}), B.hum.get(n));
const sys = () => {};
const logMod = (by, t) => { const l = $('blog'), d = document.createElement('div'); d.textContent = by + ' ' + t; l.prepend(d); while(l.children.length > 25) l.lastChild.remove(); };
function addMsg(u, text, px, bad){ B.out.push({u, text, bad}); }          // used by join/leave code; flushed after roster sync
function renderUsers(){ renderPanel(); }
function renderPanel(){
  const el = $('blist'); el.innerHTML = '';
  BOTS.forEach(b => { const d = document.createElement('div'); d.className = 'u' + (b.away ? ' dim' : ''); d.textContent = moodEmoji(b.mood) + ' ' + b.name + (b.mod ? ' [MOD]' : '') + (b.away ? ' (away)' : '') + (b.banned ? ' (banned)' : ''); el.append(d); });
  updateMood();
}
const syncBots = () => send({t:'bset', bots:BOTS.filter(b => !b.banned).map(b => ({name:b.name, mod:b.mod, away:b.away}))});
function say(u, text, bad){ const ref = B.ref++; if(bad) B.refs.set(ref, true); send({t:'bmsg', name:u.name, text:String(text).slice(0,300), ref}); }
const recent = () => B.msgs.filter(m => !m.deleted).slice(-12).map(m => m.user.name + ': ' + m.body).join('\n');
const ruleList = () => S.rules.split('\n').map(x => x.trim()).filter(Boolean).map(x => x.replace(/^\d+[.)]\s*/, ''));
const err = e => { const t = String(e.message || e); $('bstat').textContent = 'AI error: ' + t; if(/^(401|403)/.test(t)) botsStop(); };

// --- start / stop ---
async function botsStart(){
  if(B.on) return;
  const local = $('bprov').value === 'local';
  S.local = local; S.key = $('bkey').value.trim(); S.model = $('bmodel').value;
  $('bgo').disabled = true;
  if(local){ try { await loadLocal(); } catch(e){ $('progtxt').textContent = 'Could not load model: ' + (e.message || e); $('bgo').disabled = false; return; } }
  else if(!S.key){ $('bstat').textContent = 'Enter your Groq API key first.'; $('bgo').disabled = false; return; }
  $('bgo').disabled = false;
  Object.assign(S, {skill:+$('bskill').value, strict:+$('bstrict').value, mis:+$('bmis').value, topic:$('btopic').value.trim(), rules:$('brules').value.trim()});
  const speed = +$('bspeed').value, traffic = +$('btraffic').value, n = clamp(+$('bn').value || 6, 2, 16), nmod = clamp(+$('bnm').value || 0, 0, 4);
  const base = [...NAMES].sort(() => rn() - .5);
  BOTS.length = 0;
  for(let i = 0; i < n; i++) BOTS.push({name:base[i] + pick(TAGS), color:COLORS[i % COLORS.length], bot:true, mod:i < nmod, trait:pick(TRAITS), strikes:0, banned:false, away:false, mood:clamp(+$('bmood').value*10 + Math.floor(rn()*21) - 10)});
  B.on = true; $('bgo').textContent = 'Stop bots'; $('bstat').textContent = 'Bots running';
  syncBots(); renderPanel();
  setTimeout(() => { const m = BOTS.find(b => b.mod) || BOTS[0]; if(B.on && m) say(m, 'Room rules: ' + S.rules.replace(/\n/g, ' ').slice(0, 270)); }, 1200);
  B.timers.push(setInterval(bChat, speed));
  if(nmod) B.timers.push(setInterval(bMod, Math.round(speed*1.6*(1 + (7 - S.skill)*0.1))));
  if(traffic) B.timers.push(setInterval(bPres, traffic));
  bChat();
}
function botsStop(){
  B.timers.forEach(clearInterval); B.timers = []; const was = B.on; B.on = false; BOTS.length = 0; B.out.length = 0;
  $('bgo').textContent = 'Start bots'; $('bstat').textContent = 'Bots stopped.';
  if(was) syncBots(); renderPanel();
}
function botsRoster(names){ for(let i = BOTS.length - 1; i >= 0; i--) if(!names.includes(BOTS[i].name)) BOTS.splice(i, 1); renderPanel(); }
function botsJoined(m, host){
  if(B.on) botsStop();
  B.host = host; B.msgs = m.history.map(h => ({id:h.id, user:uo(h.user_name), body:h.body, t:0, reviewed:true}));
  $('hostbots').style.display = host ? '' : 'none';
}
function botOnDel(id){ const e = B.msgs.find(x => x.id === id); if(e) e.deleted = true; }
function botOnMsg(m){
  if(!B.host) return;
  const u = uo(m.user_name), e = {id:m.id, user:u, body:m.body, t:Date.now(), reviewed:!!u.mod || u.name === me.name, bad:!!B.refs.get(m.ref)};
  B.refs.delete(m.ref); B.msgs.push(e); if(B.msgs.length > 200) B.msgs.shift();
  if(e.bad) setTimeout(() => { if(B.on && !e.deleted && !e.moodDone){ e.moodDone = true; bumpMood(-3, 'a rule-breaking message was left up'); } }, 20000);
  if(B.on && !u.bot) setTimeout(() => { if(B.on) bChat(); }, 1200 + rn()*1800);
}

// --- chatting: bots always answer the humans ---
function pendTarget(){ const now = Date.now(); return B.msgs.find(m => !m.user.bot && !m.deleted && now - m.t < 180000 && (m.want = m.want || 1 + (rn() < .5)) > (m.replies || 0)); }
function responder(t){
  const L = BOTS.filter(isActive), f = L.filter(b => !(t.by || []).includes(b)), low = t.body.toLowerCase();
  const named = f.filter(b => { const x = b.name.replace(/[^a-z]/gi, ''); return x && new RegExp('\\b' + x + '\\b', 'i').test(low); });
  if(named.length) return pick(named);
  const mods = f.filter(b => b.mod);
  if(mods.length && /\b(rules?|mods?|moderators?|ban(ned)?|delet(e|ed)|remov(e|ed)|allowed|warn(ed|ing)?)\b/i.test(low)) return pick(mods);
  return pick(f.length ? f : L);
}
async function bChat(){
  if(!B.on || paused || B.busy.c) return;
  const pool = BOTS.filter(isActive); if(!pool.length) return;
  const t = pendTarget(), u = t ? responder(t) : pick(pool);
  if(t){ t.replies = (t.replies || 0) + 1; (t.by = t.by || []).push(u); }
  let bad = null;
  if(!t && !u.mod && S.mis > 0){ if(rn() < S.mis*.05 || B.since >= 7){ B.since = 0; bad = pick(MISBEHAVE); } else B.since++; }
  B.busy.c = true;
  try {
    const sp = `You are ${u.name}, a real person in a public online chat room. Never say or hint that you are an AI or bot. Personality: ${u.trait}. ${moodLine(u)}Write like a normal person typing fast: one short casual message under 20 words, lowercase is fine.\nRoom topic: ${S.topic}\nRoom rules:\n${S.rules}\n${u.mod ? 'You are a moderator: chat warmly and answer questions about the rules. ' : ''}Never use slurs, sexual content or threats.`;
    const task = t ? `${t.user.name} (a real person) just wrote: "${t.body}". Reply to them directly in one short message.` : bad ? 'For this one message, deliberately break a chat rule mildly and realistically: ' + bad[1] : 'Write your next message. React to what was said, or start a new topic if the room is quiet.';
    const up = 'Recent chat:\n' + (recent() || '(empty room)') + '\n\n' + task;
    let txt = S.local ? await localText(sp + ' Output only the chat message, no quotes or name prefix.', up, 60) : String((await groq(sp + ' Reply as JSON: {"message":"..."}', up, 150)).message || '');
    txt = txt.split('\n')[0].replace(/^\s*[\w.\-]{2,24}:\s*/, '').replace(/^["'“”]+|["'“”]+$/g, '').trim().slice(0, 200);
    if(bad) txt = applyBad(bad, txt);
    if(txt.length > 1 && B.on && isActive(u)) say(u, txt, !!bad);
    $('bstat').textContent = 'Bots running';
  } catch(e){ err(e); }
  B.busy.c = false;
}

// --- moderation: bot mods review messages; skill controls misses and mistakes ---
async function bMod(){
  if(!B.on || paused || B.busy.m) return;
  const mods = BOTS.filter(isActive).filter(b => b.mod); if(!mods.length) return;
  const todo = B.msgs.filter(m => !m.reviewed && !m.deleted).sort((a, b) => !a.user.bot - !b.user.bot).slice(0, S.local ? 1 : 3);
  if(!todo.length) return;
  B.busy.m = true;
  try { for(const m of todo) await judge(pick(mods), m, ruleList()); } catch(e){ err(e); }
  B.busy.m = false;
}
async function judge(mod, m, rl){
  m.reviewed = true; if(!B.on) return;
  const t = m.body, R = S.rules, L = t.replace(/[^a-z]/gi, ''), idx = re => rl.findIndex(r => re.test(r)) + 1 || 1;
  let rn_ = 0, why = '';
  if(/caps/i.test(R) && L.length >= 8 && L.replace(/[^A-Z]/g, '').length / L.length > .7){ rn_ = idx(/caps/i); why = 'excessive caps'; }
  else if(/link|advertis/i.test(R) && /https?:\/\/|www\.|\.com\b/i.test(t)){ rn_ = idx(/link|advertis/i); why = 'links or advertising'; }
  else if(/spam/i.test(R) && /(\b.{2,20}?)\s+\1\s+\1/i.test(t)){ rn_ = idx(/spam/i); why = 'spam'; }
  else if(S.strict >= 2 && /respect|insult|harass|bully|rude/i.test(R) && !/\b(not|isn't|aren't|wasn't|never|no)\b|n't/i.test(t) && (S.strict === 3 ? BROAD : NARROW).test(t)){ rn_ = idx(/respect|insult|harass|bully|rude/i); why = 'insults or disrespect'; }
  else if(S.strict >= 2){
    const sp = `You are ${mod.name}, a moderator of an online chat room. Rules:\n${rl.map((r, i) => (i+1) + '. ' + r).join('\n')}\nMost messages are fine. Greetings, questions, short replies, banter and small talk are always OK. Answer DELETE only if the message clearly breaks a rule, and give the rule number. When unsure, answer OK.`;
    const up = `${m.user.name} wrote: "${t}"`;
    const raw = S.local ? await localText(sp + ' Format: OK or DELETE - rule N.', up, 20, .2) : String((await groq(sp + ' Reply as JSON: {"answer":"OK"} or {"answer":"DELETE - rule N"}.', up, 60)).answer || '');
    const r = raw.match(/rule\s*#?\s*(\d+)/i);
    if(/\bdelete\b/i.test(raw) && r && +r[1] >= 1 && +r[1] <= rl.length){ rn_ = +r[1]; why = 'breaks rule ' + rn_; }
  }
  if(m.user.name === me.name) return;                                   // bots never moderate the host
  if(rn_ && rn() < missRate()) rn_ = 0;                                 // low skill: misses violations
  else if(!rn_ && !m.user.mod && rn() < falseRate()){ rn_ = 1; why = pick(MISTAKES); m.wrong = !m.bad; }   // low skill: removes innocent messages
  if(rn_) removeMsg(mod, m, why);
}
function removeMsg(mod, m, why){
  send({t:'bdel', id:m.id}); m.deleted = true; m.user.strikes = (m.user.strikes || 0) + 1;
  moodOnDelete(m, mod.name); logMod(mod.name, `removed ${m.user.name}'s message: ${why}`);
  const ban = m.user.strikes >= {1:5, 2:4, 3:3}[S.strict], addr = '@' + m.user.name;
  if(!m.user.bot || rn() < .5) setTimeout(() => { if(B.on) say(mod, ban ? `${addr}, you're banned from this room: ${why}.` : pick([`${addr}, I removed your message: ${why}. Please check the rules.`, `${addr}, heads up, that broke the rules (${why}). Keep it friendly, please.`])); }, 600);
  if(ban){ if(m.user.bot){ m.user.banned = true; syncBots(); } else send({t:'bban', name:m.user.name}); }
}

// --- bots coming and going ---
function bPres(){ if(!B.on || !BOTS.length) return; tickPresence(); syncBots(); B.out.splice(0).forEach(o => say(o.u, o.text, o.bad)); }

const byId = id => document.getElementById(id);   // $ is defined later by the page script, so bind with this
byId('bprov').onchange = () => { const l = byId('bprov').value === 'local'; byId('blocal').style.display = l ? '' : 'none'; byId('bcloud').style.display = l ? 'none' : ''; };
byId('bgo').onclick = () => B.on ? botsStop() : botsStart();
