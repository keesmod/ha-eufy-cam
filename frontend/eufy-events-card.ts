interface EventCamera { state: string; attributes: { capabilities?: Record<string, { available: boolean; reason?: string | null }>; viewer_card?: boolean; viewer_recording_delete?: boolean; friendly_name?: string; serial?: string } }
interface EventsHA { user?: { id?: string; is_admin?: boolean }; config?: { time_zone?: string }; callWS(message: Record<string, unknown>): Promise<unknown>; language: string; states: Record<string, EventCamera>; connection: EventTarget; fetchWithAuth(path: string, init?: RequestInit): Promise<Response>; entities?: Record<string, RegistryEntity | undefined>; devices?: Record<string, RegistryDevice | undefined> }
/** #509: an entity and a device of Home Assistant's registries, as the frontend has them. */
interface RegistryEntity { entity_id?: string; device_id?: string | null; platform?: string; translation_key?: string | null }
interface RegistryDevice { name?: string | null; name_by_user?: string | null; via_device_id?: string | null }
/** #509: a HomeBase guard mode change that Home Assistant recorded: the Guard Mode entity, its moment on the HomeBase clock and the new mode. */
interface ModeChange { entity: string; wall: string; state: string }
/** #432: the recording a link asks for. `wall` is its moment on the HomeBase clock, as milliseconds of that local time read as UTC. `before` is the day before, for a moment just after midnight. */
interface RecordingLink { entity: string; wall: number; until: number; before?: string }
/** What an ended HomeBase 2 list covers: its cameras, as `allPreviews` gives them, and the day it was requested on. */
interface EndedList { cameras: string; on: string }
/** #502: how a tile shows a detection type. `icon` is a Home Assistant icon such as mdi:walk, or none. `color` is a Home Assistant theme colour such as red, or a CSS colour. */
interface DetectionStyle { icon: string; color: string }
/** #509: layout grid shows the recordings as tiles, list as rows like the Eufy app. The list also shows the HomeBase guard mode changes, unless mode_changes is false. */
interface EventsConfig { entities?: string[]; title?: string; show_title?: boolean; show_calendar?: boolean; inline_select?: boolean; auto_load?: boolean; detection?: string | string[]; detection_styles?: Record<string, Partial<DetectionStyle>>; layout?: 'grid' | 'list'; mode_changes?: boolean }
interface StoredEvent { track_next_id?: string; entity_id: string; id: string; preview?: boolean; playback_id?: string; deletion_id?: string; start: string; end: string; thumbnail: boolean; detections?: string[]; persons?: string[]; known?: boolean }
/** Recording types from HomeBase markers and notifications in Home Assistant, in filter order. */
const DETECTIONS: readonly string[] = ['person','stranger','pet','dog','dog_lick','dog_poop','vehicle','ring','linked','package_delivered','package_taken','package_stranded','loitering','crying','sound','radar_motion','motion','unclassified'];
/** A value of the detection option. The legacy none selects recordings without a known type. */
const detectionValue = (type: unknown) => typeof type === 'string' && (type === 'none' || DETECTIONS.includes(type));
/** #463: the chosen types of a detection option, one type or a list, in the order of the type filter. An empty list chooses all types. */
const chosenTypes = (detection?: string | string[]) => { const chosen = new Set((Array.isArray(detection) ? detection : detection === undefined ? [] : [detection]).map(type => type === 'none' ? 'unclassified' : type)); return DETECTIONS.filter(type => chosen.has(type)); };
/** #502: the detection types that detection_styles can style, and known_person, the Person type of a recording in which Eufy recognized someone, with or without a name. */
const STYLE_TYPES: readonly string[] = [...DETECTIONS, 'known_person'];
/** #502: the icon and colour of each detection type on a tile, unless detection_styles changes them. */
const DETECTION_STYLES: Readonly<Record<string, DetectionStyle>> = {
  person:{icon:'mdi:walk',color:'red'}, known_person:{icon:'mdi:account-check',color:'green'}, stranger:{icon:'mdi:account-question',color:'deep-orange'}, pet:{icon:'mdi:paw',color:'orange'}, dog:{icon:'mdi:dog',color:'orange'}, dog_lick:{icon:'mdi:dog-side',color:'orange'}, dog_poop:{icon:'mdi:emoticon-poop',color:'brown'},
  vehicle:{icon:'mdi:car',color:'blue'}, ring:{icon:'mdi:bell-ring',color:'cyan'}, linked:{icon:'mdi:link-variant',color:'deep-purple'}, package_delivered:{icon:'mdi:package-down',color:'green'}, package_taken:{icon:'mdi:package-up',color:'amber'}, package_stranded:{icon:'mdi:package-variant-closed',color:'brown'},
  loitering:{icon:'mdi:account-clock',color:'purple'}, crying:{icon:'mdi:emoticon-cry-outline',color:'pink'}, sound:{icon:'mdi:volume-high',color:'indigo'}, radar_motion:{icon:'mdi:radar',color:'teal'}, motion:{icon:'mdi:motion-sensor',color:'blue-grey'}, unclassified:{icon:'mdi:help-circle-outline',color:'blue-grey'}
};
/** #502: the theme colours that Home Assistant's own cards take by name, each with its value in the default theme for a theme without it. */
const THEME_COLORS = new Map(Object.entries({ primary:'#008c96', accent:'#ff9800', red:'#f44336', pink:'#e91e63', purple:'#926bc7', 'deep-purple':'#6e41ab', indigo:'#3f51b5', blue:'#2196f3', 'light-blue':'#03a9f4', cyan:'#00bcd4', teal:'#009688', green:'#4caf50', 'light-green':'#8bc34a', lime:'#cddc39', yellow:'#ffeb3b', amber:'#ffc107', orange:'#ff9800', 'deep-orange':'#ff6f22', brown:'#795548', 'light-grey':'#bdbdbd', grey:'#9e9e9e', 'dark-grey':'#606060', 'blue-grey':'#607d8b', black:'#000000', white:'#ffffff', 'primary-text':'#152028', 'secondary-text':'#56656b', disabled:'#bdbdbd' }));
/** #502: a Home Assistant icon name, an icon set, a colon and the icon, such as mdi:walk, or local:cameras/doorbell of an installed icon set. */
const ICON_NAME = /^[^\s:<>"]{1,40}:(?=\S)[^\x00-\x1f\x7f<>"]{1,200}$/;
/** #502: the functions a colour can hold: colour functions, functions that the browser fills in such as var() and if(), the conditions of if(), and maths. A custom function starts with --. */
const COLOR_FUNCTIONS = new Set(['rgb','rgba','hsl','hsla','hwb','lab','lch','oklab','oklch','color','color-mix','light-dark','contrast-color','alpha','device-cmyk','var','env','attr','if','inherit','media','supports','style','calc','min','max','clamp','round','mod','rem','abs','sign','sin','cos','tan','asin','acos','atan','atan2','pow','sqrt','hypot','log','exp','random','random-item','progress','sibling-index','sibling-count']);
/** #502: colour keywords that an older browser may not know. */
const NEWER_KEYWORDS = new Set(['accentcolor','accentcolortext','mark','marktext','buttonborder','selecteditem','selecteditemtext']);
/** #502: whether a colour that this browser rejects may be one that a newer browser shows, such as a newer colour function or syntax on an older tablet: balanced brackets and only known functions, or a newer keyword. A misspelled colour, such as redd, #ff980 or rbg(), is not. */
const newerColor = (color: string) => {
  let depth = 0;
  // A ; outside brackets ends a declaration in every browser. Within if() it separates the branches.
  for (const char of color) { depth += char === '(' ? 1 : char === ')' ? -1 : 0; if (depth < 0 || !depth && char === ';') return false; }
  if (!color.includes('(')) return NEWER_KEYWORDS.has(color.trim().toLowerCase());
  const names = Array.from(color.matchAll(/([-\w\u0080-\uffff]+)\(/g), match => match[1].toLowerCase());
  return !depth && names.length > 0 && names.every(name => name.startsWith('--') || COLOR_FUNCTIONS.has(name));
};
/** #502: the characters of a text as a reader sees them, so a span never splits an accented letter or an emoji. */
const graphemes = (text: string) => typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter().segment(text), part => part.segment) : text.match(/\P{M}[\p{M}\p{Emoji_Modifier}]*(?:\u200d\P{M}[\p{M}\p{Emoji_Modifier}]*)*|\p{M}+/gu) ?? [];
/** #502: the CSS value of a theme colour name such as red, or of a CSS colour. */
const cssColor = (color: string) => { const fallback = THEME_COLORS.get(color); return fallback ? `var(--${color}-color, ${fallback})` : color; };
/** #502: the style of each detection type, the defaults with the detection_styles option over them. It throws the error the card shows for an invalid option. */
function detectionStyles(option: unknown) {
  const styles = new Map<string, DetectionStyle>(STYLE_TYPES.map(type => [type, { ...DETECTION_STYLES[type] }]));
  if (option === undefined) return styles;
  if (!option || typeof option !== 'object' || Array.isArray(option)) throw new Error('detection_styles must list detection types such as person, each with an icon, a color or both');
  for (const [type, style] of Object.entries(option)) {
    if (!STYLE_TYPES.includes(type)) throw new Error(`detection_styles: ${type.slice(0, 40)} is not a detection type such as person or motion, or known_person`);
    if (!style || typeof style !== 'object' || Array.isArray(style)) throw new Error(`detection_styles: give ${type} an icon, a color or both`);
    const other = Object.keys(style).find(key => key !== 'icon' && key !== 'color');
    if (other !== undefined) throw new Error(`detection_styles: ${type} takes only icon and color, not ${other.slice(0, 40)}`);
    const { icon, color } = style as Partial<Record<keyof DetectionStyle, unknown>>;
    if (icon !== undefined && !(typeof icon === 'string' && (icon === 'none' || ICON_NAME.test(icon)))) throw new Error(`detection_styles: the icon of ${type} must be an icon such as mdi:walk, or none`);
    // YAML reads an unquoted # as the start of a comment, so color: #ff9800 arrives empty.
    if (color === null) throw new Error(`detection_styles: the color of ${type} is empty. Put a color that starts with # in quotes, such as "#ff9800"`);
    if (typeof color === 'string' && color.length > 200) throw new Error(`detection_styles: the color of ${type} is longer than 200 characters`);
    // A theme colour, or a colour that CSS.supports passes. CSS.supports passes a well-formed colour with var(), or with if() where the browser knows if(), whatever it holds, because the browser fills those in only on the tile.
    const supported = typeof color === 'string' && (THEME_COLORS.has(color) || CSS.supports('color', color));
    // In this order: a colour that is not a string, or holds url(), src(), a backslash, a brace or !, is an error, because a colour loads no file and CSS.supports passes those after a var(). An escape can spell url. Then a colour that is not supported keeps the default when newerColor() finds that a newer browser may show it, and is an error otherwise.
    if (color !== undefined && (typeof color !== 'string' || /url\(|src\(|\\|[{}!]/i.test(color) || !supported && !newerColor(color))) throw new Error(`detection_styles: the color of ${type} must be a color such as red or "#ff9800"`);
    const own = styles.get(type)!;
    if (typeof icon === 'string') own.icon = icon;
    if (supported) own.color = color;
  }
  return styles;
}
/** #400: the bell on the preview of a doorbell press. The tile's type text names it, so the bell is hidden from assistive technology. */
function ringBadge() {
  const badge=document.createElement('span');badge.className='ring-badge';badge.setAttribute('aria-hidden','true');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('focusable','false');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M12 3a1.5 1.5 0 0 0-1.5 1.5v.4A6 6 0 0 0 6 10.8V15l-2 2v1h16v-1l-2-2v-4.2a6 6 0 0 0-4.5-5.9v-.4A1.5 1.5 0 0 0 12 3zm-2 16a2 2 0 0 0 4 0z');
  svg.append(path);badge.append(svg);return badge;
}
/** #372: the name of a person Eufy recognized, as the integration admits it: 1 to 128 characters without control characters. */
const PERSON_NAME = /^[^\x00-\x1f\x7f]{1,128}$/u;
const DETECTION_TEXT: Record<'nl'|'en', Record<string,string>> = {
  nl: { person:'Persoon', known_person:'Bekende persoon', stranger:'Onbekende persoon', pet:'Huisdier', dog:'Hond', dog_lick:'Likkende hond', dog_poop:'Poepende hond', vehicle:'Voertuig', ring:'Aangebeld', linked:'Gekoppelde gebeurtenis', package_delivered:'Pakket bezorgd', package_taken:'Pakket meegenomen', package_stranded:'Pakket achtergebleven', loitering:'Rondhangen', crying:'Huilen', sound:'Geluid', radar_motion:'Radarbeweging', motion:'Beweging', unclassified:'Type onbekend' },
  en: { person:'Person', known_person:'Known person', stranger:'Unknown person', pet:'Pet', dog:'Dog', dog_lick:'Dog licking', dog_poop:'Dog defecating', vehicle:'Vehicle', ring:'Doorbell pressed', linked:'Linked event', package_delivered:'Package delivered', package_taken:'Package taken', package_stranded:'Package left behind', loitering:'Loitering', crying:'Crying', sound:'Sound', radar_motion:'Radar motion', motion:'Motion', unclassified:'Unclassified' }
};
const EVENTS_TEXT = {
  nl: { syncClock:'Synchroniseer met de beeldklok', syncInfo:'Kan extra opnames laden. Bij twijfel gelden de HomeBase-tijden.', syncReadError:'Voorkeur niet geladen. De speler gebruikt de HomeBase-tijden.', syncWriteError:'Opslaan niet bevestigd. Controleer je keuze als je camerareeksen opnieuw opent.',
    tracks:'Camerareeksen', playTrack:'Reeks afspelen', clips:'clips', replay:'Reeks opnieuw afspelen', seek:'Positie in reeks', options:'Afspeelopties', pauseTrack:'Reeks pauzeren', muteTrack:'Dempen', fullTrack:'Volledig scherm', noTracks:'Geen camerareeksen in deze selectie.', singleBusy:'HomeBase is bezig. Niets verwijderd.',singleExpired:'Selectie verlopen. Kies de opname opnieuw.',singleChanged:'Opname gewijzigd. Controleer de lijst.',singleStation:'De HomeBase heeft de opname niet verwijderd.',singleDisconnected:'Geen verbinding met de HomeBase. Niets verzonden.',singleRejected:'Verwijdering geweigerd.', singleUnknown:'Resultaat onbekend. Controleer de opname in de Eufy-app. Verwijder niet opnieuw.', bounded:'Opnames van deze dag kunnen ontbreken op HomeBase 2.', noMatch:'Geen passende opnames in deze lijst.', previewOnly:'Alleen voorbeeldbeeld', storage:'Onvoldoende opslag voor deze opname. Sluit andere opnames of probeer Native.', title:'Gebeurtenissen', all:'Alle camera’s', camera:'Camera', date:'Datum', show:'Opnames tonen', hint:'Kies een dag en toon de bestaande HomeBase-opnames.', loading:'Opnames laden…', preparing:'Opname voorbereiden…', calendar:'Kalender', month:'Maand', year:'Jaar', calendarHint:'• Opnames op deze HomeBase (alle camera’s)', calendarActivity:'• Activiteit op deze HomeBase', calendarUnlisted:'◦ Activiteit, maar geen opnames in de lijst', calendarMatch:'• Opnames die aan de filters voldoen', calendarChecking:'Opnamedagen controleren…', calendarPartial:'Niet alle dagen zijn gecontroleerd. Open de kalender opnieuw om het nog eens te proberen.', calendarError:'Opnamedagen niet beschikbaar voor deze gebruiker of HomeBase.', prev:'Vorige opname', next:'Volgende opname', close:'Sluiten', pagePrev:'Vorige pagina', pageNext:'Volgende pagina', none:'Geen opnames op deze dag voor deze camera.', results:'opnames', time:'HomeBase-tijd', noThumb:'Geen voorbeeldbeeld', expired:'Opnamelink verlopen. Laad de datum opnieuw.', error:'Opnames niet beschikbaar. Probeer de datum opnieuw.', incomplete:'De volledige dag kon niet worden bevestigd. Probeer opnieuw.', live:'Sluit de livebeelden voordat je opnames laadt.', stopping:'De vorige live-sessie wordt nog afgesloten. Probeer het zo opnieuw.', busy:'Een andere opname wordt voorbereid. Probeer het zo opnieuw.', stopped:'Gestopt. Tik op Opnames tonen om verder te kijken.', type:'Type', allTypes:'Alle typen', noneType:'Geen opnames van dit type op deze dag voor deze camera.', noneTypes:'Geen opnames van deze typen op deze dag voor deze camera.', dayPrev:'Vorige dag', dayNext:'Volgende dag', today:'Vandaag', download:'Downloaden', downloadTitle:'Deze opname als MP4-bestand opslaan', downloadExpired:'De downloadlink is verlopen. Open de opname opnieuw om hem te downloaden.', waiting:'Wachten tot de opname klaar is…', notFound:'Geen opname van deze camera op dat moment.', linkTime:'Deze opnamelink heeft geen geldige tijd.', sound:'Geluid aan', muted:'Speelt af zonder geluid.', select:'Selecteren', selectAll:'Alles selecteren', selectNone:'Niets selecteren', selected:'{n} geselecteerd', delete:'Verwijderen', deleteTitle:'Deze opname van de HomeBase verwijderen', cancel:'Annuleren', deleteOne:'Deze opname verwijderen?', deleteMany:'{n} opnames verwijderen?', deleteWarning:'Verwijderde opnames verdwijnen van de HomeBase en zijn niet terug te halen.', deleting:'Opnames verwijderen…', deleted:'{n} verwijderd', deleteFailed:'Niet alle opnames konden worden verwijderd.', deleteChanged:'De lijst was veranderd, dus er is niets verwijderd. Controleer hem en probeer het opnieuw.', deleteNone:'Er is niets verwijderd. Probeer het opnieuw.', guardMode:'Beveiligingsmodus' },
  en: { syncClock:'Sync using the video clock', syncInfo:'May load extra clips. Uncertain readings use HomeBase times.', syncReadError:'Could not load your preference. Using HomeBase times.', syncWriteError:'Save not confirmed. Check your choice when you reopen camera tracks.',
    tracks:'Camera tracks', playTrack:'Play track', clips:'clips', replay:'Replay track', seek:'Track position', options:'Playback options', pauseTrack:'Pause track', muteTrack:'Mute', fullTrack:'Full screen', noTracks:'No camera tracks in this selection.', singleBusy:'HomeBase is busy. Nothing deleted.',singleExpired:'Selection expired. Select the recording again.',singleChanged:'Recording changed. Check the list.',singleStation:'The HomeBase did not delete the recording.',singleDisconnected:'HomeBase disconnected. Nothing sent.',singleRejected:'Deletion rejected.', singleUnknown:'Outcome unknown. Check the recording in the Eufy app. Do not retry.', bounded:'Some HomeBase 2 recordings for this day may be missing.', noMatch:'No matching recordings in this list.', previewOnly:'Preview only', storage:'Not enough recording storage. Close other recordings or try Native.', title:'Events', all:'All cameras', camera:'Camera', date:'Date', show:'Show recordings', hint:'Choose a day to view existing HomeBase recordings.', loading:'Loading recordings…', preparing:'Preparing recording…', calendar:'Calendar', month:'Month', year:'Year', calendarHint:'• Recordings on this HomeBase (all cameras)', calendarActivity:'• Activity on this HomeBase', calendarUnlisted:'◦ Activity, but no recordings in the list', calendarMatch:'• Recordings matching the filters', calendarChecking:'Checking recording days…', calendarPartial:'Some days could not be checked. Reopen the calendar to try again.', calendarError:'Recording days unavailable for this user or HomeBase.', prev:'Previous recording', next:'Next recording', close:'Close', pagePrev:'Previous page', pageNext:'Next page', none:'No recordings for this camera and day.', results:'recordings', time:'HomeBase time', noThumb:'No preview available', expired:'Recording link expired. Load the date again.', error:'Recordings unavailable. Load the date again.', incomplete:'The complete day could not be confirmed. Try again.', live:'Close live viewers before loading recordings.', stopping:'The previous live session is still stopping. Try again shortly.', busy:'Another recording is being prepared. Try again shortly.', stopped:'Stopped. Tap Show recordings to continue.', type:'Type', allTypes:'All types', noneType:'No recordings of this type for this camera and day.', noneTypes:'No recordings of these types for this camera and day.', dayPrev:'Previous day', dayNext:'Next day', today:'Today', download:'Download', downloadTitle:'Save this recording as an MP4 file', downloadExpired:'The download link expired. Open the recording again to download it.', waiting:'Waiting for the recording to finish…', notFound:'No recording of this camera at that moment.', linkTime:'This recording link has no valid time.', sound:'Enable sound', muted:'Playing without sound.', select:'Select', selectAll:'Select all', selectNone:'Select none', selected:'{n} selected', delete:'Delete', deleteTitle:'Delete this recording from the HomeBase', cancel:'Cancel', deleteOne:'Delete this recording?', deleteMany:'Delete {n} recordings?', deleteWarning:'Deleted recordings are removed from the HomeBase and cannot be restored.', deleting:'Deleting recordings…', deleted:'{n} deleted', deleteFailed:'Not every recording could be deleted.', deleteChanged:'The list had changed, so nothing was deleted. Check it and try again.', deleteNone:'Nothing was deleted. Try again.', guardMode:'Guard mode' }
};
/** #509: the Dutch names of the guard modes that the Guard Mode entity reports (station.py). Another mode shows as Home Assistant has it. */
const MODE_TEXT_NL: Record<string, string> = { Away:'Afwezig', Home:'Thuis', Schedule:'Schema', 'Custom 1':'Aangepast 1', 'Custom 2':'Aangepast 2', 'Custom 3':'Aangepast 3', Off:'Uit', Geofencing:'Geofencing', Disarmed:'Uitgeschakeld' };
/** #509: the most states of one Guard Mode entity that the card reads from a history answer. */
const MODE_ROWS = 5000;
/** #509: the largest moment in seconds that a Date holds, so a moment beyond it is no moment. */
const MODE_TIME_LIMIT = 8.64e12;
/** #509: a HomeBase day starts at most 14 hours before and ends at most 36 hours after its midnight read as UTC, in any time zone. The card asks the recorder for that span and keeps the changes of the day itself. */
const DAY_BEFORE = 14 * 3_600_000, DAY_AFTER = 36 * 3_600_000;
/** #509: the guard mode changes of one HomeBase day in a recorder history answer, in time order. The first known state of an entity, from before the day, is no change. Unknown and unavailable are no state, so a state equal to the known one before it, also across unavailable, is no change either. */
function modeHistory(result: unknown, entities: string[], day: string, zone?: string) {
  const changes: ModeChange[] = [];
  if (!result || typeof result !== 'object') return changes;
  for (const entity of entities) {
    const rows = (result as Record<string, unknown>)[entity];
    if (!Array.isArray(rows)) continue;
    let known: string | undefined;
    for (const row of rows.slice(0, MODE_ROWS) as { s?: unknown; lc?: unknown; lu?: unknown }[]) {
      // The compressed history format: s is the state, lu the moment in seconds, and lc the moment of the state change where it differs.
      const state = row?.s, time = typeof row?.lc === 'number' ? row.lc : row?.lu;
      if (typeof state !== 'string' || !state || state === 'unknown' || state === 'unavailable' || typeof time !== 'number' || !(Math.abs(time) <= MODE_TIME_LIMIT)) continue;
      const before = known; known = state;
      if (before === undefined || before === state) continue;
      const local = wallClock(time * 1000, zone);
      if (local.startsWith(`${day}T`)) changes.push({ entity, wall: local, state: state.slice(0, 64) });
    }
  }
  return changes.sort((a, b) => a.wall < b.wall ? -1 : a.wall > b.wall ? 1 : 0);
}
/** #509: the shield of a guard mode row, where a recording has its preview. The row names the mode, so the shield is hidden from assistive technology. */
function shieldIcon() {
  const icon=document.createElement('span');icon.className='mode-icon';icon.setAttribute('aria-hidden','true');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('focusable','false');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M12 2 4 5v6c0 5.2 3.4 10 8 11.3 4.6-1.3 8-6.1 8-11.3V5z');
  svg.append(path);icon.append(svg);return icon;
}
/** #499: the most recordings one delete request takes. A larger selection is sent in parts of this size, one after the other. */
const DELETE_LIMIT = 100;
/** #499: the texts that name the outcome of a delete. */
type NoticeKey = 'singleBusy'|'singleExpired'|'singleChanged'|'singleStation'|'singleDisconnected'|'singleRejected' | 'singleUnknown' | 'deleted' | 'deleteFailed' | 'deleteNone' | 'deleteChanged' | 'live' | 'stopping' | 'busy';
interface DeleteNotice { date: string; key: NoticeKey; n: number; stopped: boolean }
/** #499: the check mark of a selected tile. The tile is a toggle button, so the mark is hidden from assistive technology. */
function checkBadge() {
  const badge=document.createElement('span');badge.className='check';badge.setAttribute('aria-hidden','true');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('focusable','false');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z');
  svg.append(path);badge.append(svg);return badge;
}
/** #358: a day arrow waits this long for another click before it loads, so a run of clicks sends one HomeBase query. A cancelled query still gets the 750 ms settle. */
const DAY_STEP_WAIT = 500;
/** #432: a link finds its recording by the rule that gives a recording the type of a notification (recording_types.py): the newest recording of the camera that started at most LINK_EARLY after the moment, if the moment came at most LINK_LATE after it ended. While the card waits, the moment must come at most LINK_EARLY after the end. */
const LINK_EARLY = 2_000, LINK_LATE = 30_000;
/** #432: a recording that is not on the HomeBase yet, because the camera still records it, is looked for again after LINK_RETRY, until LINK_WAIT after its moment. A moment less than LINK_WAIT after midnight also looks at the day before. */
const LINK_RETRY = 15_000, LINK_WAIT = 5 * 60_000;
/** #432: a moment that no recording covers, once none can still appear, plays the nearest recording of its camera that started at most LINK_NEAR after it or ended at most LINK_NEAR before it. Another sensor, for example, can fire a few seconds before the camera starts recording. */
const LINK_NEAR = 60_000;
/** #432: the moment of a link, an ISO 8601 time with Z or an offset, such as the occurred_at of an event. A + that the address turned into a space counts as +, and an offset may lack its colon. */
function linkMoment(value: string) {
  const text = value.trim().replace(/^(\d{4}-\d\d-\d\d) /, '$1T').replace(/ (\d\d:?\d\d)$/, '+$1').replace(/(\.\d{3})\d+/, '$1').replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(text) ? Date.parse(text) : NaN;
}
/** #432: a moment as the local time in this zone, such as 2026-12-11T16:37:09. An unknown zone uses the browser's. */
function wallClock(moment: number, zone?: string) {
  const options: Intl.DateTimeFormatOptions = { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' };
  let format: Intl.DateTimeFormat;
  try { format = new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone }); } catch { format = new Intl.DateTimeFormat('en-US', options); }
  const part = Object.fromEntries(format.formatToParts(moment).map(p => [p.type, p.value]));
  return `${part.year.padStart(4, '0')}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}`;
}
/** #432: a recording time, HomeBase local time without an offset, as milliseconds of that local time read as UTC. */
const wall = (time: string) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(time) ? Date.parse(`${time.slice(0, 19)}Z`) : NaN;

/** #463: a filter button that opens a list of choices to tick, such as cameras or detection types. The card shows the recordings of any ticked choice, and none ticked means all. The button names the ticked choices.
 * While the list is open, the button keeps its width, so ticking never moves the list under the pointer. Escape anywhere closes the list first, also when Safari left the focus outside it, or inside a dialog that Escape would close. A press outside the list or focus that leaves it closes it too. */
class EufyChoiceList {
  /** The ticked choices, in the order of the list. */
  chosen: string[] = [];
  private key = '';
  private displayKey = '';
  private options: readonly (readonly [string, string])[] = [];
  private all = '';
  private readonly button: HTMLButtonElement;
  private readonly valueEl: HTMLElement;
  private readonly panel: HTMLElement;
  private boxEls: HTMLInputElement[] = [];
  /** `opening` runs as the list opens and closes the card's other list, also when no press outside it came first, as with a screen reader's activation. */
  constructor(private readonly filter: HTMLElement, private readonly card: HTMLElement, private readonly changed: () => void, private readonly opening: () => void) {
    this.button = filter.querySelector<HTMLButtonElement>('.choice')!;
    this.valueEl = this.button.querySelector<HTMLElement>('.choice-value')!;
    this.panel = filter.querySelector<HTMLElement>('.choices')!;
    this.button.onclick = () => this.show(this.panel.hidden);
    this.panel.onchange = event => this.pick(event.target as HTMLInputElement);
    // A press on blank room in the list can hand the focus to a container of the card, such as the Recordings dialog. That is no focus leaving the list: the press handler decides.
    filter.addEventListener('focusout', event => { const next = event.relatedTarget; if (next instanceof Node && !filter.contains(next) && !this.within(next)) this.show(false); });
  }
  /** Offers these choices after All and names the ticked ones on the button. A list rebuilt under keyboard focus, for example when the day arrives, keeps the focus on the same choice, or on All. */
  update(options: readonly (readonly [string, string])[], all: string) {
    this.options = options; this.all = all;
    const key = JSON.stringify([all, options]);
    const displayKey = `${key}|${this.chosen.join()}`;
    if (displayKey === this.displayKey) return;
    this.displayKey = displayKey;
    if (key !== this.key) {
      this.key = key;
      const focused = (this.filter.getRootNode() as ShadowRoot).activeElement, value = focused instanceof HTMLInputElement && this.panel.contains(focused) ? focused.value : undefined;
      this.panel.replaceChildren(...[['', all] as const, ...options].map(([value, text]) => { const label = document.createElement('label'), box = document.createElement('input'); box.type = 'checkbox'; box.value = value; label.append(box, text); return label; }));
      this.boxEls = Array.from(this.panel.querySelectorAll('input'));
      if (value !== undefined) (this.boxEls.find(box => box.value === value) ?? this.boxEls[0])?.focus({ preventScroll: true });
      this.place();
    }
    const chosenSet = new Set(this.chosen);
    for (const box of this.boxEls) box.checked = box.value === '' ? !chosenSet.size : chosenSet.has(box.value);
    const names = new Map(options);
    this.valueEl.textContent = this.chosen.length ? this.chosen.map(value => names.get(value) ?? value).join(', ') : all;
  }
  /** A ticked or cleared choice changes the ticked choices. All clears them, and stays ticked while none is ticked. */
  private pick(box: HTMLInputElement) {
    const chosen = box.value === '' ? [] : this.options.map(([value]) => value).filter(value => value === box.value ? box.checked : this.chosen.includes(value)), changed = chosen.join() !== this.chosen.join();
    this.chosen = chosen; this.displayKey = ''; this.update(this.options, this.all);
    if (changed) this.changed();
  }
  /** Opens or closes the list. */
  show(open: boolean) {
    if (this.panel.hidden !== open) return;
    this.button.style.width = open ? `${this.button.getBoundingClientRect().width}px` : '';
    this.panel.hidden = !open; this.button.setAttribute('aria-expanded', String(open));
    if (open) { this.opening(); this.place(); document.addEventListener('pointerdown', this.outside, true); document.addEventListener('keydown', this.escape, true); }
    else { this.card.style.minHeight = ''; document.removeEventListener('pointerdown', this.outside, true); document.removeEventListener('keydown', this.escape, true); }
  }
  /** Whether the card lies within this node, also across shadow roots. */
  private within(node: Node) { for (let n: Node | null = (this.filter.getRootNode() as ShadowRoot).host; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if (n === node) return true; return false; }
  private outside = (event: Event) => { if (!event.composedPath().includes(this.filter)) this.show(false); };
  private escape = (event: KeyboardEvent) => { if (event.key !== 'Escape') return; event.preventDefault(); event.stopPropagation(); this.show(false); this.button.focus(); };
  /** An open list stays within the card's content, also for a filter at the end of a row or in a narrow card. A card too short for it, for example without recordings, grows while the list is open, so the list neither covers the next card nor is cut off. */
  place() {
    const panel = this.panel, card = this.card; if (panel.hidden) return;
    card.style.minHeight = '';
    const style = getComputedStyle(card), box = card.getBoundingClientRect(), start = box.left + parseFloat(style.paddingLeft), end = box.right - parseFloat(style.paddingRight);
    panel.style.transform = ''; panel.style.maxWidth = `${Math.max(0, end - start)}px`;
    const list = panel.getBoundingClientRect(), shift = list.right > end ? end - list.right : list.left < start ? start - list.left : 0;
    panel.style.transform = shift ? `translateX(${shift}px)` : '';
    const bottom = list.bottom + parseFloat(style.paddingBottom); if (bottom > box.bottom) card.style.minHeight = `${bottom - box.top}px`;
  }
}

// Gaps occupy space and overlaps count once. Unreadable stamps keep the HomeBase interval.
function clipSeconds(clip: StoredEvent) {
  const seconds = (wall(clip.end) - wall(clip.start)) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 1;
}
function trackParts(clips: StoredEvent[], measured?: WeakMap<StoredEvent, PictureTiming | null>) {
  const intervals = clips.map(clip => {
    const timing = measured?.get(clip);
    const stamp = wall(clip.start) + (timing?.offset ?? 0)*1000;
    return {clip, stamp, seconds: timing?.duration ?? clipSeconds(clip), measured: !!timing};
  });
  const origin = Math.min(...intervals.map(p=>p.stamp));
  const parts = intervals.map(p=>{
    const start = (p.stamp-origin)/1000;
    return {...p, start, end: start + p.seconds};
  });
  return { origin, parts, total: Math.max(...parts.map(p=>p.end)) };
}
type TrackPart = ReturnType<typeof trackParts>['parts'][number];
function covers(part: TrackPart, position: number) {
  return part.start <= position && position < part.end;
}
// A corrected picture can start before one with an earlier HomeBase listing.
function coveringOrNext(parts: TrackPart[], position: number) {
  let upcoming: TrackPart | undefined;
  for (const part of parts) {
    if (covers(part,position)) return part;
    if (part.start>position && (!upcoming || part.start<upcoming.start)) upcoming=part;
  }
  return upcoming;
}
interface TrackPosition extends RecordingPosition {
  // Only for reloading the same clip. Audio can continue after the final picture.
  mediaTime?: number;
  instant?: number;
  angle?: boolean;
}
function trackOffset(part: TrackPart, position: number, paused: boolean): TrackPosition {
  const time = Math.max(0, Math.min(part.seconds, position - part.start));
  const instant = part.stamp + (position-part.start)*1000;
  return { time, instant, fraction: part.measured ? undefined : time / part.seconds, paused };
}
function trackTime(seconds: number) {
  return Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2,'0');
}

/** Finite HomeBase browsing. No live sessions or polling. A load starts on a user action, with auto_load once per trigger, or with a recording link, which looks for its recording again for a few minutes at most (#432). */
export class EufyEventsCard extends HTMLElement {
  private config: EventsConfig = {};
  /** #502: the icon and colour of each detection type on the tiles. */
  private styles = detectionStyles(undefined);
  private ha?: EventsHA;
  // Home Assistant may update the same object in place. Keep the last identities separately.
  private sessionConnection?: EventTarget;
  private sessionUser?: string;
  private records: StoredEvent[] = [];
  private tracking = false;
  private track?: StoredEvent[];
  private ahead?: NextRecording;
  private retiring?: Promise<void>;
  private clock?: ReturnType<typeof trackParts>;
  // The video element has no usable time or pause state during a camera change.
  private loadingPosition?: TrackPosition;
  // Only an opted-in account has a timing cache. Turning sync off drops all corrections.
  private pictureTimes?: WeakMap<StoredEvent, PictureTiming | null>;
  private clockRequest?: symbol;
  // Keep the ruler stable under the pointer. Playback always uses the latest clock.
  private dragClock?: ReturnType<typeof trackParts>;
  private pausedSeek?: { media: number; offset: number };
  private nativeReplay = false;
  private handoff?: symbol;
  private days = new Set<string>();
  // #532: only the current month's types, per camera. No clips, names or playback handles.
  private dayTypes = new Map<string, Map<string, Set<string>>>();
  private calendarReady = false;
  private freshDayVersion?: number;
  private monthLoad?: AbortController;
  private checking?: AbortSignal;
  private refreshAfterMonth = false;
  private page = 0;
  private selected = -1;
  private controller?: AbortController;
  private job: Promise<void> = Promise.resolve();
  private active = false;
  /** The performance.now() time before which no job starts its request, so HA observes a cancelled socket first. A stop during the settle wait keeps it. */
  private settleUntil = 0;
  private urls = new Map<string,string>();
  private playback = new EufyRecordingPlayback();
  private controls: EufyRecordingControls;
  private diagnostics: EufyDiagnosticControl;
  /** Download diagnostics under the status, for an administrator after a day failed to load. It reports the integration entry of the first ticked camera, or of the first camera. The player has its own. */
  private listDiagnostics: EufyDiagnosticControl;
  private observer?: IntersectionObserver;
  /** Stops the work when the card is no longer rendered, for example in a hidden view, also with the player open. */
  private rendered?: ResizeObserver;
  /** #463: the camera filter. Its ticked cameras follow the cameras that stay available. */
  private cameraList: EufyChoiceList;
  /** #463: the type filter. Its ticked types start at the detection option. */
  private typeList: EufyChoiceList;
  /** The day load that has not set its recordings yet. A filter change meanwhile applies when they arrive. */
  private pendingLoad?: AbortController;
  private loadedDate = '';
  /** Day lists whose HomeBase 2 queries all ended without an error, with their cameras and the day of the request. */
  private ended = new WeakMap<StoredEvent[], EndedList>();
  /** Every day list that loaded, with the cameras it was loaded for, so an empty day differs from a failed or unfinished load. */
  private dayLists = new WeakMap<StoredEvent[], string[]>();
  /** Marked days of the shown month whose lists ended without an error and without recordings. */
  private unlisted = new Map<string, EndedList>();
  /** auto_load: an attach (the view opens) or page visibility trigger that has not loaded yet. It fires once the card is in view. */
  private autoPending = false;
  private inView = false;
  /** The date the card filled in itself, or that Today chose (#463). While the date input still holds it, an automatic load follows today. */
  private autoDate = '';
  /** The status shows that no camera has available recordings. */
  private empty = false;
  /** An outage armed auto_load since the last trigger. It arms at most once per trigger. */
  private outageArmed = false;
  /** A preview loop runs for the rendered page. */
  private previewing = false;
  /** The cameras the tiles were rendered for. */
  private renderedCameras = '';
  /** #359: the card asks for a new load, after an error, a stop or an outage that cleared the day. With auto_load, Show recordings shows only then. */
  private retry = false;
  /** The month the calendar finished loading, with its recording days or its error. */
  private marked = '';
  /** #502: the language of the shown calendar's weekdays. */
  private calendarLanguage = '';
  private calendarOptionsKey = '';
  /** #432: a recording link waits in the player for its recording. Closing the player then stops the load. */
  private waiting = false;
  /** #432: a recording link opened the player before the previews loaded. Closing the player loads them. */
  private linked = false;
  private dataTextEls: HTMLElement[];
  private lastCameras: string[] = [];
  private lastRecordingAccess = "";
  private lastHassKey = '';
  private labelLang = '';
  private recordsVersion = 0;
  private typesKey = '';
  /** #499: the tiles toggle a selection instead of playing, for Delete. */
  private selecting = false;
  /** #499: the IDs of the selected recordings, across pages. */
  private chosen = new Set<string>();
  /** #499: a delete runs. Its buttons are off until it ends. */
  private deleting = false;
  /** #499: whether the user may delete, and the cameras whose bridge offers it, as the Select bar last showed them. */
  private deleteKey = '';
  /** #499: the recordings the open confirmation would delete, and whether it came from the player. */
  private pendingDelete?: { records: StoredEvent[]; player: boolean };
  /** #499: the outcome of the latest delete, by text and count. The status names it with the count of its day, or with Stopped after a stop, until the next action of the user. */
  private notice?: DeleteNotice;
  /** #499: the recording the player shows, which its Delete removes. */
  private showing?: StoredEvent;
  /** #499: a stop ended the running work since the latest action, so a delete that ends later says Stopped. */
  private halted = false;
  /** #499: a delete ended while a recording was open, and the previews of the list wait for the player to close. */
  private owed = false;
  /** #509: the guard mode changes of a day for these Guard Mode entities, from the recorder. The changes stay empty while the request runs and after it failed. */
  private modes?: { date: string; key: string; connection: EventTarget; userId?: string; admin?: boolean; changes: ModeChange[] };
  private visibilityChanged = () => { if (document.visibilityState !== 'visible') this.stop(); else { this.autoPending = true; this.outageArmed = false; this.followLink(); this.autoLoad(); } };
  private leave = () => this.stop();
  private q<T extends HTMLElement>(selector: string) { return this.shadowRoot!.querySelector<T>(selector)!; }
  private get text() { return EVENTS_TEXT[this.ha?.language?.startsWith('nl') ? 'nl' : 'en']; }
  private bounded(id:string) {
    const caps=this.ha?.states[id]?.attributes.capabilities;
    return caps?.recordingPreviews?.available === true && caps.recordings?.available !== true;
  }
  private hasPreviews() {
    const chosen=this.cameraList.chosen;
    return this.cameras().some(id=>(!chosen.length||chosen.includes(id))&&this.bounded(id));
  }
  private coverage(data:{complete?:unknown;preview_entities?:unknown}, cameras:Set<string>) {
    const expected=new Set([...cameras].filter(id=>this.bounded(id)));
    if (!expected.size) return data.complete===true && data.preview_entities===undefined;
    const listed=data.preview_entities;
    return data.complete===false && Array.isArray(listed) && listed.length===expected.size &&
      listed.every(id=>typeof id==='string' && expected.delete(id));
  }
  /** HomeBase 2 marks a day with activity, which need not have a recording in its list. */
  private activityMarks() {return this.cameras().some(id=>this.bounded(id));}
  /** The cameras of the card when they can explain every mark, otherwise empty. A HomeBase 3 can have marked a day of a mixed card. So can a camera that is not on the card or is unavailable now, unless it has full recordings or no HomeBase. */
  private allPreviews() {
    const {states={},entities={}}=this.ha??{},cameras=this.cameras();
    const known=[...Object.keys(states).filter(id=>states[id].attributes.viewer_card),...Object.keys(entities).filter(id=>entities[id]?.platform==='eufy_viewer')];
    const elsewhere=(id:string)=>{const access=states[id]?.attributes.capabilities?.recordings;return access?.available===true||!!access?.reason?.startsWith('standalone_');};
    return cameras.every(id=>this.bounded(id)) && known.every(id=>!id.startsWith('camera.')||cameras.includes(id)||elsewhere(id)) ? cameras.join() : '';
  }
  /** The loaded day when it ended without an error and without recordings, of any camera or type. */
  private emptyDay() {return this.records.length ? undefined : this.ended.get(this.records);}
  private playbackId(row:StoredEvent) {
    if (!row.preview) return this.bounded(row.entity_id) ? undefined : row.id;
    const access=this.ha?.states[row.entity_id]?.attributes.capabilities?.recordingPlayback;
    return this.bounded(row.entity_id) && access?.available===true && typeof row.playback_id==='string' &&
      row.playback_id!==row.id && /^[a-f0-9]{32}$/.test(row.playback_id) ? row.playback_id : undefined;
  }
  private adjacent(step:number) {
    if (this.track) {
      const current = this.track.indexOf(this.showing!);
      return current < 0 ? -1 : this.filtered().indexOf(this.track[current+step]);
    }
    const records=this.filtered();
    for(let i=this.selected+step; i>=0 && i<records.length; i+=step) if(this.playbackId(records[i]))return i;
    return -1;
  }
  private setTracking(enabled: boolean) {
    this.tracking = enabled;
    this.clockRequest = undefined;
    this.pictureTimes = undefined;
    this.q('.clock-setting').hidden = !enabled || this.q('.track-toggle').hidden;
    if (enabled) void this.clockPreference();
    this.q('.track-toggle').setAttribute('aria-pressed',String(enabled));
    this.q('.track-hint').hidden = true;
  }
  /** Home Assistant scopes the boolean to the signed-in user, also on a shared browser. */
  private async clockPreference(value?: boolean) {
    const key = 'eufy_viewer.picture_clock';
    const input = this.q<HTMLInputElement>('.clock-sync');
    const request = this.clockRequest = Symbol();
    input.checked = value ?? false;
    input.disabled = true;
    this.q('.clock-read-error').hidden = this.q('.clock-write-error').hidden = true;
    this.trackButtons();
    let timeout: number | undefined;
    try {
      const result = await Promise.race([
        this.ha!.callWS(value === undefined ? {type:'frontend/get_user_data',key} : {type:'frontend/set_user_data',key,value}),
        new Promise<never>((_,reject)=>{ timeout=window.setTimeout(reject,3000); }),
      ]);
      if (request !== this.clockRequest) return;
      if (value === undefined) input.checked = (result as {value?:unknown})?.value === true;
    } catch {
      if (request !== this.clockRequest) return;
      this.q(value === undefined ? '.clock-read-error' : '.clock-write-error').hidden = false;
    } finally {
      clearTimeout(timeout);
    }
    this.clockRequest = undefined;
    this.pictureTimes = input.checked ? new WeakMap() : undefined;
    input.disabled = false;
    this.trackButtons();
  }

  private trackButtons() {
    for (const button of this.shadowRoot!.querySelectorAll<HTMLButtonElement>('.play-track'))
      button.disabled = this.deleting || this.selecting || !!this.clockRequest;
  }

  /** Only join visible clips. Never skip over a filtered recording or guess at a fork. */
  private tracks(records: StoredEvent[]) {
    const groups = new Map<StoredEvent, StoredEvent[]>();
    if (!this.tracking) return groups;
    const rows = new Map(records.map(row => [row.id, row]));
    if (rows.size !== records.length) return groups;
    const forward = new Map<StoredEvent, StoredEvent>(), incoming = new Map<StoredEvent, number>();
    for (const row of records) {
      const next = row.track_next_id && rows.get(row.track_next_id);
      if (!next || row.preview || next.preview || !(wall(row.start) < wall(next.start)) ||
          row.start.slice(0,10) !== next.start.slice(0,10) || !this.playbackId(row) || !this.playbackId(next)) continue;
      forward.set(row, next);
      incoming.set(next, (incoming.get(next) ?? 0) + 1);
    }
    for (const first of forward.keys()) {
      if (incoming.has(first)) continue;
      const clips = [first];
      let next = forward.get(first);
      while (next && incoming.get(next) === 1) {
        clips.push(next);
        next = forward.get(next);
      }
      if (clips.some(row => row.entity_id !== first.entity_id))
        for (const clip of clips) groups.set(clip,clips);
    }
    return groups;
  }
  private discardNext() {
    const ahead = this.ahead;
    if (!ahead) return;
    this.ahead = undefined;
    const pending = ahead.pending;
    const release = ahead.discard();
    // Pending requests use the cancellation deadline. For an available file,
    // free its storage before preparing a replacement in the same slot.
    if (!pending) this.retiring = release.finally(()=>{this.retiring=undefined;});
  }

  private currentPart() {
    return this.clock?.parts.find(p=>p.clip===this.showing);
  }

  private needsClock(clip: StoredEvent) {
    return !!this.pictureTimes && !this.pictureTimes.has(clip) && clipSeconds(clip)>=5;
  }

  /** Measure only already prepared recordings. Cache no pixels or signed URLs. */
  private async measurePicture(clip: StoredEvent, url: string, signal: AbortSignal) {
    const times = this.pictureTimes;
    if (!times || !this.needsClock(clip) || !this.track?.includes(clip)) return;
    const start = wall(clip.start)/1000 % 86400;
    const timing = await pictureClock(url,start,signal);
    if (signal.aborted || times !== this.pictureTimes || !this.track?.includes(clip)) return;
    const valid = timing && Math.abs(timing.duration-clipSeconds(clip))<=2;
    times.set(clip,valid ? timing : null);
    if (!valid) return;
    this.drawTrack();
    this.updatePosition(this.q('video'));
  }

  // Linked clips are in HomeBase order. A shorter angle can end inside an earlier clip.
  // Choose the first recording that still has footage, skipping any uncovered gap.
  private continuation() {
    const current = this.currentPart();
    if (!current) return;
    const next = coveringOrNext(this.clock!.parts,current.end);
    if (next) return { clip: next.clip, offset: trackOffset(next,current.end,false) };
  }

  /** Wait for real playback. Long clips only need the next file near their end. */
  private prepareNext(video: HTMLVideoElement) {
    if (!this.track || !this.showing || !this.ha || !this.playback.current ||
        video.hidden || video.paused || video.currentTime < .4 || video.ended ||
        video.duration - video.currentTime > 60 || this.controller?.signal.aborted ||
        document.visibilityState !== 'visible') return;
    const current = this.currentPart(), position = this.trackPosition(video);
    if (!current || position===undefined || this.dragClock || this.retiring || this.handoff) return;
    // Keep at most one prepared file. If the current picture covers everything
    // left, inspect a nearby alternative only once, without changing angles.
    const next = this.continuation()?.clip ?? (current.measured && this.clock?.parts.find(p=>
      p.clip!==current.clip && p.end>position && p.start<=position+12 &&
      this.needsClock(p.clip))?.clip);
    if (this.ahead) {
      const prepared = this.clock?.parts.find(p=>p.clip.id===this.ahead?.id);
      if (!prepared || prepared.end>position || this.ahead.pending) return;
      this.discardNext();
      return;
    }
    if (next) this.prepareAngle(next,video);
  }

  private prepareAngle(next: StoredEvent, video: HTMLVideoElement, onDemand = false) {
    if (!this.ha || !this.playbackId(next) || !this.filtered().includes(next)) return;
    this.ahead = new NextRecording(next.id, next.entity_id, recordingMode(), this.ha,
      Boolean(video.canPlayType('video/mp4; codecs="hvc1.1.6.L153.B0"')), next.start, () => {
        // Keep the deadline even if the player closes during a handoff.
        this.settleUntil = Math.max(this.settleUntil, performance.now()+RECORDING_SETTLE_MS);
      }, (url,signal)=>this.measurePicture(next,url,signal),onDemand);
  }

  // Returning to the clip turns a pending request back into a speculative one.
  // Its outcome cannot settle a later handoff, even on the same video element.
  private leaveEnd() {
    if (this.handoff && this.ahead) this.ahead.onDemand = false;
    this.handoff = undefined;
    this.nativeReplay = false;
  }

  /** A native seek updates currentTime before the queued seeking event.
   * Check it when resuming asynchronous work as well as in the event handler. */
  private acceptNativeSeek(video: HTMLVideoElement) {
    if ((!this.handoff && !this.nativeReplay) || !this.track || this.loadingPosition ||
        video.ended || !(video.currentTime<video.duration)) return false;
    // Native Play automatically rewinds the ended element before emitting play.
    if (!video.paused && video.currentTime<.5) return false;
    this.leaveEnd();
    if (!this.playback.current) this.play(this.selected,this.resumePosition(video));
    else {
      this.updatePosition(video);
      this.transport(video);
    }
    return true;
  }

  /** Keep the last frame until we know the next angle actually adds footage.
   * A late measurement can move a whole clip behind the current end. */
  private async finishTrack(video: HTMLVideoElement, signal: AbortSignal) {
    if (this.handoff || this.nativeReplay || !video.ended || signal.aborted) return;
    const handoff = this.handoff = Symbol();
    let retrying: StoredEvent | undefined;
    while (!signal.aborted && this.handoff===handoff && !video.hidden && this.track &&
           this.q<HTMLDialogElement>('dialog').open && document.visibilityState==='visible') {
      if (this.acceptNativeSeek(video)) return;
      if (this.retiring) {
        await this.retiring;
        continue;
      }
      const next = this.continuation();
      // A seek straight to the end can bypass normal preparation.
      if (!this.ahead && next && this.needsClock(next.clip))
        this.prepareAngle(next.clip,video,true);
      const ahead = this.ahead;
      const candidate = ahead && this.track.find(clip=>clip.id===ahead.id);
      if (ahead && candidate && this.needsClock(candidate)) {
        const ready = await ahead.inspected();
        if (signal.aborted || this.ahead!==ahead || this.handoff!==handoff || this.acceptNativeSeek(video)) return;
        if (ready) {
          // A completed inspection can fall back to HomeBase times. A failed
          // transfer has no picture to judge and must not poison the retry.
          if (this.needsClock(candidate)) this.pictureTimes?.set(candidate,null);
          continue;
        }
        // The shared recording budget may fit either file but not both.
        // Release the finished file before retrying in that case only.
        const reclaim = ahead.storageFull && this.playback.current && candidate===next?.clip && candidate!==retrying;
        if (!ahead.onDemand || reclaim) {
          retrying = candidate;
          this.discardNext();
          if (reclaim) {
            this.saveable(false);
            await this.playback.clear();
          }
          continue;
        }
        // take() reports the on-demand error through the regular player UI.
      }
      if (ahead && next && ahead.id!==next.clip.id) {
        this.discardNext();
        continue;
      }
      this.handoff = undefined;
      if (next) this.play(this.filtered().indexOf(next.clip),next.offset);
      else {
        this.discardNext();
        this.paintPosition(this.clock!.total);
        this.nativeReplay = true;
        this.transport(video);
      }
      return;
    }
  }

  private drawTrack() {
    const timeline = this.q('.track-line'), dialog = this.q('dialog'), clips = this.track;
    dialog.classList.toggle('track-mode', !!clips);
    const video = this.q<HTMLVideoElement>('video');
    video.controls = !clips || dialog.classList.contains('show-options');
    this.q('.track-panel').hidden = !clips;
    timeline.hidden = !clips;
    const hadFocus = timeline.contains(this.shadowRoot!.activeElement);
    timeline.replaceChildren();
    if (!clips) {
      this.leaveEnd();
      this.dragClock = undefined;
      this.clock = this.loadingPosition = this.pausedSeek = undefined;
      this.discardNext();
      this.q('.track-options').setAttribute('aria-expanded','false');
      dialog.classList.remove('show-options');
      return;
    }
    this.clock = trackParts(clips,this.pictureTimes);
    const {parts,total} = this.dragClock ?? this.clock;
    if (this.showing) this.q('.player-title').textContent=this.playerTitle(this.showing);
    this.transport(video);
    const cameras = [...new Set(clips.map(c=>c.entity_id))];
    timeline.setAttribute('aria-label',this.text.tracks);
    const range = this.q<HTMLInputElement>('.track-seek');
    range.setAttribute('aria-label',this.text.seek);
    if (range.max !== String(total)) range.max = String(total);
    this.q('.total-time').textContent = trackTime(total);
    const names = document.createElement('div'), lanes = document.createElement('div');
    names.className = 'lane-names'; lanes.className = 'lanes';
    const rows = new Map<string,HTMLElement>();
    for (const id of cameras) {
      const row = document.createElement('div'), label = document.createElement('span');
      label.textContent = label.title = this.name(id);
      row.className = 'lane'; rows.set(id,row);
      names.append(label); lanes.append(row);
    }
    for (const [index,part] of parts.entries()) {
      const {clip,start,seconds} = part;
      const segment = document.createElement('button');
      segment.type = 'button';
      segment.style.left = 100*start/total + '%';
      segment.style.width = 100*seconds/total + '%';
      const text = this.name(clip.entity_id) + ' ' + new Date(part.stamp).toISOString().slice(11,19);
      segment.textContent = text;
      segment.title = text + ' · ' + trackTime(seconds);
      segment.setAttribute('aria-label', (index+1) + '/' + clips.length + ' ' + segment.title);
      if (clip === this.showing) segment.setAttribute('aria-current','step');
      segment.onclick = () => {
        if (this.track !== clips) return;
        const video = this.q<HTMLVideoElement>('video');
        if (this.showing === clip && !this.loadingPosition && !video.hidden && this.playback.current) {
          this.leaveEnd();
          video.currentTime = 0;
          void video.play().catch(()=>{});
        } else this.chooseRecording(this.filtered().indexOf(clip));
      };
      rows.get(clip.entity_id)!.append(segment);
    }
    timeline.append(names,lanes);
    const active = timeline.querySelector<HTMLElement>('[aria-current]');
    if (hadFocus) active?.focus({preventScroll:true});
    if (active) timeline.scrollTop = active.getBoundingClientRect().top - timeline.getBoundingClientRect().top - 44;
    this.paintPosition(this.trackPosition(video) ?? this.currentPart()?.start ?? 0);
  }

  private transport(video: HTMLVideoElement) {
    if (!this.track) return;
    const finished = video.ended && this.nativeReplay;
    const waiting = !!this.handoff || (video.ended && !finished);
    const toggle = this.q<HTMLButtonElement>('.track-transport');
    toggle.disabled = !!this.loadingPosition || video.hidden || waiting;
    toggle.classList.toggle('track-replay',finished);
    toggle.dataset.icon = finished ? 'replay' : video.paused ? 'play' : 'pause';
    toggle.title = waiting ? this.text.preparing : finished ? this.text.replay : video.paused ? this.text.playTrack : this.text.pauseTrack;
    toggle.setAttribute('aria-label', toggle.title);
    const sound = this.q('.track-mute');
    sound.dataset.icon = video.muted ? 'muted' : 'volume';
    sound.title = video.muted ? this.text.sound : this.text.muteTrack;
    sound.setAttribute('aria-label',sound.title);
    const full = this.q<HTMLButtonElement>('.track-full');
    full.disabled = video.hidden;
    full.title = this.text.fullTrack;
    full.setAttribute('aria-label',full.title);
  }

  private toggleTrack(video: HTMLVideoElement) {
    if (!this.track || this.loadingPosition || this.handoff || video.hidden) return;
    if (video.ended) {
      if (this.nativeReplay) this.play(this.filtered().indexOf(this.track[0]));
      return;
    }
    if (!video.paused) video.pause();
    else void video.play().catch(()=>{});
  }

  private paintPosition(seconds: number) {
    if (!this.clock) return;
    const {origin,total} = this.dragClock ?? this.clock;
    const range = this.q<HTMLInputElement>('.track-seek');
    if (this.dragClock) seconds = range.valueAsNumber;
    else range.value = String(seconds);
    const time = new Date(origin + Math.round(seconds*1000)).toISOString().slice(11,19);
    this.q('.track-clock').textContent = time;
    this.q('.elapsed-time').textContent = trackTime(seconds);
    range.setAttribute('aria-valuetext', time + ' · ' + trackTime(seconds) + ' / ' + trackTime(total));
    this.q('.track-panel').style.setProperty('--position', 100 * seconds/total + '%');
  }

  private trackPosition(video: HTMLVideoElement) {
    const part = this.currentPart();
    if (!part) return;
    if (this.handoff) return part.end;
    if (this.loadingPosition?.instant !== undefined)
      return (this.loadingPosition.instant-this.clock!.origin)/1000;
    if (this.loadingPosition) return part.start + this.loadingPosition.time;
    if (video.hidden || !Number.isFinite(video.duration) || !video.duration) return;
    // Fragmented files can revise their duration even after a seek completes.
    // Keep the requested instant until the media actually moves.
    if (video.paused && this.pausedSeek && video.currentTime === this.pausedSeek.media)
      return part.start + this.pausedSeek.offset;
    this.pausedSeek = undefined;
    // Media seeks can land a few microseconds before an exact segment boundary.
    const elapsed = part.measured ? Math.min(part.seconds,video.currentTime) :
      part.seconds * Math.min(1,video.currentTime/video.duration);
    return Math.min(part.end,part.start + Math.round(elapsed*1000)/1000);
  }

  /** Both a format change and a late codec fallback replace the video source. */
  private resumePosition(video: HTMLVideoElement): TrackPosition {
    if (this.loadingPosition) return this.loadingPosition;
    const part = this.currentPart(), position = this.trackPosition(video);
    if (part && position !== undefined) {
      const target = trackOffset(part,position,video.paused);
      if (part.measured) target.mediaTime = video.currentTime;
      return target;
    }
    return { time: video.currentTime, paused: !video.hidden && video.paused };
  }

  private trackLoaded(video: HTMLVideoElement) {
    const target = this.loadingPosition;
    if (target?.paused && target.instant !== undefined)
      this.pausedSeek = { media: video.currentTime, offset: target.time };
    this.loadingPosition = undefined;
    this.transport(video);
  }

  private updatePosition(video: HTMLVideoElement) {
    const position = this.trackPosition(video);
    if (position !== undefined && !this.dragClock) this.paintPosition(position);
  }

  /** An explicit change of angle keeps the instant and pause state during overlap. */
  private chooseRecording(index: number) {
    const video = this.q<HTMLVideoElement>('video');
    const position = this.trackPosition(video);
    if (position !== undefined && !video.ended) {
      const record = this.filtered()[index];
      const part = this.clock?.parts.find(p=>p.clip===record);
      if (part && (covers(part,position) || this.needsClock(record))) {
        // A nominal gap can become an overlap once the incoming file is ready.
        const target = trackOffset(part,position,this.loadingPosition?.paused ?? video.paused);
        this.play(index,{...target,angle:true});
        return;
      }
    }
    this.play(index);
  }

  private endDrag() {
    if (!this.dragClock) return;
    const changed = this.clock !== this.dragClock;
    this.dragClock = undefined;
    if (changed) this.drawTrack();
  }

  /** Commit a drag once. Prefer the selected angle while it covers the target. */
  private seekTrack(value: number) {
    this.leaveEnd();
    if (!this.clock) return;
    const instant = (this.dragClock ?? this.clock).origin + value*1000;
    this.endDrag();
    const position = Math.max(0,Math.min((instant-this.clock.origin)/1000, this.clock.total - .05));
    const current = this.currentPart();
    const {parts} = this.clock;
    const part = current && covers(current,position) ? current :
      parts.find(p=>p.clip.entity_id===this.showing?.entity_id && covers(p,position)) ??
      coveringOrNext(parts,position);
    if (!part) return;
    const video = this.q<HTMLVideoElement>('video');
    const paused = this.loadingPosition?.paused ?? (!video.hidden && video.paused && !video.ended);
    const offset = trackOffset(part,position,paused);
    if (part === current && this.playback.current && !this.loadingPosition && !video.hidden && Number.isFinite(video.duration)) {
      video.currentTime = offset.fraction===undefined ? offset.time : offset.fraction * video.duration;
      if (paused) this.pausedSeek = { media: video.currentTime, offset: offset.time };
      else if (video.paused) void video.play().catch(()=>{});
      this.paintPosition(position);
    } else this.play(this.filtered().indexOf(part.clip),offset);
  }

  private cameras() {
    const states = this.ha?.states;
    if (!states) return [];
    const found: string[] = [];
    const configured = this.config.entities;
    if (configured) {
      const seen = new Set<string>();
      for (const id of configured) {
        if (seen.has(id) || !id.startsWith('camera.')) continue;
        seen.add(id);
        const state = states[id];
        if (state?.attributes.viewer_card && (state.attributes.capabilities?.recordings?.available !== false || this.bounded(id))) found.push(id);
      }
    } else {
      for (const id in states) {
        if (!id.startsWith('camera.')) continue;
        const state = states[id];
        if (state.attributes.viewer_card && (state.attributes.capabilities?.recordings?.available !== false || this.bounded(id))) found.push(id);
      }
    }
    return found.sort();
  }
  private today() { return this.dayOf(new Date()); }
  private dayOf(date: Date) { return `${String(date.getFullYear()).padStart(4,'0')}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`; }
  private name(id: string) { return this.ha?.states[id]?.attributes.friendly_name ?? id; }
  private kind(type: string) { return DETECTION_TEXT[this.ha?.language?.startsWith('nl') ? 'nl' : 'en'][type] ?? type; }
  /** The detection types of a recording. A recognized person shows the names, such as Person: Peter (#372), or Known person when Eufy gave no name (#502). */
  private kinds(record: StoredEvent) { return this.shownTypes(record).map(type => this.kindText(record, type)).join(' · '); }
  /** #502: the types that a tile and the player title name. A stranger is a person too, so the integration lists both, and Person shows next to Unknown person only for a recognized person. The type filter keeps both. */
  private shownTypes(record: StoredEvent) { const types = record.detections ?? []; return types.includes('stranger') && !record.known ? types.filter(type => type !== 'person') : types; }
  private kindText(record: StoredEvent, type: string) { return type === 'person' && record.persons?.length ? `${this.kind(type)}: ${record.persons.join(', ')}` : this.kind(type === 'person' && record.known ? 'known_person' : type); }
  /** #502: the detection types of a tile, each with its icon in its colour before its text, between the same separators as the player title. The icon stays with the first letter of its type, and each separator with the last letter before it, so a separator never starts a line, also where a narrow tile breaks a word anywhere. The text names the type, so the icon is hidden from assistive technology. */
  private kindLine(record: StoredEvent) {
    const line = document.createElement('span'), types = this.shownTypes(record); line.className = 'event-type';
    types.forEach((type, index) => {
      const parts = graphemes(this.kindText(record, type)), more = index < types.length - 1, chip = document.createElement('span'), lead = document.createElement('span');
      // A recognized person takes the style of known_person (#502).
      chip.className = 'kind'; chip.dataset.type = type; chip.dataset.style = type === 'person' && record.known ? 'known_person' : type; lead.className = 'kind-lead';
      const last = more && parts.length > 1 ? parts.pop()! : '';
      lead.textContent = parts.shift() ?? ''; chip.append(lead, parts.join(''));
      if (more) { const tail = document.createElement('span'); tail.className = 'kind-tail'; tail.textContent = `${last}\u00a0·`; chip.append(tail); }
      this.decorate(chip);
      line.append(chip); if (more) line.append(' ');
    });
    return line;
  }
  /** #502: gives a detection type its icon and colour, also again after detection_styles changed. An icon none shows no icon. */
  private decorate(chip: HTMLElement) {
    const style = this.styles.get(chip.dataset.style ?? ''), lead = chip.querySelector('.kind-lead')!;
    let icon = lead.querySelector('ha-icon');
    if (!style || style.icon === 'none') { icon?.remove(); return; }
    if (!icon) { icon = document.createElement('ha-icon'); icon.className = 'kind-icon'; icon.setAttribute('aria-hidden', 'true'); lead.prepend(icon); }
    icon.setAttribute('icon', style.icon); chip.style.setProperty('--kind-color', cssColor(style.color));
  }
  /** A recording of a ticked camera that has one of the ticked types, such as Person or Vehicle (#463). */
  /** A ticked camera that is no longer available counts as unticked, as labels() makes it, also before labels() runs (#432). */
  private filtered() {
    const available = new Set(this.cameras());
    const cameras = new Set(this.cameraList.chosen.filter(id => available.has(id)));
    const types = this.typeList.chosen.length ? new Set(this.typeList.chosen) : null;
    return this.records.filter(r => available.has(r.entity_id) && (!cameras.size || cameras.has(r.entity_id)) && (!types || r.detections?.some(type => types.has(type)) === true));
  }
  static getStubConfig() { return {}; }
  getCardSize() { return 8; }
  getGridOptions() { return { columns: 12, rows: 'auto', min_columns: 6 }; }
  constructor() {
    super(); this.attachShadow({mode:'open'});
    // Only static markup enters innerHTML; remote labels use textContent.
    this.shadowRoot!.innerHTML = `<style>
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
    // The diagnostics below ask for the ticked camera at once, so the filters come first.
    this.dataTextEls = Array.from(this.shadowRoot!.querySelectorAll<HTMLElement>('[data-text]'));
    this.cameraList = new EufyChoiceList(this.q('.camera-filter'), this.q('ha-card'), () => this.filterChanged(), () => this.typeList.show(false));
    this.typeList = new EufyChoiceList(this.q('.type-filter'), this.q('ha-card'), () => this.filterChanged(), () => this.cameraList.show(false));
    // A recording link that has not played a recording reports its camera, the only ticked one (#432).
    this.diagnostics = new EufyDiagnosticControl(this.q('dialog'), () => ({ ha: this.ha, entity: this.selected < 0 ? this.cameraList.chosen[0] : this.filtered()[this.selected]?.entity_id }));
    this.listDiagnostics = new EufyDiagnosticControl(this.q('.list-diagnostics'), () => ({ ha: this.ha, entity: this.cameraList.chosen[0] || this.cameras()[0] }));
    this.controls = new EufyRecordingControls(this.q('dialog'), () => this.ha?.language, () => {
      if (this.q<HTMLDialogElement>('dialog').open) this.play(this.selected,this.resumePosition(this.q('video')));
    });
    const video = this.q<HTMLVideoElement>('video'), stage = document.createElement('div');
    stage.className = 'stage';
    video.before(stage);
    stage.append(this.q('.player-status'), video);
    const range = this.q<HTMLInputElement>('.track-seek');
    range.oninput = () => {this.dragClock ??= this.clock; this.paintPosition(range.valueAsNumber);};
    range.onchange = () => this.seekTrack(range.valueAsNumber);
    range.onblur = range.onpointercancel = () => {
      this.endDrag();
      this.updatePosition(video);
    };
    video.addEventListener('timeupdate', () => {this.updatePosition(video); this.prepareNext(video);});
    for (const event of ['play','pause','loadeddata','ended','volumechange','emptied','seeked'])
      video.addEventListener(event,()=>this.transport(video));
    video.addEventListener('seeking',()=>this.acceptNativeSeek(video));
    video.addEventListener('play',()=>{
      if (this.handoff && !video.paused && video.currentTime<.5) {
        video.pause();
        video.currentTime=video.duration;
        return;
      }
      const restart = this.nativeReplay && video.currentTime < .5;
      this.nativeReplay = false;
      if (restart && this.track) this.play(this.filtered().indexOf(this.track[0]));
    });
    video.onclick = () => {if (!video.controls) this.toggleTrack(video);};
    this.q('.track-transport').onclick = () => this.toggleTrack(video);
    this.q('.track-mute').onclick = () => {
      if (this.playback.autoMuted) this.playback.unmute();
      else video.muted = !video.muted;
    };
    const native = video as HTMLVideoElement & {webkitEnterFullscreen?:()=>void};
    this.q('.track-full').hidden = !document.fullscreenEnabled && !native.webkitEnterFullscreen;
    this.q('.track-full').onclick = () => {
      video.controls = true;
      if (document.fullscreenEnabled) void video.requestFullscreen().catch(restoreControls);
      else native.webkitEnterFullscreen?.();
    };
    const restoreControls = () => {
      if (!document.fullscreenElement && this.track) video.controls = this.q('dialog').classList.contains('show-options');
    };
    video.addEventListener('fullscreenchange',restoreControls);
    video.addEventListener('webkitendfullscreen',restoreControls);
    this.q('.track-options').onclick = () => {
      const expanded = this.q('dialog').classList.toggle('show-options');
      video.controls = expanded;
      this.q('.track-options').setAttribute('aria-expanded',String(expanded));
    };
    const date = this.autoDate = this.today();
    this.q<HTMLInputElement>('.date').value = date;
    this.setCalendarMonth(date.slice(0, 7));
    this.q('.show').onclick = () => this.load();
    const sync = this.q<HTMLInputElement>('.clock-sync');
    sync.onchange = () => void this.clockPreference(sync.checked);
    this.q('.track-toggle').onclick = () => {
      this.setTracking(!this.tracking);
      this.load();
    };
    this.q('.date').onchange = () => this.setDate(this.q<HTMLInputElement>('.date').value);
    this.q('.day-prev').onclick = () => this.step(-1);
    this.q('.day-next').onclick = () => this.step(1);
    // #463: Today returns to the browser's today and loads it, like a date change. With auto_load the card then follows today again.
    // It turns itself off, so under keyboard focus it hands the focus to the status, which shows the load first.
    this.q('.day-today').onclick = () => { if (!this.cameras().length) return; const today = this.today(); this.autoDate = today; this.q('.status').textContent = this.text.loading; this.setDate(today); };
    this.q<HTMLDetailsElement>('details').ontoggle = () => {
      this.types();
      if (this.q<HTMLDetailsElement>('details').open) this.loadCalendar();
      else if (this.checking && this.controller?.signal === this.checking) this.controller.abort();
    };
    this.q('.month').onchange = () => this.loadCalendar();
    this.q('.year').onchange = () => {
      const year = this.q<HTMLSelectElement>('.year').value;
      this.setCalendarMonth(year + this.calendarMonth.slice(-3));
      this.loadCalendar();
    };
    this.q('.page-prev').onclick = () => { this.page--; this.run(signal=>this.renderEvents(signal)); };
    this.q('.page-next').onclick = () => { this.page++; this.run(signal=>this.renderEvents(signal)); };
    this.q('.previous').onclick = () => this.chooseRecording(this.adjacent(-1));
    this.q('.next').onclick = () => this.chooseRecording(this.adjacent(1));
    this.q('.player-bar .close').onclick = () => this.closed();
    this.q('.download').onclick = () => {
      if (!this.playback.download()) this.q('.player-status').textContent = this.text.downloadExpired;
    };
    this.q('dialog').addEventListener('cancel', e=>{e.preventDefault();this.closed();});
    // #432: Enable sound shows while the player had to start a recording muted. A tap turns the sound on. The button then hides, so its focus moves to the video.
    this.q('video').addEventListener('volumechange',()=>this.soundButton());
    // While a failed playback releases, the sound is already on and the failure follows, so a tap waits for it with the focus on the button.
    this.q('.sound').onclick=()=>{if(!this.playback.current)return;const focused=this.shadowRoot!.activeElement===this.q('.sound');this.playback.unmute();if(focused)this.q('video').focus({preventScroll:true});this.soundButton();};
    // #499: Select, Delete and the confirmation.
    this.q('.select-toggle').onclick = () => { this.selecting = true; this.chosen.clear(); this.renderSelection(true); this.q('.select-cancel').focus({ preventScroll: !this.config.inline_select }); };
    this.q('.select-cancel').onclick = () => this.endSelection(true);
    this.q('.select-all').onclick = () => { const records = this.deletable(this.filtered()); if (records.every(r => this.chosen.has(r.id))) this.chosen.clear(); else for (const r of records) this.chosen.add(r.id); this.renderSelection(true); };
    this.q('.delete-selected').onclick = () => { const records = this.filtered().filter(r => this.chosen.has(r.id)); if (records.length) this.askDelete(records, false); };
    this.q('.delete-one').onclick = () => { const record = this.showing; if (record && (this.selectedDeletion(record) || this.deletable([record]).length)) this.askDelete([record], true); };
    this.q('.confirm-cancel').onclick = () => this.q<HTMLDialogElement>('.confirm').close();
    this.q('.confirm').addEventListener('close', () => { this.pendingDelete = undefined; });
    this.q('.confirm-delete').onclick = () => { const pending = this.pendingDelete; this.q<HTMLDialogElement>('.confirm').close(); if (pending) this.deleteRecords(pending.records, pending.player); };
    this.labels(); this.q('.status').textContent=this.text.hint;
  }
  setConfig(config: EventsConfig) {
    if (config.entities && (!Array.isArray(config.entities) || config.entities.length>100 || config.entities.some(id=>!/^camera\.[a-z0-9_]+$/.test(id)))) throw new Error('Select Eufy Viewer camera entities');
    for (const key of ['auto_load', 'show_title', 'show_calendar', 'inline_select'] as const) {
      if (config[key] !== undefined && typeof config[key] !== 'boolean') throw new Error(`${key} must be true or false`);
    }
    if (config.detection !== undefined && !(Array.isArray(config.detection) ? config.detection.every(detectionValue) : detectionValue(config.detection))) throw new Error('detection must be a detection type such as person or motion, or a list of them');
    if (config.layout !== undefined && config.layout !== 'grid' && config.layout !== 'list') throw new Error('layout must be grid or list');
    if (config.mode_changes !== undefined && typeof config.mode_changes !== 'boolean') throw new Error('mode_changes must be true or false');
    if (config.mode_changes === true && config.layout !== 'list') throw new Error('mode_changes needs layout: list');
    const styles=detectionStyles(config.detection_styles);
    // A detection option with other types chooses them and shows the loaded day with them. Other edits keep the chosen types.
    const detection=chosenTypes(config.detection), changed=detection.join()!==chosenTypes(this.config.detection).join();
    const previousCameras = this.lastCameras.join();
    this.stop(); this.config={...config}; this.lastHassKey=''; this.labelLang='';
    this.q('h2').hidden = config.show_title === false;
    const calendar = this.q<HTMLDetailsElement>('details');
    calendar.hidden = config.show_calendar === false;
    if (calendar.hidden) calendar.open = false;
    // #519: move only Select. The selection count and actions stay next to the recordings.
    const toggle = this.q('.select-toggle'), bar = this.q('.select-bar');
    if (config.inline_select && bar.contains(toggle)) this.q('.filters').append(toggle);
    else if (!config.inline_select && !bar.contains(toggle)) bar.prepend(toggle);
    // #502: shown tiles take other icons and colours in place, without a request.
    this.styles=styles; for (const chip of this.shadowRoot!.querySelectorAll<HTMLElement>('.tiles .kind')) this.decorate(chip);
    // #509: the list layout arranges the same tiles as rows, also the shown ones, without a request.
    this.q('.tiles').classList.toggle('list', config.layout === 'list');
    if (changed) { this.typeList.chosen=detection; this.page=0; }
    // The guard mode rows follow mode_changes, also on a shown list. A list without them asks the recorder once. Other detection types remove them until the list renders again.
    this.placeModes();
    // An attached card that never loaded and has no automatic load armed, for example after an edit that adds auto_load, keeps Show recordings.
    if (this.isConnected && !this.autoPending && !this.loadedDate) this.retry=true;
    this.labels();
    if (this.lastCameras.join() !== previousCameras && calendar.open) this.loadCalendar();
    else if (changed && (this.records.length || calendar.open)) this.filterChanged();
  }
  set hass(value: EventsHA) {
    const sameHass = this.ha === value;
    const connectionChanged = this.sessionConnection !== value.connection;
    const sessionChanged = this.ha && (connectionChanged || this.sessionUser !== value.user?.id);
    // History is permission-filtered. Discard both cached rows and outstanding answers when the session changes, even with an identical registry.
    const newSession = this.modes && (this.modes.connection !== value.connection || this.modes.userId !== value.user?.id || this.modes.admin !== value.user?.is_admin);
    if (newSession) this.modes = undefined;
    // A track belongs to the session that requested it, including on a reused connection.
    if (sessionChanged && this.tracking) {
      this.stop();
      this.setTracking(false);
      this.records=[];this.recordsVersion++;this.loadedDate='';
      this.q('.tiles').replaceChildren();this.q('.pagination').hidden=true;
      this.endSelection(false);this.offer(true);this.lastHassKey='';
      this.q('.status').textContent=this.text.stopped;
    }
    if (connectionChanged) {
      this.stop();
      this.sessionConnection?.removeEventListener('disconnected',this.leave);
      if(this.isConnected)value.connection.addEventListener('disconnected',this.leave);
    }
    this.sessionConnection=value.connection;
    this.sessionUser=value.user?.id;
    const previous = this.lastCameras, registry = this.ha?.entities, devices = this.ha?.devices;
    this.ha=value;
    const current = this.cameras();
    this.lastCameras = current;
    const access = current.filter(id=>this.bounded(id)).map(id=>id+String(value.states[id].attributes.capabilities?.recordingPlayback?.available)).join();
    if (access !== this.lastRecordingAccess) {
      this.lastRecordingAccess = access;
      if ((this.showing && !this.playbackId(this.showing)) || this.track?.some(clip=>!this.playbackId(clip))) this.closed();
      if (this.records.length) { this.renderList(); this.offer(true); }
    }
    const currentSet = new Set(current);
    const removed = previous.some(id => !currentSet.has(id)), interrupted = removed && (this.active && !this.controller?.signal.aborted && !this.q<HTMLDialogElement>('dialog').open || this.linkPending());
    const kept = this.notice?.stopped;
    if (removed) this.stop(false);
    if (sessionChanged || previous.join() !== current.join() && (this.calendarReady || this.monthLoad)) {
      this.q<HTMLDetailsElement>('details').open = false;
      if (this.controller && (this.monthLoad === this.controller || this.checking === this.controller.signal)) this.controller.abort();
      this.resetCalendar();
    }
    // #499: a delete's outcome says Stopped only when the list was interrupted.
    if (removed && !interrupted && this.notice && kept !== undefined) this.notice.stopped = kept;
    // Cameras that all disappear, for example while the bridge restarts, clear the results. auto_load loads again when they return, once per trigger.
    if (previous.length && !current.length && this.isConnected && !this.autoPending && !this.outageArmed) { this.autoPending=true; this.outageArmed=true; }
    const hassKey = `${access}|${value.language ?? ''}|${this.today()}|${current.map(id => `${id}\0${this.name(id)}`).join('\x01')}`;
    if (sameHass || hassKey !== this.lastHassKey) {
      this.lastHassKey = hassKey;
      this.labels(current);
    }
    // Loaded tiles follow a camera that leaves or returns without a request, and an open recording closes, so a tap plays the tapped recording.
    // A camera that leaves has stopped the running work, and closing the player stops its playback. A camera that returns leaves a preview or calendar load running. A running preview loop renders the list again when it ends.
    // A recording link that still waits keeps waiting for a camera that returns, and one that played loads its skipped previews as the player closes (#432).
    if (previous.join() !== current.join() && this.records.length && !this.waiting) {
      const playing = this.q<HTMLDialogElement>('dialog').open;
      if (playing) this.closed();
      if (removed || playing || !this.previewing) { this.renderList(); if (interrupted) this.q('.status').textContent=this.stoppedText(); }
    }
    // #509: a day without recordings renders no list, and its guard mode rows still follow the cameras.
    if (previous.join() !== current.join() && !this.records.length) this.placeModes();
    // #499: the Select bar follows the user's role and the cameras' delete support.
    const deleteKey = `${value.user?.is_admin === true}|${current.filter(id => value.states[id]?.attributes.viewer_recording_delete === true).join()}`;
    if (deleteKey !== this.deleteKey) { this.deleteKey = deleteKey; this.renderSelection(true); }
    // #509: registries that arrive or change after a day loaded, such as after an early auto_load, give the guard mode rows their HomeBases and names. Placing the rows asks the recorder only for other Guard Mode entities.
    if (newSession || (this.showsModes() && this.modes && (value.entities !== registry || value.devices !== devices))) this.placeModes();
    // A link waits for its camera, for example while the bridge restarts as the app opens.
    this.followLink();
    this.autoLoad(current);
  }
  connectedCallback() {
    this.controls.connect();
    document.addEventListener('visibilitychange',this.visibilityChanged);window.addEventListener('pagehide',this.leave);this.sessionConnection?.addEventListener('disconnected',this.leave);
    // Attaching the card, for example when the view opens, arms auto_load. The observer's report fires it once the card is in view. Scrolling back into view is not a trigger of its own.
    this.autoPending=true;this.outageArmed=false;this.inView=false;
    // Out of view, the card stops its work, except an open player: the modal stays on screen while the page scrolls under it.
    this.observer=new IntersectionObserver(entries=>{this.inView=entries[entries.length-1]?.isIntersecting===true;if(this.inView)this.autoLoad();else if(!this.q<HTMLDialogElement>('dialog').open)this.stop();});this.observer.observe(this);
    // A card that is no longer rendered also closes its filter lists. A rendered card places an open list after the resize, outside the observer callback.
    // A card that becomes rendered can take a recording link (#432).
    this.rendered=new ResizeObserver(()=>{if(!this.getClientRects().length){this.closeLists();this.stop();}else requestAnimationFrame(()=>{this.cameraList.place();this.typeList.place();this.followLink();});});this.rendered.observe(this);
    // #432: a recording link opens the view, or Home Assistant navigates to it while the view is open.
    window.addEventListener('location-changed',this.addressChanged);window.addEventListener('popstate',this.addressChanged);this.followLink();
  }
  disconnectedCallback() {this.closeLists();this.autoPending=false;this.inView=false;this.controls.disconnect();this.stop();this.observer?.disconnect();this.rendered?.disconnect();document.removeEventListener('visibilitychange',this.visibilityChanged);window.removeEventListener('pagehide',this.leave);window.removeEventListener('location-changed',this.addressChanged);window.removeEventListener('popstate',this.addressChanged);this.sessionConnection?.removeEventListener('disconnected',this.leave);}
  private labels(cameras = this.cameras()) {
    this.lastCameras = cameras;
    this.setCalendarMonth(this.calendarMonth);
    const lang = this.ha?.language?.startsWith('nl') ? 'nl' : 'en';
    this.controls.update(undefined, undefined, false);
    const before = this.labelLang && this.labelLang !== lang ? this.labelLang as keyof typeof EVENTS_TEXT : undefined;
    if (lang !== this.labelLang) {
      this.labelLang = lang;
      for(const element of this.dataTextEls)element.textContent=this.text[element.dataset.text as keyof typeof this.text];
      this.q('.track-options').setAttribute('aria-label',this.text.options);
      this.q('.track-options').title = this.text.options;
      this.q('.download').title=this.text.downloadTitle;this.q('.delete-one').title=this.text.deleteTitle;
      this.q('.month').setAttribute('aria-label',this.text.month);
      this.q('.year').setAttribute('aria-label',this.text.year);
      for(const [selector,key] of [['.day-prev','dayPrev'],['.day-next','dayNext']] as const){const button=this.q(selector);button.setAttribute('aria-label',this.text[key]);button.title=this.text[key];}
    }
    this.q('h2').textContent=this.config.title||this.text.title;
    this.q('.track-toggle').hidden=this.hasAttribute('embedded') || cameras.filter(id=>!this.bounded(id)).length<2;
    if (this.q('.track-toggle').hidden) this.q('.track-hint').hidden=true;
    this.q('.clock-setting').hidden=!this.tracking || this.q('.track-toggle').hidden;
    // A camera that leaves also leaves the camera filter. With no ticked camera left, the filter shows all cameras again.
    this.cameraList.chosen=this.cameraList.chosen.filter(id=>cameras.includes(id));
    this.cameraList.update(cameras.map(id=>[id,this.name(id)] as const),this.text.all);
    this.q<HTMLButtonElement>('.show').disabled=!cameras.length;
    // Home Assistant sets the config before hass, so the card can start without cameras. Their arrival restores the hint. An outage that clears a loaded day offers Show recordings.
    if (!cameras.length) {
      if (!this.empty) { if (this.loadedDate) this.offer(true); this.stop(); this.listDiagnostics.update(false); this.empty=true; this.records=[]; this.recordsVersion++; this.q('.tiles').replaceChildren(); this.q('.pagination').hidden=true; }
      this.q('.status').textContent=lang==='nl'?'Geen camera met beschikbare opnames. Bekijk de camerakaart voor de reden.':'No camera with available recordings. See the camera card for the reason.';
    }
    else if (this.empty) { this.empty=false; this.q('.status').textContent=this.text.hint; }
    // After the status text, so an arrow that hands its focus to the status hands it the current text.
    this.dayButtons(cameras);this.offer(this.retry);
    this.types();
    // The muted status follows the language (#432).
    this.soundButton();
    // #499: the Select bar follows the cameras, their delete support and the language.
    this.renderSelection(true);
    if (before) { this.relabel(before); this.diagnostics.relabel(); this.listDiagnostics.relabel(); }
    // The weekdays of a drawn calendar follow the language, also one with the English texts of the card. A closed one too, which a reopening that stops early would show. Its days are whole dates, so they mark no day of another month.
    if (this.calendarLanguage && this.calendarLanguage !== (this.ha?.language ?? '')) { const focused = this.shadowRoot!.activeElement, day = focused?.classList.contains('day') ? focused.textContent : undefined; this.renderCalendar(); if (day) [...this.q('.days').querySelectorAll<HTMLButtonElement>('.day')].find(button => button.textContent === day)?.focus(); }
  }
  /** #502: a language change relabels the shown tiles, the statuses and the title of a shown recording in place, without a request. */
  private relabel(old: keyof typeof EVENTS_TEXT) {
    const before = EVENTS_TEXT[old], records = new Map(this.records.map(record => [record.id, record]));
    for (const tile of this.shadowRoot!.querySelectorAll<HTMLElement>('.tiles .event')) {
      const record = records.get(tile.dataset.id ?? ''); if (!record) continue;
      tile.querySelector('.event-type')?.replaceWith(this.kindLine(record));
      const label=tile.querySelector('.preview-only'); if(label) label.textContent=this.text.previewOnly;
      const preview = tile.querySelector('.preview');
      if (preview && !preview.querySelector('img') && preview.textContent === before.noThumb) preview.textContent = this.text.noThumb;
    }
    for (const button of this.shadowRoot!.querySelectorAll<HTMLElement>('.play-track')) {
      button.title = this.text.playTrack;
      button.setAttribute('aria-label', button.getAttribute('aria-label')!.replace(before.playTrack, this.text.playTrack));
    }
    if (this.track) {this.drawTrack(); this.updatePosition(this.q('video'));}
    const shown = this.filtered(), status = this.q('.status'), record = shown[this.selected], keys = Object.keys(before) as (keyof typeof before)[];
    // A status of the card's own texts, such as the hint, Stopped or a failure, takes the same text in the new language.
    for (const element of [status, this.q('.player-status'), this.q('.legend')]) { const key = keys.find(key => before[key] === element.textContent); if (key) element.textContent = this.text[key]; else if (element.textContent === RECORDING_TEXT[old].codec) element.textContent = this.controls.codecError(); }
    if (status.textContent === this.listStatus(shown, before)) status.textContent = this.listStatus(shown);
    if (record && !this.waiting && this.q<HTMLDialogElement>('dialog').open) this.q('.player-title').textContent = this.playerTitle(record);
    this.placeModes();
  }
  /** A camera or type filter change shows the loaded day with it. While a day loads, the load applies it. */
  private filterChanged() {
    this.page = 0;
    this.updateMarks();
    if (this.pendingLoad && !this.pendingLoad.signal.aborted) return;
    // The calendar may keep its request and skip renderEvents on an empty
    // day. Its empty-list message still follows the chosen cameras.
    if (!this.records.length && this.loadedDate) {
      const status = this.q('.status');
      const previous = this.listStatus([], this.text, this.notice, !this.hasPreviews());
      if (status.textContent === previous) status.textContent = this.listStatus([]);
      this.placeModes();
    }
    // Keep the month request. Its answer uses the latest filters.
    if (this.active && this.monthLoad && !this.monthLoad.signal.aborted && this.monthLoad === this.controller) {
      if (this.records.length) { this.renderList(); this.refreshAfterMonth = true; }
      return;
    }
    if (!this.records.length && this.q<HTMLDetailsElement>('details').open) {
      if (this.checking && !this.checking.aborted) {
        if (!this.typeList.chosen.length) this.controller?.abort();
      } else if (this.typeList.chosen.length || !this.marked) this.run(signal => this.checkDays(signal));
      return;
    }
    this.run(signal=>this.renderEvents(signal));
  }
  /** The type filter offers the types of the loaded day and the ticked types. */
  private types() {
    const lang = this.ha?.language?.startsWith('nl') ? 'nl' : 'en';
    // An open calendar must offer types missing on the chosen day, even before a day loads.
    const open = this.q<HTMLDetailsElement>('details').open;
    const key = `${this.recordsVersion}|${this.typeList.chosen.join()}|${lang}|${open}`;
    if (key === this.typesKey) return;
    this.typesKey = key;
    const present=new Set<string>();
    for (const r of this.records) if (r.detections) for (const type of r.detections) present.add(type);
    const chosen = new Set(this.typeList.chosen);
    this.typeList.update(DETECTIONS.filter(type=>open||present.has(type)||chosen.has(type)).map(type=>[type,this.kind(type)] as const),this.text.allTypes);
  }
  private closeLists() {this.cameraList.show(false);this.typeList.show(false);}
  /** auto_load loads the chosen day once per trigger, without a tap. A day the card filled in itself follows today. A camera that is unavailable when the view opens loads once it becomes available while the view stays open. */
  private autoLoad(cameras = this.cameras()) {
    if (!this.autoPending) return;
    if (this.config.auto_load !== true) { this.autoPending=false; return; }
    if (!this.inView || !this.isConnected || document.visibilityState!=='visible' || !cameras.length) return;
    this.autoPending=false;
    const input=this.q<HTMLInputElement>('.date'), date=this.today();
    if(input.value===this.autoDate && date!==this.autoDate){input.value=this.autoDate=date;this.syncCalendar(date);}
    this.load();
  }
  /** A focused video that hides hands its focus to the player status, for example after Enable sound and a failure (#432). A closing player closes its dialog first, which returns the focus to where it came from. */
  private clearVideo() {const v=this.q<HTMLVideoElement>('video'),focused=this.shadowRoot!.activeElement===v;v.pause();v.removeAttribute('src');v.load();v.hidden=true;this.playback.clear();this.soundButton();if(focused&&this.q<HTMLDialogElement>('dialog').open)this.q('.player-status').focus({preventScroll:true});this.controls.update(undefined,false);this.saveable(false);}
  /** #432: Enable sound, while the shown recording plays muted because the browser refused to start it with sound. The player status says so, also to a screen reader, unless it has other news. A focused button that hides hands its focus to the status, as Show recordings does. */
  private soundButton() {
    // A shown video without a current playback is a failure on its way: the playback cleared itself, and the card's clearVideo() follows once the status names the failure. Until then nothing changes, also at a hass update.
    const video=this.q<HTMLVideoElement>('video');if(!video.hidden&&!this.playback.current)return;
    const muted=!this.track&&!video.hidden&&this.playback.autoMuted,status=this.q('.player-status'),button=this.q('.sound');
    // The muted text of either language, so a language change while muted neither keeps nor doubles it.
    const shown=Object.values(EVENTS_TEXT).some(text=>text.muted===status.textContent);
    // The text changes only when it differs, so the live region does not repeat it at each hass update. It changes before a focus hand-off lands on the status.
    const text=muted&&(!status.textContent||shown)?this.text.muted:!muted&&shown?'':status.textContent;if(status.textContent!==text)status.textContent=text;
    if(!muted&&!button.hidden&&this.shadowRoot!.activeElement===button){button.hidden=true;status.focus({preventScroll:true});}
    button.hidden=!muted;
  }
  /** #387: Download works only while a prepared recording plays. */
  private saveable(on:boolean) {const focused=this.shadowRoot!.activeElement;this.q<HTMLButtonElement>('.download').disabled=!(on&&this.playback.downloadable);this.keepPlayerFocus(focused);}
  /** A player button that turned off while focused hands the focus to the player status, as the day buttons do with the list status. It stays in the dialog, and a repeated key press does nothing. */
  private keepPlayerFocus(focused:Element|null) {if(focused instanceof HTMLButtonElement&&focused.disabled)this.q('.player-status').focus({preventScroll:true});}
  /** Closing the player while a recording link waits for its recording stops that load, and drops the list of its earlier check, which the card never showed (#432). */
  private closePlayer() {if (this.track) {const video=this.q<HTMLVideoElement>('video');video.pause();video.muted=false;}this.track=undefined;this.drawTrack();const waiting=this.waiting;this.waiting=false;this.showing=undefined;this.controller?.abort();const dialog=this.q<HTMLDialogElement>('dialog');if(dialog.open)dialog.close();this.clearVideo();if(waiting){this.records=[];this.recordsVersion++;this.types();this.q('.status').textContent=this.text.stopped;this.offer(true);}}
  /** Close or Escape in the player. After a recording link, or a delete that ended while it was open, the previews it skipped load (#432, #499). */
  private closed() {const linked=this.linked&&this.filtered().length>0,owed=this.owed;this.linked=false;this.closePlayer();if(linked||owed)this.run(signal=>this.renderEvents(signal),0,owed&&!linked);}
  /** #432: a recording link still waits, or its day's previews wait for the player to close. */
  private linkPending() {return this.waiting||this.linked&&this.filtered().length>0;}
  /** Ends the current work. Without all, it keeps the previews of loaded recordings whose camera is still available. A pending recording link, or previews that wait for an open player after a delete, count as interrupted work, so the card offers Show recordings (#432, #499). */
  private stop(all=true) {const owed=this.owed&&this.q<HTMLDialogElement>('dialog').open;this.owed=false;const confirm=this.q<HTMLDialogElement>('.confirm');if(confirm.open)confirm.close();const interrupted=this.active||this.linkPending()||owed;this.linked=false;this.closePlayer();const keep=all?null:(()=>{const allowed=new Set(this.cameras());return new Set(this.records.filter(r=>allowed.has(r.entity_id)).map(r=>r.id));})();for(const [id,url] of this.urls)if(!keep||!keep.has(id)){URL.revokeObjectURL(url);this.urls.delete(id);}if(interrupted){this.halted=true;this.q('.status').textContent=this.stoppedText();this.offer(true);}}
  private run(action: (signal:AbortSignal)=>Promise<void>, wait=0, keep=false) {
    const settling=this.active;this.controller?.abort();this.clearVideo();if (this.track) this.transport(this.q('video'));if(!keep)this.dismiss();this.halted=false;
    const controller=this.controller=new AbortController();this.active=true;
    this.job=this.job.catch(()=>{}).then(async()=>{
      try{
        // Let HA observe our cancelled socket before starting another P2P operation. Every later job honours the settle, so a stop during this wait does not shorten it. A day arrow also waits for another click.
        if(settling)this.settleUntil=Math.max(this.settleUntil,performance.now()+RECORDING_SETTLE_MS);
        const delay=Math.max(wait,this.settleUntil-performance.now());
        // Any abort ends this job's wait at once. A newer action waits itself.
        if(delay>0&&!controller.signal.aborted)await new Promise(resolve=>{const timer=setTimeout(resolve,delay);controller.signal.addEventListener('abort',()=>{clearTimeout(timer);resolve(undefined);},{once:true});});
        // An early return still reaches finally, so a job cancelled while it waits does not leave active set.
        if(controller.signal.aborted || !this.isConnected || document.visibilityState!=='visible')return;
        await action(controller.signal);
      }catch(error){if(!controller.signal.aborted){const message=this.failure(error),status=this.q('.player-status');this.q('.status').textContent=message;if(status.textContent!==message)status.textContent=message;}}
      finally {
        // A foreground request may cancel the month even before its job starts.
        // Leave an honest status if that request also fails or stops.
        if (this.monthLoad === controller) {
          this.monthLoad = undefined;
          this.q('.legend').textContent = this.text.calendarPartial;
        }
        if (this.controller === controller) this.active = false;
      }
    });
  }
  /** Maps an error to its text. An expired recording link or an unknown failure asks to load the date again, so it offers Show recordings (#359). */
  private failure(error: unknown) {this.diagnostics.update();if(!this.q<HTMLDialogElement>('dialog').open)this.listDiagnostics.update();if(error instanceof RecordingCodecError && recordingMode() === "native")return this.controls.codecError();const code=error instanceof Error?error.message:'';const text=code==='recording_storage_unavailable'?this.text.storage:code==='live_busy'?this.text.live:code==='live_stopping'?this.text.stopping:code==='recording_busy'?this.text.busy:code==='recording_expired'?this.text.expired:code==='history_incomplete'?this.text.incomplete:this.text.error;if(text===this.text.expired||text===this.text.error)this.offer(true);return text;}
  private async fetch(path: string, signal:AbortSignal) {signal.throwIfAborted();const response=await this.ha!.fetchWithAuth(path,{signal});if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error);}return response;}
  private query() {return `/api/eufy_viewer/events?entities=${encodeURIComponent(this.cameras().join(','))}`;}
  /** Loads the chosen day. A wait, for a day arrow, sends the request after it. A recording link plays its recording in the open player, and loads the day again while that recording is not there yet (#432). */
  private load(wait=0, link?: RecordingLink) {
    if (!this.cameras().length) { this.dayButtons(); return; }
    // A deferred filter refresh belongs to the old list, even if this load fails.
    this.refreshAfterMonth = false;
    this.q('.track-hint').hidden=true;
    this.linked=false;this.owed=false;this.closePlayer();this.records=[];this.recordsVersion++;this.page=0;this.q('.tiles').replaceChildren();this.q('.pagination').hidden=true;this.listDiagnostics.update(false);this.endSelection(false);
    for(const url of this.urls.values())URL.revokeObjectURL(url);this.urls.clear();this.modes=undefined;
    this.loadedDate=this.q<HTMLInputElement>('.date').value;const date=this.loadedDate;
    // An arrow, or an auto_load card whose Show recordings may hide, shows the loading status at once, before a control hands its focus to it.
    if(wait||this.config.auto_load===true)this.q('.status').textContent=this.text.loading;
    this.dayButtons();this.offer(false);
    this.run(async signal=>{
      try{
        this.q('.status').textContent=this.text.loading;
        // #509: the recorder answers while the HomeBase looks up the day, so the guard mode rows mostly come with the recordings.
        this.requestModes(date);
        for(;;){
          this.records=await this.dayList(date,signal);this.recordsVersion++;this.types();
          if(!link){
            this.rememberDay();
            // The first clip of today can arrive after this list. Allow a manual reload.
            if (!this.records.length && date === this.today()) this.offer(true);
            break;
          }
          // #432: the recording plays at once. The day's previews load when the player closes, also after no recording was found.
          // After the wait, or once the camera has a later recording, no recording of the moment can still appear. Without one, the nearest recording plays.
          const settled=Date.now()>=link.until||this.linkLater(link);let index=this.linkIndex(link,settled);
          // A moment just after midnight can belong to a recording that started the day before, when the camera has none on this day that started before the moment.
          if(index<0&&link.before&&this.linkCandidate(link)<0){
            const records=this.records,[near,gap]=settled?this.linkNearest(link):[-1,Infinity];this.records=await this.dayList(link.before,signal);this.recordsVersion++;index=this.linkIndex(link,settled);
            // The day before wins only with a nearer recording. A tie goes to the later one, on this day.
            if(index<0&&settled){const [earlier,distance]=this.linkNearest(link);if(distance<gap)index=earlier;}
            if(index>=0){this.q<HTMLInputElement>('.date').value=this.loadedDate=link.before;this.syncCalendar(link.before);this.dayButtons();this.types();}else{this.records=records;this.recordsVersion++;index=near;}
          }else if(index<0&&settled)index=this.linkNearest(link)[0];
          if(index>=0||settled){this.waiting=false;this.linked=true;this.renderList();if(index>=0)this.play(index);else this.q('.player-status').textContent=this.text.notFound;return;}
          this.q('.player-status').textContent=this.text.waiting;
          await new Promise(resolve=>{const timer=setTimeout(resolve,LINK_RETRY);signal.addEventListener('abort',()=>{clearTimeout(timer);resolve(undefined);},{once:true});});
          signal.throwIfAborted();
        }
      // A failed load leaves no recordings, also after an earlier list of a recording link (#432).
      }catch(error){if(!signal.aborted){this.waiting=false;this.records=[];this.recordsVersion++;this.types();this.offer(true);}throw error;}finally{if(this.pendingLoad?.signal===signal)this.pendingLoad=undefined;}
      await this.renderEvents(signal);
    },wait);
    this.pendingLoad=this.controller;
  }
  /** Incomplete history is allowed only for explicitly identified preview cameras. */
  private async dayList(date: string, signal: AbortSignal): Promise<StoredEvent[]> {
    const list={cameras:this.allPreviews(),on:this.today()},asked=this.cameras();
    const data=await(await this.fetch(`${this.query()}&date=${date}${this.tracking && !this.q('.track-toggle').hidden ? '&tracking=1' : ''}`,signal)).json();signal.throwIfAborted();
    const allowed=new Set(this.cameras());
    if(!this.coverage(data,allowed) || !Array.isArray(data.recordings) || data.recordings.length>10000 || data.recordings.some((r:StoredEvent)=>!r||!allowed.has(r.entity_id)||this.bounded(r.entity_id)!==(r.preview===true)||!/^[a-f0-9]{32}$/.test(r.id)||typeof r.start!=='string'||typeof r.end!=='string'))throw new Error('history_incomplete');
    // #578: keep the type line (#412) without implying a motion event.
    // #502: a recording with a person whose name Eufy gave, or that the integration marks known, shows a recognized person.
    const records:StoredEvent[]=data.recordings.map((r:StoredEvent)=>{const listed=Array.isArray(r.detections)?r.detections.filter(type=>DETECTIONS.includes(type)):[],detections=listed.length?listed:['unclassified'],person=detections.includes('person'),persons=person&&Array.isArray(r.persons)?r.persons.filter(name=>typeof name==='string'&&PERSON_NAME.test(name)):[];return {...r,detections,persons,known:person&&(r.known===true||persons.length>0)};});
    this.dayLists.set(records,asked);if(data.previews_ended===true)this.ended.set(records,list);
    return records;
  }
  /** #432: an address of the view with `eufy_play`, a camera's serial or entity, and `eufy_at`, a moment with Z or an offset, opens the recording of that moment, for example from a phone alert.
   * The first rendered card that shows the camera takes the link and removes it from the address, so a reload or a second card does not open it again. The card inside the camera card leaves it.
   * A link without a valid moment, or without `eufy_at`, changes nothing else, and the status names the problem. */
  private followLink = () => {
    if (!location.search.includes('eufy_play') || !this.isConnected || !this.getClientRects().length || !this.ha || this.hasAttribute('embedded') || document.visibilityState !== 'visible') return;
    const url = new URL(location.href), camera = url.searchParams.get('eufy_play'), at = url.searchParams.get('eufy_at');
    const entity = camera ? this.cameras().find(id => id === camera || this.ha!.states[id].attributes.serial === camera) : undefined;
    if (!entity) return;
    url.searchParams.delete('eufy_play'); url.searchParams.delete('eufy_at');
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
    const moment = linkMoment(at ?? '');
    if (Number.isFinite(moment)) this.openLink(entity, moment); else this.q('.status').textContent = this.text.linkTime;
  };
  /** Home Assistant announces a new address before it shows the new view, while the cards of the view it leaves are still rendered. The link waits a frame, by which time those cards are gone. */
  private addressChanged = () => { requestAnimationFrame(this.followLink); };
  /** Opens the player for the recording of a link, and shows its day with only its camera ticked and all types. A recording that is not there yet is looked for again until LINK_WAIT after its moment, or after now for a moment still to come. */
  private openLink(entity: string, moment: number) {
    // A notification opens a single camera and must work without the extra history query.
    this.setTracking(false);
    // No earlier recording stays selected, so the playback mode select replays nothing while the link waits.
    this.closeLists();this.autoPending=false;this.selected=-1;this.cameraList.chosen=[entity];this.typeList.chosen=[];this.labels();
    const local=wallClock(moment,this.ha?.config?.time_zone), day=local.slice(0,10), [year,month,date]=day.split('-').map(Number), before=new Date(2000,0,1,12);before.setFullYear(year,month-1,date-1);
    this.q<HTMLInputElement>('.date').value=day;this.syncCalendar(day);
    this.load(0,{entity,wall:wall(local),until:Math.min(moment,Date.now())+LINK_WAIT,before:wall(local)-wall(`${day}T00:00:00`)<LINK_WAIT?this.dayOf(before):undefined});
    // After the load, which closes an open player first. The player names the camera and the moment until the recording plays.
    this.diagnostics.update(false);
    const dialog=this.q<HTMLDialogElement>('dialog');if(!dialog.open)dialog.showModal();
    this.q('.player-title').textContent=`${this.name(entity)} · ${local.replace('T',' ')}`;
    this.q('.player-status').textContent=this.text.loading;
    this.q<HTMLButtonElement>('.previous').disabled=this.q<HTMLButtonElement>('.next').disabled=true;
    this.q('.delete-one').hidden=true;
    this.waiting=true;this.renderSelection();
  }
  /** #432: the newest shown recording of the link's camera that started at most LINK_EARLY after its moment, or -1. */
  private linkCandidate(link: RecordingLink) {
    const records=this.filtered();let found=-1;
    records.forEach((record,index)=>{const start=wall(record.start);if(record.entity_id===link.entity&&start<=link.wall+LINK_EARLY&&(found<0||start>wall(records[found].start)))found=index;});
    return found;
  }
  /** #432: the index among the shown recordings of the link's recording, or -1. While the camera may still record the moment, the candidate must last until it, because one that ended before it is the recording before. Once settled, LINK_LATE applies, as for the detection types. */
  private linkIndex(link: RecordingLink, settled: boolean) {
    const found=this.linkCandidate(link);if(found<0)return -1;
    const record=this.filtered()[found];
    return link.wall<=Math.max(wall(record.start),wall(record.end))+(settled?LINK_LATE:LINK_EARLY)?found:-1;
  }
  /** #432: the camera has a shown recording that started more than LINK_EARLY after the link's moment. A camera records one clip at a time, so a recording of the moment would be on the HomeBase as well. */
  private linkLater(link: RecordingLink) {return this.filtered().some(record=>record.entity_id===link.entity&&wall(record.start)>link.wall+LINK_EARLY);}
  /** #432: the shown recording of the link's camera nearest to its moment, at most LINK_NEAR away, with that distance, or -1. A tie goes to the later recording. */
  private linkNearest(link: RecordingLink): [number, number] {
    const records=this.filtered();let found=-1,gap=Infinity;
    records.forEach((record,index)=>{if(record.entity_id!==link.entity)return;const start=wall(record.start),distance=Math.max(start-link.wall,link.wall-Math.max(start,wall(record.end)),0);if(distance<=LINK_NEAR&&(distance<gap||distance===gap&&start>wall(records[found].start))){found=index;gap=distance;}});
    return [found,gap];
  }
  /** #358: steps one local calendar day from the chosen day, never past the browser's today. Noon keeps the step clear of a daylight saving change, and setFullYear keeps years below 100. */
  private step(delta: number) {
    if(!this.cameras().length)return;
    const [year,month,day]=(this.q<HTMLInputElement>('.date').value||this.today()).split('-').map(Number), date=new Date(2000,0,1,12);date.setFullYear(year,month-1,day+delta);
    const next=this.dayOf(date);
    if(date.getFullYear()<1||(delta>0&&this.later(next,this.today())))return;
    this.setDate(next,DAY_STEP_WAIT);
  }
  /** A day from the date input or an arrow: the month and an open calendar follow it, then the day loads. A tap in the calendar marks its day itself. */
  private setDate(value: string, wait=0) {this.q<HTMLInputElement>('.date').value=value;this.syncCalendar(value);this.load(wait);}
  private get calendarMonth() { return this.q<HTMLSelectElement>('.month').value; }
  /** Native lists also work in web views that render a month input as plain text.
   * Keep the selected year and recent years in reach without thousands of options.
   * Selecting an older year extends the list, as does entering a day directly. */
  private setCalendarMonth(value: string) {
    const year = Number(value.slice(0, 4)), current = new Date().getFullYear();
    const language = this.ha?.language || 'en';
    const key = `${year}|${current}|${language}`;
    const monthSelect = this.q<HTMLSelectElement>('.month');
    if (this.calendarOptionsKey === key) {
      if (monthSelect.value !== value) monthSelect.value = value;
      return;
    }
    const years = new Set([year, current]);
    for (const base of [year, current]) {
      for (let y = Math.max(1, base - 10); y <= Math.min(current, base + 10); y++) years.add(y);
    }
    const yearSelect = this.q<HTMLSelectElement>('.year');
    yearSelect.replaceChildren(...[...years].sort((a, b) => b - a).map(y => new Option(String(y), String(y).padStart(4, '0'))));
    yearSelect.value = value.slice(0, 4);
    const names = new Intl.DateTimeFormat(language, { month: 'long', calendar: 'gregory' });
    monthSelect.replaceChildren(...Array.from({ length: 12 }, (_, i) =>
      new Option(names.format(new Date(2000, i, 1, 12)), yearSelect.value + '-' + String(i + 1).padStart(2, '0'))));
    monthSelect.value = value;
    this.calendarOptionsKey = key;
  }
  /** Date changes, arrows and recording links keep both lists in sync. */
  private syncCalendar(value: string) {
    const details = this.q<HTMLDetailsElement>('details');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) { details.open = false; return; }
    const month = value.slice(0, 7);
    if (this.calendarMonth !== month) {
      this.setCalendarMonth(month);
      details.open = false;
    } else if (details.open) {
      if (this.marked === month) this.renderCalendar();
      else details.open = false;
    }
  }
  /** Whether day a comes after day b. A year can have more than four digits. */
  private later(a: string, b: string) {return a.length!==b.length?a.length>b.length:a>b;}
  /** #358: the day arrows need a camera. The next day stops at the browser's today, the previous day at the year 1. Today is off on that day (#463). */
  private dayButtons(cameras = this.cameras()) {
    const none=!cameras.length, date=this.q<HTMLInputElement>('.date').value, prev=this.q<HTMLButtonElement>('.day-prev'), next=this.q<HTMLButtonElement>('.day-next'), today=this.q<HTMLButtonElement>('.day-today'), focused=this.shadowRoot!.activeElement;
    const todayDate=this.today();
    prev.disabled=none||date==='0001-01-01';next.disabled=none||!date||!this.later(todayDate,date);today.disabled=none||date===todayDate;
    if([prev,next,today].some(button=>button.disabled&&focused===button))this.keepFocus();
  }
  /** Show recordings that hides itself, or a day arrow that disables itself, under keyboard focus hands the focus to the status, which has no key actions and announces the result. */
  private keepFocus() {this.q('.status').focus({preventScroll:true});}
  /** #359: with auto_load, Show recordings is hidden during a load and returns when the user may want to retry. */
  private offer(retry: boolean) {
    this.retry=retry;const show=this.q<HTMLButtonElement>('.show'), hide=this.config.auto_load===true&&!retry;
    if(hide&&this.shadowRoot!.activeElement===show)this.keepFocus();
    show.hidden=hide;
  }
  private resetCalendar() {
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
  private loadCalendar() {
    // A long-running dashboard can cross New Year between HA updates.
    this.setCalendarMonth(this.calendarMonth);
    this.resetCalendar();
    if (this.config.show_calendar === false || !this.cameras().length) return;
    // The calendar cancels a day list that has not arrived, previews still loading, or the previews after a running delete. Show recordings continues them.
    if(this.pendingLoad&&!this.pendingLoad.signal.aborted){this.q('.status').textContent=this.text.stopped;this.offer(true);}else if(this.previewing||this.deleting)this.offer(true);
    this.renderCalendar();
    this.q('.legend').textContent = this.text.loading;
    this.run(signal => this.checkDays(signal));
    this.monthLoad = this.controller;
  }
  /** #532: a firmware month only says which days have recordings. While filtering,
   * check those days newest first, in the same queue as the list and playback.
   * Keep confirmed matches visible if a day fails or another action takes over. */
  private async checkDays(signal: AbortSignal) {
    const calendar = this.q<HTMLDetailsElement>('details');
    if (signal.aborted || !calendar.open || !this.cameras().length) return;
    // A day tap can interrupt the first month lookup. Resume it after the day
    // and its previews, using the filters as they stand when the answer arrives.
    if (!this.marked) {
      const month = this.calendarMonth;
      this.monthLoad = this.controller;
      this.q('.legend').textContent = this.text.loading;
      try {
        const data = await (await this.fetch(`${this.query()}&month=${month}`, signal)).json();
        signal.throwIfAborted();
        if (!Array.isArray(data.days) || data.days.length > 31 || data.days.some((day: unknown) =>
          typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day))) throw new Error();
        this.days = new Set(data.days.filter((day: string) => day.slice(0,7) === month));
        this.calendarReady = true;
      } catch {
        if (signal.aborted) return;
        this.q('.legend').textContent = this.text.calendarError;
      }
      this.monthLoad = undefined;
      this.marked = month;
      // Only a day confirmed during this lookup can supplement its result.
      if (this.calendarReady && this.freshDayVersion === this.recordsVersion) this.rememberDay();
      else {
        // The shown empty day keeps its hollow dot, unless its list loaded on
        // that day itself, which can have new activity since.
        const empty = this.emptyDay();
        if (empty && this.loadedDate < empty.on) this.unlisted.set(this.loadedDate, empty);
      }
      this.updateMarks();
      if (this.refreshAfterMonth) {
        this.refreshAfterMonth = false;
        await this.renderPreviews(signal);
      }
    }
    const open = () => calendar.open && this.calendarReady && this.typeList.chosen.length > 0;
    if (signal.aborted || !open()) return;
    this.checking = signal;
    this.updateMarks();
    try {
      const cameras = new Set(this.cameras());
      for (const day of [...this.days].sort().reverse()) {
        if (!open() || signal.aborted) break;
        if (this.dayTypes.has(day)) continue;
        const data = await (await this.fetch(`${this.query()}&date=${day}&summary=types`, signal)).json();
        signal.throwIfAborted();
        if (!this.coverage(data,cameras) || !data.types || typeof data.types !== 'object' || Array.isArray(data.types)) throw new Error();
        const types = new Map<string, Set<string>>();
        for (const [camera, values] of Object.entries(data.types)) {
          if (!cameras.has(camera) || !Array.isArray(values) || values.some(type => !DETECTIONS.includes(type))) throw new Error();
          types.set(camera, new Set(values));
        }
        this.dayTypes.set(day, types);
        this.updateMarks();
      }
    } catch {
      // A busy bridge or incomplete day stops the scan. Never treat it as an empty day.
    } finally {
      this.checking = undefined;
      this.updateMarks();
    }
  }
  /** Change only the dots and their accessible labels, keeping keyboard focus on the day. */
  private updateMarks() {
    const chosen = this.typeList.chosen, cameras = this.cameraList.chosen;
    const activity = !chosen.length && this.activityMarks(), covered = activity ? this.allPreviews() : '', today = this.today();
    let hollow = false;
    for (const button of this.q('.days').querySelectorAll<HTMLButtonElement>('.day')) {
      const day = button.dataset.day!;
      const marked = this.days.has(day) && (!chosen.length || [...(this.dayTypes.get(day) ?? [])].some(
        ([camera, types]) => (!cameras.length || cameras.includes(camera)) && chosen.some(type => types.has(type))));
      button.classList.toggle('marked', marked);
      const empty = this.unlisted.get(day);
      const unlisted = marked && !!covered && empty?.cameras === covered && (day < empty.on || day === today);
      hollow ||= unlisted;
      button.classList.toggle('unlisted', unlisted);
      const label = unlisted ? this.text.calendarUnlisted.slice(2) : activity ? this.text.calendarActivity.slice(2) : this.text.results;
      button.setAttribute('aria-label', day + (marked ? ` · ${label}` : ''));
    }
    if (!this.calendarReady) return;
    this.q('.legend').textContent = activity ? this.text.calendarActivity + (hollow ? ' ' + this.text.calendarUnlisted : '')
      : !chosen.length ? this.text.calendarHint
      : this.dayTypes.size === this.days.size ? this.text.calendarMatch + (this.hasPreviews() ? " " + this.text.bounded : "")
      : this.checking && !this.checking.aborted ? this.text.calendarChecking : this.text.calendarPartial;
  }
  /** A day just loaded or edited in the timeline supersedes its calendar summary. */
  private rememberDay() {
    if (!this.calendarReady) {
      if (!this.marked && this.q<HTMLDetailsElement>('details').open) this.freshDayVersion = this.recordsVersion;
      return;
    }
    if (this.loadedDate.slice(0,7) !== this.marked) return;
    // A first recording may have arrived after the month was read. An empty
    // camera selection cannot disprove a HomeBase-wide mark for All types.
    if (this.records.length) this.days.add(this.loadedDate);
    if (!this.days.has(this.loadedDate)) return;
    // An empty list that did not end normally says nothing new.
    const empty = this.emptyDay();
    if (empty) this.unlisted.set(this.loadedDate, empty); else if (this.records.length) this.unlisted.delete(this.loadedDate);
    const types = new Map<string, Set<string>>();
    for (const record of this.records) {
      const values = types.get(record.entity_id) ?? new Set<string>();
      for (const type of record.detections ?? []) values.add(type);
      types.set(record.entity_id, values);
    }
    this.dayTypes.set(this.loadedDate, types);
    this.updateMarks();
  }
  private renderCalendar() {
    const month = this.calendarMonth;
    this.calendarLanguage = this.ha?.language ?? '';
    const start=new Date(`${month}-01T12:00:00`), root=this.q('.days');root.replaceChildren();if(!Number.isFinite(start.valueOf()))return;
    for(let i=0;i<7;i++){const label=document.createElement('span');label.className='weekday';label.textContent=new Date(2026,8,7+i).toLocaleDateString(this.ha?.language,{weekday:'narrow'});root.append(label);}
    for(let i=0;i<(start.getDay()+6)%7;i++)root.append(document.createElement('span'));
    start.setMonth(start.getMonth() + 1, 0);
    const count = start.getDate();
    for(let n=1;n<=count;n++){const day=`${month}-${String(n).padStart(2,'0')}`,button=document.createElement('button');button.dataset.day=day;button.className='day'+(this.q<HTMLInputElement>('.date').value===day?' chosen':'');button.textContent=String(n);button.onclick=()=>{this.q<HTMLInputElement>('.date').value=day;this.renderCalendar();this.load();};root.append(button);}
    this.updateMarks();
  }
  /** The status of the shown list: its count and day, or why it is empty. */
  /** The list's status: its count, after the outcome of a delete of this day (#499). */
  private listStatus(records: StoredEvent[], text = this.text, shown = this.notice, bounded = this.hasPreviews()) {
    const notice = shown?.date === this.loadedDate ? shown : undefined;
    if (!notice) return this.countText(records, text, bounded);
    return `${text[notice.key].replace('{n}', String(notice.n)).replace(/\.$/, '')} · ${notice.stopped ? text.stopped : this.countText(records, text, bounded)}`;
  }
  /** #499: Stopped, after the outcome of a delete that the status names. */
  private stoppedText() {
    const notice = this.notice?.date === this.loadedDate ? this.notice : undefined;
    if (!notice) return this.text.stopped;
    notice.stopped = true; return this.listStatus(this.filtered());
  }
  /** #499: the next action ends a delete's outcome. A status that still names it reads as it would without it. */
  private dismiss() {
    const notice = this.notice; this.notice = undefined;
    if (!notice) return;
    const status = this.q('.status'), records = this.filtered();
    if (status.textContent === this.listStatus(records, this.text, notice)) status.textContent = notice.stopped ? this.text.stopped : this.countText(records);
  }
  private countText(records: StoredEvent[], text = this.text, bounded = this.hasPreviews()) {
    if (!records.length && bounded) return text.noMatch+" "+text.bounded;
    const count=records.length?`${records.length} ${text.results} · ${this.loadedDate} · ${text.time}`:this.typeList.chosen.length&&this.records.length?this.typeList.chosen.length>1?text.noneTypes:text.noneType:text.none;
    return bounded ? count+" "+text.bounded : count;
  }
  /** Group before paging. The first occurrence anchors a track in the existing sort order. */
  private trackRows(rows: StoredEvent[], groups = this.tracks(rows)) {
    if (!groups.size) return rows;
    const seen = new Set<StoredEvent[]>();
    return rows.filter(row => {
      const clips = groups.get(row);
      if (!clips) return true;
      if (seen.has(clips)) return false;
      seen.add(clips);
      return true;
    });
  }

  private trackTile(record: StoredEvent, clips: StoredEvent[], pending: {record:StoredEvent;preview:HTMLElement}[]) {
    const group = document.createElement('div'), play = document.createElement('button');
    group.className = 'track-tile'; group.dataset.id = record.id;
    play.type = 'button'; play.className = 'play-track';
    const cover = document.createElement('span'), info = document.createElement('span');
    cover.className = 'track-cover'; info.className = 'track-info';
    const cameras = [...new Set(clips.map(c => c.entity_id))];
    // Two different viewpoints, never more than two previews per tile.
    for (const id of cameras.slice(0,2)) {
      const row = clips.find(c => c.entity_id === id && c.thumbnail);
      if (!row) continue;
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
    time.textContent = clips[0].start.slice(11,19);
    cover.append(duration);
    if (clips.some(c => c.detections?.includes('ring'))) cover.append(ringBadge());
    info.append(title, time);
    play.append(cover, info);
    play.title = this.text.playTrack;
    play.setAttribute('aria-label', this.text.playTrack + ' · ' + title.textContent + ' · ' + time.textContent + ' · ' + duration.textContent);
    play.onclick = () => {
      const visible = this.filtered(), allowed = new Set(visible);
      if (this.clockRequest || this.selecting || this.deleting || !clips.every(row => allowed.has(row) && this.playbackId(row))) return;
      this.track = clips;
      this.play(visible.indexOf(clips[0]));
    };
    const expand = document.createElement('button'), list = document.createElement('div');
    expand.type = 'button'; expand.className = 'track-expand';
    expand.dataset.count = String(clips.length);
    expand.textContent = clips.length + ' ' + this.text.clips;
    expand.setAttribute('aria-expanded', 'false');
    list.className = 'track-clips'; list.hidden = true;
    expand.onclick = () => {
      list.hidden = !list.hidden;
      expand.setAttribute('aria-expanded', String(!list.hidden));
    };
    for (const clip of clips) {
      const button = document.createElement('button'), name = document.createElement('strong');
      button.type = 'button'; button.className = 'event'; button.dataset.id = clip.id;
      name.textContent = this.name(clip.entity_id);
      button.append(name, clip.start.slice(11,19) + ' · ' + trackTime(clipSeconds(clip)));
      if (clip.detections?.length) button.append(this.kindLine(clip));
      button.onclick = () => {
        if (this.selecting) this.choose(clip);
        else this.play(this.filtered().indexOf(clip));
      };
      list.append(button);
    }
    group.append(play, expand, list);
    return group;
  }

  private renderThumbnail(record: StoredEvent, preview: HTMLElement, pending: {record:StoredEvent;preview:HTMLElement}[]) {
    const url = this.urls.get(record.id);
    if (!url) {
      if (record.thumbnail) pending.push({record, preview});
      return;
    }
    this.urls.delete(record.id);
    this.urls.set(record.id, url);
    const image = document.createElement('img');
    image.alt = ''; image.src = url; preview.replaceChildren(image);
  }

  /** Renders the current page from the loaded recordings without a request, with the cached previews. It returns the previews still to fetch. */
  private renderList() {
    const all=this.filtered(), tracks=this.tracks(all), records=this.trackRows(all, tracks);
    const root=this.q('.tiles');root.replaceChildren();this.renderedCameras=this.cameras().join();this.page=Math.max(0,Math.min(this.page,Math.ceil(records.length/12)-1));
    this.q('.status').textContent=this.deleting?this.text.deleting:this.listStatus(all);
    this.q('.pagination').hidden=records.length<=12;this.q('.page-info').textContent=`${this.page+1} / ${Math.max(1,Math.ceil(records.length/12))}`;
    this.q<HTMLButtonElement>('.page-prev').disabled=this.page===0;this.q<HTMLButtonElement>('.page-next').disabled=(this.page+1)*12>=records.length;
    this.q('.track-hint').hidden=!this.tracking || this.q('.track-toggle').hidden || tracks.size>0 || !records.length;
    const pending:{record:StoredEvent;preview:HTMLElement}[]=[];
    for(const record of records.slice(this.page*12,(this.page+1)*12)){
      const clips = tracks.get(record);
      if (clips) {root.append(this.trackTile(record, clips, pending)); continue;}
      const button=document.createElement('button');button.className='event';button.dataset.id=record.id;const preview=document.createElement('span');preview.className='preview';if(!record.thumbnail)preview.textContent=this.text.noThumb;
      const meta=document.createElement('span');meta.className='meta';const name=document.createElement('span');name.className='camera-name';name.textContent=this.name(record.entity_id);const time=document.createElement('span');time.className='event-time';const playable=!!this.playbackId(record);time.textContent=(playable?'▶ ':'')+`${record.start.slice(11)} – ${record.end.slice(11)}`;meta.append(name,time);if(!playable){button.dataset.preview='only';const label=document.createElement('span');label.className='preview-only';label.textContent=this.text.previewOnly;meta.append(label);}if(record.detections?.length)meta.append(this.kindLine(record));button.append(preview,meta);if(record.detections?.includes('ring')){button.classList.add('rung');button.append(ringBadge());}button.onclick=()=>{if(this.selecting){this.choose(record);return;}this.play(this.filtered().indexOf(record));};
      if (this.selectedDeletion(record)) {
        const group=document.createElement('div'), remove=document.createElement('button');
        group.className='single-event'; group.dataset.id=record.id;
        remove.type='button'; remove.className='danger single-delete'; remove.textContent=this.text.delete;
        remove.onclick=()=>this.askDelete([record],false);
        group.append(button,remove); root.append(group);
      } else root.append(button);
      this.renderThumbnail(record, preview, pending);
    }
    this.placeModes(records);
    this.renderSelection(true);
    return pending;
  }
  /** Renders the current page and loads its previews. */
  private async renderEvents(signal:AbortSignal) {
    await this.renderPreviews(signal);
    await this.checkDays(signal);
  }
  private async renderPreviews(signal: AbortSignal) {
    this.previewing=true;this.owed=false;
    try{for(const {record,preview} of this.renderList()){
      signal.throwIfAborted();
      try{let url=this.urls.get(record.id);if(!url){const response=await this.fetch(`/api/eufy_viewer/recordings/${record.entity_id}/${record.id}/thumbnail`,signal);if(!response.headers.get('content-type')?.startsWith('image/jpeg')){preview.textContent=this.text.noThumb;continue;}const blob=await response.blob();signal.throwIfAborted();if(!blob.size||blob.size>2*1024*1024){preview.textContent=this.text.noThumb;continue;}url=URL.createObjectURL(blob);this.urls.set(record.id,url);while(this.urls.size>24){const first=this.urls.keys().next().value!;URL.revokeObjectURL(this.urls.get(first)!);this.urls.delete(first);}}
        const image=document.createElement('img');image.alt='';image.src=url;preview.replaceChildren(image);
      }catch(error){if(signal.aborted)throw error;if(error instanceof Error&&error.message==='recording_expired')this.offer(true);preview.textContent=this.text.noThumb;}
    }}finally{
      this.previewing=false;
      // Cameras that changed while the previews loaded: the tiles follow without a request. A stop keeps its status, a newer job sets its own.
      if(this.records.length&&this.renderedCameras!==this.cameras().join()){const status=this.q('.status').textContent;this.renderList();if(signal.aborted&&this.controller?.signal.aborted&&status===this.text.stopped)this.q('.status').textContent=status;}
    }
  }
  /** #509: the Guard Mode entities of the HomeBases of these cameras, where the device of each camera names its HomeBase as the device it connects through. Eufy Viewer does not link a camera to its HomeBase today, so a camera without that link makes every Guard Mode entity of Eufy Viewer count. */
  private modeEntities(cameras: string[]) {
    const entities = this.ha?.entities, devices = this.ha?.devices;
    if (!entities || typeof entities !== 'object') return [];
    const all = new Map<string, string>(), byDevice = new Map<string, string>();
    for (const [id, entry] of Object.entries(entities)) {
      if (!entry || entry.platform !== 'eufy_viewer' || entry.translation_key !== 'guard_mode' || !/^select\.[a-z0-9_]+$/.test(id)) continue;
      all.set(id, id); if (entry.device_id) byDevice.set(entry.device_id, id);
    }
    const found = new Set<string>();
    for (const camera of cameras) {
      const device = entities[camera]?.device_id, via = device ? devices?.[device]?.via_device_id : undefined, mode = via ? byDevice.get(via) : undefined;
      if (!mode) return [...all.keys()].sort();
      found.add(mode);
    }
    return [...found].sort();
  }
  /** #509: the list layout shows the guard mode changes unless mode_changes is false. The grid has no rows for them. */
  private showsModes() { return this.config.layout === 'list' && this.config.mode_changes !== false; }
  /** #509: asks Home Assistant's recorder once for the guard mode history of a day, for the HomeBases of the card's cameras. A failure, such as without the recorder, leaves the day without guard mode rows. */
  private requestModes(date: string) {
    const ha = this.ha, day = wall(`${date}T00:00:00`);
    if (!this.showsModes() || !ha || !Number.isFinite(day)) return;
    const entities = this.modeEntities(this.cameras()), key = entities.join();
    if (this.modes?.date === date && this.modes.key === key) return;
    const modes = this.modes = { date, key, connection: ha.connection, userId: ha.user?.id, admin: ha.user?.is_admin, changes: [] as ModeChange[] };
    if (!entities.length) return;
    Promise.resolve().then(() => ha.callWS({ type: 'history/history_during_period', start_time: new Date(day - DAY_BEFORE).toISOString(), end_time: new Date(day + DAY_AFTER).toISOString(), entity_ids: entities, minimal_response: true, no_attributes: true, significant_changes_only: false, include_start_time_state: true }))
      .then(result => { if (this.modes !== modes) return; modes.changes = modeHistory(result, entities, date, ha.config?.time_zone); if (modes.changes.length) this.placeModes(); }, () => {});
  }
  /** #509: the guard mode changes of the shown day as rows between the recordings of the page, in the order of the list. A row goes with the recording after it, and the changes after the last recording in the list follow it on the last page, so each page keeps its 12 recordings. The rows show the HomeBases of the ticked cameras. A loaded day without recordings shows its changes alone, for the cameras it was loaded for. A filter without matches shows none. */
  private placeModes(records = this.trackRows(this.filtered())) {
    const root = this.q('.tiles');
    for (const row of root.querySelectorAll(':scope > .mode-change')) row.remove();
    const available = this.cameras(), ticked = this.cameraList.chosen.filter(id => available.includes(id)), empty = !this.records.length, asked = this.waiting ? undefined : this.dayLists.get(this.records);
    const cameras = (ticked.length ? ticked : available).filter(id => !empty || asked?.includes(id));
    if (!this.showsModes() || !this.loadedDate || !records.length && !empty || !cameras.length) return;
    if (this.modes?.date !== this.loadedDate || this.modes.key !== this.modeEntities(this.cameras()).join()) { this.requestModes(this.loadedDate); return; }
    const shown = new Set(this.modeEntities(cameras));
    const start = (record: StoredEvent) => record.start.slice(0, 19), newest = empty || start(records[0]) >= start(records[records.length - 1]);
    const changes = this.modes.changes.filter(change => shown.has(change.entity));
    const first = this.page * 12, end = Math.min(records.length, first + 12);
    // Rows join only the rendered page of these recordings. A list that is not rendered yet, such as while a recording link waits, gets them at its render.
    const tiles = Array.from(root.querySelectorAll<HTMLElement>(':scope > .event, :scope > .single-event, :scope > .track-tile'));
    if (tiles.length !== end - first || tiles.some((tile, index) => tile.dataset.id !== records[first + index].id)) return;
    for (const change of newest ? changes.reverse() : changes) {
      const found = records.findIndex(record => newest ? start(record) < change.wall : start(record) > change.wall), slot = found < 0 ? records.length : found;
      if (slot < first || slot > end || slot === end && end < records.length) continue;
      root.insertBefore(this.modeRow(change), slot < end ? tiles[slot - first] : null);
    }
  }
  /** #509: a guard mode row: the shield where a recording has its preview, the HomeBase with its new mode, Guard mode below it and the time at the end. It is no button, so it plays nothing and takes no focus. */
  private modeRow(change: ModeChange) {
    const row = document.createElement('div'), meta = document.createElement('span'), name = document.createElement('span'), label = document.createElement('span'), time = document.createElement('span');
    row.className = 'mode-change'; row.dataset.entity = change.entity; meta.className = 'mode-meta'; name.className = 'mode-name'; label.className = 'mode-label'; time.className = 'mode-time';
    const ha = this.ha, device = ha?.devices?.[ha.entities?.[change.entity]?.device_id ?? ''];
    const homebase = device?.name_by_user || device?.name || ha?.states[change.entity]?.attributes.friendly_name || change.entity;
    name.textContent = `${homebase} · ${ha?.language?.startsWith('nl') ? MODE_TEXT_NL[change.state] ?? change.state : change.state}`;
    label.textContent = this.text.guardMode; time.textContent = change.wall.slice(11);
    meta.append(name, label, time); row.append(shieldIcon(), meta);
    return row;
  }
  /** #499: the recordings that Delete may remove: for an administrator, those of cameras whose bridge offers it. */
  private selectedDeletion(record: StoredEvent) {
    const id=record.deletion_id;
    return this.ha?.user?.is_admin === true && record.preview && this.bounded(record.entity_id) &&
      typeof id==='string' && /^[a-f0-9]{32}$/.test(id) && id!==record.id && id!==record.playback_id ? id : undefined;
  }
  private deletable(records: StoredEvent[]) {
    if (this.ha?.user?.is_admin !== true) return [];
    return records.filter(record => !record.preview && !this.bounded(record.entity_id) && this.ha!.states[record.entity_id]?.attributes.viewer_recording_delete === true);
  }
  /** #499: the Select bar. It shows Select while the shown list has a recording to delete, and while selecting the count, Select all or none, Delete and Cancel. A selection keeps only shown recordings that can be deleted, across pages. With tiles, the tiles of the page follow it. */
  private renderSelection(tiles = false) {
    const records = this.deletable(this.filtered()), allowed = new Set(records.map(record => record.id)), bar = this.q('.select-bar'), focused = this.shadowRoot!.activeElement;
    for (const id of this.chosen) if (!allowed.has(id)) this.chosen.delete(id);
    if (!records.length || this.waiting) this.selecting = false;
    if (!this.selecting) this.chosen.clear();
    const toggle = this.q<HTMLButtonElement>('.select-toggle'), all = this.q<HTMLButtonElement>('.select-all'), remove = this.q<HTMLButtonElement>('.delete-selected');
    toggle.hidden = this.selecting || !records.length || this.waiting;
    bar.hidden = !this.selecting && (toggle.hidden || this.config.inline_select === true);
    for (const element of [this.q('.select-count'), all, remove, this.q('.select-cancel')]) element.hidden = !this.selecting;
    this.q('.select-count').textContent = this.text.selected.replace('{n}', String(this.chosen.size));
    all.textContent = records.length && records.every(record => this.chosen.has(record.id)) ? this.text.selectNone : this.text.selectAll;
    toggle.disabled = all.disabled = this.deleting; remove.disabled = this.deleting || !this.chosen.size;
    this.q<HTMLButtonElement>('.track-toggle').disabled=this.deleting || this.selecting;
    this.trackButtons();
    for (const button of this.shadowRoot!.querySelectorAll<HTMLButtonElement>('.single-delete'))
      button.disabled=this.deleting || this.selecting;
    for (const group of this.shadowRoot!.querySelectorAll<HTMLElement>('.track-tile')) {
      const expand = group.querySelector<HTMLButtonElement>('.track-expand')!;
      expand.hidden = this.selecting;
      group.querySelector<HTMLElement>('.track-clips')!.hidden = !this.selecting && expand.getAttribute('aria-expanded') !== 'true';
    }
    if (tiles) for (const tile of this.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tiles .event')) {
      const id = tile.dataset.id ?? '', can = this.selecting && allowed.has(id), check = tile.querySelector('.check');
      if (can) tile.setAttribute('aria-pressed', String(this.chosen.has(id))); else tile.removeAttribute('aria-pressed');
      if (can && !check) tile.append(checkBadge()); else if (!can) check?.remove();
      // While selecting, a recording that cannot be deleted does not play either.
      tile.disabled = tile.dataset.preview === 'only' || (this.selecting && !can);
    }
    // A Select bar button that hides or turns off under keyboard focus hands the focus to the status, as Show recordings does.
    if (focused instanceof HTMLButtonElement && (focused === toggle || bar.contains(focused)) && (focused.hidden || focused.disabled)) this.keepFocus();
  }
  /** #499: a tile tap while selecting ticks or clears its recording. */
  private choose(record: StoredEvent) {
    if (!this.deletable([record]).length) return;
    if (this.chosen.has(record.id)) this.chosen.delete(record.id); else this.chosen.add(record.id);
    this.renderSelection(true);
  }
  /** #499: ends selecting and clears the selection. With focus, Select takes the focus back. */
  private endSelection(focus: boolean) {
    this.selecting = false; this.chosen.clear(); this.renderSelection(true);
    const toggle = this.q<HTMLButtonElement>('.select-toggle');
    if (focus && !toggle.hidden) toggle.focus({ preventScroll: !this.config.inline_select });
  }
  /** #499: Delete first asks in its own dialog, with Cancel focused. */
  private askDelete(records: StoredEvent[], player: boolean) {
    if (this.deleting) return;
    this.pendingDelete = { records, player };
    this.q('.confirm-title').textContent = records.length === 1 ? this.text.deleteOne : this.text.deleteMany.replace('{n}', String(records.length));
    if (records.length===1 && this.selectedDeletion(records[0]))
      this.q('.confirm-title').textContent += ' '+this.name(records[0].entity_id)+' · '+records[0].start.replace('T',' ');
    const dialog = this.q<HTMLDialogElement>('.confirm'); if (!dialog.open) dialog.showModal();
    this.q('.confirm-cancel').focus();
  }
  /** #499: deletes the confirmed recordings, at most DELETE_LIMIT per request, one request after the other. A sent request is never recalled or repeated, and no other action skips a confirmed delete: it is its own job in the card's chain, without an abort signal, and the next action waits for its answer.
   * The deleted recordings leave the list. A failure may have deleted some recordings, so the shown day loads again. The status names the outcome until the next action of the user. */
  private deleteRecords(records: StoredEvent[], player: boolean) {
    const single=records.length===1 && this.selectedDeletion(records[0]);
    if (!single) records = this.deletable(records);
    if (this.deleting || !records.length || !this.ha) return;
    const ha = this.ha, date = this.loadedDate;
    if (player) { this.linked = false; this.closePlayer(); }
    // A running job, such as loading previews, ends first, and the HomeBase gets the usual settle time.
    const settling = this.active; this.controller?.abort(); this.dismiss(); this.halted = false;
    const controller = this.controller = new AbortController(); this.active = true;
    this.deleting = true; this.renderSelection(); this.q('.status').textContent = this.text.deleting;
    const version = this.recordsVersion;
    this.job = this.job.catch(() => {}).then(async () => {
      const removed = new Set<string>(); let failure: string | undefined, mine = controller;
      try {
        if (settling) this.settleUntil = Math.max(this.settleUntil, performance.now() + RECORDING_SETTLE_MS);
        const delay = this.settleUntil - performance.now();
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
        if (single) {
          const record=records[0];
          if (this.recordsVersion!==version || this.selectedDeletion(record)!==single || this.ha?.connection!==ha.connection)
            failure='changed';
          else {
            const response=await ha.fetchWithAuth('/api/eufy_viewer/events/delete',{method:'POST',headers:{'Content-Type':'application/json'},
              body:JSON.stringify({entity_id:record.entity_id,deletion_id:single})});
            const {outcome,reason}=response.ok ? await response.json() : {};
            if(outcome==='confirmed') removed.add(record.id);
            else failure=outcome==='rejected'?(reason || 'rejected'):'unknown';
          }
        } else for (let i = 0; i < records.length; i += DELETE_LIMIT) {
          const part = records.slice(i, i + DELETE_LIMIT);
          const response = await ha.fetchWithAuth('/api/eufy_viewer/events/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recordings: part.map(record => ({ entity_id: record.entity_id, id: record.id })) }) });
          if (!response.ok) { const data = await response.json().catch(() => ({})); failure = typeof data?.error === 'string' ? data.error : ''; break; }
          for (const record of part) removed.add(record.id);
        }
      } catch { failure = ''; }
      try {
        // Busy and live refusals of the first request say why, and so does a list that changed since it loaded. Another refusal of the first request deleted nothing either.
        const refused: Record<string, NoticeKey> = { live_busy: 'live', live_stopping: 'stopping', recording_busy: 'busy', recording_expired: 'deleteChanged' };
        const singleReason = new Map<string, NoticeKey>([
          ['busy','singleBusy'],['expired','singleExpired'],['changed','singleChanged'],
          ['station','singleStation'],['disconnected','singleDisconnected'],
          ['unknown','singleUnknown'],['','singleUnknown'],
        ]);
        const key: NoticeKey = failure === undefined ? 'deleted'
          : single ? (singleReason.get(failure) ?? 'singleRejected')
          : !removed.size && refused[failure] ? refused[failure]
          : !removed.size && failure && failure !== 'recording_delete_failed' ? 'deleteNone' : 'deleteFailed';
        const notice: DeleteNotice = { date, key, n: removed.size, stopped: false }; this.notice = notice;
        const done = () => { this.deleting = false; this.selecting = false; if (this.q<HTMLDialogElement>('dialog').open) this.playerButtons(); };
        // A recording that opened meanwhile keeps its place, unless it is gone or the day loaded again.
        const follow = (again: boolean) => {
          if (!this.showing || !this.q<HTMLDialogElement>('dialog').open) return;
          const index = again ? -1 : this.filtered().indexOf(this.showing);
          if (index < 0) this.closePlayer(); else { this.selected = index; this.playerButtons(); }
        };
        // A newer load replaced the list and shows the day as it is now, with the outcome. A newer load that stopped, for example for the calendar, names the outcome with Stopped.
        const yielded = () => { this.notice = notice; done(); this.renderSelection(); const status = this.q('.status'); if (status.textContent === this.text.stopped && !(this.pendingLoad && !this.pendingLoad.signal.aborted)) status.textContent = this.stoppedText(); };
        if (this.recordsVersion !== version) { yielded(); return; }
        if (removed.size) { const asked = this.dayLists.get(this.records); this.records = this.records.filter(record => !removed.has(record.id)); if (asked) this.dayLists.set(this.records, asked); this.recordsVersion++; this.types(); for (const id of removed) { const url = this.urls.get(id); if (url) { URL.revokeObjectURL(url); this.urls.delete(id); } } }
        follow(false);
        let stale = false;
        if (single || failure !== undefined) {
          // Delete stays off while the day loads again, and an action meanwhile does not end the outcome, which the user has not seen yet.
          const before = this.recordsVersion;
          let fresh: StoredEvent[] | undefined;
          try { fresh = await this.dayList(date, new AbortController().signal); } catch { stale = true; }
          // A newer load started while the day loaded again, and shows the day it chose.
          if (this.recordsVersion !== before) { yielded(); return; }
          if (fresh) { for (const url of this.urls.values()) URL.revokeObjectURL(url); this.urls.clear(); this.records = fresh; this.recordsVersion++; this.types(); follow(true); }
          this.notice = notice;
        }
        done();
        this.rememberDay();
        if (stale) this.offer(true);
        const tile = (this.shadowRoot!.activeElement?.closest('.tiles .event') as HTMLElement | null) ?? null;
        // A newer action that ended without a stop, such as a recording that closed, leaves the previews to the delete.
        if (this.controller !== controller && this.controller?.signal.aborted && !this.halted) { mine = this.controller = new AbortController(); this.active = true; }
        // A newer action loads the previews itself, and a stop, such as a hidden page, keeps saying Stopped.
        // A recording that is still open loads the previews when it closes.
        if (this.controller !== mine || mine.signal.aborted) { notice.stopped = this.controller === mine || this.halted; const pending = this.renderList(); this.owed = !notice.stopped && pending.length > 0 && this.q<HTMLDialogElement>('dialog').open; this.handBack(tile); return; }
        const rendering = this.renderEvents(mine.signal);
        this.handBack(tile);
        try { await rendering; } catch (error) { if (!mine.signal.aborted) this.q('.status').textContent = this.failure(error); }
      } finally { if (this.controller === mine) this.active = false; }
    });
  }
  /** #499: a focused tile that a render replaced hands the focus to its new tile, or to the status when its recording left. */
  private handBack(tile: HTMLElement | null) {
    if (!tile || tile.isConnected) return;
    const again = this.shadowRoot!.querySelector<HTMLElement>(`.tiles .event[data-id="${tile.dataset.id ?? ''}"]`);
    if (again) again.focus({ preventScroll: true }); else this.keepFocus();
  }
  /** The player's Previous, Next and Delete for the selected recording. */
  private playerButtons() {
    const record = this.showing;
    this.q<HTMLButtonElement>('.previous').disabled = this.adjacent(-1)<0; this.q<HTMLButtonElement>('.next').disabled = this.adjacent(1)<0;
    // #499: Delete removes the shown recording, for an administrator with a bridge that offers it.
    const remove = this.q<HTMLButtonElement>('.delete-one'); remove.hidden = !!this.track || !record || (!this.selectedDeletion(record) && !this.deletable([record]).length); remove.disabled = this.deleting;
  }
  private playerTitle(record: StoredEvent) {
    if (this.track) {
      const start = wall(record.start) + (this.pictureTimes?.get(record)?.offset ?? 0)*1000;
      return this.name(record.entity_id) + ' · ' + new Date(start).toISOString().slice(11,19) +
        ' · ' + (this.track.indexOf(record)+1) + '/' + this.track.length;
    }
    return [this.name(record.entity_id),record.start.replace('T',' '),this.kinds(record)].filter(Boolean).join(' · ');}
  private play(index:number, restore?:TrackPosition) {
    const records=this.filtered(),record=records[index];if(!record || !this.cameras().includes(record.entity_id))return;
    const handle=this.playbackId(record);
    if(!handle){this.q('.player-status').textContent=this.text.previewOnly;return;}
    if (this.track && !this.track.includes(record)) return;
    if (this.ahead && (this.ahead.id !== handle || this.ahead.entity !== record.entity_id || this.ahead.mode !== recordingMode() || !this.track)) this.discardNext();
    this.handoff = undefined;
    this.nativeReplay = false;
    this.selected=index;this.showing=record;
    // Each recording starts without the diagnostics of an earlier failure, as each day load does.
    this.diagnostics.update(false);
    const dialog=this.q<HTMLDialogElement>('dialog');if(!dialog.open)dialog.showModal();
    this.q('.player-title').textContent=this.playerTitle(record);
    // The status reads the new state before a focus hand-off lands on it.
    const focused=this.shadowRoot!.activeElement;this.q('.player-status').textContent=this.text.preparing;
    this.playerButtons();
    this.pausedSeek = undefined;
    this.loadingPosition = this.track ? restore ?? { time: 0, paused: false } : undefined;
    this.drawTrack();
    this.keepPlayerFocus(focused);
    this.run(async signal=>{
      this.q('.player-status').textContent=this.text.preparing;
      // A codec recovery after the first frame prepares the clip again after this job has ended. It holds active until it ends or the player closes.
      let recovering=false;
      signal.addEventListener('abort',()=>{if(recovering)this.active=false;},{once:true});
      try {
        const video=this.q<HTMLVideoElement>('video');
        if (this.track) video.addEventListener('ended',()=>void this.finishTrack(video,signal),{signal});
        if (this.retiring) await this.retiring;
        signal.throwIfAborted();
        const ahead = this.ahead;
        this.ahead = undefined;
        await this.playback.play(this.ha!,record.entity_id,handle,video,signal,(state,error)=>{
          if(signal.aborted)return;
          this.active=recovering=state==='preparing';
          if (state==='preparing' && this.track) {
            this.loadingPosition = this.resumePosition(video);
            this.transport(video);
          } else if (state==='playing') this.trackLoaded(video);
          if(state==='failed'){this.loadingPosition=undefined;this.discardNext();this.q('.player-status').textContent=this.failure(error);this.clearVideo();}
          else {this.q('.player-status').textContent=state==='preparing'?this.text.preparing:'';this.soundButton();this.controls.update(this.playback.media,state==='playing');this.saveable(state==='playing');}
        },restore,record.start,ahead,this.track ? async (url,owner)=>{
          await this.measurePicture(record,url,owner);
          owner.throwIfAborted();
          if (restore?.mediaTime!==undefined) return {time:restore.mediaTime,paused:restore.paused};
          const part = this.currentPart();
          if (!part || restore?.instant===undefined) return restore;
          // Recompute the seek after inspection, including when a handoff beat
          // its prefetch. Never stretch a verified second to the MP4 duration.
          const position = part.start+(restore.instant-part.stamp)/1000;
          const target = restore.angle && !covers(part,position) ? {time:0,paused:false} :
            trackOffset(part,Math.min(position,part.end),restore.paused);
          this.loadingPosition=target;
          this.paintPosition(part.start+target.time);
          return target;
        } : undefined);
        if(signal.aborted)return;
        this.trackLoaded(video);
        this.q('.player-status').textContent='';this.soundButton();this.controls.update(this.playback.media,true);this.saveable(true);
      // The status names the failure before clearVideo() can hand it the focus of a hidden Enable sound (#432).
      } catch(error) { if(!signal.aborted){this.loadingPosition=undefined;this.q('.player-status').textContent=this.failure(error);this.clearVideo();} throw error; }
    });
  }
}
customElements.define('eufy-events-card',EufyEventsCard);
(window as unknown as {customCards:unknown[]}).customCards=(window as unknown as {customCards:unknown[]}).customCards||[];
(window as unknown as {customCards:unknown[]}).customCards.push({type:'eufy-events-card',name:'Eufy Events',description:'Existing HomeBase recordings in one timeline.',preview:true});
