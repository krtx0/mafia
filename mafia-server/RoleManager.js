const { shuffleArray } = require('./utils');

class RoleManager {
    static generateRoles(playerCount) {
        const roles = [];
        const mafiaCount = playerCount >= 8 ? 2 : 1;

        roles.push('Mafia');

        if (playerCount >= 3) {
            roles.push('Doctor');
        }
        if (playerCount >= 4) {
            roles.push('Detective');
        }

        const remaining = playerCount - roles.length;
        for (let i = 0; i < remaining; i++) {
            roles.push('Villager');
        }

        return shuffleArray(roles);
    }

    static assignRolesToPlayers(players) {
        const roles = this.generateRoles(players.length);
        const roleAssignments = new Map();

        players.forEach((player, index) => {
            player.role = roles[index];
            player.isAlive = true;
            roleAssignments.set(player.socketId, roles[index]);
        });

        return roleAssignments;
    }
}

module.exports = RoleManager;
