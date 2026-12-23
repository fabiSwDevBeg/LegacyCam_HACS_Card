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
testNightVision().catch(error => { console.error(error); process.exitCode = 1; });
