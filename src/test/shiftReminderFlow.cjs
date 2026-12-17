const assert = require('node:assert/strict');
const { mock } = require('node:test');
const Roster = require('../models/Roster');
const emailService = require('../services/emailService');
const { checkShiftReminders } = require('../services/shiftReminderService');
const { updateRoster } = require('../controllers/rosterController');

function upcomingShift() {
  const startsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const twoDigits = value => String(value).padStart(2, '0');

  return {
    _id: new Roster()._id,
    shiftId: 'SHIFT-REMINDER-TEST',
    date: [
      startsAt.getFullYear(),
      twoDigits(startsAt.getMonth() + 1),
      twoDigits(startsAt.getDate())
    ].join('-'),
    startTime: `${twoDigits(startsAt.getHours())}:${twoDigits(startsAt.getMinutes())}`,
    endTime: '23:59',
    location: 'Guardian Care Centre',
    assignedStaff: { email: 'staff@example.test', fullname: 'Test Staff' },
    reminderRevision: 'revision-at-send',
    reminderSentAt: null
  };
}

describe('Shift reminder sending', function () {
  let shift;
  let saveReminder;

  beforeEach(function () {
    shift = upcomingShift();
    mock.method(Roster, 'find', () => ({ populate: async () => [shift] }));
    saveReminder = mock.method(Roster, 'updateOne', async () => ({ modifiedCount: 1 }));
  });

  afterEach(function () {
    mock.restoreAll();
  });

  it('skips a staff member with no email address', async function () {
    shift.assignedStaff.email = '';
    const send = mock.method(emailService, 'sendTemplatedEmail', async () => ({ status: 'sent' }));

    await checkShiftReminders();

    assert.equal(send.mock.callCount(), 0);
    assert.equal(saveReminder.mock.callCount(), 0);
  });

  it('leaves the shift eligible after a dry run', async function () {
    mock.method(emailService, 'sendTemplatedEmail', async () => ({ status: 'dry-run' }));

    await checkShiftReminders();

    assert.equal(saveReminder.mock.callCount(), 0);
  });

  it('leaves the shift eligible after a send failure', async function () {
    mock.method(emailService, 'sendTemplatedEmail', async () => {
      throw new Error('Mail provider unavailable');
    });
    const errorLog = mock.method(console, 'error', () => {});

    await checkShiftReminders();

    assert.equal(errorLog.mock.callCount(), 1);
    assert.equal(saveReminder.mock.callCount(), 0);
  });

  it('marks only the shift revision that was sent', async function () {
    mock.method(emailService, 'sendTemplatedEmail', async () => ({ status: 'sent' }));

    await checkShiftReminders();

    assert.equal(saveReminder.mock.callCount(), 1);
    const [filter, update] = saveReminder.mock.calls[0].arguments;
    assert.deepEqual(filter, {
      _id: shift._id,
      reminderRevision: 'revision-at-send',
      reminderSentAt: null
    });
    assert.ok(update.$set.reminderSentAt instanceof Date);
  });

  it('sends only once when checks overlap in the same process', async function () {
    let finishSend;
    const pendingSend = new Promise(resolve => {
      finishSend = resolve;
    });
    const send = mock.method(emailService, 'sendTemplatedEmail', () => pendingSend);

    const firstCheck = checkShiftReminders();
    await checkShiftReminders();
    finishSend({ status: 'sent' });
    await firstCheck;

    assert.equal(send.mock.callCount(), 1);
    assert.equal(saveReminder.mock.callCount(), 1);
  });
});

describe('Roster editing and reminder state', function () {
  let roster;

  beforeEach(function () {
    const { assignedStaff, ...shift } = upcomingShift();
    roster = Roster.hydrate({ ...shift, reminderSentAt: new Date() });
    mock.method(Roster, 'findOne', async () => roster);
    mock.method(roster, 'save', async () => roster);
    mock.method(roster, 'populate', async () => roster);
  });

  afterEach(function () {
    mock.restoreAll();
  });

  async function patchRoster(body) {
    const res = {
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.payload = payload;
        return this;
      }
    };
    await updateRoster({ params: { shiftId: roster.shiftId }, body }, res);
    assert.equal(res.statusCode, 200, res.payload?.details);
  }

  it('clears an existing timestamp when the shift time changes', async function () {
    await patchRoster({ endTime: '21:00' });

    assert.equal(roster.reminderSentAt, null);
    assert.notEqual(roster.reminderRevision, 'revision-at-send');
  });

  it('writes the reset even when the fetched timestamp was already null', async function () {
    roster.init({ ...roster.toObject(), reminderSentAt: null });

    await patchRoster({ endTime: '21:00' });

    assert.equal(roster.reminderSentAt, null);
    assert.ok(roster.isModified('reminderSentAt'));
  });

  it('preserves the timestamp when the schedule is unchanged', async function () {
    const originalTimestamp = roster.reminderSentAt.getTime();

    await patchRoster({ date: roster.date, generalNotes: 'Updated notes' });

    assert.equal(roster.reminderSentAt.getTime(), originalTimestamp);
    assert.equal(roster.reminderRevision, 'revision-at-send');
  });
});