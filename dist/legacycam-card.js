const legacyCamOverlays = [
  ["motion", "Mostra movimento", "Show motion"],
  ["faces", "Mostra volti", "Show faces"],
  ["people", "Mostra persone", "Show people"],
];

class LegacyCamCard extends HTMLElement {

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._rendered = false;
    this._viewerOpen = false;
    this._streamRetryTimer = null;
  }

  setConfig(config) {
    if (!config.camera_entity) {
      throw new Error("camera_entity is required");
    }

    this.config = {
      online_entity: "",
      flash_entity: "",
      night_vision_entity: "",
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
    if (this._rendered) this._update();
  }

  disconnectedCallback() {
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
            <button class="tool motion" id="motion" type="button" title="Motion detection">
              <ha-icon icon="mdi:motion-sensor"></ha-icon>
            </button>
            <button class="tool recording" id="recording" type="button" title="Recording">
              <ha-icon icon="mdi:record-rec"></ha-icon>
            </button>
          </div>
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
  }

  _nightEntity() {
    return this.config.night_vision_entity || this._cameraState()?.attributes?.night_vision_entity;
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
