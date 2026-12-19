// SimCity embed: runs the Micropolis WASM engine headless in the article
// page and draws it with the original DOS tile art onto a canvas.
"use strict";

import initModule from "./micropolisengine.js?v=6";

// The embed ships one graphics pair: the original SimCity tiles and sprites at
// EGA resolution, 16x16.  There is no other art and no control to change it.
const TILE_W = 16;
const TILE_H = 16;
const TILES_ATLAS = "./gfx/classic_ega_tiles.png";
const SPRITES_ATLAS = "./gfx/classic_ega_sprites.png";

// Map word flags (tool.h): ZONEBIT marks a zone centre, PWRBIT its power. The
// lightning bolt sits at LIGHTNINGBOLT in the same tile atlas.
const ZONEBIT = 0x0400;
const PWRBIT = 0x8000;
const LIGHTNINGBOLT = 827;

// Sprite sheet geometry, in type order: {t: type, w/h: frame size, n: frame
// count}. Static, so it ships inline rather than as a fetch.
const SPRITE_TABLE = [
  { t: 1, w: 32, h: 32, n: 4 }, { t: 2, w: 32, h: 32, n: 8 },
  { t: 3, w: 48, h: 48, n: 8 }, { t: 4, w: 48, h: 48, n: 8 },
  { t: 5, w: 48, h: 48, n: 18 }, { t: 6, w: 48, h: 48, n: 3 },
  { t: 7, w: 48, h: 48, n: 6 },
];
const ENGINE_PX_PER_TILE = 16;
const TILES_X = 32;
const WORLD_W = 120;
const WORLD_H = 100;
const VALVE_RANGE = 2000;

// The engine's three 8-bit map-view overlays, 60x50, column-major.  A cell is
// painted with one of the DOS view's eight ramp colours, 32 values to a colour:
// the map is not a continuous gradient, so neither is this.
const LAYER_ADDRESS = {
  landValue: "getLandValueMapAddress",
  pollution: "getPollutionMapAddress",
  crime: "getCrimeMapAddress",
};
const LAYER_STOPS = [
  [0, 170, 255], [42, 127, 233], [127, 42, 191], [170, 0, 170],
  [191, 0, 127], [212, 0, 85], [233, 0, 42], [255, 0, 0],
];
const LAYER_COLORS = LAYER_STOPS.map(([r, g, b]) => `rgb(${r},${g},${b})`);
const LAYER_BAND = 256 / LAYER_COLORS.length;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Slider positions 0-8: render fps and sim passes per tick.
const SPEEDS = [
  { fps: 1, passes: 1 }, { fps: 5, passes: 1 }, { fps: 10, passes: 1 },
  { fps: 30, passes: 1 }, { fps: 60, passes: 1 }, { fps: 120, passes: 1 },
  { fps: 120, passes: 4 }, { fps: 120, passes: 10 }, { fps: 120, passes: 50 },
];

// Engine message texts (Micropolis res/stri.301).
const MESSAGE_TEXTS = {
  1: "More residential zones needed.",
  2: "More commercial zones needed.",
  3: "More industrial zones needed.",
  4: "More roads required.",
  5: "Inadequate rail system.",
  6: "Build a Power Plant.",
  7: "Residents demand a Stadium.",
  8: "Industry requires a Sea Port.",
  9: "Commerce requires an Airport.",
  10: "Pollution very high.",
  11: "Crime very high.",
  12: "Frequent traffic jams reported.",
  13: "Citizens demand a Fire Department.",
  14: "Citizens demand a Police Department.",
  15: "Blackouts reported. Check power map.",
  16: "Citizens upset. The tax rate is too high.",
  17: "Roads deteriorating, due to lack of funds.",
  18: "Fire departments need funding.",
  19: "Police departments need funding.",
  20: "Fire reported !",
  21: "A Monster has been sighted !!",
  22: "Tornado reported !!",
  23: "Major earthquake reported !!!",
  24: "A plane has crashed !",
  25: "Shipwreck reported !",
  26: "A train crashed !",
  27: "A helicopter crashed !",
  28: "Unemployment rate is high.",
  29: "YOUR CITY HAS GONE BROKE!",
  30: "Firebombing reported !",
  31: "Need more parks.",
  32: "Explosion detected !",
  33: "Insufficient funds to build that.",
  34: "Area must be bulldozed first.",
  35: "Population has reached 2,000.",
  36: "Population has reached 10,000.",
  37: "Population has reached 50,000.",
  38: "Population has reached 100,000.",
  39: "Population has reached 500,000.",
  40: "Brownouts, build another Power Plant.",
  41: "Heavy Traffic reported.",
  42: "Flooding reported !!",
  43: "A Nuclear Meltdown has occurred !!!",
  44: "They're rioting in the streets !!",
  45: "Started a New City.",
  46: "Restored a Saved City.",
};

// One-shot disasters by select value; "auto" and "off" are the persistent
// states.
const DISASTER_ACTIONS = {
  earthquake: "makeEarthquake", fire: "makeFire", flood: "makeFlood",
  tornado: "makeTornado", monster: "makeMonster",
  meltdown: "makeMeltdown", firebombs: "makeFireBombs",
};

// The published set, numbered in the order the article shows them: four
// built to maximise population, the two highest (bigpop1, bigpop2) and the
// two lowest (badpop3, badpop4), then the high-score city and the parks and
// fountains solved for the score's floor (bigscore5, badscore6).  There is
// no honest joint ranking of a low-scoring village against a half-million
// person megalopolis, so the two halves keep their own meanings while the
// displayed sequence is the article's.
const CITIES = [
  "bigpop1.cty",
  "bigpop2.cty",
  "badpop3.cty",
  "badpop4.cty",
  "bigscore5.cty",
  "badscore6.cty",
];

const $ = (id) => document.getElementById(id);
const canvas = $("simcity-canvas");
const ctx = canvas.getContext("2d");
ctx.imageSmoothingEnabled = false;
const status = $("simcity-status");
const embedEl = $("simcity-embed");
const screenEl = $("simcity-screen");

function setStatus(text) {
  status.textContent = text;
}

function fixChurch(v) {
  return v >= 956 && v <= 1018 ? 414 + ((v - 956) % 9) : v;
}

function clampDemand(valve) {
  return Math.max(-99, Math.min(99, Math.round(valve * 100 / VALVE_RANGE)));
}

function fmtMoney(n) {
  return "$" + Math.round(n).toLocaleString("en-US");
}

// The engine's getUnemployment() severity, clamped at +255 only: a labor
// surplus stays negative, so it is shown raw.
function unemployment(res, com, ind) {
  const b = (com + ind) * 8;
  return b === 0 ? 0 : Math.min(Math.round((res / b - 1) * 255), 255);
}

// ---- engine boot ----------------------------------------------------------

const engine = await initModule({
  print: () => {},
  printErr: (e) => console.warn(e),
  setStatus: setStatus,
  locateFile: (f) => "./" + f + "?v=6",
});

const messages = [];
let messageCursor = 0;
let lastRotate = 0;

// Rotate every 2 s; drop once 2 game months AND 5 s of wall time have passed
// (the wall floor keeps messages readable at high sim speed).
const MESSAGE_ROTATE_MS = 2000;
const MESSAGE_KEEP_MONTHS = 2;
const MESSAGE_MIN_MS = 5000;

// Everything the reader is told goes through the queue: engine messages,
// disasters, and our own failures, which is what makes them all rotate and
// expire alike. `red` marks bad news.
function announce(text, red) {
  messages.push({ at: m.cityTime, wall: Date.now(), text, red: !!red });
  messageCursor = messages.length - 1;
  lastRotate = Date.now();
}

const noop = () => {};
const engineCallback = new engine.JSCallback({
  autoGoto: noop, didGenerateMap: noop, didLoadCity: noop, didLoadScenario: noop,
  didLoseGame: noop, didSaveCity: noop, didTool: noop, didWinGame: noop,
  didntLoadCity: noop, didntSaveCity: noop, makeSound: onEngineSound, newGame: noop,
  saveCityAs: noop, sendMessage: (e, ud, msg) => {
    announce(MESSAGE_TEXTS[msg] || "City message #" + msg);
    onEngineMessage(msg);
  },
  showBudgetAndWait: noop, showZoneStatus: noop,
  simulateRobots: noop, simulateChurch: noop, startGame: noop,
  startEarthquake: (e, ud, strength) => startQuake(strength),
  startScenario: noop, updateBudget: noop, updateCityName: noop, updateDate: noop,
  updateDemand: noop, updateEvaluation: noop, updateFunds: noop, updateGameLevel: noop,
  updateHistory: noop, updateMap: noop, updateOptions: noop, updatePasses: noop,
  updatePaused: noop, updateSpeed: noop, updateTaxRate: noop,
});

