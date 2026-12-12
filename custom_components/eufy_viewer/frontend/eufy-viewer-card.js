const EUFY_VIEWER_CARD_VERSION = "0.8.68-beta.4";
"use strict";
const recordingModeKey = 'eufy-viewer.recording-mode';
let recordingMemoryMode = 'auto';
let recordingStorageWritable = true;
function recordingMode() {
    if (!recordingStorageWritable)
        return recordingMemoryMode;
    try {
        const stored = localStorage.getItem(recordingModeKey);
        if (stored === 'auto' || stored === 'native' || stored === 'h264')
            recordingMemoryMode = stored;
    }
    catch { /* Storage is optional. */ }
    return recordingMemoryMode;
}
function recordingMedia(value) {
    if (!value || typeof value !== 'object')
        return;
    const m = value;
    if (!['h264', 'hevc'].includes(m.source) || !['h264', 'hevc'].includes(m.output) || typeof m.fallback !== 'boolean')
        return;
    if (m.processing === 'remux' ? m.source !== m.output || m.fallback
        : !['software', 'nvidia'].includes(m.processing) || m.source !== 'hevc' || m.output !== 'h264' || (m.processing === 'nvidia' && m.fallback))
        return;
    return { source: m.source, output: m.output, processing: m.processing, fallback: m.fallback };
}
const RECORDING_TEXT = {
    en: { mode: 'Playback format', unknown: 'Processing unknown', remux: 'Native remux', software: 'Software transcode', nvidia: 'NVIDIA transcode', fallback: 'Software transcode after NVIDIA failure', codec: 'This browser cannot play the original codec. Select H.264.', prepared: 'How this recording was prepared' },
    nl: { mode: 'Afspeelformaat', unknown: 'Verwerking onbekend', remux: 'Native remux', software: 'Softwareconversie', nvidia: 'NVIDIA-conversie', fallback: 'Softwareconversie na NVIDIA-fout', codec: 'Deze browser kan de oorspronkelijke codec niet afspelen. Kies H.264.', prepared: 'Zo is deze opname voorbereid' },
};
/** Shared, local-only preference and request-specific media status for both cards. */
class EufyRecordingControls {
    language;
    select = document.createElement('select');
    status = document.createElement('span');
    label = document.createElement('span');
    media;
    prepared = false;
    refresh = () => this.update();
    constructor(host, language, changed) {
        this.language = language;
        const root = document.createElement('div'), label = document.createElement('label');
        root.className = 'recording-controls';
        root.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:12px 16px;font-size:13px';
        label.style.cssText = 'display:flex;align-items:center;gap:8px';
        this.select.className = 'recording-mode';
        this.select.style.cssText = 'font:inherit;color:inherit;min-height:42px;padding:8px;background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#ccc);border-radius:8px';
        for (const [value, text] of [['auto', 'Auto'], ['native', 'Native'], ['h264', 'H.264']]) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = text;
            this.select.append(option);
        }
        this.status.className = 'recording-media';
        this.status.setAttribute('role', 'status');
        this.status.setAttribute('aria-live', 'polite');
        label.append(this.label, this.select);
        root.append(label, this.status);
        host.insertBefore(root, host.querySelector('video'));
        this.select.onchange = () => {
            recordingMemoryMode = this.select.value;
            try {
                localStorage.setItem(recordingModeKey, recordingMemoryMode);
            }
            catch {
                recordingStorageWritable = false;
            }
            window.dispatchEvent(new Event('eufy-recording-mode'));
            changed();
        };
        this.update();
    }
    connect() { window.addEventListener('eufy-recording-mode', this.refresh); window.addEventListener('storage', this.refresh); this.update(); }
    disconnect() { window.removeEventListener('eufy-recording-mode', this.refresh); window.removeEventListener('storage', this.refresh); }
    update(media, prepared) {
        if (prepared !== undefined) {
            this.media = media;
            this.prepared = prepared;
        }
        const text = RECORDING_TEXT[this.language()?.startsWith('nl') ? 'nl' : 'en'];
        this.select.value = recordingMode();
        this.label.textContent = text.mode;
        this.status.title = text.prepared;
        this.status.textContent = !this.prepared ? '' : !this.media ? text.unknown : this.media.fallback ? text.fallback : text[this.media.processing];
    }
    codecError() { return RECORDING_TEXT[this.language()?.startsWith('nl') ? 'nl' : 'en'].codec; }
}
function recordingDownload(path, value, seconds, received) {
    const download = path + '/download';
    if (typeof value !== 'string' || !value.startsWith(download + '?authSig=') || typeof seconds !== 'number' || !(seconds > 5))
        return;
    const url = new URL(value, location.origin);
    if (url.origin !== location.origin || url.pathname !== download || url.hash || [...url.searchParams.keys()].some(key => key !== 'authSig'))
        return;
    return { url: value, expires: received + (seconds - 5) * 1000 };
}
/** Native players need an HTTP source on macOS; blobs can stall indefinitely. */
class EufyRecordingPlayback {
    release;
    cancel;
    cleanup = Promise.resolve();
    saved;
    /** #432: the video this player muted itself, because the browser refused to start it with sound, as after a phone alert. */
    mutedVideo;
    media;
    releaseMedia() { const release = this.release; this.release = this.saved = undefined; this.cleanup = this.cleanup.then(() => release?.()); return this.cleanup; }
    /** Whether a recording is being prepared or plays. A clear ends it before it turns the sound on again (#432). */
    get current() { return Boolean(this.cancel); }
    /** Whether the recording plays without sound because this player muted it. A mute from the video's own controls does not count. */
    get autoMuted() { return Boolean(this.mutedVideo?.muted); }
    /** Turns the sound on again in a video this player muted. Inside a tap the browser then keeps playing it with sound. */
    unmute() { const video = this.mutedVideo; this.mutedVideo = undefined; if (!video)
        return; video.removeEventListener('volumechange', this.followMute); video.muted = false; }
    /** Sound turned on with the video's own controls ends the player's mute, so a later mute there is the user's. */
    followMute = () => { const video = this.mutedVideo; if (video && !video.muted) {
        video.removeEventListener('volumechange', this.followMute);
        this.mutedVideo = undefined;
    } };
    /** Whether the prepared recording has a download link, also an expired one. */
    get downloadable() { return Boolean(this.saved); }
    /** #387: saves the file the player plays, without a new HomeBase transfer. False when its link expired, then nothing is requested. */
    download() {
        const saved = this.saved;
        if (!saved || Date.now() >= saved.expires)
            return false;
        // The integration names the file. The link follows Home Assistant's own file downloads, so a client that opens it instead keeps the dashboard.
        const link = document.createElement('a');
        link.href = saved.url;
        link.download = '';
        link.target = '_blank';
        link.rel = 'noopener';
        link.hidden = true;
        document.body.append(link);
        link.click();
        link.remove();
        return true;
    }
    /** Each recording starts with sound again, so a tap on another recording tries sound first (#432). */
    clear() { this.media = undefined; this.cancel?.(); this.cancel = undefined; this.unmute(); return this.releaseMedia(); }
    async play(ha, entity, id, video, externalSignal, changed = () => { }, restore, start = '') {
        await this.clear();
        externalSignal.throwIfAborted();
        const controller = new AbortController(), signal = controller.signal;
        const mode = recordingMode();
        const hevcSupported = Boolean(video.canPlayType('video/mp4; codecs="hvc1.1.6.L153.B0"'));
        let native = mode === 'auto' && hevcSupported;
        let recovering = false;
        const detach = () => video.removeEventListener('error', failed);
        const cancel = () => { controller.abort(); detach(); externalSignal.removeEventListener('abort', cancel); };
        this.cancel = cancel;
        externalSignal.addEventListener('abort', cancel, { once: true });
        const recover = async (error, preservePosition = false) => {
            if (!native || signal.aborted || !(error instanceof RecordingCodecError))
                throw error;
            native = false; // One fallback for the whole clip, including errors after the first frame.
            const position = video.currentTime, paused = preservePosition && video.paused;
            video.pause();
            video.removeAttribute('src');
            video.load();
            await this.releaseMedia();
            signal.throwIfAborted();
            const url = await this.prepare(ha, entity, id, signal, 'h264', false, start);
            await this.load(video, url, signal, !paused);
            signal.throwIfAborted();
            if (Number.isFinite(position) && position > 0)
                video.currentTime = position;
        };
        const failed = () => {
            if (signal.aborted || recovering)
                return;
            recovering = true;
            detach();
            const error = video.error?.code === 3 || video.error?.code === 4
                ? new RecordingCodecError('Recording codec unsupported') : new Error('Recording playback failed');
            if (native && error instanceof RecordingCodecError)
                changed('preparing');
            void recover(error, true).then(() => {
                if (!signal.aborted) {
                    recovering = false;
                    video.addEventListener('error', failed);
                    changed('playing');
                }
            }).catch(async (error) => {
                if (signal.aborted)
                    return;
                await this.clear();
                if (!externalSignal.aborted)
                    changed('failed', error);
            });
        };
        try {
            const url = await this.prepare(ha, entity, id, signal, mode, hevcSupported, start);
            if (this.media?.output === 'h264')
                native = false;
            try {
                await this.load(video, url, signal, !restore?.paused);
            }
            catch (error) {
                await recover(error);
            }
            // Fragmented MP4 duration can still describe only its first fragment here.
            // The saved position belongs to this same clip, so do not clamp to it.
            if (restore) {
                if (Number.isFinite(restore.time) && restore.time > 0)
                    video.currentTime = restore.time;
                if (restore.paused)
                    video.pause();
            }
            signal.throwIfAborted();
            video.addEventListener('error', failed);
        }
        catch (error) {
            if (!signal.aborted)
                await this.clear();
            throw error;
        }
    }
    /** The HomeBase start time names a download (#387). */
    async prepare(ha, entity, id, signal, format = 'h264', hevcSupported = false, start = '') {
        this.media = undefined;
        const query = format === 'auto' ? `?format=auto&hevc_supported=${hevcSupported}` : format === 'native' ? '?format=native' : '';
        const response = await ha.fetchWithAuth(`/api/eufy_viewer/recordings/${entity}/${id}/playback${query}${query ? "&" : "?"}card_version=${encodeURIComponent(EUFY_VIEWER_CARD_VERSION)}${start ? `&start=${encodeURIComponent(start)}` : ''}`, { method: 'POST', signal });
        const received = Date.now();
        const data = await response.json();
        if (!response.ok)
            throw new Error(data.error);
        if (typeof data.path !== 'string' || !/^\/api\/eufy_viewer\/playback\/[a-f0-9]{32}$/.test(data.path)
            || typeof data.url !== 'string' || !data.url.startsWith(data.path + '?authSig='))
            throw new Error('Invalid playback');
        const url = new URL(data.url, location.origin);
        if (url.origin !== location.origin || url.pathname !== data.path || url.hash
            || [...url.searchParams.keys()].some(key => key !== 'authSig'))
            throw new Error('Invalid playback');
        const release = async () => { await ha.fetchWithAuth(data.path, { method: 'DELETE', keepalive: true, signal: AbortSignal.timeout(5000) }).catch(() => { }); };
        if (signal.aborted) {
            await release();
            signal.throwIfAborted();
        }
        await this.releaseMedia();
        if (signal.aborted) {
            await release();
            signal.throwIfAborted();
        }
        this.release = release;
        this.media = recordingMedia(data.media);
        // An invalid or missing download link leaves playback as it is, without Download.
        this.saved = recordingDownload(data.path, data.download_url, data.expires_in, received);
        return data.url;
    }
    async load(video, url, signal, autoplay = true) {
        signal.throwIfAborted();
        await new Promise((resolve, reject) => {
            const finish = (error) => {
                clearTimeout(timer);
                video.removeEventListener('loadeddata', loaded);
                video.removeEventListener('error', failed);
                signal.removeEventListener('abort', aborted);
                if (error)
                    reject(error);
                else
                    resolve();
            };
            const loaded = () => finish();
            const failed = () => finish(video.error?.code === 3 || video.error?.code === 4
                ? new RecordingCodecError('Recording codec unsupported') : new Error('Recording playback failed'));
            const aborted = () => finish(new DOMException('Aborted', 'AbortError'));
            const timer = setTimeout(failed, 20000);
            video.addEventListener('loadeddata', loaded, { once: true });
            video.addEventListener('error', failed, { once: true });
            signal.addEventListener('abort', aborted, { once: true });
            video.autoplay = autoplay;
            video.src = url;
            video.hidden = false;
            if (!autoplay) {
                video.load();
                return;
            }
            const start = () => void video.play().catch(error => {
                if (error.name !== 'NotAllowedError') {
                    finish(error.name === 'NotSupportedError'
                        ? new RecordingCodecError('Recording codec unsupported') : error);
                    return;
                }
                if (signal.aborted || video.getAttribute('src') !== url)
                    return;
                // #432: a browser that refuses sound without a tap, as after a phone alert, may start the recording muted. A refusal of that too unmutes it again, so a tap on the video's own play button plays with sound.
                if (!video.muted) {
                    video.muted = true;
                    this.mutedVideo = video;
                    video.addEventListener('volumechange', this.followMute);
                    start();
                }
                else
                    this.unmute();
            });
            start();
        });
    }
}
class RecordingCodecError extends Error {
}
/** Use HA's existing admin-only diagnostics download. Never starts camera work. */
class EufyDiagnosticControl {
    context;
    button = document.createElement('button');
    status = document.createElement('span');
    busy = false;
    constructor(host, context) {
        this.context = context;
        this.button.type = 'button';
        this.button.className = 'close diagnostic-download';
        this.status.setAttribute('role', 'status');
        this.status.className = 'diagnostic-status';
        const root = document.createElement('div');
        root.className = 'diagnostic-controls';
        root.style.cssText = 'padding:0 16px 12px';
        root.append(this.button, this.status);
        host.append(root);
        this.button.onclick = () => { void this.download(); };
        this.update(false);
    }
    update(show = true) {
        const { ha } = this.context();
        this.button.hidden = !show || ha?.user?.is_admin !== true;
        this.button.textContent = ha?.language?.startsWith('nl') ? 'Diagnose downloaden' : 'Download diagnostics';
        this.button.title = ha?.language?.startsWith('nl') ? 'Download vóór het herstarten. Recente pogingen blijven vijftien minuten bewaard.' : 'Download before restarting. Recent attempts are retained for fifteen minutes.';
        if (!show)
            this.status.textContent = '';
    }
    async download() {
        const { ha, entity } = this.context();
        if (this.busy || !ha || ha.user?.is_admin !== true || !entity)
            return;
        this.busy = true;
        this.button.disabled = true;
        this.status.textContent = '';
        const abort = new AbortController();
        let timer;
        try {
            const timeout = new Promise((_, reject) => { timer = window.setTimeout(() => { abort.abort(); reject(new Error('timeout')); }, 15000); });
            await Promise.race([timeout, (async () => {
                    const raw = await ha.callWS({ type: 'config/entity_registry/get', entity_id: entity });
                    if (abort.signal.aborted)
                        return;
                    const entry = raw?.config_entry_id;
                    if (typeof entry !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(entry))
                        throw new Error('entry');
                    const response = await ha.fetchWithAuth(`/api/diagnostics/config_entry/${entry}`, { signal: abort.signal });
                    if (!response.ok || !response.body)
                        throw new Error('download');
                    const reader = response.body.getReader();
                    const chunks = [];
                    let size = 0;
                    try {
                        for (;;) {
                            const { done, value } = await reader.read();
                            if (done)
                                break;
                            size += value.byteLength;
                            if (size > 2 * 1024 * 1024 || abort.signal.aborted)
                                throw new Error('limit');
                            chunks.push(new Uint8Array(value));
                        }
                    }
                    finally {
                        await reader.cancel().catch(() => { });
                        reader.releaseLock();
                    }
                    if (abort.signal.aborted)
                        return;
                    const url = URL.createObjectURL(new Blob(chunks, { type: 'application/json' }));
                    const link = document.createElement('a');
                    link.href = url;
                    link.download = 'eufy-diagnostics.json';
                    link.click();
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                })()]);
        }
        catch {
            // A control hidden meanwhile, for example because the list loads again, shows no stale message.
            if (!this.button.hidden)
                this.status.textContent = ha.language?.startsWith('nl') ? ' Download mislukt. Probeer via Instellingen → Apparaten en diensten → Eufy Security Viewer.' : ' Download failed. Use Settings → Devices & services → Eufy Security Viewer.';
        }
        finally {
            abort.abort();
            clearTimeout(timer);
            this.busy = false;
            this.button.disabled = false;
        }
    }
}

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
/** Eufy Viewer: snapshots at rest, a single explicit user gesture per live session. */
const TEXT = {
    en: { battery: "Battery", videoOnly: "Live video without sound", switching: "Switching to live video without sound…", live: "Watch live", close: "Close live view", hangUp: "Hang up", connecting: "Connecting…", ended: "Live view ended. Tap again to watch.", station_limit: "Another camera on this HomeBase is live. Close that live view first, then tap again.", unavailable: "Camera unavailable", noSnapshot: "No snapshot received yet", title: "Camera", error: "Live view failed. Tap again to retry.", sound: "Enable sound", mute: "Mute sound", recordings: "Recordings", closeRecordings: "Close recordings", liveMode: "Live view", liveModeDialog: "Popup dialog (default)", liveModeInline: "Inside the card, for several live cameras", layoutLabel: "Layout", layoutDefault: "Standard (default)", layoutAnswer: "Answer doorbell (Talk and Hang up)", lensLabel: "Camera view", lensFull: "Full image (default)", lensTop: "Top lens only (dual-camera doorbell)", hangupAction: "Action after Hang up", hangupActionHelper: "For example, go back to the door view.", pause: "Pause", resume: "Resume", stopLive: "Stop", paused: "Paused. Tap Resume to watch.", stopped: "Stopped until you open this view again. Tap to watch.", liveAutostart: "Start live automatically", liveAutostartHelper: "Inline only. Starts the live view without a tap when the view opens, up to the HomeBase limit. Each card can be paused, resumed and stopped.", ptz: "Pan and tilt", pan_left: "Pan left", tilt_up: "Tilt up", tilt_down: "Tilt down", pan_right: "Pan right", home: "Home (preset 1)", presets: "Presets", ptzFailed: "The camera did not turn. Try again.", talk: "Talk", stopTalk: "Stop talking", talkInsecure: "Talking needs the microphone, which browsers and the Home Assistant app allow only over HTTPS.", talkDenied: "The microphone is not available or access was refused.", talkFailed: "Talking failed. Try again.", talkBusy: "The camera is busy. Try again shortly.", talkLimit: "Talking stopped after 60 seconds.", talkIdle: "Talking stopped because no audio arrived for 3 seconds.", talkStarting: "Starting to talk…", talkRefused: "The camera refused talking." },
    nl: { battery: "Batterij", videoOnly: "Livebeeld zonder geluid", switching: "Omschakelen naar livebeeld zonder geluid…", live: "Live bekijken", close: "Livebeeld sluiten", hangUp: "Ophangen", connecting: "Verbinden…", ended: "Livebeeld gestopt. Tik opnieuw om te kijken.", station_limit: "Een andere camera op deze HomeBase is live. Sluit eerst dat livebeeld en tik dan opnieuw.", unavailable: "Camera niet beschikbaar", noSnapshot: "Nog geen snapshot ontvangen", title: "Camera", error: "Livebeeld mislukt. Tik opnieuw om te proberen.", sound: "Geluid aan", mute: "Geluid uit", recordings: "Opnames", closeRecordings: "Opnames sluiten", liveMode: "Livebeeld", liveModeDialog: "Pop-updialoog (standaard)", liveModeInline: "In de kaart, voor meerdere livecamera's", layoutLabel: "Indeling", layoutDefault: "Standaard", layoutAnswer: "Deurbel beantwoorden (Praten en Ophangen)", lensLabel: "Camerabeeld", lensFull: "Volledig beeld (standaard)", lensTop: "Alleen bovenste lens (deurbel met twee camera's)", hangupAction: "Actie na Ophangen", hangupActionHelper: "Bijvoorbeeld terug naar de weergave van de deur.", pause: "Pauze", resume: "Hervatten", stopLive: "Stop", paused: "Gepauzeerd. Tik op Hervatten om te kijken.", stopped: "Gestopt tot je deze weergave opnieuw opent. Tik om te kijken.", liveAutostart: "Automatisch live starten", liveAutostartHelper: "Alleen in de kaart. Start het livebeeld zonder tik zodra de weergave opent, tot de HomeBase-limiet. Elke kaart kan pauzeren, hervatten en stoppen.", ptz: "Draaien en kantelen", pan_left: "Draai links", tilt_up: "Kantel omhoog", tilt_down: "Kantel omlaag", pan_right: "Draai rechts", home: "Thuis (voorinstelling 1)", presets: "Voorinstellingen", ptzFailed: "De camera draaide niet. Probeer het opnieuw.", talk: "Praten", stopTalk: "Stop met praten", talkInsecure: "Praten heeft de microfoon nodig, en die staan browsers en de Home Assistant-app alleen toe via HTTPS.", talkDenied: "De microfoon is niet beschikbaar of de toegang is geweigerd.", talkFailed: "Praten is mislukt. Probeer het opnieuw.", talkBusy: "De camera is bezig. Probeer het zo opnieuw.", talkLimit: "Praten is na 60 seconden gestopt.", talkIdle: "Praten is gestopt omdat er 3 seconden geen geluid binnenkwam.", talkStarting: "Praten starten…", talkRefused: "De camera weigerde het praten." },
};
export class EufyViewerCard extends HTMLElement {
    _config;
    _hass;
    _generation;
    _visible;
    _open;
    _unsubscribe;
    _frameUrl;
    _snapshotKey;
    _unavailable = false;
    _startup;
    _jpegFallback = false;
    _fallbackPending = false;
    _fallbackSupported = false;
    _rtcSubscription;
    _observer;
    /** Closes Recordings when the card is no longer rendered, for example in a hidden view. An open modal there would block the page without showing. */
    _rendered;
    _preview;
    _snapshot;
    _live;
    _video;
    /** Covers the dark video area while a start or a switch to the JPEG fallback waits for its first frame. */
    _loader;
    _sound;
    _recordDialog;
    /** #371: while Recordings is open, an Events card for this camera. Each opening makes a new one, so it starts at today and closing ends all its work. */
    _events;
    _liveDiagnostics;
    _rtc;
    _rtcCandidates = [];
    _iceEvidence = new WeakMap();
    _audioRtc;
    _audioCandidates = [];
    _audioTimeout;
    _audioAttempted = false;
    /** Late audio peer state for playback reports. The bridge announces audio once per session. */
    _audioState = "none";
    _tick;
    _videoCallback;
    _diagnosticTimer;
    _audioDiagnosticTimer;
    _soundDiagnosticTimer;
    _playback;
    _dialog;
    /** The live view elements. Inline mode moves them from the modal dialog into the card. */
    _stage;
    _stopButton;
    _pauseButton;
    _haltButton;
    _resumeButton;
    _pausedBar;
    /** Autostart: an attach (the view opens) or page visibility trigger that has not started a session yet. One trigger starts at most one session, once the card is in view. */
    _autostartPending = false;
    /** The stop control disables autostart until the card is attached again. */
    _autostartBlocked = false;
    _paused = false;
    _inline = false;
    /** #430: the pan and tilt arrows below the live video, and whether a step is waiting for its result. */
    _ptz;
    _ptzPending = false;
    /** A passing message of a step or a talk, cleared by the next step or talk and by the end of live view (#430, #434). */
    _notice = "";
    /** The message the loader showed when it appeared, which a passing message may have covered since. */
    _loaderMessage = "";
    /** #434: the Talk button and the running Talk press, if any. */
    _talkButton;
    _talk;
    _visibility;
    _pagehide;
    _disconnected;
    static getConfigElement() { return document.createElement("eufy-viewer-card-editor"); }
    static getStubConfig(hass) {
        return { entity: Object.keys(hass.states).find(id => id.startsWith("camera.") && hass.states[id].attributes.viewer_card) ?? "" };
    }
    constructor() {
        super();
        this.attachShadow({ mode: "open" });
        this._generation = 0;
        this._visible = true;
        this._open = false;
        this._unsubscribe = null;
        this._frameUrl = null;
        this._snapshotKey = null;
        this._visibility = () => { if (document.visibilityState !== "visible") {
            this._stop();
            this._closeRecordings();
        }
        else {
            this._autostartPending = true;
            this._autostart();
        } };
        this._pagehide = () => { this._stop(); this._closeRecordings(); };
        this._disconnected = () => { this._stop("ended"); this._closeRecordings(); };
        // Static markup only. Entity names and all remote strings use textContent.
        // At every card width the inline live controls sit in a compact toolbar below the video and the paused bar sits
        // below the snapshot, so no control covers the camera image or its own timestamp. The popup keeps its bar above.
        this.shadowRoot.innerHTML = `
      <style>
        :host{display:block;min-width:0}*{box-sizing:border-box}ha-card{display:block;position:relative;overflow:hidden;border-radius:16px}button{font:inherit;cursor:pointer}
        .preview{display:block;width:100%;border:0;padding:0;position:relative;color:var(--primary-text-color);background:var(--card-background-color,#18212b)}
        .preview:focus-visible,.close:focus-visible{outline:3px solid var(--primary-color,#03a9f4);outline-offset:-3px}
        .capability{padding:10px 16px;color:var(--secondary-text-color);font-size:12px;line-height:1.5}.capability:empty{display:none}
        .snapshot,.live{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;background:#10161e}
        .lens-top .snapshot,.lens-top .live,.lens-top .empty{aspect-ratio:4/3}.lens-top .snapshot,.lens-top .live{object-fit:cover;object-position:top}
        .stage.answer.inline .bar{gap:8px}.stage.answer.inline .close{flex:1 1 0;padding:12px 14px;font-weight:500}
        .stage.answer .talk[aria-pressed=true]{background:var(--primary-color,#03a9f4);color:var(--text-primary-color,#fff);font-weight:600}.stage.answer .talk[aria-pressed=true]:focus-visible{outline-color:var(--text-primary-color,#fff)}@media (forced-colors:active){.stage.answer .talk[aria-pressed=true]{forced-color-adjust:none;background:Highlight;color:HighlightText}.stage.answer .talk[aria-pressed=true]:focus-visible{outline-color:HighlightText}}
        .snapshot[hidden],.empty[hidden],.live[hidden],.sound[hidden],.talk[hidden],.pause[hidden],.halt[hidden],.record-open[hidden]{display:none}.empty{display:grid;place-items:center;aspect-ratio:16/9;padding:24px;color:var(--secondary-text-color);font-size:13px;background:var(--secondary-background-color,#18212b)}
        .play{position:absolute;right:16px;bottom:16px;display:grid;place-items:center;width:44px;height:44px;border-radius:50%;background:#0008;font-size:20px;color:white;pointer-events:none}.preview:disabled{cursor:default}.preview:disabled .play{display:none}
        .preview[hidden],.stage[hidden],.paused[hidden]{display:none}.stage.inline{background:#10161e}.stage.inline:not([hidden]){display:flex;flex-direction:column}.stage.inline img.live:not([src]){visibility:hidden}.stage.inline .bar{order:1}
        .stage.inline .bar,.bar.paused{justify-content:flex-end;flex-wrap:wrap;gap:4px;padding:6px 8px;background:var(--ha-card-background,var(--card-background-color,#fff))}
        .stage.inline #live-title,.stage.inline .live-status{display:none}.stage.inline .close,.paused .close{flex:1 1 auto;padding:10px 4px;color:inherit;background:var(--secondary-background-color,#eee)}
        .meta{padding:16px}.head{display:flex;align-items:center;justify-content:space-between;gap:12px}.name{font-weight:600;font-size:16px;line-height:24px;min-width:0}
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
        <button class="preview" type="button"><img class="snapshot" alt="" hidden><span class="empty"></span><span class="play" aria-hidden="true">▶</span></button>
        <div class="bar paused" hidden><button class="close resume" type="button"></button><button class="close halt" type="button"></button></div>
        <div class="capability" role="note"></div><div class="meta"><div class="head"><div class="name"></div><span class="battery" role="img" hidden><svg viewBox="0 0 28 14" aria-hidden="true" focusable="false"><rect class="battery-body" x="1" y="1" width="23" height="12" rx="2.5"/><rect class="battery-cap" x="25" y="4.5" width="2.5" height="5" rx="1"/><rect class="battery-fill" x="3" y="3" width="0" height="8" rx="1"/></svg><span class="battery-level"></span></span></div><div class="status" role="status" aria-live="polite"></div><button class="close record-open" type="button"></button></div>
      </ha-card>
      <dialog aria-labelledby="live-title"><div class="stage"><div class="bar"><span id="live-title"></span><button class="close pause" type="button" hidden></button><button class="close halt" type="button" hidden></button><button class="close talk" type="button" hidden></button><button class="sound close" type="button" hidden></button><button class="close stop" type="button"></button></div><div class="live-status" role="status" aria-live="polite"></div><div class="frame"><img class="live" alt=""><video class="live video" playsinline autoplay muted hidden></video><div class="loader" aria-hidden="true" hidden><div class="loader-body"><span class="spinner"></span><span class="loader-text"></span></div></div></div><div class="ptz" role="group" hidden><button class="close step" type="button" data-step="pan_left">◀</button><button class="close step" type="button" data-step="tilt_up">▲</button><button class="close step" type="button" data-step="tilt_down">▼</button><button class="close step" type="button" data-step="pan_right">▶</button><button class="close step home" type="button" data-step="home"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg></button></div></div></dialog>
      <dialog class="record-dialog" aria-labelledby="record-title"><div class="bar"><span id="record-title"></span><button class="close record-close" type="button"></button></div></dialog>`;
        this._recordDialog = this.shadowRoot.querySelector(".record-dialog");
        this.shadowRoot.querySelector(".record-open").addEventListener("click", () => this._openRecordings());
        this.shadowRoot.querySelector(".record-close").addEventListener("click", () => this._closeRecordings());
        this._recordDialog.addEventListener("cancel", e => { e.preventDefault(); this._closeRecordings(); });
        this._recordDialog.addEventListener("close", () => this._closeRecordings());
        this._preview = this.shadowRoot.querySelector(".preview");
        this._snapshot = this.shadowRoot.querySelector(".snapshot");
        this._live = this.shadowRoot.querySelector(".live");
        this._video = this.shadowRoot.querySelector(".video");
        this._loader = this.shadowRoot.querySelector(".loader");
        this._sound = this.shadowRoot.querySelector(".sound");
        this._sound.addEventListener("click", () => {
            this._video.muted = !this._video.muted;
            this._scheduleSoundReport();
            this._controls();
            if (this._open)
                void this._video.play().catch(() => this._stop("error"));
        });
        this._dialog = this.shadowRoot.querySelector("dialog");
        this._stage = this.shadowRoot.querySelector(".stage");
        this._stopButton = this.shadowRoot.querySelector(".stop");
        this._pauseButton = this.shadowRoot.querySelector(".stage .pause");
        this._haltButton = this.shadowRoot.querySelector(".stage .halt");
        this._pausedBar = this.shadowRoot.querySelector(".paused");
        this._resumeButton = this.shadowRoot.querySelector(".resume");
        this._ptz = this.shadowRoot.querySelector(".ptz");
        this._talkButton = this.shadowRoot.querySelector(".talk");
        this._talkButton.addEventListener("click", () => { if (this._talk)
            this._stopTalk();
        else
            void this._startTalk(); });
        for (const step of this._ptz.querySelectorAll(".step"))
            step.addEventListener("click", () => { void this._step(step.dataset.step); });
        this._pauseButton.addEventListener("click", () => this._pause());
        this._resumeButton.addEventListener("click", () => { void this._start(true); });
        for (const halt of this.shadowRoot.querySelectorAll(".halt"))
            halt.addEventListener("click", () => this._halt());
        // Escape closes the modal dialog through its cancel event. An inline live view closes on Escape while it has focus.
        this._stage.addEventListener("keydown", event => { if (event.key === "Escape" && this._inline && this._open) {
            event.preventDefault();
            this._hangUp();
        } });
        this._liveDiagnostics = new EufyDiagnosticControl(this.shadowRoot.querySelector(".meta"), () => ({ ha: this._hass, entity: this._config?.entity }));
        this._preview.addEventListener("click", () => { void this._start(true); });
        this._stopButton.addEventListener("click", () => this._hangUp());
        // Escape or a tap outside closes the popup. In answer layout that hangs up (#431).
        this._dialog.addEventListener("cancel", event => { event.preventDefault(); this._hangUp(); });
        this._dialog.addEventListener("close", () => { if (this._open)
            this._stop(); });
        this._dialog.addEventListener("click", event => { if (event.target === this._dialog) {
            const r = this._dialog.getBoundingClientRect();
            if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)
                this._hangUp();
        } });
        this._snapshot.addEventListener("error", () => { this._snapshot.hidden = true; this.shadowRoot.querySelector(".empty").hidden = false; });
        this._snapshot.addEventListener("load", () => { this._snapshot.hidden = false; this.shadowRoot.querySelector(".empty").hidden = true; });
    }
    setConfig(config) {
        if (!config.entity?.startsWith("camera."))
            throw new Error("Select a Eufy Viewer camera entity");
        if (config.live_mode !== undefined && !["dialog", "inline"].includes(config.live_mode))
            throw new Error('live_mode must be "dialog" or "inline"');
        const inline = config.live_mode === "inline";
        if (config.live_autostart !== undefined && typeof config.live_autostart !== "boolean")
            throw new Error("live_autostart must be true or false");
        if (config.live_autostart && !inline)
            throw new Error('live_autostart requires live_mode "inline"');
        if (config.layout !== undefined && !["default", "answer"].includes(config.layout))
            throw new Error('layout must be "default" or "answer"');
        if (config.lens !== undefined && !["full", "top"].includes(config.lens))
            throw new Error('lens must be "full" or "top"');
        const hangup = config.hangup_action;
        if (hangup !== undefined && (typeof hangup !== "object" || hangup === null || Array.isArray(hangup) || typeof hangup.action !== "string"))
            throw new Error("hangup_action must be an action with an action key, such as action: navigate");
        if (hangup !== undefined && config.layout !== "answer")
            throw new Error('hangup_action requires layout "answer"');
        if (this._config?.entity !== config.entity) {
            this._stop();
            this._closeRecordings();
        }
        if ((this._config?.layout ?? "default") !== (config.layout ?? "default") && this._talk)
            this._stopTalk();
        if (inline !== this._inline) {
            // A mode change stops the current view first, then moves the live elements.
            this._stop();
            this._inline = inline;
            this._stage.classList.toggle("inline", inline);
            if (inline)
                this._preview.after(this._stage);
            else
                this._dialog.append(this._stage);
            this._stage.hidden = inline;
        }
        this._config = { ...config };
        // The intersection rule follows the configuration: a live card that may no longer stay out of view stops now.
        if (this._open && !this._visible && !this._keepsOutOfView())
            this._stop();
        this._render();
    }
    set hass(hass) {
        if (this._hass?.connection !== hass.connection) {
            this._stop();
            this._hass?.connection?.removeEventListener("disconnected", this._disconnected);
            if (this.isConnected)
                hass.connection?.addEventListener("disconnected", this._disconnected);
        }
        this._hass = hass;
        if (this._events)
            this._events.hass = hass;
        this._render();
    }
    getCardSize() { return 4; }
    getGridOptions() { return { columns: 12, rows: "auto", min_columns: 6 }; }
    connectedCallback() {
        document.addEventListener("visibilitychange", this._visibility);
        window.addEventListener("pagehide", this._pagehide);
        this._hass?.connection?.addEventListener("disconnected", this._disconnected);
        // Attaching the card again, for example when the view opens, clears a stop and a pause. The observer's first report arms autostart, which fires once the card is in view.
        this._autostartBlocked = false;
        this._paused = false;
        this._autostartPending = false;
        let first = true;
        this._observer = new IntersectionObserver(entries => {
            this._visible = entries[entries.length - 1]?.isIntersecting ?? false;
            if (first) {
                first = false;
                this._autostartPending = true;
            }
            // Scrolling out of view stops the live view unless autostart keeps it. Scrolling back into view is not a trigger of its own.
            // Recordings stays open, because the modal stays on screen while the page scrolls under it.
            if (this._visible)
                this._autostart();
            else if (!this._keepsOutOfView())
                this._stop();
        });
        this._observer.observe(this);
        this._rendered = new ResizeObserver(() => { if (!this.getClientRects().length)
            this._closeRecordings(); });
        this._rendered.observe(this);
        this._render();
    }
    disconnectedCallback() {
        this._stop();
        this._closeRecordings();
        this._observer?.disconnect();
        this._rendered?.disconnect();
        document.removeEventListener("visibilitychange", this._visibility);
        window.removeEventListener("pagehide", this._pagehide);
        this._hass?.connection?.removeEventListener("disconnected", this._disconnected);
    }
    _text() { return TEXT[this._hass?.language?.startsWith("nl") ? "nl" : "en"]; }
    _render() {
        if (!this._config || !this._hass)
            return;
        const state = this._hass.states[this._config.entity];
        const text = this._text();
        const available = state && !["unavailable", "unknown"].includes(state.state) && state.attributes.viewer_card;
        const capabilities = state?.attributes.capabilities;
        this._preview.disabled = !available || capabilities?.live?.available === false;
        const answer = this._answerLayout();
        const topLens = this._config.lens === "top";
        this.shadowRoot.querySelector("ha-card").classList.toggle("lens-top", topLens);
        this._stage.classList.toggle("lens-top", topLens);
        this._stage.classList.toggle("answer", answer);
        // A camera whose recordings the bridge reports unavailable, such as a standalone camera, gets no Recordings button.
        // An unavailable camera keeps a disabled button, and a bridge that reports no recordings capability keeps it as before.
        const recordOpen = this.shadowRoot.querySelector(".record-open");
        recordOpen.hidden = answer || capabilities?.recordings?.available === false;
        recordOpen.disabled = !available || recordOpen.hidden;
        for (const [selector, value] of [[".record-open", text.recordings], [".record-close", text.closeRecordings]])
            this.shadowRoot.querySelector(selector).textContent = value;
        this._preview.setAttribute("aria-label", text.live);
        this.shadowRoot.querySelector(".stop").textContent = answer ? text.hangUp : text.close;
        this._pauseButton.textContent = text.pause;
        this._resumeButton.textContent = text.resume;
        for (const halt of this.shadowRoot.querySelectorAll(".halt"))
            halt.textContent = text.stopLive;
        this._ptz.setAttribute("aria-label", text.ptz);
        for (const step of this._ptz.querySelectorAll(".step")) {
            const label = text[step.dataset.step];
            step.setAttribute("aria-label", label);
            step.title = label;
        }
        const title = this._config.name || state?.attributes.friendly_name || text.title;
        this.shadowRoot.querySelector(".name").textContent = title;
        this.shadowRoot.querySelector("#live-title").textContent = title;
        this.shadowRoot.querySelector("#record-title").textContent = `${title} · ${text.recordings}`;
        this._live.alt = title;
        this._battery(available ? state?.attributes.battery : undefined, text.battery);
        this.shadowRoot.querySelector(".empty").textContent = text.noSnapshot;
        // Recordings get no note: their button is hidden instead.
        const notes = Object.entries(capabilities ?? {}).filter(([feature]) => ["snapshot", "live"].includes(feature)).map(([feature, capability]) => {
            const label = feature === "live" ? text.live : "Snapshot";
            if (capability.available === false)
                return `${label}: ${this._capabilityReason(capability.reason)}`;
            return "";
        }).filter(Boolean);
        this.shadowRoot.querySelector(".capability").textContent = notes.join(". ");
        const received = capabilities?.snapshot?.available === false ? undefined : state?.attributes.snapshot_received_at;
        if (capabilities?.live?.available === false && this._open)
            this._stop();
        if (capabilities?.recordings?.available === false && this._recordDialog.open)
            this._closeRecordings();
        // A HA state update is not a reason to poll a snapshot URL.
        const url = state?.attributes.entity_picture;
        const key = `${url}|${received}`;
        if (key !== this._snapshotKey) {
            this._snapshotKey = key;
            if (url && received && url.startsWith("/api/camera_proxy/"))
                this._snapshot.src = `${url}${url.includes("?") ? "&" : "?"}v=${encodeURIComponent(received)}`;
            else {
                this._snapshot.removeAttribute("src");
                this._snapshot.hidden = true;
                this.shadowRoot.querySelector(".empty").hidden = false;
            }
        }
        if (!available) {
            this._closeRecordings();
            this._stop();
            this._status(text.unavailable);
        }
        else if (this._unavailable)
            this._status("");
        this._unavailable = !available;
        this._controls();
        this._autostart();
    }
    _permits(feature) { return this._hass?.states[this._config?.entity ?? ""]?.attributes.capabilities?.[feature]?.available !== false; }
    _capabilityReason(reason) {
        const nl = this._hass?.language?.startsWith("nl");
        if (reason === "standalone_transport_unverified")
            return nl ? "standalone cameraverbinding nog niet ondersteund" : "standalone camera transport is not implemented";
        if (reason === "camera_media_unverified")
            return nl ? "media onbewezen voor deze camera en HomeBase-firmware" : "media unverified for this camera and owner firmware";
        if (reason === "invalid_connection_credentials")
            return nl ? "bruikbare lokale verbindingsgegevens ontbreken" : "usable local connection credentials are missing";
        return nl ? "niet beschikbaar voor deze cameraverbinding" : "unavailable for this camera connection";
    }
    /** #371: Recordings shows the Events card for this camera, with its previews, detection types, date and player. It loads today's recordings when the dialog opens. */
    _openRecordings() {
        if (!this._hass || !this._config || this._recordDialog.open || !this._permits("recordings"))
            return;
        this._stop();
        const events = this._events = document.createElement("eufy-events-card");
        events.setAttribute("embedded", "");
        events.setConfig({ entities: [this._config.entity], auto_load: true });
        events.hass = this._hass;
        this._recordDialog.append(events);
        this._recordDialog.showModal();
    }
    /** Removing the Events card cancels its requests and releases its previews and recording. */
    _closeRecordings() { const events = this._events; this._events = undefined; events?.remove(); if (this._recordDialog?.open) {
        this._recordDialog.close();
        this._autostart();
    } }
    /** The battery level from the camera attributes: an icon whose fill width and colour follow the level, and the percentage as text. A camera without a valid value, or an unavailable camera, shows nothing. */
    _battery(level, label) {
        const battery = this.shadowRoot.querySelector(".battery");
        const valid = typeof level === "number" && Number.isFinite(level) && level >= 0 && level <= 100;
        battery.hidden = !valid;
        if (!valid)
            return;
        const percent = Math.round(level);
        battery.classList.remove("high", "medium", "low");
        battery.classList.add(percent >= 50 ? "high" : percent >= 20 ? "medium" : "low");
        battery.querySelector(".battery-fill").setAttribute("width", String(Math.round(19 * percent / 100)));
        battery.querySelector(".battery-level").textContent = `${percent}%`;
        battery.setAttribute("aria-label", `${label} ${percent}%`);
        battery.title = `${label} ${percent}%`;
    }
    _status(message) {
        this.shadowRoot.querySelector(".status").textContent = message;
        this.shadowRoot.querySelector(".live-status").textContent = message;
        this.shadowRoot.querySelector(".loader-text").textContent = message;
    }
    /** The indicator repeats the status over the video. The status lines stay the accessible announcement and keep their space, so only their text turns transparent while it shows. */
    _loading(on) {
        if (on)
            this._loaderMessage = this.shadowRoot.querySelector(".loader-text").textContent ?? "";
        const changed = this._loader.hidden === on;
        this._loader.hidden = !on;
        for (const status of this.shadowRoot.querySelectorAll(".status,.live-status"))
            status.classList.toggle("covered", on);
        // The arrows wait for the video: the HomeBase refuses a step while this camera's live view is still starting.
        // Every frame calls this, so the controls follow only a change.
        if (changed)
            this._controls();
    }
    /** An inline card with autostart keeps its session and its acknowledgement loop while it is scrolled out of view. Every other card stops on intersection loss. */
    _keepsOutOfView() { return this._inline && this._config?.live_autostart === true; }
    _watching(generation) { return this._open && generation === this._generation && this.isConnected && (this._visible || this._keepsOutOfView()) && document.visibilityState === "visible" && (this._inline ? !this._stage.hidden : this._dialog.open); }
    async _start(fromUser = false) {
        this._liveDiagnostics.update(false);
        if (this._open || this._preview.disabled || !this._hass || !this._config || !this._visible || document.visibilityState !== "visible")
            return;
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
        this._audioAttempted = false;
        this._audioState = "none";
        this._live.hidden = webrtc;
        this._video.hidden = !webrtc;
        this._sound.hidden = !webrtc;
        const startUnmuted = webrtc && this._answerLayout();
        this._video.muted = !startUnmuted;
        this._sound.textContent = startUnmuted ? this._text().mute : this._text().sound;
        this._open = true;
        this._autostartPending = false;
        this._paused = false;
        // The paused bar goes away in the same layout in which the toolbar appears, so the card keeps its height on Resume.
        this._controls();
        // Close sits below the video, often below the fold of a wide card. A tap or key scrolls it into view with the least
        // scroll, so keyboard focus stays visible. An autostart never scrolls the page.
        if (this._inline) {
            this._preview.hidden = true;
            this._stage.hidden = false;
            this._stopButton.focus({ preventScroll: true });
            if (fromUser)
                this._stopButton.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        else
            this._dialog.showModal();
        this._status(this._text().connecting);
        this._loading(true);
        this._startup = setTimeout(() => { if (this._watching(generation))
            this._stop("error"); }, 25_000);
        try {
            const unsubscribe = await this._hass.connection.subscribeMessage(event => { void this._event(event, generation); }, { type: "eufy_viewer/watch", entity_id: this._config.entity, transport: webrtc ? "webrtc" : "jpeg", ...(webrtc && this._hass.states[this._config.entity]?.attributes.viewer_late_audio ? { late_audio: true } : {}) }, { resubscribe: false });
            if (!this._watching(generation)) {
                await unsubscribe();
                return;
            }
            this._unsubscribe = unsubscribe;
        }
        catch {
            if (generation === this._generation)
                this._stop("error");
        }
    }
    async _event(event, generation) {
        if (!this._watching(generation))
            return;
        if (event.type === "ended") {
            this._stop(event.reason === "station_limit" ? "station_limit" : "ended");
            return;
        }
        if (event.type === "fallback") {
            void this._reportLive("fallback");
            this._fallbackPending = false;
            this._jpegFallback = true;
            this._closeRTC();
            this._live.hidden = false;
            this._video.hidden = true;
            this._video.muted = true;
            this._sound.hidden = true;
            // The video stopped with WebRTC. The indicator stays until the first JPEG frame.
            this._status(this._text().videoOnly);
            this._loading(true);
            return;
        }
        if (event.type === "audio_ready" || event.type === "audio_answer" || event.type === "audio_candidate" || event.type === "audio_ended") {
            if (this._jpegFallback || this._fallbackPending)
                return;
            try {
                await this._audioEvent(event, generation);
            }
            catch {
                if (this._watching(generation))
                    this._closeAudio(true);
            }
            return;
        }
        if (event.type !== "frame") {
            if (this._jpegFallback || this._fallbackPending)
                return;
            try {
                await this._rtcEvent(event, generation);
            }
            catch {
                if (generation === this._generation)
                    await this._fallback("signaling_error", generation);
            }
            return;
        }
        let url;
        try {
            if (typeof event.jpeg !== "string" || event.jpeg.length > 342_000)
                throw new Error("Invalid frame");
            const bytes = Uint8Array.from(atob(event.jpeg), char => char.charCodeAt(0));
            url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
            const image = new Image();
            image.src = url;
            await image.decode();
            if (!this._watching(generation)) {
                URL.revokeObjectURL(url);
                return;
            }
            clearTimeout(this._startup);
            const old = this._frameUrl;
            this._frameUrl = url;
            this._live.src = url;
            if (old)
                URL.revokeObjectURL(old);
            // Only the frame that ends loading sets the status, so a later message, such as a talk or step result, stays.
            if (!this._loader.hidden) {
                this._status(this._jpegFallback ? this._text().videoOnly : "");
                this._loading(false);
            }
            // A hidden/suspended page does not paint or acknowledge frames.
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            if (!this._watching(generation) || !this._hass)
                return;
            const result = await this._hass.callWS({ type: "eufy_viewer/ack", subscription: event.subscription, sequence: event.sequence });
            if (!result.accepted && this._watching(generation))
                this._stop("ended");
        }
        catch {
            if (url && url !== this._frameUrl)
                URL.revokeObjectURL(url);
            if (generation === this._generation)
                this._stop("error");
        }
    }
    _playVideo(active, onFailure) {
        const unmuted = !this._video.muted;
        void this._video.play().catch(() => {
            if (!active())
                return;
            // #431: answer layout starts with live sound on. If the browser blocks unmuted autoplay,
            // retry muted and expose Enable sound instead of dropping WebRTC or late audio.
            if (unmuted || !this._video.muted) {
                if (!this._video.muted) {
                    this._video.muted = true;
                    this._scheduleSoundReport();
                    this._controls();
                }
                void this._video.play().catch(() => { if (active())
                    onFailure(); });
                return;
            }
            onFailure();
        });
    }
    _closeAudio(notify = false) {
        clearTimeout(this._audioTimeout);
        const pc = this._audioRtc;
        this._audioRtc = undefined;
        this._audioCandidates = [];
        if (pc) {
            this._audioState = "ended";
            pc.onconnectionstatechange = null;
            pc.ontrack = null;
            pc.onicecandidate = null;
            pc.onicecandidateerror = null;
            for (const { track } of pc.getReceivers()) {
                track.onunmute = null;
                this._video.srcObject?.removeTrack(track);
                track.stop();
            }
            pc.close();
            if (notify && this._rtcSubscription !== undefined)
                void this._hass?.callWS({
                    type: "eufy_viewer/signal", subscription: this._rtcSubscription, audio: true, stop: true,
                }).catch(() => { });
        }
    }
    async _audioEvent(event, generation) {
        if (event.type === "audio_ended") {
            this._closeAudio();
            return;
        }
        if (event.type === "audio_ready") {
            // One audio peer per session. The bridge announces its AAC once, either
            // right after video (warm camera) or seconds into playback (cold camera),
            // possibly after the viewer already enabled sound on the video element.
            if (this._audioAttempted || !this._rtc || this._rtcSubscription === undefined)
                return;
            this._audioAttempted = true;
            this._audioState = "connecting";
            const pc = this._audioRtc = this._createPeer(event);
            const active = () => this._watching(generation) && this._audioRtc === pc;
            this._audioTimeout = window.setTimeout(() => { if (active())
                this._closeAudio(true); }, 15000);
            pc.addTransceiver("audio", { direction: "recvonly" });
            pc.ontrack = event => {
                if (!active() || event.track.kind !== "audio")
                    return;
                const stream = this._video.srcObject;
                if (!stream || stream.getAudioTracks().length) {
                    this._closeAudio(true);
                    return;
                }
                // Adding the track to the element's live stream keeps its current
                // mute and volume settings: sound enabled earlier stays enabled.
                stream.addTrack(event.track);
                this._audioState = "attached";
                event.track.onunmute = () => { if (active())
                    clearTimeout(this._audioTimeout); };
                if (!event.track.muted)
                    clearTimeout(this._audioTimeout);
                this._playVideo(active, () => this._closeAudio(true));
            };
            pc.onconnectionstatechange = () => {
                if (active() && ["disconnected", "failed", "closed"].includes(pc.connectionState))
                    this._closeAudio(true);
            };
            await this._offer(pc, active, true);
        }
        else if (event.type === "audio_answer") {
            const pc = this._audioRtc;
            if (!pc || pc.remoteDescription)
                return;
            await pc.setRemoteDescription({ type: "answer", sdp: event.sdp });
            if (!this._watching(generation) || this._audioRtc !== pc)
                return;
            for (const candidate of this._audioCandidates.splice(0))
                await pc.addIceCandidate(candidate);
        }
        else {
            const pc = this._audioRtc;
            if (!pc)
                return;
            if (event.candidate.length > 2048 || this._audioCandidates.length >= 64)
                throw new Error("Invalid candidate");
            const candidate = { candidate: event.candidate, sdpMid: "0", sdpMLineIndex: 0 };
            if (pc.remoteDescription)
                await pc.addIceCandidate(candidate);
            else
                this._audioCandidates.push(candidate);
        }
    }
    _createPeer(config) {
        const servers = config.ice_servers ?? [];
        const pc = new RTCPeerConnection({ iceServers: servers });
        const evidence = {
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
    async _offer(pc, active, audio) {
        const subscription = this._rtcSubscription, generation = this._generation;
        const fail = () => { if (active()) {
            if (audio)
                this._closeAudio(true);
            else
                void this._fallback("signaling_error", generation);
        } };
        let offered = false, count = 0;
        const pending = [];
        const send = (candidate) => {
            if (!active())
                return;
            void this._hass.callWS({ type: "eufy_viewer/signal", subscription, ...(audio ? { audio: true } : {}), candidate }).then(result => { if (!result.accepted)
                fail(); }).catch(fail);
        };
        // Trickle after the offer is accepted. Slow or unreachable STUN/TURN must
        // not hold up host candidates or discard a relay found later in startup.
        pc.onicecandidate = event => {
            if (!active() || !event.candidate)
                return;
            const candidate = event.candidate.candidate;
            if (++count > 64 || candidate.length > 2048) {
                fail();
                return;
            }
            if (offered)
                send(candidate);
            else
                pending.push(candidate);
        };
        const offer = await pc.createOffer();
        if (!active())
            return;
        await pc.setLocalDescription(offer);
        if (!active())
            return;
        const result = await this._hass.callWS({ type: "eufy_viewer/signal", subscription, ...(audio ? { audio: true } : {}), offer: offer.sdp });
        if (!active())
            return;
        if (!result.accepted)
            throw new Error("Offer rejected");
        offered = true;
        pending.splice(0).forEach(send);
    }
    _closeRTC() {
        this._closeAudio();
        clearTimeout(this._diagnosticTimer);
        clearTimeout(this._audioDiagnosticTimer);
        clearTimeout(this._soundDiagnosticTimer);
        this._soundDiagnosticTimer = undefined;
        if (this._videoCallback !== undefined)
            this._video.cancelVideoFrameCallback(this._videoCallback);
        this._videoCallback = undefined;
        this._tick = undefined;
        if (this._rtc) {
            this._rtc.onconnectionstatechange = null;
            this._rtc.ontrack = null;
            this._rtc.onicecandidate = null;
            this._rtc.onicecandidateerror = null;
            this._rtc.close();
        }
        this._rtc = undefined;
        this._rtcCandidates = [];
        this._video.pause();
        this._video.srcObject?.getTracks().forEach(track => track.stop());
        this._video.srcObject = null;
    }
    async _fallback(reason, generation) {
        if (!this._watching(generation) || this._jpegFallback || this._fallbackPending)
            return;
        if (!this._fallbackSupported || this._rtcSubscription === undefined) {
            this._stop("error");
            return;
        }
        void this._reportLive("fallback");
        this._fallbackPending = true;
        this._closeRTC();
        this._status(this._text().switching);
        this._loading(true);
        try {
            const result = await this._hass.callWS({ type: "eufy_viewer/fallback", subscription: this._rtcSubscription, reason });
            if (!result.accepted && this._watching(generation) && !this._jpegFallback)
                this._stop("error");
        }
        catch {
            if (this._watching(generation) && !this._jpegFallback)
                this._stop("error");
        }
    }
    async _rtcEvent(event, generation) {
        if (event.type === "ready") {
            this._fallbackSupported = event.fallback === true;
            this._rtcSubscription = event.subscription;
            this._playback.enabled = event.diagnostics === true;
            this._diagnosticTimer = window.setTimeout(() => { void this._reportLive("startup"); }, 5000);
            this._audioDiagnosticTimer = window.setTimeout(() => { void this._reportLive("audio_check"); }, 15000);
            if (this._rtc || !this._video.requestVideoFrameCallback)
                throw new Error("WebRTC unavailable");
            const pc = this._rtc = this._createPeer(event);
            pc.addTransceiver("video", { direction: "recvonly" });
            pc.addTransceiver("audio", { direction: "recvonly" });
            const stream = new MediaStream();
            this._video.srcObject = stream;
            pc.ontrack = event => {
                if (!this._watching(generation) || this._rtc !== pc)
                    return;
                stream.addTrack(event.track);
                this._playVideo(() => this._watching(generation) && this._rtc === pc, () => { void this._fallback("playback_error", generation); });
            };
            pc.onconnectionstatechange = () => {
                if (this._rtc === pc && ["disconnected", "failed", "closed"].includes(pc.connectionState))
                    void this._fallback("connection_failed", generation);
            };
            await this._offer(pc, () => this._watching(generation) && this._rtc === pc, false);
            if (this._watching(generation) && this._rtc === pc)
                this._painted(generation);
        }
        else if (event.type === "answer") {
            const pc = this._rtc;
            if (!pc || pc.remoteDescription)
                throw new Error("Unexpected answer");
            await pc.setRemoteDescription({ type: "answer", sdp: event.sdp });
            if (!this._watching(generation) || this._rtc !== pc)
                return;
            for (const candidate of this._rtcCandidates.splice(0))
                await pc.addIceCandidate(candidate);
        }
        else if (event.type === "candidate") {
            if (!this._rtc || event.candidate.length > 2048 || this._rtcCandidates.length >= 64)
                throw new Error("Invalid candidate");
            const candidate = { candidate: event.candidate, sdpMid: "0", sdpMLineIndex: 0 };
            if (this._rtc.remoteDescription)
                await this._rtc.addIceCandidate(candidate);
            else
                this._rtcCandidates.push(candidate);
        }
        else {
            if (this._tick)
                throw new Error("Unacknowledged tick");
            if (this._playback)
                this._playback.ticks++;
            this._tick = { subscription: event.subscription, sequence: event.sequence };
        }
    }
    _painted(generation) {
        this._videoCallback = this._video.requestVideoFrameCallback(() => {
            if (!this._watching(generation) || !this._rtc || this._fallbackPending || this._jpegFallback)
                return;
            const playback = this._playback;
            playback.painted++;
            playback.lastFrame = performance.now();
            this._scheduleSoundReport();
            clearTimeout(this._startup);
            if (!this._loader.hidden) {
                this._status("");
                this._loading(false);
            }
            const tick = this._tick;
            this._tick = undefined;
            if (tick)
                playback.sent++;
            if (tick)
                void this._hass.callWS({ type: "eufy_viewer/ack", ...tick }).then(result => {
                    if (result.accepted && this._watching(generation) && this._playback === playback) {
                        playback.accepted++;
                        void this._reportLive("playing");
                    }
                    if (!result.accepted && this._watching(generation) && !this._jpegFallback && !this._fallbackPending)
                        this._stop("ended");
                }).catch(() => { if (this._watching(generation) && !this._jpegFallback && !this._fallbackPending)
                    this._stop("error"); });
            this._painted(generation);
        });
    }
    _scheduleSoundReport() {
        if (this._video.muted) {
            clearTimeout(this._soundDiagnosticTimer);
            this._soundDiagnosticTimer = undefined;
            return;
        }
        if (!this._rtc || !this._playback?.enabled || this._playback.reports.has("unmuted") || this._soundDiagnosticTimer !== undefined)
            return;
        this._soundDiagnosticTimer = window.setTimeout(() => { this._soundDiagnosticTimer = undefined; void this._reportLive("unmuted"); }, 1000);
    }
    async _reportLive(trigger) {
        const playback = this._playback, pc = this._rtc, hass = this._hass;
        const subscription = this._rtcSubscription, generation = this._generation;
        if (!playback?.enabled || !pc || !hass || subscription === undefined || playback.reports.has(trigger))
            return;
        playback.reports.add(trigger);
        const report = {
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
            for (const [key, value] of Object.entries(this._iceEvidence.get(this._audioRtc) ?? {}))
                report[`audio_${key}`] = value;
        }
        const audioTracks = this._video.srcObject?.getAudioTracks?.() ?? [];
        report.audio_tracks = audioTracks.length;
        report.audio_tracks_muted = audioTracks.filter(track => track.muted).length;
        report.audio_tracks_enabled = audioTracks.filter(track => track.enabled).length;
        report.audio_tracks_ended = audioTracks.filter(track => track.readyState === "ended").length;
        if (playback.lastFrame !== undefined)
            report.last_frame_ms = Math.round(performance.now() - playback.lastFrame);
        let timer;
        try {
            const peers = [pc, ...(this._audioRtc ? [this._audioRtc] : [])];
            if (typeof pc.getTransceivers === "function")
                report.audio_negotiated = peers.some(peer => peer.getTransceivers().some(t => t.receiver.track.kind === "audio" && ["recvonly", "sendrecv"].includes(t.currentDirection ?? "")));
            // Each peer has its own deadline, so a slow or stalled audio peer cannot
            // hide the video peer's statistics. A peer that is still negotiating
            // ICE can take more than a second to answer (#430).
            const deadline = new Promise(resolve => { timer = window.setTimeout(resolve, 3000); });
            const reports = await Promise.all(peers.map(peer => Promise.race([peer.getStats().catch(() => undefined), deadline])));
            for (const stats of reports) {
                if (!stats)
                    continue;
                report.stats_available = true;
                const count = (key, value) => {
                    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
                        report[key] = Number(report[key] ?? 0) + value;
                };
                stats.forEach(stat => {
                    if (stat.type === "inbound-rtp" && ["video", "audio"].includes(stat.kind)) {
                        count(`${stat.kind}_packets`, stat.packetsReceived);
                        count(`${stat.kind}_bytes`, stat.bytesReceived);
                        if (typeof stat.packetsLost === "number" && Number.isSafeInteger(stat.packetsLost))
                            report[`${stat.kind}_lost`] = Number(report[`${stat.kind}_lost`] ?? 0) + stat.packetsLost;
                        for (const [key, value] of Object.entries({ jitter: stat.jitter, buffer_delay: stat.jitterBufferDelay, buffer_target_delay: stat.jitterBufferTargetDelay, buffer_min_delay: stat.jitterBufferMinimumDelay })) {
                            if (typeof value === "number" && Number.isFinite(value) && value >= 0)
                                count(`${stat.kind}_${key}_ms`, Math.round(value * 1000));
                        }
                        count(`${stat.kind}_buffer_emitted`, stat.jitterBufferEmittedCount);
                        if (stat.kind === "video") {
                            count("video_decoded", stat.framesDecoded);
                            count("video_dropped", stat.framesDropped);
                            count("video_received", stat.framesReceived);
                            count("video_keyframes", stat.keyFramesDecoded);
                            count("video_nack", stat.nackCount);
                            count("video_pli", stat.pliCount);
                            count("video_fir", stat.firCount);
                            // Decoder identity and freeze evidence for a leg that drops to the fallback without packet loss (#106).
                            count("video_freezes", stat.freezeCount);
                            count("video_pauses", stat.pauseCount);
                            count("video_assembled", stat.framesAssembledFromMultiplePackets);
                            for (const [key, value] of Object.entries({ freeze_ms: stat.totalFreezesDuration, pause_ms: stat.totalPausesDuration, decode_ms: stat.totalDecodeTime, processing_ms: stat.totalProcessingDelay, assembly_ms: stat.totalAssemblyTime })) {
                                if (typeof value === "number" && Number.isFinite(value) && value >= 0)
                                    count(`video_${key}`, Math.round(value * 1000));
                            }
                            // A product name such as FFmpeg or ExternalDecoder, never an identifier. Anything else is left out.
                            if (typeof stat.decoderImplementation === "string" && /^[A-Za-z0-9 ._()/:,-]{1,64}$/.test(stat.decoderImplementation))
                                report.video_decoder = stat.decoderImplementation;
                            if (typeof stat.powerEfficientDecoder === "boolean")
                                report.video_decoder_power_efficient = stat.powerEfficientDecoder;
                        }
                        else {
                            const codec = stats.get(stat.codecId);
                            const mime = typeof codec?.mimeType === "string" ? codec.mimeType.toLowerCase() : "";
                            if (["audio/opus", "audio/pcma", "audio/pcmu", "audio/g722", "audio/mp4a-latm"].includes(mime))
                                report.audio_codec = mime;
                            if (Number.isInteger(codec?.clockRate) && codec.clockRate > 0 && codec.clockRate <= 192000)
                                report.audio_clock_rate = codec.clockRate;
                            if (Number.isInteger(codec?.channels) && codec.channels > 0 && codec.channels <= 8)
                                report.audio_channels = codec.channels;
                            count("audio_samples", stat.totalSamplesReceived);
                            count("concealed_samples", stat.concealedSamples);
                            if (typeof stat.totalAudioEnergy === "number")
                                report.audio_energy = Boolean(report.audio_energy) || stat.totalAudioEnergy > 0;
                        }
                    }
                    const prefix = stats === reports[0] ? "" : "audio_";
                    if (["local-candidate", "remote-candidate"].includes(stat.type) && ["host", "srflx", "prflx", "relay"].includes(stat.candidateType)) {
                        count(`${prefix}${stat.type === "local-candidate" ? "local" : "remote"}_${stat.candidateType}`, 1);
                    }
                    if (stat.type === "candidate-pair" && ["frozen", "waiting", "in-progress", "failed", "succeeded"].includes(stat.state))
                        count(`${prefix}pairs_${stat.state.replace("-", "_")}`, 1);
                    // Selected transport type only. Never copy candidate addresses or IDs.
                    if (stats === reports[0] && stat.type === "transport" && stat.selectedCandidatePairId) {
                        const pair = stats.get(stat.selectedCandidatePairId);
                        const local = pair && stats.get(pair.localCandidateId), remote = pair && stats.get(pair.remoteCandidateId);
                        if (local) {
                            report.local_candidate = local.candidateType;
                            report.protocol = local.protocol;
                        }
                        if (remote)
                            report.remote_candidate = remote.candidateType;
                    }
                });
            }
            if (generation === this._generation && this._open)
                await hass.callWS({ type: "eufy_viewer/live_diagnostics", subscription, report });
        }
        catch { /* Diagnostics cannot interrupt playback or renew a lease. */ }
        finally {
            clearTimeout(timer);
        }
    }
    /** Autostart starts one session per trigger: the card is attached (the view opens) or the page becomes visible again. The trigger fires once the card is in view. A session that ended never restarts by itself. */
    _autostart() {
        if (!this._autostartPending)
            return;
        if (!this._config?.live_autostart || !this._inline || this._autostartBlocked || this._open || !this.isConnected || document.visibilityState !== "visible") {
            this._autostartPending = false;
            return;
        }
        // A card that is out of view, a camera that is unavailable at the trigger or open recordings keep it until a later intersection report, state update or close.
        if (!this._visible || !this._hass || this._preview.disabled || this._recordDialog.open)
            return;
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
        const waiting = this._ptzPending || !this._loader.hidden;
        let shown = 0;
        for (const step of this._ptz.querySelectorAll(".step")) {
            const entity = steps[step.dataset.step];
            step.hidden = !entity;
            step.disabled = !entity || this._hass?.states[entity]?.state === "unavailable";
            step.setAttribute("aria-disabled", String(step.disabled || waiting));
            if (entity)
                shown++;
        }
        this._ptz.hidden = shown === 0;
        // #431: a row with only Home holds presets, not pan and tilt.
        const text = this._text();
        this._ptz.setAttribute("aria-label", shown === 1 && steps.home ? text.presets : text.ptz);
        // #434: Talk while this camera's live view plays, when the bridge offers talkback for it.
        const talkable = this._open && this._hass?.states[this._config?.entity ?? ""]?.attributes.viewer_talkback === true && this._permitsExplicitly("talkback");
        this._talkButton.hidden = !talkable;
        if (!talkable && this._talk) {
            this._stopTalk();
            return;
        }
        // #431: answer layout starts with live sound on and hides Enable sound while sound is already on.
        // If the browser blocked unmuted autoplay, Enable sound appears until the user taps it or Talk.
        // The sound button stays usable while talking. The microphone's echo cancellation is meant to keep the camera's sound out.
        this._sound.hidden = !this._open || this._jpegFallback || (answer && talkable && !this._video.muted);
        this._sound.textContent = this._video.muted ? text.sound : text.mute;
        // The default layout names the state in the label, so the button is no toggle button as well. In answer layout
        // Talk keeps its label next to Hang up and shows itself pressed while talking (#431). A second tap stops talking.
        this._talkButton.textContent = this._talk && !answer ? text.stopTalk : text.talk;
        if (answer)
            this._talkButton.setAttribute("aria-pressed", String(this._talk !== undefined));
        else
            this._talkButton.removeAttribute("aria-pressed");
        this._talkButton.setAttribute("aria-disabled", String(this._talk === undefined && !this._loader.hidden));
    }
    /**
     * #434: one Talk press. The browser asks for the microphone on this click. The bridge starts talkback once
     * the integration opened its socket, and the card sends audio only after the ready event.
     */
    async _startTalk() {
        const hass = this._hass, entity = this._config?.entity, text = this._text();
        if (this._talk || !hass || !entity || !this._open || !this._loader.hidden || this._talkButton.hidden)
            return;
        const answer = this._answerLayout();
        // #431: Talk is two-way, so one tap also turns live sound on within the click gesture, in both layouts. The sound
        // stays on after the talk. Mute sound works at any time.
        if (!this._jpegFallback && this._video.muted) {
            this._video.muted = false;
            this._scheduleSoundReport();
            this._controls();
            void this._video.play().catch(() => { });
        }
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
            this._showNotice(text.talkInsecure);
            return;
        }
        const generation = this._generation;
        // Created on the click itself, because some browsers start audio only within the user's gesture.
        let context;
        try {
            context = new AudioContext();
        }
        catch {
            this._showNotice(text.talkFailed);
            return;
        }
        let media;
        try {
            media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        }
        catch {
            void context.close().catch(() => { });
            if (generation === this._generation && this._open)
                this._showNotice(text.talkDenied);
            return;
        }
        if (generation !== this._generation || !this._open || this._talk || this._answerLayout() !== answer) {
            for (const track of media.getTracks())
                track.stop();
            void context.close().catch(() => { });
            return;
        }
        const talk = { media, context, generation, inflight: 0 };
        this._talk = talk;
        this._controls();
        // The controls end a talk whose camera lost talkback meanwhile.
        if (this._talk !== talk)
            return;
        // Speech before the camera talks would be lost, so the card says it is starting.
        this._showNotice(text.talkStarting);
        talk.timer = window.setTimeout(() => { if (this._talk === talk && talk.subscription === undefined)
            this._stopTalk(this._text().talkFailed); }, 15000);
        try {
            const unsubscribe = await hass.connection.subscribeMessage(event => this._talkEvent(talk, event), { type: "eufy_viewer/talk", entity_id: entity }, { resubscribe: false });
            if (this._talk === talk)
                talk.unsubscribe = unsubscribe;
            else
                void unsubscribe().catch(() => { });
        }
        catch {
            if (this._talk === talk)
                this._stopTalk(this._text().talkFailed);
        }
    }
    _talkEvent(talk, event) {
        if (this._talk !== talk)
            return;
        if (event.type === "ready")
            void this._talkReady(talk, event.subscription);
        else if (event.type === "ended")
            this._stopTalk(this._talkMessage(event.reason));
    }
    /** The card's own text for how talkback ended. A stop the user made needs none. */
    _talkMessage(reason) {
        const text = this._text();
        if (reason === "stopped" || reason === "live_ended")
            return "";
        if (reason === "max_duration")
            return text.talkLimit;
        if (reason === "idle")
            return text.talkIdle;
        if (reason === "station_busy" || reason === "talkback_busy")
            return text.talkBusy;
        if (reason === "talkback_rejected")
            return text.talkRefused;
        return text.talkFailed;
    }
    /** #434: the microphone runs through the worklet only once the camera talks. */
    async _talkReady(talk, subscription) {
        if (typeof subscription !== "number" || talk.subscription !== undefined)
            return;
        talk.subscription = subscription;
        clearTimeout(talk.timer);
        // Only the starting message goes, a step message from meanwhile stays.
        if (this._notice === this._text().talkStarting)
            this._clearNotice();
        const url = URL.createObjectURL(new Blob([TALK_WORKLET], { type: "text/javascript" }));
        try {
            const context = talk.context;
            await context.audioWorklet.addModule(url);
            if (this._talk !== talk)
                return;
            const node = new AudioWorkletNode(context, "eufy-talk", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
            talk.node = node;
            node.port.onmessage = (event) => this._talkChunk(talk, event.data);
            // A silent output keeps the worklet running in every browser without playing the microphone back.
            const silent = context.createGain();
            silent.gain.value = 0;
            context.createMediaStreamSource(talk.media).connect(node).connect(silent).connect(context.destination);
            if (context.state === "suspended")
                await context.resume();
        }
        catch {
            if (this._talk === talk)
                this._stopTalk(this._text().talkFailed);
        }
        finally {
            URL.revokeObjectURL(url);
        }
    }
    /** One 100 ms PCM chunk to the integration. At most six wait for an answer, newer chunks are dropped. */
    _talkChunk(talk, buffer) {
        const hass = this._hass;
        if (this._talk !== talk || talk.subscription === undefined || talk.inflight >= 6 || !hass || !(buffer instanceof ArrayBuffer) || !buffer.byteLength)
            return;
        const bytes = new Uint8Array(buffer);
        let binary = "";
        for (let at = 0; at < bytes.length; at += 4096)
            binary += String.fromCharCode(...bytes.subarray(at, at + 4096));
        talk.inflight++;
        void hass.callWS({ type: "eufy_viewer/talk_audio", subscription: talk.subscription, audio: btoa(binary) }).catch(() => { }).finally(() => { talk.inflight--; });
    }
    /** Ends the Talk press: the subscription, the audio graph and the microphone. Live sound stays as it is. */
    _stopTalk(message = "") {
        const talk = this._talk;
        if (!talk)
            return;
        this._talk = undefined;
        clearTimeout(talk.timer);
        if (talk.unsubscribe)
            void talk.unsubscribe().catch(() => { });
        if (talk.node)
            talk.node.port.onmessage = null;
        void talk.context.close().catch(() => { });
        for (const track of talk.media.getTracks())
            track.stop();
        this._controls();
        this._clearNotice();
        if (message && this._open)
            this._showNotice(message);
    }
    /** Shows a passing message of a step or a talk. */
    _showNotice(message) {
        this._notice = message;
        this._status(message);
    }
    /**
     * Removes the passing message, unless another status replaced it. The status returns to what the live view shows
     * without it: the loader's own message while it waits, after a switch to JPEG that the video has no sound.
     */
    _clearNotice() {
        if (this._notice && this.shadowRoot.querySelector(".status").textContent === this._notice)
            this._status(!this._open ? "" : !this._loader.hidden ? this._loaderMessage : this._jpegFallback ? this._text().videoOnly : "");
        this._notice = "";
    }
    /**
     * The integration's own translated message for a failed step, in the user's language. The error's message
     * is always English, so it is used only for English, and any other failure gets the card's own text.
     */
    async _stepMessage(hass, error) {
        const failure = error;
        if (failure?.translation_domain === "eufy_viewer" && typeof failure.translation_key === "string" && /^[a-z_]{1,64}$/.test(failure.translation_key) && hass.loadBackendTranslation) {
            try {
                const localize = await hass.loadBackendTranslation("exceptions", "eufy_viewer");
                const text = localize(`component.eufy_viewer.exceptions.${failure.translation_key}.message`, failure.translation_placeholders);
                if (typeof text === "string" && text)
                    return text.slice(0, 200);
            }
            catch { /* The card's own text follows. */ }
        }
        return !hass.language?.startsWith("nl") && typeof failure?.message === "string" ? failure.message.slice(0, 200) : "";
    }
    /** Only an explicit available capability, because an older bridge reports none. */
    _permitsExplicitly(feature) { return this._hass?.states[this._config?.entity ?? ""]?.attributes.capabilities?.[feature]?.available === true; }
    /**
     * #430: the pan and tilt buttons of this camera's device, found by their translation key in the entity registry, while
     * the bridge admits steps. #431: Home is its button for the app's preset 1, while the bridge admits presets. Home
     * Assistant drops the button's preset attribute while it is unavailable, so Home then hides instead of greying out.
     */
    _stepEntities() {
        const entities = this._hass?.entities;
        const device = entities?.[this._config?.entity ?? ""]?.device_id;
        if (!entities || !device || typeof this._hass?.callService !== "function")
            return {};
        const steps = this._permitsExplicitly("panTilt"), presets = this._permitsExplicitly("presets");
        const found = {};
        for (const entry of Object.values(entities)) {
            const key = entry.translation_key ?? "";
            if (entry.device_id !== device || entry.platform !== "eufy_viewer" || !entry.entity_id.startsWith("button."))
                continue;
            if (steps && ["pan_left", "pan_right", "tilt_up", "tilt_down"].includes(key))
                found[key] = entry.entity_id;
            else if (presets && key === "preset" && this._hass?.states[entry.entity_id]?.attributes.preset === 1)
                found.home = entry.entity_id;
        }
        return found;
    }
    /** #430: one press of the camera's pan or tilt button, or #431 of its preset 1 button. One at a time. The bridge answers once the HomeBase or a standalone camera accepts it. */
    async _step(key) {
        const entity = this._stepEntities()[key];
        const hass = this._hass;
        if (!this._open || this._ptzPending || !this._loader.hidden || !entity || !hass?.callService)
            return;
        this._ptzPending = true;
        this._controls();
        this._clearNotice();
        const generation = this._generation;
        try {
            // The card shows the error itself, because a toast stays behind the modal live dialog.
            await hass.callService("button", "press", {}, { entity_id: entity }, false);
        }
        catch (error) {
            const message = await this._stepMessage(hass, error);
            if (generation === this._generation && this._open)
                this._showNotice(message || this._text().ptzFailed);
        }
        finally {
            this._ptzPending = false;
            this._controls();
        }
    }
    /** Pause releases the lease and shows the snapshot. Resume starts a new session, and so does the next autostart trigger. */
    _pause() {
        if (!this._open)
            return;
        // Paused first, so the paused bar replaces the toolbar in the same layout in which the snapshot replaces the video.
        this._paused = true;
        this._stop();
        this._status(this._text().paused);
        this._resumeButton.focus();
    }
    /** The stop control ends the session and disables autostart until the card is attached again. */
    _halt() {
        const focused = this.shadowRoot.activeElement;
        this._stop();
        this._autostartBlocked = true;
        this._autostartPending = false;
        this._paused = false;
        this._status(this._text().stopped);
        this._controls();
        // The paused bar sits below the snapshot. Returning focus to the snapshot must not scroll the page up to it.
        if (focused && this._pausedBar.contains(focused))
            this._preview.focus({ preventScroll: true });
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
            this._autostartBlocked = true;
            this._autostartPending = false;
            this._paused = false;
        }
        const action = answer ? config?.hangup_action : undefined;
        if (config && action && action.action !== "none") {
            this.dispatchEvent(new CustomEvent("hass-action", { bubbles: true, composed: true, detail: { config: { entity: config.entity, tap_action: action }, action: "tap" } }));
        }
    }
    _stop(reason) {
        this._liveDiagnostics.update(reason !== undefined);
        this._generation++;
        this._open = false;
        clearTimeout(this._startup);
        this._closeRTC();
        const unsubscribe = this._unsubscribe;
        this._unsubscribe = null;
        if (unsubscribe)
            Promise.resolve().then(unsubscribe).catch(() => { });
        if (this._dialog.open)
            this._dialog.close();
        this._controls();
        if (this._inline) {
            const focused = this.shadowRoot.activeElement !== null && this._stage.contains(this.shadowRoot.activeElement);
            this._stage.hidden = true;
            this._preview.hidden = false;
            // A session can end while the card is out of view, at the cap for example. Returning focus must not scroll the page to it.
            if (focused)
                this._preview.focus({ preventScroll: true });
        }
        this._live.removeAttribute("src");
        if (this._frameUrl)
            URL.revokeObjectURL(this._frameUrl);
        this._frameUrl = null;
        this._loading(false);
        this._clearNotice();
        if (reason)
            this._status(this._text()[reason]);
    }
}
class EufyViewerCardEditor extends HTMLElement {
    _config;
    _hass;
    _picker;
    _form;
    setConfig(config) { this._config = config; this._render(); }
    set hass(hass) { this._hass = hass; this._render(); }
    _text() { return TEXT[this._hass?.language?.startsWith("nl") ? "nl" : "en"]; }
    _emit(config) {
        this._config = config;
        this._render();
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
    }
    _render() {
        if (!this._hass || !this._config)
            return;
        if (!this._picker || !this._form) {
            this._picker = document.createElement("ha-entity-picker");
            this._picker.label = "Camera";
            this._picker.includeDomains = ["camera"];
            this._picker.addEventListener("value-changed", event => {
                const value = event.detail.value;
                if (!this._config || value === this._config.entity)
                    return;
                this._emit({ ...this._config, entity: value });
            });
            this._form = document.createElement("ha-form");
            this._form.computeLabel = schema => schema.name === "live_autostart" ? this._text().liveAutostart : schema.name === "layout" ? this._text().layoutLabel : schema.name === "lens" ? this._text().lensLabel : schema.name === "hangup_action" ? this._text().hangupAction : this._text().liveMode;
            this._form.computeHelper = schema => schema.name === "live_autostart" ? this._text().liveAutostartHelper : schema.name === "hangup_action" ? this._text().hangupActionHelper : undefined;
            this._form.addEventListener("value-changed", event => {
                const value = event.detail.value ?? {};
                if (!this._config)
                    return;
                // Defaults are stored as absent keys, so a saved card config stays minimal. Autostart is only valid inline,
                // and the action after Hang up only in answer layout (#431). No action is the default.
                const { live_mode, live_autostart, layout, lens, hangup_action, ...rest } = this._config;
                const inline = "live_mode" in value ? value.live_mode === "inline" : live_mode === "inline";
                const autostart = inline && ("live_autostart" in value ? value.live_autostart === true : live_autostart === true);
                const answer = "layout" in value ? value.layout === "answer" : layout === "answer";
                const topLens = "lens" in value ? value.lens === "top" : lens === "top";
                const action = "hangup_action" in value ? value.hangup_action : hangup_action;
                const hangup = answer && action && typeof action.action === "string" && action.action !== "none" ? action : undefined;
                const next = { ...rest, ...(inline ? { live_mode: "inline" } : {}), ...(autostart ? { live_autostart: true } : {}), ...(answer ? { layout: "answer" } : {}), ...(topLens ? { lens: "top" } : {}), ...(hangup ? { hangup_action: hangup } : {}) };
                if (next.live_mode !== live_mode || next.live_autostart !== live_autostart || next.layout !== layout || next.lens !== lens || next.hangup_action !== hangup_action)
                    this._emit(next);
            });
            this.append(this._picker, this._form);
        }
        this._picker.hass = this._hass;
        this._picker.value = this._config.entity;
        this._picker.entityFilter = entity => Boolean(entity.attributes.viewer_card);
        const text = this._text();
        this._form.hass = this._hass;
        const inline = this._config.live_mode === "inline";
        const answer = this._config.layout === "answer";
        this._form.schema = [
            { name: "live_mode", selector: { select: { mode: "dropdown", options: [{ value: "dialog", label: text.liveModeDialog }, { value: "inline", label: text.liveModeInline }] } } },
            ...(inline ? [{ name: "live_autostart", selector: { boolean: {} } }] : []),
            { name: "layout", selector: { select: { mode: "dropdown", options: [{ value: "default", label: text.layoutDefault }, { value: "answer", label: text.layoutAnswer }] } } },
            ...(answer ? [{ name: "hangup_action", selector: { ui_action: { actions: ["navigate", "url", "perform-action", "none"], default_action: "none" } } }] : []),
            { name: "lens", selector: { select: { mode: "dropdown", options: [{ value: "full", label: text.lensFull }, { value: "top", label: text.lensTop }] } } },
        ];
        this._form.data = {
            live_mode: inline ? "inline" : "dialog",
            ...(inline ? { live_autostart: this._config.live_autostart === true } : {}),
            layout: answer ? "answer" : "default",
            ...(answer && this._config.hangup_action ? { hangup_action: this._config.hangup_action } : {}),
            lens: this._config.lens === "top" ? "top" : "full",
        };
    }
}
if (!customElements.get("eufy-viewer-card"))
    customElements.define("eufy-viewer-card", EufyViewerCard);
if (!customElements.get("eufy-viewer-card-editor"))
    customElements.define("eufy-viewer-card-editor", EufyViewerCardEditor);
window.customCards = window.customCards || [];
if (!window.customCards.some(card => card.type === "eufy-viewer-card"))
    window.customCards.push({ type: "eufy-viewer-card", name: "Eufy Security Viewer", description: "Snapshot first. Tap to watch. Close to stop.", preview: true });

/** #353: detection types from the Eufy notifications Home Assistant recorded for a recording, most specific first. */
const DETECTIONS = ['person', 'stranger', 'pet', 'dog', 'dog_lick', 'dog_poop', 'vehicle', 'ring', 'package_delivered', 'package_taken', 'package_stranded', 'loitering', 'crying', 'sound', 'radar_motion', 'motion'];
/** A value of the detection option. none, the recordings without a type before integration 0.8.66, chooses Motion, which they show now (#412). */
const detectionValue = (type) => typeof type === 'string' && (type === 'none' || DETECTIONS.includes(type));
/** #463: the chosen types of a detection option, one type or a list, in the order of the type filter. An empty list chooses all types. */
const chosenTypes = (detection) => { const chosen = new Set((Array.isArray(detection) ? detection : detection === undefined ? [] : [detection]).map(type => type === 'none' ? 'motion' : type)); return DETECTIONS.filter(type => chosen.has(type)); };
/** #400: the bell on the preview of a doorbell press. The tile's type text names it, so the bell is hidden from assistive technology. */
function ringBadge() {
    const badge = document.createElement('span');
    badge.className = 'ring-badge';
    badge.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M12 3a1.5 1.5 0 0 0-1.5 1.5v.4A6 6 0 0 0 6 10.8V15l-2 2v1h16v-1l-2-2v-4.2a6 6 0 0 0-4.5-5.9v-.4A1.5 1.5 0 0 0 12 3zm-2 16a2 2 0 0 0 4 0z');
    svg.append(path);
    badge.append(svg);
    return badge;
}
/** #372: the name of a person Eufy recognized, as the integration admits it: 1 to 128 characters without control characters. */
const PERSON_NAME = /^[^\x00-\x1f\x7f]{1,128}$/u;
const DETECTION_TEXT = {
    nl: { person: 'Persoon', stranger: 'Onbekende persoon', pet: 'Huisdier', dog: 'Hond', dog_lick: 'Likkende hond', dog_poop: 'Poepende hond', vehicle: 'Voertuig', ring: 'Aangebeld', package_delivered: 'Pakket bezorgd', package_taken: 'Pakket meegenomen', package_stranded: 'Pakket achtergebleven', loitering: 'Rondhangen', crying: 'Huilen', sound: 'Geluid', radar_motion: 'Radarbeweging', motion: 'Beweging' },
    en: { person: 'Person', stranger: 'Unknown person', pet: 'Pet', dog: 'Dog', dog_lick: 'Dog licking', dog_poop: 'Dog defecating', vehicle: 'Vehicle', ring: 'Doorbell pressed', package_delivered: 'Package delivered', package_taken: 'Package taken', package_stranded: 'Package left behind', loitering: 'Loitering', crying: 'Crying', sound: 'Sound', radar_motion: 'Radar motion', motion: 'Motion' }
};
const EVENTS_TEXT = {
    nl: { storage: 'Onvoldoende opslag voor deze opname. Sluit andere opnames of probeer Native.', title: 'Gebeurtenissen', all: 'Alle camera’s', camera: 'Camera', date: 'Datum', show: 'Opnames tonen', hint: 'Kies een dag en toon de bestaande HomeBase-opnames.', loading: 'Opnames laden…', preparing: 'Opname voorbereiden…', calendar: 'Kalender', month: 'Maand', calendarHint: '• Opnames op deze HomeBase (alle camera’s)', calendarError: 'Opnamedagen niet beschikbaar voor deze gebruiker of HomeBase.', prev: 'Vorige opname', next: 'Volgende opname', close: 'Sluiten', pagePrev: 'Vorige pagina', pageNext: 'Volgende pagina', none: 'Geen opnames op deze dag voor deze camera.', results: 'opnames', time: 'HomeBase-tijd', noThumb: 'Geen voorbeeldbeeld', expired: 'Opnamelink verlopen. Laad de datum opnieuw.', error: 'Opnames niet beschikbaar. Probeer de datum opnieuw.', incomplete: 'De volledige dag kon niet worden bevestigd. Probeer opnieuw.', live: 'Sluit de livebeelden voordat je opnames laadt.', stopping: 'De vorige live-sessie wordt nog afgesloten. Probeer het zo opnieuw.', busy: 'Een andere opname wordt voorbereid. Probeer het zo opnieuw.', stopped: 'Gestopt. Tik op Opnames tonen om verder te kijken.', type: 'Type', allTypes: 'Alle typen', noneType: 'Geen opnames van dit type op deze dag voor deze camera.', noneTypes: 'Geen opnames van deze typen op deze dag voor deze camera.', dayPrev: 'Vorige dag', dayNext: 'Volgende dag', today: 'Vandaag', download: 'Downloaden', downloadTitle: 'Deze opname als MP4-bestand opslaan', downloadExpired: 'De downloadlink is verlopen. Open de opname opnieuw om hem te downloaden.', waiting: 'Wachten tot de opname klaar is…', notFound: 'Geen opname van deze camera op dat moment.', linkTime: 'Deze opnamelink heeft geen geldige tijd.', sound: 'Geluid aan', muted: 'Speelt af zonder geluid.' },
    en: { storage: 'Not enough recording storage. Close other recordings or try Native.', title: 'Events', all: 'All cameras', camera: 'Camera', date: 'Date', show: 'Show recordings', hint: 'Choose a day to view existing HomeBase recordings.', loading: 'Loading recordings…', preparing: 'Preparing recording…', calendar: 'Calendar', month: 'Month', calendarHint: '• Recordings on this HomeBase (all cameras)', calendarError: 'Recording days unavailable for this user or HomeBase.', prev: 'Previous recording', next: 'Next recording', close: 'Close', pagePrev: 'Previous page', pageNext: 'Next page', none: 'No recordings for this camera and day.', results: 'recordings', time: 'HomeBase time', noThumb: 'No preview available', expired: 'Recording link expired. Load the date again.', error: 'Recordings unavailable. Load the date again.', incomplete: 'The complete day could not be confirmed. Try again.', live: 'Close live viewers before loading recordings.', stopping: 'The previous live session is still stopping. Try again shortly.', busy: 'Another recording is being prepared. Try again shortly.', stopped: 'Stopped. Tap Show recordings to continue.', type: 'Type', allTypes: 'All types', noneType: 'No recordings of this type for this camera and day.', noneTypes: 'No recordings of these types for this camera and day.', dayPrev: 'Previous day', dayNext: 'Next day', today: 'Today', download: 'Download', downloadTitle: 'Save this recording as an MP4 file', downloadExpired: 'The download link expired. Open the recording again to download it.', waiting: 'Waiting for the recording to finish…', notFound: 'No recording of this camera at that moment.', linkTime: 'This recording link has no valid time.', sound: 'Enable sound', muted: 'Playing without sound.' }
};
/** #358: a day arrow waits this long for another click before it loads, so a run of clicks sends one HomeBase query. A cancelled query still gets the 750 ms settle. */
const DAY_STEP_WAIT = 500;
/** #432: a link finds its recording by the rule that gives a recording the type of a notification (recording_types.py): the newest recording of the camera that started at most LINK_EARLY after the moment, if the moment came at most LINK_LATE after it ended. While the card waits, the moment must come at most LINK_EARLY after the end. */
const LINK_EARLY = 2_000, LINK_LATE = 30_000;
/** #432: a recording that is not on the HomeBase yet, because the camera still records it, is looked for again after LINK_RETRY, until LINK_WAIT after its moment. A moment less than LINK_WAIT after midnight also looks at the day before. */
const LINK_RETRY = 15_000, LINK_WAIT = 5 * 60_000;
/** #432: a moment that no recording covers, once none can still appear, plays the nearest recording of its camera that started at most LINK_NEAR after it or ended at most LINK_NEAR before it. Another sensor, for example, can fire a few seconds before the camera starts recording. */
const LINK_NEAR = 60_000;
/** #432: the moment of a link, an ISO 8601 time with Z or an offset, such as the occurred_at of an event. A + that the address turned into a space counts as +, and an offset may lack its colon. */
function linkMoment(value) {
    const text = value.trim().replace(/^(\d{4}-\d\d-\d\d) /, '$1T').replace(/ (\d\d:?\d\d)$/, '+$1').replace(/(\.\d{3})\d+/, '$1').replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
    return /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(text) ? Date.parse(text) : NaN;
}
/** #432: a moment as the local time in this zone, such as 2026-12-11T16:37:09. An unknown zone uses the browser's. */
function wallClock(moment, zone) {
    const options = { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' };
    let format;
    try {
        format = new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone });
    }
    catch {
        format = new Intl.DateTimeFormat('en-US', options);
    }
    const part = Object.fromEntries(format.formatToParts(moment).map(p => [p.type, p.value]));
    return `${part.year.padStart(4, '0')}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}`;
}
/** #432: a recording time, HomeBase local time without an offset, as milliseconds of that local time read as UTC. */
const wall = (time) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(time) ? Date.parse(`${time.slice(0, 19)}Z`) : NaN;
/** #463: a filter button that opens a list of choices to tick, such as cameras or detection types. The card shows the recordings of any ticked choice, and none ticked means all. The button names the ticked choices.
 * While the list is open, the button keeps its width, so ticking never moves the list under the pointer. Escape anywhere closes the list first, also when Safari left the focus outside it, or inside a dialog that Escape would close. A press outside the list or focus that leaves it closes it too. */
