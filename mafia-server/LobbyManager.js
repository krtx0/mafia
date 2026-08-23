const { generateRoomCode } = require('./utils');

class LobbyManager {
    constructor() {
        this.rooms = new Map(); // roomId -> Room object
        this.disconnectTimers = new Map(); // socketId -> Timeout object
        this.timerManager = null;
        this.gameManager = null;
    }

    setDependencies(timerManager, gameManager) {
        this.timerManager = timerManager;
        this.gameManager = gameManager;
    }

    createRoom(socketId, nickname, maxPlayers = 3, isPrivate = false, audioMode = 'all') {
        let code;
        do {
            code = generateRoomCode(6);
        } while (this.rooms.has(code));

        const room = {
            roomId: code,
            hostSocketId: socketId,
            maxPlayers: Math.max(1, Math.min(12, maxPlayers)),
            isPrivate: !!isPrivate,
            audioMode: audioMode || 'all',
            audioSpeakerNickname: nickname,
            isLocked: false,
            status: 'LOBBY', // LOBBY, ROLE_REVEAL, IN_GAME, GAME_OVER
            players: [
                {
                    socketId: socketId,
                    nickname: nickname,
                    isHost: true,
                    isReady: true,
                    isAlive: true,
                    isDisconnected: false,
                    role: null
                }
            ],
            gameState: null
        };

        this.rooms.set(code, room);
        return room;
    }

    getRoom(roomId) {
        return this.rooms.get(roomId ? roomId.toUpperCase() : '');
    }

    joinRoom(roomId, socketId, nickname) {
        const room = this.getRoom(roomId);
        if (!room) return { error: 'roomNotFound' };
        if (room.status !== 'LOBBY') return { error: 'gameAlreadyStarted' };
        if (room.isLocked || room.players.length >= room.maxPlayers) return { error: 'roomFull' };

        // Check if player already in room
        const existing = room.players.find(p => p.socketId === socketId || p.nickname === nickname);
        if (existing) {
            existing.socketId = socketId;
            existing.isDisconnected = false;
        } else {
            room.players.push({
                socketId: socketId,
                nickname: nickname,
                isHost: false,
                isReady: false,
                isAlive: true,
                isDisconnected: false,
                role: null
            });
        }
        return { room };
    }

    leaveRoom(roomId, socketId) {
        const room = this.getRoom(roomId);
        if (!room) return { isDestroyed: true };

        const leavingPlayer = room.players.find(p => p.socketId === socketId);

        // If the HOST leaves or quits, auto destroy the entire lobby!
        if (room.hostSocketId === socketId || (leavingPlayer && leavingPlayer.isHost)) {
            this.destroyRoom(roomId);
            return { isHostLeft: true, destroyedRoomId: roomId };
        }

        // Normal client leaving
        room.players = room.players.filter(p => p.socketId !== socketId);

        // If all players quit, destroy lobby
        if (room.players.length === 0) {
            this.destroyRoom(roomId);
            return { isDestroyed: true };
        }

        return { room, isHostLeft: false };
    }

    destroyRoom(roomId) {
        const upperRoomId = roomId ? roomId.toUpperCase() : '';
        const room = this.getRoom(upperRoomId);
        if (room) {
            room.players.forEach(p => {
                if (this.disconnectTimers.has(p.socketId)) {
                    clearTimeout(this.disconnectTimers.get(p.socketId));
                    this.disconnectTimers.delete(p.socketId);
                }
            });

            // Clean up timers & active game state to prevent memory leaks
            if (this.timerManager) {
                this.timerManager.clearTimer(upperRoomId);
            }
            if (this.gameManager) {
                this.gameManager.removeGame(upperRoomId);
            }

            this.rooms.delete(upperRoomId);
        }
    }

