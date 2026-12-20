const CHANNEL_NAME = "physics-sandbox-v1";
const BALL_RADIUS = 24;
const GRAVITY = 1400;
const RESTITUTION = 0.82;
const AIR_DAMPING_PER_SEC = 0.4;
const FLOOR_FRICTION_PER_SEC = 6;
const REST_SPEED = 40;
const MAX_SPEED = 3200;
const GRAB_SLOP_PX = 12;
const FLICK_WINDOW_MS = 120;
const HEARTBEAT_MS = 500;
const PEER_TIMEOUT_MS = 1500;
const ACK_TIMEOUT_MS = 400;
const BALL_RESPAWN_MS = 1200;
const EDGE_TOLERANCE_PX = 12;

const WALL_COLOR = "rgba(148, 163, 184, 0.45)";
const PORTAL_COLOR = "#fbbf24";
const PORTAL_GLOW = "0 0 24px 6px rgba(251, 191, 36, 0.7)";

const canvas = document.getElementById("stage");
const leftEdge = document.getElementById("edge-left");
const rightEdge = document.getElementById("edge-right");
const statusEl = document.getElementById("status");
const ballStatusEl = document.getElementById("ball-status");
const ctx = canvas.getContext("2d");

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const channel = new BroadcastChannel(CHANNEL_NAME);
const peers = new Map();

let ball = null;
let pending = null;
let grab = null;
let ballSeenAt = performance.now();
let viewW = 0;
let viewH = 0;
let dpr = 1;
let lastFrame = performance.now();
let hudKey = "";

function readGeometry() {
  return {
    x: window.screenX,
    y: window.screenY + Math.max(0, window.outerHeight - window.innerHeight),
    w: window.innerWidth,
    h: window.innerHeight,
  };
}

function neighbor(side, geo) {
  for (const peer of peers.values()) {
    const p = peer.geo;
    const overlapsVertically = p.y < geo.y + geo.h && p.y + p.h > geo.y;
    if (!overlapsVertically) continue;
    const touches =
      side === "right"
        ? Math.abs(p.x - (geo.x + geo.w)) <= EDGE_TOLERANCE_PX
        : Math.abs(geo.x - (p.x + p.w)) <= EDGE_TOLERANCE_PX;
    if (touches) return peer;
  }
  return null;
}

function send(message) {
  channel.postMessage(message);
}

function heartbeat() {
  send({
    type: "heartbeat",
    from: id,
    geo: readGeometry(),
    hasBall: Boolean(ball || pending),
    holding: Boolean(ball),
  });
}

function spawnBall(geo) {
  return { x: geo.w / 2, y: geo.h / 3, vx: 0, vy: 0 };
}

function sendBall(side, peer, geo, snapshot) {
  const tid = `${id}-${performance.now().toFixed(3)}`;
  pending = { tid, ball: snapshot, side, deadline: performance.now() + ACK_TIMEOUT_MS };
  ball = null;
  send({ type: "transfer", from: id, to: peer.id, tid, exit: side, geo, ball: snapshot });
}

function receiveTransfer(msg) {
  if (msg.to !== id || ball || pending) return;
  const me = readGeometry();
  const handoff = msg.exit === "handoff";
  if (!handoff) {
    const expectedSender = neighbor(msg.exit === "right" ? "left" : "right", me);
    if (expectedSender?.id !== msg.from) return;
  }

  const r = BALL_RADIUS;
  ball = {
    x: msg.exit === "left" ? me.w - r : msg.exit === "right" ? r : me.w / 2,
    y: clamp(msg.ball.y + msg.geo.y - me.y, r, Math.max(r, me.h - r)),
    vx: msg.ball.vx,
    vy: msg.ball.vy,
  };
  ballSeenAt = performance.now();
  if (!handoff) send({ type: "ack", from: id, to: msg.from, tid: msg.tid });
}

function reclaimPending(geo) {
  if (!pending) return;
  const { ball: snapshot, side } = pending;
  pending = null;
  const r = BALL_RADIUS;
  ball = {
    x: side === "right" ? geo.w - r : r,
    y: clamp(snapshot.y, r, Math.max(r, geo.h - r)),
    vx: side === "right" ? -Math.abs(snapshot.vx) * RESTITUTION : Math.abs(snapshot.vx) * RESTITUTION,
    vy: snapshot.vy,
  };
  ballSeenAt = performance.now();
}

function stepBall(dt, geo) {
  if (!ball || grab) return;
  const b = ball;
  const r = BALL_RADIUS;

  b.vy += GRAVITY * dt;
  const airDamping = Math.exp(-AIR_DAMPING_PER_SEC * dt);
  b.vx *= airDamping;
  b.vy *= airDamping;
  b.x += b.vx * dt;
  b.y += b.vy * dt;

  if (b.y + r > geo.h) {
    b.y = geo.h - r;
    b.vy = Math.abs(b.vy) < REST_SPEED ? 0 : -Math.abs(b.vy) * RESTITUTION;
    b.vx *= Math.exp(-FLOOR_FRICTION_PER_SEC * dt);
  }
  if (b.y - r < 0) {
    b.y = r;
    b.vy = Math.abs(b.vy) * RESTITUTION;
  }

  if (b.x + r > geo.w) {
    const right = neighbor("right", geo);
    if (!right) {
      b.x = geo.w - r;
      b.vx = -Math.abs(b.vx) * RESTITUTION;
    } else if (b.x - r >= geo.w && b.vx > 0) {
      sendBall("right", right, geo, { ...b });
      return;
    }
  }

  if (b.x - r < 0) {
    const left = neighbor("left", geo);
    if (!left) {
      b.x = r;
      b.vx = Math.abs(b.vx) * RESTITUTION;
    } else if (b.x + r <= 0 && b.vx < 0) {
      sendBall("left", left, geo, { ...b });
      return;
    }
  }
}

