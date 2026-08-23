const RoleManager = require('./RoleManager');

class GameManager {
    constructor(io, timerManager) {
        this.io = io;
        this.timerManager = timerManager;
        this.games = new Map(); // roomId -> GameObject
    }

    getGame(roomId) {
        if (!roomId) return null;
        return this.games.get(roomId.toUpperCase());
    }

    removeGame(roomId) {
        if (!roomId) return;
        const upperRoomId = roomId.toUpperCase();
        if (this.games.has(upperRoomId)) {
            this.timerManager.cancelPhaseTimer(upperRoomId);
            this.games.delete(upperRoomId);
            console.log(`[MAFIA SERVER] Game removed for room ${upperRoomId}`);
        }
    }

    resetForNextRound(game) {
        console.log(`[MAFIA SERVER] Executing resetForNextRound for room ${game.roomId} (Round ${game.round} -> ${game.round + 1})`);

        // 1. Cancel all active timers for this room
        this.timerManager.cancelPhaseTimer(game.roomId);

        // 2. Increment round & reset phase
        game.round += 1;
        game.phase = 'ROLE_REVEAL';

        // 3. Reset all phase maps & variables in-place
        game.confirmedRoles = new Set();
        game.mafiaVotes = new Map();
        game.dayVotes = new Map();
        game.doctorChoice = '';
        game.detectiveChoice = '';
        game.mafiaTarget = '';
        game.killedPlayer = '';
        game.votedPlayer = '';
        game.isSaved = false;

        // 4. Restore active connected players
        const activeMap = new Map();
        game.players.forEach(p => {
            if (!p.isDisconnected) {
                p.isAlive = true;
                p.isReady = true;
                activeMap.set(p.nickname, p);
            }
        });
        game.players = Array.from(activeMap.values());
    }

    initGame(room) {
        if (!room || !room.roomId) return;
        const roomIdUpper = room.roomId.toUpperCase();
        room.status = 'IN_GAME';

        let game = this.getGame(roomIdUpper);

        if (game) {
            // Server-authoritative Next Round reset: keep existing Game object instance alive!
            this.resetForNextRound(game);
        } else {
            // First Round creation
            const activeMap = new Map();
            room.players.forEach(p => {
                if (!p.isDisconnected) {
                    p.isAlive = true;
                    p.isReady = true;
                    activeMap.set(p.nickname, p);
                }
            });

            game = {
                roomId: roomIdUpper,
                players: Array.from(activeMap.values()),
                round: 1,
                phase: 'ROLE_REVEAL',
                confirmedRoles: new Set(),
                mafiaVotes: new Map(),
                dayVotes: new Map(),
                doctorChoice: '',
                detectiveChoice: '',
                mafiaTarget: '',
                killedPlayer: '',
                votedPlayer: '',
                isSaved: false
            };

            this.games.set(roomIdUpper, game);
            console.log(`[MAFIA SERVER] ROUND 1 Game Object created for room ${roomIdUpper}`);
        }

        // Reassign roles safely using anti-consecutive algorithm
        RoleManager.assignRolesToPlayers(game.players);

        // Emit roleAssigned and gameStarted ONLY to active connected sockets
        game.players.forEach(p => {
            if (!p.isDisconnected && p.socketId) {
                this.io.to(p.socketId).emit('roleAssigned', { role: p.role });
                this.io.to(p.socketId).emit('gameStarted', { roomId: game.roomId, role: p.role });
            }
        });

        console.log(`[MAFIA SERVER] ROUND ${game.round} | ROLE_REVEAL initialized for room ${game.roomId} | Active players: ${game.players.length}`);

        // Brand-new 30-second Auto-Start Failsafe for ROLE_REVEAL phase
        this.timerManager.startPhaseTimer(game.roomId, 30, () => {
            const gameNow = this.getGame(game.roomId);
            if (gameNow && gameNow.phase === 'ROLE_REVEAL') {
                console.log(`[MAFIA SERVER] ROUND ${gameNow.round} | 30s ROLE_REVEAL Auto-Start Failsafe Triggered. Starting Night.`);
                this.startNightPhase(gameNow);
            }
        });
    }

    confirmRole(roomId, socketId) {
        const game = this.getGame(roomId);
        if (!game) {
            console.log(`[MAFIA SERVER] confirmRole ignored: room ${roomId} not found`);
            return;
        }

        if (game.phase !== 'ROLE_REVEAL') {
            console.log(`[MAFIA SERVER] confirmRole ignored: room ${game.roomId} phase is ${game.phase}, not ROLE_REVEAL`);
            return;
        }

        // Verify socket belongs to an active player in this room
        const player = game.players.find(p => p.socketId === socketId && !p.isDisconnected);
        if (!player) {
            console.log(`[MAFIA SERVER] confirmRole ignored: socket ${socketId} not in active player list for room ${game.roomId}`);
            return;
        }

        game.confirmedRoles.add(socketId);

        const activePlayers = game.players.filter(p => !p.isDisconnected);
        let confirmedCount = 0;
        activePlayers.forEach(p => {
            if (game.confirmedRoles.has(p.socketId)) confirmedCount++;
        });

        console.log(`[MAFIA SERVER] ROUND ${game.round} | ROLE_REVEAL | ${player.nickname} confirmed (${confirmedCount}/${activePlayers.length} active) | socketId: ${socketId}`);

        if (confirmedCount >= activePlayers.length && activePlayers.length > 0) {
            console.log(`[MAFIA SERVER] ROUND ${game.round} | All ${activePlayers.length} active players confirmed! Cancelling 30s timer & starting Night Phase.`);
            this.timerManager.cancelPhaseTimer(game.roomId);
            this.startNightPhase(game);
        }
    }

    startNightPhase(game) {
        game.phase = 'NIGHT_START';
        game.mafiaVotes.clear();
        game.doctorChoice = '';
        game.detectiveChoice = '';
        game.mafiaTarget = '';
        game.killedPlayer = '';
        game.isSaved = false;

        console.log(`[MAFIA SERVER] ROUND ${game.round} | NIGHT_START | Room ${game.roomId}`);
        this.io.to(game.roomId).emit('nightStarted', { round: game.round });

        // Wait 4 seconds for night start audio/text, then trigger Mafia turn
        this.timerManager.startPhaseTimer(game.roomId, 4, () => {
            if (game.phase === 'NIGHT_START') {
                this.startMafiaTurn(game);
            }
        });
    }

    startMafiaTurn(game) {
        game.phase = 'MAFIA_TURN';
        const alivePlayers = game.players.filter(p => p.isAlive);
        const validTargets = alivePlayers.filter(p => p.role !== 'Mafia').map(p => p.nickname);

        console.log(`[MAFIA SERVER] ROUND ${game.round} | MAFIA_TURN | Room ${game.roomId} | Valid Targets: ${validTargets.join(', ')}`);
        this.io.to(game.roomId).emit('mafiaTurn', { validTargets });

        // Timer for Mafia action (30 seconds)
        this.timerManager.startPhaseTimer(game.roomId, 30, () => {
            if (game.phase === 'MAFIA_TURN') {
                this.resolveMafiaTurn(game);
            }
        });
    }

    handleMafiaVote(roomId, socketId, targetNickname) {
        const game = this.getGame(roomId);
        if (!game || game.phase !== 'MAFIA_TURN') return;

        game.mafiaVotes.set(socketId, targetNickname);

        const livingMafia = game.players.filter(p => p.isAlive && p.role === 'Mafia');
        if (game.mafiaVotes.size >= livingMafia.length) {
            this.timerManager.cancelPhaseTimer(game.roomId);
            // Standard 2-second action transition delay
            this.timerManager.startPhaseTimer(game.roomId, 2, () => {
                if (game.phase === 'MAFIA_TURN') {
                    this.resolveMafiaTurn(game);
                }
            });
        }
    }

    resolveMafiaTurn(game) {
        if (game.phase !== 'MAFIA_TURN') return;

        // Tally Mafia votes
        if (game.mafiaVotes.size > 0) {
            const voteCounts = {};
            game.mafiaVotes.forEach((target) => {
                voteCounts[target] = (voteCounts[target] || 0) + 1;
            });
            let maxVotes = 0;
            let chosenTarget = '';
            for (const [target, count] of Object.entries(voteCounts)) {
                if (count > maxVotes) {
                    maxVotes = count;
                    chosenTarget = target;
                }
            }
            game.mafiaTarget = chosenTarget;
        }

        this.startDoctorTurn(game);
    }