const m = new engine.Micropolis();
m.setCallback(engineCallback, m);
m.init();

// Live view of the WASM heap map (column-major). Re-acquired every call:
// ALLOW_MEMORY_GROWTH may detach older views.
function mapView() {
  const heap = engine.HEAPU16;
  const addr = m.getMapAddress();
  return heap.subarray(addr >> 1, (addr >> 1) + m.getMapSize() / 2);
}

// Live view of one of the 8-bit cluster maps (x * MAP_H + y), re-acquired for
// the same reason as mapView().
function clusterView(addr) {
  const heap = engine.HEAPU16;
  return new Uint8Array(heap.buffer, addr,
                        m.getMapClusterWidth() * m.getMapClusterHeight());
}

// ---- audio ------------------------------------------------------------
//
// Two switches, both off to begin with, and each fetches only when it is
// first turned on, so a reader who scrolls past pays nothing for either.
// Autoplay is blocked anyway, so the AudioContext is created and resumed by
// a user gesture.
//
// Effects are the 1994 Sound Blaster recordings, 8-bit wav, 62 KB for the
// set.  The 1989 .PSF packs would have given each graphics set its own
// effects for a tenth of that, and the container is decoded, but their sample
// encoding is not solved -- see AUDIO.md in the micropolis repo.

// The live call sites in sprite.cpp, micropolis.cpp and tool.cpp.  The names
// with a hyphen are what tool.cpp passes when a bulldozed building explodes.
const SOUND_FILES = {
  HeavyTraffic: "copter.wav",     // the helicopter passing over
  FogHornLow: "tootit.wav",       // the ship
  HonkHonkLow: "honk.wav",        // also the ship
  HonkHonkMed: "honk.wav",
  HonkHonkHigh: "honk.wav",
  Monster: "mango.wav",           // reachable from the disaster menu
  Siren: "police.wav",            // see onEngineMessage() below
  ExplosionHigh: "explode.wav",
  ExplosionLow: "explode.wav",
  "Explosion-High": "explode.wav",
  "Explosion-Low": "explode.wav",
};

let audioCtx = null;
let soundOn = false;
let musicOn = false;
const soundData = {};
const decoded = {};
const playing = {};
const lastSoundAt = {};
let soundsPromise = null;

function loadSounds() {
  if (!soundsPromise) {
    soundsPromise = Promise.all(
      [...new Set(Object.values(SOUND_FILES))].map(async (file) => {
        const r = await fetch(`./audio/${file}`);
        if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
        soundData[file] = await r.arrayBuffer();
      }),
    ).catch((err) => {
      soundsPromise = null;   // let a later unmute retry
      throw err;
    });
  }
  return soundsPromise;
}

function ensureAudio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = new AC();
  }
  if (audioCtx.state === "suspended") audioCtx.resume();
}

function decode(file) {
  if (!decoded[file]) {
    decoded[file] = audioCtx.decodeAudioData(soundData[file].slice(0));
  }
  return decoded[file];
}

function playSound(sound) {
  if (!soundOn || !audioCtx || audioCtx.state !== "running") return;
  const file = SOUND_FILES[sound];
  if (!file || playing[file] || !soundData[file]) return;
  // The engine fires bursts; one instance per sound, 300 ms apart, like the
  // DOS game's single sound channel.
  const now = performance.now();
  if (now - (lastSoundAt[file] || 0) < 300) return;
  lastSoundAt[file] = now;
  decode(file).then((buffer) => {
    if (!soundOn || !audioCtx || playing[file]) return;
    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    const gain = audioCtx.createGain();
    gain.gain.value = 0.6;
    src.connect(gain);
    gain.connect(audioCtx.destination);
    playing[file] = src;
    src.onended = () => { playing[file] = null; };
    src.start();
  }).catch(() => {});
}

function onEngineSound(micropolis, callbackVal, channel, sound, x, y) {
  playSound(sound);
}

// Micropolis::sendMessage() never calls doMakeSound(), so the message-driven
// half of the sound set is dead in the engine.  Re-create that switch here:
// the engine still reports the message index, so nothing has to be rebuilt.
// Explosions are left to the live sprite/tool paths so they do not double up.
const MESSAGE_SOUNDS = {
  11: "Siren",    // high crime
  12: "honk",     // traffic jams
  20: "Siren",    // fire reported
  21: "Monster",  // monster sighted
  22: "Siren",    // tornado
  23: "Siren",    // earthquake
  24: "Siren",    // plane crashed
  25: "Siren",    // shipwreck
  26: "Siren",    // train crashed
  27: "Siren",    // helicopter crashed
  30: "Siren",    // firebombing
  43: "Siren",    // nuclear meltdown
  44: "Siren",    // riots
};
const HONKS = ["HonkHonkMed", "HonkHonkLow", "HonkHonkHigh"];
// The engine re-sends a standing condition (high crime, jams) every 64 ticks,
// so without a floor the siren would run continuously.
const MESSAGE_SOUND_MS = 4000;
const lastMessageSoundAt = {};

function onEngineMessage(msg) {
  const sound = MESSAGE_SOUNDS[msg];
  if (!sound || !soundOn) return;
  const now = performance.now();
  if (now - (lastMessageSoundAt[sound] || 0) < MESSAGE_SOUND_MS) return;
  lastMessageSoundAt[sound] = now;
  if (sound === "honk") {
    // doMakeSound() plays a random honk about half the time.
    if (Math.random() < 0.5) {
      playSound(HONKS[Math.floor(Math.random() * HONKS.length)]);
    }
  } else {
    playSound(sound);
  }
}

// ---- music ---------------------------------------------------------------
//
// SCTUNE.XMI rendered offline through an OPL3 with the game's own AdLib
// patches, so nothing has to be synthesised here.  The file is exactly one
// loop period, cut so that it wraps without a seam.  Opus is 846 KB and
// plays everywhere current; the MP3 is for Safari older than 17.4.  Neither
// is touched until the button is pressed.

let musicEl = null;

function startMusic() {
  if (!musicEl) {
    const probe = document.createElement("audio");
    musicEl = new Audio(probe.canPlayType('audio/ogg; codecs="opus"')
      ? "./audio/sctune.opus" : "./audio/sctune.mp3");
    musicEl.loop = true;
    musicEl.volume = 0.55;
  }
  return musicEl.play();
}

function stopMusic() {
  if (musicEl) {
    musicEl.pause();
    musicEl.currentTime = 0;
  }
}

// ---- map-derived census ----------------------------------------------------

// Zone anchors carry ZONEBIT (0x400); the tile range picks the type. Fire
// tiles are FIREBASE..LASTFIRE (56-63).
function countMap(map) {
  let r = 0, c = 0, i = 0, fires = 0;
  for (let x = 0; x < WORLD_W; x++) {
    for (let y = 0; y < WORLD_H; y++) {
      const v = map[x * WORLD_H + y];
      const t = v & 1023;
      if (v & 0x400) {
        if (t >= 240 && t < 423) r++;
        else if (t >= 423 && t < 612) c++;
        else if (t >= 612 && t < 693) i++;
      } else if (t >= 56 && t <= 63) {
        fires++;
      }
    }
  }
  return { r, c, i, fires };
}

function census() {
  const counts = countMap(mapView());
  return {
    name: m.cityName, year: m.cityYear, month: m.cityMonth, funds: m.totalFunds,
    r: counts.r, c: counts.c, i: counts.i,
    resValve: m.resValve, comValve: m.comValve, indValve: m.indValve,
    score: m.cityScore, pop: m.cityPop,
    unemployment: unemployment(m.resPop, m.comPop, m.indPop),
    pollution: m.pollutionAverage, crime: m.crimeAverage,
    traffic: m.trafficAverage, landValue: m.landValueAverage,
    tax: m.cityTax, fires: counts.fires, unpowered: m.unpoweredZoneCount,
  };
}

// Demand rides in the rotation as one more slot, read fresh every time it
// comes round rather than queued: it is a live reading, not news.  With the
// queue empty it is the only slot and simply stays up, which is where the
// line of its own used to be.
function demandMessage(census) {
  const demand = [["C", census.comValve], ["R", census.resValve],
                  ["I", census.indValve]]
    .map(([label, valve]) => `${label}:${String(clampDemand(valve)).padEnd(3)}`)
    .join(" ");
  return { text: `demand ${demand}`, red: false };
}

function currentMessage(census) {
  const now = Math.floor(m.cityTime / 4);
  const wall = Date.now();
  for (let i = messages.length - 1; i >= 0; i--) {
    const entry = messages[i];
    if (now - Math.floor(entry.at / 4) >= MESSAGE_KEEP_MONTHS &&
        wall - entry.wall >= MESSAGE_MIN_MS) {
      messages.splice(i, 1);
    }
  }
  const slots = messages.length + 1;   // the queue, plus demand
  if (slots > 1 && wall - lastRotate >= MESSAGE_ROTATE_MS) {
    messageCursor = (messageCursor + 1) % slots;
    lastRotate = wall;
  }
  if (messageCursor >= slots) messageCursor = slots - 1;
  return messageCursor < messages.length
    ? messages[messageCursor]
    : demandMessage(census);
}

// Fixed-width left-justified fields so the columns never shift.  Everything
// but the date and the money is a message now, demand included, so a phone
// spends one line here instead of two.
function topBarParts(census, message) {
  const date = `${String(census.year).padEnd(4)} ${MONTHS[census.month]}`;
  return { left: `${date}  ${fmtMoney(census.funds)}`, msg: message };
}

function bottomBarParts(c) {
  return {
    left: `Score ${String(c.score).padEnd(4)}  ` +
          `Population ${c.pop.toLocaleString("en-US").padEnd(7)}`,
    // Tax is dropped: the control below the map already shows it. Fire and
    // Unpwr are dropped too -- these cities have full coverage and no
    // unpowered zones, so both read 0 forever and only cost width.
    //
    // Two halves, because on a phone the stylesheet gives each its own row.
    // One row that always carries the same fields cannot reflow as a number
    // gains or loses a digit, and a bar that changes height resizes the map
    // under it.  Land Value is spelled out, that row having width to spare.
    rightA: `Unemp ${String(c.unemployment).padEnd(4)}  ` +
            `Pollution ${String(c.pollution).padEnd(3)}  ` +
            `Crime ${String(c.crime).padEnd(3)}`,
    rightB: `Traffic ${String(c.traffic).padEnd(3)}  ` +
            `Land Value ${String(c.landValue).padEnd(3)}`,
  };
}

// ---- rendering -------------------------------------------------------------

// The tiles are 16x16, so the offscreen map canvas is 1920x1600 and the whole
// map fits the column at half the zoom of an 8x8 set -- see fitZoom() below,
// which is what the camera floor is for.
let currentLayer = "";      // "", "landValue", "pollution", "crime",
                            // "population" or "coverage"
let sheet = null;           // tile atlas Image
let spriteSheet = null;     // sprite sheet Image
let spriteRows = null;      // frame rects (type -> row)
let scale = 1;

// Frame rects: one row per sprite type in type order, that type's frames left
// to right, each row as tall as its own type.
function spriteSheetRows(table) {
  const rows = {};
  let y = 0;
  for (const s of table) {
    rows[s.t] = { width: s.w, height: s.h, frameCount: s.n, y };
    y += s.h;
  }
  return rows;
}

async function loadArt() {
  const tiles = new Image();
  const sprites = new Image();
  tiles.src = TILES_ATLAS;
  sprites.src = SPRITES_ATLAS;
  await Promise.all([tiles.decode(), sprites.decode()]);
  sheet = tiles;
  spriteSheet = sprites;
  spriteRows = spriteSheetRows(SPRITE_TABLE);
}

// The console blinks a lightning bolt over every unpowered zone centre, half
// a second on and half off.
function blinkOn() { return Date.now() % 1000 < 500; }

// Camera. `zoom` is apparent magnification and viewX/viewY are the map offset
// in CSS pixels.  The floor is NOT 1: the fitted canvas is drawn at native size
// and CSS-fitted to the column, so showing the whole map is 0.18x in EGA on a
// 350px phone.  Treating 1 as the floor hid that entire range -- one press of
// + went from the whole city straight to 1.25x, a jump of 6.9x, with nothing in
// between.  The floor is fitZoom() instead, and the rungs are multiplicative so
// every press is the same visual step wherever you are.  Fitted, the canvas
// keeps its natural size; zoomed, it is a fixed viewport onto a sub-rect.
const ZOOM_STEP = 1.25;
let zoom = 0;            // below any fitZoom(), so the first layout is fitted
let viewX = 0;
let viewY = 0;
const MAX_VISIBLE_TILES = 32;
// Tiles across is viewportWidth / (TILE_W * scale * zoom), so it does depend
// on the viewport: this bound is a cap on magnification, not a guarantee of
// how much city is on screen.
const MAX_ZOOM = Math.min(4, WORLD_W / MAX_VISIBLE_TILES);
const viewport = { w: 0, h: 0 };

// Recomputed by resizeCanvas rather than measured on demand: draw() consults
// it every frame and clientWidth would force a layout each time.
let fitted = 1;

function fitZoom() { return fitted; }
function zoomCeiling() { return Math.max(MAX_ZOOM, fitted); }
function isFitted() { return zoom <= fitted * (1 + 1e-9); }

// Pan steps (CSS pixels) for WASD, active while zoomed.  The arrow keys are
// deliberately left alone: the embed does not take focus, so binding them
// stole the page scroll from a reader who was nowhere near the city.
const PANS = { KeyA: [-48, 0], KeyD: [48, 0],
               KeyW: [0, -48], KeyS: [0, 48] };

function clampView() {
  if (isFitted()) {
    viewX = viewY = 0;
    return;
  }
  const s = scale * zoom;
  viewX = Math.min(Math.max(0, viewX),
                   Math.max(0, WORLD_W * TILE_W * s - viewport.w));
  viewY = Math.min(Math.max(0, viewY),
                   Math.max(0, WORLD_H * TILE_H * s - viewport.h));
}

// iPhone Safari has no element fullscreen -- only <video> can go fullscreen
// there -- so when the real API is missing or rejects, the embed pins itself
// over the viewport with CSS instead.  Layout must not care which it is.
let pseudoFullscreen = false;

function isFullscreen() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement)
      || pseudoFullscreen;
}

// Settles `scale` and the fitted floor from the box as it currently stands.
function measureFit() {
  const screen = $("simcity-screen");
  const w = screen.clientWidth || window.innerWidth;
  const fullscreen = isFullscreen();
  // In-article: scale by width. Fullscreen: largest integer scale fitting both
  // dimensions, so CSS only ever pixel-upscales.
  const h = fullscreen ? (screen.clientHeight || window.innerHeight) : Infinity;
  const byW = Math.floor((w - 8) / (WORLD_W * TILE_W));
  const byH = Math.floor((h - 8) / (WORLD_H * TILE_H));
  scale = Math.max(1, fullscreen ? Math.min(byW, byH) : byW);
  fitted = w / (WORLD_W * TILE_W * scale);
}

