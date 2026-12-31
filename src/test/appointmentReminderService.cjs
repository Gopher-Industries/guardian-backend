
const { expect } = require('chai');
const { getTomorrowRange } = require('../services/appointmentReminderService');

describe('Appointment Reminder Service - Timezone', () => {
  describe('getTomorrowRange', () => {
    it('calculates tomorrow using the configured local timezone', () => {
      const now = new Date('2026-01-14T12:30:00Z');

      const { start, end } = getTomorrowRange('Australia/Melbourne', now);

      expect(start.toISOString()).to.equal('2026-01-14T13:00:00.000Z');
      expect(end.toISOString()).to.equal('2026-01-15T13:00:00.000Z');
    });

    it('handles daylight saving ending', () => {
      const now = new Date('2026-04-04T12:00:00Z');

      const { start, end } = getTomorrowRange('Australia/Melbourne', now);

      expect(start.toISOString()).to.equal('2026-04-04T13:00:00.000Z');
      expect(end.toISOString()).to.equal('2026-04-05T14:00:00.000Z');
    });

    it('handles daylight saving starting', () => {
      const now = new Date('2026-10-03T12:00:00Z');

      const { start, end } = getTomorrowRange('Australia/Melbourne', now);

      expect(start.toISOString()).to.equal('2026-10-03T14:00:00.000Z');
      expect(end.toISOString()).to.equal('2026-10-04T13:00:00.000Z');
    });
  });
});
