// The sound for a pause that somebody has picked. Sound makes the tones, Alarm decides when.
const TUNES = {                                                       // start in seconds, tone in hertz, length in seconds
  ready: [[0, 660, 0.13], [0.22, 660, 0.13]],                         // a minute before: two short beeps
  start: [[0, 523, 0.17], [0.2, 659, 0.17], [0.4, 784, 0.5]],         // the pause has started: three rising notes
  end: [[0, 784, 0.28], [0.34, 392, 0.7]],                            // the pause is over: two falling notes
};

/** Web Audio, no files. Its clock goes on in a hidden tab, where a browser holds timers back. */
export class Sound {
  /** call it inside a click, browsers allow sound only then; false if the browser still refuses */
  async on() {
    if (navigator.audioSession) navigator.audioSession.type = 'playback';                                  // else an iPhone in silent mode plays nothing
    for (let tries = 0; tries < 2 && this.ctx?.state !== 'running'; tries++) {
      if (!this.ctx || tries) { this.ctx?.close?.().catch(() => {}); this.ctx = new AudioContext(); }   // a second one if the first cannot be woken
      if (this.ctx.state !== 'running') await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 700))]);
    }
    return this.ctx.state === 'running';
  }
  /** gives the sound of the phone back, other apps may play again */
  off() { if (navigator.audioSession) navigator.audioSession.type = 'auto'; }
  /** plays a tune `inSeconds` from now; the answer can be taken back with cancel() */
  play(name, inSeconds = 0) {
    const { ctx } = this, t0 = ctx.currentTime + Math.max(0.05, inSeconds), nodes = [];
    for (const [at, hertz, length] of TUNES[name]) {
      const tone = ctx.createOscillator(), level = ctx.createGain(), a = t0 + at, b = a + length;
      tone.type = 'triangle'; tone.frequency.value = hertz;
      level.gain.setValueAtTime(0, 0); level.gain.setValueAtTime(0, a); level.gain.linearRampToValueAtTime(0.6, a + 0.01); level.gain.setValueAtTime(0.6, b - 0.05); level.gain.linearRampToValueAtTime(0, b);
      tone.connect(level).connect(ctx.destination); tone.start(a); tone.stop(b + 0.02); nodes.push(tone);
    }
    return { at: t0, cancel() { for (const n of nodes) { n.onended = null; n.disconnect(); } } };
  }
  /** waits on the clock of the sound: a silent node that ends */
  after(seconds) {
    return new Promise((done) => { const n = this.ctx.createConstantSource(), g = this.ctx.createGain(); g.gain.value = 0; n.connect(g).connect(this.ctx.destination); n.onended = () => { g.disconnect(); done(); }; n.start(); n.stop(this.ctx.currentTime + Math.max(0.01, seconds)); });
  }
  get time() { return this.ctx.currentTime; }
}

/**
 * Watches one pause. The beeps a minute before and the notes at the end follow the forecast. The start does not: from half a minute before
 * on the chain is asked again, and the notes come only when it is four rounds past the last own block, as in wait-for-pause.sh.
 * A forecast can be too early, for example when other validators miss their rounds, and a stop on such a signal would lose a block.
 *
 * io: until(round) seconds from now by the last reading, readAgain(signal) (true when it put a new reading into the answer),
 * roundNow(signal) (see chain.js: null when the chain does not tell the round now for sure), play(name, inSeconds), after(seconds),
 * time(), tell(state). The signal of a question is called off when its time is up or the watch stops: its requests end, and no new one
 * goes out, not even after a wait for the rate of a server.
 * states: waiting, unsure (the chain does not tell the round now, so no start signal), on, missed, over
 * Once stopped, a watch asks nothing more: it looks again after every wait.
 */
export const CLEAR = 4, LATE = 60, LEFT = 20;                         // rounds after the last own block: from here on it is safe; from here on it is too late;
                                                                      // rounds of the pause that have to be left for the start signal
export class Alarm {
  constructor(pause, io) { this.pause = pause; this.io = io; this.alive = true; this.plans = {}; this.state = 'waiting'; this.stopper = new AbortController(); }
  stop() { this.alive = false; this.stopper.abort(); for (const p of Object.values(this.plans)) p?.cancel(); this.plans = {}; }
  tell(state) { if (this.alive && state !== this.state) { this.state = state; this.io.tell(state); } }
  /** keeps one tone on the clock of the sound and moves it when a new reading moves the pause or the computer has slept */
  plan(name, inSeconds) {
    if (!this.alive) return;
    const old = this.plans[name], now = this.io.time();
    if (old && old.at <= now) return;                                 // it has been played
    if (old && Math.abs(old.at - now - inSeconds) < 1) return;
    old?.cancel(); this.plans[name] = inSeconds > 0 ? this.io.play(name, inSeconds) : null;
  }
  async run() {
    const { io, pause: { from, to } } = this;
    for (let left; this.alive && (left = io.until(from + CLEAR)) > 30;) { this.plan('ready', left - 60); if (await this.nap(Math.min(left - 30, 5))) await this.read(); }   // read() looks first whether the watch is on
    this.plan('ready', -1);                                           // still waiting? then the computer has slept, and it is too late for the beeps
    let sure = await this.read();
    for (let left; this.alive && io.until(to) > 0;) {
      if ((left = io.until(from + CLEAR)) > 1.5) { const slept = await this.nap(Math.min(left - 1, 4)); if (!sure || slept) sure = await this.read(); continue; }
      let round; try { round = await this.within(4, (signal) => io.roundNow(signal)); } catch { round = null; }
      if (!this.alive) return;
      // everything is judged again after the wait: the answer may have come late, and the pause may be over meanwhile. The later of the
      // two servers says whether it is too late, the earlier one whether our block is out
      if (round === null) this.tell('unsure');
      else if (round.high > from + LATE || round.high >= to - LEFT || io.until(to) <= 0) return this.tell('missed');
      else if (round.low >= from + CLEAR) { this.plans.start = io.play('start', 0); this.tell('on'); break; }   // kept before anybody is told: stop() takes it back
      else this.tell('waiting');
      if (await this.nap(1)) sure = await this.read();
    }
    for (let left; this.alive && (left = io.until(to)) > 0;) { this.plan('end', left); await io.after(Math.min(left, 5)); }
    await io.after(1.5);                                              // the last notes are still playing
    this.tell('over');
  }
  /** true when a new reading was written; one that came back without writing changes nothing, not even a doubt */
  async read() {
    if (!this.alive) return false;
    let ok; try { ok = await this.within(10, (signal) => this.io.readAgain(signal)); } catch { this.tell('unsure'); return false; }
    if (!this.alive) return false;
    if (ok && this.state === 'unsure') this.tell('waiting');
    return ok;
  }
  /** waits on the clock of the sound; true when the computer has slept meanwhile: the forecast ran on, and the sound did not */
  async nap(seconds) {
    const { io, pause: { to } } = this, u = io.until(to), t = io.time();
    await io.after(seconds);
    return u - io.until(to) - (io.time() - t) > 5;
  }
  /** a server that keeps silent must not hold up the watch: the question gets its own signal, called off when its time is up or the watch stops */
  within(seconds, ask) {
    const own = new AbortController(), off = () => own.abort(), { signal } = this.stopper;
    signal.addEventListener('abort', off);
    return Promise.race([ask(own.signal), this.io.after(seconds).then(() => { throw new Error('no answer in time'); })]).finally(() => { off(); signal.removeEventListener('abort', off); });
  }
}
