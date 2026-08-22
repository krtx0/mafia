const { generateRoomCode } = require('./utils');

class LobbyManager {
    constructor() {
        this.rooms = new Map(); // roomId -> Room object
    }

    createRoom(socketId, nickname, maxPlayers = 8, isPrivate = false) {
        let code;
        do {
            code = generateRoomCode(6);
        } while (this.rooms.has(code));

        const room = {
            roomId: code,
            hostSocketId: socketId,
            maxPlayers: Math.max(4, Math.min(12, maxPlayers)),
            isPrivate: !!isPrivate,
            isLocked: false,
            status: 'LOBBY', // LOBBY, ROLE_REVEAL, IN_GAME, GAME_OVER
            players: [
                {
                    socketId: socketId,
                    nickname: nickname,
                    isHost: true,
                    isReady: true,
                    isAlive: true,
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
        const existing = room.players.find(p => p.socketId === socketId);
        if (!existing) {
            room.players.push({
                socketId: socketId,
                nickname: nickname,
                isHost: false,
                isReady: false,
                isAlive: true,
                role: null
            });
        }
        return { room };
    }

    leaveRoom(roomId, socketId) {
        const room = this.getRoom(roomId);
        if (!room) return null;

        room.players = room.players.filter(p => p.socketId !== socketId);

        if (room.players.length === 0) {
            this.rooms.delete(room.roomId);
            return null;
        }

        // If host left, reassign host to next player
        if (room.hostSocketId === socketId) {
            room.players[0].isHost = true;
            room.players[0].isReady = true;
            room.hostSocketId = room.players[0].socketId;
        }
        return room;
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
                    maxPlayers: room.maxPlayers
                });
            }
        });
        return publicRooms;
    }
}

module.exports = LobbyManager;
