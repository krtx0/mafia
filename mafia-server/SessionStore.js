const fs = require('fs');
const path = require('path');

class SessionStore {
    constructor() {
        this.dataDir = path.join(__dirname, 'data');
        this.filePath = path.join(this.dataDir, 'session_store.json');
        this.redisClient = null;

        // Ensure data directory exists
        if (!fs.existsSync(this.dataDir)) {
            try {
                fs.mkdirSync(this.dataDir, { recursive: true });
            } catch (err) {
                console.error('Error creating data directory:', err);
            }
        }
    }

    async initRedis(redisUrl) {
        if (!redisUrl) return;
        try {
            const { createClient } = require('redis');
            this.redisClient = createClient({ url: redisUrl });
            this.redisClient.on('error', (err) => console.error('Redis Client Error:', err));
            await this.redisClient.connect();
            console.log('SessionStore connected to Redis successfully.');
        } catch (err) {
            console.warn('Redis connection failed, falling back to JSON storage:', err.message);
            this.redisClient = null;
        }
    }

    async saveSessions(roomsMap, gamesMap) {
        try {
            const rooms = Array.from(roomsMap.entries());
            const games = [];

            gamesMap.forEach((game, roomId) => {
                games.push({
                    roomId: game.roomId,
                    round: game.round,
                    phase: game.phase,
                    players: game.players,
                    doctorChoice: game.doctorChoice,
                    detectiveChoice: game.detectiveChoice,
                    mafiaTarget: game.mafiaTarget,
                    killedPlayer: game.killedPlayer,
                    votedPlayer: game.votedPlayer,
                    isSaved: game.isSaved
                });
            });

            const payload = JSON.stringify({ rooms, games, updatedAt: new Date() }, null, 2);

            if (this.redisClient && this.redisClient.isOpen) {
                await this.redisClient.set('vybe:mafia:sessions', payload);
            } else {
                fs.writeFileSync(this.filePath, payload, 'utf8');
            }
        } catch (err) {
            console.error('Failed to save session state:', err);
        }
    }

    async loadSessions() {
        try {
            let payload = null;
            if (this.redisClient && this.redisClient.isOpen) {
                payload = await this.redisClient.get('vybe:mafia:sessions');
            } else if (fs.existsSync(this.filePath)) {
                payload = fs.readFileSync(this.filePath, 'utf8');
            }

            if (!payload) return { rooms: [], games: [] };

            const parsed = JSON.parse(payload);
            return {
                rooms: parsed.rooms || [],
                games: parsed.games || []
            };
        } catch (err) {
            console.error('Failed to load session state:', err);
            return { rooms: [], games: [] };
        }
    }

    async clearSessions() {
        try {
            if (this.redisClient && this.redisClient.isOpen) {
                await this.redisClient.del('vybe:mafia:sessions');
            } else if (fs.existsSync(this.filePath)) {
                fs.unlinkSync(this.filePath);
            }
        } catch (err) {
            console.error('Failed to clear session store:', err);
        }
    }
}

module.exports = SessionStore;
