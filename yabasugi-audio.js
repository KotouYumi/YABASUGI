/* Shared playback for bingo and the quiz. */
window.YabasugiAudio = function (definitions, {volume = 1, change = () => {}, error = () => {}} = {}) {
  const Context = window.AudioContext || window.webkitAudioContext;
  let context;
  let gain;
  const clips = new Map(Object.entries(definitions).map(([key, spec]) => {
    const media = new Audio(spec.url);
    media.preload = 'auto';
    media.loop = Boolean(spec.loop);
    return [key, {spec, media, request: 0, playing: false}];
  }));

  function prepare() {
    if (context || !Context) return;
    try {
      context = new Context();
      gain = context.createGain();
      gain.gain.value = volume;
      gain.connect(context.destination);
    } catch {
      context = null;
      return;
    }
    for (const clip of clips.values()) {
      fetch(clip.media.src)
        .then(response => {
          if (!response.ok) throw Error('音声を読み込めません');
          return response.arrayBuffer();
        })
        .then(bytes => context.decodeAudioData(bytes, buffer => {
          clip.buffer = buffer;
          upgradeLoop(clip);
        }, () => {}))
        .catch(() => {});
    }
  }
  function unlock() {
    prepare();
    if (!context || context.state === 'running') return Promise.resolve();
    return context.resume().then(() => clips.forEach(upgradeLoop)).catch(() => {});
  }
  function stop(key) {
    const clip = clips.get(key);
    ++clip.request;
    if (clip.source) {
      clip.source.onended = null;
      clip.source.stop();
      clip.source.disconnect();
      clip.source = null;
    }
    clip.media.pause();
    try { clip.media.currentTime = 0; } catch {}
    clip.playing = false;
    change();
  }
  function startBuffer(clip, offset = 0) {
    const request = clip.request;
    const source = context.createBufferSource();
    source.buffer = clip.buffer;
    source.loop = Boolean(clip.spec.loop);
    source.connect(gain);
    clip.source = source;
    source.onended = () => {
      source.disconnect();
      if (request !== clip.request) return;
      clip.source = null;
      clip.playing = false;
      change();
    };
    source.start(0, offset);
  }
  function upgradeLoop(clip) {
    if (!clip.spec.loop || !clip.playing || clip.source || !clip.buffer || context.state !== 'running') return;
    startBuffer(clip, clip.media.currentTime % clip.buffer.duration);
    clip.media.pause();
  }
  function play(key) {
    stop(key);
    const clip = clips.get(key);
    const request = clip.request;
    // Resume in the gesture call stack. Buffered audio starts on the audio clock.
    unlock();
    clip.playing = true;
    if (clip.buffer && context.state === 'running') {
      startBuffer(clip);
    } else {
      clip.media.volume = volume;
      clip.media.play().catch(() => {
        if (request !== clip.request || clip.source) return;
        clip.playing = false;
        change();
        error(key);
      });
    }
    change();
  }
  for (const clip of clips.values()) {
    clip.media.addEventListener('ended', () => {
      if (clip.source) return;
      clip.playing = false;
      change();
    });
  }
  prepare();
  for (const event of ['pointerdown', 'touchend', 'keydown']) {
    document.addEventListener(event, unlock, {capture: true, passive: true});
  }
  return {
    unlock, play, stop,
    stopAll() { clips.forEach((_, key) => stop(key)); },
    isPlaying(key) { return clips.get(key).playing; },
    setVolume(value) {
      volume = value;
      if (gain) gain.gain.value = value;
      clips.forEach(clip => { clip.media.volume = value; });
    },
    tick() {
      if (context?.state !== 'running') return;
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      const start = context.currentTime;
      oscillator.frequency.setValueAtTime(770, start);
      oscillator.frequency.exponentialRampToValueAtTime(1080, start + .07);
      envelope.gain.setValueAtTime(.035, start);
      envelope.gain.exponentialRampToValueAtTime(.001, start + .09);
      oscillator.connect(envelope);
      envelope.connect(gain);
      oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
      oscillator.start(start);
      oscillator.stop(start + .1);
    }
  };
};
