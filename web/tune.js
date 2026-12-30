// Finds the fastest setting for a pair of devices. The link is one-way, so the
// sender shows each setting in turn, with its letter in the corner QR codes, and
// the receiver works out which one delivered the most data. The grids carry real
// packets, so the transfer carries on meanwhile. Used by both pages and the tests.
(function (root) {
  'use strict';
  const STEP_MS = 1000; // how long the sender shows each setting
  const AWAY_MS = 8000; // unseen for this long: the camera looked away
  const STANDARD = { cols: 400, fps: 10 }; // what the sender starts with. Works well on an iPhone 16 and 17
  const EASY = { cols: 240, fps: 10 }; // for cameras that can't read the rest
  const COLS = [280, 320, 360, 400, 440, 480], FPS = [10, 15, 20, 30];
  const ALL = [EASY, ...FPS.flatMap(fps => COLS.map(cols => ({ cols, fps })))];
  const COUNT = ALL.length; // at most 26, one per letter
  // Stepping by 7 mixes hard and easy settings, so that a run of unreadable ones
  // is never mistaken for the camera looking away.
  const SETTINGS = ALL.map((_, i) => ({ letter: String.fromCharCode(65 + i), ...ALL[i * 7 % COUNT] }));

  class Tuner {
    constructor() {
      this.scores = SETTINGS.map(() => ({ visits: 0, packets: 0 }));
      this.now = this.before = null; // visits to the current and previous setting
    }

    // Takes the letter and packet IDs read from one camera frame taken at time
    // `at`. Frames may arrive slightly out of order.
    add(letter, ids, at) {
      const step = SETTINGS.findIndex(s => s.letter === letter);
      if (step < 0) return;
      const { now, before } = this;
      let visit = now;
      if (now && at < now.start) {
        if (before?.step !== step) return;
        visit = before;
      } else if (!now || at - now.last > AWAY_MS) {
        // We may have joined part way through this setting, so don't score it.
        this.close(before);
        this.close(now);
        this.before = null;
        visit = this.now = { step, start: at, last: at, ids: new Set(), partial: true };
      } else if (now.step !== step) {
        this.close(before);
        // Settings passed over were shown but could not be read at all.
        for (let i = (now.step + 1) % COUNT; i !== step; i = (i + 1) % COUNT) this.scores[i].visits++;
        this.before = now;
        visit = this.now = { step, start: at, last: at, ids: new Set(), partial: false };
      }
      visit.last = Math.max(visit.last, at);
      for (const id of ids) visit.ids.add(id);
    }

    close(visit) {
      if (!visit || visit.partial) return;
      this.scores[visit.step].visits++;
      this.scores[visit.step].packets += visit.ids.size;
    }

    get tested() {
      return this.scores.filter(s => s.visits).length;
    }

    // Once every setting has been tried, returns them all, fastest first, with
    // their rates in packets per second.
    results() {
      if (this.tested < COUNT) return null;
      return SETTINGS.map((s, i) => ({ ...s, rate: this.scores[i].packets / this.scores[i].visits * 1000 / STEP_MS }))
        .sort((a, b) => b.rate - a.rate);
    }

    // Returns the best result. Its rate is 0 if nothing could be read.
    best() {
      const all = this.results();
      if (!all) return null;
      const near = all.filter(s => s.rate >= all[0].rate * 0.95);
      // Near-ties go to the coarser, slower grid, which forgives a shaky hand.
      return near.sort((a, b) => a.cols - b.cols || a.fps - b.fps)[0];
    }
  }

  root.qrftTune = { STEP_MS, STANDARD, SETTINGS, Tuner };
})(globalThis);
