const Roster = require('../models/Roster');
const emailService = require('./emailService');

let checkInProgress = false;

function shouldSendReminder(shift) {
  if (shift.reminderSentAt) {
    return false;
  }

  const now = new Date();
  const shiftStart = new Date(`${shift.date}T${shift.startTime}:00`);
  const hoursUntilShift = (shiftStart - now) / (1000 * 60 * 60);

  return hoursUntilShift > 0 && hoursUntilShift <= 48;
}

async function sendShiftReminder(shift) {
  const recipient = shift.assignedStaff?.email?.trim();

  if (!recipient) {
    return false;
  }

  const result = await emailService.sendTemplatedEmail('shift-reminder', {
    to: recipient,
    name: shift.assignedStaff.fullname,
    shiftStart: `${shift.date}T${shift.startTime}:00`,
    shiftEnd: `${shift.date}T${shift.endTime}:00`,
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
    const shifts = await Roster.find({
      assignedStaff: { $ne: null },
      reminderSentAt: null
    }).populate('assignedStaff', 'fullname email');

    for (const shift of shifts) {
      try {
        if (!shouldSendReminder(shift) || !(await sendShiftReminder(shift))) {
          continue;
        }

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