class EufyChoiceList {
    filter;
    card;
    changed;
    opening;
    /** The ticked choices, in the order of the list. */
    chosen = [];
    key = '';
    options = [];
    all = '';
    button;
    panel;
    /** `opening` runs as the list opens and closes the card's other list, also when no press outside it came first, as with a screen reader's activation. */
    constructor(filter, card, changed, opening) {
        this.filter = filter;
        this.card = card;
        this.changed = changed;
        this.opening = opening;
        this.button = filter.querySelector('.choice');
        this.panel = filter.querySelector('.choices');
        this.button.onclick = () => this.show(this.panel.hidden);
        this.panel.onchange = event => this.pick(event.target);
        // A press on blank room in the list can hand the focus to a container of the card, such as the Recordings dialog. That is no focus leaving the list: the press handler decides.
        filter.addEventListener('focusout', event => { const next = event.relatedTarget; if (next instanceof Node && !filter.contains(next) && !this.within(next))
            this.show(false); });
    }
    /** Offers these choices after All and names the ticked ones on the button. A list rebuilt under keyboard focus, for example when the day arrives, keeps the focus on the same choice, or on All. */
    update(options, all) {
        this.options = options;
        this.all = all;
        const key = JSON.stringify([all, options]);
        if (key !== this.key) {
            this.key = key;
            const focused = this.filter.getRootNode().activeElement, value = focused instanceof HTMLInputElement && this.panel.contains(focused) ? focused.value : undefined;
            this.panel.replaceChildren(...[['', all], ...options].map(([value, text]) => { const label = document.createElement('label'), box = document.createElement('input'); box.type = 'checkbox'; box.value = value; label.append(box, text); return label; }));
            if (value !== undefined)
                (this.boxes().find(box => box.value === value) ?? this.boxes()[0])?.focus({ preventScroll: true });
            this.place();
        }
        for (const box of this.boxes())
            box.checked = box.value === '' ? !this.chosen.length : this.chosen.includes(box.value);
        const names = new Map(options);
        this.button.querySelector('.choice-value').textContent = this.chosen.length ? this.chosen.map(value => names.get(value) ?? value).join(', ') : all;
    }
    boxes() { return Array.from(this.panel.querySelectorAll('input')); }
    /** A ticked or cleared choice changes the ticked choices. All clears them, and stays ticked while none is ticked. */
    pick(box) {
        const chosen = box.value === '' ? [] : this.options.map(([value]) => value).filter(value => value === box.value ? box.checked : this.chosen.includes(value)), changed = chosen.join() !== this.chosen.join();
        this.chosen = chosen;
        this.update(this.options, this.all);
        if (changed)
            this.changed();
    }
    /** Opens or closes the list. */
    show(open) {
        if (this.panel.hidden !== open)
            return;
        this.button.style.width = open ? `${this.button.getBoundingClientRect().width}px` : '';
        this.panel.hidden = !open;
        this.button.setAttribute('aria-expanded', String(open));
        if (open) {
            this.opening();
            this.place();
            document.addEventListener('pointerdown', this.outside, true);
            document.addEventListener('keydown', this.escape, true);
        }
        else {
            this.card.style.minHeight = '';
            document.removeEventListener('pointerdown', this.outside, true);
            document.removeEventListener('keydown', this.escape, true);
        }
    }
    /** Whether the card lies within this node, also across shadow roots. */
    within(node) { for (let n = this.filter.getRootNode().host; n; n = n instanceof ShadowRoot ? n.host : n.parentNode)
        if (n === node)
            return true; return false; }
    outside = (event) => { if (!event.composedPath().includes(this.filter))
        this.show(false); };
    escape = (event) => { if (event.key !== 'Escape')
        return; event.preventDefault(); event.stopPropagation(); this.show(false); this.button.focus(); };
    /** An open list stays within the card's content, also for a filter at the end of a row or in a narrow card. A card too short for it, for example without recordings, grows while the list is open, so the list neither covers the next card nor is cut off. */
    place() {
        const panel = this.panel, card = this.card;
        if (panel.hidden)
            return;
        card.style.minHeight = '';
        const style = getComputedStyle(card), box = card.getBoundingClientRect(), start = box.left + parseFloat(style.paddingLeft), end = box.right - parseFloat(style.paddingRight);
        panel.style.transform = '';
        panel.style.maxWidth = `${Math.max(0, end - start)}px`;
        const list = panel.getBoundingClientRect(), shift = list.right > end ? end - list.right : list.left < start ? start - list.left : 0;
        panel.style.transform = shift ? `translateX(${shift}px)` : '';
        const bottom = list.bottom + parseFloat(style.paddingBottom);
        if (bottom > box.bottom)
            card.style.minHeight = `${bottom - box.top}px`;
    }
}
/** Finite HomeBase browsing. No live sessions or polling. A load starts on a user action, with auto_load once per trigger, or with a recording link, which looks for its recording again for a few minutes at most (#432). */
export class EufyEventsCard extends HTMLElement {
    config = {};
    ha;
    records = [];
    days = new Set();
    page = 0;
    selected = -1;
    controller;
    job = Promise.resolve();
    active = false;
    /** The performance.now() time before which no job starts its request, so HA observes a cancelled socket first. A stop during the settle wait keeps it. */
    settleUntil = 0;
    urls = new Map();
    playback = new EufyRecordingPlayback();
    controls;
    diagnostics;
    /** Download diagnostics under the status, for an administrator after a day failed to load. It reports the integration entry of the first ticked camera, or of the first camera. The player has its own. */
    listDiagnostics;
    observer;
    /** Stops the work when the card is no longer rendered, for example in a hidden view, also with the player open. */
    rendered;
    /** #463: the camera filter. Its ticked cameras follow the cameras that stay available. */
    cameraList;
    /** #463: the type filter. Its ticked types start at the detection option. */
    typeList;
    /** The day load that has not set its recordings yet. A filter change meanwhile applies when they arrive. */
    pendingLoad;
    loadedDate = '';
    /** auto_load: an attach (the view opens) or page visibility trigger that has not loaded yet. It fires once the card is in view. */
    autoPending = false;
    inView = false;
    /** The date the card filled in itself, or that Today chose (#463). While the date input still holds it, an automatic load follows today. */
    autoDate = '';
    /** The status shows that no camera has available recordings. */
    empty = false;
    /** An outage armed auto_load since the last trigger. It arms at most once per trigger. */
    outageArmed = false;
    /** A preview loop runs for the rendered page. */
    previewing = false;
    /** The cameras the tiles were rendered for. */
    renderedCameras = '';
    /** #359: the card asks for a new load, after an error, a stop or an outage that cleared the day. With auto_load, Show recordings shows only then. */
    retry = false;
    /** The month the calendar finished loading, with its recording days or its error. */
    marked = '';
    /** #432: a recording link waits in the player for its recording. Closing the player then stops the load. */
    waiting = false;
    /** #432: a recording link opened the player before the previews loaded. Closing the player loads them. */
    linked = false;
    visibilityChanged = () => { if (document.visibilityState !== 'visible')
        this.stop();
    else {
        this.autoPending = true;
        this.outageArmed = false;
        this.followLink();
        this.autoLoad();
    } };
    leave = () => this.stop();
    q(selector) { return this.shadowRoot.querySelector(selector); }
    get text() { return EVENTS_TEXT[this.ha?.language?.startsWith('nl') ? 'nl' : 'en']; }
    cameras() { return Object.keys(this.ha?.states ?? {}).filter(id => id.startsWith('camera.') && this.ha.states[id].attributes.viewer_card && this.ha.states[id].attributes.capabilities?.recordings?.available !== false && (!this.config.entities || this.config.entities.includes(id))).sort(); }
    today() { return this.dayOf(new Date()); }
    dayOf(date) { return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
    name(id) { return this.ha?.states[id]?.attributes.friendly_name ?? id; }
    kind(type) { return DETECTION_TEXT[this.ha?.language?.startsWith('nl') ? 'nl' : 'en'][type] ?? type; }
    /** The detection types of a recording. A recognized person shows the names, such as Person: Peter (#372). */
    kinds(record) { return (record.detections ?? []).map(type => type === 'person' && record.persons?.length ? `${this.kind(type)}: ${record.persons.join(', ')}` : this.kind(type)).join(' · '); }
    /** A recording of a ticked camera that has one of the ticked types, such as Person or Vehicle (#463). */
    /** A ticked camera that is no longer available counts as unticked, as labels() makes it, also before labels() runs (#432). */
    filtered() { const available = this.cameras(), cameras = this.cameraList.chosen.filter(id => available.includes(id)), types = this.typeList.chosen; return this.records.filter(r => available.includes(r.entity_id) && (!cameras.length || cameras.includes(r.entity_id)) && (!types.length || types.some(type => r.detections?.includes(type) === true))); }
    static getStubConfig() { return {}; }
    getCardSize() { return 8; }
    getGridOptions() { return { columns: 12, rows: 'auto', min_columns: 6 }; }
    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        // Only static markup enters innerHTML; remote labels use textContent.
        this.shadowRoot.innerHTML = `<style>
      :host{display:block}*{box-sizing:border-box}[hidden]{display:none!important}ha-card{display:block;padding:20px;border-radius:16px;color:var(--primary-text-color,#152028);background:var(--card-background-color,#fff)}
      h2{font-size:21px;margin:0 0 16px}button,input,select{font:inherit;color:inherit}button{cursor:pointer;min-height:42px;padding:8px 13px;border:1px solid var(--divider-color,#d4dadd);border-radius:9px;background:var(--secondary-background-color,#f2f5f6)}button:disabled{opacity:.45;cursor:default}button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible,.status:focus-visible,.player-status:focus-visible{outline:3px solid var(--primary-color,#008c96);outline-offset:2px}
      .filters{display:flex;flex-wrap:wrap;align-items:end;gap:12px}.filters label,.choice-filter{display:grid;gap:5px;font-size:13px}/* A long camera name shortens its filter within the card instead of covering the type filter. */.choice-filter{min-width:0;max-width:100%;grid-template-columns:minmax(0,1fr)}.filters .date,.filters .choice,.month{min-height:42px;max-width:100%;padding:8px;border:1px solid var(--divider-color,#d4dadd);border-radius:8px;background:var(--card-background-color,#fff)}/* #370, #463: the camera and type filters draw their own arrow and match the date field, also in WebKit. */.filters .choice{-webkit-appearance:none;appearance:none;padding-right:30px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:right 17px center,right 12px center;background-size:5px 5px;background-repeat:no-repeat}/* An engine without :dir() keeps the arrow and its room on the right. */.filters .choice:dir(rtl){padding-right:8px;padding-left:30px;background-position:left 12px center,left 17px center}@media(forced-colors:active){.filters .choice{padding-right:8px;background-image:none}.filters .choice:dir(rtl){padding-left:8px}.choice:after{content:'▾'}}/* #463: each filter is a button that opens a list to tick. The list lies over the card below the button, within the card. */.choice{display:flex;align-items:center;gap:6px;text-align:start}/* A long choice ends in an ellipsis, the list shows it in full. */.filters .choice{max-width:min(100%,16em)}.choice-value{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.choice-filter{position:relative}.choices{position:absolute;top:calc(100% + 4px);inset-inline-start:0;z-index:2;display:grid;min-width:100%;width:max-content;max-height:min(60vh,360px);overflow:auto;overscroll-behavior:contain;padding:6px;border:1px solid var(--divider-color,#d4dadd);border-radius:8px;background:var(--card-background-color,#fff);box-shadow:0 6px 20px rgba(0,0,0,.2)}.filters .choices label{display:flex;align-items:center;gap:10px;min-height:40px;padding:6px 8px;border-radius:6px;cursor:pointer;font-size:14px;overflow-wrap:anywhere}.choices label:hover{background:var(--secondary-background-color,#f2f5f6)}.choices input{flex:none;width:18px;height:18px;margin:0;accent-color:var(--primary-color,#008c96)}.show{background:var(--primary-color,#008c96);color:var(--text-primary-color,#fff);border-color:transparent}.day-nav{display:flex;flex-wrap:wrap;align-items:end;gap:6px}.day-nav>button{width:42px;padding:0;font-size:22px;line-height:1}.day-nav>.day-today{width:auto;padding:8px 13px;font-size:inherit;line-height:normal}summary{cursor:pointer;padding:14px 0;width:max-content}.calendar{max-width:360px}.days{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;margin-top:10px}.day{padding:6px;position:relative}.day.marked:after{content:'•';position:absolute;bottom:0;left:0;right:0;color:var(--primary-color,#008c96)}.day.chosen{outline:2px solid var(--primary-color,#008c96)}.weekday{text-align:center;font-size:12px;opacity:.65}.legend,.status,.page-info{font-size:13px;color:var(--secondary-text-color,#56656b)}.status{margin:16px 0;min-height:18px}.list-diagnostics .diagnostic-controls{padding:0!important}.list-diagnostics .diagnostic-controls:has(.diagnostic-download:not([hidden])){padding-bottom:12px!important}.list-diagnostics .diagnostic-status:not(:empty){display:block;margin-top:6px}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:12px}/* #412: a button centers its content, so a tile keeps it at the top, and a taller tile does not move the previews of its row. Its column keeps a long camera name from widening the preview. */.event{position:relative;display:grid;grid-template-columns:minmax(0,1fr);align-content:start;padding:0;overflow:hidden;text-align:start;background:transparent}/* #400: a bell on the preview of a doorbell press. Outside .preview, which a loaded image replaces. */.ring-badge{position:absolute;top:8px;inset-inline-start:8px;z-index:1;display:grid;place-items:center;width:28px;height:28px;border:1px solid transparent;border-radius:50%;background:rgba(16,22,30,.72);color:#fff;pointer-events:none}.ring-badge svg{width:18px;height:18px;fill:currentColor}/* The text of a missing preview keeps clear of the bell. */.rung .preview{padding-inline:40px}.preview{display:grid;place-items:center;position:relative;overflow:hidden;width:100%;aspect-ratio:16/9;text-align:center;overflow-wrap:anywhere;background:var(--secondary-background-color,#e9eff0);font-size:12px;color:var(--secondary-text-color,#56656b)}.preview img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#10161e}/* A long unbroken name breaks within the tile instead of running out of view. */.meta{padding:10px;display:grid;grid-template-columns:minmax(0,1fr);gap:5px;overflow-wrap:anywhere}.camera-name{font-weight:600;font-size:14px}.event-time{font-size:13px;opacity:.8}.event-type{font-size:13px;font-weight:600;color:var(--secondary-text-color,#56656b)}.pagination{display:flex;gap:10px;justify-content:center;align-items:center;margin-top:18px}
      dialog{width:min(1000px,95vw);max-width:95vw;overscroll-behavior:contain;padding:0;border:0;border-radius:16px;background:var(--card-background-color,#fff);color:var(--primary-text-color,#152028)}dialog::backdrop{background:#000b}.player-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;flex-wrap:wrap}.player-title{font-weight:600}.player-actions{display:flex;gap:10px;margin-inline-start:auto}.player-status{padding:4px 16px 12px}.player-status:focus-visible{outline-offset:-3px}video{display:block;width:100%;max-height:65vh;background:#10161e}/* #432: Enable sound leads the player bar while the player had to start a recording muted. It stays off the video, where Safari draws its own buttons. */.player-actions{flex-wrap:wrap;justify-content:flex-end}.sound{display:flex;align-items:center;gap:6px;background:var(--primary-color,#008c96);color:var(--text-primary-color,#fff);border-color:transparent}.sound svg{flex:none;width:20px;height:20px;fill:currentColor}.player-nav{display:flex;gap:10px;justify-content:center;padding:14px}
      @media(max-width:450px){.ring-badge{top:6px;inset-inline-start:6px;width:24px;height:24px}.ring-badge svg{width:15px;height:15px}.rung .preview{padding-inline:32px}ha-card{padding:14px}.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.filters>.camera-filter{flex:1;min-width:130px}.filters>.camera-filter .choice{max-width:100%}.event-time,.event-type{font-size:11px}}
      /* #371: inside the camera card's Recordings dialog, which names the camera, the card has no heading, frame or camera filter. */
      :host([embedded]) ha-card{padding:0 16px 16px;border:0;border-radius:0;box-shadow:none;background:none}:host([embedded]) h2,:host([embedded]) .camera-filter{display:none}
    </style><ha-card><h2></h2><div class="filters"><div class="choice-filter camera-filter"><span id="camera-label" data-text="camera"></span><button class="choice camera" type="button" aria-expanded="false" aria-controls="cameras" aria-labelledby="camera-label camera-value"><span class="choice-value" id="camera-value"></span></button><div class="choices cameras" id="cameras" role="group" aria-labelledby="camera-label" hidden></div></div><div class="choice-filter type-filter"><span id="type-label" data-text="type"></span><button class="choice type" type="button" aria-expanded="false" aria-controls="types" aria-labelledby="type-label type-value"><span class="choice-value" id="type-value"></span></button><div class="choices types" id="types" role="group" aria-labelledby="type-label" hidden></div></div><div class="day-nav"><button class="day-prev">‹</button><label><span data-text="date"></span><input class="date" type="date"></label><button class="day-next">›</button><button class="day-today" data-text="today"></button></div><button class="show" data-text="show"></button></div><details><summary data-text="calendar"></summary><div class="calendar"><input class="month" type="month"><div class="days"></div><p class="legend"></p></div></details><div class="status" role="status" aria-live="polite" tabindex="-1"></div><div class="list-diagnostics"></div><div class="tiles"></div><div class="pagination" hidden><button class="page-prev" data-text="pagePrev"></button><span class="page-info"></span><button class="page-next" data-text="pageNext"></button></div></ha-card><dialog aria-labelledby="events-player-title"><div class="player-bar"><span class="player-title" id="events-player-title"></span><span class="player-actions"><button class="sound" type="button" hidden><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 9v6h4l5 5V4L7 9zm14 1.6 2.3-2.3 1.4 1.4-2.3 2.3 2.3 2.3-1.4 1.4-2.3-2.3-2.3 2.3-1.4-1.4 2.3-2.3-2.3-2.3 1.4-1.4z"/></svg><span data-text="sound"></span></button><button class="download" data-text="download" disabled></button><button class="close" data-text="close"></button></span></div><div class="player-status" role="status" aria-live="polite" tabindex="-1"></div><video playsinline controls hidden></video><div class="player-nav"><button class="previous" data-text="prev"></button><button class="next" data-text="next"></button></div></dialog>`;
        // The diagnostics below ask for the ticked camera at once, so the filters come first.
        this.cameraList = new EufyChoiceList(this.q('.camera-filter'), this.q('ha-card'), () => this.filterChanged(), () => this.typeList.show(false));
        this.typeList = new EufyChoiceList(this.q('.type-filter'), this.q('ha-card'), () => this.filterChanged(), () => this.cameraList.show(false));
        // A recording link that has not played a recording reports its camera, the only ticked one (#432).
        this.diagnostics = new EufyDiagnosticControl(this.q('dialog'), () => ({ ha: this.ha, entity: this.selected < 0 ? this.cameraList.chosen[0] : this.filtered()[this.selected]?.entity_id }));
        this.listDiagnostics = new EufyDiagnosticControl(this.q('.list-diagnostics'), () => ({ ha: this.ha, entity: this.cameraList.chosen[0] || this.cameras()[0] }));
        this.controls = new EufyRecordingControls(this.q('dialog'), () => this.ha?.language, () => {
            if (this.q('dialog').open) {
                const v = this.q('video');
                this.play(this.selected, { time: v.currentTime, paused: !v.hidden && v.paused });
            }
        });
        const date = this.autoDate = this.today();
        this.q('.date').value = date;
        this.q('.month').value = date.slice(0, 7);
        this.q('.show').onclick = () => this.load();
        this.q('.date').onchange = () => this.setDate(this.q('.date').value);
        this.q('.day-prev').onclick = () => this.step(-1);
        this.q('.day-next').onclick = () => this.step(1);
        // #463: Today returns to the browser's today and loads it, like a date change. With auto_load the card then follows today again.
        // It turns itself off, so under keyboard focus it hands the focus to the status, which shows the load first.
        this.q('.day-today').onclick = () => { if (!this.cameras().length)
            return; const today = this.today(); this.autoDate = today; this.q('.status').textContent = this.text.loading; this.setDate(today); };
        this.q('details').ontoggle = () => { if (this.q('details').open)
            this.loadCalendar(); };
        this.q('.month').onchange = () => this.loadCalendar();
        this.q('.page-prev').onclick = () => { this.page--; this.run(signal => this.renderEvents(signal)); };
        this.q('.page-next').onclick = () => { this.page++; this.run(signal => this.renderEvents(signal)); };
        this.q('.previous').onclick = () => this.play(this.selected - 1);
        this.q('.next').onclick = () => this.play(this.selected + 1);
        this.q('.player-bar .close').onclick = () => this.closed();
        this.q('.download').onclick = () => {
            if (!this.playback.download())
                this.q('.player-status').textContent = this.text.downloadExpired;
        };
        this.q('dialog').addEventListener('cancel', e => { e.preventDefault(); this.closed(); });
        // #432: Enable sound shows while the player had to start a recording muted. A tap turns the sound on. The button then hides, so its focus moves to the video.
        this.q('video').addEventListener('volumechange', () => this.soundButton());
        // While a failed playback releases, the sound is already on and the failure follows, so a tap waits for it with the focus on the button.
        this.q('.sound').onclick = () => { if (!this.playback.current)
            return; const focused = this.shadowRoot.activeElement === this.q('.sound'); this.playback.unmute(); if (focused)
            this.q('video').focus({ preventScroll: true }); this.soundButton(); };
        this.labels();
        this.q('.status').textContent = this.text.hint;
    }
    setConfig(config) {
        if (config.entities && (!Array.isArray(config.entities) || config.entities.length > 100 || config.entities.some(id => !/^camera\.[a-z0-9_]+$/.test(id))))
            throw new Error('Select Eufy Viewer camera entities');
        if (config.auto_load !== undefined && typeof config.auto_load !== 'boolean')
            throw new Error('auto_load must be true or false');
        if (config.detection !== undefined && !(Array.isArray(config.detection) ? config.detection.every(detectionValue) : detectionValue(config.detection)))
            throw new Error('detection must be a detection type such as person or motion, or a list of them');
        // A detection option with other types chooses them and shows the loaded day with them. Other edits keep the chosen types.
        const detection = chosenTypes(config.detection), changed = detection.join() !== chosenTypes(this.config.detection).join();
        this.stop();
        this.config = { ...config };
        if (changed) {
            this.typeList.chosen = detection;
            this.page = 0;
        }
        // An attached card that never loaded and has no automatic load armed, for example after an edit that adds auto_load, keeps Show recordings.
        if (this.isConnected && !this.autoPending && !this.loadedDate)
            this.retry = true;
        this.labels();
        if (changed && this.records.length)
            this.run(signal => this.renderEvents(signal));
    }
    set hass(value) {
        if (this.ha?.connection !== value.connection) {
            this.stop();
            this.ha?.connection.removeEventListener('disconnected', this.leave);
            if (this.isConnected)
                value.connection.addEventListener('disconnected', this.leave);
        }
        const previous = this.cameras();
        this.ha = value;
        const current = this.cameras(), removed = previous.some(id => !current.includes(id)), interrupted = removed && (this.active && !this.controller?.signal.aborted && !this.q('dialog').open || this.linkPending());
        if (removed)
            this.stop(false);
        // Cameras that all disappear, for example while the bridge restarts, clear the results. auto_load loads again when they return, once per trigger.
        if (previous.length && !current.length && this.isConnected && !this.autoPending && !this.outageArmed) {
            this.autoPending = true;
            this.outageArmed = true;
        }
        this.labels();
        // Loaded tiles follow a camera that leaves or returns without a request, and an open recording closes, so a tap plays the tapped recording.
        // A camera that leaves has stopped the running work, and closing the player stops its playback. A camera that returns leaves a preview or calendar load running. A running preview loop renders the list again when it ends.
        // A recording link that still waits keeps waiting for a camera that returns, and one that played loads its skipped previews as the player closes (#432).
        if (previous.join() !== current.join() && this.records.length && !this.waiting) {
            const playing = this.q('dialog').open;
            if (playing)
                this.closed();
            if (removed || playing || !this.previewing) {
                this.renderList();
                if (interrupted)
                    this.q('.status').textContent = this.text.stopped;
            }
        }
        // A link waits for its camera, for example while the bridge restarts as the app opens.
        this.followLink();
        this.autoLoad();
    }
    connectedCallback() {
        this.controls.connect();
        document.addEventListener('visibilitychange', this.visibilityChanged);
        window.addEventListener('pagehide', this.leave);
        this.ha?.connection.addEventListener('disconnected', this.leave);
        // Attaching the card, for example when the view opens, arms auto_load. The observer's report fires it once the card is in view. Scrolling back into view is not a trigger of its own.
        this.autoPending = true;
        this.outageArmed = false;
        this.inView = false;
        // Out of view, the card stops its work, except an open player: the modal stays on screen while the page scrolls under it.
        this.observer = new IntersectionObserver(entries => { this.inView = entries[entries.length - 1]?.isIntersecting === true; if (this.inView)
            this.autoLoad();
        else if (!this.q('dialog').open)
            this.stop(); });
        this.observer.observe(this);
        // A card that is no longer rendered also closes its filter lists. A rendered card places an open list after the resize, outside the observer callback.
        // A card that becomes rendered can take a recording link (#432).
        this.rendered = new ResizeObserver(() => { if (!this.getClientRects().length) {
            this.closeLists();
            this.stop();
        }
        else
            requestAnimationFrame(() => { this.cameraList.place(); this.typeList.place(); this.followLink(); }); });
        this.rendered.observe(this);
        // #432: a recording link opens the view, or Home Assistant navigates to it while the view is open.
        window.addEventListener('location-changed', this.addressChanged);
        window.addEventListener('popstate', this.addressChanged);
        this.followLink();
    }
    disconnectedCallback() { this.closeLists(); this.autoPending = false; this.inView = false; this.controls.disconnect(); this.stop(); this.observer?.disconnect(); this.rendered?.disconnect(); document.removeEventListener('visibilitychange', this.visibilityChanged); window.removeEventListener('pagehide', this.leave); window.removeEventListener('location-changed', this.addressChanged); window.removeEventListener('popstate', this.addressChanged); this.ha?.connection.removeEventListener('disconnected', this.leave); }
    labels() {
        this.controls.update();
        for (const element of Array.from(this.shadowRoot.querySelectorAll('[data-text]')))
            element.textContent = this.text[element.dataset.text];
        this.q('.download').title = this.text.downloadTitle;
        this.q('h2').textContent = this.config.title || this.text.title;
        this.q('.month').setAttribute('aria-label', this.text.month);
        for (const [selector, key] of [['.day-prev', 'dayPrev'], ['.day-next', 'dayNext']]) {
            const button = this.q(selector);
            button.setAttribute('aria-label', this.text[key]);
            button.title = this.text[key];
        }
        // A camera that leaves also leaves the camera filter. With no ticked camera left, the filter shows all cameras again.
        const cameras = this.cameras();
        this.cameraList.chosen = this.cameraList.chosen.filter(id => cameras.includes(id));
        this.cameraList.update(cameras.map(id => [id, this.name(id)]), this.text.all);
        this.q('.show').disabled = !cameras.length;
        // Home Assistant sets the config before hass, so the card can start without cameras. Their arrival restores the hint. An outage that clears a loaded day offers Show recordings.
        if (!cameras.length) {
            if (this.loadedDate)
                this.offer(true);
            this.stop();
            this.listDiagnostics.update(false);
            this.empty = true;
            this.records = [];
            this.q('.tiles').replaceChildren();
            this.q('.pagination').hidden = true;
            this.q('.status').textContent = this.ha?.language?.startsWith('nl') ? 'Geen camera met beschikbare opnames. Bekijk de camerakaart voor de reden.' : 'No camera with available recordings. See the camera card for the reason.';
        }
        else if (this.empty) {
            this.empty = false;
            this.q('.status').textContent = this.text.hint;
        }
        // After the status text, so an arrow that hands its focus to the status hands it the current text.
        this.dayButtons();
        this.offer(this.retry);
        this.types();
        // The muted status follows the language (#432).
        this.soundButton();
    }
    /** A camera or type filter change shows the loaded day with it. While a day loads, the load applies it. */
    filterChanged() { this.page = 0; if (this.pendingLoad && !this.pendingLoad.signal.aborted)
        return; this.run(signal => this.renderEvents(signal)); }
    /** The type filter offers the types of the loaded day and the ticked types. Motion includes the recordings without a notification (#412). */
    types() {
        const present = new Set(this.records.flatMap(r => r.detections ?? []));
        this.typeList.update(DETECTIONS.filter(type => present.has(type) || this.typeList.chosen.includes(type)).map(type => [type, this.kind(type)]), this.text.allTypes);
    }
    closeLists() { this.cameraList.show(false); this.typeList.show(false); }
    /** auto_load loads the chosen day once per trigger, without a tap. A day the card filled in itself follows today. A camera that is unavailable when the view opens loads once it becomes available while the view stays open. */
    autoLoad() {
        if (!this.autoPending)
            return;
        if (this.config.auto_load !== true) {
            this.autoPending = false;
            return;
        }
        if (!this.inView || !this.isConnected || document.visibilityState !== 'visible' || !this.cameras().length)
            return;
        this.autoPending = false;
        const input = this.q('.date'), date = this.today();
        if (input.value === this.autoDate && date !== this.autoDate) {
            input.value = this.autoDate = date;
            this.syncCalendar(date);
        }
        this.load();
    }
    /** A focused video that hides hands its focus to the player status, for example after Enable sound and a failure (#432). A closing player closes its dialog first, which returns the focus to where it came from. */
    clearVideo() { const v = this.q('video'), focused = this.shadowRoot.activeElement === v; v.pause(); v.removeAttribute('src'); v.load(); v.hidden = true; this.playback.clear(); this.soundButton(); if (focused && this.q('dialog').open)
        this.q('.player-status').focus({ preventScroll: true }); this.controls.update(undefined, false); this.saveable(false); }
    /** #432: Enable sound, while the shown recording plays muted because the browser refused to start it with sound. The player status says so, also to a screen reader, unless it has other news. A focused button that hides hands its focus to the status, as Show recordings does. */
    soundButton() {
        // A shown video without a current playback is a failure on its way: the playback cleared itself, and the card's clearVideo() follows once the status names the failure. Until then nothing changes, also at a hass update.
        const video = this.q('video');
        if (!video.hidden && !this.playback.current)
            return;
        const muted = !video.hidden && this.playback.autoMuted, status = this.q('.player-status'), button = this.q('.sound');
        // The muted text of either language, so a language change while muted neither keeps nor doubles it.
        const shown = Object.values(EVENTS_TEXT).some(text => text.muted === status.textContent);
        // The text changes only when it differs, so the live region does not repeat it at each hass update. It changes before a focus hand-off lands on the status.
        const text = muted && (!status.textContent || shown) ? this.text.muted : !muted && shown ? '' : status.textContent;
        if (status.textContent !== text)
            status.textContent = text;
        if (!muted && !button.hidden && this.shadowRoot.activeElement === button) {
            button.hidden = true;
            status.focus({ preventScroll: true });
        }
        button.hidden = !muted;
    }
    /** #387: Download works only while a prepared recording plays. */
    saveable(on) { const focused = this.shadowRoot.activeElement; this.q('.download').disabled = !(on && this.playback.downloadable); this.keepPlayerFocus(focused); }
    /** A player button that turned off while focused hands the focus to the player status, as the day buttons do with the list status. It stays in the dialog, and a repeated key press does nothing. */
    keepPlayerFocus(focused) { if (focused instanceof HTMLButtonElement && focused.disabled)
        this.q('.player-status').focus({ preventScroll: true }); }
    /** Closing the player while a recording link waits for its recording stops that load, and drops the list of its earlier check, which the card never showed (#432). */
    closePlayer() { const waiting = this.waiting; this.waiting = false; this.controller?.abort(); const dialog = this.q('dialog'); if (dialog.open)
        dialog.close(); this.clearVideo(); if (waiting) {
        this.records = [];
        this.types();
        this.q('.status').textContent = this.text.stopped;
        this.offer(true);
    } }
    /** Close or Escape in the player. After a recording link, the previews it skipped load (#432). */
    closed() { const linked = this.linked && this.filtered().length > 0; this.linked = false; this.closePlayer(); if (linked)
        this.run(signal => this.renderEvents(signal)); }
    /** #432: a recording link still waits, or its day's previews wait for the player to close. */
    linkPending() { return this.waiting || this.linked && this.filtered().length > 0; }
    /** Ends the current work. Without all, it keeps the previews of loaded recordings whose camera is still available. A pending recording link counts as interrupted work, so the card offers Show recordings (#432). */
    stop(all = true) { const interrupted = this.active || this.linkPending(); this.linked = false; this.closePlayer(); const cameras = this.cameras(); for (const [id, url] of this.urls)
        if (all || !this.records.some(r => r.id === id && cameras.includes(r.entity_id))) {
            URL.revokeObjectURL(url);
            this.urls.delete(id);
        } if (interrupted) {
        this.q('.status').textContent = this.text.stopped;
        this.offer(true);
    } }
    run(action, wait = 0) {
        const settling = this.active;
        this.controller?.abort();
        this.clearVideo();
        const controller = this.controller = new AbortController();
        this.active = true;
        this.job = this.job.catch(() => { }).then(async () => {
            try {
                // Let HA observe our cancelled socket before starting another P2P operation. Every later job honours the settle, so a stop during this wait does not shorten it. A day arrow also waits for another click.
                if (settling)
                    this.settleUntil = Math.max(this.settleUntil, performance.now() + 750);
                const delay = Math.max(wait, this.settleUntil - performance.now());
                // Any abort ends this job's wait at once. A newer action waits itself.
                if (delay > 0 && !controller.signal.aborted)
                    await new Promise(resolve => { const timer = setTimeout(resolve, delay); controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(undefined); }, { once: true }); });
                // An early return still reaches finally, so a job cancelled while it waits does not leave active set.
                if (controller.signal.aborted || !this.isConnected || document.visibilityState !== 'visible')
                    return;
                await action(controller.signal);
            }
            catch (error) {
                if (!controller.signal.aborted) {
                    const message = this.failure(error), status = this.q('.player-status');
                    this.q('.status').textContent = message;
                    if (status.textContent !== message)
                        status.textContent = message;
                }
            }
            finally {
                if (this.controller === controller)
                    this.active = false;
            }
        });
    }
    /** Maps an error to its text. An expired recording link or an unknown failure asks to load the date again, so it offers Show recordings (#359). */
    failure(error) { this.diagnostics.update(); if (!this.q('dialog').open)
        this.listDiagnostics.update(); if (error instanceof RecordingCodecError && recordingMode() === "native")
        return this.controls.codecError(); const code = error instanceof Error ? error.message : ''; const text = code === 'recording_storage_unavailable' ? this.text.storage : code === 'live_busy' ? this.text.live : code === 'live_stopping' ? this.text.stopping : code === 'recording_busy' ? this.text.busy : code === 'recording_expired' ? this.text.expired : code === 'history_incomplete' ? this.text.incomplete : this.text.error; if (text === this.text.expired || text === this.text.error)
        this.offer(true); return text; }
    async fetch(path, signal) { signal.throwIfAborted(); const response = await this.ha.fetchWithAuth(path, { signal }); if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error);
    } return response; }
    query() { return `/api/eufy_viewer/events?entities=${encodeURIComponent(this.cameras().join(','))}`; }
    /** Loads the chosen day. A wait, for a day arrow, sends the request after it. A recording link plays its recording in the open player, and loads the day again while that recording is not there yet (#432). */
    load(wait = 0, link) {
        if (!this.cameras().length) {
            this.dayButtons();
            return;
        }
        this.linked = false;
        this.closePlayer();
        this.records = [];
        this.page = 0;
        this.q('.tiles').replaceChildren();
        this.q('.pagination').hidden = true;
        this.listDiagnostics.update(false);
        for (const url of this.urls.values())
            URL.revokeObjectURL(url);
        this.urls.clear();
        this.loadedDate = this.q('.date').value;
        const date = this.loadedDate;
        // An arrow, or an auto_load card whose Show recordings may hide, shows the loading status at once, before a control hands its focus to it.
        if (wait || this.config.auto_load === true)
            this.q('.status').textContent = this.text.loading;
        this.dayButtons();
        this.offer(false);
        this.run(async (signal) => {
            try {
                this.q('.status').textContent = this.text.loading;
                for (;;) {
                    this.records = await this.dayList(date, signal);
                    this.types();
                    if (!link)
                        break;
                    // #432: the recording plays at once. The day's previews load when the player closes, also after no recording was found.
                    // After the wait, or once the camera has a later recording, no recording of the moment can still appear. Without one, the nearest recording plays.
                    const settled = Date.now() >= link.until || this.linkLater(link);
                    let index = this.linkIndex(link, settled);
                    // A moment just after midnight can belong to a recording that started the day before, when the camera has none on this day that started before the moment.
                    if (index < 0 && link.before && this.linkCandidate(link) < 0) {
                        const records = this.records, [near, gap] = settled ? this.linkNearest(link) : [-1, Infinity];
                        this.records = await this.dayList(link.before, signal);
                        index = this.linkIndex(link, settled);
                        // The day before wins only with a nearer recording. A tie goes to the later one, on this day.
                        if (index < 0 && settled) {
                            const [earlier, distance] = this.linkNearest(link);
                            if (distance < gap)
                                index = earlier;
                        }
                        if (index >= 0) {
                            this.q('.date').value = this.loadedDate = link.before;
                            this.syncCalendar(link.before);
                            this.dayButtons();
                            this.types();
                        }
                        else {
                            this.records = records;
                            index = near;
                        }
                    }
                    else if (index < 0 && settled)
                        index = this.linkNearest(link)[0];
                    if (index >= 0 || settled) {
                        this.waiting = false;
                        this.linked = true;
                        this.renderList();
                        if (index >= 0)
                            this.play(index);
                        else
                            this.q('.player-status').textContent = this.text.notFound;
                        return;
                    }
                    this.q('.player-status').textContent = this.text.waiting;
                    await new Promise(resolve => { const timer = setTimeout(resolve, LINK_RETRY); signal.addEventListener('abort', () => { clearTimeout(timer); resolve(undefined); }, { once: true }); });
                    signal.throwIfAborted();
                }
                // A failed load leaves no recordings, also after an earlier list of a recording link (#432).
            }
            catch (error) {
                if (!signal.aborted) {
                    this.waiting = false;
                    this.records = [];
                    this.types();
                    this.offer(true);
                }
                throw error;
            }
            finally {
                if (this.pendingLoad?.signal === signal)
                    this.pendingLoad = undefined;
            }
            await this.renderEvents(signal);
        }, wait);
        this.pendingLoad = this.controller;
    }
    /** The recordings of one day, or history_incomplete when the bridge could not confirm the whole day. */
    async dayList(date, signal) {
        const data = await (await this.fetch(`${this.query()}&date=${date}`, signal)).json();
        signal.throwIfAborted();
        if (data.complete !== true || !Array.isArray(data.recordings) || data.recordings.length > 10000 || data.recordings.some((r) => !this.cameras().includes(r.entity_id) || !/^[a-f0-9]{32}$/.test(r.id) || typeof r.start !== 'string' || typeof r.end !== 'string'))
            throw new Error('history_incomplete');
        // #412: a recording without a known notification type shows and filters as Motion, the generic type, so every tile has a type line.
        return data.recordings.map((r) => { const known = Array.isArray(r.detections) ? r.detections.filter(type => DETECTIONS.includes(type)) : [], detections = known.length ? known : ['motion']; return { ...r, detections, persons: detections.includes('person') && Array.isArray(r.persons) ? r.persons.filter(name => typeof name === 'string' && PERSON_NAME.test(name)) : [] }; });
    }
    /** #432: an address of the view with `eufy_play`, a camera's serial or entity, and `eufy_at`, a moment with Z or an offset, opens the recording of that moment, for example from a phone alert.
     * The first rendered card that shows the camera takes the link and removes it from the address, so a reload or a second card does not open it again. The card inside the camera card leaves it.
     * A link without a valid moment, or without `eufy_at`, changes nothing else, and the status names the problem. */
    followLink = () => {
        if (!location.search.includes('eufy_play') || !this.isConnected || !this.getClientRects().length || !this.ha || this.hasAttribute('embedded') || document.visibilityState !== 'visible')
            return;
        const url = new URL(location.href), camera = url.searchParams.get('eufy_play'), at = url.searchParams.get('eufy_at');
        const entity = camera ? this.cameras().find(id => id === camera || this.ha.states[id].attributes.serial === camera) : undefined;
        if (!entity)
            return;
        url.searchParams.delete('eufy_play');
        url.searchParams.delete('eufy_at');
        history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
        const moment = linkMoment(at ?? '');
        if (Number.isFinite(moment))
            this.openLink(entity, moment);
        else
            this.q('.status').textContent = this.text.linkTime;
    };
    /** Home Assistant announces a new address before it shows the new view, while the cards of the view it leaves are still rendered. The link waits a frame, by which time those cards are gone. */
    addressChanged = () => { requestAnimationFrame(this.followLink); };
    /** Opens the player for the recording of a link, and shows its day with only its camera ticked and all types. A recording that is not there yet is looked for again until LINK_WAIT after its moment, or after now for a moment still to come. */
    openLink(entity, moment) {
        // No earlier recording stays selected, so the playback mode select replays nothing while the link waits.
        this.closeLists();
        this.autoPending = false;
        this.selected = -1;
        this.cameraList.chosen = [entity];
        this.typeList.chosen = [];
        this.labels();
        const local = wallClock(moment, this.ha?.config?.time_zone), day = local.slice(0, 10), [year, month, date] = day.split('-').map(Number), before = new Date(2000, 0, 1, 12);
        before.setFullYear(year, month - 1, date - 1);
        this.q('.date').value = day;
        this.syncCalendar(day);
        this.load(0, { entity, wall: wall(local), until: Math.min(moment, Date.now()) + LINK_WAIT, before: wall(local) - wall(`${day}T00:00:00`) < LINK_WAIT ? this.dayOf(before) : undefined });
        // After the load, which closes an open player first. The player names the camera and the moment until the recording plays.
        this.diagnostics.update(false);
        const dialog = this.q('dialog');
        if (!dialog.open)
            dialog.showModal();
        this.q('.player-title').textContent = `${this.name(entity)} · ${local.replace('T', ' ')}`;
        this.q('.player-status').textContent = this.text.loading;
        this.q('.previous').disabled = this.q('.next').disabled = true;
        this.waiting = true;
    }
    /** #432: the newest shown recording of the link's camera that started at most LINK_EARLY after its moment, or -1. */
    linkCandidate(link) {
        const records = this.filtered();
        let found = -1;
        records.forEach((record, index) => { const start = wall(record.start); if (record.entity_id === link.entity && start <= link.wall + LINK_EARLY && (found < 0 || start > wall(records[found].start)))
            found = index; });
        return found;
    }
    /** #432: the index among the shown recordings of the link's recording, or -1. While the camera may still record the moment, the candidate must last until it, because one that ended before it is the recording before. Once settled, LINK_LATE applies, as for the detection types. */
    linkIndex(link, settled) {
        const found = this.linkCandidate(link);
        if (found < 0)
            return -1;
        const record = this.filtered()[found];
        return link.wall <= Math.max(wall(record.start), wall(record.end)) + (settled ? LINK_LATE : LINK_EARLY) ? found : -1;
    }
    /** #432: the camera has a shown recording that started more than LINK_EARLY after the link's moment. A camera records one clip at a time, so a recording of the moment would be on the HomeBase as well. */
    linkLater(link) { return this.filtered().some(record => record.entity_id === link.entity && wall(record.start) > link.wall + LINK_EARLY); }
    /** #432: the shown recording of the link's camera nearest to its moment, at most LINK_NEAR away, with that distance, or -1. A tie goes to the later recording. */
    linkNearest(link) {
        const records = this.filtered();
        let found = -1, gap = Infinity;
        records.forEach((record, index) => { if (record.entity_id !== link.entity)
            return; const start = wall(record.start), distance = Math.max(start - link.wall, link.wall - Math.max(start, wall(record.end)), 0); if (distance <= LINK_NEAR && (distance < gap || distance === gap && start > wall(records[found].start))) {
            found = index;
            gap = distance;
        } });
        return [found, gap];
    }
    /** #358: steps one local calendar day from the chosen day, never past the browser's today. Noon keeps the step clear of a daylight saving change, and setFullYear keeps years below 100. */
    step(delta) {
        if (!this.cameras().length)
            return;
        const [year, month, day] = (this.q('.date').value || this.today()).split('-').map(Number), date = new Date(2000, 0, 1, 12);
        date.setFullYear(year, month - 1, day + delta);
        const next = this.dayOf(date);
        if (date.getFullYear() < 1 || (delta > 0 && this.later(next, this.today())))
            return;
        this.setDate(next, DAY_STEP_WAIT);
    }
    /** A day from the date input or an arrow: the month and an open calendar follow it, then the day loads. A tap in the calendar marks its day itself. */
    setDate(value, wait = 0) { this.q('.date').value = value; this.syncCalendar(value); this.load(wait); }
    /** The month input follows the chosen day. An open calendar marks the day while it shows the recording days of its month. Otherwise it closes, and opening it again loads them. */
    syncCalendar(value) {
        const details = this.q('details'), month = this.q('.month');
        if (month.value !== value.slice(0, 7)) {
            month.value = value.slice(0, 7);
            details.open = false;
        }
        else if (details.open) {
            if (this.marked === month.value)
                this.renderCalendar();
            else
                details.open = false;
        }
    }
    /** Whether day a comes after day b. A year can have more than four digits. */
    later(a, b) { return a.length !== b.length ? a.length > b.length : a > b; }
    /** #358: the day arrows need a camera. The next day stops at the browser's today, the previous day at the year 1. Today is off on that day (#463). */
    dayButtons() {
        const none = !this.cameras().length, date = this.q('.date').value, prev = this.q('.day-prev'), next = this.q('.day-next'), today = this.q('.day-today'), focused = this.shadowRoot.activeElement;
        prev.disabled = none || date === '0001-01-01';
        next.disabled = none || !date || !this.later(this.today(), date);
        today.disabled = none || date === this.today();
        if ([prev, next, today].some(button => button.disabled && focused === button))
            this.keepFocus();
    }
    /** Show recordings that hides itself, or a day arrow that disables itself, under keyboard focus hands the focus to the status, which has no key actions and announces the result. */
    keepFocus() { this.q('.status').focus({ preventScroll: true }); }
    /** #359: with auto_load, Show recordings is hidden while a load runs and after it succeeded, and shows when the card asks for a new load. */
    offer(retry) {
        this.retry = retry;
        const show = this.q('.show'), hide = this.config.auto_load === true && !retry;
        if (hide && this.shadowRoot.activeElement === show)
            this.keepFocus();
        show.hidden = hide;
    }
    loadCalendar() {
        if (!this.cameras().length)
            return;
        const month = this.q('.month').value;
        // The calendar cancels a day list that has not arrived, or previews still loading. Show recordings continues them.
        if (this.pendingLoad && !this.pendingLoad.signal.aborted) {
            this.q('.status').textContent = this.text.stopped;
            this.offer(true);
        }
        else if (this.previewing)
            this.offer(true);
        this.marked = '';
        this.run(async (signal) => {
            this.days.clear();
            this.renderCalendar();
            this.q('.legend').textContent = this.text.loading;
            try {
                const data = await (await this.fetch(`${this.query()}&month=${month}`, signal)).json();
                signal.throwIfAborted();
                if (!Array.isArray(data.days) || data.days.length > 31)
                    throw new Error();
                this.days = new Set(data.days);
                this.marked = month;
                this.renderCalendar();
                this.q('.legend').textContent = this.text.calendarHint;
            }
            catch (error) {
                if (!signal.aborted) {
                    this.marked = month;
                    this.q('.legend').textContent = this.text.calendarError;
                }
            }
        });
    }
    renderCalendar() {
        const month = this.q('.month').value, start = new Date(`${month}-01T12:00:00`), root = this.q('.days');
        root.replaceChildren();
        if (!Number.isFinite(start.valueOf()))
            return;
        for (let i = 0; i < 7; i++) {
            const label = document.createElement('span');
            label.className = 'weekday';
            label.textContent = new Date(2026, 8, 7 + i).toLocaleDateString(this.ha?.language, { weekday: 'narrow' });
            root.append(label);
        }
        for (let i = 0; i < (start.getDay() + 6) % 7; i++)
            root.append(document.createElement('span'));
        const count = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
        for (let n = 1; n <= count; n++) {
            const day = `${month}-${String(n).padStart(2, '0')}`, button = document.createElement('button');
            button.className = 'day' + (this.days.has(day) ? ' marked' : '') + (this.q('.date').value === day ? ' chosen' : '');
            button.textContent = String(n);
            button.setAttribute('aria-label', day + (this.days.has(day) ? ` · ${this.text.results}` : ''));
            button.onclick = () => { this.q('.date').value = day; this.renderCalendar(); this.load(); };
            root.append(button);
        }
    }
    /** Renders the current page from the loaded recordings without a request, with the cached previews. It returns the previews still to fetch. */
    renderList() {
        const records = this.filtered(), root = this.q('.tiles');
        root.replaceChildren();
        this.renderedCameras = this.cameras().join();
        this.page = Math.max(0, Math.min(this.page, Math.ceil(records.length / 12) - 1));
        this.q('.status').textContent = records.length ? `${records.length} ${this.text.results} · ${this.loadedDate} · ${this.text.time}` : this.typeList.chosen.length && this.records.length ? this.typeList.chosen.length > 1 ? this.text.noneTypes : this.text.noneType : this.text.none;
        this.q('.pagination').hidden = records.length <= 12;
        this.q('.page-info').textContent = `${this.page + 1} / ${Math.max(1, Math.ceil(records.length / 12))}`;
        this.q('.page-prev').disabled = this.page === 0;
        this.q('.page-next').disabled = (this.page + 1) * 12 >= records.length;
        const pending = [];
        for (const record of records.slice(this.page * 12, (this.page + 1) * 12)) {
            const button = document.createElement('button');
            button.className = 'event';
            const preview = document.createElement('span');
            preview.className = 'preview';
            if (!record.thumbnail)
                preview.textContent = this.text.noThumb;
            const meta = document.createElement('span');
            meta.className = 'meta';
            const name = document.createElement('span');
            name.className = 'camera-name';
            name.textContent = this.name(record.entity_id);
            const time = document.createElement('span');
            time.className = 'event-time';
            time.textContent = `▶ ${record.start.slice(11)} – ${record.end.slice(11)}`;
            meta.append(name, time);
            if (record.detections?.length) {
                const type = document.createElement('span');
                type.className = 'event-type';
                type.textContent = this.kinds(record);
                meta.append(type);
            }
            button.append(preview, meta);
            if (record.detections?.includes('ring')) {
                button.classList.add('rung');
                button.append(ringBadge());
            }
            button.onclick = () => this.play(this.filtered().indexOf(record));
            root.append(button);
            const url = this.urls.get(record.id);
            if (url) {
                const image = document.createElement('img');
                image.alt = '';
                image.src = url;
                preview.replaceChildren(image);
            }
            else if (record.thumbnail)
                pending.push({ record, preview });
        }
        return pending;
    }
    async renderEvents(signal) {
        this.previewing = true;
        try {
            for (const { record, preview } of this.renderList()) {
                signal.throwIfAborted();
                try {
                    let url = this.urls.get(record.id);
                    if (!url) {
                        const response = await this.fetch(`/api/eufy_viewer/recordings/${record.entity_id}/${record.id}/thumbnail`, signal);
                        if (!response.headers.get('content-type')?.startsWith('image/jpeg')) {
                            preview.textContent = this.text.noThumb;
                            continue;
                        }
                        const blob = await response.blob();
                        signal.throwIfAborted();
                        if (!blob.size || blob.size > 2 * 1024 * 1024) {
                            preview.textContent = this.text.noThumb;
                            continue;
                        }
                        url = URL.createObjectURL(blob);
                        this.urls.set(record.id, url);
                        while (this.urls.size > 24) {
                            const first = this.urls.keys().next().value;
                            URL.revokeObjectURL(this.urls.get(first));
                            this.urls.delete(first);
                        }
                    }
                    const image = document.createElement('img');
                    image.alt = '';
                    image.src = url;
                    preview.replaceChildren(image);
                }
                catch (error) {
                    if (signal.aborted)
                        throw error;
                    if (error instanceof Error && error.message === 'recording_expired')
                        this.offer(true);
                    preview.textContent = this.text.noThumb;
                }
            }
        }
        finally {
            this.previewing = false;
            // Cameras that changed while the previews loaded: the tiles follow without a request. A stop keeps its status, a newer job sets its own.
            if (this.records.length && this.renderedCameras !== this.cameras().join()) {
                const status = this.q('.status').textContent;
                this.renderList();
                if (signal.aborted && this.controller?.signal.aborted && status === this.text.stopped)
                    this.q('.status').textContent = status;
            }
        }
    }
    play(index, restore) {
        const records = this.filtered(), record = records[index];
        if (!record || !this.cameras().includes(record.entity_id))
            return;
        this.selected = index;
        // Each recording starts without the diagnostics of an earlier failure, as each day load does.
        this.diagnostics.update(false);
        const dialog = this.q('dialog');
        if (!dialog.open)
            dialog.showModal();
        this.q('.player-title').textContent = [this.name(record.entity_id), record.start.replace('T', ' '), this.kinds(record)].filter(Boolean).join(' · ');
        // The status reads the new state before a focus hand-off lands on it.
        const focused = this.shadowRoot.activeElement;
        this.q('.player-status').textContent = this.text.preparing;
        this.q('.previous').disabled = index <= 0;
        this.q('.next').disabled = index >= records.length - 1;
        this.keepPlayerFocus(focused);
        this.run(async (signal) => {
            this.q('.player-status').textContent = this.text.preparing;
            // A codec recovery after the first frame prepares the clip again after this job has ended. It holds active until it ends or the player closes.
            let recovering = false;
            signal.addEventListener('abort', () => { if (recovering)
                this.active = false; }, { once: true });
            try {
                await this.playback.play(this.ha, record.entity_id, record.id, this.q('video'), signal, (state, error) => {
                    if (signal.aborted)
                        return;
                    this.active = recovering = state === 'preparing';
                    if (state === 'failed') {
                        this.q('.player-status').textContent = this.failure(error);
                        this.clearVideo();
                    }
                    else {
                        this.q('.player-status').textContent = state === 'preparing' ? this.text.preparing : '';
                        this.soundButton();
                        this.controls.update(this.playback.media, state === 'playing');
                        this.saveable(state === 'playing');
                    }
                }, restore, record.start);
                if (signal.aborted)
                    return;
                this.q('.player-status').textContent = '';
                this.soundButton();
                this.controls.update(this.playback.media, true);
                this.saveable(true);
                // The status names the failure before clearVideo() can hand it the focus of a hidden Enable sound (#432).
            }
            catch (error) {
                if (!signal.aborted) {
                    this.q('.player-status').textContent = this.failure(error);
                    this.clearVideo();
                }
                throw error;
            }
        });
    }
}
customElements.define('eufy-events-card', EufyEventsCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: 'eufy-events-card', name: 'Eufy Events', description: 'Existing HomeBase recordings in one timeline.', preview: true });