function resizeCanvas() {
  const screen = $("simcity-screen");
  measureFit();
  // The zoomed and fill classes size the box that the fitted floor is measured
  // from, and the floor in turn decides those classes, so a caller that sets
  // the classes first can only set them from the OLD floor.  Going fullscreen
  // out of a narrow article column is where that bites: the column is a third
  // of the screen, so fitted triples and swallows the reader's zoom, the view
  // becomes fitted -- and with the zoomed class still on, `width/height: 100%`
  // stretches a whole-map canvas across a 16:9 box and every sprite comes out
  // short.  Correct the classes and re-measure against the box they make.
  // Once, not in a loop: the second measurement is the one the classes match.
  if ($("simcity-embed").classList.contains("simcity-zoomed") === isFitted()) {
    updateZoomClasses();
    measureFit();
  }
  if (isFitted()) {
    canvas.width = WORLD_W * TILE_W * scale;
    canvas.height = WORLD_H * TILE_H * scale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // Resizing resets the context; re-assert nearest-neighbour.
    ctx.imageSmoothingEnabled = false;
    return;
  }
  // Zoomed: fixed viewport at devicePixelRatio, so tiles land on real pixels.
  const dpr = window.devicePixelRatio || 1;
  const fullscreen = isFullscreen();
  viewport.w = Math.max(1, Math.round(screen.clientWidth));
  viewport.h = Math.max(1, Math.round(fullscreen
      ? screen.clientHeight : screen.clientWidth * WORLD_H / WORLD_W));
  canvas.width = Math.round(viewport.w * dpr);
  canvas.height = Math.round(viewport.h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  clampView();
}

function updateZoomClasses() {
  const embed = $("simcity-embed");
  embed.classList.toggle("simcity-zoomed", !isFitted());
  embed.classList.toggle("simcity-fill", isFullscreen() && isFitted());
  // Real and pseudo fullscreen under one class: the stylesheet needs to tell
  // fullscreen from in-article, and :fullscreen is not dependable on Safari.
  embed.classList.toggle("simcity-in-fullscreen", isFullscreen());
}

// Visible tiles are composited here at native tile pixels, then blitted with
// ONE scaled draw: per-tile scaled draws round to different physical pixels at
// a fractional devicePixelRatio and leave 1-px seams.
const mapCanvas = document.createElement("canvas");
const mapCtx = mapCanvas.getContext("2d");
mapCanvas.width = WORLD_W * TILE_W;
mapCanvas.height = WORLD_H * TILE_H;

// Overlay fill: a 3x3 dither, two pixels drawn and one skipped per row, the
// skipped column stepping one to the right on every row.  Three rows are what
// it takes to use all three phases: with two, one column is skipped by neither
// row and comes out as a solid vertical bar.  The gaps therefore run as a
// diagonal stripe, two thirds of the cell takes the colour, and the terrain
// reads through the gaps rather than washing out under an opaque fill.  The
// pattern is anchored to the map canvas, not the screen, so the dither stays
// registered to the tiles while panning and scales with them.
const LAYER_DITHER = LAYER_COLORS.map((colour) => {
  const dither = document.createElement("canvas");
  dither.width = 3;
  dither.height = 3;
  const ditherCtx = dither.getContext("2d");
  ditherCtx.fillStyle = colour;
  for (let y = 0; y < 3; y++) {
    for (let x = 1; x < 3; x++) {
      ditherCtx.fillRect((y + x) % 3, y, 1, 1);
    }
  }
  return mapCtx.createPattern(dither, "repeat");
});

// Population density is the one map the view needs that the engine does not
// expose as a buffer, so it is rebuilt from the zone-center tiles.  A center's
// getPopulationDensity() value is scaled by 8 and capped, then averaged with
// the four neighbours three times and doubled.  These are the tile IDs on
// that path; keep them in step with the engine.
const ZONE_CENTER_BIT = 0x0400;
const FREE_ZONE_TILE = 244;
const HOUSE_FIRST = 249;
const HOUSE_LAST = 260;
const RESIDENTIAL_CENTER = 265;
const COMMERCIAL_START = 423;
const COMMERCIAL_CENTER = 436;
const INDUSTRIAL_START = 612;
const INDUSTRIAL_CENTER = 625;
const PORT_START = 693;

function zoneDensity(map, x, y, tile) {
  if (tile === FREE_ZONE_TILE) {
    let houses = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx >= WORLD_W || ny < 0 || ny >= WORLD_H) continue;
        const neighbour = map[nx * WORLD_H + ny] & 1023;
        if (neighbour >= HOUSE_FIRST && neighbour <= HOUSE_LAST) houses++;
      }
    }
    return houses;
  }
  if (tile < COMMERCIAL_START) {
    return ((((tile - RESIDENTIAL_CENTER) / 9) | 0) % 4) * 8 + 16;
  }
  if (tile < INDUSTRIAL_START) {
    return (((((tile - COMMERCIAL_CENTER) / 9) | 0) % 5) + 1) * 8;
  }
  if (tile < PORT_START) {
    return (((((tile - INDUSTRIAL_CENTER) / 9) | 0) % 4) + 1) * 8;
  }
  return 0;
}

let densityCache = { serial: -1, values: null };

function populationDensity() {
  if (densityCache.serial === m.mapSerial) return densityCache.values;
  const map = mapView();
  const cw = m.getMapClusterWidth();
  const ch = m.getMapClusterHeight();
  let cells = new Uint8Array(cw * ch);
  for (let x = 0; x < WORLD_W; x++) {
    for (let y = 0; y < WORLD_H; y++) {
      const value = map[x * WORLD_H + y];
      if (!(value & ZONE_CENTER_BIT)) continue;
      cells[((x >> 1) * ch) + (y >> 1)] =
        Math.min(zoneDensity(map, x, y, value & 1023) * 8, 254);
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    const smooth = new Uint8Array(cw * ch);
    for (let x = 0; x < cw; x++) {
      for (let y = 0; y < ch; y++) {
        let sum = cells[x * ch + y];
        if (x > 0) sum += cells[(x - 1) * ch + y];
        if (x < cw - 1) sum += cells[(x + 1) * ch + y];
        if (y > 0) sum += cells[x * ch + y - 1];
        if (y < ch - 1) sum += cells[x * ch + y + 1];
        smooth[x * ch + y] = Math.min(255, sum >> 2);
      }
    }
    cells = smooth;
  }
  for (let i = 0; i < cells.length; i++) cells[i] *= 2;
  densityCache = { serial: m.mapSerial, values: cells };
  return cells;
}

function layerValues(layer) {
  if (layer === "population") return populationDensity();
  if (layer === "coverage") return clusterView(m.getLandValueMapAddress());
  return clusterView(m[LAYER_ADDRESS[layer]]());
}

function draw(map) {
  // Fitted draws at native size and lets CSS do the fitting, so the drawing
  // scale is `scale` alone -- zoom is the apparent result, not an input.
  const fit = isFitted();
  const s = fit ? scale : scale * zoom;
  const vw = fit ? canvas.width : viewport.w;
  const vh = fit ? canvas.height : viewport.h;
  const x0 = Math.max(0, Math.floor(viewX / (TILE_W * s)));
  const y0 = Math.max(0, Math.floor(viewY / (TILE_H * s)));
  const x1 = Math.min(WORLD_W, Math.ceil((viewX + vw) / (TILE_W * s)));
  const y1 = Math.min(WORLD_H, Math.ceil((viewY + vh) / (TILE_H * s)));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const t = fixChurch(map[x * WORLD_H + y] & 1023);
      mapCtx.drawImage(sheet, (t % TILES_X) * TILE_W, ((t / TILES_X) | 0) * TILE_H,
                       TILE_W, TILE_H, x * TILE_W, y * TILE_H, TILE_W, TILE_H);
    }
  }
  if (currentLayer) {
    const coverage = currentLayer === "coverage";
    const values = layerValues(currentLayer);
    const cs = m.getMapClusterSize();
    const cw = m.getMapClusterWidth();
    const ch = m.getMapClusterHeight();
    const cx1 = Math.min(cw, Math.ceil(x1 / cs));
    const cy1 = Math.min(ch, Math.ceil(y1 / cs));
    if (coverage) {
      mapCtx.fillStyle = "rgba(255, 255, 255, .14)";
      mapCtx.strokeStyle = "rgba(255, 255, 255, .55)";
      mapCtx.lineWidth = 1;
    }
    for (let cy = Math.max(0, Math.floor(y0 / cs)); cy < cy1; cy++) {
      for (let cx = Math.max(0, Math.floor(x0 / cs)); cx < cx1; cx++) {
        const v = values[cx * ch + cy];
        if (!v) continue;              // nothing there: the city shows through
        const px = cx * cs * TILE_W;
        const py = cy * cs * TILE_H;
        const pw = cs * TILE_W;
        const ph = cs * TILE_H;
        if (coverage) {
          mapCtx.fillRect(px, py, pw, ph);
          mapCtx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
        } else {
          mapCtx.fillStyle = LAYER_DITHER[Math.min(
            LAYER_DITHER.length - 1, (v / LAYER_BAND) | 0)];
          mapCtx.fillRect(px, py, pw, ph);
        }
      }
    }
  }
  if (sheet && blinkOn()) {
    const boltX = (LIGHTNINGBOLT % TILES_X) * TILE_W;
    const boltY = ((LIGHTNINGBOLT / TILES_X) | 0) * TILE_H;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const v = map[x * WORLD_H + y];
        if ((v & ZONEBIT) && !(v & PWRBIT)) {
          mapCtx.drawImage(sheet, boltX, boltY, TILE_W, TILE_H,
                           x * TILE_W, y * TILE_H, TILE_W, TILE_H);
        }
      }
    }
  }
  ctx.drawImage(mapCanvas, x0 * TILE_W, y0 * TILE_H,
                (x1 - x0) * TILE_W, (y1 - y0) * TILE_H,
                x0 * TILE_W * s - viewX, y0 * TILE_H * s - viewY,
                (x1 - x0) * TILE_W * s, (y1 - y0) * TILE_H * s);
}

