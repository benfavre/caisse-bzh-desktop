// remote-support.mjs — Electron Remote Support controller connecting directly to
// live manage.inklura.fr (/api/manage/prism-remote-support + /api/manage/collab/live).
// Supports explicit opt-in ("Voir uniquement" vs "Voir et contrôler"), 6-char code,
// pinned red Stop/Consent banner, 60 fps ManageCollab cursor/laser/ink overlay,
// WebRTC window capture (renderer RTCPeerConnection) + capturePage() JPEG fallback,
// automatic password masking, and in-window sendInputEvent() control.

import os from "node:os";
import WebSocket from "ws";

export const REMOTE_SUPPORT_ORIGIN = "https://manage.inklura.fr";

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export class DesktopRemoteSupport {
  constructor({ win, appVersion, getWindowSize, onState, onOverlayEvent, onToast, log }) {
    this.win = win;
    this.appVersion = appVersion || "2.0.0";
    this.getWindowSize = getWindowSize;
    this.onState = onState;
    this.onOverlayEvent = onOverlayEvent;
    this.onToast = onToast;
    this.log = log || { info() {}, warn() {}, error() {} };
    this.origin = REMOTE_SUPPORT_ORIGIN;
    this.active = false;
    this.controlGranted = false;
    this.masked = false;
    this.webrtcConnected = false;
    this.peerConnected = false;
    this.sessionId = "";
    this.code = "";
    this.tabletToken = "";
    this.wsPath = "/api/manage/collab/live";
    this.agentName = "";
    this.agentColor = "#0369a1";
    this.iceServers = [];
    this.ws = null;
    this.pingTimer = null;
    this.frameTimer = null;
    this.frameSeq = 0;
    this.capturing = false;
  }

  snapshot() {
    return {
      active: this.active,
      controlGranted: this.controlGranted,
      masked: this.masked,
      webrtcConnected: this.webrtcConnected,
      peerConnected: this.peerConnected,
      sessionId: this.sessionId,
      code: this.code,
      agentName: this.agentName,
      agentColor: this.agentColor,
      iceServers: this.iceServers,
    };
  }

  #emitState() {
    this.onState?.(this.snapshot());
  }

  start(allowControl = false) {
    this.starting ??= this.#start(allowControl).finally(() => { this.starting = null; });
    return this.starting;
  }

  async #start(allowControl) {
    if (this.active) return { ok: true, ...this.snapshot() };
    const { width, height } = this.getWindowSize?.() || { width: 1280, height: 800 };
    const deviceName = `${os.hostname()} (${process.platform} ${process.arch})`;
    try {
      const res = await fetch(`${this.origin}/api/manage/prism-remote-support`, {
        method: "POST",
        signal: AbortSignal.timeout(12_000),
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "create",
          appId: "bzh.caisse.desktop",
          appName: `caisse.bzh Desktop ${this.appVersion}`,
          deviceName,
          platform: "desktop",
          width: Math.max(320, Math.round(width)),
          height: Math.max(320, Math.round(height)),
          controlGranted: !!allowControl,
        }),
      });
      const j = await res.json();
      if (!res.ok || !j?.ok) throw new Error(j?.error || `HTTP ${res.status}`);
      this.active = true;
      this.controlGranted = !!allowControl;
      this.masked = false;
      this.webrtcConnected = false;
      this.peerConnected = false;
      this.sessionId = String(j.sessionId || "");
      this.code = String(j.code || "");
      this.tabletToken = String(j.tabletToken || "");
      this.wsPath = String(j.wsPath || "/api/manage/collab/live");
      this.agentName = "";
      this.agentColor = "#0369a1";
      this.iceServers = [];
      this.frameSeq = 0;
      if (!this.sessionId || !this.code || !this.tabletToken) throw new Error("Session incomplète");
      await this.#connectSocket();
      if (!this.active) throw new Error("Session interrompue");
      return { ok: true, ...this.snapshot() };
    } catch (err) {
      await this.stop(true);
      this.log.warn("remote-support start failed", err.message);
      this.onToast?.(`Assistance impossible : ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  #connectSocket() {
    const wsOrigin = this.origin.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://");
    const url = `${wsOrigin}${this.wsPath}?mode=remote-support&session=${encodeURIComponent(this.sessionId)}&role=tablet&token=${encodeURIComponent(this.tabletToken)}`;
    // Manage checks the application origin before admitting the tablet.
    const ws = new WebSocket(url, { origin: this.origin, handshakeTimeout: 10_000 });
    let ready;
    const handshake = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Le support ne répond pas")), 12_000);
      ready = () => { clearTimeout(timer); resolve(); };
      ws.once("close", () => {
        clearTimeout(timer);
        reject(new Error("Connexion au support interrompue"));
      });
    });
    this.ws = ws;
    ws.addEventListener("open", () => {
      if (!this.active || this.ws !== ws) return;
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.active && this.ws?.readyState === WebSocket.OPEN) this.ws.send("ping");
      }, 18_000);
      clearInterval(this.frameTimer);
      this.frameTimer = setInterval(() => {
        if (!this.active) return;
        if (!this.masked && this.peerConnected && !this.webrtcConnected) {
          this.#captureFallbackFrame();
        }
      }, 360);
    });
    ws.addEventListener("message", (ev) => {
      if (!this.active || this.ws !== ws) return;
      const text = String(ev.data || "");
      if (text === "pong") return;
      this.#handleMessage(text, ready);
    });
    ws.addEventListener("close", () => {
      if (this.ws !== ws) return;
      if (this.active) {
        this.onToast?.("Connexion d'assistance interrompue");
        this.stop(true);
      }
    });
    ws.addEventListener("error", () => {
      this.log.warn("remote-support ws error");
    });
    return handshake;
  }

  #sendWs(type, data = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({ type, data }));
    } catch {}
  }

  #sendMeta(mode) {
    const { width, height } = this.getWindowSize?.() || { width: 1280, height: 800 };
    this.#sendWs("meta", {
      width: Math.max(320, Math.round(width)),
      height: Math.max(320, Math.round(height)),
      mode,
      masked: this.masked,
      controlGranted: this.controlGranted,
    });
  }

  setMasked(nextMasked) {
    const m = !!nextMasked;
    if (!this.active || m === this.masked) return;
    this.masked = m;
    this.#sendMeta(this.masked ? "masked" : this.webrtcConnected ? "webrtc" : "fallback");
    this.#emitState();
  }

  setControlGranted(allow) {
    if (!this.active) return;
    this.controlGranted = !!allow;
    this.#sendWs("consent", { controlGranted: this.controlGranted });
    this.onToast?.(this.controlGranted ? "Contrôle distant autorisé" : "Mode Voir uniquement activé");
    this.#emitState();
  }

  onRendererRtcSignal(msg) {
    if (!this.active || !msg) return;
    if (msg.type === "rtc_offer" && msg.sdp) {
      this.#sendWs("rtc_offer", { sdp: String(msg.sdp) });
    } else if (msg.type === "rtc_ice" && msg.candidate) {
      this.#sendWs("rtc_ice", {
        candidate: String(msg.candidate),
        sdpMid: String(msg.sdpMid || ""),
        sdpMLineIndex: Number(msg.sdpMLineIndex || 0),
      });
    } else if (msg.type === "rtc_state") {
      const live = msg.state === "connected" || msg.state === "completed";
      this.webrtcConnected = live;
      this.#sendMeta(this.masked ? "masked" : live ? "webrtc" : "fallback");
      this.#emitState();
    }
  }

  #handleMessage(raw, ready) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const type = String(msg?.type || "");
    const data = msg?.data && typeof msg.data === "object" ? msg.data : {};

    if (type === "rs_ready") {
      ready();
      this.iceServers = Array.isArray(data.iceServers) ? data.iceServers : [];
      this.peerConnected = !!data.peerPresent;
      if (data.agent) {
        this.agentName = String(data.agent.name || "Support");
        this.agentColor = String(data.agent.color || "#0369a1");
      }
      this.#emitState();
      if (this.peerConnected) {
        this.onOverlayEvent?.({ type: "start_webrtc", iceServers: this.iceServers });
        if (!this.masked) this.#captureFallbackFrame();
      }
    } else if (type === "rs_peer_joined") {
      this.peerConnected = true;
      this.agentName = String(data.name || "Support");
      this.agentColor = String(data.color || "#0369a1");
      if (Array.isArray(data.iceServers)) this.iceServers = data.iceServers;
      this.onToast?.(`${this.agentName} a rejoint la session`);
      this.#emitState();
      this.onOverlayEvent?.({ type: "start_webrtc", iceServers: this.iceServers });
      if (!this.masked) this.#captureFallbackFrame();
    } else if (type === "rs_peer_left") {
      this.peerConnected = false;
      this.webrtcConnected = false;
      this.onOverlayEvent?.({ type: "clear" });
      this.#emitState();
    } else if (type === "rs_cursor") {
      this.onOverlayEvent?.({
        type: "cursor",
        x: Number(data.x || 0),
        y: Number(data.y || 0),
        visible: data.visible !== false,
        click: !!data.click,
        laser: !!data.laser,
        name: String(data.name || this.agentName || "Support"),
        color: String(data.color || this.agentColor || "#0369a1"),
      });
    } else if (type === "rs_annotate") {
      this.onOverlayEvent?.({
        type: "annotate",
        kind: String(data.kind || "line"),
        x1: Number(data.x1 || 0),
        y1: Number(data.y1 || 0),
        x2: Number(data.x2 || 0),
        y2: Number(data.y2 || 0),
        color: String(data.color || this.agentColor || "#0369a1"),
        ttlMs: Number(data.ttlMs || 4400),
      });
    } else if (type === "rtc_answer") {
      this.onOverlayEvent?.({ type: "rtc_answer", sdp: String(data.sdp || "") });
    } else if (type === "rtc_ice") {
      this.onOverlayEvent?.({
        type: "rtc_ice",
        candidate: String(data.candidate || ""),
        sdpMid: String(data.sdpMid || ""),
        sdpMLineIndex: Number(data.sdpMLineIndex || 0),
      });
    } else if (type === "rs_request_frame") {
      if (!this.masked) this.#captureFallbackFrame();
    } else if (type === "rs_control") {
      if (this.peerConnected && this.controlGranted && !this.masked) this.#injectControl(data);
    } else if (type === "rs_ended") {
      this.onToast?.("Assistance terminée par le support");
      this.stop(false);
    }
  }

  async #captureFallbackFrame() {
    if (this.capturing || !this.win || this.win.isDestroyed() || this.masked) return;
    this.capturing = true;
    try {
      const socket = this.ws;
      const img = await this.win.webContents.capturePage();
      if (this.masked || !this.peerConnected || this.ws !== socket || !this.active) return;
      const orig = img.getSize();
      if (!orig.width || !orig.height) return;
      const maxSide = 720;
      const scale = Math.min(1, maxSide / Math.max(orig.width, orig.height));
      const resized = scale < 1
        ? img.resize({ width: Math.max(160, Math.round(orig.width * scale)), quality: "good" })
        : img;
      const jpeg = resized.toJPEG(62);
      if (jpeg.length > 96_000) return;
      this.#sendWs("frame", {
        jpeg: jpeg.toString("base64"),
        width: orig.width,
        height: orig.height,
        seq: ++this.frameSeq,
        masked: false,
      });
    } catch {
      // Ignore transient capture errors during window minimize/resize
    } finally {
      this.capturing = false;
    }
  }

  #injectControl(data) {
    if (!this.win || this.win.isDestroyed() || !this.controlGranted || this.masked) return;
    const wc = this.win.webContents;
    const { width: w, height: h } = this.getWindowSize?.() || { width: 1280, height: 800 };
    if (w <= 0 || h <= 0) return;
    // Never allow remote clicks inside the pinned top 44px Stop/Consent banner.
    const minY = 44;
    const kind = String(data.kind || "");

    if (kind === "tap") {
      const x = Math.round(clamp(Number(data.x ?? 0.5) * w, 1, w - 1));
      const y = Math.round(clamp(Number(data.y ?? 0.5) * h, minY, h - 1));
      wc.sendInputEvent({ type: "mouseMove", x, y });
      wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    } else if (kind === "drag") {
      const x1 = Math.round(clamp(Number(data.x1 ?? 0.5) * w, 1, w - 1));
      const y1 = Math.round(clamp(Number(data.y1 ?? 0.5) * h, minY, h - 1));
      const x2 = Math.round(clamp(Number(data.x2 ?? 0.5) * w, 1, w - 1));
      const y2 = Math.round(clamp(Number(data.y2 ?? 0.5) * h, minY, h - 1));
      wc.sendInputEvent({ type: "mouseMove", x: x1, y: y1 });
      wc.sendInputEvent({ type: "mouseDown", x: x1, y: y1, button: "left", clickCount: 1 });
      wc.sendInputEvent({ type: "mouseMove", x: x2, y: y2, button: "left" });
      wc.sendInputEvent({ type: "mouseUp", x: x2, y: y2, button: "left", clickCount: 1 });
    } else if (kind === "scroll") {
      const x = Math.round(clamp(Number(data.x ?? 0.5) * w, 1, w - 1));
      const y = Math.round(clamp(Number(data.y ?? 0.5) * h, minY, h - 1));
      const dx = Math.round(Number(data.dx || 0));
      const dy = Math.round(Number(data.dy || 0));
      wc.sendInputEvent({ type: "mouseWheel", x, y, deltaX: dx, deltaY: -dy, canScroll: true });
    } else if (kind === "text") {
      const text = String(data.text || "").slice(0, 120);
      for (const ch of text) {
        if (ch === "\n" || ch === "\r") {
          wc.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
          wc.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
        } else if (ch === "\b") {
          wc.sendInputEvent({ type: "keyDown", keyCode: "Backspace" });
          wc.sendInputEvent({ type: "keyUp", keyCode: "Backspace" });
        } else {
          wc.sendInputEvent({ type: "char", keyCode: ch });
        }
      }
    } else if (kind === "back") {
      wc.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      wc.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    }
  }

  async stop(notifyPeer = true) {
    if (!this.active && !this.ws) return;
    this.active = false;
    this.peerConnected = false;
    this.webrtcConnected = false;
    this.controlGranted = false;
    this.masked = false;
    clearInterval(this.pingTimer);
    clearInterval(this.frameTimer);
    this.pingTimer = null;
    this.frameTimer = null;

    const sid = this.sessionId;
    const tok = this.tabletToken;
    this.sessionId = "";
    this.code = "";
    this.tabletToken = "";

    if (notifyPeer && this.ws?.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: "end", data: {} })); } catch {}
    }
    try { this.ws?.close(); } catch {}
    this.ws = null;

    this.onOverlayEvent?.({ type: "stop" });
    this.#emitState();

    if (notifyPeer && sid && tok) {
      await fetch(`${this.origin}/api/manage/prism-remote-support`, {
        method: "POST",
        signal: AbortSignal.timeout(5_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "end", sessionId: sid, role: "tablet", token: tok }),
      }).catch(() => {});
    }
  }
}
