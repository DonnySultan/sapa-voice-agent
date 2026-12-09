// Sapa voice agent — Deno Deploy entry point.
// Same behaviour as src/server.js (Node), adapted to Deno.serve,
// native WebSocket upgrade, and Deno KV storage (see store.js).

import { CallBrain, business } from "./brain.js";
import { listBookings } from "./store.js";

const PUBLIC_HOST = Deno.env.get("PUBLIC_HOST") || ""; // e.g. sapa.deno.net (no scheme)

const dashboardHtml = await Deno.readTextFile(new URL("./index.html", import.meta.url));

function voiceTwiml(req) {
  const host = PUBLIC_HOST || new URL(req.url).host;
  const greeting = (business.greetingId || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="wss://${host}/relay" welcomeGreeting="${greeting}" language="id-ID" interruptible="any" />
  </Connect>
</Response>`;
}

function sendText(socket, text) {
  // Send sentence-sized chunks so TTS can start speaking early.
  const chunks = text.match(/[^.!?…]+[.!?…]*\s*/g) || [text];
  chunks
    .map((c) => c.trim())
    .filter(Boolean)
    .forEach((chunk, i, arr) => {
      socket.send(JSON.stringify({ type: "text", token: chunk + " ", last: i === arr.length - 1 }));
    });
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  if (req.method === "POST" && url.pathname === "/voice") {
    return new Response(voiceTwiml(req), { headers: { "Content-Type": "text/xml" } });
  }

  if (req.method === "GET" && url.pathname === "/api/bookings") {
    return Response.json(await listBookings());
  }

  if (req.method === "GET" && url.pathname === "/health") {
    return Response.json({ ok: true, business: business.businessName });
  }

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/dashboard")) {
    return new Response(dashboardHtml, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  if (url.pathname === "/relay") {
    const { socket, response } = Deno.upgradeWebSocket(req);
    let brain = new CallBrain("");
    let callSid = "";

    socket.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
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
          if (socket.readyState === WebSocket.OPEN) sendText(socket, reply);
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
    };
    socket.onclose = () => console.log(`[call ${callSid}] ended`);
    return response;
  }

  return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
});
