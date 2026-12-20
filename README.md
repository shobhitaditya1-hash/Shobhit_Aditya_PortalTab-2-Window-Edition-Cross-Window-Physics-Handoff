# Physics Sandbox

A browser-based physics sandbox where a ball bounces, rolls, and travels **between separate browser windows**. Place two windows side by side, flick the ball toward the shared edge, and it passes through into the neighbouring window while keeping its momentum.

Built with vanilla JavaScript, the Canvas API, and the `BroadcastChannel` API. No frameworks, no backend.

## Live Demo

<img src="physics_live_demo.png" alt="Physics Sandbox live demo" width="100%">

## Vercel Link
https://shobhitadityaportaltab-2-window-edi.vercel.app/

## Features

- **Cross-window ball transfer.** Windows detect each other's screen position and treat touching edges as portals (amber) and all other edges as walls (grey).
- **Drag and flick.** Grab the ball with mouse or touch and throw it. Release velocity comes from your last ~120 ms of pointer movement.
- **Physics.** Gravity, air damping, floor friction, and energy loss on bounce, using a frame-rate-independent timestep.
- **Acknowledged handoff.** A transfer is only final once the receiving window confirms it. Otherwise the ball returns to the sender.
- **Self-healing.** Heartbeats track open windows. If the ball is lost, one window respawns it. A window that closes while holding the ball hands it off.
- **Live HUD** showing connected windows, portal/wall state, and the ball's location.

## Getting Started

1. Clone the repo and open `index.html`, or serve it with any static server (e.g. `npx serve`).
2. Open the page in a **second window** of the same browser.
3. Arrange the windows side by side so their edges touch.
4. Drag the ball and flick it across the gap.

> Both windows must share the same origin and browser profile, since `BroadcastChannel` doesn't work across browsers or between normal and private windows.

## Project Structure

```
├── index.html            # Markup: canvas, edge indicators, HUD
├── style.css             # Styling for HUD and portal/wall edges
├── script.js             # Physics, input, cross-window sync
└── physics_live_demo.png # Demo screenshot
```

---

## README Questions

### Question 01

**What exact values are you sending over BroadcastChannel when the ball crosses over? If Window B is placed slightly lower than Window A on your screen, show where you adjust the ball's y position so it lines up.**

When the ball fully leaves the edge, `sendBall()` posts this message on the channel:

```js
send({
  type: "transfer",
  from: id,            // sender's unique window id
  to: peer.id,         // intended receiver's id
  tid,                 // unique transfer id, used for the ack
  exit: side,          // "left" or "right": which edge the ball left through
  geo,                 // sender's geometry: { x, y, w, h } in screen coordinates
  ball: snapshot       // { x, y, vx, vy } in the sender's local coordinates
});
```

The key to alignment is `readGeometry()`, which reports each window's **screen-space** position, with `y` measured at the top of the page content (below the browser toolbar), not the top of the window:

```js
function readGeometry() {
  return {
    x: window.screenX,
    y: window.screenY + Math.max(0, window.outerHeight - window.innerHeight),
    w: window.innerWidth,
    h: window.innerHeight,
  };
}
```

The y adjustment happens in `receiveTransfer()`:

```js
ball = {
  x: msg.exit === "left" ? me.w - r : msg.exit === "right" ? r : me.w / 2,
  y: clamp(msg.ball.y + msg.geo.y - me.y, r, Math.max(r, me.h - r)),
  vx: msg.ball.vx,
  vy: msg.ball.vy,
};
```

`msg.ball.y + msg.geo.y` converts the ball's y from Window A's local coordinates to a **screen** y. Subtracting `me.y` converts it into Window B's local coordinates.

**Example:** Window A's content starts at screen y = 100 and Window B's at y = 160 (B is 60 px lower). If the ball leaves A at local y = 300, its screen y is 100 + 300 = 400, so it enters B at local y = 400 − 160 = **240**. It appears at the same physical height on the monitor. The result is clamped to `[r, me.h - r]` so the ball can't spawn inside the floor or ceiling.

The x position is reset to just inside the entry edge (`r` or `me.w - r`), and `vx`/`vy` are passed through unchanged so momentum is preserved.

### Question 02

**Walk me through the exact frame where the ball hits the portal edge. How do you stop the first window from sending multiple handoff messages and spawning duplicate balls?**

**The frame itself.** Every frame, `stepBall()` integrates the ball, then checks the right edge:

```js
if (b.x + r > geo.w) {
  const right = neighbor("right", geo);
  if (!right) {
    b.x = geo.w - r;                     // no neighbour: bounce off the wall
    b.vx = -Math.abs(b.vx) * RESTITUTION;
  } else if (b.x - r >= geo.w && b.vx > 0) {
    sendBall("right", right, geo, { ...b });  // neighbour: hand off
    return;
  }
}
```

(The left edge works the same way, mirrored.) When the ball's leading edge touches the window boundary (`b.x + r > geo.w`), `neighbor()` decides whether this edge is a portal or a wall. If it's a wall, the ball bounces. If it's a portal, the ball keeps moving and is **not** handed off until it has completely crossed (`b.x - r >= geo.w`, moving outward). That is the exact frame the transfer fires, so the ball visually slides out of one window before appearing in the other.

**Preventing multiple handoffs and duplicates:**

1. **The sender gives up the ball in the same call.** `sendBall()` sets `pending = {...}` and `ball = null` immediately. Since `stepBall()` begins with `if (!ball || grab) return;`, no later frame can send again. Only one transfer message exists per crossing.
2. **Acknowledgement.** The receiver replies with `{ type: "ack", tid }`. The sender clears `pending` only when the `tid` matches, so stale acks are ignored.
3. **Timeout recovery.** If no ack arrives within `ACK_TIMEOUT_MS` (400 ms), `reclaimPending()` puts the ball back in the sender at the edge, bouncing inward. The ball is never lost.
4. **Receiver validation.** `receiveTransfer()` ignores a message unless it is addressed to this window (`msg.to === id`), the window isn't already holding or awaiting a ball (`ball || pending`), and the sender is the actual neighbour on that side.
5. **Heartbeats advertise ownership.** `hasBall` is true when a window holds *or* has a pending ball, so others know the ball exists and don't respawn it. Respawning is only done by the window with the lowest id, after `BALL_RESPAWN_MS` (1200 ms) without any sign of the ball.
6. **Tie-break for the rare race.** If an ack is lost but the receiver did accept the ball, both windows briefly hold one. On the next heartbeat the check `if (ball && msg.holding && msg.from < id) ball = null;` makes the window with the higher id drop its copy, leaving exactly one ball.

## Tuning

Physics constants live at the top of `script.js`: `GRAVITY`, `RESTITUTION`, `AIR_DAMPING_PER_SEC`, `FLOOR_FRICTION_PER_SEC`, `MAX_SPEED`, and `BALL_RADIUS`.
