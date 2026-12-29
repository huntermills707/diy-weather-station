# Lofi station

The dashboard can play the weather as generative music, in two modes. Pick
one and press **Play the weather**. Code:
[`dashboard/lofi.js`](../dashboard/lofi.js).

Everything is synthesized in the browser with Web Audio: no samples, no
libraries, and nothing extra running on the Pi or the station.

## Ambient

After Ben Jordan's ZOIA patch *Skating Alone*, as described by this project's
owner. Two voices tick at 35 and 38 BPM. On every tick a voice rolls the dice;
if it plays, the note is a random one from two octaves of the minor pentatonic
scale, into a ten-second reverb. The tempos drift past each other and line up
once a minute. It uses only current conditions, not the history.

- Average wind sets the chance that voice 1 (soft electric piano, slightly
  left) plays: 35% in still air to 85% at 30 km/h.
- Gusts set the chance for voice 2 (a tone that swells in, slightly right):
  35% to 85% at 50 km/h.
- Temperature raises the notes, by up to an octave at 35 °C.

A missing value means a 50% chance or half the rise. Pressure has no effect.

## Lofi beats

Chords, bass and drums, with the last 24 hours as the melody: one reading per
beat, so a day takes four to five minutes and then repeats.

- Temperature draws the contour, from the day's low to its high. Average wind
  makes the tune leap upwards, and gusts play it louder.
- A note plays when the pitch changes. A steady signal rests, with a note
  every third beat so a still day isn't silent.
- A reading with rain adds an echoing note an octave up.
- A gap in the readings or a missing temperature is a rest.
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
the last data received, like the rest of the page. In Beats, the
line under the controls is the day's temperature, with a dot on the reading
being played. Without any history, Beats plays its chords and drums alone.

The mapping is in `lofiSettings()` and `lofiMelody()`; levels are in `LOFI_MODES` and `applySettings()`.