    startDoctorTurn(game) {
        game.phase = 'DOCTOR_TURN';
        const alivePlayers = game.players.filter(p => p.isAlive);
        const doctorPlayer = alivePlayers.find(p => p.role === 'Doctor');
        const validTargets = alivePlayers.map(p => p.nickname);

        console.log(`[MAFIA SERVER] ROUND ${game.round} | DOCTOR_TURN | Room ${game.roomId}`);
        this.io.to(game.roomId).emit('doctorTurn', { validTargets });

        if (!doctorPlayer) {
            // Anti-meta bluff timing for dead/absent Doctor (5 to 8 sec delay)
            const bluffDelay = 5 + Math.floor(Math.random() * 4);
            this.timerManager.startPhaseTimer(game.roomId, bluffDelay, () => {
                if (game.phase === 'DOCTOR_TURN') {
                    this.startDetectiveTurn(game);
                }
            });
        } else {
            this.timerManager.startPhaseTimer(game.roomId, 30, () => {
                if (game.phase === 'DOCTOR_TURN') {
                    this.startDetectiveTurn(game);
                }
            });
        }
    }

    handleDoctorChoice(roomId, socketId, targetNickname) {
        const game = this.getGame(roomId);
        if (!game || game.phase !== 'DOCTOR_TURN') return;

        game.doctorChoice = targetNickname;
        this.timerManager.cancelPhaseTimer(game.roomId);

        // Obscured 4-6 second delay to prevent timing leaks about role presence
        const actionDelay = 4 + Math.floor(Math.random() * 3);
        this.timerManager.startPhaseTimer(game.roomId, actionDelay, () => {
            if (game.phase === 'DOCTOR_TURN') {
                this.startDetectiveTurn(game);
            }
        });
    }

    startDetectiveTurn(game) {
        game.phase = 'DETECTIVE_TURN';
        const alivePlayers = game.players.filter(p => p.isAlive);
        const detectivePlayer = alivePlayers.find(p => p.role === 'Detective');
        const validTargets = alivePlayers.filter(p => p.role !== 'Detective').map(p => p.nickname);

        console.log(`[MAFIA SERVER] ROUND ${game.round} | DETECTIVE_TURN | Room ${game.roomId}`);
        this.io.to(game.roomId).emit('detectiveTurn', { validTargets });

        if (!detectivePlayer) {
            // Anti-meta bluff timing for dead/absent Detective (5 to 8 sec delay)
            const bluffDelay = 5 + Math.floor(Math.random() * 4);
            this.timerManager.startPhaseTimer(game.roomId, bluffDelay, () => {
                if (game.phase === 'DETECTIVE_TURN') {
                    this.startDayPhase(game);
                }
            });
        } else {
            this.timerManager.startPhaseTimer(game.roomId, 30, () => {
                if (game.phase === 'DETECTIVE_TURN') {
                    this.startDayPhase(game);
                }
            });
        }
    }

    handleDetectiveChoice(roomId, socketId, targetNickname) {
        const game = this.getGame(roomId);
        if (!game || game.phase !== 'DETECTIVE_TURN') return;

        game.detectiveChoice = targetNickname;
        const targetPlayer = game.players.find(p => p.nickname === targetNickname);
        const isMafia = targetPlayer && targetPlayer.role === 'Mafia';
        const resultStr = isMafia ? 'MAFIA' : 'INNOCENT';

        // Send investigation result exclusively to Detective socket
        this.io.to(socketId).emit('detectiveResult', {
            target: targetNickname,
            result: resultStr
        });

        this.timerManager.cancelPhaseTimer(game.roomId);

        // Obscured 4-6 second delay for Detective result card before Day phase
        const actionDelay = 4 + Math.floor(Math.random() * 3);
        this.timerManager.startPhaseTimer(game.roomId, actionDelay, () => {
            if (game.phase === 'DETECTIVE_TURN') {
                this.startDayPhase(game);
            }
        });
    }

