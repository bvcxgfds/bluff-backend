const TICK_MS = 250;
export const BLUFF_WINDOW_MS = 7000;
export const TURN_WINDOW_MS = 20000;

export class BluffTimerRegistry {
  constructor() {
    this.timers = new Map();
  }

  start(roomId, durationMs, onTick, onExpire) {
    this.clear(roomId);
    const deadline = Date.now() + durationMs;
    const interval = setInterval(() => {
      const remainingMs = Math.max(0, deadline - Date.now());
      onTick({ remainingMs, deadline });
      if (remainingMs <= 0) {
        this.clear(roomId);
        onExpire();
      }
    }, TICK_MS);

    this.timers.set(roomId, { interval, deadline });
    onTick({ remainingMs: durationMs, deadline });
    return deadline;
  }

  clear(roomId) {
    const timer = this.timers.get(roomId);
    if (timer) clearInterval(timer.interval);
    this.timers.delete(roomId);
  }

  getDeadline(roomId) {
    return this.timers.get(roomId)?.deadline || null;
  }
}
