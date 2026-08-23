const { shuffleArray } = require('./utils');

class RoleManager {
    static generateRoles(playerCount) {
        const roles = [];

        if (playerCount === 1) {
            return ['Mafia'];
        }
        if (playerCount === 2) {
            return ['Mafia', 'Doctor'];
        }

        // Compulsory roles for 3+ players: Mafia, Doctor, Detective
        const mafiaCount = playerCount >= 8 ? 2 : 1;
        for (let i = 0; i < mafiaCount; i++) {
            roles.push('Mafia');
        }
        roles.push('Doctor');
        roles.push('Detective');

        // Remaining slots get Villager
        const remaining = playerCount - roles.length;
        for (let i = 0; i < remaining; i++) {
            roles.push('Villager');
        }

        return roles;
    }

    static assignRolesToPlayers(players) {
        const baseRoles = this.generateRoles(players.length);
        const roleAssignments = new Map();

        // Attempt shuffles to prevent any player from receiving their consecutive previous role
        let bestRoles = shuffleArray([...baseRoles]);
        let minConflicts = Infinity;

        for (let attempt = 0; attempt < 50; attempt++) {
            const candidateRoles = shuffleArray([...baseRoles]);
            let conflicts = 0;

            for (let i = 0; i < players.length; i++) {
                if (players[i].previousRole && players[i].previousRole === candidateRoles[i]) {
                    conflicts++;
                }
            }

            if (conflicts === 0) {
                bestRoles = candidateRoles;
                break;
            }

            if (conflicts < minConflicts) {
                minConflicts = conflicts;
                bestRoles = candidateRoles;
            }
        }

        players.forEach((player, index) => {
            if (player.role) {
                player.previousRole = player.role;
            }
            player.role = bestRoles[index];
            player.isAlive = true;
            roleAssignments.set(player.socketId, bestRoles[index]);
        });

        return roleAssignments;
    }
}

module.exports = RoleManager;