    startDayPhase(game) {
        game.phase = 'DAY_START';
        this.resolveNightOutcome(game);

        console.log(`[MAFIA SERVER] ROUND ${game.round} | DAY_START | Room ${game.roomId}`);
        this.io.to(game.roomId).emit('dayStarted', { round: game.round });

        // Play day sound & text, then reveal results
        this.timerManager.startPhaseTimer(game.roomId, 4, () => {
            if (game.phase === 'DAY_START') {
                this.announceDayResults(game);
            }
        });
    }

    resolveNightOutcome(game) {
        game.isSaved = !!(game.doctorChoice && game.doctorChoice === game.mafiaTarget);

        if (!game.isSaved && game.mafiaTarget) {
            game.killedPlayer = game.mafiaTarget;
            const victim = game.players.find(p => p.nickname === game.killedPlayer);
            if (victim) {
                victim.isAlive = false;
                this.io.to(game.roomId).emit('playerEliminated', { player: victim.nickname, role: victim.role });
            }
        } else {
            game.killedPlayer = '';
        }
    }

    announceDayResults(game) {
        game.phase = 'DAY_RESULTS';
        const victim = game.players.find(p => p.nickname === game.killedPlayer);

        console.log(`[MAFIA SERVER] ROUND ${game.round} | DAY_RESULTS | Room ${game.roomId} | Killed: ${game.killedPlayer || 'None'}`);
        this.io.to(game.roomId).emit('dayResults', {
            killedPlayer: game.killedPlayer,
            role: victim ? victim.role : '',
            isSaved: game.isSaved
        });

        this.timerManager.startPhaseTimer(game.roomId, 6, () => {
            if (game.phase !== 'DAY_RESULTS') return;
            if (this.checkWinConditions(game)) return;
            this.startVotingPhase(game);
        });
    }

    startVotingPhase(game) {
        game.phase = 'VOTING';
        game.dayVotes.clear();
        const alivePlayers = game.players.filter(p => p.isAlive);

        console.log(`[MAFIA SERVER] ROUND ${game.round} | VOTING | Room ${game.roomId}`);
        // Send customized target list to each player excluding self-voting
        alivePlayers.forEach(voter => {
            const targets = alivePlayers.filter(p => p.nickname !== voter.nickname).map(p => p.nickname);
            this.io.to(voter.socketId).emit('votingStarted', { validTargets: targets });
        });

        this.timerManager.startPhaseTimer(game.roomId, 30, () => {
            if (game.phase === 'VOTING') {
                this.resolveVotingPhase(game);
            }
        });
    }

    handleDayVote(roomId, socketId, targetNickname) {
        const game = this.getGame(roomId);
        if (!game || game.phase !== 'VOTING') return;

        game.dayVotes.set(socketId, targetNickname);

        const aliveCount = game.players.filter(p => p.isAlive).length;
        if (game.dayVotes.size >= aliveCount) {
            this.timerManager.cancelPhaseTimer(game.roomId);
            // 2-second transition after all votes submitted
            this.timerManager.startPhaseTimer(game.roomId, 2, () => {
                if (game.phase === 'VOTING') {
                    this.resolveVotingPhase(game);
                }
            });
        }
    }

