const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

let rateLimit;
try {
    rateLimit = require('express-rate-limit');
} catch (e) {
    rateLimit = null;
}

const LobbyManager = require('./LobbyManager');
const GameManager = require('./GameManager');
const TimerManager = require('./TimerManager');
const SessionStore = require('./SessionStore');

const app = express();
app.use(cors());

// Rate Limiting for Express HTTP Routes
if (rateLimit) {
    const apiLimiter = rateLimit({
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 300, // limit each IP to 300 requests per windowMs
        standardHeaders: true,
        legacyHeaders: false,
        message: { status: 429, error: 'Too many requests, please try again later.' }
    });
    app.use(apiLimiter);
}

const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

// WebSockets Horizontal Scaling Support (Optional Redis Adapter)
if (process.env.REDIS_URL) {
    try {
        const { createAdapter } = require('@socket.io/redis-adapter');
        const { createClient } = require('redis');
        const pubClient = createClient({ url: process.env.REDIS_URL });
        const subClient = pubClient.duplicate();
        Promise.all([pubClient.connect(), subClient.connect()]).then(() => {
            io.adapter(createAdapter(pubClient, subClient));
            console.log('Socket.IO Redis Adapter connected for horizontal scaling.');
        }).catch(err => {
            console.warn('Socket.IO Redis Adapter initialization failed:', err.message);
        });
    } catch (err) {
        console.warn('Redis adapter modules not available:', err.message);
    }
}

const lobbyManager = new LobbyManager();
const timerManager = new TimerManager(io);
const gameManager = new GameManager(io, timerManager);
const sessionStore = new SessionStore();

// Wire up LobbyManager dependencies for clean room teardown
lobbyManager.setDependencies(timerManager, gameManager);

// Input Sanitization Helper
function sanitizeInput(str, maxLen = 20) {
    if (typeof str !== 'string') return '';
    return str.replace(/<[^>]*>?/gm, '').trim().substring(0, maxLen);
}

// Socket Rate Limiting Helper (max 10 events / sec per socket)
const socketRateMap = new Map(); // socket.id -> { count, lastReset }
function checkSocketRateLimit(socketId) {
    const now = Date.now();
    let entry = socketRateMap.get(socketId);
    if (!entry || now - entry.lastReset > 1000) {
        entry = { count: 1, lastReset: now };
        socketRateMap.set(socketId, entry);
        return true;
    }
    entry.count++;
    if (entry.count > 10) {
        return false;
    }
    return true;
}

// Health check endpoint
app.get('/', (req, res) => {
    res.send({ status: 'Vybe Mafia Server Running', time: new Date() });
});

app.get('/rooms', (req, res) => {
    res.send(lobbyManager.getPublicRooms());
});

