import { RecordingTranscoder, recordingAcceleration, logRecordingDiagnostic } from './recording-media.js';
import { MegaBackend, homeBase2Playback, liveStreamsPerStation, liveMaxSecondsMains, liveMaxSecondsCameras, liveMaxSecondsCamerasNotice, experimentalStandalone, standaloneRecordingProbe, recordingProbeNotice, localP2pPorts, localP2pPortsNotice } from './mega-backend.js';
import { liveAcceleration, liveRateControl } from './live-transcoder.js';
import { liveSmoothing } from './camera-clock.js';
import { randomUUID } from "node:crypto";
import {backendName} from "./backend.js";
import { Eufy } from "./eufy.js";
import { createBridge } from "./server.js";
import { Storage } from "./storage.js";
import { logBackendFault, logDiscoveryDiagnostic, logLiveLimitUnmatched, logModelVariant, logStandaloneNotAdmitted } from "./backend-log.js";

const token = process.env.EUFY_BRIDGE_TOKEN;
if (!token || token.length < 32) throw new Error("EUFY_BRIDGE_TOKEN must contain at least 32 characters");
const acceleration = liveAcceleration(process.env.EUFY_LIVE_ACCELERATION);
const rateControl = liveRateControl(process.env.EUFY_LIVE_MAX_BITRATE);
const stationLimit = liveStreamsPerStation(process.env.EUFY_LIVE_MAX_STREAMS_PER_STATION);
const mainsSeconds = liveMaxSecondsMains(process.env.EUFY_LIVE_MAX_SECONDS_MAINS);
const cameraSeconds = liveMaxSecondsCameras(process.env.EUFY_LIVE_MAX_SECONDS_CAMERAS);
const smoothing = liveSmoothing(process.env.EUFY_LIVE_SMOOTHING);
const standalone = experimentalStandalone(process.env.EUFY_EXPERIMENTAL_STANDALONE);
const playbackOptIn = homeBase2Playback(process.env.EUFY_HOMEBASE2_PLAYBACK);
const recordingProbe = standaloneRecordingProbe(process.env.EUFY_STANDALONE_RECORDING_PROBE);
const localPorts = localP2pPorts(process.env.EUFY_LOCAL_P2P_PORTS);
const recordingMode = recordingAcceleration(process.env.EUFY_RECORDING_ACCELERATION);
const recordingMedia = new RecordingTranscoder(recordingMode, event => {
  logRecordingDiagnostic(event, process.env.EUFY_DIAGNOSTICS === "true");
}, undefined, undefined, process.env.EUFY_DIAGNOSTICS === "true");
const selectedBackend = backendName(process.env.EUFY_BACKEND);
const storage = new Storage(process.env.EUFY_DATA_DIR ?? "/data");
let id = await storage.read("bridge-id");
if (!id) { id = randomUUID(); await storage.write("bridge-id", id); }
const eufy = new Eufy(storage,selectedBackend, process.env.EUFY_DIAGNOSTICS === "true",
  (storage, busy) => new MegaBackend(storage, busy, undefined, recordingMedia, stationLimit, mainsSeconds, standalone, recordingProbe, smoothing, localPorts, cameraSeconds, playbackOptIn, process.env.EUFY_HOMEBASE2_DELETION === 'true'));
eufy.media.acceleration = acceleration;
eufy.media.rateControl = rateControl;
eufy.liveStreamsPerStation = stationLimit;
eufy.liveMaxSecondsMains = mainsSeconds;
eufy.liveMaxSecondsCameras = cameraSeconds;
if (mainsSeconds > 120) console.info(`Eufy live bound: up to ${mainsSeconds} seconds for cameras without a battery value, 120 seconds for battery cameras${cameraSeconds.size ? ' that live_max_seconds_cameras does not list' : ''}, see docs/USAGE.md`);
const camerasNotice = liveMaxSecondsCamerasNotice(cameraSeconds);
if (camerasNotice) console.info(camerasNotice);
if (!smoothing) console.info("Eufy live smoothing off: live video follows the arrival time, with a short freeze at each camera key frame");
if (stationLimit > 1) console.info(`Eufy live limit: up to ${stationLimit} concurrent live cameras per HomeBase, see docs/USAGE.md`);
if (standalone) console.info("Eufy experimental standalone cameras enabled: a standalone T84A1, T8400, T8410, T8410C, T8419, T8W11C or T8424 tries its own local session. T84A1 motion and person events are experimental too, see docs/USAGE.md");
if (playbackOptIn) console.info("HomeBase 2 playback enabled for eligible EU owner recordings. Only playing a selected clip requests its key from Eufy.");
const probeNotice = recordingProbeNotice(recordingProbe, standalone);
if (probeNotice) console.info(probeNotice);
const portsNotice = localP2pPortsNotice(localPorts);
if (portsNotice) console.info(portsNotice);
if (eufy.diagnostics.enabled) console.info("Eufy media diagnostics enabled. Disable after troubleshooting.");
eufy.on("backend_fault", logBackendFault);
eufy.on("discovery_diagnostic", logDiscoveryDiagnostic);
eufy.on("standalone_not_admitted", logStandaloneNotAdmitted);
eufy.on("model_variant", logModelVariant);
eufy.on("live_limit_unmatched", logLiveLimitUnmatched);
eufy.on("storage_error", () => console.error("Unable to persist bridge session"));
eufy.on("restore_retry", () => console.error("Eufy session restore failed; retrying when the network is ready"));
const server = createBridge(eufy, token, id);
server.listen(Number(process.env.PORT ?? 8080), process.env.BIND_ADDRESS ?? "0.0.0.0");
void eufy.restore().catch(() => console.error("Eufy login needs attention in Home Assistant"));
let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return; closing = true;
  const deadline = setTimeout(() => process.exit(1), 15000); deadline.unref();
  server.emit("shutdown");
  await eufy.close(); server.close(); server.closeAllConnections();
}
process.on("SIGTERM", () => { void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });
