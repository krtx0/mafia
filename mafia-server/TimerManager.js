class TimerManager {
    constructor(io) {
        this.io = io;
        this.timers = new Map(); // roomId -> { interval, remainingSeconds, onComplete }
    }

    startPhaseTimer(roomId, durationSeconds, onComplete) {
        this.clearTimer(roomId);

        let remaining = durationSeconds;
        this.io.to(roomId).emit('phaseTimerSync', { remainingSeconds: remaining });

        const interval = setInterval(() => {
            remaining--;
            if (remaining >= 0) {
                this.io.to(roomId).emit('phaseTimerSync', { remainingSeconds: remaining });
            }

            if (remaining <= 0) {
                this.clearTimer(roomId);
                if (onComplete) onComplete();
            }
        }, 1000);

        this.timers.set(roomId, { interval, remainingSeconds: remaining, onComplete });
    }

    clearTimer(roomId) {
        if (this.timers.has(roomId)) {
            const timerObj = this.timers.get(roomId);
            clearInterval(timerObj.interval);
            this.timers.delete(roomId);
        }
    }

    getRemainingSeconds(roomId) {
        if (this.timers.has(roomId)) {
            return this.timers.get(roomId).remainingSeconds;
        }
        return 0;
    }
}

module.exports = TimerManager;
