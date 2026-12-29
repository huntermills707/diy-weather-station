"use strict";
// Lofi station (docs/lofi.md): generative music played from the weather.
// Two modes share one set of tape, reverb, wind and rain effects:
//   ambient  three slow voices playing random notes by chance
//   beats    chords, bass and drums, with the last 24 hours as the melody
// Everything is synthesized with Web Audio: no samples, no libraries.
//
// Loaded before app.js, which calls startLofi() and renderLofi(). Uses app.js's
// state, getJson, convert, unitOf, fixed, fmtTime, UNIT_SYSTEMS and
// CALM_KMH at call time.

const LOFI_NOTES = ["C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
// reverb: seconds of tail. wet: reverb level in dry and in humid air.
const LOFI_MODES = {
  ambient: {
    reverb: 10, wet: [1, 1.3], crackle: 0.05, history: false,
    note: "Three voices tick at 35, 38 and 62 BPM, from low to high. On each tick a voice may play a random note from the scale. The weather sets the odds, the key, and the space around them.",
  },
  beats: {
    reverb: 3.5, wet: [0.12, 0.42], crackle: 0.16, history: true,
    note: "The melody is the last 24 hours, one reading per beat: temperature draws the tune, wind makes it leap, and missing readings are rests. Chance varies the notes, chords and drums, so no two listeners hear the same performance.",
  },
};
// Ambient: the tempos drift past each other and only line up once a minute.
const LOFI_BPM = [35, 38, 62];
// Each voice's lowest note, in scale steps above C2 (five to an octave), and how
// many steps it ranges over.
const LOFI_REGISTERS = [[2, 11], [5, 11], [15, 6]];
const LOFI_PENTATONIC = [0, 3, 5, 7, 10]; // minor pentatonic
// Four one-bar chords per mood, as [semitones above the key, chord tones], and
// the five-note scale the melody is held to, so no reading can sound wrong.
// swaps are related chords that sometimes stand in for bars 2 to 4.
const LOFI_MOODS = {
  bright: {
    label: "major",
    chords: [[0, [4, 7, 11, 14]], [9, [3, 7, 10, 14]], [5, [4, 7, 11, 14]], [7, [5, 9, 10, 14]]],
    swaps: [null, [4, [3, 7, 10, 12]], [2, [3, 7, 10, 14]], [7, [4, 7, 10, 14]]],
    scale: [0, 2, 4, 7, 9],
  },
  mellow: {
    label: "dorian",
    chords: [[0, [3, 7, 10, 14]], [5, [4, 7, 10, 14]], [10, [4, 7, 11, 14]], [5, [4, 7, 10, 14]]],
    swaps: [null, [2, [3, 7, 10, 12]], [7, [3, 7, 10, 12]], [3, [4, 7, 11, 14]]],
    scale: [0, 3, 5, 7, 10],
  },
  dark: {
    label: "minor",
    chords: [[0, [3, 7, 10, 14]], [8, [4, 7, 11, 14]], [5, [3, 7, 10, 14]], [7, [3, 7, 10, 12]]],
    swaps: [null, [3, [4, 7, 11, 14]], [2, [3, 6, 10, 12]], [10, [4, 7, 10, 14]]],
    scale: [0, 3, 5, 7, 10],
  },
};
const LOFI_SERIES_EVERY_MS = 5 * 60e3;
// Schedule this far ahead, so a slow timer in a background tab isn't heard.
const LOFI_LOOKAHEAD_S = 1.5;

const lofi = { player: null, volume: 0.7, mode: "beats" };

// ---- Weather to music --------------------------------------------------------

function unit(value, lo, hi) {
  return Math.min(1, Math.max(0, (value - lo) / (hi - lo)));
}

// The musical settings for a /api/current response. A missing or flagged value
// gets a neutral setting, never a guess at the weather.
function lofiSettings(data) {
  const r = data && data.reading;
  // The prefixes are the server's quality flags (docs/data-quality.md).
  const valid = (name, prefix) =>
    !r || r[name] == null || r.quality.some((flag) => flag.startsWith(prefix)) ? null : r[name];
  const temp = valid("temp_c", "temp_");
  const humidity = valid("rh_pct", "rh_");
  const wind = valid("wind_avg_kmh", "wind_");
  const gust = valid("wind_peak_kmh", "gust_");
  const direction = wind != null && wind >= CALM_KMH ? r.wind_dir_deg : null;
  const pressure = r && data.derived ? data.derived.sea_level_hpa : null;
  const aqi = r && data.derived ? data.derived.aqi : null;
  const rain = data ? data.rain.last_hour_mm : 0;
  const hour = data
    ? Number(
        new Intl.DateTimeFormat("en-US", {
          hour: "numeric", hourCycle: "h23", timeZone: data.timezone,
        }).format(new Date(data.now)),
      )
    : 12;

  let mood = "mellow";
  if (pressure != null && pressure >= 1018) mood = "bright";
  if (pressure != null && pressure < 1009) mood = "dark";
  return {
    temp, humidity, wind, gust, direction, pressure, aqi, rain, mood,
    // The compass laid over the circle of fifths: a small wind shift moves to
    // a closely related key.
    key: direction == null ? 0 : ((Math.round(direction / 30) % 12) * 7) % 12,
    bpm: Math.round(58 + 24 * (temp == null ? 0.5 : unit(temp, 0, 35))),
    // Scale steps to raise the notes by: up to an octave.
    lift: Math.round(5 * (temp == null ? 0.5 : unit(temp, 0, 35))),
    // How likely each voice is to play on a tick.
    chances: [
      wind == null ? 0.5 : 0.35 + 0.5 * unit(wind, 0, 30),
      gust == null ? 0.5 : 0.35 + 0.5 * unit(gust, 0, 50),
      // The fast, high voice is sparser; low pressure stirs it up.
      pressure == null ? 0.3 : 0.45 - 0.3 * unit(pressure, 1000, 1030),
    ],
    night: hour >= 22 || hour < 6,
    wetness: humidity == null ? 0.5 : unit(humidity, 20, 100),
    breeze: wind == null ? 0 : unit(wind, 0, 40),
    gustiness: gust == null ? 0 : unit(gust, 0, 60),
    pan: direction == null ? 0 : 0.7 * Math.sin((direction * Math.PI) / 180),
    grit: aqi == null ? 0 : unit(aqi, 0, 200),
    rainfall: rain > 0 ? 0.3 + 0.7 * unit(rain, 0, 8) : 0,
  };
}

// The melody: temperature draws the contour over the day and the wind makes it
// leap. A gap in the readings, or a missing value, is a rest (null).
function lofiMelody(points) {
  const temps = points.map((p) => p.temp_c).filter((v) => v != null);
  const lo = Math.min(...temps);
  const span = Math.max(1, Math.max(...temps) - lo);
  return points.map((p) => {
    if (p.temp_c == null) return null;
    return {
      degree: Math.round((6 * (p.temp_c - lo)) / span + 5 * unit(p.wind_avg_kmh ?? 0, 0, 30)),
      velocity: 0.45 + 0.55 * unit(p.wind_peak_kmh ?? 0, 0, 50),
      rain: p.rain_mm > 0,
    };
  });
}

// ---- Synthesizer -------------------------------------------------------------

function noiseBuffer(ctx, seconds, sample) {
  const buffer = ctx.createBuffer(2, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) data[i] = sample(i / data.length, i);
  }
  return buffer;
}