// Per-type draw offset in the engine's 16-px/tile unit, mirroring the constant
// xOffset/yOffset of Micropolis::initSprite(), which getActiveSprites() does
// not return. (Its xHot/yHot are a movement lookahead point, not this.)
const SPRITE_OFFSETS = {
  1: { x: 32, y: -16 },  // TRAIN
  2: { x: 32, y: -16 },  // HELICOPTER
  3: { x: 24, y: 0 },    // AIRPLANE
  4: { x: 32, y: -16 },  // SHIP
  5: { x: 24, y: 0 },    // MONSTER
  6: { x: 24, y: 0 },    // TORNADO
  7: { x: 24, y: 0 },    // EXPLOSION
};

// Sprite x/y are in the engine's 16-px/tile space, so they go through the same
// world-tile transform as map tiles; frame sizes are already in the tiles' own
// pixel space and only need the display scale.
function drawSprites(sprites) {
  if (!spriteSheet || !spriteRows) return;
  // The same scale draw() uses, and for the same reason: fitted draws at
  // native size and lets CSS do the fitting.  Folding zoom in here while the
  // tiles ignore it put every sprite short of its own tile, up and to the
  // left, by the whole distance from the map origin.
  const s = isFitted() ? scale : scale * zoom;
  for (const sp of sprites) {
    const info = spriteRows[sp.type];
    const off = SPRITE_OFFSETS[sp.type];
    if (!info || !off) continue;   // no DOS art for this type (e.g. BUS)
    const frame = sp.frame - 1;
    if (frame < 0 || frame >= info.frameCount) continue;
    const tileX = (sp.x + off.x) / ENGINE_PX_PER_TILE;
    const tileY = (sp.y + off.y) / ENGINE_PX_PER_TILE;
    const screenX = tileX * TILE_W * s - viewX;
    const screenY = tileY * TILE_H * s - viewY;
    ctx.drawImage(spriteSheet, frame * info.width, info.y,
                  info.width, info.height,
                  screenX, screenY, info.width * s, info.height * s);
  }
}

let lastBarUpdate = 0;

// A transient notice (a city being fetched) shown in the message slot ahead of
// the queue, and cleared by whoever set it rather than by expiry.
let notice = null;

function setNotice(text) {
  notice = text ? { text } : null;
  // Loading stops the sim, so paint now instead of waiting on frame().
  updateBars();
}

function updateBars() {
  const c = census();
  const top = topBarParts(c, notice || currentMessage(c));
  $("simcity-top-left").textContent = top.left;
  const msgEl = $("simcity-top-msg");
  msgEl.classList.toggle("simcity-msg-show", !!top.msg);
  if (top.msg) {
    msgEl.textContent = top.msg.text;
    msgEl.classList.toggle("simcity-danger-msg", !!top.msg.red);
  }
  const bottom = bottomBarParts(c);
  $("simcity-bottom-left").textContent = bottom.left;
  $("simcity-bottom-right-a").textContent = bottom.rightA;
  $("simcity-bottom-right-b").textContent = bottom.rightB;
}

// ---- earthquake shake ------------------------------------------------------
//
// doEarthquake() hands the front end a strength of 300 to 1000, which the
// original read as how long to shake the map for, in milliseconds.  The jolt
// fades over that span so the map settles rather than stopping dead.
//
// The reach is a FRACTION of the displayed map, not a fixed pixel count: a
// constant read as a good hard jolt on a 390px phone and as a barely visible
// twitch across a desktop column three times as wide.
const QUAKE_REACH_FRAC = 0.018; // ~7 CSS px on a 390px phone
const QUAKE_REACH_MIN = 3;      // CSS px, so a tiny embed still moves
const QUAKE_MAX_MS = 2000;
// prefers-reduced-motion is advisory: it reports a preference, it does not
// withhold anything, and a canvas translate works the same either way.  What
// it is FOR is motion the reader did not ask for, so that is all it stops
// here.  Pick Earthquake off the disaster menu and the map shakes whatever the
// setting says -- you asked for an earthquake, the shaking is the earthquake.
// A quake the sim throws on its own in auto mode is the unprompted case, and
// that one stays still.  (Traffic, sprites and animated tiles never consult
// the setting at all, so gating the one effect a reader deliberately triggers
// was the wrong way round.)
//
// Held as the query, not its answer: read once at load, someone who turns
// Reduce Motion off mid-read keeps a dead earthquake until they reload.
const stillness = window.matchMedia &&
  window.matchMedia("(prefers-reduced-motion: reduce)");
function wantsStillness() { return !!(stillness && stillness.matches); }

// A window rather than a flag cleared in a finally: doEarthquake() calls back
// synchronously today, but a disaster routed through the front-end message
// queue later would arrive a tick after the click and read as unprompted.
const ASKED_WINDOW_MS = 3000;
let disasterAskedAt = -Infinity;
function readerAskedForThis() {
  return Date.now() - disasterAskedAt < ASKED_WINDOW_MS;
}
let quakeEnds = 0;
let quakeSpan = 1;
let shakeX = 0;
let shakeY = 0;

function quakeReach() {
  return Math.max(QUAKE_REACH_MIN, (canvas.clientWidth || 390) *
      QUAKE_REACH_FRAC);
}

function startQuake(strength) {
  if (wantsStillness() && !readerAskedForThis()) return;
  quakeSpan = Math.min(QUAKE_MAX_MS, Math.max(1, strength || 1000));
  quakeEnds = Date.now() + quakeSpan;
}

// Picks this frame's offset, and answers whether there is one.
function stepShake() {
  const left = quakeEnds - Date.now();
  if (left <= 0) {
    shakeX = shakeY = 0;
    return false;
  }
  const reach = quakeReach() * (left / quakeSpan);
  shakeX = Math.round((Math.random() * 2 - 1) * reach);
  shakeY = Math.round((Math.random() * 2 - 1) * reach);
  return shakeX !== 0 || shakeY !== 0;
}

function frame() {
  if (!sheet) return;
  const shaking = stepShake();
  if (shaking) {
    // The jolt carries the map off its own edges, so clear first: without it
    // the frame underneath shows through along whichever side moved.
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    ctx.save();
    // Fitted draws into a canvas the size of the whole map and leaves the
    // shrinking to CSS, so a translate there is in map pixels, not screen
    // pixels: scale the jolt by the same ratio or it all but vanishes at the
    // outermost zoom.  Zoomed already draws in screen pixels.
    const gain = isFitted()
      ? canvas.width / Math.max(1, canvas.clientWidth)
      : 1;
    ctx.translate(Math.round(shakeX * gain), Math.round(shakeY * gain));
  }
  draw(mapView());
  drawSprites(m.getActiveSprites());
  if (shaking) ctx.restore();
  // Bars refresh once a second; the map redraws every frame.
  const now = Date.now();
  if (now - lastBarUpdate >= 1000) {
    lastBarUpdate = now;
    updateBars();
  }
}

window.addEventListener("resize", () => {
  resizeCanvas();
  frame();
});
document.addEventListener("fullscreenchange", () => {
  updateZoomClasses();
  resizeCanvas();
  frame();
  showChrome(false);
});
// iOS resizes the visual viewport as its URL bar slides away; re-fit when it
// settles so the map does not sit under browser chrome.
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", () => {
    if (pseudoFullscreen) { resizeCanvas(); frame(); }
  });
}
// Fullscreen hands the map whatever height the bars above and below it leave
// over, so a bar that rewraps changes the size of the canvas box without any
// resize event to notice it: the bitmap keeps its old dimensions and CSS
// stretches it, which reads as the sprites growing taller and snapping back.
// Watch the box itself.  Deferred to an animation frame so the resize lands
// after layout settles rather than inside the observer's own callback.
if (window.ResizeObserver) {
  let pending = 0;
  new ResizeObserver(() => {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      resizeCanvas();
      frame();
    });
  }).observe($("simcity-screen"));
}

// ---- simulation loop -------------------------------------------------------

let tickTimer = null;
let renderTimer = null;
let speedVal = 1;
let lastSpeed = 1;

function startLoop() {
  stopLoop();
  const s = SPEEDS[speedVal];
  m.setSpeed(speedVal);
  m.setPasses(s.passes);
  tickTimer = setInterval(() => {
    m.simTick();
    m.animateTiles();
  }, 1000 / s.fps);
  renderTimer = setInterval(frame, 33);   // ~30 fps render, sim runs free
}

function stopLoop() {
  if (tickTimer !== null) clearInterval(tickTimer);
  if (renderTimer !== null) clearInterval(renderTimer);
  tickTimer = renderTimer = null;
}

