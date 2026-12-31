// Sound: the squad's alert tones and your own voice line share one audio context.

/**
 * `settings` is the page's live settings object (`tones`, `alert`). `onLocked(locked)` hears whether a sound option is on
 * while the browser still waits for the first tap or key press.
 */
export function createSound(settings, onLocked) {
  let audio = null;
  let noAudio = false;  // this browser gives no audio at all
  let voice = null;     // the decoded voice line, as a promise
  const down = [() => tone("triangle", 520, 180, 0.6)];
  let missing = ["bricks", "wilhelm"];
  let loadingDown = null;
  let remaining = [];
  let lastDown;

  function show() {
    onLocked((settings.tones || settings.alert) && !noAudio && audio?.state !== "running");
  }

  /** Browsers start audio only inside a click or key press. */
  function unlock() {
    try {
      audio ??= new AudioContext();
    } catch {
      noAudio = true;
      return;
    }
    audio.onstatechange = show;
    if (audio.state !== "running") audio.resume().catch(() => {});
  }

  /** For TEST only: waits up to a second for the audio to start. An alert never waits, so that it is never late. */
  async function resumed(ready) {
    if (!audio) return;
    const started = Promise.all([audio.resume().catch(() => {}), ready]);
    await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 1000))]);
  }

  function start() {
    if (settings.tones || settings.alert) {
      unlock();
      if (settings.tones && audio) loadDown();
      if (settings.alert) loadVoice();
    }
    show();
  }

  function tone(type, from, to, seconds) {
    const begin = audio.currentTime;
    const oscillator = new OscillatorNode(audio, { type, frequency: from });
    const gain = new GainNode(audio, { gain: 0 });
    oscillator.frequency.linearRampToValueAtTime(to, begin + seconds);
    gain.gain.linearRampToValueAtTime(0.25, begin + 0.02);
    gain.gain.linearRampToValueAtTime(0, begin + seconds);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(begin);
    oscillator.stop(begin + seconds);
  }

  async function loadClip(name) {
    const response = await fetch(`sounds/${name}.mp3`);
    if (!response.ok) throw new Error(response.status);
    return audio.decodeAudioData(await response.arrayBuffer());
  }

  function playClip(buffer) {
    const player = new AudioBufferSourceNode(audio, { buffer });
    player.connect(audio.destination);
    player.start();
  }

  // Only add playable clips. A live DOWN never waits for the network and
  // the original arcade tone works even if neither recording loads. The next
  // call asks again for one that did not.
  function loadDown() {
    loadingDown ??= Promise.all(missing.map(async (name) => {
      const buffer = await loadClip(name).catch(() => null);
      if (!buffer) return;
      missing = missing.filter((each) => each !== name);
      down.push(() => playClip(buffer));
    })).then(() => { if (missing.length) loadingDown = null; });
    return loadingDown;
  }

  /** Asks again for the recordings that did not load, if any. While they are on their way nothing more is asked for. */
  function loadMissing() {
    if (missing.length) loadDown();
  }

  // Draw without replacement. Don't repeat across two rounds either.
  function nextDown() {
    if (!remaining.length) remaining = [...down];
    const choices = remaining.filter((play) => play !== lastDown);
    const play = choices[Math.floor(Math.random() * choices.length)] ?? remaining[0];
    remaining.splice(remaining.indexOf(play), 1);
    lastDown = play;
    play();
  }

  /** Resolves to the decoded line, or null when it cannot be had; the next call then tries again. */
  function loadVoice() {
    voice ??= loadClip("low-health").catch(() => (voice = null));
    return voice;
  }

  /** Says the line, and tells whether it could. */
  async function playVoice() {
    if (!audio) return false;
    const line = await loadVoice();
    if (!line || audio.state !== "running") return false;
    playClip(line);
    return true;
  }

  // Sound remembered from last time: the first tap or key anywhere arms it.
  for (const type of ["pointerup", "keydown"]) {
    addEventListener(type, () => {
      if (audio?.state !== "running") start();
      else if (settings.tones) loadMissing();
    });
  }
  show();

  return {
    /** Call after a sound option changed, inside the click that changed it. */
    start,
    playLow() {
      if (settings.tones && audio?.state === "running") tone("sine", 880, 880, 0.18);
    },
    playDown() {
      if (!settings.tones || audio?.state !== "running") return;
      nextDown();
      loadMissing();
    },
    async testDown() {
      unlock();
      if (!audio) return false;
      await resumed(loadDown());
      if (audio.state !== "running") return false;
      nextDown();
      return true;
    },
    playVoice,
    /** The TEST button. @returns {Promise<boolean>} whether the line was played */
    async test() {
      unlock();
      await resumed();
      return playVoice();
    },
  };
}
