const EUFY_VIEWER_CARD_VERSION = "0.8.77";
"use strict";
const clockMasks = [
    '011110 010010 110011 110011 110011 110011 010010 011110',
    '001100 011100 000100 000100 000100 000100 000100 011111',
    '011110 010010 000010 000110 000100 001000 011000 011110',
    '011110 010010 000010 001100 000110 000010 010010 011110',
    '000110 000110 001110 001010 010010 111111 000010 000010',
    '011110 010000 010000 011100 000110 000010 010010 011110',
    '001110 011000 010000 111110 110010 110011 010010 011110',
    '011110 000010 000010 000100 000100 001000 001000 011000',
    '011110 010010 010010 001100 011110 110011 010010 011110',
    '011110 010010 110011 110011 011110 000010 000110 011100',
].map((mask) => clockContrast(Array.from(mask.replaceAll(' ', ''), Number)));
function clockContrast(values) {
    const mean = values.reduce((a, b) => a + b) / values.length;
    const centered = values.map((x) => x - mean);
    const magnitude = Math.max(1, Math.hypot(...centered));
    return centered.map((x) => x / magnitude);
}
function pictureSeconds(stamp) {
    const { width, height, data } = stamp;
    const cells = new Array(48 * 8).fill(0);
    const count = new Array(48 * 8).fill(0);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = 4 * (y * width + x);
            const cell = Math.floor(((y + 0.5) * 8) / height) * 48 + Math.floor(((x + 0.5) * 48) / width);
            cells[cell] += data[i + 1];
            count[cell]++;
        }
    }
    const digits = [];
    let total = 0;
    for (const column of [0, 1, 3, 4, 6, 7]) {
        const values = Array.from({ length: 48 }, (_, i) => {
            const cell = Math.floor(i / 6) * 48 + column * 6 + (i % 6);
            return Math.max(0, cells[cell] / count[cell] - 125);
        });
        const pixels = clockContrast(values);
        const matches = clockMasks.map((mask) => mask.reduce((sum, w, i) => sum + w * pixels[i], 0));
        const score = Math.max(...matches);
        if (!Number.isFinite(score) || score < 0.45)
            return;
        digits.push(matches.indexOf(score));
        total += score;
    }
    const [a, b, c, d, e, f] = digits;
    if (total < 6 * 0.62 || a * 10 + b >= 24 || c >= 6 || e >= 6)
        return;
    return (a * 10 + b) * 3600 + (c * 10 + d) * 60 + e * 10 + f;
}
function pictureOffset(start, readings) {
    if (readings.length < 4 || new Set(readings.map((r) => r.stamp)).size < 3)
        return;
    const offsets = readings.map((r) => r.stamp - start - r.time);
    const low = Math.max(...offsets), high = 1 + Math.min(...offsets);
    if (low < -12 || high > 2 || high - low < -0.15 || high - low > 0.6)
        return;
    return Math.round((low + high) * 500) / 1000;
}
function pictureHeader(bytes) {
    const view = new DataView(bytes);
    function box(type, start = 0, end = view.byteLength) {
        for (let p = start; p + 8 <= end; p += view.getUint32(p)) {
            const size = view.getUint32(p);
            if (size < 8)
                return;
            if (String.fromCharCode(...new Uint8Array(bytes, p + 4, 4)) === type)
                return { start: p + 8, end: Math.min(end, p + size) };
        }
    }
    const movie = box('moov');
    const track = movie && box('trak', movie.start, movie.end);
    const media = track && box('mdia', track.start, track.end);
    if (!media)
        return;
    const handler = box('hdlr', media.start, media.end), header = box('mdhd', media.start, media.end);
    if (!handler ||
        handler.start + 12 > handler.end ||
        view.getUint32(handler.start + 8) !== 0x76696465 ||
        !header ||
        header.start + 20 > header.end ||
        view.getUint8(header.start) !== 0)
        return;
    const duration = view.getUint32(header.start + 16) / view.getUint32(header.start + 12);
    if (Number.isFinite(duration) && duration > 0)
        return duration;
}
async function pictureDuration(url, signal) {
    try {
        const response = await fetch(url, { headers: { Range: 'bytes=0-4095' }, signal, redirect: 'error' });
        const size = Number(response.headers.get('Content-Length'));
        if (response.status === 206 && size > 0 && size <= 4096)
            return pictureHeader(await response.arrayBuffer());
        await response.body?.cancel();
    }
    catch {
    }
}
async function pictureClock(url, start, owner) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    if (!AbortSignal.any || !AbortSignal.timeout)
        return;
    const signal = AbortSignal.any([owner, AbortSignal.timeout(3000)]);
    const wait = (event, action) => new Promise((resolve, reject) => {
        const cleanup = () => {
            video.removeEventListener(event, ok);
            video.removeEventListener('error', fail);
            signal.removeEventListener('abort', fail);
        };
        const ok = () => {
            cleanup();
            resolve();
        };
        const fail = () => {
            cleanup();
            reject();
        };
        signal.throwIfAborted();
        signal.addEventListener('abort', fail);
        video.addEventListener(event, ok);
        video.addEventListener('error', fail);
        action();
    });
    try {
        await wait('loadedmetadata', () => {
            video.src = url;
        });
        const { videoWidth: w, videoHeight: h, duration } = video;
        const region = w === 1920 && h === 1080 ? [1680, 27, 192, 32] : w === 1600 && h === 2300 ? [1340, 57, 160, 26] : undefined;
        if (!region || !Number.isFinite(duration) || duration < 4.8)
            return;
        const [x, y, width, height] = region;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx)
            return;
        const readings = [];
        for (let i = 0; i < 6; i++) {
            const time = 1.625 + i * 0.75;
            if (time >= duration - 0.1)
                break;
            await wait('seeked', () => {
                video.currentTime = time;
            });
            ctx.drawImage(video, x, y, width, height, 0, 0, width, height);
            const stamp = pictureSeconds(ctx.getImageData(0, 0, width, height));
            if (stamp !== undefined)
                readings.push({ stamp, time: video.currentTime });
        }
        const offset = pictureOffset(start, readings);
        if (offset === undefined || !Number.isFinite(offset))
            return;
        const seconds = await pictureDuration(url, signal);
        if (seconds === undefined || seconds < 4.8 || seconds > duration + 0.15)
            return;
        return { offset, duration: seconds };
    }
    catch {
    }
    finally {
        video.removeAttribute('src');
        video.load();
    }
}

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
    catch { }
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
class EufyRecordingControls {
    language;
    select = document.createElement('select');
    status = document.createElement('span');
    label = document.createElement('span');
    media;
    prepared = false;
    renderKey = '';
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
    update(media, prepared, syncMode = true) {
        if (prepared !== undefined) {
            this.media = media;
            this.prepared = prepared;
        }
        const lang = this.language()?.startsWith('nl') ? 'nl' : 'en';
        const mode = syncMode ? recordingMode() : recordingMemoryMode;
        const key = `${lang}|${mode}|${this.prepared}|${this.media?.processing ?? ''}|${this.media?.fallback ?? ''}`;
        if (key === this.renderKey)
            return;
        this.renderKey = key;
        const text = RECORDING_TEXT[lang];
        this.select.value = mode;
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
const RECORDING_SETTLE_MS = 750;
class NextRecording {
    id;
    entity;
    mode;
    onDemand;
    controller = new AbortController();
    result;
    error;
    pending = true;
    constructor(id, entity, mode, ha, hevc, start, cancelled, inspect, onDemand = false) {
        this.id = id;
        this.entity = entity;
        this.mode = mode;
        this.onDemand = onDemand;
        this.controller.signal.addEventListener('abort', () => { if (this.pending)
            cancelled(); }, { once: true });
        this.result = requestRecording(ha, entity, id, this.controller.signal, mode, hevc, start)
            .then(async (file) => {
            this.pending = false;
            try {
                await inspect?.(file.url, this.controller.signal);
            }
            catch { }
            return file;
        }).catch(error => { this.error = error; return undefined; }).finally(() => { this.pending = false; });
    }
    get storageFull() { return this.error instanceof Error && this.error.message === 'recording_storage_unavailable'; }
    async inspected() { return !!(await this.result); }
    discard() {
        this.controller.abort();
        return this.result.then(file => file?.release());
    }
    async take(signal) {
        const cancel = () => this.controller.abort();
        signal.addEventListener('abort', cancel, { once: true });
        const file = await this.result;
        signal.removeEventListener('abort', cancel);
        if (!file && this.onDemand)
            throw this.error;
        if (!file)
            return;
        if (!signal.aborted && Date.now() < file.expires)
            return file;
        await file.release();
    }
}
async function requestRecording(ha, entity, id, signal, format, hevcSupported, start) {
    const requested = Date.now();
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
    const ttl = typeof data.expires_in === 'number' ? Math.min(300, data.expires_in) : 0;
    return { url: data.url, release, expires: requested + (ttl - 5) * 1000, media: recordingMedia(data.media),
        saved: recordingDownload(data.path, data.download_url, data.expires_in, received) };
}
class EufyRecordingPlayback {
    release;
    cancel;
    cleanup = Promise.resolve();
    saved;
    mutedVideo;
    media;
    releaseMedia() { const release = this.release; this.release = this.saved = undefined; this.cleanup = this.cleanup.then(() => release?.()); return this.cleanup; }
    get current() { return Boolean(this.cancel); }
    get autoMuted() { return Boolean(this.mutedVideo?.muted); }
    unmute() { const video = this.mutedVideo; this.mutedVideo = undefined; if (!video)
        return; video.removeEventListener('volumechange', this.followMute); video.muted = false; }
    followMute = () => { const video = this.mutedVideo; if (video && !video.muted) {
        video.removeEventListener('volumechange', this.followMute);
        this.mutedVideo = undefined;
    } };
    get downloadable() { return Boolean(this.saved); }
    download() {
        const saved = this.saved;
        if (!saved || Date.now() >= saved.expires)
            return false;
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
    clear() { this.media = undefined; this.cancel?.(); this.cancel = undefined; this.unmute(); return this.releaseMedia(); }
    async play(ha, entity, id, video, externalSignal, changed = () => { }, restore, start = '', next, position) {
        const abandon = () => { next?.discard(); next = undefined; };
        if (externalSignal.aborted)
            abandon();
        externalSignal.addEventListener('abort', abandon, { once: true });
        try {
            await this.clear();
        }
        finally {
            externalSignal.removeEventListener('abort', abandon);
        }
        externalSignal.throwIfAborted();
        if (next && (next.id !== id || next.entity !== entity || next.mode !== recordingMode())) {
            const pending = next.pending;
            abandon();
            if (pending) {
                await new Promise(resolve => {
                    const done = () => { clearTimeout(timer); externalSignal.removeEventListener('abort', done); resolve(); };
                    const timer = setTimeout(done, RECORDING_SETTLE_MS);
                    externalSignal.addEventListener('abort', done, { once: true });
                });
                externalSignal.throwIfAborted();
            }
        }
        const mode = recordingMode();
        const controller = new AbortController(), signal = controller.signal;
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
            native = false;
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
            const url = await this.prepare(ha, entity, id, signal, mode, hevcSupported, start, next);
            if (position) {
                restore = await position(url, signal);
                signal.throwIfAborted();
            }
            if (this.media?.output === 'h264')
                native = false;
            try {
                await this.load(video, url, signal, !restore?.paused);
            }
            catch (error) {
                await recover(error);
            }
            if (restore) {
                const time = restore.fraction !== undefined && Number.isFinite(video.duration) && video.duration > 0
                    ? restore.fraction * video.duration : restore.time;
                if (Number.isFinite(time) && time > 0)
                    video.currentTime = time;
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
    async prepare(ha, entity, id, signal, format = 'h264', hevcSupported = false, start = '', next) {
        this.media = undefined;
        const prepared = next && await next.take(signal);
        if (!prepared)
            signal.throwIfAborted();
        const file = prepared ?? await requestRecording(ha, entity, id, signal, format, hevcSupported, start);
        await this.releaseMedia();
        if (signal.aborted) {
            await file.release();
            signal.throwIfAborted();
        }
        this.release = file.release;
        this.media = file.media;
        this.saved = file.saved;
        return file.url;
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
const DIAGNOSTIC_TEXT = {
    en: { button: 'Download diagnostics', title: 'Download before restarting. Recent attempts are retained for fifteen minutes.', failed: ' Download failed. Use Settings → Devices & services → Eufy Security Viewer.' },
    nl: { button: 'Diagnose downloaden', title: 'Download vóór het herstarten. Recente pogingen blijven vijftien minuten bewaard.', failed: ' Download mislukt. Probeer via Instellingen → Apparaten en diensten → Eufy Security Viewer.' }
};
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
        this.button.hidden = !show || this.context().ha?.user?.is_admin !== true;
        if (!show)
            this.status.textContent = '';
        this.relabel();
    }
    relabel() {
        const text = DIAGNOSTIC_TEXT[this.context().ha?.language?.startsWith('nl') ? 'nl' : 'en'];
        this.button.textContent = text.button;
        this.button.title = text.title;
        if (this.status.textContent)
            this.status.textContent = text.failed;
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
            if (!this.button.hidden)
                this.status.textContent = DIAGNOSTIC_TEXT[this.context().ha?.language?.startsWith('nl') ? 'nl' : 'en'].failed;
        }
        finally {
            abort.abort();
            clearTimeout(timer);
            this.busy = false;
            this.button.disabled = false;
        }
    }
}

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
const TEXT = {
    en: { battery: "Battery", settings: "Camera settings", settingsHint: "Close other live views and recordings on this HomeBase before making changes.", closeSettings: "Close", loadingSettings: "Loading settings…", stoppingLive: "Stopping live view…", noSettings: "No settings are available for this camera.", settingsFailed: "Could not load camera settings. Close and try again.", videoOnly: "Live video without sound", switching: "Switching to live video without sound…", live: "Watch live", close: "Close live view", hangUp: "Hang up", connecting: "Connecting…", ended: "Live view ended. Tap again to watch.", station_limit: "Another camera on this HomeBase is live. Close that live view first, then tap again.", unavailable: "Camera unavailable", noSnapshot: "No snapshot received yet", title: "Camera", error: "Live view failed. Tap again to retry.", sound: "Enable sound", mute: "Mute sound", recordings: "Recordings", closeRecordings: "Close recordings", liveMode: "Live view", liveModeDialog: "Popup dialog (default)", liveModeInline: "Inside the card, for several live cameras", layoutLabel: "Layout", layoutDefault: "Standard (default)", layoutAnswer: "Answer doorbell (Talk and Hang up)", lensLabel: "Camera view", lensFull: "Full image (default)", lensTop: "Top lens only (dual-camera doorbell)", lensBottom: "Bottom lens only (SoloCam S340 double view)", hangupAction: "Action after Hang up", hangupActionHelper: "For example, go back to the door view.", pause: "Pause", resume: "Resume", stopLive: "Stop", paused: "Paused. Tap Resume to watch.", stopped: "Stopped until you open this view again. Tap to watch.", liveAutostart: "Start live automatically", liveAutostartHelper: "Inline only. Starts the live view without a tap when the view opens, up to the HomeBase limit. Each card can be paused, resumed and stopped.", ptz: "Pan and tilt", pan_left: "Pan left", tilt_up: "Tilt up", tilt_down: "Tilt down", pan_right: "Pan right", home: "Home (preset 1)", presets: "Presets", ptzFailed: "The camera did not turn. Try again.", talk: "Talk", stopTalk: "Stop talking", talkInsecure: "Talking needs the microphone, which browsers and the Home Assistant app allow only over HTTPS.", talkDenied: "The microphone is not available or access was refused.", talkFailed: "Talking failed. Try again.", talkBusy: "The camera is busy. Try again shortly.", talkLimit: "Talking stopped after 60 seconds.", talkIdle: "Talking stopped because no audio arrived for 3 seconds.", talkStarting: "Starting to talk…", talkRefused: "The camera refused talking." },
    nl: { battery: "Batterij", settings: "Camera-instellingen", settingsHint: "Sluit andere livebeelden en opnames op deze HomeBase voordat je iets wijzigt.", closeSettings: "Sluiten", loadingSettings: "Instellingen laden…", stoppingLive: "Livebeeld stoppen…", noSettings: "Er zijn geen instellingen beschikbaar voor deze camera.", settingsFailed: "Kan de camera-instellingen niet laden. Sluit dit venster en probeer het opnieuw.", videoOnly: "Livebeeld zonder geluid", switching: "Omschakelen naar livebeeld zonder geluid…", live: "Live bekijken", close: "Livebeeld sluiten", hangUp: "Ophangen", connecting: "Verbinden…", ended: "Livebeeld gestopt. Tik opnieuw om te kijken.", station_limit: "Een andere camera op deze HomeBase is live. Sluit eerst dat livebeeld en tik dan opnieuw.", unavailable: "Camera niet beschikbaar", noSnapshot: "Nog geen snapshot ontvangen", title: "Camera", error: "Livebeeld mislukt. Tik opnieuw om te proberen.", sound: "Geluid aan", mute: "Geluid uit", recordings: "Opnames", closeRecordings: "Opnames sluiten", liveMode: "Livebeeld", liveModeDialog: "Pop-updialoog (standaard)", liveModeInline: "In de kaart, voor meerdere livecamera's", layoutLabel: "Indeling", layoutDefault: "Standaard", layoutAnswer: "Deurbel beantwoorden (Praten en Ophangen)", lensLabel: "Camerabeeld", lensFull: "Volledig beeld (standaard)", lensTop: "Alleen bovenste lens (deurbel met twee camera's)", lensBottom: "Alleen onderste lens (SoloCam S340 dubbel beeld)", hangupAction: "Actie na Ophangen", hangupActionHelper: "Bijvoorbeeld terug naar de weergave van de deur.", pause: "Pauze", resume: "Hervatten", stopLive: "Stop", paused: "Gepauzeerd. Tik op Hervatten om te kijken.", stopped: "Gestopt tot je deze weergave opnieuw opent. Tik om te kijken.", liveAutostart: "Automatisch live starten", liveAutostartHelper: "Alleen in de kaart. Start het livebeeld zonder tik zodra de weergave opent, tot de HomeBase-limiet. Elke kaart kan pauzeren, hervatten en stoppen.", ptz: "Draaien en kantelen", pan_left: "Draai links", tilt_up: "Kantel omhoog", tilt_down: "Kantel omlaag", pan_right: "Draai rechts", home: "Thuis (voorinstelling 1)", presets: "Voorinstellingen", ptzFailed: "De camera draaide niet. Probeer het opnieuw.", talk: "Praten", stopTalk: "Stop met praten", talkInsecure: "Praten heeft de microfoon nodig, en die staan browsers en de Home Assistant-app alleen toe via HTTPS.", talkDenied: "De microfoon is niet beschikbaar of de toegang is geweigerd.", talkFailed: "Praten is mislukt. Probeer het opnieuw.", talkBusy: "De camera is bezig. Probeer het zo opnieuw.", talkLimit: "Praten is na 60 seconden gestopt.", talkIdle: "Praten is gestopt omdat er 3 seconden geen geluid binnenkwam.", talkStarting: "Praten starten…", talkRefused: "De camera weigerde het praten." },
};
export class EufyViewerCard extends HTMLElement {
    _config;
    _hass;
    _generation;
    _visible;
    _open;
    _liveSubscription;
    _liveReleases = new Set();
    _frameUrl;
    _snapshotKey;
    _unavailable = false;
    _startup;
    _jpegFallback = false;
    _fallbackPending = false;
    _fallbackSupported = false;
    _rtcSubscription;
    _observer;
    _rendered;
    _preview;
    _snapshot;
    _live;
    _video;
    _loader;
    _sound;
    _recordDialog;
    _card;
    _recordOpen;
    _recordClose;
    _halts;
    _steps;
    _settingsOpen;
    _settings;
    _nameEl;
    _liveTitleEl;
    _recordTitleEl;
    _emptyEl;
    _capabilityEl;
    _batteryEl;
    _batteryFillEl;
    _batteryLevelEl;
    _statusEl;
    _liveStatusEl;
    _loaderTextEl;
    _pendingSnapshotSrc;
    _renderedState;
    _renderedLang = "";
    _renderedAdmin;
    _renderedEntities;
    _renderedCallService;
    _renderedButtonStates;
    _labelLang = "";
    _batteryKey = "";
    _deviceButtons;
    _events;
    _liveDiagnostics;
    _rtc;
    _rtcCandidates = [];
    _iceEvidence = new WeakMap();
    _audioRtc;
    _audioCandidates = [];
    _audioTimeout;
    _audioAttempted = false;
    _audioState = "none";
    _tick;
    _videoCallback;
    _diagnosticTimer;
    _audioDiagnosticTimer;
    _soundDiagnosticTimer;
    _playback;
    _dialog;
    _stage;
    _fullscreenExit;
    _stopButton;
    _pauseButton;
    _haltButton;
    _resumeButton;
    _pausedBar;
    _autostartPending = false;
    _autostartBlocked = false;
    _paused = false;
    _inline = false;
    _ptz;
    _ptzPending = false;
    _notice = "";
    _loaderMessage = "";
    _talkButton;
    _talk;
    _talkRequest = 0;
    _settingsOpening = () => this._stopTalk();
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
        this._frameUrl = null;
        this._snapshotKey = null;
        this._visibility = () => {
            if (document.visibilityState !== "visible") {
                this._stop();
                this._closeRecordings();
                this._closeSettings();
                return;
            }
            void this._exitStoppedFullscreen();
            this._applySnapshot();
            this._autostartPending = true;
            this._autostart();
        };
        this._pagehide = () => { this._stop(); this._closeRecordings(); this._closeSettings(); };
        this._disconnected = () => { this._stop("ended"); this._closeRecordings(); this._closeSettings(); this._liveReleases.clear(); };
        this.shadowRoot.innerHTML = `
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
        this._card = this.shadowRoot.querySelector("ha-card");
        this._recordDialog = this.shadowRoot.querySelector(".record-dialog");
        this._recordOpen = this.shadowRoot.querySelector(".record-open");
        this._recordClose = this.shadowRoot.querySelector(".record-close");
        this._recordOpen.addEventListener("click", () => this._openRecordings());
        this._recordClose.addEventListener("click", () => this._closeRecordings());
        this._recordDialog.addEventListener("cancel", e => { e.preventDefault(); this._closeRecordings(); });
        this._recordDialog.addEventListener("close", () => this._closeRecordings());
        this._preview = this.shadowRoot.querySelector(".preview");
        this._snapshot = this.shadowRoot.querySelector(".snapshot");
        this._live = this.shadowRoot.querySelector(".live");
        this._video = this.shadowRoot.querySelector(".video");
        this._loader = this.shadowRoot.querySelector(".loader");
        this._sound = this.shadowRoot.querySelector(".sound");
        this._settingsOpen = this.shadowRoot.querySelector(".head");
        this._settingsOpen.addEventListener("click", () => { void this._openSettings(); });
        this._nameEl = this.shadowRoot.querySelector(".name");
        this._liveTitleEl = this.shadowRoot.querySelector("#live-title");
        this._recordTitleEl = this.shadowRoot.querySelector("#record-title");
        this._emptyEl = this.shadowRoot.querySelector(".empty");
        this._capabilityEl = this.shadowRoot.querySelector(".capability");
        this._batteryEl = this.shadowRoot.querySelector(".battery");
        this._batteryFillEl = this._batteryEl.querySelector(".battery-fill");
        this._batteryLevelEl = this._batteryEl.querySelector(".battery-level");
        this._statusEl = this.shadowRoot.querySelector(".status");
        this._liveStatusEl = this.shadowRoot.querySelector(".live-status");
        this._loaderTextEl = this.shadowRoot.querySelector(".loader-text");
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
        this._steps = Array.from(this._ptz.querySelectorAll(".step"));
        for (const step of this._steps)
            step.addEventListener("click", () => { void this._step(step.dataset.step); });
        this._pauseButton.addEventListener("click", () => this._pause());
        this._resumeButton.addEventListener("click", () => { void this._start(true); });
        this._halts = Array.from(this.shadowRoot.querySelectorAll(".halt"));
        for (const halt of this._halts)
            halt.addEventListener("click", () => this._halt());
        this._stage.addEventListener("keydown", event => { if (event.key === "Escape" && this._inline && this._open) {
            event.preventDefault();
            this._hangUp();
        } });
        this._liveDiagnostics = new EufyDiagnosticControl(this.shadowRoot.querySelector(".meta"), () => ({ ha: this._hass, entity: this._config?.entity }));
        this._preview.addEventListener("click", () => { void this._start(true); });
        this._stopButton.addEventListener("click", () => this._hangUp());
        this._dialog.addEventListener("cancel", event => { event.preventDefault(); this._hangUp(); });
        this._dialog.addEventListener("close", () => { if (this._open)
            this._stop(); });
        this._dialog.addEventListener("click", event => { if (event.target === this._dialog) {
            const r = this._dialog.getBoundingClientRect();
            if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)
                this._hangUp();
        } });
        this._snapshot.addEventListener("error", () => { this._snapshot.hidden = true; this._emptyEl.hidden = false; });
        this._snapshot.addEventListener("load", () => {
            const { naturalWidth: width, naturalHeight: height } = this._snapshot;
            this._halfFrame(this._snapshot, width, height);
            this._halfFrame(this._stage, width, height);
            this._snapshot.hidden = false;
            this._emptyEl.hidden = true;
        });
        for (const type of ["loadedmetadata", "resize"])
            this._video.addEventListener(type, () => this._halfFrame(this._video, this._video.videoWidth, this._video.videoHeight));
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
        if (config.lens !== undefined && !["full", "top", "bottom"].includes(config.lens))
            throw new Error('lens must be "full", "top" or "bottom"');
        const hangup = config.hangup_action;
        if (hangup !== undefined && (typeof hangup !== "object" || hangup === null || Array.isArray(hangup) || typeof hangup.action !== "string"))
            throw new Error("hangup_action must be an action with an action key, such as action: navigate");
        if (hangup !== undefined && config.layout !== "answer")
            throw new Error('hangup_action requires layout "answer"');
        if (this._config?.entity !== config.entity) {
            this._stop();
            this._closeRecordings();
            this._closeSettings();
            for (const element of [this._stage, this._live, this._video])
                element.style.removeProperty("--eufy-half");
        }
        if ((this._config?.layout ?? "default") !== (config.layout ?? "default") && this._talk)
            this._stopTalk();
        if (inline !== this._inline) {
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
        if (this._open && !this._visible && !this._keepsOutOfView())
            this._stop();
        this._render();
    }
    set hass(hass) {
        const sameHass = this._hass === hass;
        if (this._hass?.connection !== hass.connection) {
            this._stop();
            this._closeSettings();
            this._liveReleases.clear();
            this._hass?.connection?.removeEventListener("disconnected", this._disconnected);
            if (this.isConnected)
                hass.connection?.addEventListener("disconnected", this._disconnected);
        }
        this._hass = hass;
        if (this._events)
            this._events.hass = hass;
        if (this._settings)
            this._updateSettings();
        if (!sameHass && this._config && !this._autostartPending && this._hassUnchanged(hass))
            return;
        this._render();
    }
    _hassUnchanged(hass) {
        if (!this._labelLang
            || hass.states[this._config.entity] !== this._renderedState
            || (hass.language ?? "") !== this._renderedLang
            || hass.user?.is_admin !== this._renderedAdmin
            || this._settingsOpen.disabled !== !this._settingsDevice())
            return false;
        if (this._open && !this._answerLayout()) {
            if (!this._renderedButtonStates
                || hass.entities !== this._renderedEntities
                || (typeof hass.callService === "function") !== this._renderedCallService)
                return false;
            for (const [id, prev] of this._renderedButtonStates) {
                if (hass.states[id] !== prev)
                    return false;
            }
        }
        return true;
    }
    _applySnapshot() {
        if (this._pendingSnapshotSrc === undefined || document.visibilityState !== "visible" || (this._inline && this._open))
            return;
        this._snapshot.src = this._pendingSnapshotSrc;
        this._pendingSnapshotSrc = undefined;
    }
    _halfFrame(element, width, height) {
        if (!(width > 0 && height > 0))
            return;
        const ratio = `${width} / ${height / 2}`;
        if (element.style.getPropertyValue("--eufy-half") !== ratio)
            element.style.setProperty("--eufy-half", ratio);
    }
    getCardSize() { return 4; }
    getGridOptions() { return { columns: 12, rows: "auto", min_columns: 6 }; }
    connectedCallback() {
        document.addEventListener("visibilitychange", this._visibility);
        document.addEventListener("eufy-viewer-settings-opening", this._settingsOpening);
        document.addEventListener("fullscreenchange", this._exitStoppedFullscreen);
        window.addEventListener("pagehide", this._pagehide);
        this._hass?.connection?.addEventListener("disconnected", this._disconnected);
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
            if (this._visible)
                this._autostart();
            else if (!this._keepsOutOfView())
                this._stop();
        });
        this._observer.observe(this);
        this._rendered = new ResizeObserver(() => { if (!this.getClientRects().length) {
            this._closeRecordings();
            this._closeSettings();
        } });
        this._rendered.observe(this);
        this._render();
    }
    disconnectedCallback() {
        this._stop();
        this._closeRecordings();
        this._closeSettings();
        this._observer?.disconnect();
        this._rendered?.disconnect();
        document.removeEventListener("visibilitychange", this._visibility);
        document.removeEventListener("eufy-viewer-settings-opening", this._settingsOpening);
        document.removeEventListener("fullscreenchange", this._exitStoppedFullscreen);
        window.removeEventListener("pagehide", this._pagehide);
        this._hass?.connection?.removeEventListener("disconnected", this._disconnected);
    }
    _text() { return TEXT[this._hass?.language?.startsWith("nl") ? "nl" : "en"]; }
    _render() {
        if (!this._config || !this._hass)
            return;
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
        for (const element of [this._card, this._stage]) {
            element.classList.toggle("lens-top", lens === "top");
            element.classList.toggle("lens-bottom", lens === "bottom");
        }
        this._stage.classList.toggle("answer", answer);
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
            for (const halt of this._halts)
                halt.textContent = text.stopLive;
            this._ptz.setAttribute("aria-label", text.ptz);
            for (const step of this._steps) {
                const label = text[step.dataset.step];
                step.setAttribute("aria-label", label);
                step.title = label;
            }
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
        const notes = [];
        if (capabilities?.snapshot?.available === false)
            notes.push(`Snapshot: ${this._capabilityReason(capabilities.snapshot.reason)}`);
        if (capabilities?.live?.available === false)
            notes.push(`${text.live}: ${this._capabilityReason(capabilities.live.reason)}`);
        this._capabilityEl.textContent = notes.join(". ");
        const received = capabilities?.snapshot?.available === false ? undefined : state?.attributes.snapshot_received_at;
        if (capabilities?.live?.available === false && this._open)
            this._stop();
        if (!canBrowse && this._recordDialog.open)
            this._closeRecordings();
        const url = state?.attributes.entity_picture;
        const key = `${url}|${received}`;
        if (key !== this._snapshotKey) {
            this._snapshotKey = key;
            if (url && received && url.startsWith("/api/camera_proxy/")) {
                const src = `${url}${url.includes("?") ? "&" : "?"}v=${encodeURIComponent(received)}`;
                if (document.visibilityState !== "visible" || (this._inline && this._open))
                    this._pendingSnapshotSrc = src;
                else {
                    this._pendingSnapshotSrc = undefined;
                    this._snapshot.src = src;
                }
            }
            else {
                this._pendingSnapshotSrc = undefined;
                this._snapshot.removeAttribute("src");
                this._snapshot.hidden = true;
                this._emptyEl.hidden = false;
            }
        }
        this._applySnapshot();
        if (!available) {
            if (this._events || this._recordDialog.open)
                this._closeRecordings();
            if (this._open || this._liveSubscription || this._rtc)
                this._stop();
            if (!this._unavailable || langChanged)
                this._status(text.unavailable);
        }
        else if (this._unavailable)
            this._status("");
        this._unavailable = !available;
        this._controls();
        this._autostart();
    }
    _canBrowseRecordings() { return this._permits("recordings") || this._permitsExplicitly("recordingPreviews"); }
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
    _settingsDevice() {
        const id = this._config?.entity;
        if (!id || !this._hass?.states[id])
            return;
        const entry = this._hass.entities?.[id];
        return entry?.platform === "eufy_viewer" ? entry.device_id : undefined;
    }
    async _openSettings() {
        const device = this._settingsDevice();
        if (!device || this._settings || !this.isConnected)
            return;
        document.dispatchEvent(new Event("eufy-viewer-settings-opening"));
        if (this._open) {
            if (this._config?.live_autostart && !this._answerLayout())
                this._pause(false);
            else {
                this._stop();
                this._status("");
            }
        }
        const dialog = document.createElement("dialog");
        dialog.className = "settings-dialog";
        dialog.setAttribute("aria-labelledby", "settings-title");
        dialog.setAttribute("closedby", "any");
        dialog.setAttribute("aria-describedby", "settings-hint");
        dialog.innerHTML = '<div class="bar"><span id="settings-title"></span><button type="button" class="close" autofocus></button></div><p id="settings-hint" class="settings-hint"></p><div class="settings-body" role="status"></div>';
        const body = dialog.querySelector(".settings-body");
        const view = { dialog, body, device, candidates: [] };
        this._settings = view;
        const text = this._text();
        dialog.querySelector("#settings-title").textContent = `${this._nameEl.textContent} · ${text.settings}`;
        dialog.querySelector("#settings-hint").textContent = text.settingsHint;
        const close = dialog.querySelector("button");
        close.textContent = text.closeSettings;
        close.onclick = () => this._closeSettings();
        dialog.oncancel = event => { event.preventDefault(); this._closeSettings(); };
        dialog.onclose = () => { if (this._settings === view)
            this._closeSettings(); };
        this.shadowRoot.append(dialog);
        dialog.showModal();
        try {
            if (this._liveReleases.size) {
                body.textContent = text.stoppingLive;
                let timer;
                try {
                    await Promise.race([
                        Promise.all(this._liveReleases),
                        new Promise((_, reject) => { timer = window.setTimeout(reject, 10000); }),
                    ]);
                }
                finally {
                    clearTimeout(timer);
                }
                if (this._settings !== view)
                    return;
            }
            body.textContent = text.loadingSettings;
            view.helpers = await window.loadCardHelpers?.();
            if (this._settings !== view)
                return;
            if (!view.helpers) {
                body.textContent = text.settingsFailed;
                return;
            }
            this._updateSettings();
        }
        catch {
            body.textContent = text.settingsFailed;
        }
    }
    _updateSettings() {
        const view = this._settings, hass = this._hass;
        if (!view || !hass)
            return;
        if (view.device !== this._settingsDevice()) {
            this._closeSettings();
            return;
        }
        if (!view.helpers)
            return;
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
        if (view.card)
            view.card.hass = hass;
    }
    _closeSettings() {
        const view = this._settings;
        if (!view)
            return;
        this._settings = undefined;
        view.dialog.close();
        view.dialog.remove();
    }
    _openRecordings() {
        if (!this._hass || !this._config || this._recordDialog.open || !this._canBrowseRecordings())
            return;
        this._stop();
        const events = this._events = document.createElement("eufy-events-card");
        events.setAttribute("embedded", "");
        events.setConfig({ entities: [this._config.entity], auto_load: true });
        events.hass = this._hass;
        this._recordDialog.append(events);
        this._recordDialog.showModal();
    }
    _closeRecordings() { const events = this._events; this._events = undefined; events?.remove(); if (this._recordDialog?.open) {
        this._recordDialog.close();
        this._autostart();
    } }
    _battery(level, label) {
        const valid = typeof level === "number" && Number.isFinite(level) && level >= 0 && level <= 100;
        const percent = valid ? Math.round(level) : -1;
        const key = valid ? `${percent}|${label}` : "invalid";
        if (key === this._batteryKey)
            return;
        this._batteryKey = key;
        const battery = this._batteryEl;
        battery.hidden = !valid;
        if (!valid)
            return;
        battery.classList.remove("high", "medium", "low");
        battery.classList.add(percent >= 50 ? "high" : percent >= 20 ? "medium" : "low");
        this._batteryFillEl.setAttribute("width", String(Math.round(19 * percent / 100)));
        this._batteryLevelEl.textContent = `${percent}%`;
        battery.setAttribute("aria-label", `${label} ${percent}%`);
        battery.title = `${label} ${percent}%`;
    }
    _status(message) {
        this._statusEl.textContent = message;
        this._liveStatusEl.textContent = message;
        this._loaderTextEl.textContent = message;
    }
    _loading(on) {
        if (on)
            this._loaderMessage = this._loaderTextEl.textContent ?? "";
        const changed = this._loader.hidden === on;
        this._loader.hidden = !on;
        this._statusEl.classList.toggle("covered", on);
        this._liveStatusEl.classList.toggle("covered", on);
        if (changed)
            this._controls();
    }
    _keepsOutOfView() { return this._inline && this._config?.live_autostart === true; }
    _watching(generation) { return this._open && generation === this._generation && this.isConnected && (this._visible || this._keepsOutOfView()) && document.visibilityState === "visible" && (this._inline ? !this._stage.hidden : this._dialog.open); }
    async _start(fromUser = false) {
        this._liveDiagnostics.update(false);
        if (this._open || this._preview.disabled || !this._hass || !this._config || !this._visible || document.visibilityState !== "visible")
            return;
        const generation = ++this._generation;
        this._playback = { start: performance.now(), ticks: 0, sent: 0, accepted: 0, painted: 0, enabled: false, reports: new Set() };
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
        this._controls();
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
            const subscription = this._hass.connection.subscribeMessage(event => { void this._event(event, generation); }, { type: "eufy_viewer/watch", entity_id: this._config.entity, transport: webrtc ? "webrtc" : "jpeg", ...(webrtc && this._hass.states[this._config.entity]?.attributes.viewer_late_audio ? { late_audio: true } : {}) }, { resubscribe: false });
            this._liveSubscription = subscription;
            await subscription;
            if (this._liveSubscription === subscription && !this._watching(generation))
                this._stop();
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
            const binary = atob(event.jpeg);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++)
                bytes[i] = binary.charCodeAt(i);
            url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
            const image = new Image();
            image.src = url;
            await image.decode();
            if (!this._watching(generation)) {
                URL.revokeObjectURL(url);
                return;
            }
            if (this._startup !== undefined) {
                clearTimeout(this._startup);
                this._startup = undefined;
            }
            const old = this._frameUrl;
            this._halfFrame(this._live, image.naturalWidth, image.naturalHeight);
            this._frameUrl = url;
            this._live.src = url;
            if (old)
                URL.revokeObjectURL(old);
            if (!this._loader.hidden) {
                this._status(this._jpegFallback ? this._text().videoOnly : "");
                this._loading(false);
            }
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
    _exitStoppedFullscreen = async () => {
        const target = this.shadowRoot.fullscreenElement;
        if (this._fullscreenExit?.target === target)
            return;
        this._fullscreenExit = undefined;
        if (!target || !this._stage.contains(target))
            return;
        const videoStopped = target === this._video && (this._fallbackPending || this._jpegFallback);
        if (this._open && !videoStopped)
            return;
        const exit = this._fullscreenExit = { target };
        const hidden = document.visibilityState !== "visible";
        try {
            await document.exitFullscreen();
        }
        catch {
            if (hidden && document.visibilityState === "visible" && this._fullscreenExit === exit && this.shadowRoot.fullscreenElement === target) {
                await document.exitFullscreen().catch(() => { });
            }
        }
        finally {
            if (this._fullscreenExit === exit)
                this._fullscreenExit = undefined;
        }
    };
    _closeRTC() {
        void this._exitStoppedFullscreen();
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
        const onFrame = () => {
            if (!this._watching(generation) || !this._rtc || this._fallbackPending || this._jpegFallback)
                return;
            const playback = this._playback;
            playback.painted++;
            playback.lastFrame = performance.now();
            if (!this._video.muted && playback.enabled && !playback.reports.has("unmuted") && this._soundDiagnosticTimer === undefined)
                this._scheduleSoundReport();
            if (this._startup !== undefined) {
                clearTimeout(this._startup);
                this._startup = undefined;
            }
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
            this._videoCallback = this._video.requestVideoFrameCallback(onFrame);
        };
        this._videoCallback = this._video.requestVideoFrameCallback(onFrame);
    }
    _scheduleSoundReport() {
        if (this._video.muted) {
            if (this._soundDiagnosticTimer !== undefined) {
                clearTimeout(this._soundDiagnosticTimer);
                this._soundDiagnosticTimer = undefined;
            }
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
                            count("video_freezes", stat.freezeCount);
                            count("video_pauses", stat.pauseCount);
                            count("video_assembled", stat.framesAssembledFromMultiplePackets);
                            for (const [key, value] of Object.entries({ freeze_ms: stat.totalFreezesDuration, pause_ms: stat.totalPausesDuration, decode_ms: stat.totalDecodeTime, processing_ms: stat.totalProcessingDelay, assembly_ms: stat.totalAssemblyTime })) {
                                if (typeof value === "number" && Number.isFinite(value) && value >= 0)
                                    count(`video_${key}`, Math.round(value * 1000));
                            }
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
        catch { }
        finally {
            clearTimeout(timer);
        }
    }
    _autostart() {
        if (!this._autostartPending)
            return;
        if (!this._config?.live_autostart || !this._inline || this._autostartBlocked || this._open || this._settings || !this.isConnected || document.visibilityState !== "visible") {
            this._autostartPending = false;
            return;
        }
        if (!this._visible || !this._hass || this._preview.disabled || this._recordDialog.open)
            return;
        this._autostartPending = false;
        void this._start();
    }
    _answerLayout() { return this._config?.layout === "answer"; }
    _controls() {
        const answer = this._answerLayout();
        const autostart = this._inline && this._config?.live_autostart === true;
        this._pauseButton.hidden = this._haltButton.hidden = answer || !autostart;
        this._pausedBar.hidden = answer || !(autostart && this._paused && !this._open);
        const steps = !answer && this._open ? this._stepEntities() : {};
        if (!answer && this._open && this._hass) {
            this._renderedEntities = this._hass.entities;
            this._renderedCallService = typeof this._hass.callService === "function";
            const tracked = new Map();
            const cached = this._buttonEntries();
            for (const id of Object.values(cached.steps))
                tracked.set(id, this._hass.states[id]);
            for (const id of cached.presets)
                tracked.set(id, this._hass.states[id]);
            this._renderedButtonStates = tracked;
        }
        else {
            this._renderedButtonStates = undefined;
        }
        const waiting = this._ptzPending || !this._loader.hidden;
        let shown = 0;
        for (const step of this._steps) {
            const entity = steps[step.dataset.step];
            step.hidden = !entity;
            step.disabled = !entity || this._hass?.states[entity]?.state === "unavailable";
            step.setAttribute("aria-disabled", String(step.disabled || waiting));
            if (entity)
                shown++;
        }
        this._ptz.hidden = shown === 0;
        const text = this._text();
        this._ptz.setAttribute("aria-label", shown === 1 && steps.home ? text.presets : text.ptz);
        const talkable = this._open && this._hass?.states[this._config?.entity ?? ""]?.attributes.viewer_talkback === true && this._permitsExplicitly("talkback");
        this._talkButton.hidden = !talkable;
        if (!talkable && this._talk) {
            this._stopTalk();
            return;
        }
        this._sound.hidden = !this._open || this._jpegFallback || (answer && talkable && !this._video.muted);
        this._sound.textContent = this._video.muted ? text.sound : text.mute;
        this._talkButton.textContent = this._talk && !answer ? text.stopTalk : text.talk;
        if (answer)
            this._talkButton.setAttribute("aria-pressed", String(this._talk !== undefined));
        else
            this._talkButton.removeAttribute("aria-pressed");
        this._talkButton.setAttribute("aria-disabled", String(this._talk === undefined && !this._loader.hidden));
    }
    async _startTalk() {
        const hass = this._hass, entity = this._config?.entity, text = this._text();
        if (this._talk || !hass || !entity || !this._open || !this._loader.hidden || this._talkButton.hidden)
            return;
        const answer = this._answerLayout();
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
        const generation = this._generation, request = ++this._talkRequest;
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
            if (generation === this._generation && request === this._talkRequest && this._open)
                this._showNotice(text.talkDenied);
            return;
        }
        if (generation !== this._generation || !this._open || this._talk || request !== this._talkRequest || this._answerLayout() !== answer) {
            for (const track of media.getTracks())
                track.stop();
            void context.close().catch(() => { });
            return;
        }
        const talk = { media, context, generation, inflight: 0 };
        this._talk = talk;
        this._controls();
        if (this._talk !== talk)
            return;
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
    async _talkReady(talk, subscription) {
        if (typeof subscription !== "number" || talk.subscription !== undefined)
            return;
        talk.subscription = subscription;
        clearTimeout(talk.timer);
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
    _stopTalk(message = "") {
        this._talkRequest++;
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
    _showNotice(message) {
        this._notice = message;
        this._status(message);
    }
    _clearNotice() {
        if (this._notice && this._statusEl.textContent === this._notice)
            this._status(!this._open ? "" : !this._loader.hidden ? this._loaderMessage : this._jpegFallback ? this._text().videoOnly : "");
        this._notice = "";
    }
    async _stepMessage(hass, error) {
        const failure = error;
        if (failure?.translation_domain === "eufy_viewer" && typeof failure.translation_key === "string" && /^[a-z_]{1,64}$/.test(failure.translation_key) && hass.loadBackendTranslation) {
            try {
                const localize = await hass.loadBackendTranslation("exceptions", "eufy_viewer");
                const text = localize(`component.eufy_viewer.exceptions.${failure.translation_key}.message`, failure.translation_placeholders);
                if (typeof text === "string" && text)
                    return text.slice(0, 200);
            }
            catch { }
        }
        return !hass.language?.startsWith("nl") && typeof failure?.message === "string" ? failure.message.slice(0, 200) : "";
    }
    _permitsExplicitly(feature) { return this._hass?.states[this._config?.entity ?? ""]?.attributes.capabilities?.[feature]?.available === true; }
    _buttonEntries() {
        const entities = this._hass?.entities, entity = this._config?.entity;
        if (this._deviceButtons && this._deviceButtons.entities === entities && this._deviceButtons.entity === entity)
            return this._deviceButtons;
        const steps = {}, presets = [];
        const device = entities?.[entity ?? ""]?.device_id;
        if (entities && device) {
            for (const entry of Object.values(entities)) {
                const key = entry.translation_key ?? "";
                if (entry.device_id !== device || entry.platform !== "eufy_viewer" || !entry.entity_id.startsWith("button."))
                    continue;
                if (key === "pan_left" || key === "pan_right" || key === "tilt_up" || key === "tilt_down")
                    steps[key] = entry.entity_id;
                else if (key === "preset")
                    presets.push(entry.entity_id);
            }
        }
        this._deviceButtons = { entities, entity, steps, presets };
        return this._deviceButtons;
    }
    _stepEntities() {
        if (!this._hass?.entities || typeof this._hass.callService !== "function")
            return {};
        const allowSteps = this._permitsExplicitly("panTilt"), allowPresets = this._permitsExplicitly("presets");
        if (!allowSteps && !allowPresets)
            return {};
        const cached = this._buttonEntries();
        const found = allowSteps ? { ...cached.steps } : {};
        if (allowPresets) {
            for (const id of cached.presets) {
                if (this._hass.states[id]?.attributes.preset === 1)
                    found.home = id;
            }
        }
        return found;
    }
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
    _pause(focusResume = true) {
        if (!this._open)
            return;
        this._paused = true;
        this._stop();
        this._status(this._text().paused);
        if (focusResume)
            this._resumeButton.focus();
    }
    _halt() {
        const focused = this.shadowRoot.activeElement;
        this._stop();
        this._autostartBlocked = true;
        this._autostartPending = false;
        this._paused = false;
        this._status(this._text().stopped);
        this._controls();
        if (focused && this._pausedBar.contains(focused))
            this._preview.focus({ preventScroll: true });
    }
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
        if (this._startup !== undefined) {
            clearTimeout(this._startup);
            this._startup = undefined;
        }
        this._closeRTC();
        const subscription = this._liveSubscription;
        this._liveSubscription = undefined;
        if (subscription) {
            const release = subscription.then(unsubscribe => unsubscribe(), () => { });
            this._liveReleases.add(release);
            const settled = () => this._liveReleases.delete(release);
            void release.then(settled, settled);
        }
        if (this._dialog.open)
            this._dialog.close();
        this._controls();
        if (this._inline) {
            const focused = this.shadowRoot.activeElement !== null && this._stage.contains(this.shadowRoot.activeElement);
            this._stage.hidden = true;
            this._preview.hidden = false;
            this._applySnapshot();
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
    _renderedSchemaKey = "";
    _renderedConfig;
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
            this._picker.entityFilter = entity => Boolean(entity.attributes.viewer_card);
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
                const { live_mode, live_autostart, layout, lens, hangup_action, ...rest } = this._config;
                const inline = "live_mode" in value ? value.live_mode === "inline" : live_mode === "inline";
                const autostart = inline && ("live_autostart" in value ? value.live_autostart === true : live_autostart === true);
                const answer = "layout" in value ? value.layout === "answer" : layout === "answer";
                const pickedLens = "lens" in value ? value.lens : lens;
                const oneLens = pickedLens === "top" || pickedLens === "bottom" ? pickedLens : undefined;
                const action = "hangup_action" in value ? value.hangup_action : hangup_action;
                const hangup = answer && action && typeof action.action === "string" && action.action !== "none" ? action : undefined;
                const next = { ...rest, ...(inline ? { live_mode: "inline" } : {}), ...(autostart ? { live_autostart: true } : {}), ...(answer ? { layout: "answer" } : {}), ...(oneLens ? { lens: oneLens } : {}), ...(hangup ? { hangup_action: hangup } : {}) };
                if (next.live_mode !== live_mode || next.live_autostart !== live_autostart || next.layout !== layout || next.lens !== lens || next.hangup_action !== hangup_action)
                    this._emit(next);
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
if (!customElements.get("eufy-viewer-card"))
    customElements.define("eufy-viewer-card", EufyViewerCard);
if (!customElements.get("eufy-viewer-card-editor"))
    customElements.define("eufy-viewer-card-editor", EufyViewerCardEditor);
window.customCards = window.customCards || [];
if (!window.customCards.some(card => card.type === "eufy-viewer-card"))
    window.customCards.push({ type: "eufy-viewer-card", name: "Eufy Security Viewer", description: "Snapshot first. Tap to watch. Close to stop.", preview: true });

const DETECTIONS = ['person', 'stranger', 'pet', 'dog', 'dog_lick', 'dog_poop', 'vehicle', 'ring', 'linked', 'package_delivered', 'package_taken', 'package_stranded', 'loitering', 'crying', 'sound', 'radar_motion', 'motion', 'unclassified'];
const detectionValue = (type) => typeof type === 'string' && (type === 'none' || DETECTIONS.includes(type));
const chosenTypes = (detection) => { const chosen = new Set((Array.isArray(detection) ? detection : detection === undefined ? [] : [detection]).map(type => type === 'none' ? 'unclassified' : type)); return DETECTIONS.filter(type => chosen.has(type)); };
const STYLE_TYPES = [...DETECTIONS, 'known_person'];
const DETECTION_STYLES = {
    person: { icon: 'mdi:walk', color: 'red' }, known_person: { icon: 'mdi:account-check', color: 'green' }, stranger: { icon: 'mdi:account-question', color: 'deep-orange' }, pet: { icon: 'mdi:paw', color: 'orange' }, dog: { icon: 'mdi:dog', color: 'orange' }, dog_lick: { icon: 'mdi:dog-side', color: 'orange' }, dog_poop: { icon: 'mdi:emoticon-poop', color: 'brown' },
    vehicle: { icon: 'mdi:car', color: 'blue' }, ring: { icon: 'mdi:bell-ring', color: 'cyan' }, linked: { icon: 'mdi:link-variant', color: 'deep-purple' }, package_delivered: { icon: 'mdi:package-down', color: 'green' }, package_taken: { icon: 'mdi:package-up', color: 'amber' }, package_stranded: { icon: 'mdi:package-variant-closed', color: 'brown' },
    loitering: { icon: 'mdi:account-clock', color: 'purple' }, crying: { icon: 'mdi:emoticon-cry-outline', color: 'pink' }, sound: { icon: 'mdi:volume-high', color: 'indigo' }, radar_motion: { icon: 'mdi:radar', color: 'teal' }, motion: { icon: 'mdi:motion-sensor', color: 'blue-grey' }, unclassified: { icon: 'mdi:help-circle-outline', color: 'blue-grey' }
};
const THEME_COLORS = new Map(Object.entries({ primary: '#008c96', accent: '#ff9800', red: '#f44336', pink: '#e91e63', purple: '#926bc7', 'deep-purple': '#6e41ab', indigo: '#3f51b5', blue: '#2196f3', 'light-blue': '#03a9f4', cyan: '#00bcd4', teal: '#009688', green: '#4caf50', 'light-green': '#8bc34a', lime: '#cddc39', yellow: '#ffeb3b', amber: '#ffc107', orange: '#ff9800', 'deep-orange': '#ff6f22', brown: '#795548', 'light-grey': '#bdbdbd', grey: '#9e9e9e', 'dark-grey': '#606060', 'blue-grey': '#607d8b', black: '#000000', white: '#ffffff', 'primary-text': '#152028', 'secondary-text': '#56656b', disabled: '#bdbdbd' }));
const ICON_NAME = /^[^\s:<>"]{1,40}:(?=\S)[^\x00-\x1f\x7f<>"]{1,200}$/;
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'light-dark', 'contrast-color', 'alpha', 'device-cmyk', 'var', 'env', 'attr', 'if', 'inherit', 'media', 'supports', 'style', 'calc', 'min', 'max', 'clamp', 'round', 'mod', 'rem', 'abs', 'sign', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'pow', 'sqrt', 'hypot', 'log', 'exp', 'random', 'random-item', 'progress', 'sibling-index', 'sibling-count']);
const NEWER_KEYWORDS = new Set(['accentcolor', 'accentcolortext', 'mark', 'marktext', 'buttonborder', 'selecteditem', 'selecteditemtext']);
const newerColor = (color) => {
    let depth = 0;
    for (const char of color) {
        depth += char === '(' ? 1 : char === ')' ? -1 : 0;
        if (depth < 0 || !depth && char === ';')
            return false;
    }
    if (!color.includes('('))
        return NEWER_KEYWORDS.has(color.trim().toLowerCase());
    const names = Array.from(color.matchAll(/([-\w\u0080-\uffff]+)\(/g), match => match[1].toLowerCase());
    return !depth && names.length > 0 && names.every(name => name.startsWith('--') || COLOR_FUNCTIONS.has(name));
};
const graphemes = (text) => typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter().segment(text), part => part.segment) : text.match(/\P{M}[\p{M}\p{Emoji_Modifier}]*(?:\u200d\P{M}[\p{M}\p{Emoji_Modifier}]*)*|\p{M}+/gu) ?? [];
const cssColor = (color) => { const fallback = THEME_COLORS.get(color); return fallback ? `var(--${color}-color, ${fallback})` : color; };
function detectionStyles(option) {
    const styles = new Map(STYLE_TYPES.map(type => [type, { ...DETECTION_STYLES[type] }]));
    if (option === undefined)
        return styles;
    if (!option || typeof option !== 'object' || Array.isArray(option))
        throw new Error('detection_styles must list detection types such as person, each with an icon, a color or both');
    for (const [type, style] of Object.entries(option)) {
        if (!STYLE_TYPES.includes(type))
            throw new Error(`detection_styles: ${type.slice(0, 40)} is not a detection type such as person or motion, or known_person`);
        if (!style || typeof style !== 'object' || Array.isArray(style))
            throw new Error(`detection_styles: give ${type} an icon, a color or both`);
        const other = Object.keys(style).find(key => key !== 'icon' && key !== 'color');
        if (other !== undefined)
            throw new Error(`detection_styles: ${type} takes only icon and color, not ${other.slice(0, 40)}`);
        const { icon, color } = style;
        if (icon !== undefined && !(typeof icon === 'string' && (icon === 'none' || ICON_NAME.test(icon))))
            throw new Error(`detection_styles: the icon of ${type} must be an icon such as mdi:walk, or none`);
        if (color === null)
            throw new Error(`detection_styles: the color of ${type} is empty. Put a color that starts with # in quotes, such as "#ff9800"`);
        if (typeof color === 'string' && color.length > 200)
            throw new Error(`detection_styles: the color of ${type} is longer than 200 characters`);
        const supported = typeof color === 'string' && (THEME_COLORS.has(color) || CSS.supports('color', color));
        if (color !== undefined && (typeof color !== 'string' || /url\(|src\(|\\|[{}!]/i.test(color) || !supported && !newerColor(color)))
            throw new Error(`detection_styles: the color of ${type} must be a color such as red or "#ff9800"`);
        const own = styles.get(type);
        if (typeof icon === 'string')
            own.icon = icon;
        if (supported)
            own.color = color;
    }
    return styles;
}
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
const PERSON_NAME = /^[^\x00-\x1f\x7f]{1,128}$/u;
const DETECTION_TEXT = {
    nl: { person: 'Persoon', known_person: 'Bekende persoon', stranger: 'Onbekende persoon', pet: 'Huisdier', dog: 'Hond', dog_lick: 'Likkende hond', dog_poop: 'Poepende hond', vehicle: 'Voertuig', ring: 'Aangebeld', linked: 'Gekoppelde gebeurtenis', package_delivered: 'Pakket bezorgd', package_taken: 'Pakket meegenomen', package_stranded: 'Pakket achtergebleven', loitering: 'Rondhangen', crying: 'Huilen', sound: 'Geluid', radar_motion: 'Radarbeweging', motion: 'Beweging', unclassified: 'Type onbekend' },
    en: { person: 'Person', known_person: 'Known person', stranger: 'Unknown person', pet: 'Pet', dog: 'Dog', dog_lick: 'Dog licking', dog_poop: 'Dog defecating', vehicle: 'Vehicle', ring: 'Doorbell pressed', linked: 'Linked event', package_delivered: 'Package delivered', package_taken: 'Package taken', package_stranded: 'Package left behind', loitering: 'Loitering', crying: 'Crying', sound: 'Sound', radar_motion: 'Radar motion', motion: 'Motion', unclassified: 'Unclassified' }
};
const EVENTS_TEXT = {
    nl: { syncClock: 'Synchroniseer met de beeldklok', syncInfo: 'Kan extra opnames laden. Bij twijfel gelden de HomeBase-tijden.', syncReadError: 'Voorkeur niet geladen. De speler gebruikt de HomeBase-tijden.', syncWriteError: 'Opslaan niet bevestigd. Controleer je keuze als je camerareeksen opnieuw opent.',
        tracks: 'Camerareeksen', playTrack: 'Reeks afspelen', clips: 'clips', replay: 'Reeks opnieuw afspelen', seek: 'Positie in reeks', options: 'Afspeelopties', pauseTrack: 'Reeks pauzeren', muteTrack: 'Dempen', fullTrack: 'Volledig scherm', noTracks: 'Geen camerareeksen in deze selectie.', singleBusy: 'HomeBase is bezig. Niets verwijderd.', singleExpired: 'Selectie verlopen. Kies de opname opnieuw.', singleChanged: 'Opname gewijzigd. Controleer de lijst.', singleStation: 'De HomeBase heeft de opname niet verwijderd.', singleDisconnected: 'Geen verbinding met de HomeBase. Niets verzonden.', singleRejected: 'Verwijdering geweigerd.', singleUnknown: 'Resultaat onbekend. Controleer de opname in de Eufy-app. Verwijder niet opnieuw.', bounded: 'Opnames van deze dag kunnen ontbreken op HomeBase 2.', noMatch: 'Geen passende opnames in deze lijst.', previewOnly: 'Alleen voorbeeldbeeld', storage: 'Onvoldoende opslag voor deze opname. Sluit andere opnames of probeer Native.', title: 'Gebeurtenissen', all: 'Alle camera’s', camera: 'Camera', date: 'Datum', show: 'Opnames tonen', hint: 'Kies een dag en toon de bestaande HomeBase-opnames.', loading: 'Opnames laden…', preparing: 'Opname voorbereiden…', calendar: 'Kalender', month: 'Maand', year: 'Jaar', calendarHint: '• Opnames op deze HomeBase (alle camera’s)', calendarActivity: '• Activiteit op deze HomeBase', calendarUnlisted: '◦ Activiteit, maar geen opnames in de lijst', calendarMatch: '• Opnames die aan de filters voldoen', calendarChecking: 'Opnamedagen controleren…', calendarPartial: 'Niet alle dagen zijn gecontroleerd. Open de kalender opnieuw om het nog eens te proberen.', calendarError: 'Opnamedagen niet beschikbaar voor deze gebruiker of HomeBase.', prev: 'Vorige opname', next: 'Volgende opname', close: 'Sluiten', pagePrev: 'Vorige pagina', pageNext: 'Volgende pagina', none: 'Geen opnames op deze dag voor deze camera.', results: 'opnames', time: 'HomeBase-tijd', noThumb: 'Geen voorbeeldbeeld', expired: 'Opnamelink verlopen. Laad de datum opnieuw.', error: 'Opnames niet beschikbaar. Probeer de datum opnieuw.', incomplete: 'De volledige dag kon niet worden bevestigd. Probeer opnieuw.', live: 'Sluit de livebeelden voordat je opnames laadt.', stopping: 'De vorige live-sessie wordt nog afgesloten. Probeer het zo opnieuw.', busy: 'Een andere opname wordt voorbereid. Probeer het zo opnieuw.', stopped: 'Gestopt. Tik op Opnames tonen om verder te kijken.', type: 'Type', allTypes: 'Alle typen', noneType: 'Geen opnames van dit type op deze dag voor deze camera.', noneTypes: 'Geen opnames van deze typen op deze dag voor deze camera.', dayPrev: 'Vorige dag', dayNext: 'Volgende dag', today: 'Vandaag', download: 'Downloaden', downloadTitle: 'Deze opname als MP4-bestand opslaan', downloadExpired: 'De downloadlink is verlopen. Open de opname opnieuw om hem te downloaden.', waiting: 'Wachten tot de opname klaar is…', notFound: 'Geen opname van deze camera op dat moment.', linkTime: 'Deze opnamelink heeft geen geldige tijd.', sound: 'Geluid aan', muted: 'Speelt af zonder geluid.', select: 'Selecteren', selectAll: 'Alles selecteren', selectNone: 'Niets selecteren', selected: '{n} geselecteerd', delete: 'Verwijderen', deleteTitle: 'Deze opname van de HomeBase verwijderen', cancel: 'Annuleren', deleteOne: 'Deze opname verwijderen?', deleteMany: '{n} opnames verwijderen?', deleteWarning: 'Verwijderde opnames verdwijnen van de HomeBase en zijn niet terug te halen.', deleting: 'Opnames verwijderen…', deleted: '{n} verwijderd', deleteFailed: 'Niet alle opnames konden worden verwijderd.', deleteChanged: 'De lijst was veranderd, dus er is niets verwijderd. Controleer hem en probeer het opnieuw.', deleteNone: 'Er is niets verwijderd. Probeer het opnieuw.', guardMode: 'Beveiligingsmodus' },
    en: { syncClock: 'Sync using the video clock', syncInfo: 'May load extra clips. Uncertain readings use HomeBase times.', syncReadError: 'Could not load your preference. Using HomeBase times.', syncWriteError: 'Save not confirmed. Check your choice when you reopen camera tracks.',
        tracks: 'Camera tracks', playTrack: 'Play track', clips: 'clips', replay: 'Replay track', seek: 'Track position', options: 'Playback options', pauseTrack: 'Pause track', muteTrack: 'Mute', fullTrack: 'Full screen', noTracks: 'No camera tracks in this selection.', singleBusy: 'HomeBase is busy. Nothing deleted.', singleExpired: 'Selection expired. Select the recording again.', singleChanged: 'Recording changed. Check the list.', singleStation: 'The HomeBase did not delete the recording.', singleDisconnected: 'HomeBase disconnected. Nothing sent.', singleRejected: 'Deletion rejected.', singleUnknown: 'Outcome unknown. Check the recording in the Eufy app. Do not retry.', bounded: 'Some HomeBase 2 recordings for this day may be missing.', noMatch: 'No matching recordings in this list.', previewOnly: 'Preview only', storage: 'Not enough recording storage. Close other recordings or try Native.', title: 'Events', all: 'All cameras', camera: 'Camera', date: 'Date', show: 'Show recordings', hint: 'Choose a day to view existing HomeBase recordings.', loading: 'Loading recordings…', preparing: 'Preparing recording…', calendar: 'Calendar', month: 'Month', year: 'Year', calendarHint: '• Recordings on this HomeBase (all cameras)', calendarActivity: '• Activity on this HomeBase', calendarUnlisted: '◦ Activity, but no recordings in the list', calendarMatch: '• Recordings matching the filters', calendarChecking: 'Checking recording days…', calendarPartial: 'Some days could not be checked. Reopen the calendar to try again.', calendarError: 'Recording days unavailable for this user or HomeBase.', prev: 'Previous recording', next: 'Next recording', close: 'Close', pagePrev: 'Previous page', pageNext: 'Next page', none: 'No recordings for this camera and day.', results: 'recordings', time: 'HomeBase time', noThumb: 'No preview available', expired: 'Recording link expired. Load the date again.', error: 'Recordings unavailable. Load the date again.', incomplete: 'The complete day could not be confirmed. Try again.', live: 'Close live viewers before loading recordings.', stopping: 'The previous live session is still stopping. Try again shortly.', busy: 'Another recording is being prepared. Try again shortly.', stopped: 'Stopped. Tap Show recordings to continue.', type: 'Type', allTypes: 'All types', noneType: 'No recordings of this type for this camera and day.', noneTypes: 'No recordings of these types for this camera and day.', dayPrev: 'Previous day', dayNext: 'Next day', today: 'Today', download: 'Download', downloadTitle: 'Save this recording as an MP4 file', downloadExpired: 'The download link expired. Open the recording again to download it.', waiting: 'Waiting for the recording to finish…', notFound: 'No recording of this camera at that moment.', linkTime: 'This recording link has no valid time.', sound: 'Enable sound', muted: 'Playing without sound.', select: 'Select', selectAll: 'Select all', selectNone: 'Select none', selected: '{n} selected', delete: 'Delete', deleteTitle: 'Delete this recording from the HomeBase', cancel: 'Cancel', deleteOne: 'Delete this recording?', deleteMany: 'Delete {n} recordings?', deleteWarning: 'Deleted recordings are removed from the HomeBase and cannot be restored.', deleting: 'Deleting recordings…', deleted: '{n} deleted', deleteFailed: 'Not every recording could be deleted.', deleteChanged: 'The list had changed, so nothing was deleted. Check it and try again.', deleteNone: 'Nothing was deleted. Try again.', guardMode: 'Guard mode' }
};
const MODE_TEXT_NL = { Away: 'Afwezig', Home: 'Thuis', Schedule: 'Schema', 'Custom 1': 'Aangepast 1', 'Custom 2': 'Aangepast 2', 'Custom 3': 'Aangepast 3', Off: 'Uit', Geofencing: 'Geofencing', Disarmed: 'Uitgeschakeld' };
const MODE_ROWS = 5000;
const MODE_TIME_LIMIT = 8.64e12;
const DAY_BEFORE = 14 * 3_600_000, DAY_AFTER = 36 * 3_600_000;
function modeHistory(result, entities, day, zone) {
    const changes = [];
    if (!result || typeof result !== 'object')
        return changes;
    for (const entity of entities) {
        const rows = result[entity];
        if (!Array.isArray(rows))
            continue;
        let known;
        for (const row of rows.slice(0, MODE_ROWS)) {
            const state = row?.s, time = typeof row?.lc === 'number' ? row.lc : row?.lu;
            if (typeof state !== 'string' || !state || state === 'unknown' || state === 'unavailable' || typeof time !== 'number' || !(Math.abs(time) <= MODE_TIME_LIMIT))
                continue;
            const before = known;
            known = state;
            if (before === undefined || before === state)
                continue;
            const local = wallClock(time * 1000, zone);
            if (local.startsWith(`${day}T`))
                changes.push({ entity, wall: local, state: state.slice(0, 64) });
        }
    }
    return changes.sort((a, b) => a.wall < b.wall ? -1 : a.wall > b.wall ? 1 : 0);
}
function shieldIcon() {
    const icon = document.createElement('span');
    icon.className = 'mode-icon';
    icon.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M12 2 4 5v6c0 5.2 3.4 10 8 11.3 4.6-1.3 8-6.1 8-11.3V5z');
    svg.append(path);
    icon.append(svg);
    return icon;
}
const DELETE_LIMIT = 100;
function checkBadge() {
    const badge = document.createElement('span');
    badge.className = 'check';
    badge.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z');
    svg.append(path);
    badge.append(svg);
    return badge;
}
const DAY_STEP_WAIT = 500;
const LINK_EARLY = 2_000, LINK_LATE = 30_000;
const LINK_RETRY = 15_000, LINK_WAIT = 5 * 60_000;
const LINK_NEAR = 60_000;
function linkMoment(value) {
    const text = value.trim().replace(/^(\d{4}-\d\d-\d\d) /, '$1T').replace(/ (\d\d:?\d\d)$/, '+$1').replace(/(\.\d{3})\d+/, '$1').replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
    return /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(text) ? Date.parse(text) : NaN;
}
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
const wall = (time) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(time) ? Date.parse(`${time.slice(0, 19)}Z`) : NaN;
class EufyChoiceList {
    filter;
    card;
    changed;
    opening;
    chosen = [];
    key = '';
    displayKey = '';
    options = [];
    all = '';
    button;
    valueEl;
    panel;
    boxEls = [];
    constructor(filter, card, changed, opening) {
        this.filter = filter;
        this.card = card;
        this.changed = changed;
        this.opening = opening;
        this.button = filter.querySelector('.choice');
        this.valueEl = this.button.querySelector('.choice-value');
        this.panel = filter.querySelector('.choices');
        this.button.onclick = () => this.show(this.panel.hidden);
        this.panel.onchange = event => this.pick(event.target);
        filter.addEventListener('focusout', event => { const next = event.relatedTarget; if (next instanceof Node && !filter.contains(next) && !this.within(next))
            this.show(false); });
    }
    update(options, all) {
        this.options = options;
        this.all = all;
        const key = JSON.stringify([all, options]);
        const displayKey = `${key}|${this.chosen.join()}`;
        if (displayKey === this.displayKey)
            return;
        this.displayKey = displayKey;
        if (key !== this.key) {
            this.key = key;
            const focused = this.filter.getRootNode().activeElement, value = focused instanceof HTMLInputElement && this.panel.contains(focused) ? focused.value : undefined;
            this.panel.replaceChildren(...[['', all], ...options].map(([value, text]) => { const label = document.createElement('label'), box = document.createElement('input'); box.type = 'checkbox'; box.value = value; label.append(box, text); return label; }));
            this.boxEls = Array.from(this.panel.querySelectorAll('input'));
            if (value !== undefined)
                (this.boxEls.find(box => box.value === value) ?? this.boxEls[0])?.focus({ preventScroll: true });
            this.place();
        }
        const chosenSet = new Set(this.chosen);
        for (const box of this.boxEls)
            box.checked = box.value === '' ? !chosenSet.size : chosenSet.has(box.value);
        const names = new Map(options);
        this.valueEl.textContent = this.chosen.length ? this.chosen.map(value => names.get(value) ?? value).join(', ') : all;
    }
    pick(box) {
        const chosen = box.value === '' ? [] : this.options.map(([value]) => value).filter(value => value === box.value ? box.checked : this.chosen.includes(value)), changed = chosen.join() !== this.chosen.join();
        this.chosen = chosen;
        this.displayKey = '';
        this.update(this.options, this.all);
        if (changed)
            this.changed();
    }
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
    within(node) { for (let n = this.filter.getRootNode().host; n; n = n instanceof ShadowRoot ? n.host : n.parentNode)
        if (n === node)
            return true; return false; }
    outside = (event) => { if (!event.composedPath().includes(this.filter))
        this.show(false); };
    escape = (event) => { if (event.key !== 'Escape')
        return; event.preventDefault(); event.stopPropagation(); this.show(false); this.button.focus(); };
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
function clipSeconds(clip) {
    const seconds = (wall(clip.end) - wall(clip.start)) / 1000;
    return Number.isFinite(seconds) && seconds > 0 ? seconds : 1;
}
function trackParts(clips, measured) {
    const intervals = clips.map(clip => {
        const timing = measured?.get(clip);
        const stamp = wall(clip.start) + (timing?.offset ?? 0) * 1000;
        return { clip, stamp, seconds: timing?.duration ?? clipSeconds(clip), measured: !!timing };
    });
    const origin = Math.min(...intervals.map(p => p.stamp));
    const parts = intervals.map(p => {
        const start = (p.stamp - origin) / 1000;
        return { ...p, start, end: start + p.seconds };
    });
    return { origin, parts, total: Math.max(...parts.map(p => p.end)) };
}
function covers(part, position) {
    return part.start <= position && position < part.end;
}
function coveringOrNext(parts, position) {
    let upcoming;
    for (const part of parts) {
        if (covers(part, position))
            return part;
        if (part.start > position && (!upcoming || part.start < upcoming.start))
            upcoming = part;
    }
    return upcoming;
}
function trackOffset(part, position, paused) {
    const time = Math.max(0, Math.min(part.seconds, position - part.start));
    const instant = part.stamp + (position - part.start) * 1000;
    return { time, instant, fraction: part.measured ? undefined : time / part.seconds, paused };
}
function trackTime(seconds) {
    return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}
export class EufyEventsCard extends HTMLElement {
    config = {};
    styles = detectionStyles(undefined);
    ha;
    sessionConnection;
    sessionUser;
    records = [];
    tracking = false;
    track;
    ahead;
    retiring;
    clock;
    loadingPosition;
    pictureTimes;
    clockRequest;
    dragClock;
    pausedSeek;
    nativeReplay = false;
    handoff;
    days = new Set();
    dayTypes = new Map();
    calendarReady = false;
    freshDayVersion;
    monthLoad;
    checking;
    refreshAfterMonth = false;
    page = 0;
    selected = -1;
    controller;
    job = Promise.resolve();
    active = false;
    settleUntil = 0;
    urls = new Map();
    playback = new EufyRecordingPlayback();
    controls;
    diagnostics;
    listDiagnostics;
    observer;
    rendered;
    cameraList;
    typeList;
    pendingLoad;
    loadedDate = '';
    ended = new WeakMap();
    dayLists = new WeakMap();
    unlisted = new Map();
    autoPending = false;
    inView = false;
    autoDate = '';
    empty = false;
    outageArmed = false;
    previewing = false;
    renderedCameras = '';
    retry = false;
    marked = '';
    calendarLanguage = '';
    calendarOptionsKey = '';
    waiting = false;
    linked = false;
    dataTextEls;
    lastCameras = [];
    lastRecordingAccess = "";
    lastHassKey = '';
    labelLang = '';
    recordsVersion = 0;
    typesKey = '';
    selecting = false;
    chosen = new Set();
    deleting = false;
    deleteKey = '';
    pendingDelete;
    notice;
    showing;
    halted = false;
    owed = false;
    modes;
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
    bounded(id) {
        const caps = this.ha?.states[id]?.attributes.capabilities;
        return caps?.recordingPreviews?.available === true && caps.recordings?.available !== true;
    }
    hasPreviews() {
        const chosen = this.cameraList.chosen;
        return this.cameras().some(id => (!chosen.length || chosen.includes(id)) && this.bounded(id));
    }
    coverage(data, cameras) {
        const expected = new Set([...cameras].filter(id => this.bounded(id)));
        if (!expected.size)
            return data.complete === true && data.preview_entities === undefined;
        const listed = data.preview_entities;
        return data.complete === false && Array.isArray(listed) && listed.length === expected.size &&
            listed.every(id => typeof id === 'string' && expected.delete(id));
    }
    activityMarks() { return this.cameras().some(id => this.bounded(id)); }
    allPreviews() {
        const { states = {}, entities = {} } = this.ha ?? {}, cameras = this.cameras();
        const known = [...Object.keys(states).filter(id => states[id].attributes.viewer_card), ...Object.keys(entities).filter(id => entities[id]?.platform === 'eufy_viewer')];
        const elsewhere = (id) => { const access = states[id]?.attributes.capabilities?.recordings; return access?.available === true || !!access?.reason?.startsWith('standalone_'); };
        return cameras.every(id => this.bounded(id)) && known.every(id => !id.startsWith('camera.') || cameras.includes(id) || elsewhere(id)) ? cameras.join() : '';
    }
    emptyDay() { return this.records.length ? undefined : this.ended.get(this.records); }
    playbackId(row) {
        if (!row.preview)
            return this.bounded(row.entity_id) ? undefined : row.id;
        const access = this.ha?.states[row.entity_id]?.attributes.capabilities?.recordingPlayback;
        return this.bounded(row.entity_id) && access?.available === true && typeof row.playback_id === 'string' &&
            row.playback_id !== row.id && /^[a-f0-9]{32}$/.test(row.playback_id) ? row.playback_id : undefined;
    }
    adjacent(step) {
        if (this.track) {
            const current = this.track.indexOf(this.showing);
            return current < 0 ? -1 : this.filtered().indexOf(this.track[current + step]);
        }
        const records = this.filtered();
        for (let i = this.selected + step; i >= 0 && i < records.length; i += step)
            if (this.playbackId(records[i]))
                return i;
        return -1;
    }
    setTracking(enabled) {
        this.tracking = enabled;
        this.clockRequest = undefined;
        this.pictureTimes = undefined;
        this.q('.clock-setting').hidden = !enabled || this.q('.track-toggle').hidden;
        if (enabled)
            void this.clockPreference();
        this.q('.track-toggle').setAttribute('aria-pressed', String(enabled));
        this.q('.track-hint').hidden = true;
    }
    async clockPreference(value) {
        const key = 'eufy_viewer.picture_clock';
        const input = this.q('.clock-sync');
        const request = this.clockRequest = Symbol();
        input.checked = value ?? false;
        input.disabled = true;
        this.q('.clock-read-error').hidden = this.q('.clock-write-error').hidden = true;
        this.trackButtons();
        let timeout;
        try {
            const result = await Promise.race([
                this.ha.callWS(value === undefined ? { type: 'frontend/get_user_data', key } : { type: 'frontend/set_user_data', key, value }),
                new Promise((_, reject) => { timeout = window.setTimeout(reject, 3000); }),
            ]);
            if (request !== this.clockRequest)
                return;
            if (value === undefined)
                input.checked = result?.value === true;
        }
        catch {
            if (request !== this.clockRequest)
                return;
            this.q(value === undefined ? '.clock-read-error' : '.clock-write-error').hidden = false;
        }
        finally {
            clearTimeout(timeout);
        }
        this.clockRequest = undefined;
        this.pictureTimes = input.checked ? new WeakMap() : undefined;
        input.disabled = false;
        this.trackButtons();
    }
    trackButtons() {
        for (const button of this.shadowRoot.querySelectorAll('.play-track'))
            button.disabled = this.deleting || this.selecting || !!this.clockRequest;
    }
    tracks(records) {
        const groups = new Map();
        if (!this.tracking)
            return groups;
        const rows = new Map(records.map(row => [row.id, row]));
        if (rows.size !== records.length)
            return groups;
        const forward = new Map(), incoming = new Map();
        for (const row of records) {
            const next = row.track_next_id && rows.get(row.track_next_id);
            if (!next || row.preview || next.preview || !(wall(row.start) < wall(next.start)) ||
                row.start.slice(0, 10) !== next.start.slice(0, 10) || !this.playbackId(row) || !this.playbackId(next))
                continue;
            forward.set(row, next);
            incoming.set(next, (incoming.get(next) ?? 0) + 1);
        }
        for (const first of forward.keys()) {
            if (incoming.has(first))
                continue;
            const clips = [first];
            let next = forward.get(first);
            while (next && incoming.get(next) === 1) {
                clips.push(next);
                next = forward.get(next);
            }
            if (clips.some(row => row.entity_id !== first.entity_id))
                for (const clip of clips)
                    groups.set(clip, clips);
        }
        return groups;
    }
    discardNext() {
        const ahead = this.ahead;
        if (!ahead)
            return;
        this.ahead = undefined;
        const pending = ahead.pending;
        const release = ahead.discard();
        if (!pending)
            this.retiring = release.finally(() => { this.retiring = undefined; });
    }
    currentPart() {
        return this.clock?.parts.find(p => p.clip === this.showing);
    }
    needsClock(clip) {
        return !!this.pictureTimes && !this.pictureTimes.has(clip) && clipSeconds(clip) >= 5;
    }
    async measurePicture(clip, url, signal) {
        const times = this.pictureTimes;
        if (!times || !this.needsClock(clip) || !this.track?.includes(clip))
            return;
        const start = wall(clip.start) / 1000 % 86400;
        const timing = await pictureClock(url, start, signal);
        if (signal.aborted || times !== this.pictureTimes || !this.track?.includes(clip))
            return;
        const valid = timing && Math.abs(timing.duration - clipSeconds(clip)) <= 2;
        times.set(clip, valid ? timing : null);
        if (!valid)
            return;
        this.drawTrack();
        this.updatePosition(this.q('video'));
    }
    continuation() {
        const current = this.currentPart();
        if (!current)
            return;
        const next = coveringOrNext(this.clock.parts, current.end);
        if (next)
            return { clip: next.clip, offset: trackOffset(next, current.end, false) };
    }
    prepareNext(video) {
        if (!this.track || !this.showing || !this.ha || !this.playback.current ||
            video.hidden || video.paused || video.currentTime < .4 || video.ended ||
            video.duration - video.currentTime > 60 || this.controller?.signal.aborted ||
            document.visibilityState !== 'visible')
            return;
        const current = this.currentPart(), position = this.trackPosition(video);
        if (!current || position === undefined || this.dragClock || this.retiring || this.handoff)
            return;
        const next = this.continuation()?.clip ?? (current.measured && this.clock?.parts.find(p => p.clip !== current.clip && p.end > position && p.start <= position + 12 &&
            this.needsClock(p.clip))?.clip);
        if (this.ahead) {
            const prepared = this.clock?.parts.find(p => p.clip.id === this.ahead?.id);
            if (!prepared || prepared.end > position || this.ahead.pending)
                return;
            this.discardNext();
            return;
        }
        if (next)
            this.prepareAngle(next, video);
    }
    prepareAngle(next, video, onDemand = false) {
        if (!this.ha || !this.playbackId(next) || !this.filtered().includes(next))
            return;
        this.ahead = new NextRecording(next.id, next.entity_id, recordingMode(), this.ha, Boolean(video.canPlayType('video/mp4; codecs="hvc1.1.6.L153.B0"')), next.start, () => {
            this.settleUntil = Math.max(this.settleUntil, performance.now() + RECORDING_SETTLE_MS);
        }, (url, signal) => this.measurePicture(next, url, signal), onDemand);
    }
    leaveEnd() {
        if (this.handoff && this.ahead)
            this.ahead.onDemand = false;
        this.handoff = undefined;
        this.nativeReplay = false;
    }
    acceptNativeSeek(video) {
        if ((!this.handoff && !this.nativeReplay) || !this.track || this.loadingPosition ||
            video.ended || !(video.currentTime < video.duration))
            return false;
        if (!video.paused && video.currentTime < .5)
            return false;
        this.leaveEnd();
        if (!this.playback.current)
            this.play(this.selected, this.resumePosition(video));
        else {
            this.updatePosition(video);
            this.transport(video);
        }
        return true;
    }
    async finishTrack(video, signal) {
        if (this.handoff || this.nativeReplay || !video.ended || signal.aborted)
            return;
        const handoff = this.handoff = Symbol();
        let retrying;
        while (!signal.aborted && this.handoff === handoff && !video.hidden && this.track &&
            this.q('dialog').open && document.visibilityState === 'visible') {
            if (this.acceptNativeSeek(video))
                return;
            if (this.retiring) {
                await this.retiring;
                continue;
            }
            const next = this.continuation();
            if (!this.ahead && next && this.needsClock(next.clip))
                this.prepareAngle(next.clip, video, true);
            const ahead = this.ahead;
            const candidate = ahead && this.track.find(clip => clip.id === ahead.id);
            if (ahead && candidate && this.needsClock(candidate)) {
                const ready = await ahead.inspected();
                if (signal.aborted || this.ahead !== ahead || this.handoff !== handoff || this.acceptNativeSeek(video))
                    return;
                if (ready) {
                    if (this.needsClock(candidate))
                        this.pictureTimes?.set(candidate, null);
                    continue;
                }
                const reclaim = ahead.storageFull && this.playback.current && candidate === next?.clip && candidate !== retrying;
                if (!ahead.onDemand || reclaim) {
                    retrying = candidate;
                    this.discardNext();
                    if (reclaim) {
                        this.saveable(false);
                        await this.playback.clear();
                    }
                    continue;
                }
            }
            if (ahead && next && ahead.id !== next.clip.id) {
                this.discardNext();
                continue;
            }
            this.handoff = undefined;
            if (next)
                this.play(this.filtered().indexOf(next.clip), next.offset);
            else {
                this.discardNext();
                this.paintPosition(this.clock.total);
                this.nativeReplay = true;
                this.transport(video);
            }
            return;
        }
    }
    drawTrack() {
        const timeline = this.q('.track-line'), dialog = this.q('dialog'), clips = this.track;
        dialog.classList.toggle('track-mode', !!clips);
        const video = this.q('video');
        video.controls = !clips || dialog.classList.contains('show-options');
        this.q('.track-panel').hidden = !clips;
        timeline.hidden = !clips;
        const hadFocus = timeline.contains(this.shadowRoot.activeElement);
        timeline.replaceChildren();
        if (!clips) {
            this.leaveEnd();
            this.dragClock = undefined;
            this.clock = this.loadingPosition = this.pausedSeek = undefined;
            this.discardNext();
            this.q('.track-options').setAttribute('aria-expanded', 'false');
            dialog.classList.remove('show-options');
            return;
        }
        this.clock = trackParts(clips, this.pictureTimes);
        const { parts, total } = this.dragClock ?? this.clock;
        if (this.showing)
            this.q('.player-title').textContent = this.playerTitle(this.showing);
        this.transport(video);
        const cameras = [...new Set(clips.map(c => c.entity_id))];
        timeline.setAttribute('aria-label', this.text.tracks);
        const range = this.q('.track-seek');
        range.setAttribute('aria-label', this.text.seek);
        if (range.max !== String(total))
            range.max = String(total);
        this.q('.total-time').textContent = trackTime(total);
        const names = document.createElement('div'), lanes = document.createElement('div');
        names.className = 'lane-names';
        lanes.className = 'lanes';
        const rows = new Map();
        for (const id of cameras) {
            const row = document.createElement('div'), label = document.createElement('span');
            label.textContent = label.title = this.name(id);
            row.className = 'lane';
            rows.set(id, row);
            names.append(label);
            lanes.append(row);
        }
        for (const [index, part] of parts.entries()) {
            const { clip, start, seconds } = part;
            const segment = document.createElement('button');
            segment.type = 'button';
            segment.style.left = 100 * start / total + '%';
            segment.style.width = 100 * seconds / total + '%';
            const text = this.name(clip.entity_id) + ' ' + new Date(part.stamp).toISOString().slice(11, 19);
            segment.textContent = text;
            segment.title = text + ' · ' + trackTime(seconds);
            segment.setAttribute('aria-label', (index + 1) + '/' + clips.length + ' ' + segment.title);
            if (clip === this.showing)
                segment.setAttribute('aria-current', 'step');
            segment.onclick = () => {
                if (this.track !== clips)
                    return;
                const video = this.q('video');
                if (this.showing === clip && !this.loadingPosition && !video.hidden && this.playback.current) {
                    this.leaveEnd();
                    video.currentTime = 0;
                    void video.play().catch(() => { });
                }
                else
                    this.chooseRecording(this.filtered().indexOf(clip));
            };
            rows.get(clip.entity_id).append(segment);
        }
        timeline.append(names, lanes);
        const active = timeline.querySelector('[aria-current]');
        if (hadFocus)
            active?.focus({ preventScroll: true });
        if (active)
            timeline.scrollTop = active.getBoundingClientRect().top - timeline.getBoundingClientRect().top - 44;
        this.paintPosition(this.trackPosition(video) ?? this.currentPart()?.start ?? 0);
    }
    transport(video) {
        if (!this.track)
            return;
        const finished = video.ended && this.nativeReplay;
        const waiting = !!this.handoff || (video.ended && !finished);
        const toggle = this.q('.track-transport');
        toggle.disabled = !!this.loadingPosition || video.hidden || waiting;
        toggle.classList.toggle('track-replay', finished);
        toggle.dataset.icon = finished ? 'replay' : video.paused ? 'play' : 'pause';
        toggle.title = waiting ? this.text.preparing : finished ? this.text.replay : video.paused ? this.text.playTrack : this.text.pauseTrack;
        toggle.setAttribute('aria-label', toggle.title);
        const sound = this.q('.track-mute');
        sound.dataset.icon = video.muted ? 'muted' : 'volume';
        sound.title = video.muted ? this.text.sound : this.text.muteTrack;
        sound.setAttribute('aria-label', sound.title);
        const full = this.q('.track-full');
        full.disabled = video.hidden;
        full.title = this.text.fullTrack;
        full.setAttribute('aria-label', full.title);
    }
    toggleTrack(video) {
        if (!this.track || this.loadingPosition || this.handoff || video.hidden)
            return;
        if (video.ended) {
            if (this.nativeReplay)
                this.play(this.filtered().indexOf(this.track[0]));
            return;
        }
        if (!video.paused)
            video.pause();
        else
            void video.play().catch(() => { });
    }
    paintPosition(seconds) {
        if (!this.clock)
            return;
        const { origin, total } = this.dragClock ?? this.clock;
        const range = this.q('.track-seek');
        if (this.dragClock)
            seconds = range.valueAsNumber;
        else
            range.value = String(seconds);
        const time = new Date(origin + Math.round(seconds * 1000)).toISOString().slice(11, 19);
        this.q('.track-clock').textContent = time;
        this.q('.elapsed-time').textContent = trackTime(seconds);
        range.setAttribute('aria-valuetext', time + ' · ' + trackTime(seconds) + ' / ' + trackTime(total));
        this.q('.track-panel').style.setProperty('--position', 100 * seconds / total + '%');
    }
    trackPosition(video) {
        const part = this.currentPart();
        if (!part)
            return;
        if (this.handoff)
            return part.end;
        if (this.loadingPosition?.instant !== undefined)
            return (this.loadingPosition.instant - this.clock.origin) / 1000;
        if (this.loadingPosition)
            return part.start + this.loadingPosition.time;
        if (video.hidden || !Number.isFinite(video.duration) || !video.duration)
            return;
        if (video.paused && this.pausedSeek && video.currentTime === this.pausedSeek.media)
            return part.start + this.pausedSeek.offset;
        this.pausedSeek = undefined;
        const elapsed = part.measured ? Math.min(part.seconds, video.currentTime) :
            part.seconds * Math.min(1, video.currentTime / video.duration);
        return Math.min(part.end, part.start + Math.round(elapsed * 1000) / 1000);
    }
    resumePosition(video) {
        if (this.loadingPosition)
            return this.loadingPosition;
        const part = this.currentPart(), position = this.trackPosition(video);
        if (part && position !== undefined) {
            const target = trackOffset(part, position, video.paused);
            if (part.measured)
                target.mediaTime = video.currentTime;
            return target;
        }
        return { time: video.currentTime, paused: !video.hidden && video.paused };
    }
    trackLoaded(video) {
        const target = this.loadingPosition;
        if (target?.paused && target.instant !== undefined)
            this.pausedSeek = { media: video.currentTime, offset: target.time };
        this.loadingPosition = undefined;
        this.transport(video);
    }
    updatePosition(video) {
        const position = this.trackPosition(video);
        if (position !== undefined && !this.dragClock)
            this.paintPosition(position);
    }
    chooseRecording(index) {
        const video = this.q('video');
        const position = this.trackPosition(video);
        if (position !== undefined && !video.ended) {
            const record = this.filtered()[index];
            const part = this.clock?.parts.find(p => p.clip === record);
            if (part && (covers(part, position) || this.needsClock(record))) {
                const target = trackOffset(part, position, this.loadingPosition?.paused ?? video.paused);
                this.play(index, { ...target, angle: true });
                return;
            }
        }
        this.play(index);
    }
    endDrag() {
        if (!this.dragClock)
            return;
        const changed = this.clock !== this.dragClock;
        this.dragClock = undefined;
        if (changed)
            this.drawTrack();
    }
    seekTrack(value) {
        this.leaveEnd();
        if (!this.clock)
            return;
        const instant = (this.dragClock ?? this.clock).origin + value * 1000;
        this.endDrag();
        const position = Math.max(0, Math.min((instant - this.clock.origin) / 1000, this.clock.total - .05));
        const current = this.currentPart();
        const { parts } = this.clock;
        const part = current && covers(current, position) ? current :
            parts.find(p => p.clip.entity_id === this.showing?.entity_id && covers(p, position)) ??
                coveringOrNext(parts, position);
        if (!part)
            return;
        const video = this.q('video');
        const paused = this.loadingPosition?.paused ?? (!video.hidden && video.paused && !video.ended);
        const offset = trackOffset(part, position, paused);
        if (part === current && this.playback.current && !this.loadingPosition && !video.hidden && Number.isFinite(video.duration)) {
            video.currentTime = offset.fraction === undefined ? offset.time : offset.fraction * video.duration;
            if (paused)
                this.pausedSeek = { media: video.currentTime, offset: offset.time };
            else if (video.paused)
                void video.play().catch(() => { });
            this.paintPosition(position);
        }
        else
            this.play(this.filtered().indexOf(part.clip), offset);
    }
    cameras() {
        const states = this.ha?.states;
        if (!states)
            return [];
        const found = [];
        const configured = this.config.entities;
        if (configured) {
            const seen = new Set();
            for (const id of configured) {
                if (seen.has(id) || !id.startsWith('camera.'))
                    continue;
                seen.add(id);
                const state = states[id];
                if (state?.attributes.viewer_card && (state.attributes.capabilities?.recordings?.available !== false || this.bounded(id)))
                    found.push(id);
            }
        }
        else {
            for (const id in states) {
                if (!id.startsWith('camera.'))
                    continue;
                const state = states[id];
                if (state.attributes.viewer_card && (state.attributes.capabilities?.recordings?.available !== false || this.bounded(id)))
                    found.push(id);
            }
        }
        return found.sort();
    }
    today() { return this.dayOf(new Date()); }
    dayOf(date) { return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
    name(id) { return this.ha?.states[id]?.attributes.friendly_name ?? id; }
    kind(type) { return DETECTION_TEXT[this.ha?.language?.startsWith('nl') ? 'nl' : 'en'][type] ?? type; }
    kinds(record) { return this.shownTypes(record).map(type => this.kindText(record, type)).join(' · '); }
    shownTypes(record) { const types = record.detections ?? []; return types.includes('stranger') && !record.known ? types.filter(type => type !== 'person') : types; }
    kindText(record, type) { return type === 'person' && record.persons?.length ? `${this.kind(type)}: ${record.persons.join(', ')}` : this.kind(type === 'person' && record.known ? 'known_person' : type); }
    kindLine(record) {
        const line = document.createElement('span'), types = this.shownTypes(record);
        line.className = 'event-type';
        types.forEach((type, index) => {
            const parts = graphemes(this.kindText(record, type)), more = index < types.length - 1, chip = document.createElement('span'), lead = document.createElement('span');
            chip.className = 'kind';
            chip.dataset.type = type;
            chip.dataset.style = type === 'person' && record.known ? 'known_person' : type;
            lead.className = 'kind-lead';
            const last = more && parts.length > 1 ? parts.pop() : '';
            lead.textContent = parts.shift() ?? '';
            chip.append(lead, parts.join(''));
            if (more) {
                const tail = document.createElement('span');
                tail.className = 'kind-tail';
                tail.textContent = `${last}\u00a0·`;
                chip.append(tail);
            }
            this.decorate(chip);
            line.append(chip);
            if (more)
                line.append(' ');
        });
        return line;
    }
    decorate(chip) {
        const style = this.styles.get(chip.dataset.style ?? ''), lead = chip.querySelector('.kind-lead');
        let icon = lead.querySelector('ha-icon');
        if (!style || style.icon === 'none') {
            icon?.remove();
            return;
        }
        if (!icon) {
            icon = document.createElement('ha-icon');
            icon.className = 'kind-icon';
            icon.setAttribute('aria-hidden', 'true');
            lead.prepend(icon);
        }
        icon.setAttribute('icon', style.icon);
        chip.style.setProperty('--kind-color', cssColor(style.color));
    }
    filtered() {
        const available = new Set(this.cameras());
        const cameras = new Set(this.cameraList.chosen.filter(id => available.has(id)));
        const types = this.typeList.chosen.length ? new Set(this.typeList.chosen) : null;
        return this.records.filter(r => available.has(r.entity_id) && (!cameras.size || cameras.has(r.entity_id)) && (!types || r.detections?.some(type => types.has(type)) === true));
    }
    static getStubConfig() { return {}; }
    getCardSize() { return 8; }
    getGridOptions() { return { columns: 12, rows: 'auto', min_columns: 6 }; }
    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        this.shadowRoot.innerHTML = `<style>
      :host{display:block}*{box-sizing:border-box}[hidden]{display:none!important}ha-card{display:block;padding:20px;border-radius:16px;color:var(--primary-text-color,#152028);background:var(--card-background-color,#fff)}
      h2{font-size:21px;margin:0 0 16px}button,input,select{font:inherit;color:inherit}button{cursor:pointer;min-height:42px;padding:8px 13px;border:1px solid var(--divider-color,#d4dadd);border-radius:9px;background:var(--secondary-background-color,#f2f5f6)}button:disabled{opacity:.45;cursor:default}button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible,.status:focus-visible,.player-status:focus-visible{outline:3px solid var(--primary-color,#008c96);outline-offset:2px}
      .filters{display:flex;flex-wrap:wrap;align-items:end;gap:12px}.filters label,.choice-filter{display:grid;gap:5px;font-size:13px}/* A long camera name shortens its filter within the card instead of covering the type filter. */.choice-filter{min-width:0;max-width:100%;grid-template-columns:minmax(0,1fr)}.filters .date,.filters .choice,.calendar-period select{min-height:42px;max-width:100%;padding:8px;border:1px solid var(--divider-color,#d4dadd);border-radius:8px;background:var(--card-background-color,#fff)}/* #370, #463: the camera and type filters draw their own arrow and match the date field, also in WebKit. */.filters .choice{-webkit-appearance:none;appearance:none;padding-right:30px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:right 17px center,right 12px center;background-size:5px 5px;background-repeat:no-repeat}/* An engine without :dir() keeps the arrow and its room on the right. */.filters .choice:dir(rtl){padding-right:8px;padding-left:30px;background-position:left 12px center,left 17px center}@media(forced-colors:active){.filters .choice{padding-right:8px;background-image:none}.filters .choice:dir(rtl){padding-left:8px}.choice:after{content:'▾'}}/* #463: each filter is a button that opens a list to tick. The list lies over the card below the button, within the card. */.choice{display:flex;align-items:center;gap:6px;text-align:start}/* A long choice ends in an ellipsis, the list shows it in full. */.filters .choice{max-width:min(100%,16em)}.choice-value{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.choice-filter{position:relative}.choices{position:absolute;top:calc(100% + 4px);inset-inline-start:0;z-index:2;display:grid;min-width:100%;width:max-content;max-height:min(60vh,360px);overflow:auto;overscroll-behavior:contain;padding:6px;border:1px solid var(--divider-color,#d4dadd);border-radius:8px;background:var(--card-background-color,#fff);box-shadow:0 6px 20px rgba(0,0,0,.2)}.filters .choices label{display:flex;align-items:center;gap:10px;min-height:40px;padding:6px 8px;border-radius:6px;cursor:pointer;font-size:14px;overflow-wrap:anywhere}.choices label:hover{background:var(--secondary-background-color,#f2f5f6)}.choices input{flex:none;width:18px;height:18px;margin:0;accent-color:var(--primary-color,#008c96)}.show{background:var(--primary-color,#008c96);color:var(--text-primary-color,#fff);border-color:transparent}.day-nav{display:flex;flex-wrap:wrap;align-items:end;gap:6px}.day-nav>button{width:42px;padding:0;font-size:22px;line-height:1}.day-nav>.day-today{width:auto;padding:8px 13px;font-size:inherit;line-height:normal}summary{cursor:pointer;padding:14px 0;width:max-content}.calendar{max-width:360px}.days{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;margin-top:10px}.day{padding:6px;position:relative}.day.marked:after{content:'•';position:absolute;bottom:0;left:0;right:0;color:var(--primary-color,#008c96)}/* A HomeBase 2 day with activity whose list loaded without recordings. */.day.unlisted:after{content:'◦';color:var(--secondary-text-color,#56656b)}.day.chosen{outline:2px solid var(--primary-color,#008c96)}.weekday{text-align:center;font-size:12px;opacity:.65}.legend,.status,.page-info{font-size:13px;color:var(--secondary-text-color,#56656b)}.status{margin:16px 0;min-height:18px}.list-diagnostics .diagnostic-controls{padding:0!important}.list-diagnostics .diagnostic-controls:has(.diagnostic-download:not([hidden])){padding-bottom:12px!important}.list-diagnostics .diagnostic-status:not(:empty){display:block;margin-top:6px}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:12px}/* #412: a button centers its content, so a tile keeps it at the top, and a taller tile does not move the previews of its row. Its column keeps a long camera name from widening the preview. */.event{position:relative;display:grid;grid-template-columns:minmax(0,1fr);align-content:start;padding:0;overflow:hidden;text-align:start;background:transparent}/* #400: a bell on the preview of a doorbell press. Outside .preview, which a loaded image replaces. */.ring-badge{position:absolute;top:8px;inset-inline-start:8px;z-index:1;display:grid;place-items:center;width:28px;height:28px;border:1px solid transparent;border-radius:50%;background:rgba(16,22,30,.72);color:#fff;pointer-events:none}.ring-badge svg{width:18px;height:18px;fill:currentColor}/* The text of a missing preview keeps clear of the bell. */.rung .preview{padding-inline:40px}.preview{display:grid;place-items:center;position:relative;overflow:hidden;width:100%;aspect-ratio:16/9;text-align:center;overflow-wrap:anywhere;background:var(--secondary-background-color,#e9eff0);font-size:12px;color:var(--secondary-text-color,#56656b)}.preview img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#10161e}/* A long unbroken name breaks within the tile instead of running out of view. */.meta{padding:10px;display:grid;grid-template-columns:minmax(0,1fr);gap:5px;overflow-wrap:anywhere}.camera-name{font-weight:600;font-size:14px}.event-time{font-size:13px;opacity:.8}.event-type{font-size:13px;font-weight:600;color:var(--secondary-text-color,#56656b)}/* #502: each detection type starts with its icon in its colour. The icon never parts from the first letter of its type, a long word or name still wraps within the tile, and right to left the icon stays at the start of its type. The colour also wins over a theme that colours all icons. */.kind{unicode-bidi:isolate}.kind-lead,.kind-tail{white-space:nowrap}.kind-icon{display:inline-flex;width:1.25em;height:1.25em;margin-inline-end:.3em;vertical-align:-.25em;--mdc-icon-size:1.25em;color:var(--kind-color);--icon-primary-color:var(--kind-color)}/* In forced colours a tile is a button, so its text and the icons take the button text colour. */@media(forced-colors:active){.kind-icon{color:ButtonText;--icon-primary-color:ButtonText}}.pagination{display:flex;gap:10px;justify-content:center;align-items:center;margin-top:18px}
      dialog{width:min(1000px,95vw);max-width:95vw;overscroll-behavior:contain;padding:0;border:0;border-radius:16px;background:var(--card-background-color,#fff);color:var(--primary-text-color,#152028)}dialog::backdrop{background:#000b}.player-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;flex-wrap:wrap}.player-title{font-weight:600}.player-actions{display:flex;gap:10px;margin-inline-start:auto}.player-status{padding:4px 16px 12px}.player-status:focus-visible{outline-offset:-3px}video{display:block;width:100%;max-height:65vh;background:#10161e}/* #432: Enable sound leads the player bar while the player had to start a recording muted. It stays off the video, where Safari draws its own buttons. */.player-actions{flex-wrap:wrap;justify-content:flex-end}.sound{display:flex;align-items:center;gap:6px;background:var(--primary-color,#008c96);color:var(--text-primary-color,#fff);border-color:transparent}.sound svg{flex:none;width:20px;height:20px;fill:currentColor}.player-nav{display:flex;gap:10px;justify-content:center;padding:14px}
      .filters>.select-toggle{margin-inline-start:auto}
      /* #499: Select turns the tiles into toggles for Delete. A selected tile has a check mark and a frame. Delete asks first in its own dialog. */.select-bar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:0 0 12px}.select-count{font-size:13px;color:var(--secondary-text-color,#56656b)}.danger{background:var(--error-color,#db4437);color:#fff;border-color:transparent}.event[aria-pressed]{outline-offset:-3px}.event[aria-pressed=true]{outline:3px solid var(--primary-color,#008c96)}.check{position:absolute;top:8px;inset-inline-end:8px;z-index:1;display:grid;place-items:center;width:28px;height:28px;border:2px solid #fff;border-radius:50%;background:rgba(16,22,30,.55);color:#fff;pointer-events:none}.check svg{width:18px;height:18px;fill:currentColor;visibility:hidden}.event[aria-pressed=true] .check{background:var(--primary-color,#008c96)}.event[aria-pressed=true] .check svg{visibility:visible}@media(forced-colors:active){.event[aria-pressed=true]{outline-color:Highlight}.check{border-color:ButtonText;background:Canvas;color:ButtonText}.event[aria-pressed=true] .check{background:Highlight;color:HighlightText}}dialog.confirm{width:min(440px,92vw);padding:20px}.confirm-title{margin:0 0 8px;font-size:18px;font-weight:600}.confirm-text{margin:0 0 18px}.confirm-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px}
      @media(max-width:450px){.ring-badge{top:6px;inset-inline-start:6px;width:24px;height:24px}.ring-badge svg{width:15px;height:15px}.rung .preview{padding-inline:32px}ha-card{padding:14px}.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.filters>.camera-filter{flex:1;min-width:130px}.filters>.camera-filter .choice{max-width:100%}.event-time,.event-type{font-size:11px}}
      /* #509: layout: list shows one recording per row, as in the Eufy app: the preview at the start, the camera with its detection types below it, and the time at the end. The rows are the same tiles, so playing, paging, Select and the keyboard work as in the grid. A thin line separates the rows. A narrow card shrinks the preview and puts the time under the types. */
      .tiles.list{grid-template-columns:minmax(0,1fr);gap:0;container-type:inline-size}.tiles.list .event{--preview-width:clamp(112px,30%,192px);grid-template-columns:var(--preview-width) minmax(0,1fr);align-items:center;column-gap:14px;padding:10px 0;border-width:0 0 1px;border-radius:0}.tiles.list>:last-child{border-bottom-width:0}.tiles.list .preview{align-self:start;border-radius:8px;font-size:11px}.tiles.list .meta{padding:0;padding-inline-end:6px;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:'name time' 'type time';gap:4px 12px}.tiles.list .camera-name{grid-area:name}.tiles.list .event-type{grid-area:type}.tiles.list .event-time{grid-area:time;align-self:center;text-align:end}.tiles.list .event-time,.tiles.list .event-type{font-size:13px}/* The bell and the check mark lie in the top corners of the preview, which starts at the top of the row. A button lays out its grid inside an inner box, so they take their place from the preview width. The text of a missing preview moves below them. */.tiles.list .ring-badge,.tiles.list .check{top:16px;width:24px;height:24px}.tiles.list .ring-badge{inset-inline-start:6px}.tiles.list .check{inset-inline:calc(var(--preview-width) - 30px) auto}.tiles.list .ring-badge svg,.tiles.list .check svg{width:15px;height:15px}.tiles.list .rung .preview,.tiles.list .event[aria-pressed] .preview{padding:30px 6px 4px}@container (max-width:420px){.tiles.list .meta{grid-template-columns:minmax(0,1fr);grid-template-areas:'name' 'type' 'time'}.tiles.list .event-time{text-align:start}}
      /* A HomeBase 2 recording with its own Delete keeps the size of the others. Delete lies below its tile, and at the end of its row in a list that has the room. */.single-event{display:grid;grid-template-columns:minmax(0,1fr);align-content:start;gap:8px}.single-delete{justify-self:start}.tiles.list .single-event{border-bottom:1px solid var(--divider-color,#d4dadd)}.tiles.list .single-event:last-child{border-bottom-width:0}.tiles.list .single-event .event{--preview-width:clamp(112px,30cqi,192px);border-bottom-width:0}@container (min-width:600px){.tiles.list .single-event{grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px}}@container (max-width:599.98px){.tiles.list .single-event{gap:0;padding-bottom:10px}}
      /* #509: mode_changes puts the HomeBase guard mode changes between the rows. A mode row lines up with the recordings: a shield where they have the preview, the HomeBase with its mode and Guard mode below it, and the time at the end. It is lower than a recording, and a narrow card puts its time below as well. */.tiles.list .mode-change{--preview-width:clamp(112px,30%,192px);display:grid;grid-template-columns:var(--preview-width) minmax(0,1fr);align-items:center;column-gap:14px;padding:8px 0;border-bottom:1px solid var(--divider-color,#d4dadd)}.tiles.list .mode-change:last-child{border-bottom-width:0}.mode-icon{justify-self:center;display:grid;place-items:center;width:32px;height:32px;border-radius:50%;background:var(--secondary-background-color,#e9eff0);color:var(--primary-color,#008c96)}.mode-icon svg{width:18px;height:18px;fill:currentColor}.mode-meta{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:'name time' 'label time';gap:2px 12px;padding-inline-end:6px;overflow-wrap:anywhere}.mode-name{grid-area:name;font-weight:600;font-size:14px}.mode-label{grid-area:label;font-size:13px;color:var(--secondary-text-color,#56656b)}.mode-time{grid-area:time;align-self:center;text-align:end;font-size:13px;opacity:.8}@container (max-width:420px){.mode-meta{grid-template-columns:minmax(0,1fr);grid-template-areas:'name' 'label' 'time'}.mode-time{text-align:start}}@media(forced-colors:active){.mode-icon{background:Canvas;color:CanvasText;border:1px solid CanvasText}}
      .calendar-period{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,6.5em);gap:8px}.calendar-period select{min-width:0;width:100%;cursor:pointer}
      /* #371: inside the camera card's Recordings dialog, which names the camera, the card has no heading, frame or camera filter. */
      :host([embedded]) ha-card{padding:0 16px 16px;border:0;border-radius:0;box-shadow:none;background:none}:host([embedded]) h2,:host([embedded]) .camera-filter{display:none}
      .events-heading{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.events-heading h2{flex:1;overflow-wrap:anywhere}.track-toggle{margin:0 0 16px auto;min-height:36px;font-size:14px;max-width:100%;overflow-wrap:anywhere}
      .track-toggle[aria-pressed=true]{background:var(--primary-color,#008c96);border-color:transparent;color:var(--text-primary-color,#fff)}
      .clock-setting{margin:0 0 16px;overflow-wrap:anywhere}
      .clock-setting label{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer}
      .clock-sync{flex:none;width:18px;height:18px;margin:0;accent-color:var(--primary-color,#008c96)}
      .clock-setting strong{display:block;font-size:14px;font-weight:600}
      .clock-setting small,.clock-setting [role=status]{display:block;font-size:13px;color:var(--secondary-text-color,#56656b);line-height:1.45}
      .clock-setting [role=status]{margin-inline-start:28px;color:var(--error-color,#b00020)}
      .track-hint{margin-top:8px;font-size:14px}
      .track-tile{min-width:0;align-self:start;overflow:hidden;border:1px solid var(--divider-color,#d4dadd);border-radius:10px}
      .track-tile button:focus-visible{outline-offset:-3px}
      .play-track{display:grid;grid-template-columns:minmax(0,1fr);align-items:center;width:100%;padding:0;text-align:start;border:0;border-radius:0;background:transparent}
      .play-track:hover,.track-expand:hover,.track-clips .event:hover{background:var(--secondary-background-color,#eef6f8)}
      .track-cover{position:relative;display:flex;gap:2px;aspect-ratio:16/9;width:100%;overflow:hidden;background:#10161e}
      .track-cover .preview{min-width:0;flex:1;aspect-ratio:auto}
      .track-cover img{object-fit:cover}
      .track-cover:after{content:'▶';display:grid;place-items:center;position:absolute;inset:0;margin:auto;width:34px;height:34px;border-radius:50%;background:#08191ebd;color:white;font-size:14px}
      .track-duration{position:absolute;bottom:5px;right:5px;padding:2px 6px;border-radius:4px;background:#08191edb;color:#fff;font-size:12px;font-variant-numeric:tabular-nums}
      .track-info{display:grid;gap:4px;min-width:0;padding:10px;font-size:13px;font-variant-numeric:tabular-nums}
      .track-info strong{font-size:14px;overflow-wrap:anywhere}
      .track-expand{border:0;border-top:1px solid var(--divider-color,#d4dadd);border-radius:0;width:100%;display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:600;background:transparent}
      .track-expand:after{content:'';width:7px;height:7px;transform:rotate(45deg);border-bottom:2px solid currentColor;border-right:2px solid currentColor;margin:-4px 3px 0}
      .track-expand[aria-expanded=true]:after{transform:rotate(225deg);margin:3px 3px 0}
      .track-clips .event,.tiles.list .track-clips .event{width:100%;border:0;border-top:1px solid var(--divider-color,#d4dadd);border-radius:0;grid-template-columns:minmax(0,1fr);padding:10px;gap:4px;overflow-wrap:anywhere;font-size:13px}
      .track-clips .event[aria-pressed]{padding-inline-end:42px}
      .track-clips .event .check{inset-inline:auto 6px;top:8px}
      .tiles.list .track-tile{border-width:0 0 1px;border-radius:0;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center}
      .tiles.list .play-track{grid-template-columns:clamp(112px,30cqi,192px) minmax(0,1fr);padding:10px 0;gap:14px}
      .tiles.list .track-info{padding:0}.tiles.list .track-cover{border-radius:8px}
      .tiles.list .track-expand{border:0;width:auto;gap:12px}.tiles.list .track-clips{grid-column:1/-1}
      @container(max-width:480px){.tiles.list .track-tile{display:block}.tiles.list .track-expand{width:100%}}
      .track-transport,.track-options,.track-full,.track-mute{display:none}
      .track-mode{--accent:var(--primary-color,#008c96);font-variant-numeric:tabular-nums}
      .track-mode .player-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
      .track-mode:not(.show-options) .recording-controls{display:none!important}
      .track-mode .stage{position:relative;background:#0b1118;height:clamp(150px,calc(92dvh - 322px),min(62dvh,660px))}
      .track-mode video{width:100%;height:100%;object-fit:contain}
      .track-mode .player-status{position:absolute;inset:0;display:grid;place-items:center;text-align:center;padding:18px;color:white;font-size:14px;pointer-events:none}
      .track-mode .player-status:empty{visibility:hidden}
      .track-mode .player-nav{align-items:center;gap:8px;padding:8px 14px 14px}
      .track-mode .player-nav{display:grid;grid-template-columns:repeat(3,42px) minmax(0,1fr) repeat(3,42px);gap:6px;max-width:560px;margin:auto}
      .track-mode .player-nav button{display:grid;place-items:center;width:42px;height:42px;padding:0;border:0;border-radius:50%;background:transparent}
      .track-mode .player-nav button:hover{background:var(--secondary-background-color,#e4eff1)}
      .track-mode .player-nav .track-transport{background:var(--accent);color:var(--text-primary-color,#fff);grid-column:4;justify-self:center}
      .track-mode .player-nav .previous,.track-mode .player-nav .next{font-size:0}
      .track-mode .previous{grid-column:3}.track-mode .next{grid-column:5}
      .track-mode .previous:after,.track-mode .next:after{font:26px/1 sans-serif;content:'‹'}.track-mode .next:after{content:'›'}
      .track-mode .track-full{grid-column:6}.track-mode .track-options{grid-column:7}
      .player-nav svg{fill:currentColor;width:22px;height:22px}
      .player-nav :where([data-icon]) path{display:none}
      [data-icon=play] .play-icon,[data-icon=pause] .pause-icon,[data-icon=replay] .replay-icon,[data-icon=volume] .volume-icon,[data-icon=muted] .mute-icon{display:block}
      .track-mode video:not([controls]){cursor:pointer}
      .track-options{font-size:20px;line-height:1}.track-options[aria-expanded=true]{outline:2px solid var(--accent)}
      .track-panel{padding:10px 18px 4px;--labels:clamp(72px,20%,136px);font-size:13px}
      .track-ruler,.track-line{display:grid;grid-template-columns:var(--labels) minmax(0,1fr)}
      .track-ruler{align-items:center;position:relative;padding-top:12px}
      .track-seek{margin:0;width:100%;height:32px;cursor:pointer;accent-color:var(--accent);direction:ltr}
      .track-clock{font-weight:600}.track-count{position:absolute;inset-inline-end:0;top:0;color:var(--secondary-text-color,#56656b);font-size:12px}
      .track-line{max-height:176px;overflow-y:auto;overscroll-behavior:contain}
      .lane-names span{display:block;height:44px;line-height:44px;padding-inline-end:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .lanes{position:relative;direction:ltr;overflow:hidden}
      .lane{position:relative;height:44px;background:var(--secondary-background-color,#edf0f2);border-block:3px solid var(--card-background-color,#fff);border-radius:8px}
      .lane button{position:absolute;top:0;height:100%;min-height:0;padding:0;border:1px solid var(--card-background-color,#fff);border-radius:6px;overflow:hidden;text-indent:-9999px;white-space:nowrap;background:var(--accent);opacity:.5}
      .lane:nth-child(even) button{background:var(--success-color,#169470)}
      .lane button[aria-current],.lane button:hover,.lane button:focus-visible{opacity:1}
      .lane button:focus-visible{outline-offset:-4px;outline-color:currentColor}
      .lanes:after{content:'';position:absolute;pointer-events:none;top:0;bottom:0;left:clamp(1px,var(--position),100% - 1px);width:2px;margin-left:-1px;background:white;box-shadow:0 0 3px #000b}
      @media(max-width:640px){
        .track-mode .player-bar{display:grid;gap:4px;padding:8px 12px}.track-mode .player-actions{margin:0;gap:6px}
        .track-mode .player-title{font-size:14px}.track-mode button{font-size:13px}
        .track-mode .player-nav{grid-template-columns:repeat(3,minmax(32px,1fr)) 42px repeat(3,minmax(32px,1fr));gap:0;justify-items:center;padding:8px}.track-mode .previous,.track-mode .next{font-size:0;width:40px;padding:0;flex:none}
        .track-mode .previous:after,.track-mode .next:after{font-size:22px;content:'‹'}.track-mode .next:after{content:'›'}
        .track-mode .track-options{font-size:20px}.track-mode .player-nav button{max-width:100%}
        .track-mode .stage{height:clamp(145px,calc(92dvh - 305px),56dvh)}
        .track-panel{padding:6px 12px}.track-cover:after{width:28px;height:28px}
      }
      @media(forced-colors:active){.lane button{border:2px solid ButtonText;opacity:1}.lane button[aria-current]{background:Highlight;forced-color-adjust:none}.lanes:after{background:CanvasText}}
    </style><ha-card><div class="events-heading"><h2></h2><button type="button" class="track-toggle" data-text="tracks" aria-pressed="false" hidden></button></div>
      <div class="clock-setting" hidden>
        <label><input type="checkbox" class="clock-sync" aria-labelledby="sync-label" aria-describedby="sync-info" autocomplete="off">
          <span><strong id="sync-label" data-text="syncClock"></strong><small id="sync-info" data-text="syncInfo"></small></span>
        </label>
        <div role="status"><span class="clock-read-error" data-text="syncReadError" hidden></span><span class="clock-write-error" data-text="syncWriteError" hidden></span></div>
      </div>
      <div class="filters"><div class="choice-filter camera-filter"><span id="camera-label" data-text="camera"></span><button class="choice camera" type="button" aria-expanded="false" aria-controls="cameras" aria-labelledby="camera-label camera-value"><span class="choice-value" id="camera-value"></span></button><div class="choices cameras" id="cameras" role="group" aria-labelledby="camera-label" hidden></div></div><div class="choice-filter type-filter"><span id="type-label" data-text="type"></span><button class="choice type" type="button" aria-expanded="false" aria-controls="types" aria-labelledby="type-label type-value"><span class="choice-value" id="type-value"></span></button><div class="choices types" id="types" role="group" aria-labelledby="type-label" hidden></div></div><div class="day-nav"><button class="day-prev">‹</button><label><span data-text="date"></span><input class="date" type="date"></label><button class="day-next">›</button><button class="day-today" data-text="today"></button></div><button class="show" data-text="show"></button></div><div class="track-hint" data-text="noTracks" role="status" hidden></div><details><summary data-text="calendar"></summary><div class="calendar"><div class="calendar-period"><select class="month"></select><select class="year"></select></div><div class="days"></div><p class="legend"></p></div></details><div class="status" role="status" aria-live="polite" tabindex="-1"></div><div class="list-diagnostics"></div><div class="select-bar" hidden><button class="select-toggle" type="button" data-text="select"></button><span class="select-count"></span><button class="select-all" type="button"></button><button class="delete-selected danger" type="button" data-text="delete"></button><button class="select-cancel" type="button" data-text="cancel"></button></div><div class="tiles"></div><div class="pagination" hidden><button class="page-prev" data-text="pagePrev"></button><span class="page-info"></span><button class="page-next" data-text="pageNext"></button></div></ha-card><dialog aria-labelledby="events-player-title"><div class="player-bar"><span class="player-title" id="events-player-title"></span><span class="player-actions"><button class="sound" type="button" hidden><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 9v6h4l5 5V4L7 9zm14 1.6 2.3-2.3 1.4 1.4-2.3 2.3 2.3 2.3-1.4 1.4-2.3-2.3-2.3 2.3-1.4-1.4 2.3-2.3-2.3-2.3 1.4-1.4z"/></svg><span data-text="sound"></span></button><button class="delete-one" type="button" data-text="delete" hidden></button><button class="download" data-text="download" disabled></button><button class="close" data-text="close"></button></span></div><div class="player-status" role="status" aria-live="polite" tabindex="-1"></div><video playsinline controls hidden></video><div class="track-panel" hidden>
      <div class="track-ruler"><span class="track-clock"></span><input type="range" class="track-seek" min="0" step="0.1"><span class="track-count"><span class="elapsed-time"></span> / <span class="total-time"></span></span></div>
      <div class="track-line" role="group" hidden></div>
    </div><div class="player-nav"><button type="button" class="track-mute"><svg aria-hidden="true" viewBox="0 0 24 24"><path class="volume-icon" d="M3 9h4l5-5v16l-5-5H3zM15 7a6 6 0 0 1 0 10v-2a4 4 0 0 0 0-6zM18 3a10 10 0 0 1 0 18v-2a8 8 0 0 0 0-14z"/><path class="mute-icon" d="M3 9h4l5-5v16l-5-5H3zM15 10l1-1 2 2 2-2 1 1-2 2 2 2-1 1-2-2-2 2-1-1 2-2z"/></svg></button><button class="previous" data-text="prev"></button><button type="button" class="track-transport"><svg aria-hidden="true" viewBox="0 0 24 24"><path class="play-icon" d="M6 4v16l14-8z"/><path class="pause-icon" d="M6 4h4v16H6zM14 4h4v16h-4z"/><path class="replay-icon" d="M12 5V1L6 6l6 5V7a6.5 6.5 0 1 1-6.5 6.5h-2A8.5 8.5 0 1 0 12 5"/></svg></button><button class="next" data-text="next"></button><button type="button" class="track-full"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 3h7v2H5v5H3zm11 0h7v7h-2V5h-5zM3 14h2v5h5v2H3zm16 0h2v7h-7v-2h5z"/></svg></button><button type="button" class="track-options" aria-expanded="false">⚙</button></div></dialog><dialog class="confirm" aria-labelledby="events-confirm-title" aria-describedby="events-confirm-text"><p class="confirm-title" id="events-confirm-title"></p><p class="confirm-text" id="events-confirm-text" data-text="deleteWarning"></p><div class="confirm-actions"><button class="confirm-cancel" type="button" data-text="cancel"></button><button class="confirm-delete danger" type="button" data-text="delete"></button></div></dialog>`;
        this.dataTextEls = Array.from(this.shadowRoot.querySelectorAll('[data-text]'));
        this.cameraList = new EufyChoiceList(this.q('.camera-filter'), this.q('ha-card'), () => this.filterChanged(), () => this.typeList.show(false));
        this.typeList = new EufyChoiceList(this.q('.type-filter'), this.q('ha-card'), () => this.filterChanged(), () => this.cameraList.show(false));
        this.diagnostics = new EufyDiagnosticControl(this.q('dialog'), () => ({ ha: this.ha, entity: this.selected < 0 ? this.cameraList.chosen[0] : this.filtered()[this.selected]?.entity_id }));
        this.listDiagnostics = new EufyDiagnosticControl(this.q('.list-diagnostics'), () => ({ ha: this.ha, entity: this.cameraList.chosen[0] || this.cameras()[0] }));
        this.controls = new EufyRecordingControls(this.q('dialog'), () => this.ha?.language, () => {
            if (this.q('dialog').open)
                this.play(this.selected, this.resumePosition(this.q('video')));
        });
        const video = this.q('video'), stage = document.createElement('div');
        stage.className = 'stage';
        video.before(stage);
        stage.append(this.q('.player-status'), video);
        const range = this.q('.track-seek');
        range.oninput = () => { this.dragClock ??= this.clock; this.paintPosition(range.valueAsNumber); };
        range.onchange = () => this.seekTrack(range.valueAsNumber);
        range.onblur = range.onpointercancel = () => {
            this.endDrag();
            this.updatePosition(video);
        };
        video.addEventListener('timeupdate', () => { this.updatePosition(video); this.prepareNext(video); });
        for (const event of ['play', 'pause', 'loadeddata', 'ended', 'volumechange', 'emptied', 'seeked'])
            video.addEventListener(event, () => this.transport(video));
        video.addEventListener('seeking', () => this.acceptNativeSeek(video));
        video.addEventListener('play', () => {
            if (this.handoff && !video.paused && video.currentTime < .5) {
                video.pause();
                video.currentTime = video.duration;
                return;
            }
            const restart = this.nativeReplay && video.currentTime < .5;
            this.nativeReplay = false;
            if (restart && this.track)
                this.play(this.filtered().indexOf(this.track[0]));
        });
        video.onclick = () => { if (!video.controls)
            this.toggleTrack(video); };
        this.q('.track-transport').onclick = () => this.toggleTrack(video);
        this.q('.track-mute').onclick = () => {
            if (this.playback.autoMuted)
                this.playback.unmute();
            else
                video.muted = !video.muted;
        };
        const native = video;
        this.q('.track-full').hidden = !document.fullscreenEnabled && !native.webkitEnterFullscreen;
        this.q('.track-full').onclick = () => {
            video.controls = true;
            if (document.fullscreenEnabled)
                void video.requestFullscreen().catch(restoreControls);
            else
                native.webkitEnterFullscreen?.();
        };
        const restoreControls = () => {
            if (!document.fullscreenElement && this.track)
                video.controls = this.q('dialog').classList.contains('show-options');
        };
        video.addEventListener('fullscreenchange', restoreControls);
        video.addEventListener('webkitendfullscreen', restoreControls);
        this.q('.track-options').onclick = () => {
            const expanded = this.q('dialog').classList.toggle('show-options');
            video.controls = expanded;
            this.q('.track-options').setAttribute('aria-expanded', String(expanded));
        };
        const date = this.autoDate = this.today();
        this.q('.date').value = date;
        this.setCalendarMonth(date.slice(0, 7));
        this.q('.show').onclick = () => this.load();
        const sync = this.q('.clock-sync');
        sync.onchange = () => void this.clockPreference(sync.checked);
        this.q('.track-toggle').onclick = () => {
            this.setTracking(!this.tracking);
            this.load();
        };
        this.q('.date').onchange = () => this.setDate(this.q('.date').value);
        this.q('.day-prev').onclick = () => this.step(-1);
        this.q('.day-next').onclick = () => this.step(1);
        this.q('.day-today').onclick = () => { if (!this.cameras().length)
            return; const today = this.today(); this.autoDate = today; this.q('.status').textContent = this.text.loading; this.setDate(today); };
        this.q('details').ontoggle = () => {
            this.types();
            if (this.q('details').open)
                this.loadCalendar();
            else if (this.checking && this.controller?.signal === this.checking)
                this.controller.abort();
        };
        this.q('.month').onchange = () => this.loadCalendar();
        this.q('.year').onchange = () => {
            const year = this.q('.year').value;
            this.setCalendarMonth(year + this.calendarMonth.slice(-3));
            this.loadCalendar();
        };
        this.q('.page-prev').onclick = () => { this.page--; this.run(signal => this.renderEvents(signal)); };
        this.q('.page-next').onclick = () => { this.page++; this.run(signal => this.renderEvents(signal)); };
        this.q('.previous').onclick = () => this.chooseRecording(this.adjacent(-1));
        this.q('.next').onclick = () => this.chooseRecording(this.adjacent(1));
        this.q('.player-bar .close').onclick = () => this.closed();
        this.q('.download').onclick = () => {
            if (!this.playback.download())
                this.q('.player-status').textContent = this.text.downloadExpired;
        };
        this.q('dialog').addEventListener('cancel', e => { e.preventDefault(); this.closed(); });
        this.q('video').addEventListener('volumechange', () => this.soundButton());
        this.q('.sound').onclick = () => { if (!this.playback.current)
            return; const focused = this.shadowRoot.activeElement === this.q('.sound'); this.playback.unmute(); if (focused)
            this.q('video').focus({ preventScroll: true }); this.soundButton(); };
        this.q('.select-toggle').onclick = () => { this.selecting = true; this.chosen.clear(); this.renderSelection(true); this.q('.select-cancel').focus({ preventScroll: !this.config.inline_select }); };
        this.q('.select-cancel').onclick = () => this.endSelection(true);
        this.q('.select-all').onclick = () => { const records = this.deletable(this.filtered()); if (records.every(r => this.chosen.has(r.id)))
            this.chosen.clear();
        else
            for (const r of records)
                this.chosen.add(r.id); this.renderSelection(true); };
        this.q('.delete-selected').onclick = () => { const records = this.filtered().filter(r => this.chosen.has(r.id)); if (records.length)
            this.askDelete(records, false); };
        this.q('.delete-one').onclick = () => { const record = this.showing; if (record && (this.selectedDeletion(record) || this.deletable([record]).length))
            this.askDelete([record], true); };
        this.q('.confirm-cancel').onclick = () => this.q('.confirm').close();
        this.q('.confirm').addEventListener('close', () => { this.pendingDelete = undefined; });
        this.q('.confirm-delete').onclick = () => { const pending = this.pendingDelete; this.q('.confirm').close(); if (pending)
            this.deleteRecords(pending.records, pending.player); };
        this.labels();
        this.q('.status').textContent = this.text.hint;
    }
    setConfig(config) {
        if (config.entities && (!Array.isArray(config.entities) || config.entities.length > 100 || config.entities.some(id => !/^camera\.[a-z0-9_]+$/.test(id))))
            throw new Error('Select Eufy Viewer camera entities');
        for (const key of ['auto_load', 'show_title', 'show_calendar', 'inline_select']) {
            if (config[key] !== undefined && typeof config[key] !== 'boolean')
                throw new Error(`${key} must be true or false`);
        }
        if (config.detection !== undefined && !(Array.isArray(config.detection) ? config.detection.every(detectionValue) : detectionValue(config.detection)))
            throw new Error('detection must be a detection type such as person or motion, or a list of them');
        if (config.layout !== undefined && config.layout !== 'grid' && config.layout !== 'list')
            throw new Error('layout must be grid or list');
        if (config.mode_changes !== undefined && typeof config.mode_changes !== 'boolean')
            throw new Error('mode_changes must be true or false');
        if (config.mode_changes === true && config.layout !== 'list')
            throw new Error('mode_changes needs layout: list');
        const styles = detectionStyles(config.detection_styles);
        const detection = chosenTypes(config.detection), changed = detection.join() !== chosenTypes(this.config.detection).join();
        const previousCameras = this.lastCameras.join();
        this.stop();
        this.config = { ...config };
        this.lastHassKey = '';
        this.labelLang = '';
        this.q('h2').hidden = config.show_title === false;
        const calendar = this.q('details');
        calendar.hidden = config.show_calendar === false;
        if (calendar.hidden)
            calendar.open = false;
        const toggle = this.q('.select-toggle'), bar = this.q('.select-bar');
        if (config.inline_select && bar.contains(toggle))
            this.q('.filters').append(toggle);
        else if (!config.inline_select && !bar.contains(toggle))
            bar.prepend(toggle);
        this.styles = styles;
        for (const chip of this.shadowRoot.querySelectorAll('.tiles .kind'))
            this.decorate(chip);
        this.q('.tiles').classList.toggle('list', config.layout === 'list');
        if (changed) {
            this.typeList.chosen = detection;
            this.page = 0;
        }
        this.placeModes();
        if (this.isConnected && !this.autoPending && !this.loadedDate)
            this.retry = true;
        this.labels();
        if (this.lastCameras.join() !== previousCameras && calendar.open)
            this.loadCalendar();
        else if (changed && (this.records.length || calendar.open))
            this.filterChanged();
    }
    set hass(value) {
        const sameHass = this.ha === value;
        const connectionChanged = this.sessionConnection !== value.connection;
        const sessionChanged = this.ha && (connectionChanged || this.sessionUser !== value.user?.id);
        const newSession = this.modes && (this.modes.connection !== value.connection || this.modes.userId !== value.user?.id || this.modes.admin !== value.user?.is_admin);
        if (newSession)
            this.modes = undefined;
        if (sessionChanged && this.tracking) {
            this.stop();
            this.setTracking(false);
            this.records = [];
            this.recordsVersion++;
            this.loadedDate = '';
            this.q('.tiles').replaceChildren();
            this.q('.pagination').hidden = true;
            this.endSelection(false);
            this.offer(true);
            this.lastHassKey = '';
            this.q('.status').textContent = this.text.stopped;
        }
        if (connectionChanged) {
            this.stop();
            this.sessionConnection?.removeEventListener('disconnected', this.leave);
            if (this.isConnected)
                value.connection.addEventListener('disconnected', this.leave);
        }
        this.sessionConnection = value.connection;
        this.sessionUser = value.user?.id;
        const previous = this.lastCameras, registry = this.ha?.entities, devices = this.ha?.devices;
        this.ha = value;
        const current = this.cameras();
        this.lastCameras = current;
        const access = current.filter(id => this.bounded(id)).map(id => id + String(value.states[id].attributes.capabilities?.recordingPlayback?.available)).join();
        if (access !== this.lastRecordingAccess) {
            this.lastRecordingAccess = access;
            if ((this.showing && !this.playbackId(this.showing)) || this.track?.some(clip => !this.playbackId(clip)))
                this.closed();
            if (this.records.length) {
                this.renderList();
                this.offer(true);
            }
        }
        const currentSet = new Set(current);
        const removed = previous.some(id => !currentSet.has(id)), interrupted = removed && (this.active && !this.controller?.signal.aborted && !this.q('dialog').open || this.linkPending());
        const kept = this.notice?.stopped;
        if (removed)
            this.stop(false);
        if (sessionChanged || previous.join() !== current.join() && (this.calendarReady || this.monthLoad)) {
            this.q('details').open = false;
            if (this.controller && (this.monthLoad === this.controller || this.checking === this.controller.signal))
                this.controller.abort();
            this.resetCalendar();
        }
        if (removed && !interrupted && this.notice && kept !== undefined)
            this.notice.stopped = kept;
        if (previous.length && !current.length && this.isConnected && !this.autoPending && !this.outageArmed) {
            this.autoPending = true;
            this.outageArmed = true;
        }
        const hassKey = `${access}|${value.language ?? ''}|${this.today()}|${current.map(id => `${id}\0${this.name(id)}`).join('\x01')}`;
        if (sameHass || hassKey !== this.lastHassKey) {
            this.lastHassKey = hassKey;
            this.labels(current);
        }
        if (previous.join() !== current.join() && this.records.length && !this.waiting) {
            const playing = this.q('dialog').open;
            if (playing)
                this.closed();
            if (removed || playing || !this.previewing) {
                this.renderList();
                if (interrupted)
                    this.q('.status').textContent = this.stoppedText();
            }
        }
        if (previous.join() !== current.join() && !this.records.length)
            this.placeModes();
        const deleteKey = `${value.user?.is_admin === true}|${current.filter(id => value.states[id]?.attributes.viewer_recording_delete === true).join()}`;
        if (deleteKey !== this.deleteKey) {
            this.deleteKey = deleteKey;
            this.renderSelection(true);
        }
        if (newSession || (this.showsModes() && this.modes && (value.entities !== registry || value.devices !== devices)))
            this.placeModes();
        this.followLink();
        this.autoLoad(current);
    }
    connectedCallback() {
        this.controls.connect();
        document.addEventListener('visibilitychange', this.visibilityChanged);
        window.addEventListener('pagehide', this.leave);
        this.sessionConnection?.addEventListener('disconnected', this.leave);
        this.autoPending = true;
        this.outageArmed = false;
        this.inView = false;
        this.observer = new IntersectionObserver(entries => { this.inView = entries[entries.length - 1]?.isIntersecting === true; if (this.inView)
            this.autoLoad();
        else if (!this.q('dialog').open)
            this.stop(); });
        this.observer.observe(this);
        this.rendered = new ResizeObserver(() => { if (!this.getClientRects().length) {
            this.closeLists();
            this.stop();
        }
        else
            requestAnimationFrame(() => { this.cameraList.place(); this.typeList.place(); this.followLink(); }); });
        this.rendered.observe(this);
        window.addEventListener('location-changed', this.addressChanged);
        window.addEventListener('popstate', this.addressChanged);
        this.followLink();
    }
    disconnectedCallback() { this.closeLists(); this.autoPending = false; this.inView = false; this.controls.disconnect(); this.stop(); this.observer?.disconnect(); this.rendered?.disconnect(); document.removeEventListener('visibilitychange', this.visibilityChanged); window.removeEventListener('pagehide', this.leave); window.removeEventListener('location-changed', this.addressChanged); window.removeEventListener('popstate', this.addressChanged); this.sessionConnection?.removeEventListener('disconnected', this.leave); }
    labels(cameras = this.cameras()) {
        this.lastCameras = cameras;
        this.setCalendarMonth(this.calendarMonth);
        const lang = this.ha?.language?.startsWith('nl') ? 'nl' : 'en';
        this.controls.update(undefined, undefined, false);
        const before = this.labelLang && this.labelLang !== lang ? this.labelLang : undefined;
        if (lang !== this.labelLang) {
            this.labelLang = lang;
            for (const element of this.dataTextEls)
                element.textContent = this.text[element.dataset.text];
            this.q('.track-options').setAttribute('aria-label', this.text.options);
            this.q('.track-options').title = this.text.options;
            this.q('.download').title = this.text.downloadTitle;
            this.q('.delete-one').title = this.text.deleteTitle;
            this.q('.month').setAttribute('aria-label', this.text.month);
            this.q('.year').setAttribute('aria-label', this.text.year);
            for (const [selector, key] of [['.day-prev', 'dayPrev'], ['.day-next', 'dayNext']]) {
                const button = this.q(selector);
                button.setAttribute('aria-label', this.text[key]);
                button.title = this.text[key];
            }
        }
        this.q('h2').textContent = this.config.title || this.text.title;
        this.q('.track-toggle').hidden = this.hasAttribute('embedded') || cameras.filter(id => !this.bounded(id)).length < 2;
        if (this.q('.track-toggle').hidden)
            this.q('.track-hint').hidden = true;
        this.q('.clock-setting').hidden = !this.tracking || this.q('.track-toggle').hidden;
        this.cameraList.chosen = this.cameraList.chosen.filter(id => cameras.includes(id));
        this.cameraList.update(cameras.map(id => [id, this.name(id)]), this.text.all);
        this.q('.show').disabled = !cameras.length;
        if (!cameras.length) {
            if (!this.empty) {
                if (this.loadedDate)
                    this.offer(true);
                this.stop();
                this.listDiagnostics.update(false);
                this.empty = true;
                this.records = [];
                this.recordsVersion++;
                this.q('.tiles').replaceChildren();
                this.q('.pagination').hidden = true;
            }
            this.q('.status').textContent = lang === 'nl' ? 'Geen camera met beschikbare opnames. Bekijk de camerakaart voor de reden.' : 'No camera with available recordings. See the camera card for the reason.';
        }
        else if (this.empty) {
            this.empty = false;
            this.q('.status').textContent = this.text.hint;
        }
        this.dayButtons(cameras);
        this.offer(this.retry);
        this.types();
        this.soundButton();
        this.renderSelection(true);
        if (before) {
            this.relabel(before);
            this.diagnostics.relabel();
            this.listDiagnostics.relabel();
        }
        if (this.calendarLanguage && this.calendarLanguage !== (this.ha?.language ?? '')) {
            const focused = this.shadowRoot.activeElement, day = focused?.classList.contains('day') ? focused.textContent : undefined;
            this.renderCalendar();
            if (day)
                [...this.q('.days').querySelectorAll('.day')].find(button => button.textContent === day)?.focus();
        }
    }
    relabel(old) {
        const before = EVENTS_TEXT[old], records = new Map(this.records.map(record => [record.id, record]));
        for (const tile of this.shadowRoot.querySelectorAll('.tiles .event')) {
            const record = records.get(tile.dataset.id ?? '');
            if (!record)
                continue;
            tile.querySelector('.event-type')?.replaceWith(this.kindLine(record));
            const label = tile.querySelector('.preview-only');
            if (label)
                label.textContent = this.text.previewOnly;
            const preview = tile.querySelector('.preview');
            if (preview && !preview.querySelector('img') && preview.textContent === before.noThumb)
                preview.textContent = this.text.noThumb;
        }
        for (const button of this.shadowRoot.querySelectorAll('.play-track')) {
            button.title = this.text.playTrack;
            button.setAttribute('aria-label', button.getAttribute('aria-label').replace(before.playTrack, this.text.playTrack));
        }
        if (this.track) {
            this.drawTrack();
            this.updatePosition(this.q('video'));
        }
        const shown = this.filtered(), status = this.q('.status'), record = shown[this.selected], keys = Object.keys(before);
        for (const element of [status, this.q('.player-status'), this.q('.legend')]) {
            const key = keys.find(key => before[key] === element.textContent);
            if (key)
                element.textContent = this.text[key];
            else if (element.textContent === RECORDING_TEXT[old].codec)
                element.textContent = this.controls.codecError();
        }
        if (status.textContent === this.listStatus(shown, before))
            status.textContent = this.listStatus(shown);
        if (record && !this.waiting && this.q('dialog').open)
            this.q('.player-title').textContent = this.playerTitle(record);
        this.placeModes();
    }
    filterChanged() {
        this.page = 0;
        this.updateMarks();
        if (this.pendingLoad && !this.pendingLoad.signal.aborted)
            return;
        if (!this.records.length && this.loadedDate) {
            const status = this.q('.status');
            const previous = this.listStatus([], this.text, this.notice, !this.hasPreviews());
            if (status.textContent === previous)
                status.textContent = this.listStatus([]);
            this.placeModes();
        }
        if (this.active && this.monthLoad && !this.monthLoad.signal.aborted && this.monthLoad === this.controller) {
            if (this.records.length) {
                this.renderList();
                this.refreshAfterMonth = true;
            }
            return;
        }
        if (!this.records.length && this.q('details').open) {
            if (this.checking && !this.checking.aborted) {
                if (!this.typeList.chosen.length)
                    this.controller?.abort();
            }
            else if (this.typeList.chosen.length || !this.marked)
                this.run(signal => this.checkDays(signal));
            return;
        }
        this.run(signal => this.renderEvents(signal));
    }
    types() {
        const lang = this.ha?.language?.startsWith('nl') ? 'nl' : 'en';
        const open = this.q('details').open;
        const key = `${this.recordsVersion}|${this.typeList.chosen.join()}|${lang}|${open}`;
        if (key === this.typesKey)
            return;
        this.typesKey = key;
        const present = new Set();
        for (const r of this.records)
            if (r.detections)
                for (const type of r.detections)
                    present.add(type);
        const chosen = new Set(this.typeList.chosen);
        this.typeList.update(DETECTIONS.filter(type => open || present.has(type) || chosen.has(type)).map(type => [type, this.kind(type)]), this.text.allTypes);
    }
    closeLists() { this.cameraList.show(false); this.typeList.show(false); }
    autoLoad(cameras = this.cameras()) {
        if (!this.autoPending)
            return;
        if (this.config.auto_load !== true) {
            this.autoPending = false;
            return;
        }
        if (!this.inView || !this.isConnected || document.visibilityState !== 'visible' || !cameras.length)
            return;
        this.autoPending = false;
        const input = this.q('.date'), date = this.today();
        if (input.value === this.autoDate && date !== this.autoDate) {
            input.value = this.autoDate = date;
            this.syncCalendar(date);
        }
        this.load();
    }
    clearVideo() { const v = this.q('video'), focused = this.shadowRoot.activeElement === v; v.pause(); v.removeAttribute('src'); v.load(); v.hidden = true; this.playback.clear(); this.soundButton(); if (focused && this.q('dialog').open)
        this.q('.player-status').focus({ preventScroll: true }); this.controls.update(undefined, false); this.saveable(false); }
    soundButton() {
        const video = this.q('video');
        if (!video.hidden && !this.playback.current)
            return;
        const muted = !this.track && !video.hidden && this.playback.autoMuted, status = this.q('.player-status'), button = this.q('.sound');
        const shown = Object.values(EVENTS_TEXT).some(text => text.muted === status.textContent);
        const text = muted && (!status.textContent || shown) ? this.text.muted : !muted && shown ? '' : status.textContent;
        if (status.textContent !== text)
            status.textContent = text;
        if (!muted && !button.hidden && this.shadowRoot.activeElement === button) {
            button.hidden = true;
            status.focus({ preventScroll: true });
        }
        button.hidden = !muted;
    }
    saveable(on) { const focused = this.shadowRoot.activeElement; this.q('.download').disabled = !(on && this.playback.downloadable); this.keepPlayerFocus(focused); }
    keepPlayerFocus(focused) { if (focused instanceof HTMLButtonElement && focused.disabled)
        this.q('.player-status').focus({ preventScroll: true }); }
    closePlayer() { if (this.track) {
        const video = this.q('video');
        video.pause();
        video.muted = false;
    } this.track = undefined; this.drawTrack(); const waiting = this.waiting; this.waiting = false; this.showing = undefined; this.controller?.abort(); const dialog = this.q('dialog'); if (dialog.open)
        dialog.close(); this.clearVideo(); if (waiting) {
        this.records = [];
        this.recordsVersion++;
        this.types();
        this.q('.status').textContent = this.text.stopped;
        this.offer(true);
    } }
    closed() { const linked = this.linked && this.filtered().length > 0, owed = this.owed; this.linked = false; this.closePlayer(); if (linked || owed)
        this.run(signal => this.renderEvents(signal), 0, owed && !linked); }
    linkPending() { return this.waiting || this.linked && this.filtered().length > 0; }
    stop(all = true) { const owed = this.owed && this.q('dialog').open; this.owed = false; const confirm = this.q('.confirm'); if (confirm.open)
        confirm.close(); const interrupted = this.active || this.linkPending() || owed; this.linked = false; this.closePlayer(); const keep = all ? null : (() => { const allowed = new Set(this.cameras()); return new Set(this.records.filter(r => allowed.has(r.entity_id)).map(r => r.id)); })(); for (const [id, url] of this.urls)
        if (!keep || !keep.has(id)) {
            URL.revokeObjectURL(url);
            this.urls.delete(id);
        } if (interrupted) {
        this.halted = true;
        this.q('.status').textContent = this.stoppedText();
        this.offer(true);
    } }
    run(action, wait = 0, keep = false) {
        const settling = this.active;
        this.controller?.abort();
        this.clearVideo();
        if (this.track)
            this.transport(this.q('video'));
        if (!keep)
            this.dismiss();
        this.halted = false;
        const controller = this.controller = new AbortController();
        this.active = true;
        this.job = this.job.catch(() => { }).then(async () => {
            try {
                if (settling)
                    this.settleUntil = Math.max(this.settleUntil, performance.now() + RECORDING_SETTLE_MS);
                const delay = Math.max(wait, this.settleUntil - performance.now());
                if (delay > 0 && !controller.signal.aborted)
                    await new Promise(resolve => { const timer = setTimeout(resolve, delay); controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(undefined); }, { once: true }); });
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
                if (this.monthLoad === controller) {
                    this.monthLoad = undefined;
                    this.q('.legend').textContent = this.text.calendarPartial;
                }
                if (this.controller === controller)
                    this.active = false;
            }
        });
    }
    failure(error) { this.diagnostics.update(); if (!this.q('dialog').open)
        this.listDiagnostics.update(); if (error instanceof RecordingCodecError && recordingMode() === "native")
        return this.controls.codecError(); const code = error instanceof Error ? error.message : ''; const text = code === 'recording_storage_unavailable' ? this.text.storage : code === 'live_busy' ? this.text.live : code === 'live_stopping' ? this.text.stopping : code === 'recording_busy' ? this.text.busy : code === 'recording_expired' ? this.text.expired : code === 'history_incomplete' ? this.text.incomplete : this.text.error; if (text === this.text.expired || text === this.text.error)
        this.offer(true); return text; }
    async fetch(path, signal) { signal.throwIfAborted(); const response = await this.ha.fetchWithAuth(path, { signal }); if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error);
    } return response; }
    query() { return `/api/eufy_viewer/events?entities=${encodeURIComponent(this.cameras().join(','))}`; }
    load(wait = 0, link) {
        if (!this.cameras().length) {
            this.dayButtons();
            return;
        }
        this.refreshAfterMonth = false;
        this.q('.track-hint').hidden = true;
        this.linked = false;
        this.owed = false;
        this.closePlayer();
        this.records = [];
        this.recordsVersion++;
        this.page = 0;
        this.q('.tiles').replaceChildren();
        this.q('.pagination').hidden = true;
        this.listDiagnostics.update(false);
        this.endSelection(false);
        for (const url of this.urls.values())
            URL.revokeObjectURL(url);
        this.urls.clear();
        this.modes = undefined;
        this.loadedDate = this.q('.date').value;
        const date = this.loadedDate;
        if (wait || this.config.auto_load === true)
            this.q('.status').textContent = this.text.loading;
        this.dayButtons();
        this.offer(false);
        this.run(async (signal) => {
            try {
                this.q('.status').textContent = this.text.loading;
                this.requestModes(date);
                for (;;) {
                    this.records = await this.dayList(date, signal);
                    this.recordsVersion++;
                    this.types();
                    if (!link) {
                        this.rememberDay();
                        if (!this.records.length && date === this.today())
                            this.offer(true);
                        break;
                    }
                    const settled = Date.now() >= link.until || this.linkLater(link);
                    let index = this.linkIndex(link, settled);
                    if (index < 0 && link.before && this.linkCandidate(link) < 0) {
                        const records = this.records, [near, gap] = settled ? this.linkNearest(link) : [-1, Infinity];
                        this.records = await this.dayList(link.before, signal);
                        this.recordsVersion++;
                        index = this.linkIndex(link, settled);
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
                            this.recordsVersion++;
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
            }
            catch (error) {
                if (!signal.aborted) {
                    this.waiting = false;
                    this.records = [];
                    this.recordsVersion++;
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
    async dayList(date, signal) {
        const list = { cameras: this.allPreviews(), on: this.today() }, asked = this.cameras();
        const data = await (await this.fetch(`${this.query()}&date=${date}${this.tracking && !this.q('.track-toggle').hidden ? '&tracking=1' : ''}`, signal)).json();
        signal.throwIfAborted();
        const allowed = new Set(this.cameras());
        if (!this.coverage(data, allowed) || !Array.isArray(data.recordings) || data.recordings.length > 10000 || data.recordings.some((r) => !r || !allowed.has(r.entity_id) || this.bounded(r.entity_id) !== (r.preview === true) || !/^[a-f0-9]{32}$/.test(r.id) || typeof r.start !== 'string' || typeof r.end !== 'string'))
            throw new Error('history_incomplete');
        const records = data.recordings.map((r) => { const listed = Array.isArray(r.detections) ? r.detections.filter(type => DETECTIONS.includes(type)) : [], detections = listed.length ? listed : ['unclassified'], person = detections.includes('person'), persons = person && Array.isArray(r.persons) ? r.persons.filter(name => typeof name === 'string' && PERSON_NAME.test(name)) : []; return { ...r, detections, persons, known: person && (r.known === true || persons.length > 0) }; });
        this.dayLists.set(records, asked);
        if (data.previews_ended === true)
            this.ended.set(records, list);
        return records;
    }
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
    addressChanged = () => { requestAnimationFrame(this.followLink); };
    openLink(entity, moment) {
        this.setTracking(false);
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
        this.diagnostics.update(false);
        const dialog = this.q('dialog');
        if (!dialog.open)
            dialog.showModal();
        this.q('.player-title').textContent = `${this.name(entity)} · ${local.replace('T', ' ')}`;
        this.q('.player-status').textContent = this.text.loading;
        this.q('.previous').disabled = this.q('.next').disabled = true;
        this.q('.delete-one').hidden = true;
        this.waiting = true;
        this.renderSelection();
    }
    linkCandidate(link) {
        const records = this.filtered();
        let found = -1;
        records.forEach((record, index) => { const start = wall(record.start); if (record.entity_id === link.entity && start <= link.wall + LINK_EARLY && (found < 0 || start > wall(records[found].start)))
            found = index; });
        return found;
    }
    linkIndex(link, settled) {
        const found = this.linkCandidate(link);
        if (found < 0)
            return -1;
        const record = this.filtered()[found];
        return link.wall <= Math.max(wall(record.start), wall(record.end)) + (settled ? LINK_LATE : LINK_EARLY) ? found : -1;
    }
    linkLater(link) { return this.filtered().some(record => record.entity_id === link.entity && wall(record.start) > link.wall + LINK_EARLY); }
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
    setDate(value, wait = 0) { this.q('.date').value = value; this.syncCalendar(value); this.load(wait); }
    get calendarMonth() { return this.q('.month').value; }
    setCalendarMonth(value) {
        const year = Number(value.slice(0, 4)), current = new Date().getFullYear();
        const language = this.ha?.language || 'en';
        const key = `${year}|${current}|${language}`;
        const monthSelect = this.q('.month');
        if (this.calendarOptionsKey === key) {
            if (monthSelect.value !== value)
                monthSelect.value = value;
            return;
        }
        const years = new Set([year, current]);
        for (const base of [year, current]) {
            for (let y = Math.max(1, base - 10); y <= Math.min(current, base + 10); y++)
                years.add(y);
        }
        const yearSelect = this.q('.year');
        yearSelect.replaceChildren(...[...years].sort((a, b) => b - a).map(y => new Option(String(y), String(y).padStart(4, '0'))));
        yearSelect.value = value.slice(0, 4);
        const names = new Intl.DateTimeFormat(language, { month: 'long', calendar: 'gregory' });
        monthSelect.replaceChildren(...Array.from({ length: 12 }, (_, i) => new Option(names.format(new Date(2000, i, 1, 12)), yearSelect.value + '-' + String(i + 1).padStart(2, '0'))));
        monthSelect.value = value;
        this.calendarOptionsKey = key;
    }
    syncCalendar(value) {
        const details = this.q('details');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
            details.open = false;
            return;
        }
        const month = value.slice(0, 7);
        if (this.calendarMonth !== month) {
            this.setCalendarMonth(month);
            details.open = false;
        }
        else if (details.open) {
            if (this.marked === month)
                this.renderCalendar();
            else
                details.open = false;
        }
    }
    later(a, b) { return a.length !== b.length ? a.length > b.length : a > b; }
    dayButtons(cameras = this.cameras()) {
        const none = !cameras.length, date = this.q('.date').value, prev = this.q('.day-prev'), next = this.q('.day-next'), today = this.q('.day-today'), focused = this.shadowRoot.activeElement;
        const todayDate = this.today();
        prev.disabled = none || date === '0001-01-01';
        next.disabled = none || !date || !this.later(todayDate, date);
        today.disabled = none || date === todayDate;
        if ([prev, next, today].some(button => button.disabled && focused === button))
            this.keepFocus();
    }
    keepFocus() { this.q('.status').focus({ preventScroll: true }); }
    offer(retry) {
        this.retry = retry;
        const show = this.q('.show'), hide = this.config.auto_load === true && !retry;
        if (hide && this.shadowRoot.activeElement === show)
            this.keepFocus();
        show.hidden = hide;
    }
    resetCalendar() {
        this.marked = '';
        this.monthLoad = undefined;
        this.freshDayVersion = undefined;
        this.days.clear();
        this.dayTypes.clear();
        this.unlisted.clear();
        this.calendarReady = false;
        this.refreshAfterMonth = false;
        this.q('.legend').textContent = '';
        this.updateMarks();
    }
    loadCalendar() {
        this.setCalendarMonth(this.calendarMonth);
        this.resetCalendar();
        if (this.config.show_calendar === false || !this.cameras().length)
            return;
        if (this.pendingLoad && !this.pendingLoad.signal.aborted) {
            this.q('.status').textContent = this.text.stopped;
            this.offer(true);
        }
        else if (this.previewing || this.deleting)
            this.offer(true);
        this.renderCalendar();
        this.q('.legend').textContent = this.text.loading;
        this.run(signal => this.checkDays(signal));
        this.monthLoad = this.controller;
    }
    async checkDays(signal) {
        const calendar = this.q('details');
        if (signal.aborted || !calendar.open || !this.cameras().length)
            return;
        if (!this.marked) {
            const month = this.calendarMonth;
            this.monthLoad = this.controller;
            this.q('.legend').textContent = this.text.loading;
            try {
                const data = await (await this.fetch(`${this.query()}&month=${month}`, signal)).json();
                signal.throwIfAborted();
                if (!Array.isArray(data.days) || data.days.length > 31 || data.days.some((day) => typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)))
                    throw new Error();
                this.days = new Set(data.days.filter((day) => day.slice(0, 7) === month));
                this.calendarReady = true;
            }
            catch {
                if (signal.aborted)
                    return;
                this.q('.legend').textContent = this.text.calendarError;
            }
            this.monthLoad = undefined;
            this.marked = month;
            if (this.calendarReady && this.freshDayVersion === this.recordsVersion)
                this.rememberDay();
            else {
                const empty = this.emptyDay();
                if (empty && this.loadedDate < empty.on)
                    this.unlisted.set(this.loadedDate, empty);
            }
            this.updateMarks();
            if (this.refreshAfterMonth) {
                this.refreshAfterMonth = false;
                await this.renderPreviews(signal);
            }
        }
        const open = () => calendar.open && this.calendarReady && this.typeList.chosen.length > 0;
        if (signal.aborted || !open())
            return;
        this.checking = signal;
        this.updateMarks();
        try {
            const cameras = new Set(this.cameras());
            for (const day of [...this.days].sort().reverse()) {
                if (!open() || signal.aborted)
                    break;
                if (this.dayTypes.has(day))
                    continue;
                const data = await (await this.fetch(`${this.query()}&date=${day}&summary=types`, signal)).json();
                signal.throwIfAborted();
                if (!this.coverage(data, cameras) || !data.types || typeof data.types !== 'object' || Array.isArray(data.types))
                    throw new Error();
                const types = new Map();
                for (const [camera, values] of Object.entries(data.types)) {
                    if (!cameras.has(camera) || !Array.isArray(values) || values.some(type => !DETECTIONS.includes(type)))
                        throw new Error();
                    types.set(camera, new Set(values));
                }
                this.dayTypes.set(day, types);
                this.updateMarks();
            }
        }
        catch {
        }
        finally {
            this.checking = undefined;
            this.updateMarks();
        }
    }
    updateMarks() {
        const chosen = this.typeList.chosen, cameras = this.cameraList.chosen;
        const activity = !chosen.length && this.activityMarks(), covered = activity ? this.allPreviews() : '', today = this.today();
        let hollow = false;
        for (const button of this.q('.days').querySelectorAll('.day')) {
            const day = button.dataset.day;
            const marked = this.days.has(day) && (!chosen.length || [...(this.dayTypes.get(day) ?? [])].some(([camera, types]) => (!cameras.length || cameras.includes(camera)) && chosen.some(type => types.has(type))));
            button.classList.toggle('marked', marked);
            const empty = this.unlisted.get(day);
            const unlisted = marked && !!covered && empty?.cameras === covered && (day < empty.on || day === today);
            hollow ||= unlisted;
            button.classList.toggle('unlisted', unlisted);
            const label = unlisted ? this.text.calendarUnlisted.slice(2) : activity ? this.text.calendarActivity.slice(2) : this.text.results;
            button.setAttribute('aria-label', day + (marked ? ` · ${label}` : ''));
        }
        if (!this.calendarReady)
            return;
        this.q('.legend').textContent = activity ? this.text.calendarActivity + (hollow ? ' ' + this.text.calendarUnlisted : '')
            : !chosen.length ? this.text.calendarHint
                : this.dayTypes.size === this.days.size ? this.text.calendarMatch + (this.hasPreviews() ? " " + this.text.bounded : "")
                    : this.checking && !this.checking.aborted ? this.text.calendarChecking : this.text.calendarPartial;
    }
    rememberDay() {
        if (!this.calendarReady) {
            if (!this.marked && this.q('details').open)
                this.freshDayVersion = this.recordsVersion;
            return;
        }
        if (this.loadedDate.slice(0, 7) !== this.marked)
            return;
        if (this.records.length)
            this.days.add(this.loadedDate);
        if (!this.days.has(this.loadedDate))
            return;
        const empty = this.emptyDay();
        if (empty)
            this.unlisted.set(this.loadedDate, empty);
        else if (this.records.length)
            this.unlisted.delete(this.loadedDate);
        const types = new Map();
        for (const record of this.records) {
            const values = types.get(record.entity_id) ?? new Set();
            for (const type of record.detections ?? [])
                values.add(type);
            types.set(record.entity_id, values);
        }
        this.dayTypes.set(this.loadedDate, types);
        this.updateMarks();
    }
    renderCalendar() {
        const month = this.calendarMonth;
        this.calendarLanguage = this.ha?.language ?? '';
        const start = new Date(`${month}-01T12:00:00`), root = this.q('.days');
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
        start.setMonth(start.getMonth() + 1, 0);
        const count = start.getDate();
        for (let n = 1; n <= count; n++) {
            const day = `${month}-${String(n).padStart(2, '0')}`, button = document.createElement('button');
            button.dataset.day = day;
            button.className = 'day' + (this.q('.date').value === day ? ' chosen' : '');
            button.textContent = String(n);
            button.onclick = () => { this.q('.date').value = day; this.renderCalendar(); this.load(); };
            root.append(button);
        }
        this.updateMarks();
    }
    listStatus(records, text = this.text, shown = this.notice, bounded = this.hasPreviews()) {
        const notice = shown?.date === this.loadedDate ? shown : undefined;
        if (!notice)
            return this.countText(records, text, bounded);
        return `${text[notice.key].replace('{n}', String(notice.n)).replace(/\.$/, '')} · ${notice.stopped ? text.stopped : this.countText(records, text, bounded)}`;
    }
    stoppedText() {
        const notice = this.notice?.date === this.loadedDate ? this.notice : undefined;
        if (!notice)
            return this.text.stopped;
        notice.stopped = true;
        return this.listStatus(this.filtered());
    }
    dismiss() {
        const notice = this.notice;
        this.notice = undefined;
        if (!notice)
            return;
        const status = this.q('.status'), records = this.filtered();
        if (status.textContent === this.listStatus(records, this.text, notice))
            status.textContent = notice.stopped ? this.text.stopped : this.countText(records);
    }
    countText(records, text = this.text, bounded = this.hasPreviews()) {
        if (!records.length && bounded)
            return text.noMatch + " " + text.bounded;
        const count = records.length ? `${records.length} ${text.results} · ${this.loadedDate} · ${text.time}` : this.typeList.chosen.length && this.records.length ? this.typeList.chosen.length > 1 ? text.noneTypes : text.noneType : text.none;
        return bounded ? count + " " + text.bounded : count;
    }
    trackRows(rows, groups = this.tracks(rows)) {
        if (!groups.size)
            return rows;
        const seen = new Set();
        return rows.filter(row => {
            const clips = groups.get(row);
            if (!clips)
                return true;
            if (seen.has(clips))
                return false;
            seen.add(clips);
            return true;
        });
    }
    trackTile(record, clips, pending) {
        const group = document.createElement('div'), play = document.createElement('button');
        group.className = 'track-tile';
        group.dataset.id = record.id;
        play.type = 'button';
        play.className = 'play-track';
        const cover = document.createElement('span'), info = document.createElement('span');
        cover.className = 'track-cover';
        info.className = 'track-info';
        const cameras = [...new Set(clips.map(c => c.entity_id))];
        for (const id of cameras.slice(0, 2)) {
            const row = clips.find(c => c.entity_id === id && c.thumbnail);
            if (!row)
                continue;
            const preview = document.createElement('span');
            preview.className = 'preview';
            this.renderThumbnail(row, preview, pending);
            cover.append(preview);
        }
        const duration = document.createElement('span'), title = document.createElement('strong');
        const time = document.createElement('span');
        duration.className = 'track-duration';
        duration.textContent = trackTime(trackParts(clips).total);
        title.textContent = cameras.map(id => this.name(id)).join(' → ');
        time.textContent = clips[0].start.slice(11, 19);
        cover.append(duration);
        if (clips.some(c => c.detections?.includes('ring')))
            cover.append(ringBadge());
        info.append(title, time);
        play.append(cover, info);
        play.title = this.text.playTrack;
        play.setAttribute('aria-label', this.text.playTrack + ' · ' + title.textContent + ' · ' + time.textContent + ' · ' + duration.textContent);
        play.onclick = () => {
            const visible = this.filtered(), allowed = new Set(visible);
            if (this.clockRequest || this.selecting || this.deleting || !clips.every(row => allowed.has(row) && this.playbackId(row)))
                return;
            this.track = clips;
            this.play(visible.indexOf(clips[0]));
        };
        const expand = document.createElement('button'), list = document.createElement('div');
        expand.type = 'button';
        expand.className = 'track-expand';
        expand.dataset.count = String(clips.length);
        expand.textContent = clips.length + ' ' + this.text.clips;
        expand.setAttribute('aria-expanded', 'false');
        list.className = 'track-clips';
        list.hidden = true;
        expand.onclick = () => {
            list.hidden = !list.hidden;
            expand.setAttribute('aria-expanded', String(!list.hidden));
        };
        for (const clip of clips) {
            const button = document.createElement('button'), name = document.createElement('strong');
            button.type = 'button';
            button.className = 'event';
            button.dataset.id = clip.id;
            name.textContent = this.name(clip.entity_id);
            button.append(name, clip.start.slice(11, 19) + ' · ' + trackTime(clipSeconds(clip)));
            if (clip.detections?.length)
                button.append(this.kindLine(clip));
            button.onclick = () => {
                if (this.selecting)
                    this.choose(clip);
                else
                    this.play(this.filtered().indexOf(clip));
            };
            list.append(button);
        }
        group.append(play, expand, list);
        return group;
    }
    renderThumbnail(record, preview, pending) {
        const url = this.urls.get(record.id);
        if (!url) {
            if (record.thumbnail)
                pending.push({ record, preview });
            return;
        }
        this.urls.delete(record.id);
        this.urls.set(record.id, url);
        const image = document.createElement('img');
        image.alt = '';
        image.src = url;
        preview.replaceChildren(image);
    }
    renderList() {
        const all = this.filtered(), tracks = this.tracks(all), records = this.trackRows(all, tracks);
        const root = this.q('.tiles');
        root.replaceChildren();
        this.renderedCameras = this.cameras().join();
        this.page = Math.max(0, Math.min(this.page, Math.ceil(records.length / 12) - 1));
        this.q('.status').textContent = this.deleting ? this.text.deleting : this.listStatus(all);
        this.q('.pagination').hidden = records.length <= 12;
        this.q('.page-info').textContent = `${this.page + 1} / ${Math.max(1, Math.ceil(records.length / 12))}`;
        this.q('.page-prev').disabled = this.page === 0;
        this.q('.page-next').disabled = (this.page + 1) * 12 >= records.length;
        this.q('.track-hint').hidden = !this.tracking || this.q('.track-toggle').hidden || tracks.size > 0 || !records.length;
        const pending = [];
        for (const record of records.slice(this.page * 12, (this.page + 1) * 12)) {
            const clips = tracks.get(record);
            if (clips) {
                root.append(this.trackTile(record, clips, pending));
                continue;
            }
            const button = document.createElement('button');
            button.className = 'event';
            button.dataset.id = record.id;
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
            const playable = !!this.playbackId(record);
            time.textContent = (playable ? '▶ ' : '') + `${record.start.slice(11)} – ${record.end.slice(11)}`;
            meta.append(name, time);
            if (!playable) {
                button.dataset.preview = 'only';
                const label = document.createElement('span');
                label.className = 'preview-only';
                label.textContent = this.text.previewOnly;
                meta.append(label);
            }
            if (record.detections?.length)
                meta.append(this.kindLine(record));
            button.append(preview, meta);
            if (record.detections?.includes('ring')) {
                button.classList.add('rung');
                button.append(ringBadge());
            }
            button.onclick = () => { if (this.selecting) {
                this.choose(record);
                return;
            } this.play(this.filtered().indexOf(record)); };
            if (this.selectedDeletion(record)) {
                const group = document.createElement('div'), remove = document.createElement('button');
                group.className = 'single-event';
                group.dataset.id = record.id;
                remove.type = 'button';
                remove.className = 'danger single-delete';
                remove.textContent = this.text.delete;
                remove.onclick = () => this.askDelete([record], false);
                group.append(button, remove);
                root.append(group);
            }
            else
                root.append(button);
            this.renderThumbnail(record, preview, pending);
        }
        this.placeModes(records);
        this.renderSelection(true);
        return pending;
    }
    async renderEvents(signal) {
        await this.renderPreviews(signal);
        await this.checkDays(signal);
    }
    async renderPreviews(signal) {
        this.previewing = true;
        this.owed = false;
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
            if (this.records.length && this.renderedCameras !== this.cameras().join()) {
                const status = this.q('.status').textContent;
                this.renderList();
                if (signal.aborted && this.controller?.signal.aborted && status === this.text.stopped)
                    this.q('.status').textContent = status;
            }
        }
    }
    modeEntities(cameras) {
        const entities = this.ha?.entities, devices = this.ha?.devices;
        if (!entities || typeof entities !== 'object')
            return [];
        const all = new Map(), byDevice = new Map();
        for (const [id, entry] of Object.entries(entities)) {
            if (!entry || entry.platform !== 'eufy_viewer' || entry.translation_key !== 'guard_mode' || !/^select\.[a-z0-9_]+$/.test(id))
                continue;
            all.set(id, id);
            if (entry.device_id)
                byDevice.set(entry.device_id, id);
        }
        const found = new Set();
        for (const camera of cameras) {
            const device = entities[camera]?.device_id, via = device ? devices?.[device]?.via_device_id : undefined, mode = via ? byDevice.get(via) : undefined;
            if (!mode)
                return [...all.keys()].sort();
            found.add(mode);
        }
        return [...found].sort();
    }
    showsModes() { return this.config.layout === 'list' && this.config.mode_changes !== false; }
    requestModes(date) {
        const ha = this.ha, day = wall(`${date}T00:00:00`);
        if (!this.showsModes() || !ha || !Number.isFinite(day))
            return;
        const entities = this.modeEntities(this.cameras()), key = entities.join();
        if (this.modes?.date === date && this.modes.key === key)
            return;
        const modes = this.modes = { date, key, connection: ha.connection, userId: ha.user?.id, admin: ha.user?.is_admin, changes: [] };
        if (!entities.length)
            return;
        Promise.resolve().then(() => ha.callWS({ type: 'history/history_during_period', start_time: new Date(day - DAY_BEFORE).toISOString(), end_time: new Date(day + DAY_AFTER).toISOString(), entity_ids: entities, minimal_response: true, no_attributes: true, significant_changes_only: false, include_start_time_state: true }))
            .then(result => { if (this.modes !== modes)
            return; modes.changes = modeHistory(result, entities, date, ha.config?.time_zone); if (modes.changes.length)
            this.placeModes(); }, () => { });
    }
    placeModes(records = this.trackRows(this.filtered())) {
        const root = this.q('.tiles');
        for (const row of root.querySelectorAll(':scope > .mode-change'))
            row.remove();
        const available = this.cameras(), ticked = this.cameraList.chosen.filter(id => available.includes(id)), empty = !this.records.length, asked = this.waiting ? undefined : this.dayLists.get(this.records);
        const cameras = (ticked.length ? ticked : available).filter(id => !empty || asked?.includes(id));
        if (!this.showsModes() || !this.loadedDate || !records.length && !empty || !cameras.length)
            return;
        if (this.modes?.date !== this.loadedDate || this.modes.key !== this.modeEntities(this.cameras()).join()) {
            this.requestModes(this.loadedDate);
            return;
        }
        const shown = new Set(this.modeEntities(cameras));
        const start = (record) => record.start.slice(0, 19), newest = empty || start(records[0]) >= start(records[records.length - 1]);
        const changes = this.modes.changes.filter(change => shown.has(change.entity));
        const first = this.page * 12, end = Math.min(records.length, first + 12);
        const tiles = Array.from(root.querySelectorAll(':scope > .event, :scope > .single-event, :scope > .track-tile'));
        if (tiles.length !== end - first || tiles.some((tile, index) => tile.dataset.id !== records[first + index].id))
            return;
        for (const change of newest ? changes.reverse() : changes) {
            const found = records.findIndex(record => newest ? start(record) < change.wall : start(record) > change.wall), slot = found < 0 ? records.length : found;
            if (slot < first || slot > end || slot === end && end < records.length)
                continue;
            root.insertBefore(this.modeRow(change), slot < end ? tiles[slot - first] : null);
        }
    }
    modeRow(change) {
        const row = document.createElement('div'), meta = document.createElement('span'), name = document.createElement('span'), label = document.createElement('span'), time = document.createElement('span');
        row.className = 'mode-change';
        row.dataset.entity = change.entity;
        meta.className = 'mode-meta';
        name.className = 'mode-name';
        label.className = 'mode-label';
        time.className = 'mode-time';
        const ha = this.ha, device = ha?.devices?.[ha.entities?.[change.entity]?.device_id ?? ''];
        const homebase = device?.name_by_user || device?.name || ha?.states[change.entity]?.attributes.friendly_name || change.entity;
        name.textContent = `${homebase} · ${ha?.language?.startsWith('nl') ? MODE_TEXT_NL[change.state] ?? change.state : change.state}`;
        label.textContent = this.text.guardMode;
        time.textContent = change.wall.slice(11);
        meta.append(name, label, time);
        row.append(shieldIcon(), meta);
        return row;
    }
    selectedDeletion(record) {
        const id = record.deletion_id;
        return this.ha?.user?.is_admin === true && record.preview && this.bounded(record.entity_id) &&
            typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) && id !== record.id && id !== record.playback_id ? id : undefined;
    }
    deletable(records) {
        if (this.ha?.user?.is_admin !== true)
            return [];
        return records.filter(record => !record.preview && !this.bounded(record.entity_id) && this.ha.states[record.entity_id]?.attributes.viewer_recording_delete === true);
    }
    renderSelection(tiles = false) {
        const records = this.deletable(this.filtered()), allowed = new Set(records.map(record => record.id)), bar = this.q('.select-bar'), focused = this.shadowRoot.activeElement;
        for (const id of this.chosen)
            if (!allowed.has(id))
                this.chosen.delete(id);
        if (!records.length || this.waiting)
            this.selecting = false;
        if (!this.selecting)
            this.chosen.clear();
        const toggle = this.q('.select-toggle'), all = this.q('.select-all'), remove = this.q('.delete-selected');
        toggle.hidden = this.selecting || !records.length || this.waiting;
        bar.hidden = !this.selecting && (toggle.hidden || this.config.inline_select === true);
        for (const element of [this.q('.select-count'), all, remove, this.q('.select-cancel')])
            element.hidden = !this.selecting;
        this.q('.select-count').textContent = this.text.selected.replace('{n}', String(this.chosen.size));
        all.textContent = records.length && records.every(record => this.chosen.has(record.id)) ? this.text.selectNone : this.text.selectAll;
        toggle.disabled = all.disabled = this.deleting;
        remove.disabled = this.deleting || !this.chosen.size;
        this.q('.track-toggle').disabled = this.deleting || this.selecting;
        this.trackButtons();
        for (const button of this.shadowRoot.querySelectorAll('.single-delete'))
            button.disabled = this.deleting || this.selecting;
        for (const group of this.shadowRoot.querySelectorAll('.track-tile')) {
            const expand = group.querySelector('.track-expand');
            expand.hidden = this.selecting;
            group.querySelector('.track-clips').hidden = !this.selecting && expand.getAttribute('aria-expanded') !== 'true';
        }
        if (tiles)
            for (const tile of this.shadowRoot.querySelectorAll('.tiles .event')) {
                const id = tile.dataset.id ?? '', can = this.selecting && allowed.has(id), check = tile.querySelector('.check');
                if (can)
                    tile.setAttribute('aria-pressed', String(this.chosen.has(id)));
                else
                    tile.removeAttribute('aria-pressed');
                if (can && !check)
                    tile.append(checkBadge());
                else if (!can)
                    check?.remove();
                tile.disabled = tile.dataset.preview === 'only' || (this.selecting && !can);
            }
        if (focused instanceof HTMLButtonElement && (focused === toggle || bar.contains(focused)) && (focused.hidden || focused.disabled))
            this.keepFocus();
    }
    choose(record) {
        if (!this.deletable([record]).length)
            return;
        if (this.chosen.has(record.id))
            this.chosen.delete(record.id);
        else
            this.chosen.add(record.id);
        this.renderSelection(true);
    }
    endSelection(focus) {
        this.selecting = false;
        this.chosen.clear();
        this.renderSelection(true);
        const toggle = this.q('.select-toggle');
        if (focus && !toggle.hidden)
            toggle.focus({ preventScroll: !this.config.inline_select });
    }
    askDelete(records, player) {
        if (this.deleting)
            return;
        this.pendingDelete = { records, player };
        this.q('.confirm-title').textContent = records.length === 1 ? this.text.deleteOne : this.text.deleteMany.replace('{n}', String(records.length));
        if (records.length === 1 && this.selectedDeletion(records[0]))
            this.q('.confirm-title').textContent += ' ' + this.name(records[0].entity_id) + ' · ' + records[0].start.replace('T', ' ');
        const dialog = this.q('.confirm');
        if (!dialog.open)
            dialog.showModal();
        this.q('.confirm-cancel').focus();
    }
    deleteRecords(records, player) {
        const single = records.length === 1 && this.selectedDeletion(records[0]);
        if (!single)
            records = this.deletable(records);
        if (this.deleting || !records.length || !this.ha)
            return;
        const ha = this.ha, date = this.loadedDate;
        if (player) {
            this.linked = false;
            this.closePlayer();
        }
        const settling = this.active;
        this.controller?.abort();
        this.dismiss();
        this.halted = false;
        const controller = this.controller = new AbortController();
        this.active = true;
        this.deleting = true;
        this.renderSelection();
        this.q('.status').textContent = this.text.deleting;
        const version = this.recordsVersion;
        this.job = this.job.catch(() => { }).then(async () => {
            const removed = new Set();
            let failure, mine = controller;
            try {
                if (settling)
                    this.settleUntil = Math.max(this.settleUntil, performance.now() + RECORDING_SETTLE_MS);
                const delay = this.settleUntil - performance.now();
                if (delay > 0)
                    await new Promise(resolve => setTimeout(resolve, delay));
                if (single) {
                    const record = records[0];
                    if (this.recordsVersion !== version || this.selectedDeletion(record) !== single || this.ha?.connection !== ha.connection)
                        failure = 'changed';
                    else {
                        const response = await ha.fetchWithAuth('/api/eufy_viewer/events/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ entity_id: record.entity_id, deletion_id: single }) });
                        const { outcome, reason } = response.ok ? await response.json() : {};
                        if (outcome === 'confirmed')
                            removed.add(record.id);
                        else
                            failure = outcome === 'rejected' ? (reason || 'rejected') : 'unknown';
                    }
                }
                else
                    for (let i = 0; i < records.length; i += DELETE_LIMIT) {
                        const part = records.slice(i, i + DELETE_LIMIT);
                        const response = await ha.fetchWithAuth('/api/eufy_viewer/events/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recordings: part.map(record => ({ entity_id: record.entity_id, id: record.id })) }) });
                        if (!response.ok) {
                            const data = await response.json().catch(() => ({}));
                            failure = typeof data?.error === 'string' ? data.error : '';
                            break;
                        }
                        for (const record of part)
                            removed.add(record.id);
                    }
            }
            catch {
                failure = '';
            }
            try {
                const refused = { live_busy: 'live', live_stopping: 'stopping', recording_busy: 'busy', recording_expired: 'deleteChanged' };
                const singleReason = new Map([
                    ['busy', 'singleBusy'], ['expired', 'singleExpired'], ['changed', 'singleChanged'],
                    ['station', 'singleStation'], ['disconnected', 'singleDisconnected'],
                    ['unknown', 'singleUnknown'], ['', 'singleUnknown'],
                ]);
                const key = failure === undefined ? 'deleted'
                    : single ? (singleReason.get(failure) ?? 'singleRejected')
                        : !removed.size && refused[failure] ? refused[failure]
                            : !removed.size && failure && failure !== 'recording_delete_failed' ? 'deleteNone' : 'deleteFailed';
                const notice = { date, key, n: removed.size, stopped: false };
                this.notice = notice;
                const done = () => { this.deleting = false; this.selecting = false; if (this.q('dialog').open)
                    this.playerButtons(); };
                const follow = (again) => {
                    if (!this.showing || !this.q('dialog').open)
                        return;
                    const index = again ? -1 : this.filtered().indexOf(this.showing);
                    if (index < 0)
                        this.closePlayer();
                    else {
                        this.selected = index;
                        this.playerButtons();
                    }
                };
                const yielded = () => { this.notice = notice; done(); this.renderSelection(); const status = this.q('.status'); if (status.textContent === this.text.stopped && !(this.pendingLoad && !this.pendingLoad.signal.aborted))
                    status.textContent = this.stoppedText(); };
                if (this.recordsVersion !== version) {
                    yielded();
                    return;
                }
                if (removed.size) {
                    const asked = this.dayLists.get(this.records);
                    this.records = this.records.filter(record => !removed.has(record.id));
                    if (asked)
                        this.dayLists.set(this.records, asked);
                    this.recordsVersion++;
                    this.types();
                    for (const id of removed) {
                        const url = this.urls.get(id);
                        if (url) {
                            URL.revokeObjectURL(url);
                            this.urls.delete(id);
                        }
                    }
                }
                follow(false);
                let stale = false;
                if (single || failure !== undefined) {
                    const before = this.recordsVersion;
                    let fresh;
                    try {
                        fresh = await this.dayList(date, new AbortController().signal);
                    }
                    catch {
                        stale = true;
                    }
                    if (this.recordsVersion !== before) {
                        yielded();
                        return;
                    }
                    if (fresh) {
                        for (const url of this.urls.values())
                            URL.revokeObjectURL(url);
                        this.urls.clear();
                        this.records = fresh;
                        this.recordsVersion++;
                        this.types();
                        follow(true);
                    }
                    this.notice = notice;
                }
                done();
                this.rememberDay();
                if (stale)
                    this.offer(true);
                const tile = this.shadowRoot.activeElement?.closest('.tiles .event') ?? null;
                if (this.controller !== controller && this.controller?.signal.aborted && !this.halted) {
                    mine = this.controller = new AbortController();
                    this.active = true;
                }
                if (this.controller !== mine || mine.signal.aborted) {
                    notice.stopped = this.controller === mine || this.halted;
                    const pending = this.renderList();
                    this.owed = !notice.stopped && pending.length > 0 && this.q('dialog').open;
                    this.handBack(tile);
                    return;
                }
                const rendering = this.renderEvents(mine.signal);
                this.handBack(tile);
                try {
                    await rendering;
                }
                catch (error) {
                    if (!mine.signal.aborted)
                        this.q('.status').textContent = this.failure(error);
                }
            }
            finally {
                if (this.controller === mine)
                    this.active = false;
            }
        });
    }
    handBack(tile) {
        if (!tile || tile.isConnected)
            return;
        const again = this.shadowRoot.querySelector(`.tiles .event[data-id="${tile.dataset.id ?? ''}"]`);
        if (again)
            again.focus({ preventScroll: true });
        else
            this.keepFocus();
    }
    playerButtons() {
        const record = this.showing;
        this.q('.previous').disabled = this.adjacent(-1) < 0;
        this.q('.next').disabled = this.adjacent(1) < 0;
        const remove = this.q('.delete-one');
        remove.hidden = !!this.track || !record || (!this.selectedDeletion(record) && !this.deletable([record]).length);
        remove.disabled = this.deleting;
    }
    playerTitle(record) {
        if (this.track) {
            const start = wall(record.start) + (this.pictureTimes?.get(record)?.offset ?? 0) * 1000;
            return this.name(record.entity_id) + ' · ' + new Date(start).toISOString().slice(11, 19) +
                ' · ' + (this.track.indexOf(record) + 1) + '/' + this.track.length;
        }
        return [this.name(record.entity_id), record.start.replace('T', ' '), this.kinds(record)].filter(Boolean).join(' · ');
    }
    play(index, restore) {
        const records = this.filtered(), record = records[index];
        if (!record || !this.cameras().includes(record.entity_id))
            return;
        const handle = this.playbackId(record);
        if (!handle) {
            this.q('.player-status').textContent = this.text.previewOnly;
            return;
        }
        if (this.track && !this.track.includes(record))
            return;
        if (this.ahead && (this.ahead.id !== handle || this.ahead.entity !== record.entity_id || this.ahead.mode !== recordingMode() || !this.track))
            this.discardNext();
        this.handoff = undefined;
        this.nativeReplay = false;
        this.selected = index;
        this.showing = record;
        this.diagnostics.update(false);
        const dialog = this.q('dialog');
        if (!dialog.open)
            dialog.showModal();
        this.q('.player-title').textContent = this.playerTitle(record);
        const focused = this.shadowRoot.activeElement;
        this.q('.player-status').textContent = this.text.preparing;
        this.playerButtons();
        this.pausedSeek = undefined;
        this.loadingPosition = this.track ? restore ?? { time: 0, paused: false } : undefined;
        this.drawTrack();
        this.keepPlayerFocus(focused);
        this.run(async (signal) => {
            this.q('.player-status').textContent = this.text.preparing;
            let recovering = false;
            signal.addEventListener('abort', () => { if (recovering)
                this.active = false; }, { once: true });
            try {
                const video = this.q('video');
                if (this.track)
                    video.addEventListener('ended', () => void this.finishTrack(video, signal), { signal });
                if (this.retiring)
                    await this.retiring;
                signal.throwIfAborted();
                const ahead = this.ahead;
                this.ahead = undefined;
                await this.playback.play(this.ha, record.entity_id, handle, video, signal, (state, error) => {
                    if (signal.aborted)
                        return;
                    this.active = recovering = state === 'preparing';
                    if (state === 'preparing' && this.track) {
                        this.loadingPosition = this.resumePosition(video);
                        this.transport(video);
                    }
                    else if (state === 'playing')
                        this.trackLoaded(video);
                    if (state === 'failed') {
                        this.loadingPosition = undefined;
                        this.discardNext();
                        this.q('.player-status').textContent = this.failure(error);
                        this.clearVideo();
                    }
                    else {
                        this.q('.player-status').textContent = state === 'preparing' ? this.text.preparing : '';
                        this.soundButton();
                        this.controls.update(this.playback.media, state === 'playing');
                        this.saveable(state === 'playing');
                    }
                }, restore, record.start, ahead, this.track ? async (url, owner) => {
                    await this.measurePicture(record, url, owner);
                    owner.throwIfAborted();
                    if (restore?.mediaTime !== undefined)
                        return { time: restore.mediaTime, paused: restore.paused };
                    const part = this.currentPart();
                    if (!part || restore?.instant === undefined)
                        return restore;
                    const position = part.start + (restore.instant - part.stamp) / 1000;
                    const target = restore.angle && !covers(part, position) ? { time: 0, paused: false } :
                        trackOffset(part, Math.min(position, part.end), restore.paused);
                    this.loadingPosition = target;
                    this.paintPosition(part.start + target.time);
                    return target;
                } : undefined);
                if (signal.aborted)
                    return;
                this.trackLoaded(video);
                this.q('.player-status').textContent = '';
                this.soundButton();
                this.controls.update(this.playback.media, true);
                this.saveable(true);
            }
            catch (error) {
                if (!signal.aborted) {
                    this.loadingPosition = undefined;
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
