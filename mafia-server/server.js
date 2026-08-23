const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const LobbyManager = require('./LobbyManager');
const GameManager = require('./GameManager');
const TimerManager = require('./TimerManager');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

const lobbyManager = new LobbyManager();
const timerManager = new TimerManager(io);
const gameManager = new GameManager(io, timerManager);

// Health check endpoint for Hostinger deployment monitoring
app.get('/', (req, res) => {
    res.send({ status: 'Vybe Mafia Server Running', time: new Date() });
});

app.get('/rooms', (req, res) => {
    res.send(lobbyManager.getPublicRooms());
});

io.on('connection', (socket) => {
    console.log(`Client connected: ${socket.id}`);

    // Create Lobby
    socket.on('createLobby', (data) => {
        try {
            const nickname = data.nickname || 'Host';
            const maxPlayers = (data && data.maxPlayers) ? parseInt(data.maxPlayers) : 3;
            const isPrivate = data.isPrivate || false;

            const room = lobbyManager.createRoom(socket.id, nickname, maxPlayers, isPrivate, data.audioMode);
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
            const roomId = data.roomId ? data.roomId.toUpperCase() : '';
            const nickname = data.nickname || 'Player';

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
        const roomId = data.roomId ? data.roomId.toUpperCase() : '';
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
        const { roomId, targetSocketId } = data;
        const kicked = lobbyManager.kickPlayer(roomId, socket.id, targetSocketId);

        if (kicked) {
            io.to(targetSocketId).emit('kicked');
            const room = lobbyManager.getRoom(roomId);
            if (room) {
                io.to(roomId).emit('lobbyUpdated', room);
            }
        }
    });

    // Toggle Ready
    socket.on('toggleReady', (data) => {
        const { roomId } = data;
        lobbyManager.toggleReady(roomId, socket.id);
        const room = lobbyManager.getRoom(roomId);
        if (room) {
            io.to(roomId).emit('lobbyUpdated', room);
        }
    });

    // Toggle Lock / Privacy
    socket.on('toggleLock', (data) => {
        const { roomId } = data;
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
            lobbyManager.setAudioSpeaker(data.roomId, socket.id, data.speakerNickname);
            const room = lobbyManager.getRoom(data.roomId);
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
        const roomId = data.roomId ? data.roomId.toUpperCase() : '';
        const room = lobbyManager.getRoom(roomId);

        if (room && room.hostSocketId === socket.id) {
            const unready = room.players.filter(p => !p.isHost && !p.isReady);
            if (unready.length > 0) {
                const names = unready.map(p => p.nickname).join(', ');
                socket.emit('error', `Cannot start game. Waiting for ${names} to tap READY!`);
                return;
            }

            if (room.players.length >= 1) {
                // Reset player states for new game/round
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
        gameManager.confirmRole(data.roomId, socket.id);
    });

    socket.on('mafiaVote', (data) => {
        gameManager.handleMafiaVote(data.roomId, socket.id, data.target);
    });

    socket.on('doctorChoice', (data) => {
        gameManager.handleDoctorChoice(data.roomId, socket.id, data.target);
    });

    socket.on('detectiveChoice', (data) => {
        gameManager.handleDetectiveChoice(data.roomId, socket.id, data.target);
    });

    socket.on('votePlayer', (data) => {
        gameManager.handleDayVote(data.roomId, socket.id, data.target);
    });

    socket.on('skipVote', (data) => {
        gameManager.handleDayVote(data.roomId, socket.id, 'SKIP');
    });

    // Reconnection
    socket.on('rejoinGame', (data) => {
        if (data && data.roomId) {
            const rejoinedLobby = lobbyManager.handleRejoin(data.roomId, socket.id, data.nickname, socket, io);
            if (!rejoinedLobby) {
                socket.join(data.roomId);
                gameManager.handleRejoin(data.roomId, socket.id, data.nickname);
            }
        }
    });

    // Disconnect Handling
    socket.on('disconnect', () => {
        console.log(`Client disconnected: ${socket.id}`);
        lobbyManager.handleDisconnect(socket.id, io);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`=================================`);
    console.log(`Vybe Mafia Server running on port ${PORT}`);
    console.log(`=================================`);
});