// Speed 0 is Pause; other values are remembered so Space can bounce back.
function setSpeed(v) {
  speedVal = v;
  if (v === 0) {
    stopLoop();
    m.setSpeed(0);
  } else {
    lastSpeed = v;
    m.setSpeed(v);
    startLoop();
  }
}

// Move the slider and the engine together, for the callers that are not the
// slider itself: Space and the number keys.
function selectSpeed(v) {
  speedSlider.value = v;
  setSpeed(v);
}

function togglePause() {
  selectSpeed(speedVal === 0 ? lastSpeed : 0);
}

// ---- speed slider ----------------------------------------------------------

const speedSlider = $("simcity-speed");

speedSlider.addEventListener("input", () => {
  setSpeed(Number(speedSlider.value));
});

// ---- tax rate --------------------------------------------------------------
//
// Tax is the dial with a cost on both sides of the ledger, which is why it is
// worth handing to the reader.
//
// Spending side: the engine funds roads, rail, fire and police out of the
// treasury every year, and the income that refills it is
// totalPop * landValueAverage / 120 * cityTax * 1.4 -- so at 0% the income is
// exactly zero and the city is running down a balance nothing replaces.  When
// it empties, the budget is scaled back to whatever the year took in and the
// score is multiplied by up to 0.81 (once for underfunded police, once for
// fire).  Scoring side: the rate is a score term in its own right, ten raw
// problem points per point of tax, about thirteen off the score.
//
// Each city carries the rate it was built for; the buttons override it for
// the session, and an override sticks across city changes so a rate can be
// compared across the set.
const MIN_TAX = 0;
const MAX_TAX = 20;

// null = follow the city file's own rate.
let taxOverride = null;
let taxRate = 0;

const taxLabel = $("simcity-taxrate");

function paintTax() {
  taxLabel.textContent = "Tax " + taxRate + "%";
}

// Called after every load: the reader's choice wins if they have made one,
// otherwise the city's own rate becomes what the label shows.
function applyTax() {
  if (taxOverride === null) {
    taxRate = m.cityTax;
  } else {
    taxRate = taxOverride;
    m.setCityTax(taxRate);
  }
  paintTax();
}

function setTax(v) {
  const t = Math.max(MIN_TAX, Math.min(MAX_TAX, v));
  if (t === taxRate) return;
  taxOverride = taxRate = t;
  m.setCityTax(t);
  paintTax();
  updateBars();
}

// ---- city rotation (wrap-around, hold-to-repeat) ---------------------------

let cityIndex = 0;

function cityName() {
  return CITIES[cityIndex].replace(/\.cty$/, "");
}

// Every city is fetched on first use and written into the engine's filesystem,
// then kept for the session.  The preload package holds a city of its own that
// this list no longer names; it is what creates /cities, and is never opened.
const fetched = new Set();

async function ensureCity(name) {
  if (fetched.has(name)) return;
  // no-cache means "revalidate before use", not "skip the cache": the
  // browser sends If-None-Match/If-Modified-Since from the copy it holds and
  // only the body comes down again when the file actually changed.  Without
  // it a replaced .cty keeps playing from a stale cache after a deploy, which
  // is indistinguishable from a solve that made no progress.  A server that
  // sends no validator degrades to a plain GET, which is correct too.
  const res = await fetch("./cities/" + name, { cache: "no-cache" });
  // fetch only rejects on a transport error; a 404 would otherwise be handed
  // to the engine as an error page's worth of bytes.
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Re-check: a hold-to-repeat run can have two fetches of one city in
  // flight, and FS_createDataFile on an existing path throws.
  if (fetched.has(name)) return;
  engine.FS_createDataFile("/cities", name, bytes, true, true, true);
  fetched.add(name);
}

// Serialised by token: holding the city buttons starts a load per repeat, and
// only the newest may apply -- an earlier fetch landing later would otherwise
// leave the engine on a city the label no longer names.
let cityToken = 0;

async function loadCityAt(i) {
  cityIndex = (i + CITIES.length) % CITIES.length;
  const name = CITIES[cityIndex];
  $("simcity-cityname").textContent = cityName();
  stopLoop();
  setNotice("Loading " + cityName() + "...");
  const token = ++cityToken;
  try {
    await ensureCity(name);
  } catch (err) {
    console.error(`simcity: cities/${name} failed to load`, err);
    if (token === cityToken) {
      announce("Could not fetch " + cityName() + ".", true);
      setNotice(null);
    }
    return;
  }
  if (token !== cityToken) return;   // superseded while fetching
  if (m.loadCity("/cities/" + name)) {
    messages.length = 0;
    // City files carry their own sound, disaster, budget and tax settings;
    // re-assert ours.  autoBudget matters: 26 of the 100 files were saved
    // after a broke year had switched it off, and with it off the engine
    // never restores service funding to 100% once the money is back.
    m.setEnableSound(true);
    m.setEnableDisasters(disasterPref === "auto");
    m.setAutoBudget(true);
    applyTax();
    // The terrain channel (tempMap3 -> terrainDensityMap -> landValueMap) is a
    // recursive filter run once per simulation cycle, so a freshly loaded city
    // paints a land value map one half-step from its fixed point and climbs for
    // the next few cycles.  Two scans reach the fixed point before the first
    // paint, so the overlay shows what the DOS game shows after a few seconds
    // rather than a diamond that grows as time advances.  Crime was built from
    // the terrain-free first pass, so recompute it now rather than waiting for
    // the simulation's crime phase, thirteen ticks later.
    if (typeof m.pollutionTerrainLandValueScan === "function") {
      m.pollutionTerrainLandValueScan();
      m.pollutionTerrainLandValueScan();
      if (typeof m.crimeScan === "function") m.crimeScan();
    }
    disasterSel.value = disasterPref;
    // Zoom and pan are kept across reloads.
    resizeCanvas();
    frame();
    setNotice(null);
    startLoop();
  } else {
    announce("Failed to load " + name, true);
    setNotice(null);
  }
}

// One action on press; holding 500 ms then repeats every 125 ms.
function holdRepeat(btn, action) {
  let delayTimer = null;
  let repeatTimer = null;
  const start = (e) => {
    e.preventDefault();
    action();
    delayTimer = setTimeout(() => {
      repeatTimer = setInterval(action, 125);
    }, 500);
  };
  const stop = () => {
    clearTimeout(delayTimer);
    clearInterval(repeatTimer);
  };
  btn.addEventListener("mousedown", start);
  btn.addEventListener("touchstart", start, { passive: false });
  btn.addEventListener("mouseup", stop);
  btn.addEventListener("mouseleave", stop);
  btn.addEventListener("touchend", stop);
  btn.addEventListener("touchcancel", stop);
}

holdRepeat($("simcity-prev"), () => loadCityAt(cityIndex - 1));
holdRepeat($("simcity-next"), () => loadCityAt(cityIndex + 1));
holdRepeat($("simcity-taxdown"), () => setTax(taxRate - 1));
holdRepeat($("simcity-taxup"), () => setTax(taxRate + 1));

// ---- disasters -------------------------------------------------------------

const disasterSel = $("simcity-disaster");

// The persistent choice, independent of a one-shot disaster passing through
// the select; reapplied by loadCityAt().  Off is the default because every
// city in this list is a finished, measured city: the numbers beside it are
// twenty years with disasters off, and a fire started in the reader's tab
// would rub out the very thing the page is about.  The select turns them on.
let disasterPref = "off";

disasterSel.addEventListener("change", () => {
  const v = disasterSel.value;
  if (v === "off") {
    disasterPref = v;
    m.setEnableDisasters(false);
  } else if (v === "auto") {
    disasterPref = v;
    m.setEnableDisasters(true);
  } else {
    // Fire once, then settle back on the persistent choice (unless they have
    // since picked something else).  The engine announces the disaster itself
    // ("A Monster has been sighted !!"), so there is nothing to say here.
    m.setEnableDisasters(true);
    disasterAskedAt = Date.now();
    m[DISASTER_ACTIONS[v]]();
    setTimeout(() => {
      if (disasterSel.value === v) {
        disasterSel.value = disasterPref;
        m.setEnableDisasters(disasterPref === "auto");
      }
    }, 1000);
  }
});

