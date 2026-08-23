class TimerManager {
    constructor(io) {
        this.io = io;
        this.timers = new Map(); // roomId -> { interval, remainingSeconds, onComplete, token }
    }

    startPhaseTimer(roomId, durationSeconds, onComplete) {
        this.clearTimer(roomId);

        let remaining = durationSeconds;
        const timerToken = Symbol('timerToken');

        this.io.to(roomId).emit('phaseTimerSync', { remainingSeconds: remaining });

        const interval = setInterval(() => {
            remaining--;
            const timerObj = this.timers.get(roomId);
            if (!timerObj || timerObj.token !== timerToken) {
                clearInterval(interval);
                return;
            }

            if (remaining >= 0) {
                timerObj.remainingSeconds = remaining;
                this.io.to(roomId).emit('phaseTimerSync', { remainingSeconds: remaining });
            }

            if (remaining <= 0) {
                this.clearTimer(roomId);
                if (onComplete) onComplete();
            }
        }, 1000);

        this.timers.set(roomId, { interval, remainingSeconds: remaining, onComplete, token: timerToken });
    }

    cancelPhaseTimer(roomId) {
        this.clearTimer(roomId);
    }

    clearTimer(roomId) {
        if (this.timers.has(roomId)) {
            const timerObj = this.timers.get(roomId);
            if (timerObj && timerObj.interval) {
                clearInterval(timerObj.interval);
            }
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
