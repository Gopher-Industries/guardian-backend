const mongoose = require('mongoose');
const MedicalRecord = require('../models/MedicalRecord');
const { sendByOption } = require('./emailService');
const { getEmailConfig } = require('../config/emailConfig');


function getLocalDateParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });

  const parts = formatter.formatToParts(date);
  const values = {};

  for (const part of parts) {
    if (part.type !== 'literal') {
      values[part.type] = Number(part.value);
    }
  }

  return values;
}

function localMidnightToUtc(year, month, day, timeZone) {
  const target = Date.UTC(year, month - 1, day);
  let timestamp = target;

  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });

  for (let i = 0; i < 3; i++) {
    const parts = formatter.formatToParts(new Date(timestamp));
    const values = {};

    for (const part of parts) {
      if (part.type !== 'literal') {
        values[part.type] = Number(part.value);
      }
    }

    const represented = Date.UTC(
      values.year,
      values.month - 1,
      values.day,
      values.hour,
      values.minute,
      values.second
    );

    const difference = target - represented;

    if (difference === 0) break;

    timestamp += difference;
  }

  return new Date(timestamp);
}

function getTomorrowRange(timeZone, now = new Date()) {
  const today = getLocalDateParts(now, timeZone);

  const tomorrow = new Date(
    Date.UTC(today.year, today.month - 1, today.day + 1)
  );

  const followingDay = new Date(
    Date.UTC(
      tomorrow.getUTCFullYear(),
      tomorrow.getUTCMonth(),
      tomorrow.getUTCDate() + 1
    )
  );

  const start = localMidnightToUtc(
    tomorrow.getUTCFullYear(),
    tomorrow.getUTCMonth() + 1,
    tomorrow.getUTCDate(),
    timeZone
  );

  const end = localMidnightToUtc(
    followingDay.getUTCFullYear(),
    followingDay.getUTCMonth() + 1,
    followingDay.getUTCDate(),
    timeZone
  );

  return { start, end };
}

async function sendAppointmentReminders() {
  const User = mongoose.model('User');
  const { timezone } = getEmailConfig();
  const { start, end } = getTomorrowRange(timezone);

  const appointments = await MedicalRecord.find({
    appointmentDateTime: { $gte: start, $lt: end },
    status: 'booked'
  }).populate('patient').populate('doctor', 'fullname');

  const results = [];

  for (const appt of appointments) {
    const patient = appt.patient;

    if (!patient || !patient.caretaker) {
      results.push({ appointmentId: appt._id, status: 'skipped', reason: 'No caretaker on file' });
      continue;
    }

    const caretaker = await User.findById(patient.caretaker);

    if (!caretaker || !caretaker.email) {
      results.push({ appointmentId: appt._id, status: 'skipped', reason: 'Caretaker has no email' });
      continue;
    }

    try {
      await sendByOption('appointment-reminder', caretaker.email, {
        name: caretaker.fullname,
        clinician: appt.doctor ? appt.doctor.fullname : undefined,
        when: appt.appointmentDateTime.toISOString(),
        location: [appt.clinic, appt.room, appt.location].filter(Boolean).join(', ')
      });
      results.push({ appointmentId: appt._id, status: 'sent', to: caretaker.email });
    } catch (error) {
      results.push({ appointmentId: appt._id, status: 'failed', error: error.message });
    }
  }

  return results;
}

module.exports = {
  sendAppointmentReminders,
  getTomorrowRange
};
