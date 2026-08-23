const RoleManager = require('./RoleManager');

class GameManager {
    constructor(io, timerManager) {
        this.io = io;
        this.timerManager = timerManager;
        this.games = new Map(); // roomId -> GameObject
    }

    initGame(room) {
        room.status = 'IN_GAME';
        
        // Assign roles
        RoleManager.assignRolesToPlayers(room.players);

        const game = {
            roomId: room.roomId,
            players: room.players,
            round: 1,
            phase: 'ROLE_REVEAL', // ROLE_REVEAL, NIGHT_START, MAFIA_TURN, DOCTOR_TURN, DETECTIVE_TURN, DAY_START, DAY_RESULTS, VOTING, GAME_OVER
            confirmedRoles: new Set(),
            mafiaVotes: new Map(), // voterSocketId -> targetNickname
            doctorChoice: '',
            detectiveChoice: '',
            dayVotes: new Map(), // voterSocketId -> targetNickname
            mafiaTarget: '',
            killedPlayer: '',
            votedPlayer: '',
            isSaved: false
        };

        this.games.set(room.roomId, game);

        // Send individual role to each player socket privately in both gameStarted and roleAssigned
        room.players.forEach(p => {
            this.io.to(p.socketId).emit('roleAssigned', { role: p.role });
            this.io.to(p.socketId).emit('gameStarted', { roomId: room.roomId, role: p.role });
        });
    }

    getGame(roomId) {
        return this.games.get(roomId);
    }