// Builds the instruments on an audio context. schedule(until) queues notes up to
// that context time; getSettings() is read again every few bars, so a new
// reading changes the music on a musical boundary.
function createLofi(ctx, getSettings, mode) {
  const config = LOFI_MODES[mode];
  const white = () => Math.random() * 2 - 1;
  const noise = noiseBuffer(ctx, 3, white);
  // Sparse clicks with a little hiss: the vinyl.
  const dust = noiseBuffer(ctx, 7, () => (Math.random() < 0.00012 ? white() : white() * 0.006));

  function gain(value, ...outputs) {
    const node = ctx.createGain();
    node.gain.value = value;
    for (const output of outputs) node.connect(output);
    return node;
  }
  function filter(type, frequency, q, output) {
    const node = ctx.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    node.connect(output);
    return node;
  }
  function loop(buffer, output) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(output);
    source.start();
  }
  function lfo(frequency, depth, param) {
    const osc = ctx.createOscillator();
    osc.frequency.value = frequency;
    const amount = gain(depth, param);
    osc.connect(amount);
    osc.start();
    return amount.gain;
  }

  // Signal path: instruments -> tone -> tape (wow, flutter, grit) -> limiter.
  const master = gain(0, ctx.destination);
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -14;
  limiter.ratio.value = 6;
  limiter.connect(master);
  const crush = ctx.createWaveShaper();
  crush.curve = Float32Array.from({ length: 1025 }, (_, i) => Math.tanh((i / 512 - 1) * 9) * 0.35);
  crush.connect(limiter);
  const grit = gain(0, crush);
  const tape = ctx.createDelay(0.1);
  tape.delayTime.value = 0.03;
  tape.connect(limiter);
  tape.connect(grit);
  const wow = lfo(0.45, 0.0012, tape.delayTime);
  lfo(6.3, 0.00006, tape.delayTime);
  const tone = filter("lowpass", 4000, 0.4, tape);

  const reverb = ctx.createConvolver();
  reverb.buffer = noiseBuffer(ctx, config.reverb, (t) => white() * Math.exp(-6.9 * t));
  const wet = gain(config.wet[0], tape);
  reverb.connect(wet);
  // Ambient is mostly reverb, with a little of the dry note in front.
  const music = gain(1, gain(mode === "ambient" ? 0.35 : 1, tone), filter("lowpass", 3200, 0.3, reverb));
  const panned = (pan) => {
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    panner.connect(music);
    return panner;
  };
  const ambientOut = [-0.35, 0.35, 0.1].map(panned);
  const echo = ctx.createDelay(2);
  const echoOut = gain(0.38, echo, music);
  echo.connect(echoOut);

  const drums = gain(0.8, tone);
  const crackle = gain(config.crackle, limiter);
  loop(dust, crackle);
  const windPan = ctx.createStereoPanner();
  windPan.connect(limiter);
  const windGain = gain(0, windPan);
  const windSwell = lfo(0.11, 0, windGain.gain);
  const windTone = filter("bandpass", 420, 0.9, windGain);
  lfo(0.07, 180, windTone.frequency);
  loop(noise, windTone);
  // Rain is a soft low wash. No separate drops: they were distracting.
  const rainBed = gain(0, limiter);
  loop(noise, filter("lowpass", 700, 0.3, rainBed));

  const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

  function envelope(time, peak, attack, decay, output) {
    const node = gain(0, output);
    node.gain.setValueAtTime(0, time);
    node.gain.linearRampToValueAtTime(peak, time + attack);
    node.gain.setTargetAtTime(0, time + attack, decay / 4);
    return node;
  }
  function tonePlay(type, frequency, time, length, output, detune = 0) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, time);
    osc.detune.value = detune;
    osc.connect(output);
    osc.start(time);
    osc.stop(time + length);
    return osc;
  }
  // Electric piano: a sine with a quickly fading FM bark.
  function keys(midi, time, velocity, length, output) {
    const out = envelope(time, velocity, 0.006, length, output);
    const carrier = tonePlay("sine", hz(midi), time, length * 1.5, out);
    const bark = envelope(time, hz(midi) * 1.4 * velocity * 4, 0.002, length * 0.4, carrier.frequency);
    tonePlay("sine", hz(midi) * 2, time, length * 1.5, bark, 4);
  }
  function pad(midi, time, length) {
    const out = gain(0, music);
    out.gain.setValueAtTime(0, time);
    out.gain.linearRampToValueAtTime(0.022, time + length * 0.45);
    out.gain.linearRampToValueAtTime(0, time + length * 1.4);
    const soft = filter("lowpass", 900, 0.5, out);
    tonePlay("sawtooth", hz(midi), time, length * 1.45, soft, -7);
    tonePlay("sawtooth", hz(midi), time, length * 1.45, soft, 7);
  }
  function hit(type, frequency, time, peak, decay, output) {
    const source = ctx.createBufferSource();
    source.buffer = noise;
    source.connect(filter(type, frequency, 0.8, envelope(time, peak, 0.001, decay, output)));
    source.start(time, Math.random() * 2, decay * 2);
  }
  function kick(time, velocity) {
    const osc = tonePlay("sine", 115, time, 0.5, envelope(time, velocity, 0.003, 0.3, drums));
    osc.frequency.exponentialRampToValueAtTime(46, time + 0.09);
  }
  // Voice 0 is a struck electric piano, voice 1 a soft tone that swells in, and
  // voice 2 a small, quiet bell.
  function ambientNote(voice, midi, time, velocity) {
    if (voice === 0) {
      const out = envelope(time, 0.2 * velocity, 0.012, 3.5, ambientOut[0]);
      const carrier = tonePlay("sine", hz(midi), time, 6, out);
      const bark = envelope(time, hz(midi) * 0.8 * velocity, 0.004, 1, carrier.frequency);
      tonePlay("sine", hz(midi) * 2, time, 6, bark, 4);
    } else if (voice === 2) {
      tonePlay("sine", hz(midi), time, 5, envelope(time, 0.06 * velocity, 0.008, 2.5, ambientOut[2]));
      tonePlay("sine", hz(midi) * 2.76, time, 1, envelope(time, 0.01 * velocity, 0.004, 0.4, ambientOut[2]));
    } else {
      const out = envelope(time, 0.16 * velocity, 0.35, 4, ambientOut[1]);
      tonePlay("triangle", hz(midi), time, 7, out, -4);
      tonePlay("sine", hz(midi), time, 7, out, 4);
    }
  }

  const engine = {
    master, output: limiter, settings: null, melody: [], onBeat: null, onNote: null, step: 0, beat: 0,
  };
  // Each clock is { time, tick }; tick() plays at clock.time and returns the
  // seconds to the next tick.
  const start = ctx.currentTime + 0.1;
  const clocks = {
    ambient: () => LOFI_BPM.map((bpm, voice) => ({ time: start, tick: ambientTick(voice, 60 / bpm) })),
    beats: () => [{ time: start, tick: beatsTick }],
  }[mode]();
  let lastDegree = null;
  let resting = 0;
  let bar = null; // Beats: this bar's chord and drum pattern, from pickBar()
  const chance = (p) => Math.random() < p;

  function applySettings(time) {
    const s = getSettings();
    engine.settings = s;
    const glide = (param, value) => param.setTargetAtTime(value, time, 1.2);
    glide(tone.frequency, 5200 - 3200 * s.wetness);
    glide(wet.gain, config.wet[0] + (config.wet[1] - config.wet[0]) * s.wetness);
    glide(wow, 0.0009 + 0.0016 * s.gustiness);
    glide(grit.gain, 0.2 * s.grit);
    glide(crackle.gain, config.crackle + 0.3 * s.grit);
    glide(windGain.gain, 0.16 * s.breeze);
    glide(windSwell, 0.13 * s.breeze * s.gustiness);
    glide(windPan.pan, s.pan);
    glide(rainBed.gain, 0.03 * s.rainfall);
    glide(drums.gain, s.night ? 0.35 : 0.8);
    echo.delayTime.setValueAtTime(45 / s.bpm, time);
  }

  function ambientTick(voice, period) {
    let ticks = 0;
    return (time) => {
      if (voice === 0 && ticks % 8 === 0) applySettings(time);
      const s = engine.settings;
      // The first tick always plays, so pressing play is never met with silence.
      if (ticks++ === 0 || Math.random() < s.chances[voice]) {
        const [low, range] = LOFI_REGISTERS[voice];
        const degree = low + s.lift + Math.floor(Math.random() * range);
        const midi = 36 + s.key - (s.key > 6 ? 12 : 0) + 12 * Math.floor(degree / 5) + LOFI_PENTATONIC[degree % 5];
        ambientNote(voice, midi, time, 0.6 + 0.4 * Math.random());
        if (engine.onNote) engine.onNote(voice, midi, time);
      }
      return period;
    };
  }

  function playMelody(time, mood, key) {
    const count = engine.melody.length;
    if (!count) return;
    const index = engine.beat++ % count;
    const note = engine.melody[index];
    if (engine.onBeat) engine.onBeat(index, time);
    if (!note) return;
    // Like a plant synth, it is change that plays: a steady signal rests, with
    // an occasional note so a still day isn't silent.
    if (note.degree === lastDegree && ++resting < 3) return;
    resting = 0;
    lastDegree = note.degree;
    if (chance(0.12)) return;
    const { scale } = LOFI_MOODS[mood];
    const pitch = (degree) => 60 + key + 12 * Math.floor(degree / 5) + scale[degree % 5] - (key > 6 ? 12 : 0);
    // Low notes jump up an octave and high ones down, to stay in range.
    const midi = pitch(note.degree) + (chance(0.12) ? (note.degree < 5 ? 12 : -12) : 0);
    const late = Math.random() * 0.03;
    keys(midi, time + late, 0.11 * note.velocity, 1.6, music);
    keys(midi, time + late, 0.05 * note.velocity, 1.2, echo);
    if (chance(0.2)) keys(pitch(note.degree + 2), time + late + 0.02, 0.05 * note.velocity, 1.4, music);
    // A reading with rain adds an octave sparkle.
    if (note.rain) keys(midi + 12, time + 30 / engine.settings.bpm, 0.035, 1, echo);
  }

  // Rolls the dice for one bar, so every pass and every listener differ.
  function pickBar(index, { mood, key }) {
    const { chords, swaps } = LOFI_MOODS[mood];
    const place = index % 4;
    const [root, tones] = swaps[place] && chance(0.25) ? swaps[place] : chords[place];
    // Fold every chord into the same octave, so the changes move by small steps.
    const chord = tones.map((t) => 52 + ((((key + root + t - 52) % 12) + 12) % 12)).sort((a, b) => a - b);
    if (chance(0.35)) chord.push(chord.shift() + 12);
    return {
      chord,
      bass: 33 + ((key + root + 3) % 12),
      strum: 0.01 + 0.035 * Math.random(),
      answer: chance(index % 2 ? 0.8 : 0.2), // a second, softer chord
      drums: index >= 2 && !chance(0.08),
      secondKick: chance(0.85),
      ghost: chance(0.2),
      fill: place === 3 && chance(0.5),
    };
  }

  function beatsTick(time) {
    const eighth = engine.step % 8;
    const index = Math.floor(engine.step / 8);
    if (engine.step % 64 === 0) applySettings(time);
    const s = engine.settings;
    const eighthS = 30 / s.bpm;
    if (eighth === 0) {
      bar = pickBar(index, s);
      bar.chord.forEach((midi, i) => {
        pad(midi, time, eighthS * 8);
        keys(midi, time + i * bar.strum, 0.075, 2.6, music);
      });
    }
    if (eighth === 5 && bar.answer) bar.chord.slice(1).forEach((midi) => keys(midi, time, 0.04, 1.2, music));
    if (eighth === 0 || eighth === 5) {
      const out = envelope(time, eighth ? 0.13 : 0.2, 0.02, eighthS * 4, tone);
      tonePlay("triangle", hz(bar.bass), time, eighthS * 5, out);
    }
    if (bar.drums) {
      const swung = eighth % 2 ? time + eighthS * 0.18 : time;
      const snare = (at, peak) => hit("bandpass", 1500, at + 0.012, peak, 0.2, drums);
      if (eighth === 0 || (eighth === 5 && bar.secondKick)) kick(swung, eighth ? 0.3 : 0.42);
      if (eighth === 2 || eighth === 6) snare(time, 0.3);
      if (eighth === 3 && bar.ghost) snare(swung, 0.08);
      if (eighth === 7 && bar.fill) [0.1, 0.16, 0.22].forEach((peak, i) => snare(time + (i * eighthS) / 3, peak));
      hit("highpass", 6500, swung, eighth % 2 ? 0.05 : 0.09, 0.05, drums);
    }
    // Two bars of chords alone before the beat and the melody come in.
    if (index >= 2 && eighth % 2 === 0) playMelody(time, s.mood, s.key);
    engine.step++;
    return eighthS;
  }

  engine.schedule = (until) => {
    // After a suspend (a phone call, a sleeping laptop), carry on from now.
    const late = ctx.currentTime - Math.min(...clocks.map((clock) => clock.time));
    if (late > 0) for (const clock of clocks) clock.time += late + 0.05;
    for (;;) {
      const next = clocks.reduce((a, b) => (b.time < a.time ? b : a));
      if (next.time >= until) return;
      next.time += next.tick(next.time);
    }
  };
  return engine;
}

