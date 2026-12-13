// Socket.IO event handlers for live notifications and messaging.
//
// Clients link their socket to their account by sending their login token:
//   socket.emit('register', token)            -> 'notification:new' events
//   socket.emit('registerMessaging', token)   -> messaging events
// The user ID is always taken from the verified token, never from the client,
// so a socket can only receive events meant for the logged-in user.
// A bad or expired token gets 'registerError' / 'messagingAuthError' back.
// Both events also accept an optional acknowledgement callback: ({ ok }).

const jwt = require('jsonwebtoken');

const INVALID_TOKEN_MESSAGE = 'Invalid or expired token.';

// Returns the user ID from a valid login token, or null.
function userIdFromToken(token, secret = process.env.JWT_SECRET) {
  if (!token || !secret || typeof token !== 'string') return null;

  const rawToken = token.startsWith('Bearer ') ? token.slice(7) : token;

  try {
    const verified = jwt.verify(rawToken, secret, { algorithms: ['HS256'] });
    // Only login tokens: tokens made for something else (for example a
    // password reset link) carry a `purpose` claim and are refused.
    if (!verified || !verified._id || verified.purpose !== undefined) return null;
    return String(verified._id);
  } catch (error) {
    return null;
  }
}

function reply(ack, body) {
  if (typeof ack === 'function') ack(body);
}

// Links a socket to a user in `users` (userId -> socket id).
// `property` is where the socket remembers its user, for cleanup.
function linkSocket(users, socket, property, userId) {
  const previous = socket[property];
  if (previous && previous !== userId && users[previous] === socket.id) {
    delete users[previous];
  }
  users[userId] = socket.id;
  socket[property] = userId;
}

function unlinkSocket(users, socket, property) {
  const userId = socket[property];
  if (userId && users[userId] === socket.id) {
    delete users[userId];
  }
}

function attachSocketHandlers(io, options = {}) {
  const getSecret = () => options.secret || process.env.JWT_SECRET;

  const connectedUsers = Object.create(null);
  const messagingUsers = Object.create(null);

  io.on('connection', socket => {
    socket.on('register', (token, ack) => {
      const userId = userIdFromToken(token, getSecret());
      if (!userId) {
        socket.emit('registerError', { message: INVALID_TOKEN_MESSAGE });
        return reply(ack, { ok: false, message: INVALID_TOKEN_MESSAGE });
      }

      linkSocket(connectedUsers, socket, 'notificationUserId', userId);
      reply(ack, { ok: true });
    });

    socket.on('registerMessaging', (token, ack) => {
      const userId = userIdFromToken(token, getSecret());
      if (!userId) {
        socket.emit('messagingAuthError', { message: INVALID_TOKEN_MESSAGE });
        return reply(ack, { ok: false, message: INVALID_TOKEN_MESSAGE });
      }

      linkSocket(messagingUsers, socket, 'messagingUserId', userId);
      reply(ack, { ok: true });
    });

    socket.on('disconnect', () => {
      unlinkSocket(connectedUsers, socket, 'notificationUserId');
      unlinkSocket(messagingUsers, socket, 'messagingUserId');
    });
  });

  function emitTo(users, userId, event, payload) {
    const sid = users[String(userId)];
    if (sid) io.to(sid).emit(event, payload);
  }

  return {
    emitToUser: (userId, event, payload) => emitTo(connectedUsers, userId, event, payload),
    emitMessageToUser: (userId, event, payload) => emitTo(messagingUsers, userId, event, payload),
    connectedUsers,
    messagingUsers,
  };
}

module.exports = { attachSocketHandlers, userIdFromToken };