// ---- map overlays -----------------------------------------------------------
//
// One overlay at a time, painted over the city; cells reading zero (the
// engine's "not graded here") are left transparent so the city shows through.
// Land value, pollution and crime are the engine's own maps; population is
// rebuilt from the tiles, and coverage is land value flattened, so it marks
// the cells whose values enter the two city averages.  The buttons are
// toggles, so pressing the one already lit puts the city back: an unset button
// is the plain map view.  The engine repaints its maps on its own schedule,
// so the overlay is rebuilt from the buffers on the next animation frame
// rather than cached.

const mapBar = $("simcity-mapbar");
const mapButtons = mapBar ? [...mapBar.querySelectorAll("button")] : [];
const legend = $("simcity-legend");
const legendSteps = $("simcity-legend-steps");
if (legendSteps) {
  // Low to high; the stylesheet stacks them upward, so max sits at the top.
  for (const color of LAYER_COLORS) {
    const step = document.createElement("i");
    step.style.background = color;
    legendSteps.append(step);
  }
}

function setLayer(layer) {
  const next = layer === currentLayer ? "" : layer;
  currentLayer = next;
  for (const btn of mapButtons) {
    btn.classList.toggle("simcity-mode-active",
                         !!next && btn.dataset.layer === next);
  }
  if (legend) {
    legend.classList.toggle("simcity-legend-on", !!next && next !== "coverage");
  }
  if (sheet) draw(mapView());
}

for (const btn of mapButtons) {
  btn.addEventListener("click", () => setLayer(btn.dataset.layer || ""));
}

// ---- overlay control auto-hide ---------------------------------------------
//
// The map overlays fade out (opacity + pointer-events, so nothing moves) once
// the pointer rests or leaves; any activity in the map brings them back.
//
// In the article a coarse pointer is exempt, having no idle state to detect --
// a finger that is not on the glass is not "resting" anywhere, and the overlays
// sit against a map that is only a few hundred pixels tall.  Fullscreen is the
// other case: the map is the whole screen, so the overlays fade there too and
// any touch brings them back.  The CSS carries the same split.
const CHROME_IDLE_MS = 2000;
const CONTROL_SELECTOR =
  ".simcity-zoombar, .simcity-topbar, .simcity-mapbar";
const finePointer = !window.matchMedia ||
  window.matchMedia("(pointer: fine)").matches;
let chromeTimer = 0;

function hideChrome() {
  clearTimeout(chromeTimer);
  if (!chromeAutoHides()) return;
  embedEl.classList.add("simcity-chrome-hidden");
}

// keepUp holds the controls up while the pointer rests on one of them.
function showChrome(keepUp) {
  clearTimeout(chromeTimer);
  embedEl.classList.remove("simcity-chrome-hidden");
  if (!keepUp) chromeTimer = setTimeout(hideChrome, CHROME_IDLE_MS);
}

function chromeAutoHides() {
  return finePointer || isFullscreen();
}

const wake = (ev) => {
  if (!chromeAutoHides()) return;
  // A mouse resting on a control holds the overlays up.  A finger has no
  // resting state, so touch always restarts the countdown instead: hold on
  // "keep up" and the first tap on a control would pin them open for good.
  showChrome(finePointer && ev.target instanceof Element &&
             !!ev.target.closest(CONTROL_SELECTOR));
};
for (const type of ["pointermove", "pointerdown", "pointerup", "wheel"]) {
  screenEl.addEventListener(type, wake, { passive: true });
}
// A mouse leaving the map is a clear idle signal.  A finger lifting is not --
// that is the end of a tap, not the end of playing -- so touch waits out the
// timer like any other pause.
screenEl.addEventListener("pointerleave", () => {
  if (finePointer) hideChrome();
});
// Keyboard play counts as activity even with the mouse parked elsewhere.
document.addEventListener("keydown", () => {
  if (chromeAutoHides()) showChrome(false);
});
if (finePointer) hideChrome();

// ---- sound and music toggles -----------------------------------------------

const soundBtn = $("simcity-sound");
const musicBtn = $("simcity-music");

function updateSoundButton() {
  soundBtn.textContent = soundOn ? "\u{1F50A}" : "\u{1F507}";
  soundBtn.title = soundOn ? "Sound effects on" : "Sound effects off";
  soundBtn.classList.toggle("simcity-sound-on", soundOn);
}

function updateMusicButton() {
  musicBtn.textContent = "\u266B";
  musicBtn.title = musicOn ? "Music on" : "Music off";
  musicBtn.classList.toggle("simcity-sound-on", musicOn);
}

soundBtn.addEventListener("click", () => {
  ensureAudio();
  soundOn = !soundOn;
  if (soundOn) {
    loadSounds().catch(() => {
      announce("Could not load the sounds.", true);
      updateBars();
    });
  }
  updateSoundButton();
});

musicBtn.addEventListener("click", () => {
  musicOn = !musicOn;
  if (musicOn) {
    startMusic().catch((err) => {
      console.error("simcity: the tune failed to play", err);
      musicOn = false;
      updateMusicButton();
      announce("Could not load the music.", true);
      updateBars();
    });
  } else {
    stopMusic();
  }
  updateMusicButton();
});

// ---- reload ----------------------------------------------------------------

$("simcity-reload").addEventListener("click", () => {
  loadCityAt(cityIndex);
});

// ---- fullscreen ------------------------------------------------------------

// Safari tints its own toolbars from <meta name="theme-color">, falling back
// to the page background.  Neither is the pinned embed, so hand it black while
// the map owns the screen and put back exactly what was there on the way out.
let addedThemeColor = null;   // the tag we added, if we added one
let priorThemeColor = null;   // what an existing tag said before we touched it

function darkenBrowserChrome(on) {
  let meta = document.querySelector('meta[name="theme-color"]');
  if (on) {
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.appendChild(meta);
      addedThemeColor = meta;
    } else if (priorThemeColor === null) {
      priorThemeColor = meta.content;
    }
    meta.content = "#000000";
  } else if (addedThemeColor) {
    addedThemeColor.remove();
    addedThemeColor = null;
  } else if (meta && priorThemeColor !== null) {
    meta.content = priorThemeColor;
    priorThemeColor = null;
  }
}

function setPseudoFullscreen(on) {
  pseudoFullscreen = on;
  $("simcity-embed").classList.toggle("simcity-pseudo-fullscreen", on);
  // Stop the article scrolling behind the pinned embed.
  document.documentElement.classList.toggle("simcity-fullscreen-lock", on);
  darkenBrowserChrome(on);
  updateZoomClasses();
  resizeCanvas();
  frame();
  showChrome(false);
}

$("simcity-fullscreen").addEventListener("click", () => {
  if (pseudoFullscreen) {
    setPseudoFullscreen(false);
    return;
  }
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    return;
  }
  const el = $("simcity-embed");
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!req) {
    setPseudoFullscreen(true);          // iPhone Safari: no API at all
    return;
  }
  // Android Chrome resolves; anything that refuses falls back rather than
  // leaving the button dead.
  Promise.resolve(req.call(el)).catch(() => setPseudoFullscreen(true));
});

// Escape leaves real fullscreen by itself; the faked one needs handling.
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && pseudoFullscreen) setPseudoFullscreen(false);
});

// iOS Safari ignores touch-action for pinch; swallow its gesture events.
embedEl.addEventListener("gesturestart", (e) => e.preventDefault());
embedEl.addEventListener("gesturechange", (e) => e.preventDefault());
// Audio needs a user gesture; any first interaction unlocks the context.
embedEl.addEventListener("pointerdown", () => ensureAudio(), { once: true });

// ---- pan and zoom ----------------------------------------------------------

// One wheel notch is one quarter-step rung, anchored at the cursor; the map
// screen captures the wheel at every zoom level, except over the controls,
// and leaves Ctrl/Cmd+wheel alone.  Wheel up (deltaY < 0) zooms in, the way
// every other map on the web does.
let wheelAccum = 0;
const WHEEL_GUARD = ".simcity-zoombar, .simcity-topbar, .simcity-mapbar, .simcity-legend";

function screenPoint(clientX, clientY) {
  const rect = screenEl.getBoundingClientRect();
  return [clientX - rect.left - screenEl.clientLeft,
          clientY - rect.top - screenEl.clientTop];
}

function zoomStep(direction, cx, cy) {
  const base = isFitted() ? fitZoom() : zoom;
  setZoom(base * Math.pow(ZOOM_STEP, direction), cx, cy);
}