// ---- Player and controls -------------------------------------------------------

async function loadLofiSeries(player) {
  try {
    const series = await getJson("/api/series");
    player.points = series.points;
    player.engine.melody = lofiMelody(series.points);
    player.error = false;
  } catch {
    // Keep the last melody; without one, only the chords and weather play.
    player.error = !player.points.length;
  }
}

function playLofi() {
  const ctx = new AudioContext();
  const mode = lofi.mode;
  const engine = createLofi(ctx, () => lofiSettings(state.current), mode);
  const player = { ctx, engine, mode, points: [], beats: [], queue: [], notes: LOFI_BPM.map(() => "–"), error: false };
  lofi.player = player;
  engine.onBeat = (index, time) => player.beats.push({ point: player.points[index], time });
  engine.onNote = (voice, midi, time) => player.queue.push({ voice, midi, time });
  engine.master.gain.setTargetAtTime(lofi.volume, ctx.currentTime, 0.4);
  const tick = () => {
    engine.schedule(ctx.currentTime + LOFI_LOOKAHEAD_S);
    showLofiStatus(player);
  };
  tick();
  player.timers = [setInterval(tick, 100)];
  startLofiBars(player);
  if (LOFI_MODES[mode].history) {
    player.timers.push(setInterval(() => loadLofiSeries(player), LOFI_SERIES_EVERY_MS));
    loadLofiSeries(player);
  }
  renderLofiButton();
}

