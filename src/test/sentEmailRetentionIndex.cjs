/**
 * Sent-email retention index (Sprint 2).
 *
 * The sent_emails collection must have one ascending sentAt index:
 * - a TTL index when EMAIL_INBOX_RETENTION_DAYS is a positive number, and
 * - a normal index when retention is off.
 * The tests also follow the steps in docs/SENT_INBOX.md for updating an
 * existing database, and check that restarting after each step gives no
 * index conflict.
 */

process.env.NODE_ENV = 'test';

const { expect } = require('chai');
const mongoose = require('mongoose');
const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');

const MODEL_PATH = require.resolve('../models/SentEmail');
const DAY_SECONDS = 24 * 60 * 60;
const ORIGINAL_RETENTION = process.env.EMAIL_INBOX_RETENTION_DAYS;

// Loads the model as if the app had just started with this retention setting,
// and builds its indexes. Returns the error MongoDB gave, if any, and any
// warning the model logged.
async function startApp(retentionDays) {
  if (retentionDays === undefined) delete process.env.EMAIL_INBOX_RETENTION_DAYS;
  else process.env.EMAIL_INBOX_RETENTION_DAYS = String(retentionDays);

  if (mongoose.models.SentEmail) mongoose.deleteModel('SentEmail');
  delete require.cache[MODEL_PATH];

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    // eslint-disable-next-line global-require
    const SentEmail = require(MODEL_PATH);
    const error = await SentEmail.init().then(() => null, (err) => err);
    await new Promise((resolve) => setImmediate(resolve)); // let the 'index' event run
    return { error, warnings };
  } finally {
    console.warn = originalWarn;
  }
}

// The ascending sentAt indexes currently in the database.
async function sentAtIndexes() {
  const indexes = await mongoose.connection.db.collection('sent_emails').indexes();
  return indexes.filter((index) => index.key.sentAt === 1);
}

// The commands from docs/SENT_INBOX.md, run the same way mongosh would.
const setRetentionSeconds = (seconds) =>
  mongoose.connection.db.command({
    collMod: 'sent_emails',
    index: { keyPattern: { sentAt: 1 }, expireAfterSeconds: seconds },
  });
const dropSentAtIndex = () => mongoose.connection.db.collection('sent_emails').dropIndex('sentAt_1');

describe('sent-email retention index (sentAt)', function () {
  this.timeout(20000);
  before(async () => {
    await connectTestDb();
    // Models loaded by earlier test files may still be building their indexes
    // on this connection. Wait for them, so they cannot race with these tests.
    await Promise.all(Object.values(mongoose.models).map((model) => model.init().catch(() => {})));
  });
  after(async () => {
    // Put the model back the way other test files expect it.
    await startApp(ORIGINAL_RETENTION).catch(() => {});
    if (ORIGINAL_RETENTION === undefined) delete process.env.EMAIL_INBOX_RETENTION_DAYS;
    await disconnectTestDb();
  });
  beforeEach(clearTestDb);

  describe('new database', () => {
    it('retention on: one ascending sentAt index with TTL in seconds', async () => {
      const { error } = await startApp(30);
      expect(error).to.equal(null);

      const indexes = await sentAtIndexes();
      expect(indexes).to.have.length(1);
      expect(indexes[0].name).to.equal('sentAt_1');
      expect(indexes[0].expireAfterSeconds).to.equal(30 * DAY_SECONDS); // 2,592,000
    });

    it('rounds part days to whole seconds', async () => {
      const { error } = await startApp(0.5);
      expect(error).to.equal(null);
      expect((await sentAtIndexes())[0].expireAfterSeconds).to.equal(12 * 60 * 60);
    });

    for (const value of [undefined, 0, -5, 'abc']) {
      it(`retention off (${value === undefined ? 'unset' : JSON.stringify(value)}): a normal index with no TTL`, async () => {
        const { error } = await startApp(value);
        expect(error).to.equal(null);

        const indexes = await sentAtIndexes();
        expect(indexes).to.have.length(1);
        expect(indexes[0].name).to.equal('sentAt_1');
        expect(indexes[0]).to.not.have.property('expireAfterSeconds');
      });
    }

    it('restarting with the same setting gives no conflict', async () => {
      expect((await startApp(30)).error).to.equal(null);
      expect((await startApp(30)).error).to.equal(null);
      expect((await sentAtIndexes())[0].expireAfterSeconds).to.equal(30 * DAY_SECONDS);
    });
  });

  describe('existing database (steps in docs/SENT_INBOX.md)', () => {
    it('turning retention on: conflict and warning before, no conflict after the update', async () => {
      await startApp(0);

      const before = await startApp(30);
      expect(before.error).to.not.equal(null);
      expect(before.warnings.join('\n')).to.include('docs/SENT_INBOX.md');
      expect(await sentAtIndexes()).to.have.length(1);
      expect((await sentAtIndexes())[0]).to.not.have.property('expireAfterSeconds');

      await setRetentionSeconds(30 * DAY_SECONDS);

      const after = await startApp(30);
      expect(after.error).to.equal(null);
      expect(after.warnings).to.have.length(0);
      expect((await sentAtIndexes())[0].expireAfterSeconds).to.equal(30 * DAY_SECONDS);
    });

    it('changing the number of days: no conflict after the update', async () => {
      await startApp(30);
      expect((await startApp(7)).error).to.not.equal(null);

      await setRetentionSeconds(7 * DAY_SECONDS);

      expect((await startApp(7)).error).to.equal(null);
      expect((await sentAtIndexes())[0].expireAfterSeconds).to.equal(7 * DAY_SECONDS);
    });

    it('turning retention off: drop the index, and the restart rebuilds it with no TTL', async () => {
      await startApp(30);
      expect((await startApp(0)).error).to.not.equal(null);
      expect((await sentAtIndexes())[0].expireAfterSeconds).to.equal(30 * DAY_SECONDS);

      await dropSentAtIndex();

      expect((await startApp(0)).error).to.equal(null);
      const indexes = await sentAtIndexes();
      expect(indexes).to.have.length(1);
      expect(indexes[0]).to.not.have.property('expireAfterSeconds');
    });
  });
});