    resolveVotingPhase(game) {
        if (game.phase !== 'VOTING') return;

        let votedOut = 'NONE';
        let isTie = false;

        if (game.dayVotes.size > 0) {
            const voteCounts = {};
            game.dayVotes.forEach((target) => {
                if (target && target !== 'SKIP') {
                    voteCounts[target] = (voteCounts[target] || 0) + 1;
                }
            });

            let maxVotes = 0;
            const topCandidates = [];

            for (const [target, count] of Object.entries(voteCounts)) {
                if (count > maxVotes) {
                    maxVotes = count;
                    topCandidates.length = 0;
                    topCandidates.push(target);
                } else if (count === maxVotes && count > 0) {
                    topCandidates.push(target);
                }
            }

            if (topCandidates.length === 1) {
                votedOut = topCandidates[0];
            } else if (topCandidates.length > 1) {
                votedOut = 'NONE';
                isTie = true;
            }
        }

        let roleRevealed = '';
        if (votedOut !== 'NONE') {
            const victim = game.players.find(p => p.nickname === votedOut);
            if (victim) {
                victim.isAlive = false;
                roleRevealed = victim.role;
                this.io.to(game.roomId).emit('playerEliminated', { player: victim.nickname, role: victim.role });
            }
        }

        console.log(`[MAFIA SERVER] ROUND ${game.round} | VOTE_RESULTS | Voted Out: ${votedOut} | Role: ${roleRevealed} | Tie: ${isTie}`);
        this.io.to(game.roomId).emit('voteResults', {
            votedPlayer: votedOut,
            role: roleRevealed,
            isTie: isTie
        });

        this.timerManager.startPhaseTimer(game.roomId, 6, () => {
            if (game.phase !== 'DAY_RESULTS' && game.phase !== 'VOTING') return;
            if (this.checkWinConditions(game)) return;
            this.startNightPhase(game);
        });
    }

    checkWinConditions(game) {
        const alivePlayers = game.players.filter(p => p.isAlive);
        const aliveMafia = alivePlayers.filter(p => p.role === 'Mafia');
        const mafiaPlayers = game.players.filter(p => p.role === 'Mafia').map(p => p.nickname);
        const allRoles = game.players.map(p => ({ nickname: p.nickname, role: p.role, isAlive: p.isAlive }));

        if (aliveMafia.length === 0) {
            game.phase = 'GAME_OVER';
            console.log(`[MAFIA SERVER] ROUND ${game.round} | GAME_OVER | Winner: Town`);
            this.io.to(game.roomId).emit('gameOver', { winner: 'Town', mafiaPlayers, allRoles });
            return true;
        } else if (aliveMafia.length >= alivePlayers.length - aliveMafia.length) {
            game.phase = 'GAME_OVER';
            console.log(`[MAFIA SERVER] ROUND ${game.round} | GAME_OVER | Winner: Mafia`);
            this.io.to(game.roomId).emit('gameOver', { winner: 'Mafia', mafiaPlayers, allRoles });
            return true;
        }
        return false;
    }

    getValidTargetsForPhase(game, player) {
        const alivePlayers = game.players.filter(p => p.isAlive);
        if (game.phase === 'MAFIA_TURN' && player.role === 'Mafia') {
            return alivePlayers.filter(p => p.role !== 'Mafia').map(p => p.nickname);
        } else if (game.phase === 'DOCTOR_TURN' && player.role === 'Doctor') {
            return alivePlayers.map(p => p.nickname);
        } else if (game.phase === 'DETECTIVE_TURN' && player.role === 'Detective') {
            return alivePlayers.filter(p => p.role !== 'Detective').map(p => p.nickname);
        } else if (game.phase === 'VOTING') {
            return alivePlayers.filter(p => p.nickname !== player.nickname).map(p => p.nickname);
        }
        return [];
    }

    handleRejoin(roomId, socketId, nickname) {
        const game = this.getGame(roomId);
        if (!game) return;

        const player = game.players.find(p => p.nickname === nickname || p.socketId === socketId);
        if (player) {
            player.socketId = socketId;
            const alivePlayers = game.players.filter(p => p.isAlive).map(p => p.nickname);
            const validTargets = this.getValidTargetsForPhase(game, player);

            console.log(`[MAFIA SERVER] Player ${nickname} rejoined room ${game.roomId} in phase ${game.phase}`);

            // Emit complete state sync for rejoining socket
            this.io.to(socketId).emit('syncGameState', {
                roomId: game.roomId,
                phase: game.phase,
                round: game.round,
                role: player.role,
                isAlive: player.isAlive,
                alivePlayers: alivePlayers,
                validTargets: validTargets,
                remainingSeconds: this.timerManager.getRemainingSeconds(game.roomId),
                killedPlayer: game.killedPlayer,
                votedPlayer: game.votedPlayer,
                isSaved: game.isSaved
            });

            this.io.to(socketId).emit('roleAssigned', { role: player.role });
            this.io.to(socketId).emit('gameStarted', { roomId: game.roomId, role: player.role });
        }
    }
}

module.exports = GameManager;
