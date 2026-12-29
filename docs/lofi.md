# Lofi station

The dashboard can play the weather as generative music, in two modes. Pick
one and press **Play the weather**. Code:
[`dashboard/lofi.js`](../dashboard/lofi.js).

Everything is synthesized in the browser with Web Audio: no samples, no
libraries, and nothing extra running on the Pi or the station.

## Ambient

After Ben Jordan's ZOIA patch *Skating Alone*, as described by this project's
owner, plus a third voice. The voices tick at 35, 38 and 62 BPM. On every tick
a voice rolls the dice; if it plays, the note is a random one from its range of
the minor pentatonic scale, into a ten-second reverb. The tempos drift past
each other and line up once a minute. It uses only current conditions, not the
history.

| Voice | Sound | Range | Chance of playing on a tick |
| ----- | ----- | ----- | --------------------------- |
| 35 BPM | Soft electric piano, slightly left | Two octaves, lowest | Average wind: 35% in still air to 85% at 30 km/h |
| 38 BPM | A tone that swells in, slightly right | Two octaves, a little higher | Gusts: 35% to 85% at 50 km/h |
| 62 BPM | Small, quiet bell | One octave, high | Pressure: 15% at 1030 hPa up to 45% at 1000 hPa |

Temperature raises all the notes, by up to an octave at 35 °C. With a missing
value, the chance is 50% (30% for the bell), or the rise is half.

## Lofi beats

Chords, bass and drums, with the last 24 hours as the melody: one reading per
beat, so a day takes four to five minutes and then repeats.

- Temperature draws the contour, from the day's low to its high. Average wind
  makes the tune leap upwards, and gusts play it louder.
- A note plays when the pitch changes. A steady signal rests, with a note
  every third beat so a still day isn't silent.
- A reading with rain adds an echoing note an octave up.
- A gap in the readings or a missing temperature is a rest.
- Chance varies the performance, separately in each browser, so the day's tune
  is recognizable but no two passes or listeners match. Melody notes sometimes
  drop out, jump an octave or gain a harmony. A related chord sometimes stands
  in for bars 2 to 4, and voicings change. Drums get fills, missing kicks and
  the occasional silent bar. The odds are in `playMelody()` and `pickBar()`.
- Drums are turned down from 22:00 to 06:00 station time.

## Shared by the modes

| Measurement | Drives | Missing or flagged |
| ----------- | ------ | ------------------ |
| Wind direction | Key: the compass laid over the circle of fifths, so a small shift moves to a related key (N is C, E is A). Also where the wind noise sits, left or right | C, centred (also in calm air) |
| Sea-level pressure | Beats: major from 1018 hPa, minor below 1009 hPa, dorian between | Dorian |
| Temperature | Beats: tempo, 58 BPM at 0 °C to 82 BPM at 35 °C | 70 BPM |
| Humidity | More reverb and a darker tone as it rises | Halfway |
| Wind speed and gusts | Wind noise level and swells, and tape wobble | None |
| Rain in the last hour | A soft, low wash, loudest at 8 mm | None |
| Air quality (AQI) | Tape distortion and crackle | Clean |

New readings take effect every few bars, so the music never lurches
mid-phrase. When data is stale or the server is unreachable, it keeps playing
the last data received, like the rest of the page. Without any
history, Beats plays its chords and drums alone.

While it plays, the bars under the controls show the sound's spectrum, bass on
the left. They stay hidden if the system asks for reduced motion.

The mapping is in `lofiSettings()` and `lofiMelody()`; levels are in `LOFI_MODES` and `applySettings()`.