    confirmRole(roomId, socketId) {
        const game = this.games.get(roomId);
        if (!game || game.phase !== 'ROLE_REVEAL') return;

        game.confirmedRoles.add(socketId);

        const activeSockets = game.players.filter(p => !p.isDisconnected).map(p => p.socketId);
        let confirmedCount = 0;
        activeSockets.forEach(sId => {
            if (game.confirmedRoles.has(sId)) confirmedCount++;
        });

        if (confirmedCount >= activeSockets.length && activeSockets.length > 0) {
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

        this.io.to(game.roomId).emit('nightStarted', { round: game.round });

        // Wait 4 seconds for night start audio/text, then trigger Mafia turn
        this.timerManager.startPhaseTimer(game.roomId, 4, () => {
            this.startMafiaTurn(game);
        });
    }

    startMafiaTurn(game) {
        game.phase = 'MAFIA_TURN';
        const alivePlayers = game.players.filter(p => p.isAlive);
        const livingMafia = alivePlayers.filter(p => p.role === 'Mafia');
        const validTargets = alivePlayers.filter(p => p.role !== 'Mafia').map(p => p.nickname);

        this.io.to(game.roomId).emit('mafiaTurn', { validTargets });

        // Timer for Mafia action (30 seconds)
        this.timerManager.startPhaseTimer(game.roomId, 30, () => {
            this.resolveMafiaTurn(game);
        });
    }

    handleMafiaVote(roomId, socketId, targetNickname) {
        const game = this.games.get(roomId);
        if (!game || game.phase !== 'MAFIA_TURN') return;

        game.mafiaVotes.set(socketId, targetNickname);

        const livingMafia = game.players.filter(p => p.isAlive && p.role === 'Mafia');
        if (game.mafiaVotes.size >= livingMafia.length) {
            // Smooth 3-second grace transition delay
            this.timerManager.startPhaseTimer(game.roomId, 3, () => {
                this.resolveMafiaTurn(game);
            });
        }
    }

    resolveMafiaTurn(game) {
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

        this.io.to(game.roomId).emit('doctorTurn', { validTargets });

        if (!doctorPlayer) {
            // Anti-meta bluff timing for dead Doctor (5 to 8 sec delay)
            const bluffDelay = 5 + Math.floor(Math.random() * 4);
            this.timerManager.startPhaseTimer(game.roomId, bluffDelay, () => {
                this.startDetectiveTurn(game);
            });
        } else {
            this.timerManager.startPhaseTimer(game.roomId, 30, () => {
                this.startDetectiveTurn(game);
            });
        }
    }

    handleDoctorChoice(roomId, socketId, targetNickname) {
        const game = this.games.get(roomId);
        if (!game || game.phase !== 'DOCTOR_TURN') return;

        game.doctorChoice = targetNickname;
        // Smooth 3-second grace transition delay
        this.timerManager.startPhaseTimer(game.roomId, 3, () => {
            this.startDetectiveTurn(game);
        });
    }

    startDetectiveTurn(game) {
        game.phase = 'DETECTIVE_TURN';
        const alivePlayers = game.players.filter(p => p.isAlive);
        const detectivePlayer = alivePlayers.find(p => p.role === 'Detective');
        const validTargets = alivePlayers.filter(p => p.role !== 'Detective').map(p => p.nickname);

        this.io.to(game.roomId).emit('detectiveTurn', { validTargets });

        if (!detectivePlayer) {
            // Anti-meta bluff timing for dead Detective
            const bluffDelay = 5 + Math.floor(Math.random() * 4);
            this.timerManager.startPhaseTimer(game.roomId, bluffDelay, () => {
                this.startDayPhase(game);
            });
        } else {
            this.timerManager.startPhaseTimer(game.roomId, 30, () => {
                this.startDayPhase(game);
            });
        }
    }

    handleDetectiveChoice(roomId, socketId, targetNickname) {
        const game = this.games.get(roomId);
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

        // 6-second delay to allow Detective to read result card before Day phase
        this.timerManager.startPhaseTimer(game.roomId, 6, () => {
            this.startDayPhase(game);
        });
    }

    startDayPhase(game) {
        game.phase = 'DAY_START';
        this.resolveNightOutcome(game);

        this.io.to(game.roomId).emit('dayStarted', { round: game.round });

        // Play day sound & text, then reveal results
        this.timerManager.startPhaseTimer(game.roomId, 4, () => {
            this.announceDayResults(game);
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

        this.io.to(game.roomId).emit('dayResults', {
            killedPlayer: game.killedPlayer,
            role: victim ? victim.role : '',
            isSaved: game.isSaved
        });

        this.timerManager.startPhaseTimer(game.roomId, 6, () => {
            if (this.checkWinConditions(game)) return;
            this.startVotingPhase(game);
        });
    }

    startVotingPhase(game) {
        game.phase = 'VOTING';
        game.dayVotes.clear();
        const alivePlayers = game.players.filter(p => p.isAlive).map(p => p.nickname);

        this.io.to(game.roomId).emit('votingStarted', { validTargets: alivePlayers });

        this.timerManager.startPhaseTimer(game.roomId, 30, () => {
            this.resolveVotingPhase(game);
        });
    }

    handleDayVote(roomId, socketId, targetNickname) {
        const game = this.games.get(roomId);
        if (!game || game.phase !== 'VOTING') return;

        game.dayVotes.set(socketId, targetNickname);

        const aliveCount = game.players.filter(p => p.isAlive).length;
        if (game.dayVotes.size >= aliveCount) {
            this.timerManager.clearTimer(roomId);
            this.resolveVotingPhase(game);
        }
    }

    resolveVotingPhase(game) {
        let votedOut = 'NONE';
        if (game.dayVotes.size > 0) {
            const voteCounts = {};
            game.dayVotes.forEach((target) => {
                if (target && target !== 'SKIP') {
                    voteCounts[target] = (voteCounts[target] || 0) + 1;
                }
            });

            let maxVotes = 0;
            let winnerCandidate = 'NONE';
            for (const [target, count] of Object.entries(voteCounts)) {
                if (count > maxVotes) {
                    maxVotes = count;
                    winnerCandidate = target;
                }
            }
            if (maxVotes > 0) {
                votedOut = winnerCandidate;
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

        this.io.to(game.roomId).emit('voteResults', {
            votedPlayer: votedOut,
            role: roleRevealed
        });

        this.timerManager.startPhaseTimer(game.roomId, 6, () => {
            if (this.checkWinConditions(game)) return;
            game.round++;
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
            this.io.to(game.roomId).emit('gameOver', { winner: 'Town', mafiaPlayers, allRoles });
            return true;
        } else if (aliveMafia.length >= alivePlayers.length - aliveMafia.length) {
            game.phase = 'GAME_OVER';
            this.io.to(game.roomId).emit('gameOver', { winner: 'Mafia', mafiaPlayers, allRoles });
            return true;
        }
        return false;
    }

    handleRejoin(roomId, socketId, nickname) {
        const game = this.games.get(roomId);
        if (!game) return;

        const player = game.players.find(p => p.nickname === nickname);
        if (player) {
            player.socketId = socketId;
            this.io.to(socketId).emit('roleAssigned', { role: player.role });
            this.io.to(socketId).emit('phaseTimerSync', {
                remainingSeconds: this.timerManager.getRemainingSeconds(roomId)
            });
        }
    }
}

module.exports = GameManager;
