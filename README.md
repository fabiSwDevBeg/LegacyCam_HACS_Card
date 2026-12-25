# LegacyCam Card

A Home Assistant dashboard card for [LegacyCam](https://github.com/fabiSwDevBeg/LegacyCam_HACS). It displays live video, a green online or red offline indicator, a fullscreen view and optional torch, motion and recording controls. All views share the single camera connection maintained by the integration.

The release targets **Home Assistant Core 2026.12.2** and **Frontend 20261125.5**.

<!-- ha-marketplace:exclude-start -->
## Install

In Home Assistant, open **Settings → Marketplace → Add from link**, add this repository as a dashboard card and install **LegacyCam Card**. Then edit a dashboard and add **LegacyCam Card** from the card picker.

For manual installation, copy `legacycam-card.js` from the release to `www/legacycam-card.js` in your HA configuration directory. Under **Settings → Dashboards → Resources**, add `/local/legacycam-card.js` as a JavaScript module. For resources managed in YAML, add the same URL under `lovelace.resources` with `type: module`.
<!-- ha-marketplace:exclude-end -->

## Configure

Select the camera and its related entities in the card editor, or configure them in YAML.

```yaml
type: custom:legacycam-card
camera_entity: camera.legacycam
online_entity: binary_sensor.legacycam_online
flash_entity: switch.legacycam_flash
motion_entity: switch.legacycam_motion_detection
recording_entity: switch.legacycam_recording
rotation: 0
```

Only `camera_entity` is required. Leave the flash, recording or motion control empty to omit its button. The card also hides controls whose entities aren’t visible to the signed-in user. Home Assistant enforces permissions for service calls. The dot uses camera availability when `online_entity` is omitted. When set, use the selected camera's **Online** binary sensor. Card rotation can be `0`, `90`, `180` or `270` degrees and applies to this card’s live and fullscreen views. Set the global angle under **LegacyCam → Configure → Video** to rotate recordings and place the ISO timestamp after rotation. Set the card value to `0` when moving its existing angle to LegacyCam. Recording controls operate the same per-camera switch used by automations and other dashboards. To browse recorded clips by time range, open **LegacyCam** in the Home Assistant sidebar.

With LegacyCam 1.6.0 or later, **Edit card** includes the selected camera's live visibility switches for motion, faces and people. Each switch applies immediately across the camera's dashboard views. Configure detection and recording overlays independently in the LegacyCam integration.

For Tuya Local cameras linked through LegacyCam, the card automatically detects the **Night vision** selector. You can also set `night_vision_entity` to a Home Assistant `select.*` entity in the editor or YAML. The moon menu shows the modes reported by the camera in both the preview and fullscreen views. Selecting a mode calls the original Home Assistant entity directly.

With LegacyCam 1.8.5 or later, set the optional `microphone_entity` to the LegacyCam Tuya camera to show **Listen**. It plays audio when that camera sends microphone frames over its existing LAN session. Set the optional `speaker_entity` to a Home Assistant camera that already offers two-way WebRTC audio to show **Talk**. Test its talkback in Home Assistant first. The Tuya LAN camera entry by itself offers listening. Talking requires HTTPS and browser microphone permission. Both controls start off and stop when you leave the card or hide the page.

<!-- ha-marketplace:exclude-start -->
## Tests

Run the release workflow's JavaScript syntax check with Node.js. The script checks the card file named in `hacs.json`.

```sh
bash tests/check-card.sh
```
<!-- ha-marketplace:exclude-end -->