function stopLofi() {
  const { ctx, engine, timers } = lofi.player;
  lofi.player = null;
  timers.forEach(clearInterval);
  engine.master.gain.setTargetAtTime(0, ctx.currentTime, 0.12);
  setTimeout(() => ctx.close(), 800);
  document.getElementById("lofi-bars").hidden = true;
  renderLofiButton();
  renderLofi(state.current);
}

function selectLofiMode(mode) {
  lofi.mode = mode;
  document.getElementById("lofi-note").textContent = LOFI_MODES[mode].note;
  if (lofi.player) {
    stopLofi();
    playLofi();
  }
  renderLofi(state.current);
}

function renderLofiButton() {
  const button = document.getElementById("lofi-play");
  button.textContent = lofi.player ? "■ Stop" : "▶ Play the weather";
}

function lofiTitle(s, mode) {
  if (mode === "ambient") return `${LOFI_NOTES[s.key]} minor pentatonic`;
  return `${LOFI_NOTES[s.key]} ${LOFI_MOODS[s.mood].label} · ${s.bpm} BPM`;
}

// What each measurement is doing to the sound.
function renderLofi(data) {
  const list = document.getElementById("lofi-map");
  if (!data || !data.reading) {
    list.replaceChildren();
    return;
  }
  const s = lofiSettings(data);
  const beats = lofi.mode === "beats";
  const show = (value, text) => (value == null ? "—" : text);
  const rows = [
    ["Wind direction", show(s.direction, `${fixed(s.direction, 0)}°`), `key of ${LOFI_NOTES[s.key]}`],
    [
      "Pressure",
      show(s.pressure, `${fixed(convert("pressure", s.pressure), UNIT_SYSTEMS[state.units].pressure.digits)} ${unitOf("pressure")}`),
      beats ? `${LOFI_MOODS[s.mood].label} chords` : `62 BPM voice plays ${Math.round(100 * s.chances[2])}% of its ticks`,
    ],
    ["Temperature", show(s.temp, `${fixed(convert("temp", s.temp), 1)} ${unitOf("temp")}`), beats ? `${s.bpm} BPM` : s.lift > 3 ? "high notes" : s.lift < 2 ? "low notes" : "middle notes"],
    ["Humidity", show(s.humidity, `${fixed(s.humidity, 0)}%`), s.wetness > 0.6 ? "deeper, darker reverb" : s.wetness < 0.3 ? "lighter, brighter reverb" : "medium reverb"],
    ["Wind", show(s.wind, `${fixed(convert("speed", s.wind), 1)} ${unitOf("speed")}`), beats ? (s.breeze > 0.05 ? "wind noise" : "still air") : `35 BPM voice plays ${Math.round(100 * s.chances[0])}% of its ticks`],
    ["Gust", show(s.gust, `${fixed(convert("speed", s.gust), 1)} ${unitOf("speed")}`), beats ? (s.gustiness > 0.2 ? "tape wobble" : "steady tape") : `38 BPM voice plays ${Math.round(100 * s.chances[1])}% of its ticks`],
    ["Rain, last hour", `${fixed(convert("rain", s.rain), UNIT_SYSTEMS[state.units].rain.digits)} ${unitOf("rain")}`, s.rainfall ? "soft rain" : "no rain"],
    ["Air quality", show(s.aqi, `AQI ${s.aqi}`), s.grit > 0.25 ? "gritty tape and crackle" : "clean tape"],
    ...(beats ? [["Time of day", s.night ? "Night" : "Day", s.night ? "drums turned down" : "full drums"]] : []),
  ];
  list.replaceChildren(
    ...rows.map(([name, value, effect]) => {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      const small = document.createElement("small");
      dt.textContent = name;
      small.textContent = effect;
      dd.append(value, small);
      row.append(dt, dd);
      return row;
    }),
  );
  if (!lofi.player) document.getElementById("lofi-status").textContent = lofiTitle(s, lofi.mode);
}

