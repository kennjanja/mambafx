// Phase 4.2 / 4.5.3 - Shared submission lock with ENFORCED ownership.
//
// Phase 4.5.3: lock internals are genuine JavaScript private fields and ownership
// handles carry NO public mutable state (_active/_lock/_owner are gone). A
// handle is an opaque frozen token whose liveness is tracked in a module-private
// WeakMap, so a caller cannot flip fields on a handle to forge ownership.
//
// FIFO async mutex plus an unforgeable ownership token. acquire() returns a
// handle; verifyOwnership(handle) is true ONLY while that exact handle is the
// current live owner (false after release, for stale, forged or foreign handles).

const HANDLE_STATE = new WeakMap();

function makeHandle(lockName, acquiredAt, releaseFn) {
  const state = { active: true, released: false };
  const handle = Object.freeze({
    acquireLockName: lockName,
    acquired_at: acquiredAt,
    get released() { return state.released; },
    release() {
      if (!state.active) return;
      state.active = false;
      state.released = true;
      releaseFn(handle);
    },
  });
  HANDLE_STATE.set(handle, state);
  return handle;
}

export class SubmissionLock {
  #name;
  #locked = false;
  #queue = [];
  #owner = null;
  #heldAt = 0;

  constructor(name = 'submission') {
    this.#name = String(name);
  }

  get name() { return this.#name; }
  get isLocked() { return this.#locked; }
  get pendingCount() { return this.#queue.length; }

  /** True only if handle is the exact currently-held owner of this lock. */
  verifyOwnership(handle) {
    if (!this.#locked || this.#owner === null || this.#owner !== handle) return false;
    const state = HANDLE_STATE.get(handle);
    return Boolean(state && state.active === true);
  }

  acquire(timeoutMs = 0) {
    if (!this.#locked) {
      this.#locked = true;
      return Promise.resolve(this.#mint());
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, settled: false, timer: null };
      this.#queue.push(waiter);
      if (timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          if (waiter.settled) return;
          const idx = this.#queue.indexOf(waiter);
          if (idx >= 0) this.#queue.splice(idx, 1);
          waiter.settled = true;
          reject(new Error(`SubmissionLock('${this.#name}'): acquire timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
    });
  }

  #mint() {
    const handle = makeHandle(this.#name, Date.now(), (h) => this.#release(h));
    this.#owner = handle;
    return handle;
  }

  #release(handle) {
    if (this.#owner !== handle) return; // double release / non-owner: no-op
    this.#owner = null;
    this.#handOff();
  }

  #handOff() {
    while (this.#queue.length > 0) {
      const next = this.#queue.shift();
      if (next.timer) clearTimeout(next.timer);
      if (next.settled) continue;
      next.settled = true;
      this.#locked = true;
      this.#heldAt = Date.now();
      next.resolve(this.#mint());
      return;
    }
    this.#locked = false;
    this.#owner = null;
    this.#heldAt = 0;
  }

  async withLock(fn, timeoutMs = 0) {
    const handle = await this.acquire(timeoutMs);
    try {
      return await fn(handle);
    } finally {
      handle.release();
    }
  }
}

export function createSubmissionLock(name) {
  return new SubmissionLock(name);
}

export default SubmissionLock;
