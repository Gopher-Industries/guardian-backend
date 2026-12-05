// Sprint 1 / B1: organisation-scoped task lists, lookups and counts.
// This suite creates all of its own data and never uses the application database.
const chai = require('chai');
const chaiHttp = require('chai-http');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const path = require('path');
const fs = require('fs/promises');

chai.use(chaiHttp);
const { expect } = chai;
const id = value => String(value._id || value);
const reportDate = '2026-09-18';
const dueDate = new Date(reportDate + 'T10:00:00');
const ids = rows => rows.map(row => String(row._id)).sort();

describe('B1 organisation-scoped task reads', function () {
  this.timeout(30000);

  let mongo, app, Task, authHeader, a, b, outsider;
  let ownsConnection = false;
  const files = [];
  const savedEnv = {};
  const envKeys = ['NODE_ENV', 'JWT_SECRET', 'MONGODB_URI', 'TEST_MONGODB_URI', 'EMAIL_PROVIDER'];

  before(async function () {
    // First execution may need to download the isolated MongoDB binary.
    this.timeout(180000);
    if (mongoose.connection.readyState !== 0) {
      throw new Error('Run this B1 suite separately: an existing MongoDB connection is active.');
    }

    envKeys.forEach(key => { savedEnv[key] = process.env[key]; });
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'guardian-b1-isolated-test-secret';
    process.env.EMAIL_PROVIDER = 'dryrun';

    // Deliberately no fallback to MONGODB_URI or TEST_MONGODB_URI.
    mongo = await MongoMemoryServer.create({ instance: { dbName: 'guardian_b1_read_test' } });
    const uri = mongo.getUri('guardian_b1_read_test');
    process.env.MONGODB_URI = uri;
    process.env.TEST_MONGODB_URI = uri;
    await mongoose.connect(uri);
    ownsConnection = true;

    const {
      seedRoles, createUser, createOrganization, createPatient,
      authHeader: fixtureAuthHeader
    } = require('./helpers/fixtures.cjs');
    authHeader = fixtureAuthHeader;
    Task = require('../models/Task');
    const roles = await seedRoles();

    async function makeOrg(label) {
      const admin = await createUser({
        fullname: 'Admin ' + label, email: 'b1-admin-' + label + '@test.local',
        role: roles.admin, approvalStatus: 'approved'
      });
      const org = await createOrganization({ name: 'B1 organisation ' + label, admin });
      admin.organization = org._id;
      await admin.save();

      async function staff(role) {
        return createUser({
          fullname: role + ' ' + label,
          email: 'b1-' + role + '-' + label + '@test.local',
          role: roles[role], organization: org._id, approvalStatus: 'approved'
        });
      }
      const [nurse, caretaker, doctor] = await Promise.all(
        ['nurse', 'caretaker', 'doctor'].map(staff)
      );
      org.staff.addToSet(nurse._id, doctor._id);
      await org.save();
      const patient = await createPatient({
        fullname: 'Patient ' + label, organization: org,
        caretaker, assignedNurses: [nurse], assignedDoctor: doctor
      });
      return { org, admin, nurse, caretaker, doctor, patient };
    }

    a = await makeOrg('a');
    b = await makeOrg('b');
    outsider = await createUser({
      fullname: 'Unscoped Admin', email: 'b1-outsider@test.local',
      role: roles.admin, approvalStatus: 'approved'
    });

    function task(label, fields) {
      return Task.create({ title: label, description: label, dueDate, priority: 'high', status: 'pending', ...fields });
    }

    a.pending = await task('A patient pending', {
      patient: a.patient._id, assignee: a.nurse._id, nurse_id: a.nurse._id,
      caretaker: a.caretaker._id, setBy: a.admin._id
    });
    a.completed = await task('A patient completed', {
      patient: a.patient._id, assignee: a.caretaker._id,
      caretaker: a.caretaker._id, status: 'completed', setBy: a.admin._id
    });
    a.staffOnly = await task('A staff-only task', {
      patient: null, assignee: a.nurse._id, relatedStaff: [a.doctor._id],
      status: 'in progress', setBy: a.admin._id
    });
    b.pending = await task('B patient pending', {
      patient: b.patient._id, assignee: b.nurse._id, nurse_id: b.nurse._id,
      caretaker: b.caretaker._id, setBy: b.admin._id
    });
    b.completed = await task('B patient completed', {
      patient: b.patient._id, assignee: b.caretaker._id,
      caretaker: b.caretaker._id, status: 'completed', setBy: b.admin._id
    });

    // Deliberately inconsistent historical records: neither organisation
    // should be allowed to see a task containing a conflicting patient/assignee.
    await task('Foreign patient with A assignment', {
      patient: b.patient._id, assignee: a.nurse._id,
      nurse_id: a.nurse._id, caretaker: a.caretaker._id
    });
    await task('A patient with foreign assignment', {
      patient: a.patient._id, assignee: b.nurse._id
    });
    await task('A patient with foreign creator', {
      patient: a.patient._id,
      assignee: a.nurse._id,
      setBy: b.admin._id
    });
    await task('Unverifiable assignment', {
      patient: null, assignee: new mongoose.Types.ObjectId()
    });

    // Mount the actual route modules, without starting the production server.
    // The existing testApp helper does not mount the standard task router.
    app = express();
    app.use(express.json());
    app.use('/api/v1/tasks', require('../routes/taskRoutes'));
    app.use('/api/v1/admin', require('../routes/admin'));
    app.use('/api/v1/caretaker', require('../routes/caretakerRoutes'));
    app.use('/api/v1/nurse', require('../routes/nurseRoutes'));
    // Test the nurse dashboard controller directly because
    // the production nurse router does not expose this endpoint.
    app.get('/__b1/nurse/dashboard-summary',
      require('../middleware/verifyToken'),
      require('../middleware/verifyRole')(['nurse']),
      require('../controllers/nurseController').getDashboardSummary
    );
    app.use('/api/v1/doctors', require('../routes/doctor'));
    // Test the actual protected download handler and middleware. The server's
    // public static-route blocking also needs the existing server integration test.
    app.get('/uploads/daily-reports/:fileName',
      require('../middleware/verifyToken'),
      require('../middleware/verifyRole')(['admin']),
      require('../controllers/dailyOperationalReportController').downloadPdf);
  });

  after(async function () {
    try {
      await Promise.all(files.map(file => fs.unlink(file).catch(() => {})));
      if (ownsConnection) await mongoose.disconnect();
      if (mongo) await mongo.stop();
    } finally {
      for (const key of Object.keys(savedEnv)) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }
  });

  function get(url, user, query = {}) {
    const request = chai.request(app).get(url).query(query);
    return user ? request.set('Authorization', authHeader(user)) : request;
  }

  function allowedList(res, expected) {
    expect(res, JSON.stringify(res.body)).to.have.status(200);
    expect(ids(res.body.items)).to.deep.equal(expected.map(id).sort());
    expect(res.body.total).to.equal(expected.length);
  }

  function allowedArray(res, expected) {
    expect(res, JSON.stringify(res.body)).to.have.status(200);
    expect(ids(res.body)).to.deep.equal(expected.map(id).sort());
  }

  function noDisclosure(res) {
    // An implementation can reject an out-of-scope filter or return no results.
    expect([200, 403, 404], JSON.stringify(res.body)).to.include(res.status);
    if (res.status === 200) {
      if (Array.isArray(res.body)) expect(res.body).to.have.length(0);
      else {
        expect(res.body.items).to.be.an('array').that.is.empty;
        expect(res.body.total).to.equal(0);
      }
    } else {
      expect(res.body.items).to.be.undefined;
      expect(res.body.tasks).to.be.undefined;
    }
  }

  it('lists only A tasks for Admin A, including patient-free tasks', async () => {
    allowedList(await get('/api/v1/tasks', a.admin), [a.pending, a.completed, a.staffOnly]);
  });

  it('lists only B tasks for an admin with the same role', async () => {
    allowedList(await get('/api/v1/tasks', b.admin), [b.pending, b.completed]);
  });

  it('applies organisation scope before pagination and totals', async () => {
    const res = await get('/api/v1/tasks', a.admin, { limit: 1, page: 2 });
    expect(res, JSON.stringify(res.body)).to.have.status(200);
    expect(res.body.items).to.have.length(1);
    expect(res.body.total).to.equal(3);
    expect(res.body.totalPages).to.equal(3);
    expect([id(a.pending), id(a.completed), id(a.staffOnly)]).to.include(id(res.body.items[0]));
  });

  it('accepts an authorised orgId but denies another organisation', async () => {
    allowedList(await get('/api/v1/tasks', a.admin, { orgId: id(a.org) }), [a.pending, a.completed, a.staffOnly]);
    const foreign = await get('/api/v1/tasks', a.admin, { orgId: id(b.org) });
    expect(foreign, JSON.stringify(foreign.body)).to.have.status(403);
    expect(foreign.body.items).to.be.undefined;
  });

  it('rejects an invalid organisation identifier', async () => {
    const res = await get('/api/v1/tasks', a.admin, { orgId: 'invalid-organisation' });
    expect(res, JSON.stringify(res.body)).to.have.status(400);
  });

  it('denies an admin with no verified organisation membership', async () => {
    const res = await get('/api/v1/tasks', outsider);
    expect(res, JSON.stringify(res.body)).to.have.status(403);
  });

  it('uses stored membership rather than an organisation claim in a token', async () => {
    const staleClaim = { ...a.admin.toObject(), organization: b.org._id };
    allowedList(await get('/api/v1/tasks', staleClaim), [a.pending, a.completed, a.staffOnly]);
  });

  it('filters by local patient and excludes a foreign patient', async () => {
    allowedList(await get('/api/v1/tasks', a.admin, { patientId: id(a.patient) }), [a.pending, a.completed]);
    allowedArray(await get('/api/v1/tasks/patient/' + id(a.patient), a.admin), [a.pending, a.completed]);
    noDisclosure(await get('/api/v1/tasks', a.admin, { patientId: id(b.patient) }));
    noDisclosure(await get('/api/v1/tasks/patient/' + id(b.patient), a.admin));
  });

  it('filters by local assignee and excludes a foreign assignee', async () => {
    allowedList(await get('/api/v1/tasks', a.admin, { assigneeId: id(a.nurse) }), [a.pending, a.staffOnly]);
    allowedArray(await get('/api/v1/tasks/assignee/' + id(a.nurse), a.admin), [a.pending, a.staffOnly]);
    noDisclosure(await get('/api/v1/tasks', a.admin, { assigneeId: id(b.nurse) }));
    noDisclosure(await get('/api/v1/tasks/assignee/' + id(b.nurse), a.admin));
  });

  it('does not let a nurse see tasks with a foreign patient even when assigned to them', async () => {
    const res = await get('/api/v1/tasks/assignee/' + id(a.nurse), a.nurse);
    allowedArray(res, [a.pending, a.staffOnly]);
    noDisclosure(await get('/api/v1/tasks/patient/' + id(b.patient), a.nurse));
  });

  it('scopes caretaker task lists and prevents changing caretakerId to a foreign user', async () => {
    allowedList(await get('/api/v1/caretaker/tasks', a.caretaker), [a.pending, a.completed]);
    noDisclosure(await get('/api/v1/caretaker/tasks', a.caretaker, { caretakerId: id(b.caretaker) }));
  });

  it('scopes administrator dashboard task counts for both organisations', async () => {
    for (const [fixture, total] of [[a, 3], [b, 2]]) {
      const res = await get('/api/v1/admin/dashboard-summary', fixture.admin);
      expect(res, JSON.stringify(res.body)).to.have.status(200);
      expect(res.body.totalTasks).to.equal(total);
      expect(res.body.completedTasks).to.equal(1);
    }
  });

  it('scopes caretaker, nurse and doctor dashboard task counts', async () => {
    const caretaker = await get('/api/v1/caretaker/dashboard-summary', a.caretaker);
    expect(caretaker, JSON.stringify(caretaker.body)).to.have.status(200);
    expect(caretaker.body.totalTasks).to.equal(2);
    expect(caretaker.body.completedTasks).to.equal(1);

    const nurse = await get('/__b1/nurse/dashboard-summary', a.nurse);
    expect(nurse, JSON.stringify(nurse.body)).to.have.status(200);
    expect(nurse.body.totalTasks).to.equal(2);
    expect(nurse.body.completedTasks).to.equal(0);

    const doctor = await get('/api/v1/doctors/dashboard-summary', a.doctor);
    expect(doctor, JSON.stringify(doctor.body)).to.have.status(200);
    expect(doctor.body.tasks.total).to.equal(2);
    expect(doctor.body.tasks.completed).to.equal(1);
  });

  it('scopes the task data in the admin patient overview', async () => {
    const own = await get('/api/v1/admin/patient-overview/' + id(a.patient), a.admin);
    expect(own, JSON.stringify(own.body)).to.have.status(200);
    expect(ids(own.body.tasks)).to.deep.equal([id(a.pending), id(a.completed)].sort());
    const other = await get('/api/v1/admin/patient-overview/' + id(b.patient), a.admin);
    expect([403, 404], JSON.stringify(other.body)).to.include(other.status);
    expect(other.body.tasks).to.be.undefined;
  });

  it('does not expose another organisation through populated related staff', async () => {
    const conflicting = await Task.create({
      title: 'Mixed organisation staff', description: 'Mixed organisation staff',
      dueDate, patient: a.patient._id, assignee: a.nurse._id,
      relatedStaff: [b.nurse._id]
    });
    try {
      const res = await get('/api/v1/tasks', a.admin);
      expect(res, JSON.stringify(res.body)).to.have.status(200);
      const visible = res.body.items.find(item => id(item) === id(conflicting));
      if (visible) {
        // Either exclude the record or omit foreign staff details and IDs.
        expect(JSON.stringify(visible)).not.to.include(id(b.nurse));
        expect(JSON.stringify(visible)).not.to.include(b.nurse.email);
      }
    } finally {
      await Task.deleteOne({ _id: conflicting._id });
    }
  });

  it('scopes operational report task metrics and authorises its PDF download', async () => {
    const report = await chai.request(app).post('/api/v1/admin/daily-reports/pdf')
      .set('Authorization', authHeader(a.admin))
      .send({ reportDate, generalNotes: 'B1 isolation test', analytics: 'Testing task metrics' });
    if (report.body.report?.filePath) {
      files.push(path.resolve(__dirname, '../../', report.body.report.filePath.replace(/^\//, '')));
    }
    expect(report, JSON.stringify(report.body)).to.have.status(201);
    const metrics = report.body.report.metrics;
    expect(metrics.totalTasks).to.equal(3);
    expect(metrics.completedTasks).to.equal(1);
    expect(metrics.urgentTasks.map(t => t.taskId).sort()).to.deep.equal([id(a.pending), id(a.staffOnly)].sort());
    const pdfUrl = report.body.report.filePath;
    expect(await get(pdfUrl, a.admin)).to.have.status(200);
    expect(await get(pdfUrl, b.admin)).to.have.status(404);
    expect(await get(pdfUrl)).to.have.status(401);
  });
});
