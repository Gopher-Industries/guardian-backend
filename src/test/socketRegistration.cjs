process.env.NODE_ENV = 'test';

const http = require('http');
const jwt = require('jsonwebtoken');
const { expect } = require('chai');
const { Server } = require('socket.io');
const { io: ioClient } = require('socket.io-client');

const { attachSocketHandlers, userIdFromToken } = require('../config/socketHandlers');

const SECRET = 'socket-test-secret';
const ALICE = '64b000000000000000000001';
const BOB = '64b000000000000000000002';

const tokenFor = (userId, opts = {}) =>
  jwt.sign({ _id: userId, email: `${userId}@example.com` }, SECRET, { expiresIn: '1h', ...opts });

// Resolves with the first `event` payload, or 'none' after `ms`.
function nextEvent(socket, event, ms = 300) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('none'), ms);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe('Socket registration requires a login token', () => {
  let httpServer;
  let io;
  let url;
  let handlers;
  const clients = [];
  // Lets a test move the server's clock forward, e.g. past a token's expiry.
  let clockOffsetMs = 0;

  before((done) => {
    httpServer = http.createServer();
    io = new Server(httpServer);
    handlers = attachSocketHandlers(io, { secret: SECRET, now: () => Date.now() + clockOffsetMs });
    httpServer.listen(0, '127.0.0.1', () => {
      url = `http://127.0.0.1:${httpServer.address().port}`;
      done();
    });
  });

  afterEach(() => {
    clockOffsetMs = 0;
    while (clients.length) clients.pop().close();
  });

  after((done) => {
    io.close();
    httpServer.close(() => done());
  });

  function connect() {
    return new Promise((resolve, reject) => {
      const socket = ioClient(url, { transports: ['websocket'], reconnection: false });
      clients.push(socket);
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', reject);
    });
  }

  describe('register (notifications)', () => {
    it('rejects a plain user ID and does not deliver that user\'s notifications', async () => {
      const attacker = await connect();
      const errorEvent = nextEvent(attacker, 'registerError');

      const res = await attacker.emitWithAck('register', ALICE);
      expect(res).to.deep.equal({ ok: false, message: 'Invalid or expired token.' });
      expect(await errorEvent).to.deep.equal({ message: 'Invalid or expired token.' });

      const received = nextEvent(attacker, 'notification:new');
      handlers.emitToUser(ALICE, 'notification:new', { title: 'Private' });
      expect(await received).to.equal('none');
      expect(handlers.connectedUsers[ALICE]).to.equal(undefined);
    });

    it('delivers notifications to the user named in a valid token', async () => {
      const alice = await connect();
      expect(await alice.emitWithAck('register', tokenFor(ALICE))).to.deep.equal({ ok: true });

      const received = nextEvent(alice, 'notification:new');
      handlers.emitToUser(ALICE, 'notification:new', { title: 'Hello Alice' });
      expect(await received).to.deep.equal({ title: 'Hello Alice' });
    });

    it('accepts a token with the Bearer prefix', async () => {
      const alice = await connect();
      expect(await alice.emitWithAck('register', `Bearer ${tokenFor(ALICE)}`)).to.deep.equal({ ok: true });
    });

    it('does not let one user\'s token receive another user\'s notifications', async () => {
      const alice = await connect();
      await alice.emitWithAck('register', tokenFor(ALICE));

      const received = nextEvent(alice, 'notification:new');
      handlers.emitToUser(BOB, 'notification:new', { title: 'For Bob' });
      expect(await received).to.equal('none');
    });

    it('rejects a token signed with a different secret', async () => {
      const socket = await connect();
      const forged = jwt.sign({ _id: ALICE }, 'not-the-server-secret', { expiresIn: '1h' });
      expect((await socket.emitWithAck('register', forged)).ok).to.equal(false);
      expect(handlers.connectedUsers[ALICE]).to.equal(undefined);
    });

    it('rejects an expired token', async () => {
      const socket = await connect();
      const expired = tokenFor(ALICE, { expiresIn: -10 });
      expect((await socket.emitWithAck('register', expired)).ok).to.equal(false);
    });

    it('rejects an unsigned token (alg none)', async () => {
      const socket = await connect();
      const unsigned = jwt.sign({ _id: ALICE }, null, { algorithm: 'none' });
      expect((await socket.emitWithAck('register', unsigned)).ok).to.equal(false);
    });

    it('rejects tokens made for another purpose, such as password reset links', async () => {
      const socket = await connect();
      const resetToken = jwt.sign({ _id: ALICE, purpose: 'password_reset' }, SECRET, { expiresIn: '15m' });
      expect((await socket.emitWithAck('register', resetToken)).ok).to.equal(false);
      expect((await socket.emitWithAck('registerMessaging', resetToken)).ok).to.equal(false);
      expect(handlers.connectedUsers[ALICE]).to.equal(undefined);
      expect(handlers.messagingUsers[ALICE]).to.equal(undefined);
    });

    it('rejects a password reset token as the app creates it today (user ID only)', async () => {
      const socket = await connect();
      // Same shape as the token in a password reset link: only _id, 15 minutes.
      const resetToken = jwt.sign({ _id: ALICE }, SECRET, { expiresIn: '15m' });
      expect((await socket.emitWithAck('register', resetToken)).ok).to.equal(false);
      expect((await socket.emitWithAck('registerMessaging', resetToken)).ok).to.equal(false);
      expect(handlers.connectedUsers[ALICE]).to.equal(undefined);
      expect(handlers.messagingUsers[ALICE]).to.equal(undefined);
    });

    it('rejects a token with no expiry time', async () => {
      const socket = await connect();
      const noExpiry = jwt.sign({ _id: ALICE, email: `${ALICE}@example.com` }, SECRET);
      expect((await socket.emitWithAck('register', noExpiry)).ok).to.equal(false);
      expect((await socket.emitWithAck('registerMessaging', noExpiry)).ok).to.equal(false);
    });

    it('rejects empty and non-string values', async () => {
      const socket = await connect();
      for (const value of [null, '', 123, { _id: ALICE }]) {
        expect((await socket.emitWithAck('register', value)).ok).to.equal(false);
      }
      expect(handlers.connectedUsers[ALICE]).to.equal(undefined);
    });

    it('still works for clients that send no acknowledgement callback', async () => {
      const alice = await connect();
      alice.emit('register', tokenFor(ALICE));
      // A round trip with an ack makes sure the first event was handled.
      await alice.emitWithAck('register', tokenFor(ALICE));
      expect(handlers.connectedUsers[ALICE]).to.be.a('string');
    });

    it('removes the user when the socket disconnects', async () => {
      const alice = await connect();
      await alice.emitWithAck('register', tokenFor(ALICE));
      expect(handlers.connectedUsers[ALICE]).to.be.a('string');

      alice.close();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(handlers.connectedUsers[ALICE]).to.equal(undefined);
    });

    it('does not remove a newer socket when an older one for the same user disconnects', async () => {
      const oldTab = await connect();
      await oldTab.emitWithAck('register', tokenFor(ALICE));
      const newTab = await connect();
      await newTab.emitWithAck('register', tokenFor(ALICE));

      oldTab.close();
      await new Promise((resolve) => setTimeout(resolve, 100));

      const received = nextEvent(newTab, 'notification:new');
      handlers.emitToUser(ALICE, 'notification:new', { title: 'Still here' });
      expect(await received).to.deep.equal({ title: 'Still here' });
    });
  });

  describe('registerMessaging', () => {
    it('rejects a bad token with messagingAuthError', async () => {
      const socket = await connect();
      const errorEvent = nextEvent(socket, 'messagingAuthError');
      expect((await socket.emitWithAck('registerMessaging', ALICE)).ok).to.equal(false);
      expect(await errorEvent).to.deep.equal({ message: 'Invalid or expired token.' });
      expect(handlers.messagingUsers[ALICE]).to.equal(undefined);
    });

    it('delivers messages to the user named in a valid token', async () => {
      const alice = await connect();
      expect(await alice.emitWithAck('registerMessaging', tokenFor(ALICE))).to.deep.equal({ ok: true });

      const received = nextEvent(alice, 'message:new');
      handlers.emitMessageToUser(ALICE, 'message:new', { text: 'Hi' });
      expect(await received).to.deep.equal({ text: 'Hi' });
    });
  });

  describe('when the login token expires', () => {
    const EXPIRED = { message: 'Your login token has expired. Register again with a new token.' };

    it('keeps sending notifications while the token is still valid', async () => {
      const alice = await connect();
      await alice.emitWithAck('register', tokenFor(ALICE, { expiresIn: 60 }));

      clockOffsetMs = 50 * 1000;
      const received = nextEvent(alice, 'notification:new');
      handlers.emitToUser(ALICE, 'notification:new', { title: 'Still valid' });
      expect(await received).to.deep.equal({ title: 'Still valid' });
    });

    it('stops sending notifications and asks the socket to register again', async () => {
      const alice = await connect();
      await alice.emitWithAck('register', tokenFor(ALICE, { expiresIn: 60 }));

      clockOffsetMs = 61 * 1000;
      const errorEvent = nextEvent(alice, 'registerError');
      const received = nextEvent(alice, 'notification:new');
      handlers.emitToUser(ALICE, 'notification:new', { title: 'After expiry' });

      expect(await received).to.equal('none');
      expect(await errorEvent).to.deep.equal(EXPIRED);
      expect(handlers.connectedUsers[ALICE]).to.equal(undefined);
    });

    it('sends again after the socket registers with a new token', async () => {
      const alice = await connect();
      await alice.emitWithAck('register', tokenFor(ALICE, { expiresIn: 60 }));

      clockOffsetMs = 61 * 1000;
      handlers.emitToUser(ALICE, 'notification:new', { title: 'Dropped' });
      expect(await alice.emitWithAck('register', tokenFor(ALICE))).to.deep.equal({ ok: true });

      const received = nextEvent(alice, 'notification:new');
      handlers.emitToUser(ALICE, 'notification:new', { title: 'Back again' });
      expect(await received).to.deep.equal({ title: 'Back again' });
    });

    it('stops sending messages too', async () => {
      const alice = await connect();
      await alice.emitWithAck('registerMessaging', tokenFor(ALICE, { expiresIn: 60 }));

      clockOffsetMs = 61 * 1000;
      const errorEvent = nextEvent(alice, 'messagingAuthError');
      const received = nextEvent(alice, 'message:new');
      handlers.emitMessageToUser(ALICE, 'message:new', { text: 'After expiry' });

      expect(await received).to.equal('none');
      expect(await errorEvent).to.deep.equal(EXPIRED);
      expect(handlers.messagingUsers[ALICE]).to.equal(undefined);
    });
  });

  describe('userIdFromToken', () => {
    it('returns the user ID for a valid login token and null otherwise', () => {
      expect(userIdFromToken(tokenFor(ALICE), SECRET)).to.equal(ALICE);
      expect(userIdFromToken(tokenFor(ALICE), 'other-secret')).to.equal(null);
      expect(userIdFromToken(jwt.sign({ email: 'x@example.com' }, SECRET), SECRET)).to.equal(null);
      expect(userIdFromToken(jwt.sign({ _id: ALICE }, SECRET, { expiresIn: '15m' }), SECRET)).to.equal(null);
      expect(userIdFromToken(tokenFor(ALICE), '')).to.equal(null);
    });
  });
});