    handleDisconnect(socketId, io) {
        // Find which room this socket belongs to
        let targetRoom = null;
        let targetPlayer = null;

        this.rooms.forEach(room => {
            const p = room.players.find(pl => pl.socketId === socketId);
            if (p) {
                targetRoom = room;
                targetPlayer = p;
            }
        });

        if (!targetRoom || !targetPlayer) return;

        targetPlayer.isDisconnected = true;
        const roomId = targetRoom.roomId;
        const isHost = targetPlayer.isHost;

        // Broadcast disconnect notification
        io.to(roomId).emit('playerDisconnected', {
            socketId: socketId,
            nickname: targetPlayer.nickname,
            timeoutSeconds: 35
        });

        // 35-second grace period timer to reconnect
        const timer = setTimeout(() => {
            this.disconnectTimers.delete(socketId);

            const currentRoom = this.getRoom(roomId);
            if (!currentRoom) return;

            const p = currentRoom.players.find(pl => pl.nickname === targetPlayer.nickname);
            if (p && p.isDisconnected) {
                if (isHost || p.isHost) {
                    // Host disconnected for too long: destroy lobby and kick everyone
                    console.log(`Host disconnected > 35s. Destroying lobby ${roomId}`);
                    this.destroyRoom(roomId);
                    io.to(roomId).emit('hostClosedLobby', { reason: 'Host disconnected' });
                    io.emit('publicRoomsUpdated', this.getPublicRooms());
                } else {
                    // Non-host client disconnected for too long: remove player
                    console.log(`Player ${p.nickname} disconnected > 35s. Removing from lobby ${roomId}`);
                    currentRoom.players = currentRoom.players.filter(pl => pl.nickname !== p.nickname);

                    if (currentRoom.players.length === 0) {
                        this.destroyRoom(roomId);
                    } else {
                        io.to(roomId).emit('playerLeft', currentRoom);
                    }
                    io.emit('publicRoomsUpdated', this.getPublicRooms());
                }
            }
        }, 35000); // 35 seconds

        this.disconnectTimers.set(socketId, timer);
    }

    handleRejoin(roomId, newSocketId, nickname, socket, io) {
        const room = this.getRoom(roomId);
        if (!room) return false;

        const player = room.players.find(p => p.nickname === nickname || p.socketId === newSocketId);
        if (player) {
            // Cancel disconnect timer
            if (this.disconnectTimers.has(player.socketId)) {
                clearTimeout(this.disconnectTimers.get(player.socketId));
                this.disconnectTimers.delete(player.socketId);
            }

            player.socketId = newSocketId;
            player.isDisconnected = false;

            if (player.isHost) {
                room.hostSocketId = newSocketId;
            }

            socket.join(room.roomId);
            io.to(room.roomId).emit('playerReconnected', { socketId: newSocketId, nickname: player.nickname });
            io.to(room.roomId).emit('lobbyUpdated', room);
            return true;
        }
        return false;
    }

    kickPlayer(roomId, hostSocketId, targetSocketId) {
        const room = this.getRoom(roomId);
        if (!room || room.hostSocketId !== hostSocketId) return false;

        room.players = room.players.filter(p => p.socketId !== targetSocketId);
        return true;
    }

    toggleLock(roomId, hostSocketId) {
        const room = this.getRoom(roomId);
        if (!room || room.hostSocketId !== hostSocketId) return false;

        room.isPrivate = !room.isPrivate;
        return room.isPrivate;
    }

    setAudioSpeaker(roomId, hostSocketId, speakerNickname) {
        const room = this.getRoom(roomId);
        if (!room || room.hostSocketId !== hostSocketId) return false;

        room.audioSpeakerNickname = speakerNickname;
        return true;
    }

    toggleReady(roomId, socketId) {
        const room = this.getRoom(roomId);
        if (!room) return false;

        const player = room.players.find(p => p.socketId === socketId);
        if (player && !player.isHost) {
            player.isReady = !player.isReady;
            return player.isReady;
        }
        return false;
    }

    getPublicRooms() {
        const publicRooms = [];
        this.rooms.forEach(room => {
            if (!room.isPrivate && room.status === 'LOBBY' && room.players.length < room.maxPlayers) {
                const hostPlayer = room.players.find(p => p.isHost);
                publicRooms.push({
                    roomId: room.roomId,
                    hostName: hostPlayer ? hostPlayer.nickname : 'Host',
                    playerCount: room.players.length,
                    maxPlayers: room.maxPlayers,
                    createdAt: room.createdAt || 0
                });
            }
        });
        return publicRooms.reverse();
    }
}

module.exports = LobbyManager;
