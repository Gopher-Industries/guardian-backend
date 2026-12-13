// Socket.IO event handlers for live notifications and messaging.
//
// Clients link their socket to their account by sending their login token:
//   socket.emit('register', token)            -> 'notification:new' events
//   socket.emit('registerMessaging', token)   -> messaging events
// The user ID is always taken from the verified token, never from the client,
// so a socket can only receive events meant for the logged-in user.
// A bad or expired token gets 'registerError' / 'messagingAuthError' back.
// Both events also accept an optional acknowledgement callback: ({ ok }).
//
// A registration only lasts as long as the token used for it. Once that token
// expires, events stop: the socket gets 'registerError' / 'messagingAuthError'
// and has to register again with a new login token.

const jwt = require('jsonwebtoken');

const INVALID_TOKEN_MESSAGE = 'Invalid or expired token.';
const EXPIRED_TOKEN_MESSAGE = 'Your login token has expired. Register again with a new token.';

// Reads a login token. Returns { userId, expiresAt } (expiresAt in ms), or null.
//
// Only login tokens are accepted. Login and sign-up tokens carry `_id`,
// `email` and an expiry time. Password reset links carry only `_id`, and
// tokens made for any other purpose carry a `purpose` claim, so both are
// refused here.
function readLoginToken(token, secret = process.env.JWT_SECRET, nowMs = Date.now()) {
  if (!token || !secret || typeof token !== 'string') return null;

  const rawToken = token.startsWith('Bearer ') ? token.slice(7) : token;

  try {
    const claims = jwt.verify(rawToken, secret, {
      algorithms: ['HS256'],
      clockTimestamp: Math.floor(nowMs / 1000),
    });
    if (!claims || typeof claims !== 'object') return null;
    if (!claims._id || typeof claims.email !== 'string' || !claims.email) return null;
    if (claims.purpose !== undefined) return null;
    if (typeof claims.exp !== 'number') return null;
    return { userId: String(claims._id), expiresAt: claims.exp * 1000 };
  } catch (error) {
    return null;
  }
}

// Returns the user ID from a valid login token, or null.
function userIdFromToken(token, secret = process.env.JWT_SECRET) {
  const login = readLoginToken(token, secret);
  return login ? login.userId : null;
}

function reply(ack, body) {
  if (typeof ack === 'function') ack(body);
}

function attachSocketHandlers(io, options = {}) {
  const getSecret = () => options.secret || process.env.JWT_SECRET;
  const now = options.now || Date.now;

  // One registry per kind of event. `users` maps userId -> socket id, and
  // `expiresAt` holds when the token used to register runs out.
  // `property` is where the socket remembers its user, for cleanup.
  function createRegistry(property, errorEvent) {
    const users = Object.create(null);
    const expiresAt = Object.create(null);

    function forget(userId) {
      delete users[userId];
      delete expiresAt[userId];
    }

    function link(socket, login) {
      const previous = socket[property];
      if (previous && previous !== login.userId && users[previous] === socket.id) {
        forget(previous);
      }
      users[login.userId] = socket.id;
      expiresAt[login.userId] = login.expiresAt;
      socket[property] = login.userId;
    }

    // Only removes the entry if it still belongs to this socket, so an older
    // tab closing does not cut off a newer one.
    function unlink(socket) {
      const userId = socket[property];
      if (userId && users[userId] === socket.id) {
        forget(userId);
      }
    }

    // Sends only while the token used to register is still valid. Once it has
    // expired, the registration is dropped and the socket is told to register
    // again, so an expired login stops receiving events.
    function emit(userId, event, payload) {
      const key = String(userId);
      const sid = users[key];
      if (!sid) return;

      if (!(now() < expiresAt[key])) {
        forget(key);
        io.to(sid).emit(errorEvent, { message: EXPIRED_TOKEN_MESSAGE });
        return;
      }

      io.to(sid).emit(event, payload);
    }

    function handleRegister(socket) {
      return (token, ack) => {
        const login = readLoginToken(token, getSecret(), now());
        if (!login) {
          socket.emit(errorEvent, { message: INVALID_TOKEN_MESSAGE });
          return reply(ack, { ok: false, message: INVALID_TOKEN_MESSAGE });
        }

        link(socket, login);
        reply(ack, { ok: true });
      };
    }

    return { users, unlink, emit, handleRegister };
  }

  const notifications = createRegistry('notificationUserId', 'registerError');
  const messaging = createRegistry('messagingUserId', 'messagingAuthError');

  io.on('connection', socket => {
    socket.on('register', notifications.handleRegister(socket));
    socket.on('registerMessaging', messaging.handleRegister(socket));

    socket.on('disconnect', () => {
      notifications.unlink(socket);
      messaging.unlink(socket);
    });
  });

  return {
    emitToUser: (userId, event, payload) => notifications.emit(userId, event, payload),
    emitMessageToUser: (userId, event, payload) => messaging.emit(userId, event, payload),
    connectedUsers: notifications.users,
    messagingUsers: messaging.users,
  };
}

module.exports = { attachSocketHandlers, userIdFromToken, readLoginToken };
