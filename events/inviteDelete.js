module.exports = { name: 'inviteDelete', execute(invite) { require('../utils/invitePanel').schedule(invite.guild); } };
