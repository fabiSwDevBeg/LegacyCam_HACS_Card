const legacyCamOverlays = [
  ["motion", "Mostra movimento", "Show motion"],
  ["faces", "Mostra volti", "Show faces"],
  ["people", "Mostra persone", "Show people"],
];
const legacyCamAudio = {
  listen: ["microphone_entity", "mdi:volume-off", "mdi:volume-high", "Ascolta", "Listen"],
  talk: ["speaker_entity", "mdi:microphone-off", "mdi:microphone", "Parla", "Talk"],
};
const supportsTalkback = capabilities =>
  capabilities?.two_way_audio === true && capabilities.frontend_stream_types?.includes("web_rtc");
const tuyaTalkErrors = {
  unauthorized: ["L’utente Home Assistant non può controllare questa telecamera.", "This Home Assistant user cannot control the camera."],
  busy: ["Lo speaker è già in uso.", "The speaker is already in use."],
  speaker_start_failed: ["La telecamera non ha aperto lo speaker.", "The Tuya camera did not open its speaker."],
  speaker_disconnected: ["La telecamera ha chiuso lo speaker.", "The Tuya camera closed its speaker."],
  camera_unavailable: ["La telecamera è diventata non disponibile.", "The Tuya camera became unavailable."],
  no_browser_audio: ["Home Assistant non ha ricevuto audio dal microfono.", "Home Assistant received no microphone audio."],
  browser_audio_stopped: ["L’audio dal microfono si è interrotto.", "Microphone audio stopped reaching Home Assistant."],
};
const legacyCamTalkWorklet = `
  class LegacyCamMicrophone extends AudioWorkletProcessor {
    constructor() {
      super();
      this.batch = new Float32Array(2048);
      this.length = 0;
    }

    process(inputs) {
      const input = inputs[0]?.[0];
      if (!input) return true;
      for (let offset = 0; offset < input.length;) {
        const count = Math.min(input.length - offset, this.batch.length - this.length);
        this.batch.set(input.subarray(offset, offset + count), this.length);
        offset += count;
        this.length += count;
        if (this.length === this.batch.length) {
          this.port.postMessage(this.batch, [this.batch.buffer]);
          this.batch = new Float32Array(2048);
          this.length = 0;
        }
      }
      return true;
    }
  }
  registerProcessor("legacycam-microphone", LegacyCamMicrophone);
`;

function pcmResampler(sourceRate) {
  const step = sourceRate / 16000;
  let position = 0;
  let previous = 0;
  return input => {
    let bytes = "";
    for (; position < input.length - 1; position += step) {
      const index = Math.floor(position);
      const first = index < 0 ? previous : input[index];
      const sample = first + (input[index + 1] - first) * (position - index);
      const pcm = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
      bytes += String.fromCharCode(pcm & 255, (pcm >> 8) & 255);
    }
    position -= input.length;
    previous = input[input.length - 1];
    return bytes;
  };
}

