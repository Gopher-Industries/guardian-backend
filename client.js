const { io } = require('socket.io-client');

// Pass a login token (from POST /api/v1/auth/login), not a user ID.
const token = process.argv[2] || process.env.TOKEN;
const wsUrl = process.argv[3] || process.env.WS_URL || 'http://localhost:3000';

if (!token) {
  console.error('Usage: node client.js <loginToken> [wsUrl]');
  process.exit(1);
}

const socket = io(wsUrl, { transports: ['websocket'] });

socket.on('connect', () => {
  socket.emit('register', token, (res) => console.log('register', res));
  console.log('connected', socket.id);
});

socket.on('notification:new', (payload) => {
  console.log('notification:new', payload);
});

socket.on('registerError', (err) => {
  console.error('registerError', err);
});

socket.on('disconnect', (reason) => {
  console.log('disconnected', reason);
});
