interface ViewerCapability { available: boolean; status?: string; reason?: string | null }
interface CameraState { state: string; attributes: { friendly_name?: string; capabilities?: Record<string, ViewerCapability>; viewer_card?: boolean; viewer_webrtc?: boolean; viewer_late_audio?: boolean; viewer_talkback?: boolean; snapshot_received_at?: string; entity_picture?: string; battery?: number; preset?: number } }
/** #431: a Home Assistant card action, such as `{ action: "navigate", navigation_path: "/lovelace/door" }`. Home Assistant runs it. */
interface CardAction { action: string; [key: string]: unknown }
interface CardConfig { entity: string; name?: string; live_mode?: "dialog" | "inline"; live_autostart?: boolean; layout?: "default" | "answer"; lens?: "full" | "top" | "bottom"; hangup_action?: CardAction }
interface CardForm extends HTMLElement { hass: HA; data: Record<string, unknown>; schema: { name: string; selector: unknown }[]; computeLabel: (schema: { name: string }) => string; computeHelper: (schema: { name: string }) => string | undefined }
interface FrameEvent { type: "frame"; subscription: number; sequence: number; jpeg: string }
interface EndEvent { type: "ended"; reason?: string }
interface FallbackEvent { type: "fallback" }
type Unsubscribe = () => Promise<void>;
interface IceConfiguration { ice_servers?: RTCIceServer[]; ice_configuration?: "home_assistant" | "unavailable" }
type RTCEvent = ({ type: "ready"; subscription: number; fallback?: boolean; diagnostics?: boolean } & IceConfiguration) | { type: "answer"; sdp: string } | { type: "candidate"; candidate: string } | { type: "tick"; subscription: number; sequence: number };
type AudioEvent = ({ type: "audio_ready" } & IceConfiguration) | { type: "audio_answer"; sdp: string } | { type: "audio_candidate"; candidate: string } | { type: "audio_ended" };
type ViewerEvent = FrameEvent | EndEvent | FallbackEvent | RTCEvent | AudioEvent;
/** #434: the talkback subscription's events. */
type TalkEvent = { type: "ready"; subscription: number } | { type: "ended"; reason?: string };
/** #434: one Talk press: the microphone, its audio graph and the talkback subscription. */
interface Talk { media: MediaStream; context: AudioContext; generation: number; inflight: number; subscription?: number; unsubscribe?: Unsubscribe; node?: AudioWorkletNode; timer?: number }
/**
 * #434: an AudioWorklet that turns the microphone into signed 16-bit PCM at 16 kHz, mono, by linear
 * interpolation from the context's own rate, and posts 100 ms chunks. It runs on the audio thread.
 */
const TALK_WORKLET = `class EufyTalk extends AudioWorkletProcessor {
  constructor() { super(); this.step = sampleRate / 16000; this.at = 0; this.previous = 0; this.chunk = new Int16Array(1600); this.length = 0; }
  push(value) {
    this.chunk[this.length++] = Math.max(-32768, Math.min(32767, Math.round(value * 32767)));
    if (this.length === this.chunk.length) { this.port.postMessage(this.chunk.buffer, [this.chunk.buffer]); this.chunk = new Int16Array(1600); this.length = 0; }
  }
  process(inputs) {
    const samples = inputs[0] && inputs[0][0];
    if (!samples || !samples.length) return true;
    let at = this.at;
    while (at < samples.length - 1) {
      const index = Math.floor(at), share = at - index, from = index < 0 ? this.previous : samples[index];
      this.push(from + (samples[index + 1] - from) * share);
      at += this.step;
    }
    this.at = at - samples.length; this.previous = samples[samples.length - 1];
    return true;
  }
}
registerProcessor("eufy-talk", EufyTalk);`;
interface HAConnection extends EventTarget {
  subscribeMessage(callback: (event: ViewerEvent) => void, message: Record<string, unknown>, options: { resubscribe: boolean }): Promise<Unsubscribe>;
}
/** The entity registry display entry Home Assistant gives every card. */
interface EntityEntry { entity_id: string; hidden?: boolean; device_id?: string | null; platform?: string; translation_key?: string | null }
interface HA { user?: { is_admin?: boolean }; fetchWithAuth(path: string, init?: RequestInit): Promise<Response>; language: string; connection: HAConnection; states: Record<string, CameraState>; entities?: Record<string, EntityEntry>; callWS(message: Record<string, unknown>): Promise<{ accepted: boolean }>; callService?(domain: string, service: string, data?: Record<string, unknown>, target?: { entity_id: string }, notifyOnError?: boolean): Promise<unknown>; loadBackendTranslation?(category: string, integration?: string): Promise<(key: string, values?: Record<string, unknown>) => string> }
interface CardDefinition { type: string; name: string; description: string; preview: boolean }
/** The Eufy Events card from the same bundle, as the Recordings dialog uses it. */
interface EmbeddedEvents extends HTMLElement { hass: HA; setConfig(config: { entities: string[]; auto_load: boolean }): void }
interface EntityPicker extends HTMLElement { label: string; includeDomains: string[]; hass: HA; value: string; entityFilter: (entity: CameraState) => boolean }
interface EntitiesCard extends HTMLElement { hass: HA }
interface CardHelpers {
  createCardElement(config: { type: "entities"; show_header_toggle: false; entities: { entity: string; name: { type: "entity" } }[] }): EntitiesCard;
}
interface SettingsView {
  dialog: HTMLDialogElement;
  body: HTMLElement;
  device: string;
  helpers?: CardHelpers;
  registry?: HA["entities"];
  candidates: string[];
  key?: string;
  card?: EntitiesCard;
}
declare global { interface Window { customCards: CardDefinition[]; loadCardHelpers?: () => Promise<CardHelpers> } }

/** Eufy Viewer: snapshots at rest, a single explicit user gesture per live session. */
const TEXT = {
  en: { battery: "Battery", settings: "Camera settings", settingsHint: "Close other live views and recordings on this HomeBase before making changes.", closeSettings: "Close", loadingSettings: "Loading settings…", stoppingLive: "Stopping live view…", noSettings: "No settings are available for this camera.", settingsFailed: "Could not load camera settings. Close and try again.", videoOnly: "Live video without sound", switching: "Switching to live video without sound…", live: "Watch live", close: "Close live view", hangUp: "Hang up", connecting: "Connecting…", ended: "Live view ended. Tap again to watch.", station_limit: "Another camera on this HomeBase is live. Close that live view first, then tap again.", unavailable: "Camera unavailable", noSnapshot: "No snapshot received yet", title: "Camera", error: "Live view failed. Tap again to retry.", sound: "Enable sound", mute: "Mute sound", recordings: "Recordings", closeRecordings: "Close recordings", liveMode: "Live view", liveModeDialog: "Popup dialog (default)", liveModeInline: "Inside the card, for several live cameras", layoutLabel: "Layout", layoutDefault: "Standard (default)", layoutAnswer: "Answer doorbell (Talk and Hang up)", lensLabel: "Camera view", lensFull: "Full image (default)", lensTop: "Top lens only (dual-camera doorbell)", lensBottom: "Bottom lens only (SoloCam S340 double view)", hangupAction: "Action after Hang up", hangupActionHelper: "For example, go back to the door view.", pause: "Pause", resume: "Resume", stopLive: "Stop", paused: "Paused. Tap Resume to watch.", stopped: "Stopped until you open this view again. Tap to watch.", liveAutostart: "Start live automatically", liveAutostartHelper: "Inline only. Starts the live view without a tap when the view opens, up to the HomeBase limit. Each card can be paused, resumed and stopped.", ptz: "Pan and tilt", pan_left: "Pan left", tilt_up: "Tilt up", tilt_down: "Tilt down", pan_right: "Pan right", home: "Home (preset 1)", presets: "Presets", ptzFailed: "The camera did not turn. Try again.", talk: "Talk", stopTalk: "Stop talking", talkInsecure: "Talking needs the microphone, which browsers and the Home Assistant app allow only over HTTPS.", talkDenied: "The microphone is not available or access was refused.", talkFailed: "Talking failed. Try again.", talkBusy: "The camera is busy. Try again shortly.", talkLimit: "Talking stopped after 60 seconds.", talkIdle: "Talking stopped because no audio arrived for 3 seconds.", talkStarting: "Starting to talk…", talkRefused: "The camera refused talking." },
  nl: { battery: "Batterij", settings: "Camera-instellingen", settingsHint: "Sluit andere livebeelden en opnames op deze HomeBase voordat je iets wijzigt.", closeSettings: "Sluiten", loadingSettings: "Instellingen laden…", stoppingLive: "Livebeeld stoppen…", noSettings: "Er zijn geen instellingen beschikbaar voor deze camera.", settingsFailed: "Kan de camera-instellingen niet laden. Sluit dit venster en probeer het opnieuw.", videoOnly: "Livebeeld zonder geluid", switching: "Omschakelen naar livebeeld zonder geluid…", live: "Live bekijken", close: "Livebeeld sluiten", hangUp: "Ophangen", connecting: "Verbinden…", ended: "Livebeeld gestopt. Tik opnieuw om te kijken.", station_limit: "Een andere camera op deze HomeBase is live. Sluit eerst dat livebeeld en tik dan opnieuw.", unavailable: "Camera niet beschikbaar", noSnapshot: "Nog geen snapshot ontvangen", title: "Camera", error: "Livebeeld mislukt. Tik opnieuw om te proberen.", sound: "Geluid aan", mute: "Geluid uit", recordings: "Opnames", closeRecordings: "Opnames sluiten", liveMode: "Livebeeld", liveModeDialog: "Pop-updialoog (standaard)", liveModeInline: "In de kaart, voor meerdere livecamera's", layoutLabel: "Indeling", layoutDefault: "Standaard", layoutAnswer: "Deurbel beantwoorden (Praten en Ophangen)", lensLabel: "Camerabeeld", lensFull: "Volledig beeld (standaard)", lensTop: "Alleen bovenste lens (deurbel met twee camera's)", lensBottom: "Alleen onderste lens (SoloCam S340 dubbel beeld)", hangupAction: "Actie na Ophangen", hangupActionHelper: "Bijvoorbeeld terug naar de weergave van de deur.", pause: "Pauze", resume: "Hervatten", stopLive: "Stop", paused: "Gepauzeerd. Tik op Hervatten om te kijken.", stopped: "Gestopt tot je deze weergave opnieuw opent. Tik om te kijken.", liveAutostart: "Automatisch live starten", liveAutostartHelper: "Alleen in de kaart. Start het livebeeld zonder tik zodra de weergave opent, tot de HomeBase-limiet. Elke kaart kan pauzeren, hervatten en stoppen.", ptz: "Draaien en kantelen", pan_left: "Draai links", tilt_up: "Kantel omhoog", tilt_down: "Kantel omlaag", pan_right: "Draai rechts", home: "Thuis (voorinstelling 1)", presets: "Voorinstellingen", ptzFailed: "De camera draaide niet. Probeer het opnieuw.", talk: "Praten", stopTalk: "Stop met praten", talkInsecure: "Praten heeft de microfoon nodig, en die staan browsers en de Home Assistant-app alleen toe via HTTPS.", talkDenied: "De microfoon is niet beschikbaar of de toegang is geweigerd.", talkFailed: "Praten is mislukt. Probeer het opnieuw.", talkBusy: "De camera is bezig. Probeer het zo opnieuw.", talkLimit: "Praten is na 60 seconden gestopt.", talkIdle: "Praten is gestopt omdat er 3 seconden geen geluid binnenkwam.", talkStarting: "Praten starten…", talkRefused: "De camera weigerde het praten." },
};

