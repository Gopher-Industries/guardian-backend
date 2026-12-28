const Roster = require('../models/Roster');
const emailService = require('./emailService');
const { Temporal } = require('@js-temporal/polyfill');
const { getEmailConfig } = require('../config/emailConfig');

const REMINDER_WINDOW_MS = 48 * 60 * 60 * 1000;
let checkInProgress = false;

function shiftInstant(date, time, timeZone) {
  return Temporal.PlainDateTime.from(date + 'T' + time)
    .toZonedDateTime(timeZone, { disambiguation: 'compatible' })
    .toInstant();
}

async function sendShiftReminder(shift, shiftStart, shiftTimeZone) {
  const recipient = shift.assignedStaff?.email?.trim();

  if (!recipient) {
    return false;
  }

  const shiftEnd = shiftInstant(shift.date, shift.endTime, shiftTimeZone);
  const result = await emailService.sendTemplatedEmail('shift-reminder', {
    to: recipient,
    name: shift.assignedStaff.fullname,
    shiftStart: shiftStart.toString(),
    shiftEnd: shiftEnd.toString(),
    shiftTimeZone,
    location: shift.location
  });

  return result?.status === 'sent';
}

async function checkShiftReminders() {
  if (checkInProgress) {
    return;
  }

  checkInProgress = true;

  try {
    const shiftTimeZone =
      process.env.ROSTER_TIMEZONE?.trim() || getEmailConfig().timezone;
    new Intl.DateTimeFormat('en-AU', { timeZone: shiftTimeZone });
    const shifts = await Roster.find({
      assignedStaff: { $ne: null },
      reminderSentAt: null
    }).populate('assignedStaff', 'fullname email');

    for (const shift of shifts) {
      try {
        if (shift.reminderSentAt) {
          continue;
        }
        
        const shiftStart = shiftInstant(shift.date, shift.startTime, shiftTimeZone);
        const millisecondsUntilShift = shiftStart.epochMilliseconds - Date.now();

        if (millisecondsUntilShift <= 0 || millisecondsUntilShift > REMINDER_WINDOW_MS) {
          continue;
        }
        if (!(await sendShiftReminder(shift, shiftStart, shiftTimeZone))) continue;
        const result = await Roster.updateOne(
          {
            _id: shift._id,
            reminderRevision: shift.reminderRevision ?? null,
            reminderSentAt: null
          },
          { $set: { reminderSentAt: new Date() } }
        );

        if (result.modifiedCount === 1) {
          console.log(`Shift reminder sent for shift ${shift.shiftId}`);
        }
      } catch (error) {
        console.error(
          `Failed to send reminder for shift ${shift.shiftId}: ${error.message}`
        );
      }
    }
  } finally {
    checkInProgress = false;
  }
}

module.exports = { checkShiftReminders };