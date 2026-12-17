process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'guardian-local-postman-test-only';

const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

async function start() {
  const mongo = await MongoMemoryServer.create({
    instance: { dbName: 'guardian_postman_test' }
  });

  process.env.MONGODB_URI = mongo.getUri();
  process.env.TEST_MONGODB_URI = mongo.getUri();

  await mongoose.connect(mongo.getUri());

  const createTestApp = require('../src/test/helpers/testApp.cjs');
  const { seedRoles } = require('../src/test/helpers/fixtures.cjs');

  await seedRoles();

  const app = createTestApp();

  const server = app.listen(5050, '127.0.0.1', () => {
    console.log('Guardian Monitor - Local API Testing');
    console.log('Server: http://127.0.0.1:5050');
    console.log('Database: Temporary MongoDB');
    console.log('Ready for Postman testing');
  });

  process.on('SIGINT', async () => {
    server.close();
    await mongoose.disconnect();
    await mongo.stop();
    process.exit(0);
  });
}

start().catch(error => {
  console.error(error);
  process.exit(1);
});