export class EufyViewerCard extends HTMLElement {
  private _config?: CardConfig;
  private _hass?: HA;
  private _generation: number;
  private _visible: boolean;
  private _open: boolean;
  private _liveSubscription?: Promise<Unsubscribe>;
  // A watch can still be starting when stopped. Keep its release visible across rapid reopenings.
  private _liveReleases = new Set<Promise<void>>();
  private _frameUrl: string | null;
  private _snapshotKey: string | null;
  private _unavailable = false;
  private _startup?: number;
  private _jpegFallback = false;
  private _fallbackPending = false;
  private _fallbackSupported = false;
  private _rtcSubscription?: number;
  private _observer?: IntersectionObserver;
  /** Closes Recordings when the card is no longer rendered, for example in a hidden view. An open modal there would block the page without showing. */
  private _rendered?: ResizeObserver;
  private _preview: HTMLButtonElement;
  private _snapshot: HTMLImageElement;
  private _live: HTMLImageElement;
  private _video: HTMLVideoElement;
  /** Covers the dark video area while a start or a switch to the JPEG fallback waits for its first frame. */
  private _loader: HTMLElement;
  private _sound: HTMLButtonElement;
  private _recordDialog: HTMLDialogElement;
  private _card: HTMLElement;
  private _recordOpen: HTMLButtonElement;
  private _recordClose: HTMLButtonElement;
  private _halts: HTMLButtonElement[];
  private _steps: HTMLButtonElement[];
  private _settingsOpen: HTMLButtonElement;
  private _settings?: SettingsView;
  private _nameEl: HTMLElement;
  private _liveTitleEl: HTMLElement;
  private _recordTitleEl: HTMLElement;
  private _emptyEl: HTMLElement;
  private _capabilityEl: HTMLElement;
  private _batteryEl: HTMLElement;
  private _batteryFillEl: Element;
  private _batteryLevelEl: HTMLElement;
  private _statusEl: HTMLElement;
  private _liveStatusEl: HTMLElement;
  private _loaderTextEl: HTMLElement;
  private _pendingSnapshotSrc?: string;
  private _renderedState?: CameraState;
  private _renderedLang = "";
  private _renderedAdmin?: boolean;
  private _renderedEntities?: Record<string, EntityEntry>;
  private _renderedCallService?: boolean;
  private _renderedButtonStates?: Map<string, CameraState | undefined>;
  private _labelLang = "";
  private _batteryKey = "";
  private _deviceButtons?: { entities?: Record<string, EntityEntry>; entity?: string; steps: Record<string, string>; presets: string[] };
  /** #371: while Recordings is open, an Events card for this camera. Each opening makes a new one, so it starts at today and closing ends all its work. */
  private _events?: EmbeddedEvents;
  private _liveDiagnostics: EufyDiagnosticControl;
  private _rtc?: RTCPeerConnection;
  private _rtcCandidates: RTCIceCandidateInit[] = [];
  private _iceEvidence = new WeakMap<RTCPeerConnection, Record<string, string | number | boolean>>();
  private _audioRtc?: RTCPeerConnection;
  private _audioCandidates: RTCIceCandidateInit[] = [];
  private _audioTimeout?: number;
  private _audioAttempted = false;
  /** Late audio peer state for playback reports. The bridge announces audio once per session. */
  private _audioState: "none" | "connecting" | "attached" | "ended" = "none";
  private _tick?: { subscription: number; sequence: number };
  private _videoCallback?: number;
  private _diagnosticTimer?: number;
  private _audioDiagnosticTimer?: number;
  private _soundDiagnosticTimer?: number;
  private _playback?: { start: number; lastFrame?: number; ticks: number; sent: number; accepted: number; painted: number; enabled: boolean; reports: Set<string> };
  private _dialog: HTMLDialogElement;
  /** The live view elements. Inline mode moves them from the modal dialog into the card. */
  private _stage: HTMLElement;
  private _fullscreenExit?: { target: Element };
  private _stopButton: HTMLButtonElement;
  private _pauseButton: HTMLButtonElement;
  private _haltButton: HTMLButtonElement;
  private _resumeButton: HTMLButtonElement;
  private _pausedBar: HTMLElement;
  /** Autostart: an attach (the view opens) or page visibility trigger that has not started a session yet. One trigger starts at most one session, once the card is in view. */
  private _autostartPending = false;
  /** The stop control disables autostart until the card is attached again. */
  private _autostartBlocked = false;
  private _paused = false;
  private _inline = false;
  /** #430: the pan and tilt arrows below the live video, and whether a step is waiting for its result. */
  private _ptz: HTMLElement;
  private _ptzPending = false;
  /** A passing message of a step or a talk, cleared by the next step or talk and by the end of live view (#430, #434). */
  private _notice = "";
  /** The message the loader showed when it appeared, which a passing message may have covered since. */
  private _loaderMessage = "";
  /** #434: the Talk button and the running Talk press, if any. */
  private _talkButton: HTMLButtonElement;
  private _talk?: Talk;
  private _talkRequest = 0;
  // A settings dialog on any Viewer card covers this card's Talk button too.
  private _settingsOpening = () => this._stopTalk();
  private _visibility: () => void;
  private _pagehide: () => void;
  private _disconnected: () => void;
  static getConfigElement() { return document.createElement("eufy-viewer-card-editor"); }
  static getStubConfig(hass: HA) {
    return { entity: Object.keys(hass.states).find(id => id.startsWith("camera.") && hass.states[id].attributes.viewer_card) ?? "" };
  }
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._generation = 0;
    this._visible = true;
    this._open = false;
    this._frameUrl = null;
    this._snapshotKey = null;
    this._visibility = () => {
      if (document.visibilityState !== "visible") { this._stop(); this._closeRecordings(); this._closeSettings(); return; }
      // A WebView may have refused to exit fullscreen while hidden.
      void this._exitStoppedFullscreen();
      this._applySnapshot(); this._autostartPending = true; this._autostart();
    };
    this._pagehide = () => { this._stop(); this._closeRecordings(); this._closeSettings(); };
    this._disconnected = () => { this._stop("ended"); this._closeRecordings(); this._closeSettings(); this._liveReleases.clear(); };
    // Static markup only. Entity names and all remote strings use textContent.
    // At every card width the inline live controls sit in a compact toolbar below the video and the paused bar sits
    // below the snapshot, so no control covers the camera image or its own timestamp. The popup keeps its bar above.
    this.shadowRoot!.innerHTML = `
      <style>
        :host{display:block;min-width:0}*{box-sizing:border-box}ha-card{display:block;position:relative;overflow:hidden;border-radius:16px}button{font:inherit;cursor:pointer}
        .preview{display:block;width:100%;border:0;padding:0;position:relative;color:var(--primary-text-color);background:var(--card-background-color,#18212b)}
        .preview:focus-visible,.head:focus-visible,.close:focus-visible{outline:3px solid var(--primary-color,#03a9f4);outline-offset:-3px}
        .capability{padding:10px 16px;color:var(--secondary-text-color);font-size:12px;line-height:1.5}.capability:empty{display:none}
        .snapshot,.live{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;background:#10161e}
        .lens-top .snapshot,.lens-top .live,.lens-top .empty{aspect-ratio:4/3}.lens-top .snapshot,.lens-top .live{object-fit:cover;object-position:top}
        .lens-bottom .snapshot,.lens-bottom .live{aspect-ratio:var(--eufy-half,16/9);object-fit:cover;object-position:bottom}
        .stage.answer.inline .bar{gap:8px}.stage.answer.inline .close{flex:1 1 0;padding:12px 14px;font-weight:500}
        .stage.answer .talk[aria-pressed=true]{background:var(--primary-color,#03a9f4);color:var(--text-primary-color,#fff);font-weight:600}.stage.answer .talk[aria-pressed=true]:focus-visible{outline-color:var(--text-primary-color,#fff)}@media (forced-colors:active){.stage.answer .talk[aria-pressed=true]{forced-color-adjust:none;background:Highlight;color:HighlightText}.stage.answer .talk[aria-pressed=true]:focus-visible{outline-color:HighlightText}}
        .snapshot[hidden],.empty[hidden],.live[hidden],.sound[hidden],.talk[hidden],.pause[hidden],.halt[hidden],.record-open[hidden]{display:none}.empty{display:grid;place-items:center;aspect-ratio:16/9;padding:24px;color:var(--secondary-text-color);font-size:13px;background:var(--secondary-background-color,#18212b)}
        .play{position:absolute;right:16px;bottom:16px;display:grid;place-items:center;width:44px;height:44px;border-radius:50%;background:#0008;font-size:20px;color:white;pointer-events:none}.preview:disabled{cursor:default}.preview:disabled .play{display:none}
        .preview[hidden],.stage[hidden],.paused[hidden]{display:none}.stage.inline{background:#10161e}.stage.inline:not([hidden]){display:flex;flex-direction:column}.stage.inline img.live:not([src]){visibility:hidden}.stage.inline .bar{order:1}
        .stage.inline .bar,.bar.paused{justify-content:flex-end;flex-wrap:wrap;gap:4px;padding:6px 8px;background:var(--ha-card-background,var(--card-background-color,#fff))}
        .stage.inline #live-title,.stage.inline .live-status{display:none}.stage.inline .close,.paused .close{flex:1 1 auto;padding:10px 4px;color:inherit;background:var(--secondary-background-color,#eee)}
        .meta{padding:16px}.head{display:flex;align-items:center;gap:10px;width:calc(100% + 32px);margin:-16px -16px -8px;padding:16px 16px 8px;min-height:48px;border:0;text-align:start;color:inherit;background:transparent}
        .head:disabled{cursor:default}.head:disabled ha-icon{display:none}.head ha-icon{flex:none;--mdc-icon-size:20px;color:var(--secondary-text-color)}
        .head:is(:hover,:focus-visible):enabled ha-icon{color:var(--primary-color,#03a9f4)}.name{font-weight:600;font-size:16px;line-height:24px;min-width:0;overflow-wrap:anywhere;flex:1}
        .settings-dialog{width:min(560px,94vw);max-height:90dvh;overflow:hidden}.settings-dialog[open]{display:flex;flex-direction:column}
        .settings-dialog .bar{border-bottom:1px solid var(--divider-color,#8884);overflow-wrap:anywhere;font-weight:500}.settings-dialog .close{flex:none}
        .settings-hint{margin:0;padding:10px 16px;font-size:13px;line-height:1.4;color:var(--secondary-text-color);background:var(--secondary-background-color,#8881)}
        .settings-body{overflow:auto;overscroll-behavior:contain;--ha-card-border-width:0;--ha-card-box-shadow:none}.settings-body[role=status]{padding:16px}
        .battery{display:inline-flex;align-items:center;gap:6px;flex:none;font-size:13px;line-height:24px;color:var(--secondary-text-color)}.battery[hidden]{display:none}.battery svg{display:block;width:28px;height:14px}.battery-body{fill:none;stroke:currentColor;stroke-width:1.5}.battery-cap{fill:currentColor}.battery-fill{fill:var(--battery-color,currentColor);transition:width .4s}
        .battery.high{--battery-color:var(--success-color,#43a047)}.battery.medium{--battery-color:var(--warning-color,#ffa600)}.battery.low{--battery-color:var(--error-color,#db4437)}.battery.low .battery-level{color:var(--error-color,#db4437);font-weight:600}.status:empty{display:none}.status{font-size:13px;color:var(--secondary-text-color);margin-top:5px}
        dialog{border:0;border-radius:16px;padding:0;width:min(960px,94vw);max-width:94vw;background:var(--card-background-color,#fff);color:var(--primary-text-color,#111)}
        dialog::backdrop{background:#000b}.bar{display:flex;justify-content:space-between;align-items:center;padding:12px 16px;gap:16px}
        .close{border:0;border-radius:8px;padding:10px 14px;color:inherit;background:var(--secondary-background-color,#eee)}
        .live-status:not(:empty){padding:0 16px 12px;font-size:14px}
        .record-open{margin-top:12px}/* Scrolling past the end of Recordings must not scroll the page, which would move the card out of view and close it. */.record-dialog{max-height:90vh;overflow:auto;overscroll-behavior:contain}
        .frame{position:relative}.loader{position:absolute;inset:0;container-type:size;pointer-events:none}.loader[hidden]{display:none}
        .loader-body{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;justify-content:safe center;gap:12px;padding:16px;overflow:hidden;color:#fff;font-size:14px;line-height:20px;text-align:center}
        .spinner{flex:none;width:36px;height:36px;border-radius:50%;border:3px solid #ffffff40;border-top-color:#fff;animation:eufy-spin 1s linear infinite}@keyframes eufy-spin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){.spinner{animation:none}}@media (forced-colors:active){.spinner{border-color:GrayText;border-top-color:CanvasText}}
        .loader-text{flex:none;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
        @container (max-width:320px){.loader-body{gap:6px;padding:6px;font-size:12px;line-height:16px}.spinner{width:24px;height:24px}.loader-text{-webkit-line-clamp:2}}@container (max-height:74px){.loader-text{-webkit-line-clamp:1}}@container (max-height:57px){.loader-text{display:none}}
        .status.covered,.live-status.covered{color:transparent;forced-color-adjust:none}
        .ptz{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;padding:8px 16px}.ptz[hidden],.ptz .step[hidden]{display:none}.ptz .step{min-width:48px;min-height:44px;font-size:18px;line-height:1}.ptz .home svg{width:20px;height:20px;fill:currentColor;vertical-align:middle}.ptz .step:disabled,.ptz .step[aria-disabled=true]{cursor:default;opacity:.5}.talk[aria-disabled=true]{cursor:default;opacity:.5}.stage.inline .ptz{order:2;padding:6px 8px;background:var(--ha-card-background,var(--card-background-color,#fff))}
      </style>
      <ha-card>
        <button class="preview" type="button"><img class="snapshot" alt="" decoding="async" hidden><span class="empty"></span><span class="play" aria-hidden="true">▶</span></button>
        <div class="bar paused" hidden><button class="close resume" type="button"></button><button class="close halt" type="button"></button></div>
        <div class="capability" role="note"></div><div class="meta"><button class="head" type="button" aria-haspopup="dialog" disabled><span class="name"></span><span class="battery" role="img" hidden><svg viewBox="0 0 28 14" aria-hidden="true" focusable="false"><rect class="battery-body" x="1" y="1" width="23" height="12" rx="2.5"/><rect class="battery-cap" x="25" y="4.5" width="2.5" height="5" rx="1"/><rect class="battery-fill" x="3" y="3" width="0" height="8" rx="1"/></svg><span class="battery-level"></span></span><ha-icon icon="mdi:cog-outline" aria-hidden="true"></ha-icon></button><div class="status" role="status" aria-live="polite"></div><button class="close record-open" type="button"></button></div>
      </ha-card>
      <dialog aria-labelledby="live-title"><div class="stage"><div class="bar"><span id="live-title"></span><button class="close pause" type="button" hidden></button><button class="close halt" type="button" hidden></button><button class="close talk" type="button" hidden></button><button class="sound close" type="button" hidden></button><button class="close stop" type="button"></button></div><div class="live-status" role="status" aria-live="polite"></div><div class="frame"><img class="live" alt=""><video class="live video" playsinline autoplay muted hidden></video><div class="loader" aria-hidden="true" hidden><div class="loader-body"><span class="spinner"></span><span class="loader-text"></span></div></div></div><div class="ptz" role="group" hidden><button class="close step" type="button" data-step="pan_left">◀</button><button class="close step" type="button" data-step="tilt_up">▲</button><button class="close step" type="button" data-step="tilt_down">▼</button><button class="close step" type="button" data-step="pan_right">▶</button><button class="close step home" type="button" data-step="home"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg></button></div></div></dialog>
      <dialog class="record-dialog" aria-labelledby="record-title"><div class="bar"><span id="record-title"></span><button class="close record-close" type="button"></button></div></dialog>`;
    this._card = this.shadowRoot!.querySelector<HTMLElement>("ha-card")!;
    this._recordDialog = this.shadowRoot!.querySelector<HTMLDialogElement>(".record-dialog")!;
    this._recordOpen = this.shadowRoot!.querySelector<HTMLButtonElement>(".record-open")!;
    this._recordClose = this.shadowRoot!.querySelector<HTMLButtonElement>(".record-close")!;
    this._recordOpen.addEventListener("click", () => this._openRecordings());
    this._recordClose.addEventListener("click", () => this._closeRecordings());
    this._recordDialog.addEventListener("cancel", e => { e.preventDefault(); this._closeRecordings(); });
    this._recordDialog.addEventListener("close", () => this._closeRecordings());
    this._preview = this.shadowRoot!.querySelector<HTMLButtonElement>(".preview")!;
    this._snapshot = this.shadowRoot!.querySelector<HTMLImageElement>(".snapshot")!;
    this._live = this.shadowRoot!.querySelector<HTMLImageElement>(".live")!;
    this._video = this.shadowRoot!.querySelector<HTMLVideoElement>(".video")!;
    this._loader = this.shadowRoot!.querySelector<HTMLElement>(".loader")!;
    this._sound = this.shadowRoot!.querySelector<HTMLButtonElement>(".sound")!;
    this._settingsOpen = this.shadowRoot!.querySelector<HTMLButtonElement>(".head")!;
    this._settingsOpen.addEventListener("click", () => { void this._openSettings(); });
    this._nameEl = this.shadowRoot!.querySelector<HTMLElement>(".name")!;
    this._liveTitleEl = this.shadowRoot!.querySelector<HTMLElement>("#live-title")!;
    this._recordTitleEl = this.shadowRoot!.querySelector<HTMLElement>("#record-title")!;
    this._emptyEl = this.shadowRoot!.querySelector<HTMLElement>(".empty")!;
    this._capabilityEl = this.shadowRoot!.querySelector<HTMLElement>(".capability")!;
    this._batteryEl = this.shadowRoot!.querySelector<HTMLElement>(".battery")!;
    this._batteryFillEl = this._batteryEl.querySelector(".battery-fill")!;
    this._batteryLevelEl = this._batteryEl.querySelector<HTMLElement>(".battery-level")!;
    this._statusEl = this.shadowRoot!.querySelector<HTMLElement>(".status")!;
    this._liveStatusEl = this.shadowRoot!.querySelector<HTMLElement>(".live-status")!;
    this._loaderTextEl = this.shadowRoot!.querySelector<HTMLElement>(".loader-text")!;
    this._sound.addEventListener("click", () => {
      this._video.muted = !this._video.muted;
      this._scheduleSoundReport();
      this._controls();
      if (this._open) void this._video.play().catch(() => this._stop("error"));
    });
    this._dialog = this.shadowRoot!.querySelector<HTMLDialogElement>("dialog")!;
    this._stage = this.shadowRoot!.querySelector<HTMLElement>(".stage")!;
    this._stopButton = this.shadowRoot!.querySelector<HTMLButtonElement>(".stop")!;
    this._pauseButton = this.shadowRoot!.querySelector<HTMLButtonElement>(".stage .pause")!;
    this._haltButton = this.shadowRoot!.querySelector<HTMLButtonElement>(".stage .halt")!;
    this._pausedBar = this.shadowRoot!.querySelector<HTMLElement>(".paused")!;
    this._resumeButton = this.shadowRoot!.querySelector<HTMLButtonElement>(".resume")!;
    this._ptz = this.shadowRoot!.querySelector<HTMLElement>(".ptz")!;
    this._talkButton = this.shadowRoot!.querySelector<HTMLButtonElement>(".talk")!;
    this._talkButton.addEventListener("click", () => { if (this._talk) this._stopTalk(); else void this._startTalk(); });
    this._steps = Array.from(this._ptz.querySelectorAll<HTMLButtonElement>(".step"));
    for (const step of this._steps) step.addEventListener("click", () => { void this._step(step.dataset.step!); });
    this._pauseButton.addEventListener("click", () => this._pause());
    this._resumeButton.addEventListener("click", () => { void this._start(true); });
    this._halts = Array.from(this.shadowRoot!.querySelectorAll<HTMLButtonElement>(".halt"));
    for (const halt of this._halts) halt.addEventListener("click", () => this._halt());
    // Escape closes the modal dialog through its cancel event. An inline live view closes on Escape while it has focus.
    this._stage.addEventListener("keydown", event => { if (event.key === "Escape" && this._inline && this._open) { event.preventDefault(); this._hangUp(); } });
    this._liveDiagnostics = new EufyDiagnosticControl(this.shadowRoot!.querySelector(".meta")!, () => ({ ha: this._hass, entity: this._config?.entity }));
    this._preview.addEventListener("click", () => { void this._start(true); });
    this._stopButton.addEventListener("click", () => this._hangUp());
    // Escape or a tap outside closes the popup. In answer layout that hangs up (#431).
    this._dialog.addEventListener("cancel", event => { event.preventDefault(); this._hangUp(); });
    this._dialog.addEventListener("close", () => { if (this._open) this._stop(); });
    this._dialog.addEventListener("click", event => { if (event.target === this._dialog) { const r = this._dialog.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) this._hangUp(); } });
    this._snapshot.addEventListener("error", () => { this._snapshot.hidden = true; this._emptyEl.hidden = false; });
    this._snapshot.addEventListener("load", () => {
      const { naturalWidth: width, naturalHeight: height } = this._snapshot;
      this._halfFrame(this._snapshot, width, height); this._halfFrame(this._stage, width, height);
      this._snapshot.hidden = false; this._emptyEl.hidden = true;
    });
    for (const type of ["loadedmetadata", "resize"]) this._video.addEventListener(type, () => this._halfFrame(this._video, this._video.videoWidth, this._video.videoHeight));
  }
  setConfig(config: CardConfig) {
    if (!config.entity?.startsWith("camera.")) throw new Error("Select a Eufy Viewer camera entity");
    if (config.live_mode !== undefined && !["dialog", "inline"].includes(config.live_mode)) throw new Error('live_mode must be "dialog" or "inline"');
    const inline = config.live_mode === "inline";
    if (config.live_autostart !== undefined && typeof config.live_autostart !== "boolean") throw new Error("live_autostart must be true or false");
    if (config.live_autostart && !inline) throw new Error('live_autostart requires live_mode "inline"');
    if (config.layout !== undefined && !["default", "answer"].includes(config.layout)) throw new Error('layout must be "default" or "answer"');
    if (config.lens !== undefined && !["full", "top", "bottom"].includes(config.lens)) throw new Error('lens must be "full", "top" or "bottom"');
    const hangup = config.hangup_action as unknown;
    if (hangup !== undefined && (typeof hangup !== "object" || hangup === null || Array.isArray(hangup) || typeof (hangup as CardAction).action !== "string")) throw new Error("hangup_action must be an action with an action key, such as action: navigate");
    if (hangup !== undefined && config.layout !== "answer") throw new Error('hangup_action requires layout "answer"');
    if (this._config?.entity !== config.entity) {
      this._stop(); this._closeRecordings(); this._closeSettings();
      // #430: another camera's frames may have another shape. Its own snapshot and frames set it again.
      for (const element of [this._stage, this._live, this._video]) element.style.removeProperty("--eufy-half");
    }
    if ((this._config?.layout ?? "default") !== (config.layout ?? "default") && this._talk) this._stopTalk();
    if (inline !== this._inline) {
      // A mode change stops the current view first, then moves the live elements.
      this._stop();
      this._inline = inline;
      this._stage.classList.toggle("inline", inline);
      if (inline) this._preview.after(this._stage); else this._dialog.append(this._stage);
      this._stage.hidden = inline;
    }
    this._config = { ...config };
    // The intersection rule follows the configuration: a live card that may no longer stay out of view stops now.
    if (this._open && !this._visible && !this._keepsOutOfView()) this._stop();
    this._render();
  }
  set hass(hass: HA) {
    const sameHass = this._hass === hass;
    if (this._hass?.connection !== hass.connection) {
      this._stop(); this._closeSettings(); this._liveReleases.clear();
      this._hass?.connection?.removeEventListener("disconnected", this._disconnected);
      if (this.isConnected) hass.connection?.addEventListener("disconnected", this._disconnected);
    }
    this._hass = hass;
    if (this._events) this._events.hass = hass;
    // A setting can change without a new camera state.
    if (this._settings) this._updateSettings();
    if (!sameHass && this._config && !this._autostartPending && this._hassUnchanged(hass)) return;
    this._render();
  }
  private _hassUnchanged(hass: HA): boolean {
    if (
      !this._labelLang
      || hass.states[this._config!.entity] !== this._renderedState
      || (hass.language ?? "") !== this._renderedLang
      || hass.user?.is_admin !== this._renderedAdmin
      || this._settingsOpen.disabled !== !this._settingsDevice()
    ) return false;
    if (this._open && !this._answerLayout()) {
      if (
        !this._renderedButtonStates
        || hass.entities !== this._renderedEntities
        || (typeof hass.callService === "function") !== this._renderedCallService
      ) return false;
      for (const [id, prev] of this._renderedButtonStates) {
        if (hass.states[id] !== prev) return false;
      }
    }
    return true;
  }
  private _applySnapshot() {
    if (this._pendingSnapshotSrc === undefined || document.visibilityState !== "visible" || (this._inline && this._open)) return;
    this._snapshot.src = this._pendingSnapshotSrc;
    this._pendingSnapshotSrc = undefined;
  }
  /**
   * #430: lens: bottom shows the lower half of a frame with two equal lenses stacked, such as a SoloCam S340 in double
   * view. The snapshot, the live image and the video each size their box from their own frame, half its height, once
   * it is known, and keep it for the next live view of the same camera. Until then the live view follows the snapshot's
   * frame, and without one the box stays 16:9, the shape of each S340 lens. lens: top keeps its fixed 4:3 box, because a
   * dual-camera doorbell's top lens is not half its frame.
   */
  private _halfFrame(element: HTMLElement, width: number, height: number) {
    if (!(width > 0 && height > 0)) return;
    const ratio = `${width} / ${height / 2}`;
    if (element.style.getPropertyValue("--eufy-half") !== ratio) element.style.setProperty("--eufy-half", ratio);
  }
  getCardSize() { return 4; }
  getGridOptions() { return { columns: 12, rows: "auto", min_columns: 6 }; }
  connectedCallback() {
    document.addEventListener("visibilitychange", this._visibility);
    document.addEventListener("eufy-viewer-settings-opening", this._settingsOpening);
    // Entry can finish after stop. Leaving another fullscreen element can also uncover our stopped video.
    document.addEventListener("fullscreenchange", this._exitStoppedFullscreen);
    window.addEventListener("pagehide", this._pagehide);
    this._hass?.connection?.addEventListener("disconnected", this._disconnected);
    // Attaching the card again, for example when the view opens, clears a stop and a pause. The observer's first report arms autostart, which fires once the card is in view.
    this._autostartBlocked = false; this._paused = false; this._autostartPending = false;
    let first = true;
    this._observer = new IntersectionObserver(entries => {
      this._visible = entries[entries.length - 1]?.isIntersecting ?? false;
      if (first) { first = false; this._autostartPending = true; }
      // Scrolling out of view stops the live view unless autostart keeps it. Scrolling back into view is not a trigger of its own.
      // Recordings stays open, because the modal stays on screen while the page scrolls under it.
      if (this._visible) this._autostart();
      else if (!this._keepsOutOfView()) this._stop();
    });
    this._observer.observe(this);
    this._rendered = new ResizeObserver(() => { if (!this.getClientRects().length) { this._closeRecordings(); this._closeSettings(); } });
    this._rendered.observe(this);
    this._render();
  }
  disconnectedCallback() {
    this._stop(); this._closeRecordings(); this._closeSettings(); this._observer?.disconnect(); this._rendered?.disconnect();
    document.removeEventListener("visibilitychange", this._visibility);
    document.removeEventListener("eufy-viewer-settings-opening", this._settingsOpening);
    document.removeEventListener("fullscreenchange", this._exitStoppedFullscreen);
    window.removeEventListener("pagehide", this._pagehide);
    this._hass?.connection?.removeEventListener("disconnected", this._disconnected);
  }
  _text() { return TEXT[this._hass?.language?.startsWith("nl") ? "nl" : "en"]; }
  _render() {
    if (!this._config || !this._hass) return;
    const state = this._hass.states[this._config.entity];
    const lang = this._hass.language?.startsWith("nl") ? "nl" : "en";
    const text = TEXT[lang];
    const langChanged = lang !== this._labelLang;
    this._renderedState = state;
    this._renderedLang = this._hass.language ?? "";
    this._renderedAdmin = this._hass.user?.is_admin;
    const available = state && !["unavailable", "unknown"].includes(state.state) && state.attributes.viewer_card;
    const capabilities = state?.attributes.capabilities;
    this._preview.disabled = !available || capabilities?.live?.available === false;
    const answer = this._answerLayout();
    const lens = this._config.lens;
    for (const element of [this._card, this._stage]) { element.classList.toggle("lens-top", lens === "top"); element.classList.toggle("lens-bottom", lens === "bottom"); }
    this._stage.classList.toggle("answer", answer);
    // A camera whose recordings the bridge reports unavailable, such as a standalone camera, gets no Recordings button.
    // An unavailable camera keeps a disabled button, and a bridge that reports no recordings capability keeps it as before.
    const canBrowse = this._canBrowseRecordings();
    this._recordOpen.hidden = answer || !canBrowse;
    this._recordOpen.disabled = !available || this._recordOpen.hidden;
    this._stopButton.textContent = answer ? text.hangUp : text.close;
    if (langChanged) {
      this._labelLang = lang;
      this._liveDiagnostics.relabel();
      this._recordOpen.textContent = text.recordings;
      this._recordClose.textContent = text.closeRecordings;
      this._preview.setAttribute("aria-label", text.live);
      this._pauseButton.textContent = text.pause;
      this._resumeButton.textContent = text.resume;
      for (const halt of this._halts) halt.textContent = text.stopLive;
      this._ptz.setAttribute("aria-label", text.ptz);
      for (const step of this._steps) { const label = text[step.dataset.step as "pan_left"]; step.setAttribute("aria-label", label); step.title = label; }
      this._emptyEl.textContent = text.noSnapshot;
    }
    const title = this._config.name || state?.attributes.friendly_name || text.title;
    this._nameEl.textContent = title;
    this._liveTitleEl.textContent = title;
    this._recordTitleEl.textContent = `${title} · ${text.recordings}`;
    this._live.alt = title;
    this._battery(available ? state?.attributes.battery : undefined, text.battery);
    this._settingsOpen.disabled = !this._settingsDevice();
    this._settingsOpen.title = this._settingsOpen.disabled ? "" : text.settings;
    const battery = this._batteryEl.hidden ? "" : ` · ${this._batteryEl.title}`;
    this._settingsOpen.setAttribute("aria-label", `${title}${battery}${this._settingsOpen.disabled ? "" : " · " + text.settings}`);
    // Recordings get no note: their button is hidden instead.
    const notes: string[] = [];
    if (capabilities?.snapshot?.available === false) notes.push(`Snapshot: ${this._capabilityReason(capabilities.snapshot.reason)}`);
    if (capabilities?.live?.available === false) notes.push(`${text.live}: ${this._capabilityReason(capabilities.live.reason)}`);
    this._capabilityEl.textContent = notes.join(". ");
    const received = capabilities?.snapshot?.available === false ? undefined : state?.attributes.snapshot_received_at;
    if (capabilities?.live?.available === false && this._open) this._stop();
    if (!canBrowse && this._recordDialog.open) this._closeRecordings();
    // A HA state update is not a reason to poll a snapshot URL.
    const url = state?.attributes.entity_picture;
    const key = `${url}|${received}`;
    if (key !== this._snapshotKey) {
      this._snapshotKey = key;
      if (url && received && url.startsWith("/api/camera_proxy/")) {
        const src = `${url}${url.includes("?") ? "&" : "?"}v=${encodeURIComponent(received)}`;
        if (document.visibilityState !== "visible" || (this._inline && this._open)) this._pendingSnapshotSrc = src;
        else { this._pendingSnapshotSrc = undefined; this._snapshot.src = src; }
      } else {
        this._pendingSnapshotSrc = undefined;
        this._snapshot.removeAttribute("src");
        this._snapshot.hidden = true;
        this._emptyEl.hidden = false;
      }
    }
    this._applySnapshot();
    if (!available) {
      if (this._events || this._recordDialog.open) this._closeRecordings();
      if (this._open || this._liveSubscription || this._rtc) this._stop();
      if (!this._unavailable || langChanged) this._status(text.unavailable);
    } else if (this._unavailable) this._status("");
    this._unavailable = !available;
    this._controls();
    this._autostart();
  }
  _canBrowseRecordings() { return this._permits("recordings") || this._permitsExplicitly("recordingPreviews"); }
  _permits(feature: string) { return this._hass?.states[this._config?.entity ?? ""]?.attributes.capabilities?.[feature]?.available !== false; }
  _capabilityReason(reason?: string | null) {
    const nl = this._hass?.language?.startsWith("nl");
    if (reason === "standalone_transport_unverified") return nl ? "standalone cameraverbinding nog niet ondersteund" : "standalone camera transport is not implemented";
    if (reason === "camera_media_unverified") return nl ? "media onbewezen voor deze camera en HomeBase-firmware" : "media unverified for this camera and owner firmware";
    if (reason === "invalid_connection_credentials") return nl ? "bruikbare lokale verbindingsgegevens ontbreken" : "usable local connection credentials are missing";
    return nl ? "niet beschikbaar voor deze cameraverbinding" : "unavailable for this camera connection";
  }
  private _settingsDevice() {
    const id = this._config?.entity;
    if (!id || !this._hass?.states[id]) return;
    const entry = this._hass.entities?.[id];
    return entry?.platform === "eufy_viewer" ? entry.device_id : undefined;
  }
  /** Use HA's own controls so permissions, allowed options, ranges and updates follow the device page. */
  private async _openSettings() {
    const device = this._settingsDevice();
    if (!device || this._settings || !this.isConnected) return;
    document.dispatchEvent(new Event("eufy-viewer-settings-opening"));
    // The HomeBase rejects settings while streaming. Release our own lease without running a Hang up action.
    if (this._open) {
      if (this._config?.live_autostart && !this._answerLayout()) this._pause(false);
      else { this._stop(); this._status(""); }
    }
    const dialog = document.createElement("dialog");
    dialog.className = "settings-dialog";
    dialog.setAttribute("aria-labelledby", "settings-title");
    dialog.setAttribute("closedby", "any");
    dialog.setAttribute("aria-describedby", "settings-hint");
    dialog.innerHTML = '<div class="bar"><span id="settings-title"></span><button type="button" class="close" autofocus></button></div><p id="settings-hint" class="settings-hint"></p><div class="settings-body" role="status"></div>';
    const body = dialog.querySelector<HTMLElement>(".settings-body")!;
    const view: SettingsView = { dialog, body, device, candidates: [] };
    this._settings = view;
    const text = this._text();
    dialog.querySelector("#settings-title")!.textContent = `${this._nameEl.textContent} · ${text.settings}`;
    dialog.querySelector("#settings-hint")!.textContent = text.settingsHint;
    const close = dialog.querySelector("button")!;
    close.textContent = text.closeSettings;
    close.onclick = () => this._closeSettings();
    dialog.oncancel = event => { event.preventDefault(); this._closeSettings(); };
    dialog.onclose = () => { if (this._settings === view) this._closeSettings(); };
    this.shadowRoot!.append(dialog);
    dialog.showModal();
    try {
      if (this._liveReleases.size) {
        body.textContent = text.stoppingLive;
        // Wait for HA to acknowledge our unsubscribe, including a late subscription.
        // Another viewer can still keep the HomeBase busy. The bridge checks every write.
        let timer: number | undefined;
        try {
          await Promise.race([
            Promise.all(this._liveReleases),
            new Promise<never>((_, reject) => { timer = window.setTimeout(reject, 10000); }),
          ]);
        } finally { clearTimeout(timer); }
        if (this._settings !== view) return;
      }
      body.textContent = text.loadingSettings;
      view.helpers = await window.loadCardHelpers?.();
      if (this._settings !== view) return;
      if (!view.helpers) { body.textContent = text.settingsFailed; return; }
      this._updateSettings();
    } catch { body.textContent = text.settingsFailed; }
  }
  private _updateSettings() {
    const view = this._settings, hass = this._hass;
    if (!view || !hass) return;
    if (view.device !== this._settingsDevice()) { this._closeSettings(); return; }
    if (!view.helpers) return;
    if (view.registry !== hass.entities) {
      view.registry = hass.entities;
      view.candidates = Object.values(hass.entities ?? {})
        .filter(e => e.device_id === view.device && e.platform === "eufy_viewer" && !e.hidden && /^(switch|light|number|select|time)\./.test(e.entity_id))
        .map(e => e.entity_id);
    }
    const ids = view.candidates.filter(id => hass.states[id]);
    const key = ids.join(",");
    if (key !== view.key) {
      view.key = key;
      view.card = undefined;
      view.body.setAttribute("role", "status");
      view.body.textContent = this._text().noSettings;
      if (ids.length) {
        view.card = view.helpers.createCardElement({
          type: "entities", show_header_toggle: false,
          entities: ids.map(entity => ({ entity, name: { type: "entity" } })),
        });
        view.body.removeAttribute("role");
        view.body.replaceChildren(view.card);
      }
    }
    if (view.card) view.card.hass = hass;
  }
  private _closeSettings() {
    const view = this._settings;
    if (!view) return;
    this._settings = undefined;
    view.dialog.close();
    view.dialog.remove();
  }
  /** #371: Recordings shows the Events card for this camera, with its previews, detection types, date and player. It loads today's recordings when the dialog opens. */
  _openRecordings() {
    if (!this._hass || !this._config || this._recordDialog.open || !this._canBrowseRecordings()) return;
    this._stop();
    const events = this._events = document.createElement("eufy-events-card") as EmbeddedEvents;
    events.setAttribute("embedded", "");
    events.setConfig({ entities: [this._config.entity], auto_load: true });
    events.hass = this._hass;
    this._recordDialog.append(events);
    this._recordDialog.showModal();
  }
  /** Removing the Events card cancels its requests and releases its previews and recording. */
  _closeRecordings() { const events = this._events; this._events = undefined; events?.remove(); if (this._recordDialog?.open) { this._recordDialog.close(); this._autostart(); } }
  /** The battery level from the camera attributes: an icon whose fill width and colour follow the level, and the percentage as text. A camera without a valid value, or an unavailable camera, shows nothing. */
  _battery(level: unknown, label: string) {
    const valid = typeof level === "number" && Number.isFinite(level) && level >= 0 && level <= 100;
    const percent = valid ? Math.round(level) : -1;
    const key = valid ? `${percent}|${label}` : "invalid";
    if (key === this._batteryKey) return;
    this._batteryKey = key;
    const battery = this._batteryEl;
    battery.hidden = !valid;
    if (!valid) return;
    battery.classList.remove("high", "medium", "low");
    battery.classList.add(percent >= 50 ? "high" : percent >= 20 ? "medium" : "low");
    this._batteryFillEl.setAttribute("width", String(Math.round(19 * percent / 100)));
    this._batteryLevelEl.textContent = `${percent}%`;
    battery.setAttribute("aria-label", `${label} ${percent}%`);
    battery.title = `${label} ${percent}%`;
  }
  _status(message: string) {
    this._statusEl.textContent = message;
    this._liveStatusEl.textContent = message;
    this._loaderTextEl.textContent = message;
  }
  /** The indicator repeats the status over the video. The status lines stay the accessible announcement and keep their space, so only their text turns transparent while it shows. */
  _loading(on: boolean) {
    if (on) this._loaderMessage = this._loaderTextEl.textContent ?? "";
    const changed = this._loader.hidden === on;
    this._loader.hidden = !on;
    this._statusEl.classList.toggle("covered", on);
    this._liveStatusEl.classList.toggle("covered", on);
    // The arrows wait for the video: the HomeBase refuses a step while this camera's live view is still starting.
    // Every frame calls this, so the controls follow only a change.
    if (changed) this._controls();
  }
  /** An inline card with autostart keeps its session and its acknowledgement loop while it is scrolled out of view. Every other card stops on intersection loss. */
  _keepsOutOfView() { return this._inline && this._config?.live_autostart === true; }
  _watching(generation: number) { return this._open && generation === this._generation && this.isConnected && (this._visible || this._keepsOutOfView()) && document.visibilityState === "visible" && (this._inline ? !this._stage.hidden : this._dialog.open); }
  async _start(fromUser = false) {
    this._liveDiagnostics.update(false);
    if (this._open || this._preview.disabled || !this._hass || !this._config || !this._visible || document.visibilityState !== "visible") return;
    const generation = ++this._generation;
    this._playback = { start: performance.now(), ticks: 0, sent: 0, accepted: 0, painted: 0, enabled: false, reports: new Set() };
    // Some embedded clients, including the macOS app, lack WebRTC support.
    const webrtc = Boolean(this._hass.states[this._config.entity]?.attributes.viewer_webrtc)
      && typeof RTCPeerConnection === "function"
      && typeof this._video.requestVideoFrameCallback === "function";
    this._jpegFallback = !webrtc;
    this._fallbackPending = false;
    this._fallbackSupported = false;
    this._rtcSubscription = undefined;
    this._audioAttempted = false; this._audioState = "none";
    this._live.hidden = webrtc; this._video.hidden = !webrtc; this._sound.hidden = !webrtc;
    const startUnmuted = webrtc && this._answerLayout();
    this._video.muted = !startUnmuted; this._sound.textContent = startUnmuted ? this._text().mute : this._text().sound;
    this._open = true; this._autostartPending = false; this._paused = false;
    // The paused bar goes away in the same layout in which the toolbar appears, so the card keeps its height on Resume.
    this._controls();
    // Close sits below the video, often below the fold of a wide card. A tap or key scrolls it into view with the least
    // scroll, so keyboard focus stays visible. An autostart never scrolls the page.
    if (this._inline) {
      this._preview.hidden = true; this._stage.hidden = false; this._stopButton.focus({ preventScroll: true });
      if (fromUser) this._stopButton.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    else this._dialog.showModal();
    this._status(this._text().connecting); this._loading(true);
    this._startup = setTimeout(() => { if (this._watching(generation)) this._stop("error"); }, 25_000);
    try {
      const subscription = this._hass.connection.subscribeMessage(event => { void this._event(event, generation); }, { type: "eufy_viewer/watch", entity_id: this._config.entity, transport: webrtc ? "webrtc" : "jpeg", ...(webrtc && this._hass.states[this._config.entity]?.attributes.viewer_late_audio ? { late_audio: true } : {}) }, { resubscribe: false });
      // Hand ownership to _stop before awaiting, so even a pending watch is released exactly once.
      this._liveSubscription = subscription;
      await subscription;
      if (this._liveSubscription === subscription && !this._watching(generation)) this._stop();
    } catch { if (generation === this._generation) this._stop("error"); }
  }
  async _event(event: ViewerEvent, generation: number) {
    if (!this._watching(generation)) return;
    if (event.type === "ended") { this._stop(event.reason === "station_limit" ? "station_limit" : "ended"); return; }
    if (event.type === "fallback") {
      void this._reportLive("fallback");
      this._fallbackPending = false;
      this._jpegFallback = true;
      this._closeRTC();
      this._live.hidden = false; this._video.hidden = true; this._video.muted = true; this._sound.hidden = true;
      // The video stopped with WebRTC. The indicator stays until the first JPEG frame.
      this._status(this._text().videoOnly); this._loading(true);
      return;
    }
    if (event.type === "audio_ready" || event.type === "audio_answer" || event.type === "audio_candidate" || event.type === "audio_ended") {
      if (this._jpegFallback || this._fallbackPending) return;
      try { await this._audioEvent(event, generation); }
      catch { if (this._watching(generation)) this._closeAudio(true); }
      return;
    }
    if (event.type !== "frame") {
      if (this._jpegFallback || this._fallbackPending) return;
      try { await this._rtcEvent(event, generation); }
      catch { if (generation === this._generation) await this._fallback("signaling_error", generation); }
      return;
    }
    let url;
    try {
      if (typeof event.jpeg !== "string" || event.jpeg.length > 342_000) throw new Error("Invalid frame");
      const binary = atob(event.jpeg);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
      const image = new Image(); image.src = url;
      await image.decode();
      if (!this._watching(generation)) { URL.revokeObjectURL(url); return; }
      if (this._startup !== undefined) { clearTimeout(this._startup); this._startup = undefined; }
      const old = this._frameUrl;
      this._halfFrame(this._live, image.naturalWidth, image.naturalHeight);
      this._frameUrl = url; this._live.src = url;
      if (old) URL.revokeObjectURL(old);
      // Only the frame that ends loading sets the status, so a later message, such as a talk or step result, stays.
      if (!this._loader.hidden) { this._status(this._jpegFallback ? this._text().videoOnly : ""); this._loading(false); }
      // A hidden/suspended page does not paint or acknowledge frames.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (!this._watching(generation) || !this._hass) return;
      const result = await this._hass.callWS({ type: "eufy_viewer/ack", subscription: event.subscription, sequence: event.sequence });
      if (!result.accepted && this._watching(generation)) this._stop("ended");
    } catch { if (url && url !== this._frameUrl) URL.revokeObjectURL(url); if (generation === this._generation) this._stop("error"); }
  }
  private _playVideo(active: () => boolean, onFailure: () => void) {
    const unmuted = !this._video.muted;
    void this._video.play().catch(() => {
      if (!active()) return;
      // #431: answer layout starts with live sound on. If the browser blocks unmuted autoplay,
      // retry muted and expose Enable sound instead of dropping WebRTC or late audio.
      if (unmuted || !this._video.muted) {
        if (!this._video.muted) {
          this._video.muted = true;
          this._scheduleSoundReport();
          this._controls();
        }
        void this._video.play().catch(() => { if (active()) onFailure(); });
        return;
      }
      onFailure();
    });
  }
  private _closeAudio(notify = false) {
    clearTimeout(this._audioTimeout);
    const pc = this._audioRtc;
    this._audioRtc = undefined; this._audioCandidates = [];
    if (pc) {
      this._audioState = "ended";
      pc.onconnectionstatechange = null; pc.ontrack = null; pc.onicecandidate = null; pc.onicecandidateerror = null;
      for (const { track } of pc.getReceivers()) {
        track.onunmute = null;
        (this._video.srcObject as MediaStream | null)?.removeTrack(track);
        track.stop();
      }
      pc.close();
      if (notify && this._rtcSubscription !== undefined) void this._hass?.callWS({
        type: "eufy_viewer/signal", subscription: this._rtcSubscription, audio: true, stop: true,
      }).catch(() => {});
    }
  }
  private async _audioEvent(event: AudioEvent, generation: number) {
    if (event.type === "audio_ended") { this._closeAudio(); return; }
    if (event.type === "audio_ready") {
      // One audio peer per session. The bridge announces its AAC once, either
      // right after video (warm camera) or seconds into playback (cold camera),
      // possibly after the viewer already enabled sound on the video element.
      if (this._audioAttempted || !this._rtc || this._rtcSubscription === undefined) return;
      this._audioAttempted = true; this._audioState = "connecting";
      const pc = this._audioRtc = this._createPeer(event);
      const active = () => this._watching(generation) && this._audioRtc === pc;
      this._audioTimeout = window.setTimeout(() => { if (active()) this._closeAudio(true); }, 15000);
      pc.addTransceiver("audio", { direction: "recvonly" });
      pc.ontrack = event => {
        if (!active() || event.track.kind !== "audio") return;
        const stream = this._video.srcObject as MediaStream | null;
        if (!stream || stream.getAudioTracks().length) { this._closeAudio(true); return; }
        // Adding the track to the element's live stream keeps its current
        // mute and volume settings: sound enabled earlier stays enabled.
        stream.addTrack(event.track);
        this._audioState = "attached";
        event.track.onunmute = () => { if (active()) clearTimeout(this._audioTimeout); };
        if (!event.track.muted) clearTimeout(this._audioTimeout);
        this._playVideo(active, () => this._closeAudio(true));
      };
      pc.onconnectionstatechange = () => {
        if (active() && ["disconnected", "failed", "closed"].includes(pc.connectionState)) this._closeAudio(true);
      };
      await this._offer(pc, active, true);
    } else if (event.type === "audio_answer") {
      const pc = this._audioRtc;
      if (!pc || pc.remoteDescription) return;
      await pc.setRemoteDescription({ type: "answer", sdp: event.sdp });
      if (!this._watching(generation) || this._audioRtc !== pc) return;
      for (const candidate of this._audioCandidates.splice(0)) await pc.addIceCandidate(candidate);
    } else {
      const pc = this._audioRtc;
      if (!pc) return;
      if (event.candidate.length > 2048 || this._audioCandidates.length >= 64) throw new Error("Invalid candidate");
      const candidate = { candidate: event.candidate, sdpMid: "0", sdpMLineIndex: 0 };
      if (pc.remoteDescription) await pc.addIceCandidate(candidate);
      else this._audioCandidates.push(candidate);
    }
  }
  private _createPeer(config: IceConfiguration) {
    const servers = config.ice_servers ?? [];
    const pc = new RTCPeerConnection({ iceServers: servers });
    const evidence: Record<string, string | number | boolean> = {
      ice_configuration: config.ice_configuration ?? "legacy",
      relay_configured: servers.some(server => (Array.isArray(server.urls) ? server.urls : [server.urls]).some(url => /^turns?:/i.test(url))),
      ice_errors_unreachable: 0, ice_errors_auth: 0, ice_errors_other: 0,
    };
    this._iceEvidence.set(pc, evidence);
    pc.onicecandidateerror = event => {
      const key = event.errorCode === 701 ? "ice_errors_unreachable" : [401, 438, 441].includes(event.errorCode) ? "ice_errors_auth" : "ice_errors_other";
      evidence[key] = Math.min(64, Number(evidence[key]) + 1);
    };
    return pc;
  }
  private async _offer(pc: RTCPeerConnection, active: () => boolean, audio: boolean) {
    const subscription = this._rtcSubscription!, generation = this._generation;
    const fail = () => { if (active()) { if (audio) this._closeAudio(true); else void this._fallback("signaling_error", generation); } };
    let offered = false, count = 0;
    const pending: string[] = [];
    const send = (candidate: string) => {
      if (!active()) return;
      void this._hass!.callWS({ type: "eufy_viewer/signal", subscription, ...(audio ? { audio: true } : {}), candidate }).then(result => { if (!result.accepted) fail(); }).catch(fail);
    };
    // Trickle after the offer is accepted. Slow or unreachable STUN/TURN must
    // not hold up host candidates or discard a relay found later in startup.
    pc.onicecandidate = event => {
      if (!active() || !event.candidate) return;
      const candidate = event.candidate.candidate;
      if (++count > 64 || candidate.length > 2048) { fail(); return; }
      if (offered) send(candidate); else pending.push(candidate);
    };
    const offer = await pc.createOffer();
    if (!active()) return;
    await pc.setLocalDescription(offer);
    if (!active()) return;
    const result = await this._hass!.callWS({ type: "eufy_viewer/signal", subscription, ...(audio ? { audio: true } : {}), offer: offer.sdp });
    if (!active()) return;
    if (!result.accepted) throw new Error("Offer rejected");
    offered = true;
    pending.splice(0).forEach(send);
  }
  /** #517: a hidden fullscreen element can still intercept every tap on the dashboard.
   * Check inside this shadow root so a fullscreen card, dashboard or other player stays put. */
  private _exitStoppedFullscreen = async () => {
    const target = this.shadowRoot!.fullscreenElement;
    // Never pop two layers for one stop. A change of target invalidates the pending
    // retry even if a later session puts the same video element back on top.
    if (this._fullscreenExit?.target === target) return;
    this._fullscreenExit = undefined;
    if (!target || !this._stage.contains(target)) return;
    const videoStopped = target === this._video && (this._fallbackPending || this._jpegFallback);
    if (this._open && !videoStopped) return;
    const exit = this._fullscreenExit = { target };
    const hidden = document.visibilityState !== "visible";
    try { await document.exitFullscreen(); }
    catch {
      // Autostart may already have reopened the player while the hidden request was pending.
      // Retry once on return, only if the original target is still on top.
      if (hidden && document.visibilityState === "visible" && this._fullscreenExit === exit && this.shadowRoot!.fullscreenElement === target) {
        await document.exitFullscreen().catch(() => {});
      }
    } finally { if (this._fullscreenExit === exit) this._fullscreenExit = undefined; }
  };
  private _closeRTC() {
    void this._exitStoppedFullscreen();
    this._closeAudio();
    clearTimeout(this._diagnosticTimer);
    clearTimeout(this._audioDiagnosticTimer);
    clearTimeout(this._soundDiagnosticTimer); this._soundDiagnosticTimer = undefined;
    if (this._videoCallback !== undefined) this._video.cancelVideoFrameCallback(this._videoCallback);
    this._videoCallback = undefined;
    this._tick = undefined;
    if (this._rtc) { this._rtc.onconnectionstatechange = null; this._rtc.ontrack = null; this._rtc.onicecandidate = null; this._rtc.onicecandidateerror = null; this._rtc.close(); }
    this._rtc = undefined; this._rtcCandidates = [];
    this._video.pause();
    (this._video.srcObject as MediaStream | null)?.getTracks().forEach(track => track.stop());
    this._video.srcObject = null;
  }
  private async _fallback(reason: "connection_failed" | "signaling_error" | "playback_error", generation: number) {
    if (!this._watching(generation) || this._jpegFallback || this._fallbackPending) return;
    if (!this._fallbackSupported || this._rtcSubscription === undefined) { this._stop("error"); return; }
    void this._reportLive("fallback");
    this._fallbackPending = true;
    this._closeRTC();
    this._status(this._text().switching); this._loading(true);
    try {
      const result = await this._hass!.callWS({ type: "eufy_viewer/fallback", subscription: this._rtcSubscription, reason });
      if (!result.accepted && this._watching(generation) && !this._jpegFallback) this._stop("error");
    } catch { if (this._watching(generation) && !this._jpegFallback) this._stop("error"); }
  }
  async _rtcEvent(event: RTCEvent, generation: number) {
    if (event.type === "ready") {
      this._fallbackSupported = event.fallback === true;
      this._rtcSubscription = event.subscription;
      this._playback!.enabled = event.diagnostics === true;
      this._diagnosticTimer = window.setTimeout(() => { void this._reportLive("startup"); }, 5000);
      this._audioDiagnosticTimer = window.setTimeout(() => { void this._reportLive("audio_check"); }, 15000);
      if (this._rtc || !this._video.requestVideoFrameCallback) throw new Error("WebRTC unavailable");
      const pc = this._rtc = this._createPeer(event);
      pc.addTransceiver("video", { direction: "recvonly" });
      pc.addTransceiver("audio", { direction: "recvonly" });
      const stream = new MediaStream(); this._video.srcObject = stream;
      pc.ontrack = event => {
        if (!this._watching(generation) || this._rtc !== pc) return;
        stream.addTrack(event.track);
        this._playVideo(() => this._watching(generation) && this._rtc === pc, () => { void this._fallback("playback_error", generation); });
      };
      pc.onconnectionstatechange = () => {
        if (this._rtc === pc && ["disconnected", "failed", "closed"].includes(pc.connectionState)) void this._fallback("connection_failed", generation);
      };
      await this._offer(pc, () => this._watching(generation) && this._rtc === pc, false);
      if (this._watching(generation) && this._rtc === pc) this._painted(generation);
    } else if (event.type === "answer") {
      const pc = this._rtc;
      if (!pc || pc.remoteDescription) throw new Error("Unexpected answer");
      await pc.setRemoteDescription({ type: "answer", sdp: event.sdp });
      if (!this._watching(generation) || this._rtc !== pc) return;
      for (const candidate of this._rtcCandidates.splice(0)) await pc.addIceCandidate(candidate);
    } else if (event.type === "candidate") {
      if (!this._rtc || event.candidate.length > 2048 || this._rtcCandidates.length >= 64) throw new Error("Invalid candidate");
      const candidate = { candidate: event.candidate, sdpMid: "0", sdpMLineIndex: 0 };
      if (this._rtc.remoteDescription) await this._rtc.addIceCandidate(candidate);
      else this._rtcCandidates.push(candidate);
    } else {
      if (this._tick) throw new Error("Unacknowledged tick");
      if (this._playback) this._playback.ticks++;
      this._tick = { subscription: event.subscription, sequence: event.sequence };
    }
  }
  _painted(generation: number) {
    const onFrame = () => {
      if (!this._watching(generation) || !this._rtc || this._fallbackPending || this._jpegFallback) return;
      const playback = this._playback!;
      playback.painted++; playback.lastFrame = performance.now();
      if (!this._video.muted && playback.enabled && !playback.reports.has("unmuted") && this._soundDiagnosticTimer === undefined) this._scheduleSoundReport();
      if (this._startup !== undefined) { clearTimeout(this._startup); this._startup = undefined; }
      if (!this._loader.hidden) { this._status(""); this._loading(false); }
      const tick = this._tick; this._tick = undefined;
      if (tick) playback.sent++;
      if (tick) void this._hass!.callWS({ type: "eufy_viewer/ack", ...tick }).then(result => {
        if (result.accepted && this._watching(generation) && this._playback === playback) {
          playback.accepted++; void this._reportLive("playing");
        }
        if (!result.accepted && this._watching(generation) && !this._jpegFallback && !this._fallbackPending) this._stop("ended");
      }).catch(() => { if (this._watching(generation) && !this._jpegFallback && !this._fallbackPending) this._stop("error"); });
      this._videoCallback = this._video.requestVideoFrameCallback(onFrame);
    };
    this._videoCallback = this._video.requestVideoFrameCallback(onFrame);
  }
  private _scheduleSoundReport() {
    if (this._video.muted) { if (this._soundDiagnosticTimer !== undefined) { clearTimeout(this._soundDiagnosticTimer); this._soundDiagnosticTimer = undefined; } return; }
    if (!this._rtc || !this._playback?.enabled || this._playback.reports.has("unmuted") || this._soundDiagnosticTimer !== undefined) return;
    this._soundDiagnosticTimer = window.setTimeout(() => { this._soundDiagnosticTimer = undefined; void this._reportLive("unmuted"); }, 1000);
  }
  async _reportLive(trigger: "startup" | "playing" | "unmuted" | "fallback" | "audio_check") {
    const playback = this._playback, pc = this._rtc, hass = this._hass;
    const subscription = this._rtcSubscription, generation = this._generation;
    if (!playback?.enabled || !pc || !hass || subscription === undefined || playback.reports.has(trigger)) return;
    playback.reports.add(trigger);
    const report: Record<string, string | number | boolean> = {
      card_version: EUFY_VIEWER_CARD_VERSION,
      trigger, elapsed_ms: Math.round(performance.now() - playback.start),
      connection: pc.connectionState, ice: pc.iceConnectionState,
      ice_gathering: pc.iceGatheringState, ...this._iceEvidence.get(pc),
      offer: Boolean(pc.localDescription), answer: Boolean(pc.remoteDescription),
      ready_state: this._video.readyState, paused: this._video.paused, muted: this._video.muted,
      ticks: playback.ticks, acks_sent: playback.sent, acks_accepted: playback.accepted, painted: playback.painted,
      stats_available: false, audio_volume_percent: Math.round(this._video.volume * 100),
      audio_late: this._audioState,
    };
    if (this._audioRtc) {
      report.audio_ice = this._audioRtc.iceConnectionState;
      report.audio_ice_gathering = this._audioRtc.iceGatheringState;
      for (const [key, value] of Object.entries(this._iceEvidence.get(this._audioRtc) ?? {})) report[`audio_${key}`] = value;
    }
    const audioTracks = (this._video.srcObject as MediaStream | null)?.getAudioTracks?.() ?? [];
    report.audio_tracks = audioTracks.length;
    report.audio_tracks_muted = audioTracks.filter(track => track.muted).length;
    report.audio_tracks_enabled = audioTracks.filter(track => track.enabled).length;
    report.audio_tracks_ended = audioTracks.filter(track => track.readyState === "ended").length;
    if (playback.lastFrame !== undefined) report.last_frame_ms = Math.round(performance.now() - playback.lastFrame);
    let timer: number | undefined;
    try {
      const peers = [pc, ...(this._audioRtc ? [this._audioRtc] : [])];
      if (typeof pc.getTransceivers === "function") report.audio_negotiated = peers.some(peer => peer.getTransceivers().some(t => t.receiver.track.kind === "audio" && ["recvonly", "sendrecv"].includes(t.currentDirection ?? "")));
      // Each peer has its own deadline, so a slow or stalled audio peer cannot
      // hide the video peer's statistics. A peer that is still negotiating
      // ICE can take more than a second to answer (#430).
      const deadline = new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 3000); });
      const reports = await Promise.all(peers.map(peer => Promise.race([peer.getStats().catch(() => undefined), deadline])));
      for (const stats of reports) {
        if (!stats) continue;
        report.stats_available = true;
        const count = (key: string, value: unknown) => {
          if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) report[key] = Number(report[key] ?? 0) + value;
        };
        stats.forEach(stat => {
          if (stat.type === "inbound-rtp" && ["video", "audio"].includes(stat.kind)) {
            count(`${stat.kind}_packets`, stat.packetsReceived); count(`${stat.kind}_bytes`, stat.bytesReceived);
            if (typeof stat.packetsLost === "number" && Number.isSafeInteger(stat.packetsLost)) report[`${stat.kind}_lost`] = Number(report[`${stat.kind}_lost`] ?? 0) + stat.packetsLost;
            for (const [key, value] of Object.entries({ jitter: stat.jitter, buffer_delay: stat.jitterBufferDelay, buffer_target_delay: stat.jitterBufferTargetDelay, buffer_min_delay: stat.jitterBufferMinimumDelay })) {
              if (typeof value === "number" && Number.isFinite(value) && value >= 0) count(`${stat.kind}_${key}_ms`, Math.round(value * 1000));
            }
            count(`${stat.kind}_buffer_emitted`, stat.jitterBufferEmittedCount);
            if (stat.kind === "video") {
              count("video_decoded", stat.framesDecoded); count("video_dropped", stat.framesDropped);
              count("video_received", stat.framesReceived); count("video_keyframes", stat.keyFramesDecoded);
              count("video_nack", stat.nackCount); count("video_pli", stat.pliCount); count("video_fir", stat.firCount);
              // Decoder identity and freeze evidence for a leg that drops to the fallback without packet loss (#106).
              count("video_freezes", stat.freezeCount); count("video_pauses", stat.pauseCount); count("video_assembled", stat.framesAssembledFromMultiplePackets);
              for (const [key, value] of Object.entries({ freeze_ms: stat.totalFreezesDuration, pause_ms: stat.totalPausesDuration, decode_ms: stat.totalDecodeTime, processing_ms: stat.totalProcessingDelay, assembly_ms: stat.totalAssemblyTime })) {
                if (typeof value === "number" && Number.isFinite(value) && value >= 0) count(`video_${key}`, Math.round(value * 1000));
              }
              // A product name such as FFmpeg or ExternalDecoder, never an identifier. Anything else is left out.
              if (typeof stat.decoderImplementation === "string" && /^[A-Za-z0-9 ._()/:,-]{1,64}$/.test(stat.decoderImplementation)) report.video_decoder = stat.decoderImplementation;
              if (typeof stat.powerEfficientDecoder === "boolean") report.video_decoder_power_efficient = stat.powerEfficientDecoder;
            }
            else {
              const codec = stats.get(stat.codecId);
              const mime = typeof codec?.mimeType === "string" ? codec.mimeType.toLowerCase() : "";
              if (["audio/opus", "audio/pcma", "audio/pcmu", "audio/g722", "audio/mp4a-latm"].includes(mime)) report.audio_codec = mime;
              if (Number.isInteger(codec?.clockRate) && codec.clockRate > 0 && codec.clockRate <= 192000) report.audio_clock_rate = codec.clockRate;
              if (Number.isInteger(codec?.channels) && codec.channels > 0 && codec.channels <= 8) report.audio_channels = codec.channels;
              count("audio_samples", stat.totalSamplesReceived); count("concealed_samples", stat.concealedSamples);
              if (typeof stat.totalAudioEnergy === "number") report.audio_energy = Boolean(report.audio_energy) || stat.totalAudioEnergy > 0;
            }
          }
          const prefix = stats === reports[0] ? "" : "audio_";
          if (["local-candidate", "remote-candidate"].includes(stat.type) && ["host", "srflx", "prflx", "relay"].includes(stat.candidateType)) {
            count(`${prefix}${stat.type === "local-candidate" ? "local" : "remote"}_${stat.candidateType}`, 1);
          }
          if (stat.type === "candidate-pair" && ["frozen", "waiting", "in-progress", "failed", "succeeded"].includes(stat.state)) count(`${prefix}pairs_${stat.state.replace("-", "_")}`, 1);
          // Selected transport type only. Never copy candidate addresses or IDs.
          if (stats === reports[0] && stat.type === "transport" && stat.selectedCandidatePairId) {
            const pair = stats.get(stat.selectedCandidatePairId);
            const local = pair && stats.get(pair.localCandidateId), remote = pair && stats.get(pair.remoteCandidateId);
            if (local) { report.local_candidate = local.candidateType; report.protocol = local.protocol; }
            if (remote) report.remote_candidate = remote.candidateType;
          }
        });
      }
      if (generation === this._generation && this._open) await hass.callWS({ type: "eufy_viewer/live_diagnostics", subscription, report });
    } catch { /* Diagnostics cannot interrupt playback or renew a lease. */ }
    finally { clearTimeout(timer); }
  }
  /** Autostart starts one session per trigger: the card is attached (the view opens) or the page becomes visible again. The trigger fires once the card is in view. A session that ended never restarts by itself. */
  _autostart() {
    if (!this._autostartPending) return;
    if (!this._config?.live_autostart || !this._inline || this._autostartBlocked || this._open || this._settings || !this.isConnected || document.visibilityState !== "visible") { this._autostartPending = false; return; }
    // A card that is out of view, a camera that is unavailable at the trigger or open recordings keep it until a later intersection report, state update or close.
    if (!this._visible || !this._hass || this._preview.disabled || this._recordDialog.open) return;
    this._autostartPending = false;
    void this._start();
  }
  /** #431: answer layout starts live sound on and shows only Talk and Hang up. */
  _answerLayout() { return this._config?.layout === "answer"; }
  /** Pause and stop exist only on an inline card with autostart, outside answer layout. The paused bar offers resume and stop below the snapshot. */
  _controls() {
    const answer = this._answerLayout();
    const autostart = this._inline && this._config?.live_autostart === true;
    this._pauseButton.hidden = this._haltButton.hidden = answer || !autostart;
    this._pausedBar.hidden = answer || !(autostart && this._paused && !this._open);
    // #430: an arrow per pan and tilt button of this camera, and #431 Home for its preset 1 button, only while live
    // view is open and the bridge admits steps or presets. They wait for the video and for the previous step or move.
    // A waiting button keeps its focus, so it is only aria-disabled.
    const steps = !answer && this._open ? this._stepEntities() : {};
    if (!answer && this._open && this._hass) {
      this._renderedEntities = this._hass.entities;
      this._renderedCallService = typeof this._hass.callService === "function";
      const tracked = new Map<string, CameraState | undefined>();
      const cached = this._buttonEntries();
      for (const id of Object.values(cached.steps)) tracked.set(id, this._hass.states[id]);
      for (const id of cached.presets) tracked.set(id, this._hass.states[id]);
      this._renderedButtonStates = tracked;
    } else {
      this._renderedButtonStates = undefined;
    }
    const waiting = this._ptzPending || !this._loader.hidden;
    let shown = 0;
    for (const step of this._steps) {
      const entity = steps[step.dataset.step!];
      step.hidden = !entity;
      step.disabled = !entity || this._hass?.states[entity]?.state === "unavailable";
      step.setAttribute("aria-disabled", String(step.disabled || waiting));
      if (entity) shown++;
    }
    this._ptz.hidden = shown === 0;
    // #431: a row with only Home holds presets, not pan and tilt.
    const text = this._text();
    this._ptz.setAttribute("aria-label", shown === 1 && steps.home ? text.presets : text.ptz);
    // #434: Talk while this camera's live view plays, when the bridge offers talkback for it.
    const talkable = this._open && this._hass?.states[this._config?.entity ?? ""]?.attributes.viewer_talkback === true && this._permitsExplicitly("talkback");
    this._talkButton.hidden = !talkable;
    if (!talkable && this._talk) { this._stopTalk(); return; }
    // #431: answer layout starts with live sound on and hides Enable sound while sound is already on.
    // If the browser blocked unmuted autoplay, Enable sound appears until the user taps it or Talk.
    // The sound button stays usable while talking. The microphone's echo cancellation is meant to keep the camera's sound out.
    this._sound.hidden = !this._open || this._jpegFallback || (answer && talkable && !this._video.muted);
    this._sound.textContent = this._video.muted ? text.sound : text.mute;
    // The default layout names the state in the label, so the button is no toggle button as well. In answer layout
    // Talk keeps its label next to Hang up and shows itself pressed while talking (#431). A second tap stops talking.
    this._talkButton.textContent = this._talk && !answer ? text.stopTalk : text.talk;
    if (answer) this._talkButton.setAttribute("aria-pressed", String(this._talk !== undefined));
    else this._talkButton.removeAttribute("aria-pressed");
    this._talkButton.setAttribute("aria-disabled", String(this._talk === undefined && !this._loader.hidden));
  }
  /**
   * #434: one Talk press. The browser asks for the microphone on this click. The bridge starts talkback once
   * the integration opened its socket, and the card sends audio only after the ready event.
   */
  async _startTalk() {
    const hass = this._hass, entity = this._config?.entity, text = this._text();
    if (this._talk || !hass || !entity || !this._open || !this._loader.hidden || this._talkButton.hidden) return;
    const answer = this._answerLayout();
    // #431: Talk is two-way, so one tap also turns live sound on within the click gesture, in both layouts. The sound
    // stays on after the talk. Mute sound works at any time.
    if (!this._jpegFallback && this._video.muted) {
      this._video.muted = false;
      this._scheduleSoundReport();
      this._controls();
      void this._video.play().catch(() => {});
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) { this._showNotice(text.talkInsecure); return; }
    const generation = this._generation, request = ++this._talkRequest;
    // Created on the click itself, because some browsers start audio only within the user's gesture.
    let context: AudioContext;
    try { context = new AudioContext(); } catch { this._showNotice(text.talkFailed); return; }
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      void context.close().catch(() => {});
      if (generation === this._generation && request === this._talkRequest && this._open) this._showNotice(text.talkDenied);
      return;
    }
    if (generation !== this._generation || !this._open || this._talk || request !== this._talkRequest || this._answerLayout() !== answer) { for (const track of media.getTracks()) track.stop(); void context.close().catch(() => {}); return; }
    const talk: Talk = { media, context, generation, inflight: 0 };
    this._talk = talk;
    this._controls();
    // The controls end a talk whose camera lost talkback meanwhile.
    if (this._talk !== talk) return;
    // Speech before the camera talks would be lost, so the card says it is starting.
    this._showNotice(text.talkStarting);
    talk.timer = window.setTimeout(() => { if (this._talk === talk && talk.subscription === undefined) this._stopTalk(this._text().talkFailed); }, 15000);
    try {
      const unsubscribe = await hass.connection.subscribeMessage(event => this._talkEvent(talk, event as unknown as TalkEvent), { type: "eufy_viewer/talk", entity_id: entity }, { resubscribe: false });
      if (this._talk === talk) talk.unsubscribe = unsubscribe;
      else void unsubscribe().catch(() => {});
    } catch {
      if (this._talk === talk) this._stopTalk(this._text().talkFailed);
    }
  }
  _talkEvent(talk: Talk, event: TalkEvent) {
    if (this._talk !== talk) return;
    if (event.type === "ready") void this._talkReady(talk, event.subscription);
    else if (event.type === "ended") this._stopTalk(this._talkMessage(event.reason));
  }
  /** The card's own text for how talkback ended. A stop the user made needs none. */
  _talkMessage(reason?: string): string {
    const text = this._text();
    if (reason === "stopped" || reason === "live_ended") return "";
    if (reason === "max_duration") return text.talkLimit;
    if (reason === "idle") return text.talkIdle;
    if (reason === "station_busy" || reason === "talkback_busy") return text.talkBusy;
    if (reason === "talkback_rejected") return text.talkRefused;
    return text.talkFailed;
  }
  /** #434: the microphone runs through the worklet only once the camera talks. */
  async _talkReady(talk: Talk, subscription: number) {
    if (typeof subscription !== "number" || talk.subscription !== undefined) return;
    talk.subscription = subscription;
    clearTimeout(talk.timer);
    // Only the starting message goes, a step message from meanwhile stays.
    if (this._notice === this._text().talkStarting) this._clearNotice();
    const url = URL.createObjectURL(new Blob([TALK_WORKLET], { type: "text/javascript" }));
    try {
      const context = talk.context;
      await context.audioWorklet.addModule(url);
      if (this._talk !== talk) return;
      const node = new AudioWorkletNode(context, "eufy-talk", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
      talk.node = node;
      node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => this._talkChunk(talk, event.data);
      // A silent output keeps the worklet running in every browser without playing the microphone back.
      const silent = context.createGain();
      silent.gain.value = 0;
      context.createMediaStreamSource(talk.media).connect(node).connect(silent).connect(context.destination);
      if (context.state === "suspended") await context.resume();
    } catch {
      if (this._talk === talk) this._stopTalk(this._text().talkFailed);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  /** One 100 ms PCM chunk to the integration. At most six wait for an answer, newer chunks are dropped. */
  _talkChunk(talk: Talk, buffer: ArrayBuffer) {
    const hass = this._hass;
    if (this._talk !== talk || talk.subscription === undefined || talk.inflight >= 6 || !hass || !(buffer instanceof ArrayBuffer) || !buffer.byteLength) return;
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let at = 0; at < bytes.length; at += 4096) binary += String.fromCharCode(...bytes.subarray(at, at + 4096));
    talk.inflight++;
    void hass.callWS({ type: "eufy_viewer/talk_audio", subscription: talk.subscription, audio: btoa(binary) }).catch(() => {}).finally(() => { talk.inflight--; });
  }
  /** Ends the Talk press: the subscription, the audio graph and the microphone. Live sound stays as it is. */
  _stopTalk(message = "") {
    // Opening settings also cancels a pending microphone prompt, even if the dialog closes first.
    this._talkRequest++;
    const talk = this._talk;
    if (!talk) return;
    this._talk = undefined;
    clearTimeout(talk.timer);
    if (talk.unsubscribe) void talk.unsubscribe().catch(() => {});
    if (talk.node) talk.node.port.onmessage = null;
    void talk.context.close().catch(() => {});
    for (const track of talk.media.getTracks()) track.stop();
    this._controls();
    this._clearNotice();
    if (message && this._open) this._showNotice(message);
  }
  /** Shows a passing message of a step or a talk. */
  _showNotice(message: string) {
    this._notice = message;
    this._status(message);
  }
  /**
   * Removes the passing message, unless another status replaced it. The status returns to what the live view shows
   * without it: the loader's own message while it waits, after a switch to JPEG that the video has no sound.
   */
  _clearNotice() {
    if (this._notice && this._statusEl.textContent === this._notice)
      this._status(!this._open ? "" : !this._loader.hidden ? this._loaderMessage : this._jpegFallback ? this._text().videoOnly : "");
    this._notice = "";
  }
  /**
   * The integration's own translated message for a failed step, in the user's language. The error's message
   * is always English, so it is used only for English, and any other failure gets the card's own text.
   */
  async _stepMessage(hass: HA, error: unknown): Promise<string> {
    const failure = error as { message?: unknown; translation_domain?: unknown; translation_key?: unknown; translation_placeholders?: Record<string, unknown> } | null;
    if (failure?.translation_domain === "eufy_viewer" && typeof failure.translation_key === "string" && /^[a-z_]{1,64}$/.test(failure.translation_key) && hass.loadBackendTranslation) {
      try {
        const localize = await hass.loadBackendTranslation("exceptions", "eufy_viewer");
        const text = localize(`component.eufy_viewer.exceptions.${failure.translation_key}.message`, failure.translation_placeholders);
        if (typeof text === "string" && text) return text.slice(0, 200);
      } catch { /* The card's own text follows. */ }
    }
    return !hass.language?.startsWith("nl") && typeof failure?.message === "string" ? failure.message.slice(0, 200) : "";
  }

  /** Only an explicit available capability, because an older bridge reports none. */
  _permitsExplicitly(feature: string) { return this._hass?.states[this._config?.entity ?? ""]?.attributes.capabilities?.[feature]?.available === true; }
  /**
   * #430: the pan and tilt buttons of this camera's device, found by their translation key in the entity registry, while
   * the bridge admits steps. #431: Home is its button for the app's preset 1, while the bridge admits presets. Home
   * Assistant drops the button's preset attribute while it is unavailable, so Home then hides instead of greying out.
   */
  private _buttonEntries() {
    const entities = this._hass?.entities, entity = this._config?.entity;
    if (this._deviceButtons && this._deviceButtons.entities === entities && this._deviceButtons.entity === entity) return this._deviceButtons;
    const steps: Record<string, string> = {}, presets: string[] = [];
    const device = entities?.[entity ?? ""]?.device_id;
    if (entities && device) {
      for (const entry of Object.values(entities)) {
        const key = entry.translation_key ?? "";
        if (entry.device_id !== device || entry.platform !== "eufy_viewer" || !entry.entity_id.startsWith("button.")) continue;
        if (key === "pan_left" || key === "pan_right" || key === "tilt_up" || key === "tilt_down") steps[key] = entry.entity_id;
        else if (key === "preset") presets.push(entry.entity_id);
      }
    }
    this._deviceButtons = { entities, entity, steps, presets };
    return this._deviceButtons;
  }
  _stepEntities(): Record<string, string> {
    if (!this._hass?.entities || typeof this._hass.callService !== "function") return {};
    const allowSteps = this._permitsExplicitly("panTilt"), allowPresets = this._permitsExplicitly("presets");
    if (!allowSteps && !allowPresets) return {};
    const cached = this._buttonEntries();
    const found: Record<string, string> = allowSteps ? { ...cached.steps } : {};
    if (allowPresets) {
      for (const id of cached.presets) {
        if (this._hass.states[id]?.attributes.preset === 1) found.home = id;
      }
    }
    return found;
  }
  /** #430: one press of the camera's pan or tilt button, or #431 of its preset 1 button. One at a time. The bridge answers once the HomeBase or a standalone camera accepts it. */
  async _step(key: string) {
    const entity = this._stepEntities()[key];
    const hass = this._hass;
    if (!this._open || this._ptzPending || !this._loader.hidden || !entity || !hass?.callService) return;
    this._ptzPending = true; this._controls();
    this._clearNotice();
    const generation = this._generation;
    try {
      // The card shows the error itself, because a toast stays behind the modal live dialog.
      await hass.callService("button", "press", {}, { entity_id: entity }, false);
    } catch (error) {
      const message = await this._stepMessage(hass, error);
      if (generation === this._generation && this._open) this._showNotice(message || this._text().ptzFailed);
    } finally {
      this._ptzPending = false; this._controls();
    }
  }
  /** Pause releases the lease and shows the snapshot. Resume starts a new session, and so does the next autostart trigger. */
  _pause(focusResume = true) {
    if (!this._open) return;
    // Paused first, so the paused bar replaces the toolbar in the same layout in which the snapshot replaces the video.
    this._paused = true;
    this._stop();
    this._status(this._text().paused);
    if (focusResume) this._resumeButton.focus();
  }
  /** The stop control ends the session and disables autostart until the card is attached again. */
  _halt() {
    const focused = this.shadowRoot!.activeElement;
    this._stop();
    this._autostartBlocked = true; this._autostartPending = false; this._paused = false;
    this._status(this._text().stopped);
    this._controls();
    // The paused bar sits below the snapshot. Returning focus to the snapshot must not scroll the page up to it.
    if (focused && this._pausedBar.contains(focused)) this._preview.focus({ preventScroll: true });
  }
  /**
   * #431: Close in standard layout, or Hang up in answer layout (also prevents autostart on wake until the view opens again).
   * Escape and a tap outside the popup hang up as well. After Hang up, Home Assistant runs the card's `hangup_action` the
   * way it runs a tap action, for example a navigation.
   */
  _hangUp() {
    this._stop();
    const answer = this._answerLayout(), config = this._config;
    if (answer && this._inline && config?.live_autostart) {
      this._autostartBlocked = true; this._autostartPending = false; this._paused = false;
    }
    const action = answer ? config?.hangup_action : undefined;
    if (config && action && action.action !== "none") {
      this.dispatchEvent(new CustomEvent("hass-action", { bubbles: true, composed: true, detail: { config: { entity: config.entity, tap_action: action }, action: "tap" } }));
    }
  }
  _stop(reason?: "ended" | "error" | "station_limit") {
    this._liveDiagnostics.update(reason !== undefined);
    this._generation++; this._open = false;
    if (this._startup !== undefined) { clearTimeout(this._startup); this._startup = undefined; }
    this._closeRTC();
    const subscription = this._liveSubscription;
    this._liveSubscription = undefined;
    if (subscription) {
      // A refused subscription owns no lease. An unsubscribe failure must reach an open settings dialog.
      const release = subscription.then(unsubscribe => unsubscribe(), () => {});
      this._liveReleases.add(release);
      const settled = () => this._liveReleases.delete(release);
      void release.then(settled, settled);
    }
    if (this._dialog.open) this._dialog.close();
    this._controls();
    if (this._inline) {
      const focused = this.shadowRoot!.activeElement !== null && this._stage.contains(this.shadowRoot!.activeElement);
      this._stage.hidden = true; this._preview.hidden = false;
      this._applySnapshot();
      // A session can end while the card is out of view, at the cap for example. Returning focus must not scroll the page to it.
      if (focused) this._preview.focus({ preventScroll: true });
    }
    this._live.removeAttribute("src");
    if (this._frameUrl) URL.revokeObjectURL(this._frameUrl);
    this._frameUrl = null;
    this._loading(false);
    this._clearNotice();
    if (reason) this._status(this._text()[reason]);
  }
}

class EufyViewerCardEditor extends HTMLElement {
  private _config?: CardConfig;
  private _hass?: HA;
  private _picker?: EntityPicker;
  private _form?: CardForm;
  private _renderedSchemaKey = "";
  private _renderedConfig?: CardConfig;
  setConfig(config: CardConfig) { this._config = config; this._render(); }
  set hass(hass: HA) { this._hass = hass; this._render(); }
  _text() { return TEXT[this._hass?.language?.startsWith("nl") ? "nl" : "en"]; }
  _emit(config: CardConfig) {
    this._config = config;
    this._render();
    this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
  }
  _render() {
    if (!this._hass || !this._config) return;
    if (!this._picker || !this._form) {
      this._picker = document.createElement("ha-entity-picker") as EntityPicker;
      this._picker.label = "Camera";
      this._picker.includeDomains = ["camera"];
      this._picker.entityFilter = entity => Boolean(entity.attributes.viewer_card);
      this._picker.addEventListener("value-changed", event => {
        const value = (event as CustomEvent<{ value: string }>).detail.value;
        if (!this._config || value === this._config.entity) return;
        this._emit({ ...this._config, entity: value });
      });
      this._form = document.createElement("ha-form") as CardForm;
      this._form.computeLabel = schema => schema.name === "live_autostart" ? this._text().liveAutostart : schema.name === "layout" ? this._text().layoutLabel : schema.name === "lens" ? this._text().lensLabel : schema.name === "hangup_action" ? this._text().hangupAction : this._text().liveMode;
      this._form.computeHelper = schema => schema.name === "live_autostart" ? this._text().liveAutostartHelper : schema.name === "hangup_action" ? this._text().hangupActionHelper : undefined;
      this._form.addEventListener("value-changed", event => {
        const value = (event as CustomEvent<{ value?: { live_mode?: string; live_autostart?: boolean; layout?: string; lens?: string; hangup_action?: CardAction } }>).detail.value ?? {};
        if (!this._config) return;
        // Defaults are stored as absent keys, so a saved card config stays minimal. Autostart is only valid inline,
        // and the action after Hang up only in answer layout (#431). No action is the default.
        const { live_mode, live_autostart, layout, lens, hangup_action, ...rest } = this._config;
        const inline = "live_mode" in value ? value.live_mode === "inline" : live_mode === "inline";
        const autostart = inline && ("live_autostart" in value ? value.live_autostart === true : live_autostart === true);
        const answer = "layout" in value ? value.layout === "answer" : layout === "answer";
        const pickedLens = "lens" in value ? value.lens : lens;
        const oneLens = pickedLens === "top" || pickedLens === "bottom" ? pickedLens : undefined;
        const action = "hangup_action" in value ? value.hangup_action : hangup_action;
        const hangup = answer && action && typeof action.action === "string" && action.action !== "none" ? action : undefined;
        const next: CardConfig = { ...rest, ...(inline ? { live_mode: "inline" as const } : {}), ...(autostart ? { live_autostart: true } : {}), ...(answer ? { layout: "answer" as const } : {}), ...(oneLens ? { lens: oneLens } : {}), ...(hangup ? { hangup_action: hangup } : {}) };
        if (next.live_mode !== live_mode || next.live_autostart !== live_autostart || next.layout !== layout || next.lens !== lens || next.hangup_action !== hangup_action) this._emit(next);
      });
      this.append(this._picker, this._form);
    }
    this._picker.hass = this._hass;
    this._form.hass = this._hass;
    const inline = this._config.live_mode === "inline";
    const answer = this._config.layout === "answer";
    const lang = this._hass.language?.startsWith("nl") ? "nl" : "en";
    const schemaKey = `${inline}|${answer}|${lang}`;
    if (schemaKey !== this._renderedSchemaKey) {
      this._renderedSchemaKey = schemaKey;
      const text = TEXT[lang];
      this._form.schema = [
        { name: "live_mode", selector: { select: { mode: "dropdown", options: [{ value: "dialog", label: text.liveModeDialog }, { value: "inline", label: text.liveModeInline }] } } },
        ...(inline ? [{ name: "live_autostart", selector: { boolean: {} } }] : []),
        { name: "layout", selector: { select: { mode: "dropdown", options: [{ value: "default", label: text.layoutDefault }, { value: "answer", label: text.layoutAnswer }] } } },
        ...(answer ? [{ name: "hangup_action", selector: { ui_action: { actions: ["navigate", "url", "perform-action", "none"], default_action: "none" } } }] : []),
        { name: "lens", selector: { select: { mode: "dropdown", options: [{ value: "full", label: text.lensFull }, { value: "top", label: text.lensTop }, { value: "bottom", label: text.lensBottom }] } } },
      ];
    }
    if (this._config !== this._renderedConfig) {
      this._renderedConfig = this._config;
      this._picker.value = this._config.entity;
      this._form.data = {
        live_mode: inline ? "inline" : "dialog",
        ...(inline ? { live_autostart: this._config.live_autostart === true } : {}),
        layout: answer ? "answer" : "default",
        ...(answer && this._config.hangup_action ? { hangup_action: this._config.hangup_action } : {}),
        lens: this._config.lens === "top" || this._config.lens === "bottom" ? this._config.lens : "full",
      };
    }
  }
}
if (!customElements.get("eufy-viewer-card")) customElements.define("eufy-viewer-card", EufyViewerCard);
if (!customElements.get("eufy-viewer-card-editor")) customElements.define("eufy-viewer-card-editor", EufyViewerCardEditor);
window.customCards = window.customCards || [];
if (!window.customCards.some(card => card.type === "eufy-viewer-card")) window.customCards.push({ type: "eufy-viewer-card", name: "Eufy Security Viewer", description: "Snapshot first. Tap to watch. Close to stop.", preview: true });