// The visualizer: the sound's spectrum as bars, bass on the left. It listens
// before the volume control, so a low volume doesn't flatten it.
function startLofiBars(player) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = document.getElementById("lofi-bars");
  const pen = canvas.getContext("2d");
  const analyser = player.ctx.createAnalyser();
  analyser.fftSize = 4096;
  analyser.smoothingTimeConstant = 0.86;
  analyser.minDecibels = -85;
  analyser.maxDecibels = -40;
  player.engine.output.connect(analyser);
  const levels = new Uint8Array(analyser.frequencyBinCount);
  const count = 48;
  // Evenly spaced in pitch, from 50 Hz to 2.5 kHz.
  const edges = Array.from({ length: count + 1 }, (_, i) =>
    Math.round((50 * 50 ** (i / count) * analyser.fftSize) / player.ctx.sampleRate));
  canvas.hidden = false;

  const draw = () => {
    if (lofi.player !== player) return;
    requestAnimationFrame(draw);
    const width = Math.round(canvas.clientWidth * devicePixelRatio);
    const height = Math.round(canvas.clientHeight * devicePixelRatio);
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    analyser.getByteFrequencyData(levels);
    pen.clearRect(0, 0, width, height);
    pen.fillStyle = getComputedStyle(canvas).color;
    const slot = width / count;
    const bar = Math.min(slot * 0.6, 8 * devicePixelRatio);
    pen.beginPath();
    for (let i = 0; i < count; i++) {
      const level = Math.max(...levels.subarray(edges[i], Math.max(edges[i] + 1, edges[i + 1]))) / 255;
      const tall = Math.max(Math.min(bar, height), level * height);
      pen.roundRect(i * slot + (slot - bar) / 2, (height - tall) / 2, bar, tall, bar / 2);
    }
    pen.fill();
  };
  draw();
}

