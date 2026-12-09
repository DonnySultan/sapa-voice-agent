import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { CallBrain, business } from "./brain.js";
import { listBookings } from "./store.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.PORT || 3000;
const PUBLIC_HOST = process.env.PUBLIC_HOST || ""; // e.g. sapa.onrender.com (no scheme)

function voiceTwiml(req) {
  const host = PUBLIC_HOST || req.headers.host;
  const greeting = (business.greetingId || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="wss://${host}/relay" welcomeGreeting="${greeting}" language="id-ID" interruptible="any" />
  </Connect>
</Response>`;
}

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "POST" && url.pathname === "/voice") {
    res.writeHead(200, { "Content-Type": "text/xml" });
    res.end(voiceTwiml(req));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/bookings") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(listBookings()));
    return;
  }
  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, business: business.businessName }));
    return;
  }
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/dashboard")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(readFileSync(join(root, "public", "index.html"), "utf8"));
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("not found");
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/relay") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

function sendText(ws, text) {
  // Send sentence-sized chunks so TTS can start speaking early.
  const chunks = text.match(/[^.!?…]+[.!?…]*\s*/g) || [text];
  chunks
    .map((c) => c.trim())
    .filter(Boolean)
    .forEach((chunk, i, arr) => {
      ws.send(JSON.stringify({ type: "text", token: chunk + " ", last: i === arr.length - 1 }));
    });
}

wss.on("connection", (ws) => {
  let brain = new CallBrain("");
  let callSid = "";
  ws.on("message", async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    try {
      if (msg.type === "setup") {
        callSid = msg.callSid || "";
        brain = new CallBrain(msg.from || "");
        console.log(`[call ${callSid}] setup from ${msg.from || "unknown"}`);
      } else if (msg.type === "prompt") {
        const text = (msg.voicePrompt || "").trim();
        if (!text) return;
        console.log(`[call ${callSid}] caller: ${text}`);
        const reply = await brain.reply(text);
        console.log(`[call ${callSid}] sapa: ${reply}`);
        if (ws.readyState === ws.OPEN) sendText(ws, reply);
      } else if (msg.type === "interrupt") {
        console.log(`[call ${callSid}] caller interrupted`);
      } else if (msg.type === "dtmf") {
        console.log(`[call ${callSid}] dtmf: ${msg.digit}`);
      } else if (msg.type === "error") {
        console.error(`[call ${callSid}] relay error:`, msg.description || msg);
      }
    } catch (err) {
      console.error(`[call ${callSid}] handler error`, err);
    }
  });
  ws.on("close", () => console.log(`[call ${callSid}] ended`));
});

server.listen(PORT, () => {
  console.log(`Sapa voice agent listening on :${PORT} for ${business.businessName}`);
  if (!process.env.GEMINI_API_KEY) console.warn("GEMINI_API_KEY is not set; the agent will answer with a fallback message.");
  if (!PUBLIC_HOST) console.warn("PUBLIC_HOST is not set; TwiML will use the request Host header.");
});
