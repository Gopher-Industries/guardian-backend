const express = require('express');
const chai = require('chai');
const chaiHttp = require('chai-http');
const rosterRouter = require('../routes/rosterRoutes');
const Roster = require('../models/Roster');
const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');
const { seedRoles, createUser, authHeader } = require('./helpers/fixtures.cjs');

chai.use(chaiHttp);
const { expect } = chai;

const app = express();
app.use(express.json());
app.use('/api/v1/rosters', rosterRouter);

describe('Roster updates', function () {
  this.timeout(15000);

  let admin;
  let nurse;
  let shift;
  const changes = { startTime: '10:00', generalNotes: 'Updated handover' };

  before(connectTestDb);
  after(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    const roles = await seedRoles();
    admin = await createUser({
      fullname: 'Roster Admin', email: 'roster-admin@example.com',
      role: roles.admin, approvalStatus: 'approved',
    });
    nurse = await createUser({
      fullname: 'Roster Nurse', email: 'roster-nurse@example.com',
      role: roles.nurse, approvalStatus: 'approved',
    });
    shift = await Roster.create({
      shiftId: 'SHIFT-001', location: 'Care Centre', room: 'Room 1',
      description: 'Morning shift', generalNotes: 'Original handover',
      date: '2026-12-20', startTime: '09:00', endTime: '17:00',
      assignedStaff: nurse._id, createdBy: admin._id,
    });
  });

  for (const method of ['put', 'patch']) {
    describe(method.toUpperCase(), () => {
      const requestUpdate = () => chai.request(app)[method](
        `/api/v1/rosters/${shift.shiftId}`
      ).send(changes);

      const readShift = () => Roster.findById(shift._id).lean();

      it('saves an admin edit', async () => {
        const response = await requestUpdate().set('Authorization', authHeader(admin));
        expect(response).to.have.status(200);
        const saved = await readShift();
        expect(saved).to.include(changes);
        expect(saved.endTime).to.equal(shift.endTime);
      });

      it('returns 401 without authentication and leaves the shift unchanged', async () => {
        const before = await readShift();
        const response = await requestUpdate();
        expect(response).to.have.status(401);
        expect(await readShift()).to.deep.equal(before);
      });

      it('returns 403 for a non-admin and leaves the shift unchanged', async () => {
        const before = await readShift();
        const response = await requestUpdate().set('Authorization', authHeader(nurse));
        expect(response).to.have.status(403);
        expect(await readShift()).to.deep.equal(before);
      });
    });
  }
});