function showLofiStatus(player) {
  const now = player.ctx.currentTime;
  while (player.queue.length && player.queue[0].time <= now) {
    const { voice, midi } = player.queue.shift();
    player.notes[voice] = LOFI_NOTES[midi % 12];
  }
  let beat = null;
  while (player.beats.length && player.beats[0].time <= now) beat = player.beats.shift();
  if (beat) player.now = beat.point;
  const text = [lofiTitle(player.engine.settings, player.mode)];
  if (player.mode === "ambient") LOFI_BPM.forEach((bpm, i) => text.push(`${player.notes[i]} at ${bpm} BPM`));
  if (player.error) text.push("no history to play");
  if (player.now) text.push(`playing ${fmtTime.format(new Date(player.now.time))}`);
  const status = document.getElementById("lofi-status");
  if (status.textContent !== text.join(" · ")) status.textContent = text.join(" · ");
}

function startLofi() {
  document.getElementById("lofi-play").addEventListener("click", () => (lofi.player ? stopLofi() : playLofi()));
  const mode = document.getElementById("lofi-mode");
  mode.addEventListener("change", () => selectLofiMode(mode.value));
  // Some browsers restore the last choice on reload.
  selectLofiMode(mode.value);
  document.getElementById("lofi-volume").addEventListener("input", (event) => {
    lofi.volume = Number(event.target.value);
    if (!lofi.player) return;
    const { ctx, engine } = lofi.player;
    engine.master.gain.setTargetAtTime(lofi.volume, ctx.currentTime, 0.05);
  });
}
