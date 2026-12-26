const assert = require("node:assert/strict");
const components = new Map();
global.window = {};
global.customElements = {define: (name, klass) => components.set(name, klass)};
global.Option = class {
  constructor(label, value) { this.label = label; this.value = value; }
};
global.HTMLElement = class {
  attachShadow() {
    const controls = new Map();
    this.shadowRoot = {
      getElementById(id) {
        if (!controls.has(id)) controls.set(id, {
          dataset: {}, setAttribute() {}, replaceChildren(...options) { this.options = options; }
        });
        return controls.get(id);
      }
    };
  }
};
require("../dist/legacycam-card.js");

async function testNightVision() {
  const Card = components.get("legacycam-card");
  const card = new Card();
  card.setConfig({camera_entity: "camera.kitchen"});
  const entity = "select.kitchen_night";
  const calls = [];
  card._hass = {
    language: "it",
    states: {
      "camera.kitchen": {attributes: {night_vision_entity: entity}},
      [entity]: {state: "auto", attributes: {options: ["auto", "off", "on"]}}
    },
    callService: (...args) => calls.push(args)
  };
  card._updateNightVision();
  for (const id of ["night", "viewerNight"]) {
    const control = card.shadowRoot.getElementById(id);
    assert.equal(control.hidden, false);
    assert.equal(control.value, "auto");
    assert.deepEqual(control.options.map(o => o.value), ["auto", "off", "on"]);
  }
  await card._setNightVision("on");
  await card._setNightVision("unsupported");
  assert.deepEqual(calls, [["select", "select_option", {entity_id: entity, option: "on"}]]);
  delete card._hass.states["camera.kitchen"].attributes.night_vision_entity;
  card._updateNightVision();
  assert.equal(card.shadowRoot.getElementById("night").hidden, true);
  card.setConfig({camera_entity: "camera.kitchen", night_vision_entity: entity});
  card._updateNightVision();
  assert.equal(card.shadowRoot.getElementById("night").hidden, false);
}
async function testAudio() {
  const card = new (components.get("legacycam-card"))();
  const samples = new Float32Array(2);
  let closed = false, unsubscribed = false, onPacket;
  window.AudioContext = class {
    currentTime = 0;
    async resume() {}
    async close() { closed = true; }
    createBuffer() { return {duration: .02, getChannelData: () => samples}; }
    createBufferSource() { return {connect() {}, start() {}}; }
  };
  card.shadowRoot.querySelectorAll = () => [];
  card.setConfig({camera_entity: "camera.kitchen", microphone_entity: "camera.kitchen"});
  card._hass = {states: {"camera.kitchen": {state: "idle", attributes: {legacycam_audio: true}}}, connection: {
    subscribeMessage: async (callback, message) => {
      assert.deepEqual(message, {type: "legacycam/audio/subscribe", entity_id: "camera.kitchen"});
      onPacket = callback;
      return () => { unsubscribed = true; };
    },
  }};
  assert.deepEqual(card._audio, {});
  await card._toggleAudio("listen");
  onPacket({channels: 1, rate: 8000, pcm: Buffer.from([0, 128, 0, 64]).toString("base64")});
  assert.deepEqual([...samples], [-1, 0.5]);
  assert.equal(card._audio.listen.active, true);
  await card._toggleAudio("listen");
  assert.equal(closed, true);
  assert.equal(unsubscribed, true);
}