function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);
  if (!ball) return;
  const { x, y } = ball;
  const r = BALL_RADIUS;
  const gradient = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
  gradient.addColorStop(0, "#fde68a");
  gradient.addColorStop(1, "#f97316");
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = gradient;
  ctx.fill();
}

function paintEdge(el, open) {
  el.style.background = open ? PORTAL_COLOR : WALL_COLOR;
  el.style.boxShadow = open ? PORTAL_GLOW : "none";
}

function syncHud(left, right) {
  const ballState = ball
    ? "here"
    : pending
      ? "in transit"
      : performance.now() - ballSeenAt < BALL_RESPAWN_MS
        ? "in another window"
        : "missing";
  const key = `${peers.size}|${left?.id ?? ""}|${right?.id ?? ""}|${ballState}`;
  if (key === hudKey) return;
  hudKey = key;
  statusEl.textContent =
    peers.size === 0
      ? "Searching for another window… place it side by side"
      : `Connected to ${peers.size} window${peers.size === 1 ? "" : "s"} · left ${left ? "portal" : "wall"} · right ${right ? "portal" : "wall"}`;
  ballStatusEl.textContent = `Ball: ${ballState}`;
}

function frame(now) {
  const dt = Math.min((now - lastFrame) / 1000, 0.05);
  lastFrame = now;
  const geo = readGeometry();

  if (pending && now >= pending.deadline) reclaimPending(geo);
  stepBall(dt, geo);
  draw();

  const left = neighbor("left", geo);
  const right = neighbor("right", geo);
  paintEdge(leftEdge, Boolean(left));
  paintEdge(rightEdge, Boolean(right));
  syncHud(left, right);

  requestAnimationFrame(frame);
}

function resize() {
  dpr = window.devicePixelRatio || 1;
  viewW = window.innerWidth;
  viewH = window.innerHeight;
  canvas.width = Math.round(viewW * dpr);
  canvas.height = Math.round(viewH * dpr);
}

function recordSample(x, y) {
  if (!grab) return;
  const t = performance.now();
  grab.samples.push({ x, y, t });
  grab.samples = grab.samples.filter((s) => t - s.t <= FLICK_WINDOW_MS);
}

canvas.addEventListener("pointerdown", (e) => {
  if (!ball) return;
  const dx = e.clientX - ball.x;
  const dy = e.clientY - ball.y;
  const grabRadius = BALL_RADIUS + GRAB_SLOP_PX;
  if (dx * dx + dy * dy > grabRadius * grabRadius) return;
  canvas.setPointerCapture(e.pointerId);
  grab = { pointerId: e.pointerId, offsetX: ball.x - e.clientX, offsetY: ball.y - e.clientY, samples: [] };
  ball.vx = 0;
  ball.vy = 0;
  recordSample(e.clientX, e.clientY);
});

canvas.addEventListener("pointermove", (e) => {
  if (!grab || !ball || e.pointerId !== grab.pointerId) return;
  const geo = readGeometry();
  ball.x = clamp(e.clientX + grab.offsetX, BALL_RADIUS, Math.max(BALL_RADIUS, geo.w - BALL_RADIUS));
  ball.y = clamp(e.clientY + grab.offsetY, BALL_RADIUS, Math.max(BALL_RADIUS, geo.h - BALL_RADIUS));
  recordSample(e.clientX, e.clientY);
});

function endGrab(e, flick) {
  if (!grab || e.pointerId !== grab.pointerId) return;
  const now = performance.now();
  const samples = grab.samples;
  const first = samples[0];
  const last = samples[samples.length - 1];
  grab = null;
  if (!ball || !flick || !first || !last || first === last) return;
  const dt = (last.t - first.t) / 1000;
  if (dt <= 0 || now - last.t > 100) return;
  ball.vx = clamp((last.x - first.x) / dt, -MAX_SPEED, MAX_SPEED);
  ball.vy = clamp((last.y - first.y) / dt, -MAX_SPEED, MAX_SPEED);
}

canvas.addEventListener("pointerup", (e) => endGrab(e, true));
canvas.addEventListener("pointercancel", (e) => endGrab(e, false));

channel.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === "heartbeat") {
    const known = peers.has(msg.from);
    peers.set(msg.from, { id: msg.from, geo: msg.geo, hasBall: msg.hasBall, lastSeen: performance.now() });
    if (msg.hasBall) {
      ballSeenAt = performance.now();
      if (ball && msg.holding && msg.from < id) ball = null;
    }
    if (!known) heartbeat();
  } else if (msg.type === "transfer") {
    receiveTransfer(msg);
  } else if (msg.type === "ack") {
    if (msg.to === id && pending?.tid === msg.tid) {
      pending = null;
      ball = null;
    }
  }
};

window.setInterval(() => {
  const now = performance.now();
  for (const [peerId, peer] of peers) {
    if (now - peer.lastSeen > PEER_TIMEOUT_MS) peers.delete(peerId);
  }
  heartbeat();

  const lowestId = [id, ...peers.keys()].sort()[0] === id;
  if (!ball && !pending && lowestId && now - ballSeenAt >= BALL_RESPAWN_MS) {
    ball = spawnBall(readGeometry());
    ballSeenAt = now;
  }
}, HEARTBEAT_MS);

function handOffBall() {
  const target = peers.values().next().value;
  if (!ball || !target) return;
  send({ type: "transfer", from: id, to: target.id, tid: "handoff", exit: "handoff", geo: readGeometry(), ball });
  ball = null;
}

window.addEventListener("resize", resize);
window.addEventListener("pagehide", handOffBall);

resize();
heartbeat();
requestAnimationFrame(frame);