class LegacyCamCard extends HTMLElement {

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._rendered = false;
    this._viewerOpen = false;
    this._streamRetryTimer = null;
    this._audio = {};
    this._stopWhenHidden = () => { if (document.hidden) this._stopAudio(); };
  }

  setConfig(config) {
    if (!config.camera_entity) {
      throw new Error("camera_entity is required");
    }

    if (this.config && ["camera_entity", "microphone_entity", "speaker_entity"].some(key =>
      (this.config[key] || "") !== (config[key] || "")
    )) this._stopAudio();
    this.config = {
      online_entity: "",
      flash_entity: "",
      night_vision_entity: "",
      microphone_entity: "",
      speaker_entity: "",
      motion_entity: "",
      recording_entity: "",
      rotation: 0,
      ...config
    };

    if (this._rendered) {
      this._update();
    }
  }

  set hass(hass) {
    this._hass = hass;

    if (!this._rendered) {
      this._render();
    }

    this._update();
  }

  connectedCallback() {
    document.addEventListener("visibilitychange", this._stopWhenHidden);
    if (this._rendered) this._update();
  }

  disconnectedCallback() {
    document.removeEventListener("visibilitychange", this._stopWhenHidden);
    this._stopAudio();
    this._speakerCapability = undefined;
    if (this._streamRetryTimer) {
      clearTimeout(this._streamRetryTimer);
      this._streamRetryTimer = null;
    }

    for (const id of ["preview", "stream"]) {
      const image = this.shadowRoot.getElementById(id);
      image?.removeAttribute("src");
      if (image) image.dataset.source = "";
    }
  }

  _render() {
    const audioButtons = Object.keys(legacyCamAudio).map(mode =>
      `<button class="tool" data-audio="${mode}" type="button"><ha-icon></ha-icon></button>`
    ).join("");
    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
        }

        ha-card {
          overflow: hidden;
          background: var(--ha-card-background, var(--card-background-color));
          color: var(--primary-text-color);
        }

        .frame {
          position: relative;
          width: 100%;
          aspect-ratio: 4 / 3;
          background: var(--secondary-background-color);
          overflow: hidden;
          cursor: pointer;
        }

        .connectivity {
          position: absolute;
          z-index: 1;
          top: 12px;
          right: 12px;
          width: 10px;
          height: 10px;
          border: 2px solid rgba(255,255,255,.9);
          border-radius: 50%;
          background: var(--error-color, #db4437);
          box-shadow: 0 1px 5px rgba(0,0,0,.65);
        }

        .connectivity.online {
          background: var(--success-color, #43a047);
        }

        .preview,
        .stream {
          width: 100%;
          height: 100%;
          object-fit: contain;
          display: block;
          transform-origin: center;
          background: #000;
        }

        .flash {
          position: absolute;
          left: 12px;
          bottom: 12px;
          width: 44px;
          height: 44px;
          border: 0;
          border-radius: 50%;
          display: grid;
          place-items: center;
          color: var(--primary-text-color);
          background: var(--ha-card-background, var(--card-background-color));
          box-shadow: var(--ha-card-box-shadow, 0 2px 8px rgba(0, 0, 0, 0.28));
          cursor: pointer;
          opacity: 0.92;
        }

        .flash[disabled] {
          opacity: 0.45;
          cursor: default;
        }

        .flash[hidden] {
          display: none;
        }

        .night {
          position: absolute;
          left: 12px;
          top: 12px;
          background: var(--ha-card-background, var(--card-background-color));
          color: var(--primary-text-color);
          border: 0;
          border-radius: 18px;
          padding: 8px;
          font: inherit;
          font-size: 13px;
        }

        .flash.on {
          color: var(--warning-color, #f9c74f);
        }

        .tools {
          position: absolute;
          right: 12px;
          bottom: 12px;
          display: flex;
          gap: 8px;
        }

        .tool {
          width: 44px;
          height: 44px;
          border: 0;
          border-radius: 50%;
          display: none;
          place-items: center;
          color: var(--primary-text-color);
          background: var(--ha-card-background, var(--card-background-color));
          box-shadow: var(--ha-card-box-shadow, 0 2px 8px rgba(0, 0, 0, 0.28));
          cursor: pointer;
          opacity: 0.92;
        }

        .tool.visible {
          display: grid;
        }

        .tool[disabled] {
          opacity: 0.45;
          cursor: default;
        }

        .tool.on {
          color: var(--accent-color, #03a9f4);
        }
        .audio-status {
          position: absolute;
          right: 12px;
          bottom: 62px;
          max-width: calc(100% - 24px);
          color: var(--primary-text-color);
          background: var(--ha-card-background, var(--card-background-color));
          border-radius: 6px;
          padding: 4px 8px;
          pointer-events: none;
        }
        .audio-status:empty { display: none; }

        .tool.recording.on {
          color: var(--error-color, #db4437);
        }

        .viewer {
          position: fixed;
          inset: 0;
          z-index: 999;
          display: none;
          background: rgba(0, 0, 0, 0.92);
        }

        .viewer.open {
          display: grid;
          place-items: center;
        }

        .viewer-inner {
          position: relative;
          width: 100vw;
          height: 100vh;
        }

        .close {
          position: absolute;
          top: 12px;
          right: 12px;
          width: 44px;
          height: 44px;
          border: 0;
          border-radius: 50%;
          display: grid;
          place-items: center;
          color: var(--primary-text-color);
          background: var(--ha-card-background, var(--card-background-color));
          cursor: pointer;
          z-index: 1;
        }
      </style>

      <ha-card>
        <div class="frame" id="previewFrame">
          <img class="preview" id="preview" alt="" />
          <span class="connectivity" id="online" role="img"></span>
          <select class="night" id="night" hidden></select>
          <button class="flash" id="flash" type="button">
            <ha-icon icon="mdi:flash"></ha-icon>
          </button>
          <div class="tools">
            ${audioButtons}
            <button class="tool motion" id="motion" type="button" title="Motion detection">
              <ha-icon icon="mdi:motion-sensor"></ha-icon>
            </button>
            <button class="tool recording" id="recording" type="button" title="Recording">
              <ha-icon icon="mdi:record-rec"></ha-icon>
            </button>
          </div>
          <div class="audio-status" role="status"></div>
        </div>
      </ha-card>

      <div class="viewer" id="viewer">
        <div class="viewer-inner">
          <button class="close" id="close" type="button">
            <ha-icon icon="mdi:close"></ha-icon>
          </button>
          <img class="stream" id="stream" alt="" />
          <span class="connectivity" id="viewerOnline" role="img"></span>
          <select class="night" id="viewerNight" hidden></select>
          <button class="flash" id="viewerFlash" type="button">
            <ha-icon icon="mdi:flash"></ha-icon>
          </button>
          <div class="tools">${audioButtons}</div>
          <div class="audio-status" role="status"></div>
        </div>
      </div>
    `;

    this.shadowRoot.getElementById("previewFrame").addEventListener("click", () => this._openViewer());
    this.shadowRoot.getElementById("close").addEventListener("click", () => this._closeViewer());
    this.shadowRoot.getElementById("flash").addEventListener("click", (event) => this._toggleFlash(event));
    this.shadowRoot.getElementById("viewerFlash").addEventListener("click", (event) => this._toggleFlash(event));
    for (const id of ["night", "viewerNight"]) {
      const select = this.shadowRoot.getElementById(id);
      select.addEventListener("click", (event) => event.stopPropagation());
      select.addEventListener("change", () => this._setNightVision(select.value));
    }
    this.shadowRoot.getElementById("motion").addEventListener("click", (event) => this._toggleConfiguredSwitch(event, "motion_entity"));
    this.shadowRoot.getElementById("recording").addEventListener("click", (event) => this._toggleConfiguredSwitch(event, "recording_entity"));
    for (const button of this.shadowRoot.querySelectorAll("[data-audio]")) {
      button.addEventListener("click", event => {
        event.stopPropagation();
        void this._toggleAudio(button.dataset.audio);
      });
    }
    this.shadowRoot.getElementById("preview").addEventListener("error", (event) => this._scheduleStreamRetry(event.currentTarget));
    this.shadowRoot.getElementById("stream").addEventListener("error", (event) => this._scheduleStreamRetry(event.currentTarget));

    this._rendered = true;
  }

  _update() {
    if (!this.isConnected || !this._hass || !this.config) return;

    const camera = this._cameraState();
    const rotation = this._rotation();
    const connectivity = this.config.online_entity && this._hass.states[this.config.online_entity];
    const online = connectivity ? connectivity.state === "on" : this._cameraReady(camera);
    for (const id of ["online", "viewerOnline"]) {
      const indicator = this.shadowRoot.getElementById(id);
      const label = online ? "Online" : "Offline";
      indicator.classList.toggle("online", online);
      indicator.title = label;
      indicator.setAttribute("aria-label", label);
    }

    const source = this._cameraReady(camera) ? this._cameraProxyUrl(true) : "";
    for (const [id, active] of [["preview", !this._viewerOpen], ["stream", this._viewerOpen]]) {
      const image = this.shadowRoot.getElementById(id);
      const url = active ? source : "";
      if (image.dataset.source !== url) {
        if (url) image.src = url;
        else image.removeAttribute("src");
        image.dataset.source = url;
      }
      image.style.transform = `rotate(${rotation}deg)`;
    }

    this._updateFlashButton(this.shadowRoot.getElementById("flash"));
    this._updateFlashButton(this.shadowRoot.getElementById("viewerFlash"));
    this._updateConfiguredSwitchButton(this.shadowRoot.getElementById("motion"), "motion_entity");
    this._updateConfiguredSwitchButton(this.shadowRoot.getElementById("recording"), "recording_entity");
    this._updateNightVision();
    this._updateAudio();
  }

  _nightEntity() {
    return this.config.night_vision_entity || this._cameraState()?.attributes?.night_vision_entity;
  }

  _audioLabel(italian, english) {
    return this._hass?.language?.startsWith("it") ? italian : english;
  }

  _updateAudio() {
    for (const [mode, [key, offIcon, onIcon, italian, english]] of Object.entries(legacyCamAudio)) {
      const entity = this.config[key];
      const source = this._hass.states[entity];
      const available = Boolean(source) && this._cameraReady(source);
      if (mode === "talk") this._checkSpeaker(available ? entity : undefined, source?.attributes?.legacycam_tuya_speaker === true);
      const ready = available && (mode === "talk"
        ? this._speakerCapability?.supported === true
        : source.attributes.legacycam_audio === true);
      if (!ready && this._audio[mode]) this._stopAudio(mode, false);
      const active = Boolean(this._audio[mode]?.active);
      for (const button of this.shadowRoot.querySelectorAll(`[data-audio="${mode}"]`)) {
        const label = mode === "talk" && this._speakerCapability?.supported === false
          ? this._audioLabel("Parla · l’entità non supporta l’audio bidirezionale WebRTC", "Talk · this entity has no WebRTC talkback")
          : this._audioLabel(italian, english);
        button.classList.toggle("visible", Boolean(entity));
        button.classList.toggle("on", active);
        button.disabled = !ready;
        button.title = label;
        button.setAttribute("aria-label", label);
        button.setAttribute("aria-pressed", String(active));
        button.querySelector("ha-icon").setAttribute("icon", active ? onIcon : offIcon);
      }
    }
  }

  _checkSpeaker(entity, tuya) {
    if (entity === this._speakerCapability?.entity && tuya === this._speakerCapability?.tuya) return;
    if (!entity) {
      this._speakerCapability = undefined;
      return;
    }
    const check = {entity, tuya};
    this._speakerCapability = check;
    if (tuya) {
      check.supported = true;
      return;
    }
    this._hass.callWS({type: "camera/capabilities", entity_id: entity}).then(
      capabilities => this._setSpeakerCapability(check, Boolean(supportsTalkback(capabilities))),
      () => this._setSpeakerCapability(check, false)
    );
  }

  _setSpeakerCapability(check, supported) {
    if (check !== this._speakerCapability) return;
    check.supported = supported;
    if (this._rendered && this.isConnected) this._updateAudio();
  }

  _audioStatus(message) {
    for (const status of this.shadowRoot.querySelectorAll(".audio-status")) status.textContent = message;
  }

  _stopAudio(mode, refresh = true) {
    for (const key of mode ? [mode] : Object.keys(this._audio)) {
      const session = this._audio[key];
      if (!session) continue;
      delete this._audio[key];
      clearTimeout(session.timer);
      session.local?.getTracks().forEach(track => track.stop());
      session.peer?.close();
      session.cancelCapture?.();
      session.source?.disconnect();
      session.processor?.port?.close();
      session.processor?.disconnect();
      session.mute?.disconnect();
      session.context?.close().catch(() => {});
      session.subscription?.then(unsubscribe => unsubscribe()).catch(() => {});
    }
    if (!mode) this._audioStatus("");
    if (refresh && this._rendered && this.isConnected && this.config && this._hass) this._updateAudio();
  }

  _audioError(mode, session, message) {
    if (this._audio[mode] !== session) return;
    this._stopAudio(mode);
    this._audioStatus(message);
  }

  async _toggleAudio(mode) {
    this._audioStatus("");
    if (this._audio[mode]) {
      this._stopAudio(mode);
      return;
    }
    const session = {};
    this._audio[mode] = session;
    this._audioStatus(this._audioLabel("Connessione audio…", "Connecting audio…"));
    const setupTimeout = mode === "talk" && this._speakerCapability?.tuya ? 35000 : 12000;
    session.timer = setTimeout(() => this._audioError(mode, session,
      this._audioLabel("Nessuna risposta dal canale audio.", "No response from the audio channel.")), setupTimeout);
    try {
      if (mode === "listen") await this._listen(session);
      else await this._talk(session);
    } catch (error) {
      this._audioError(mode, session, error.message || this._audioLabel("Audio non disponibile.", "Audio unavailable."));
    }
  }

  async _listen(session) {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) throw new Error(this._audioLabel("Audio non supportato dal browser.", "Browser audio is unavailable."));
    const context = session.context = new Context();
    await context.resume();
    if (this._audio.listen !== session) return;
    session.subscription = this._hass.connection.subscribeMessage(packet => {
      if (this._audio.listen !== session) return;
      if (packet.closed) {
        this._audioError("listen", session, this._audioLabel("Audio della telecamera interrotto.", "Camera audio disconnected."));
        return;
      }
      if (!session.active) {
        session.active = true;
        this._audioStatus("");
        this._updateAudio();
      }
      clearTimeout(session.timer);
      session.timer = setTimeout(() => this._audioError("listen", session,
        this._audioLabel("Nessun audio dalla telecamera.", "No audio from the camera.")), 6000);
      const now = context.currentTime;
      if (session.next > now + 0.35) return;
      const pcm = atob(packet.pcm);
      const buffer = context.createBuffer(packet.channels, pcm.length / (2 * packet.channels), packet.rate);
      for (let channel = 0; channel < packet.channels; channel++) {
        const samples = buffer.getChannelData(channel);
        for (let i = 0; i < samples.length; i++) {
          const offset = (i * packet.channels + channel) * 2;
          samples[i] = ((pcm.charCodeAt(offset + 1) << 24) >> 16 | pcm.charCodeAt(offset)) / 32768;
        }
      }
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(context.destination);
      const start = session.next >= now ? session.next : now + 0.08;
      node.start(start);
      session.next = start + buffer.duration;
    }, {type: "legacycam/audio/subscribe", entity_id: this.config.microphone_entity}, {resubscribe: false});
    await session.subscription;
  }

  async _talk(session) {
    const entity_id = this.config.speaker_entity;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(this._audioLabel("Per parlare serve Home Assistant in HTTPS.", "Talking requires Home Assistant over HTTPS."));
    }
    if (this._hass.states[entity_id]?.attributes?.legacycam_tuya_speaker === true) {
      await this._talkTuya(session, entity_id);
      return;
    }
    const ws = (type, options = {}) => this._hass.callWS({type, entity_id, ...options});
    const capabilities = await ws("camera/capabilities");
    if (this._audio.talk !== session) return;
    if (!supportsTalkback(capabilities)) {
      throw new Error(this._audioLabel("Questa entità non offre un canale WebRTC per parlare.", "This entity has no WebRTC talkback."));
    }
    const {configuration, dataChannel} = await ws("camera/webrtc/get_client_config");
    if (this._audio.talk !== session) return;
    const local = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true}});
    if (this._audio.talk !== session) {
      local.getTracks().forEach(track => track.stop());
      return;
    }
    session.local = local;
    const peer = session.peer = new RTCPeerConnection(configuration);
    const audio = peer.addTransceiver(local.getAudioTracks()[0], {direction: "sendonly"});
    if (dataChannel) peer.createDataChannel(dataChannel);
    const outgoing = [], incoming = [];
    let session_id;
    const fail = err => this._audioError("talk", session, err?.message ||
      this._audioLabel("Collegamento all’altoparlante interrotto.", "Speaker connection ended."));
    const send = candidate => ws("camera/webrtc/candidate", {session_id, candidate}).catch(fail);
    peer.onicecandidate = ({candidate}) => {
      if (!candidate) return;
      if (session_id) send(candidate.toJSON());
      else outgoing.push(candidate.toJSON());
    };
    peer.onconnectionstatechange = () => {
      if (this._audio.talk !== session) return;
      if (["failed", "closed", "disconnected"].includes(peer.connectionState)) fail();
      if (peer.connectionState === "connected" && audio.currentDirection === "sendonly") {
        clearTimeout(session.timer);
        session.active = true;
        this._audioStatus("");
        this._updateAudio();
      }
    };
    await peer.setLocalDescription(await peer.createOffer());
    if (this._audio.talk !== session) return;
    session.subscription = this._hass.connection.subscribeMessage(async event => {
      if (this._audio.talk !== session) return;
      try {
        if (event.type === "session") {
          session_id = event.session_id;
          outgoing.splice(0).forEach(send);
        } else if (event.type === "answer") {
          await peer.setRemoteDescription({type: "answer", sdp: event.answer});
          if (audio.currentDirection !== "sendonly") throw new Error(this._audioLabel("L’altoparlante ha rifiutato il microfono.", "The speaker rejected the microphone."));
          for (const candidate of incoming.splice(0)) await peer.addIceCandidate(candidate);
        } else if (event.type === "candidate") {
          if (peer.remoteDescription) await peer.addIceCandidate(event.candidate);
          else incoming.push(event.candidate);
        } else if (event.type === "error") fail(event);
      } catch (error) {
        fail(error);
      }
    }, {type: "camera/webrtc/offer", entity_id, offer: peer.localDescription.sdp}, {resubscribe: false});
    await session.subscription;
  }

  async _talkTuya(session, entity_id) {
    const Context = window.AudioContext || window.webkitAudioContext;
    const context = session.context = new Context();
    const resumed = context.resume().then(() => true, () => false);
    const local = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true}});
    if (this._audio.talk !== session) {
      local.getTracks().forEach(track => track.stop());
      return;
    }
    session.local = local;
    const ready = await resumed;
    if (this._audio.talk !== session) return;
    if (!ready) throw new Error(this._audioLabel("Impossibile avviare l’audio del browser.", "Browser audio could not start."));
    const fail = code => this._audioError("talk", session, this._audioLabel(...(
      tuyaTalkErrors[code] || tuyaTalkErrors.camera_unavailable
    )));
    const encode = pcmResampler(context.sampleRate);
    let pending = "";
    let confirmInput;
    const capture = new Promise(resolve => { confirmInput = resolve; });
    session.cancelCapture = () => confirmInput(false);
    const receive = input => {
      if (this._audio.talk !== session || !input?.length) return;
      confirmInput(true);
      if (!session.active) return;
      pending = (pending + encode(input)).slice(-4096);
      if (session.sending || pending.length < 640) return;
      session.sending = true;
      this._hass.callWS({type: "legacycam/tuya_talk/audio", entity_id, pcm: btoa(pending)})
        .catch(error => fail(error.code)).finally(() => { session.sending = false; });
      pending = "";
    };
    const processor = await this._createTalkProcessor(session, receive);
    if (this._audio.talk !== session) return;
    const source = session.source = context.createMediaStreamSource(local);
    const mute = session.mute = context.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);
    const captureDeadline = setTimeout(session.cancelCapture, 4000);
    const captured = await capture;
    clearTimeout(captureDeadline);
    delete session.cancelCapture;
    if (this._audio.talk !== session) return;
    if (!captured) throw new Error(this._audioLabel(
      "Chrome ha aperto il microfono, ma la card non riceve campioni audio.",
      "The browser opened the microphone, but the card received no audio samples.",
    ));

    session.subscription = this._hass.connection.subscribeMessage(
      event => { if (event.closed) fail(event.reason); }, {type: "legacycam/tuya_talk/start", entity_id},
      {resubscribe: false},
    );
    try {
      await session.subscription;
    } catch (error) {
      fail(error.code);
      return;
    }
    if (this._audio.talk !== session) return;
    clearTimeout(session.timer);
    session.active = true;
    this._audioStatus("");
    this._updateAudio();
  }

  async _createTalkProcessor(session, receive) {
    const context = session.context;
    if (context.audioWorklet && window.AudioWorkletNode) {
      const url = URL.createObjectURL(new Blob([legacyCamTalkWorklet], {type: "text/javascript"}));
      try {
        await context.audioWorklet.addModule(url);
        if (this._audio.talk !== session) return;
        const processor = session.processor = new window.AudioWorkletNode(context, "legacycam-microphone", {
          channelCount: 1, channelCountMode: "explicit",
        });
        processor.port.onmessage = event => receive(event.data);
        return processor;
      } catch {
        if (this._audio.talk !== session) return;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    const processor = session.processor = context.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = event => receive(event.inputBuffer.getChannelData(0));
    return processor;
  }

  _updateNightVision() {
    const state = this._hass.states[this._nightEntity()];
    const options = state?.attributes?.options || [];
    const italian = this._hass.language?.startsWith("it");
    const title = italian ? "Visione notturna" : "Night vision";
    const labels = italian ? {auto: "Auto", on: "Attiva", off: "Spenta"} : {auto: "Auto", on: "On", off: "Off"};
    for (const id of ["night", "viewerNight"]) {
      const select = this.shadowRoot.getElementById(id);
      select.hidden = !options.length;
      select.disabled = !options.includes(state?.state);
      select.setAttribute("aria-label", title);
      select.title = title;
      const key = JSON.stringify([title, ...options]);
      if (select.dataset.options !== key) {
        select.replaceChildren(...options.map(value => new Option("☾ " + (labels[value] || value), value)));
        select.dataset.options = key;
      }
      select.value = state?.state || "";
    }
  }

  async _setNightVision(option) {
    const entity = this._nightEntity();
    if (!entity?.startsWith("select.") || !this._hass.states[entity]?.attributes?.options?.includes(option)) return;
    try {
      await this._hass.callService("select", "select_option", {entity_id: entity, option});
    } finally {
      this._updateNightVision();
    }
  }

  _cameraState() {
    return this._hass?.states?.[this.config.camera_entity];
  }

  _cameraReady(camera = this._cameraState()) {
    return Boolean(camera && camera.state !== "unavailable" && camera.state !== "unknown");
  }

  _flashState() {
    return this.config.flash_entity ? this._hass?.states?.[this.config.flash_entity] : null;
  }

  _configuredSwitchState(key) {
    const entity = this.config[key];
    return entity ? this._hass?.states?.[entity] : null;
  }

  _rotation() {
    const value = Number(this.config.rotation || 0);
    return [0, 90, 180, 270].includes(value) ? value : 0;
  }

  _cameraProxyUrl(stream) {
    const entityId = this.config.camera_entity;
    const token = this._cameraState()?.attributes?.access_token;
    const path = stream ? "camera_proxy_stream" : "camera_proxy";
    const query = token ? `?token=${encodeURIComponent(token)}` : "";

    return `/api/${path}/${entityId}${query}`;
  }

  _openViewer() {
    if (!this._cameraReady()) return;
    this.shadowRoot.getElementById("viewer").classList.add("open");
    this._viewerOpen = true;
    this._update();
  }

  _closeViewer() {
    this.shadowRoot.getElementById("viewer").classList.remove("open");
    this._viewerOpen = false;
    this._stopAudio();
    this._update();
  }

  _updateFlashButton(button) {
    if (!button) return;

    const flash = this._flashState();
    button.hidden = !flash;
    const enabled = flash?.state === "on" || flash?.state === "off";
    const on = flash?.state === "on";

    button.disabled = !enabled;
    button.classList.toggle("on", on);
  }

  _updateConfiguredSwitchButton(button, key) {
    if (!button) return;

    const state = this._configuredSwitchState(key);
    const enabled = state?.state === "on" || state?.state === "off";

    button.classList.toggle("visible", Boolean(state));
    button.disabled = !enabled;
    button.classList.toggle("on", state?.state === "on");
  }

  _toggleFlash(event) {
    event.stopPropagation();

    const entity = this.config.flash_entity;
    const state = this._flashState()?.state;

    if (!entity || (state !== "on" && state !== "off")) return;

    this._hass.callService(
      "switch",
      state === "on" ? "turn_off" : "turn_on",
      { entity_id: entity }
    );
  }

  _toggleConfiguredSwitch(event, key) {
    event.stopPropagation();

    const entity = this.config[key];
    const state = this._configuredSwitchState(key)?.state;

    if (!entity || (state !== "on" && state !== "off")) return;

    this._hass.callService(
      "switch",
      state === "on" ? "turn_off" : "turn_on",
      { entity_id: entity }
    );
  }

  getCardSize() {
    return 3;
  }

  static getConfigElement() {
    return document.createElement("legacycam-card-editor");
  }

  static getStubConfig(hass) {
    const entities = Object.entries(hass?.entities || {});
    const camera = entities.find(([id, entry]) => id.startsWith("camera.") && entry.platform === "legacycam");
    const related = (domain, name) => camera?.[1].device_id && entities.find(
      ([id, entry]) => entry.device_id === camera[1].device_id &&
        entry.platform === "legacycam" && id.startsWith(domain + ".") && id.includes(name)
    )?.[0];

    return {
      type: "custom:legacycam-card",
      camera_entity: camera?.[0] || Object.keys(hass?.states || {}).find((id) => id.startsWith("camera.")) || "",
      online_entity: related("binary_sensor", "online") || "",
      flash_entity: related("switch", "flash") || "",
      motion_entity: related("switch", "motion_detection") || "",
      recording_entity: related("switch", "recording") || "",
      rotation: 0
    };
  }

  _scheduleStreamRetry(image) {
    if (!this.isConnected || !this._cameraReady()) return;
    if (image.id === "stream" && !this._viewerOpen) return;
    if (image.id === "preview" && this._viewerOpen) return;
    if (this._streamRetryTimer) return;

    this._streamRetryTimer = setTimeout(() => {
      this._streamRetryTimer = null;
      if (!this.isConnected || !this._cameraReady()) return;
      if (image.id === "stream" && !this._viewerOpen) return;
      if (image.id === "preview" && this._viewerOpen) return;
      image.removeAttribute("src");
      const source = this._cameraProxyUrl(true);
      image.src = source;
      image.dataset.source = source;
    }, 1000);
  }
}

customElements.define("legacycam-card", LegacyCamCard);


class LegacyCamCardEditor extends HTMLElement {

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  setConfig(config) {
    this.config = {
      camera_entity: "",
      online_entity: "",
      flash_entity: "",
      night_vision_entity: "",
      microphone_entity: "",
      speaker_entity: "",
      motion_entity: "",
      recording_entity: "",
      rotation: 0,
      ...config
    };

    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this.shadowRoot.querySelector("ha-selector")) {
      this._render();
      return;
    }
    for (const selector of this.shadowRoot.querySelectorAll("ha-selector")) selector.hass = hass;
    this._updateOverlayControls();
  }

  _render() {
    if (!this._hass || !this.config) return;

    const italian = this._hass.language?.startsWith("it");
    this.shadowRoot.innerHTML = `
      <style>
        .editor {
          display: grid;
          gap: 16px;
        }
        #overlays {
          border: 1px solid var(--divider-color);
          border-radius: 6px;
          padding: 8px 12px;
        }
        #overlays label {
          display: flex;
          align-items: center;
          gap: 8px;
          min-height: 36px;
        }
        #overlays label[hidden] { display: none; }
      </style>
      <div class="editor">
        <ha-selector id="camera"></ha-selector>
        <ha-selector id="online"></ha-selector>
        <ha-selector id="flash"></ha-selector>
        <ha-selector id="night"></ha-selector>
        <ha-selector id="microphone"></ha-selector>
        <ha-selector id="speaker"></ha-selector>
        <ha-selector id="motion"></ha-selector>
        <ha-selector id="recording"></ha-selector>
        <ha-selector id="rotation"></ha-selector>
        <fieldset id="overlays" hidden>
          <legend>${italian ? "Indicatori in diretta della telecamera" : "Camera live overlays"}</legend>
          ${legacyCamOverlays.map(([kind, it, en]) => `
            <label hidden><input type="checkbox" data-overlay="${kind}"> ${italian ? it : en}</label>
          `).join("")}
          <small>${italian ? "La modifica vale per tutte le card di questa telecamera." : "Changes apply to every card for this camera."}</small>
          <div id="overlay-error" role="status"></div>
        </fieldset>
      </div>
    `;

    this._setupSelector("camera", "Camera entity", { entity: { domain: "camera" } }, this.config.camera_entity);
    this._setupSelector("online", "Camera connectivity (optional)", { entity: { domain: "binary_sensor", device_class: "connectivity" } }, this.config.online_entity);
    this._setupSelector("flash", "Flash entity (optional)", { entity: { domain: "switch" } }, this.config.flash_entity);
    this._setupSelector("night", "Night vision (optional)", { entity: { domain: "select" } }, this.config.night_vision_entity);
    this._setupSelector("microphone", italian ? "Microfono LegacyCam (opzionale)" : "LegacyCam microphone (optional)", { entity: { domain: "camera", integration: "legacycam" } }, this.config.microphone_entity);
    this._setupSelector("speaker", italian ? "Altoparlante Tuya o WebRTC (opzionale)" : "Tuya or WebRTC speaker (optional)", { entity: { domain: "camera" } }, this.config.speaker_entity);
    this._setupSelector("motion", "Motion detection (optional)", { entity: { domain: "switch" } }, this.config.motion_entity);
    this._setupSelector("recording", "Recording entity (optional)", { entity: { domain: "switch" } }, this.config.recording_entity);
    this._setupSelector("rotation", "Rotation (this card only)", {
      select: {
        options: [
          { value: "0", label: "0" },
          { value: "90", label: "90" },
          { value: "180", label: "180" },
          { value: "270", label: "270" }
        ],
        mode: "dropdown"
      }
    }, String(this.config.rotation || 0));
    for (const input of this.shadowRoot.querySelectorAll("input[data-overlay]")) {
      input.addEventListener("change", () => this._setOverlay(input));
    }
    this._updateOverlayControls();
  }

  _overlayEntity(kind) {
    return this._hass?.states[this.config?.camera_entity]?.attributes?.["show_" + kind + "_entity"];
  }

  _updateOverlayControls() {
    const group = this.shadowRoot.getElementById("overlays");
    if (!group) return;
    let visible = false;
    for (const input of group.querySelectorAll("input[data-overlay]")) {
      const entity = this._overlayEntity(input.dataset.overlay);
      const state = this._hass.states[entity]?.state;
      input.closest("label").hidden = !state;
      input.checked = state === "on";
      input.disabled = input.dataset.pending === "true" || (state !== "on" && state !== "off");
      visible ||= Boolean(state);
    }
    group.hidden = !visible;
  }

  async _setOverlay(input) {
    const entity = this._overlayEntity(input.dataset.overlay);
    if (!entity) return;
    const message = this.shadowRoot.getElementById("overlay-error");
    message.textContent = "";
    input.dataset.pending = "true";
    input.disabled = true;
    try {
      await this._hass.callService("switch", input.checked ? "turn_on" : "turn_off", { entity_id: entity });
    } catch (error) {
      message.textContent = this._hass.language?.startsWith("it")
        ? "Impossibile aggiornare la visibilità dell’indicatore."
        : "Could not update overlay visibility.";
    } finally {
      delete input.dataset.pending;
      this._updateOverlayControls();
    }
  }

  _setupSelector(id, label, selector, value) {
    const element = this.shadowRoot.getElementById(id);

    element.hass = this._hass;
    element.label = label;
    element.selector = selector;
    element.value = value || "";
    element.addEventListener("value-changed", (event) => this._valueChanged(id, event.detail.value));
  }

  _valueChanged(id, value) {
    const keyMap = {
      camera: "camera_entity",
      online: "online_entity",
      flash: "flash_entity",
      night: "night_vision_entity",
      microphone: "microphone_entity",
      speaker: "speaker_entity",
      motion: "motion_entity",
      recording: "recording_entity",
      rotation: "rotation"
    };
    const config = {
      ...this.config,
      [keyMap[id]]:
        id === "rotation" ? Number(value) : value
    };

    this.config = config;
    this._updateOverlayControls();

    this.dispatchEvent(new CustomEvent("config-changed", {
      detail: { config },
      bubbles: true,
      composed: true
    }));
  }
}

customElements.define("legacycam-card-editor", LegacyCamCardEditor);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "legacycam-card",
  name: "LegacyCam Card",
  description: "LegacyCam camera preview with flash control",
  preview: true
});