async function testTalk() {
  const card = new (components.get("legacycam-card"))();
  const talkButton = {
    classList: {toggle() {}}, setAttribute() {},
    querySelector: () => ({setAttribute() {}}),
  };
  card.shadowRoot.querySelectorAll = selector => selector === '[data-audio="talk"]' ? [talkButton] : [];
  card.setConfig({camera_entity: "camera.kitchen", speaker_entity: "camera.intercom"});
  let captures = 0, stops = 0, peer, signal;
  const track = {stop: () => stops++};
  Object.defineProperty(global, "navigator", {configurable: true, value: {
    mediaDevices: {getUserMedia: async () => { captures++; return {getTracks: () => [track], getAudioTracks: () => [track]}; }},
  }});
  global.RTCPeerConnection = class {
    constructor() { peer = this; }
    addTransceiver(given, settings) {
      assert.equal(given, track);
      assert.equal(settings.direction, "sendonly");
      return {currentDirection: "sendonly"};
    }
    async createOffer() { return {type: "offer", sdp: "test offer"}; }
    async setLocalDescription(description) { this.localDescription = description; }
    async setRemoteDescription(description) { this.remoteDescription = description; }
    close() { this.closed = true; }
  };
  let supportsTalk = false;
  card._hass = {
    states: {"camera.intercom": {state: "idle", attributes: {}}},
    callWS: async message => message.type === "camera/capabilities"
      ? {two_way_audio: supportsTalk, frontend_stream_types: ["web_rtc"]}
      : {configuration: {}},
    connection: {
      subscribeMessage: async (callback, message) => {
        assert.deepEqual(message, {type: "camera/webrtc/offer", entity_id: "camera.intercom", offer: "test offer"});
        signal = callback;
        return () => {};
      },
    },
  };
  assert.equal(captures, 0);
  card._updateAudio();
  await Promise.resolve();
  card._updateAudio();
  assert.equal(talkButton.disabled, true);
  await card._toggleAudio("talk");
  assert.equal(captures, 0);
  supportsTalk = true;
  const speaker = card._hass.states["camera.intercom"];
  speaker.state = "unavailable";
  card._updateAudio();
  speaker.state = "idle";
  card._updateAudio();
  await Promise.resolve();
  card._updateAudio();
  assert.equal(talkButton.disabled, false);
  await card._toggleAudio("talk");
  await signal({type: "answer", answer: "test answer"});
  peer.connectionState = "connected";
  peer.onconnectionstatechange();
  assert.equal(card._audio.talk.active, true);
  await card._toggleAudio("talk");
  assert.equal(stops, 1);
  assert.equal(peer.closed, true);
}

async function testTuyaTalk() {
  const card = new (components.get("legacycam-card"))();
  card.shadowRoot.querySelectorAll = () => [];
  let stopped = 0, closed = 0, sent, processor, captured = false;
  const track = {stop: () => stopped++};
  Object.defineProperty(global, "navigator", {configurable: true, value: {
    mediaDevices: {getUserMedia: async () => ({getTracks: () => [track]})},
  }});
  window.AudioContext = class {
    constructor() { this.sampleRate = 48000; }
    audioWorklet = {async addModule(url) { assert.ok(url.startsWith("blob:")); }};
    async resume() {}
    async close() {}
    createMediaStreamSource() { return {connect() {}, disconnect() {}}; }
    createGain() { return {gain: {value: 1}, connect() {}, disconnect() {}}; }
  };
  window.AudioWorkletNode = class {
    port = {close() {}};
    constructor(_, name) {
      assert.equal(name, "legacycam-microphone");
      processor = this;
    }
    connect() {
      queueMicrotask(() => {
        captured = true;
        this.port.onmessage({data: new Float32Array(2048)});
      });
    }
    disconnect() {}
  };
  card.setConfig({camera_entity: "camera.lsc", speaker_entity: "camera.lsc"});
  card._hass = {
    states: {"camera.lsc": {state: "idle", attributes: {legacycam_tuya_speaker: true}}},
    callWS: async message => { sent = message; },
    connection: {
      subscribeMessage: async (_, message) => {
        assert.deepEqual(message, {type: "legacycam/tuya_talk/start", entity_id: "camera.lsc"});
        assert.equal(captured, true);
        return () => closed++;
      },
    },
  };
  card._updateAudio();
  await card._toggleAudio("talk");
  assert.equal(card._audio.talk.active, true);
  processor.port.onmessage({data: new Float32Array(2048).fill(0.5)});
  assert.equal(sent.type, "legacycam/tuya_talk/audio");
  assert.equal(sent.entity_id, "camera.lsc");
  const pcm = Buffer.from(sent.pcm, "base64");
  assert.equal(pcm.length, 1366);
  for (let i = 0; i < pcm.length; i += 2) assert.equal(pcm.readInt16LE(i), 16384);
  await card._toggleAudio("talk");
  assert.equal(stopped, 1);
  assert.equal(closed, 1);
}

testNightVision().then(testAudio).then(testTalk).then(testTuyaTalk).catch(error => { console.error(error); process.exitCode = 1; });