io.on('connection', (socket) => {
    console.log(`Client connected: ${socket.id}`);

    // Middleware check for rate-limiting socket events
    socket.use((event, next) => {
        if (!checkSocketRateLimit(socket.id)) {
            return next(new Error('Rate limit exceeded. Please slow down.'));
        }
        next();
    });

    // Create Lobby
    socket.on('createLobby', (data) => {
        try {
            const nickname = sanitizeInput(data && data.nickname, 15) || 'Host';
            const maxPlayers = (data && data.maxPlayers) ? parseInt(data.maxPlayers) : 3;
            const isPrivate = !!(data && data.isPrivate);

            const room = lobbyManager.createRoom(socket.id, nickname, maxPlayers, isPrivate, data ? data.audioMode : 'all');
            socket.join(room.roomId);

            socket.emit('lobbyCreated', room);
            io.emit('publicRoomsUpdated', lobbyManager.getPublicRooms());
            console.log(`Lobby ${room.roomId} created by ${nickname}`);
        } catch (err) {
            console.error('Error creating lobby:', err);
            socket.emit('error', 'Failed to create lobby');
        }
    });

    // Join Lobby
    socket.on('joinLobby', (data) => {
        try {
            const roomId = sanitizeInput(data && data.roomId, 10).toUpperCase();
            const nickname = sanitizeInput(data && data.nickname, 15) || 'Player';

            const result = lobbyManager.joinRoom(roomId, socket.id, nickname);
            if (result.error) {
                socket.emit(result.error);
                return;
            }

            socket.join(roomId);
            socket.emit('lobbyJoined', result.room);
            io.to(roomId).emit('playerJoined', result.room);
            io.emit('publicRoomsUpdated', lobbyManager.getPublicRooms());
            console.log(`${nickname} joined lobby ${roomId}`);
        } catch (err) {
            console.error('Error joining lobby:', err);
            socket.emit('error', 'Failed to join lobby');
        }
    });

    // Leave Lobby
    socket.on('leaveLobby', (data) => {
        const roomId = sanitizeInput(data && data.roomId, 10).toUpperCase();
        socket.leave(roomId);
        const res = lobbyManager.leaveRoom(roomId, socket.id);

        if (res && res.isHostLeft) {
            io.to(roomId).emit('hostClosedLobby', { reason: 'Host has closed the lobby.' });
            io.emit('publicRoomsUpdated', lobbyManager.getPublicRooms());
        } else if (res && res.room) {
            io.to(roomId).emit('playerLeft', res.room);
            io.emit('publicRoomsUpdated', lobbyManager.getPublicRooms());
        }
    });

    // Kick Player
    socket.on('kickPlayer', (data) => {
        if (!data || !data.roomId || !data.targetSocketId) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        const kicked = lobbyManager.kickPlayer(roomId, socket.id, data.targetSocketId);

        if (kicked) {
            io.to(data.targetSocketId).emit('kicked');
            const room = lobbyManager.getRoom(roomId);
            if (room) {
                io.to(roomId).emit('lobbyUpdated', room);
            }
        }
    });

    // Toggle Ready
    socket.on('toggleReady', (data) => {
        if (!data || !data.roomId) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        lobbyManager.toggleReady(roomId, socket.id);
        const room = lobbyManager.getRoom(roomId);
        if (room) {
            io.to(roomId).emit('lobbyUpdated', room);
        }
    });

    // Toggle Lock / Privacy
    socket.on('toggleLock', (data) => {
        if (!data || !data.roomId) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        lobbyManager.toggleLock(roomId, socket.id);
        const room = lobbyManager.getRoom(roomId);
        if (room) {
            io.to(roomId).emit('lobbyUpdated', room);
            io.emit('publicRoomsUpdated', lobbyManager.getPublicRooms());
        }
    });

    // Set Audio Speaker Device
    socket.on('setAudioSpeaker', (data) => {
        if (data && data.roomId && data.speakerNickname) {
            const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
            const speaker = sanitizeInput(data.speakerNickname, 15);
            lobbyManager.setAudioSpeaker(roomId, socket.id, speaker);
            const room = lobbyManager.getRoom(roomId);
            if (room) {
                io.to(room.roomId).emit('lobbyUpdated', room);
            }
        }
    });

    // Fetch Public Rooms
    socket.on('fetchPublicRooms', () => {
        socket.emit('publicRoomsList', lobbyManager.getPublicRooms());
    });

    // Start Game & Next Round
    const handleStartGame = (data) => {
        if (!data || !data.roomId) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        const room = lobbyManager.getRoom(roomId);

        if (room && room.hostSocketId === socket.id) {
            const unready = room.players.filter(p => !p.isHost && !p.isReady);
            if (unready.length > 0) {
                const names = unready.map(p => p.nickname).join(', ');
                socket.emit('error', `Cannot start game. Waiting for ${names} to tap READY!`);
                return;
            }

            if (room.players.length >= 1) {
                room.players.forEach(p => {
                    p.isAlive = true;
                    p.isReady = true;
                });
                gameManager.initGame(room);
                io.emit('publicRoomsUpdated', lobbyManager.getPublicRooms());
                console.log(`Game / Next Round started in room ${roomId}`);
            } else {
                socket.emit('error', 'Cannot start game. No players in room.');
            }
        }
    };

    socket.on('startGame', handleStartGame);
    socket.on('startNextRound', handleStartGame);

    // Gameplay Confirmation & Turns
    socket.on('roleConfirmed', (data) => {
        if (!data || !data.roomId) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        gameManager.confirmRole(roomId, socket.id);
    });

    socket.on('mafiaVote', (data) => {
        if (!data || !data.roomId || !data.target) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        const target = sanitizeInput(data.target, 15);
        gameManager.handleMafiaVote(roomId, socket.id, target);
    });

    socket.on('doctorChoice', (data) => {
        if (!data || !data.roomId || !data.target) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        const target = sanitizeInput(data.target, 15);
        gameManager.handleDoctorChoice(roomId, socket.id, target);
    });

    socket.on('detectiveChoice', (data) => {
        if (!data || !data.roomId || !data.target) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        const target = sanitizeInput(data.target, 15);
        gameManager.handleDetectiveChoice(roomId, socket.id, target);
    });

    socket.on('votePlayer', (data) => {
        if (!data || !data.roomId || !data.target) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        const target = sanitizeInput(data.target, 15);
        gameManager.handleDayVote(roomId, socket.id, target);
    });

    socket.on('skipVote', (data) => {
        if (!data || !data.roomId) return;
        const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
        gameManager.handleDayVote(roomId, socket.id, 'SKIP');
    });

    // Fix In-Game Socket Reconnection Lockout: Call both lobbyManager and gameManager handleRejoin
    socket.on('rejoinGame', (data) => {
        if (data && data.roomId) {
            const roomId = sanitizeInput(data.roomId, 10).toUpperCase();
            const nickname = sanitizeInput(data.nickname, 15) || 'Player';
            
            lobbyManager.handleRejoin(roomId, socket.id, nickname, socket, io);
            gameManager.handleRejoin(roomId, socket.id, nickname);
        }
    });

    // Disconnect Handling
    socket.on('disconnect', () => {
        console.log(`Client disconnected: ${socket.id}`);
        socketRateMap.delete(socket.id);
        lobbyManager.handleDisconnect(socket.id, io);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, async () => {
    console.log(`=================================`);
    console.log(`Vybe Mafia Server running on port ${PORT}`);
    console.log(`=================================`);

    // Initialize session store if Redis URL configured
    if (process.env.REDIS_URL) {
        await sessionStore.initRedis(process.env.REDIS_URL);
    }
});