function setZoom(z, cx, cy, snap = true) {
  const fit = fitZoom();
  if (snap) {
    // Snap to the multiplicative ladder anchored at the fitted view, so
    // repeated presses land on the same rungs however you arrived at them.
    const rung = Math.max(0, Math.round(Math.log(z / fit) / Math.log(ZOOM_STEP)));
    z = fit * Math.pow(ZOOM_STEP, rung);
  }
  z = Math.max(fit, Math.min(zoomCeiling(), z));
  if (Math.abs(z - zoom) < 1e-9) return;
  let worldX;
  let worldY;
  let screenX;
  let screenY;
  if (isFitted()) {
    // The fitted canvas is CSS-scaled and centered, which fullscreen
    // letterboxes; map the cursor through its displayed box so zooming
    // lands on the same map point the reader pointed at.
    const screenRect = screenEl.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    const displayW = canvasRect.width || canvas.clientWidth || 1;
    const displayH = canvasRect.height || canvas.clientHeight || 1;
    const canvasX = cx - (canvasRect.left - screenRect.left - screenEl.clientLeft);
    const canvasY = cy - (canvasRect.top - screenRect.top - screenEl.clientTop);
    worldX = Math.min(Math.max(canvasX, 0), displayW) / displayW
           * WORLD_W * TILE_W;
    worldY = Math.min(Math.max(canvasY, 0), displayH) / displayH
           * WORLD_H * TILE_H;
    screenX = cx;
    screenY = cy;
  } else {
    const s = scale * zoom;
    worldX = (cx + viewX) / s;
    worldY = (cy + viewY) / s;
    screenX = cx;
    screenY = cy;
  }
  zoom = z;
  if (isFitted()) {
    viewX = viewY = 0;
  } else {
    const s = scale * z;
    viewX = snap ? Math.round(worldX * s - screenX) : worldX * s - screenX;
    viewY = snap ? Math.round(worldY * s - screenY) : worldY * s - screenY;
  }
  updateZoomClasses();
  resizeCanvas();
  frame();
}

screenEl.addEventListener("wheel", (e) => {
  if (e.ctrlKey || e.metaKey) return;
  if (e.target instanceof Element && e.target.closest(WHEEL_GUARD)) return;
  let d = e.deltaY;
  if (e.deltaMode === 1) d *= 33;
  else if (e.deltaMode === 2) d *= 100;
  e.preventDefault();
  wheelAccum -= d / 100;
  const steps = Math.round(wheelAccum);
  if (steps !== 0) {
    wheelAccum -= steps;
    const [cx, cy] = screenPoint(e.clientX, e.clientY);
    zoomStep(steps, cx, cy);
  }
}, { passive: false });

canvas.addEventListener("dblclick", (e) => {
  if (!isFitted()) {
    setZoom(fitZoom(), 0, 0);
    return;
  }
  const [cx, cy] = screenPoint(e.clientX, e.clientY);
  setZoom(fitZoom() * Math.pow(ZOOM_STEP, 4), cx, cy);
});

// Zoom buttons (fallback for touch screens without multitouch).
$("simcity-zoomin").addEventListener("click", () => {
  zoomStep(1, screenEl.clientWidth / 2, screenEl.clientHeight / 2);
});
$("simcity-zoomout").addEventListener("click", () => {
  zoomStep(-1, screenEl.clientWidth / 2, screenEl.clientHeight / 2);
});

// One finger pans, two pinch-zoom continuously about the midpoint, snapped to
// the nearest rung on release.
const pointers = new Map();
let panning = false;
let pinchStart = null;

canvas.addEventListener("pointerdown", (e) => {
  if (e.button === 1 || e.button === 2) e.preventDefault();
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const [cx, cy] = screenPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
    pinchStart = {
      dist: Math.hypot(a.x - b.x, a.y - b.y),
      zoom: isFitted() ? fitZoom() : zoom,
      cx,
      cy,
    };
    panning = false;
    canvas.classList.remove("simcity-grabbing");
  } else if (pointers.size === 1 && !isFitted()) {
    panning = true;
    canvas.classList.add("simcity-grabbing");
  }
});

canvas.addEventListener("pointermove", (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x;
  const dy = e.clientY - p.y;
  p.x = e.clientX;
  p.y = e.clientY;
  if (pointers.size === 2 && pinchStart && pinchStart.dist > 0) {
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    setZoom(pinchStart.zoom * dist / pinchStart.dist,
            pinchStart.cx, pinchStart.cy, false);
  } else if (panning) {
    viewX -= dx;
    viewY -= dy;
    clampView();
    frame();
  }
});

function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pinchStart && pointers.size < 2) {
    // Snap to the nearest rung, anchored at the remaining finger or the lift.
    const [a] = [...pointers.values()];
    const [cx, cy] = screenPoint(a ? a.x : e.clientX, a ? a.y : e.clientY);
    setZoom(isFitted() ? fitZoom() : zoom, cx, cy, true);
    pinchStart = null;
  }
  if (pointers.size === 0) {
    panning = false;
    canvas.classList.remove("simcity-grabbing");
  } else if (pointers.size === 1 && !isFitted()) {
    panning = true;
  }
}

canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

// ---- keyboard --------------------------------------------------------------

window.addEventListener("keydown", (e) => {
  if (e.target !== document.body) return;
  // Leave the browser's own chords alone -- Ctrl-1 switches tabs.
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === "Space") {
    e.preventDefault();
    togglePause();
  } else if (e.key.length === 1 && e.key >= "0" && e.key <= "8") {
    // A digit picks its slider position: 0 is Pause, 8 the fastest.  The
    // slider stops at 8, so the digits do too.
    e.preventDefault();
    selectSpeed(Number(e.key));
  } else if (!isFitted() && PANS[e.code]) {
    e.preventDefault();
    viewX += PANS[e.code][0];
    viewY += PANS[e.code][1];
    clampView();
    frame();
  }
});

// ---- opening view ----------------------------------------------------------
//
// A score city is a diamond about thirty tiles across on a map of twelve
// thousand tiles, so the zoom-1 fit renders it a thumbnail. Open the page part
// way up the zoom ladder and centred on the zoned area, so the first thing a
// reader sees is the city at something like its own pixel size.
//
// FIRST LOAD ONLY. After this the camera belongs to the reader: loadCityAt
// deliberately keeps zoom and pan across a city change, and re-centring on
// every switch would fight whoever is panning around comparing two of them.
// Frame a fixed number of TILES, not a fixed magnification.  Tiles across is
// viewportWidth / (TILE_W * scale * zoom), so a constant zoom shows a
// different amount of city on every screen: at 2.5 a 660px article column got
// 33 tiles and a 350px phone got 17.  Solving for the zoom that yields
// OPENING_TILES makes both land on the same view.  One step wider than the
// original 30-tile opening starts the reader further out.
const OPENING_TILES = 30 * ZOOM_STEP;

function openingZoom() {
  const w = $("simcity-screen").clientWidth || window.innerWidth;
  // scale is whatever the last resizeCanvas() settled on.
  const z = w / (OPENING_TILES * TILE_W * scale);
  return Math.max(fitZoom(), Math.min(zoomCeiling(), z));
}

// The bounding box of the zone anchors, which is where the city is; a map with
// no zones at all falls back to the middle.
function zonedCentre(map) {
  let x0 = WORLD_W, y0 = WORLD_H, x1 = -1, y1 = -1;
  for (let x = 0; x < WORLD_W; x++) {
    for (let y = 0; y < WORLD_H; y++) {
      if (map[x * WORLD_H + y] & 0x400) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return { x: WORLD_W / 2, y: WORLD_H / 2 };
  return { x: (x0 + x1 + 1) / 2, y: (y0 + y1 + 1) / 2 };
}

// Not setZoom(): that anchors the zoom at a point on SCREEN, and what is
// wanted here is a point on the MAP put in the middle of the viewport.
function openCentredOnCity() {
  const z = openingZoom();
  if (z <= fitZoom() * (1 + 1e-9)) return;
  const centre = zonedCentre(mapView());
  zoom = z;
  // Classes first, then the resize: the viewport is measured from the element
  // the zoomed class sizes.
  updateZoomClasses();
  resizeCanvas();
  const s = scale * zoom;
  viewX = centre.x * TILE_W * s - viewport.w / 2;
  viewY = centre.y * TILE_H * s - viewport.h / 2;
  clampView();
  frame();
}

// ---- init ------------------------------------------------------------------

$("simcity-cityname").textContent = cityName();
paintTax();

try {
  await loadArt();
  updateSoundButton();
  updateMusicButton();
  // From the sim speed, not the markup: a cached page can carry a stale value.
  speedSlider.value = speedVal;
  await loadCityAt(cityIndex);
  openCentredOnCity();
} catch (e) {
  setStatus("Embed error: " + e.message);
}
