const express = require("express");
const http = require("http");
const helmet = require("helmet");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 4 * 1024 * 1024 });

app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'", "ws:", "wss:"],
      mediaSrc: ["'self'", "blob:"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.static("public", { etag: true, maxAge: "1h" }));
app.get("/health", (_req, res) => res.json({ ok: true }));

// In-memory only: a restart intentionally destroys all active rooms.
const rooms = new Map();
const alerts = [];
let emergencyShutdown = false;
const ROOM_TTL_MS = 30 * 60 * 1000;
const MAX_TEXT_CHARS = 8000;

function alert(type, detail) {
  const item = { at: new Date().toISOString(), type, detail: String(detail).slice(0, 180) };
  alerts.unshift(item);
  if (alerts.length > 100) alerts.pop();
  console.warn("[SECURITY]", JSON.stringify(item));
  io.to("owner-dashboard").emit("security-alert", item);
}
function destroyRoom(roomId, reason) {
  const room = rooms.get(roomId);
  if (!room) return;
  io.to(roomId).emit("room-ended", { reason });
  io.in(roomId).socketsLeave(roomId);
  rooms.delete(roomId);
}
setInterval(() => {
  const now = Date.now();
  for (const [id, room] of rooms) {
    if (now - room.createdAt > ROOM_TTL_MS) destroyRoom(id, "expired");
  }
}, 30_000).unref();

io.use((socket, next) => {
  if (emergencyShutdown) return next(new Error("Temporarily unavailable"));
  next();
});

io.on("connection", (socket) => {
  socket.data.roomId = null;
  socket.data.role = null;

  socket.on("create-room", (cb) => {
    if (emergencyShutdown) return cb?.({ ok: false, error: "Service paused" });
    const roomId = crypto.randomBytes(16).toString("hex");
    rooms.set(roomId, { host: socket.id, guest: null, createdAt: Date.now(), approved: false });
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.role = "host";
    cb?.({ ok: true, roomId });
  });

  socket.on("join-request", ({ roomId }, cb) => {
    const room = rooms.get(roomId);
    if (!room || room.approved || room.guest) {
      alert("join-rejected", "Invalid, expired, or already occupied invitation");
      return cb?.({ ok: false, error: "This invitation is unavailable." });
    }
    if (socket.id === room.host) return cb?.({ ok: false, error: "Cannot join your own room." });
    room.guest = socket.id;
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.role = "guest";
    io.to(room.host).emit("join-request", { requestId: socket.id });
    cb?.({ ok: true });
  });

  socket.on("approve-guest", ({ requestId }, cb) => {
    const roomId = socket.data.roomId;
    const room = rooms.get(roomId);
    if (!room || socket.data.role !== "host" || room.guest !== requestId) {
      return cb?.({ ok: false, error: "Request is no longer valid." });
    }
    room.approved = true;
    io.to(requestId).emit("join-approved");
    cb?.({ ok: true });
  });

  socket.on("reject-guest", ({ requestId }, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room || socket.data.role !== "host" || room.guest !== requestId) {
      return cb?.({ ok: false });
    }
    io.to(requestId).emit("join-rejected");
    io.sockets.sockets.get(requestId)?.leave(socket.data.roomId);
    room.guest = null;
    cb?.({ ok: true });
  });

  socket.on("chat-ciphertext", (payload) => {
    const room = rooms.get(socket.data.roomId);
    if (!room || !room.approved || !payload || typeof payload.ciphertext !== "string" ||
        payload.ciphertext.length > MAX_TEXT_CHARS) return;
    socket.to(socket.data.roomId).emit("chat-ciphertext", {
      ciphertext: payload.ciphertext,
      iv: payload.iv
    });
  });

  socket.on("photo-ciphertext", (payload, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room || !room.approved || !payload ||
        typeof payload.ciphertext !== "string" || payload.ciphertext.length > 4_000_000) {
      return cb?.({ ok: false, error: "Photo too large or session unavailable." });
    }
    // Relay only; do not persist or queue photos on the server.
    socket.to(socket.data.roomId).emit("photo-ciphertext", {
      ciphertext: payload.ciphertext, iv: payload.iv, mime: payload.mime
    });
    cb?.({ ok: true });
  });

  socket.on("leave-room", () => {
    const roomId = socket.data.roomId;
    if (roomId) destroyRoom(roomId, "participant-left");
  });

  socket.on("owner-auth", ({ pin }, cb) => {
    if (!process.env.OWNER_PIN || typeof pin !== "string" ||
        Buffer.byteLength(pin) !== Buffer.byteLength(process.env.OWNER_PIN) ||
        !crypto.timingSafeEqual(Buffer.from(pin), Buffer.from(process.env.OWNER_PIN))) {
      alert("owner-auth-failed", "Invalid owner dashboard authentication");
      return cb?.({ ok: false });
    }
    socket.join("owner-dashboard");
    cb?.({ ok: true, paused: emergencyShutdown, alerts: alerts.slice(0, 30) });
  });

  socket.on("owner-emergency-stop", ({ pin }, cb) => {
    if (!process.env.OWNER_PIN || pin !== process.env.OWNER_PIN) {
      alert("owner-action-rejected", "Invalid emergency-stop credential");
      return cb?.({ ok: false });
    }
    emergencyShutdown = true;
    for (const id of [...rooms.keys()]) destroyRoom(id, "service-paused");
    alert("emergency-shutdown", "Owner paused GhostChat and ended active rooms");
    cb?.({ ok: true });
  });

  socket.on("owner-resume", ({ pin }, cb) => {
    if (!process.env.OWNER_PIN || pin !== process.env.OWNER_PIN) return cb?.({ ok: false });
    emergencyShutdown = false;
    alert("service-resumed", "Owner resumed GhostChat");
    cb?.({ ok: true });
  });

  socket.on("disconnect", () => {
    const roomId = socket.data.roomId;
    if (roomId) {
      const room = rooms.get(roomId);
      if (room && (room.host === socket.id || room.guest === socket.id)) {
        destroyRoom(roomId, "participant-disconnected");
      }
    }
  });
});

const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", () => console.log(`GhostChat listening on ${port}`));