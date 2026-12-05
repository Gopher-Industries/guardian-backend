// Sprint 1 / B2: organisation-scoped task mutations through the real API routes.
const chai = require('chai');
const chaiHttp = require('chai-http');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

chai.use(chaiHttp);
const { expect } = chai;
const id = value => String(value._id || value);
const standard = '/api/v1/tasks';
const admin = '/api/v1/admin/tasks';
const caretaker = '/api/v1/caretaker/tasks';

describe('B2 organisation-scoped task writes', function () {
  this.timeout(30000);
  let mongo, app, Task, User, Organization, Patient, authHeader, a, b, outsider;
  let ownsConnection = false;
  const env = {};
  const envKeys = ['NODE_ENV', 'JWT_SECRET', 'MONGODB_URI', 'TEST_MONGODB_URI', 'EMAIL_PROVIDER'];

  before(async function () {
    this.timeout(180000);
    if (mongoose.connection.readyState !== 0) {
      throw new Error('B2 requires an isolated MongoDB connection');
    }
    for (const key of envKeys) env[key] = process.env[key];
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'guardian-b2-isolated-test-secret';
    process.env.EMAIL_PROVIDER = 'dryrun';

    // Never use the application's MongoDB URI.
    mongo = await MongoMemoryServer.create({ instance: { dbName: 'guardian_b2_write_test' } });
    const uri = mongo.getUri('guardian_b2_write_test');
    process.env.MONGODB_URI = uri;
    process.env.TEST_MONGODB_URI = uri;
    await mongoose.connect(uri);
    ownsConnection = true;

    const fixtures = require('./helpers/fixtures.cjs');
    authHeader = fixtures.authHeader;
    Task = require('../models/Task');
    User = require('../models/User');
    Organization = require('../models/Organization');
    Patient = require('../models/Patient');
    const roles = await fixtures.seedRoles();

    async function makeOrg(label) {
      const owner = await fixtures.createUser({
        fullname: 'Admin ' + label, email: 'b2-admin-' + label + '@test.local',
        role: roles.admin, approvalStatus: 'approved'
      });
      const org = await fixtures.createOrganization({ name: 'B2 organisation ' + label, admin: owner });
      owner.organization = org._id;
      await owner.save();

      async function staff(role) {
        return fixtures.createUser({
          fullname: role + ' ' + label, email: 'b2-' + role + '-' + label + '@test.local',
          role: roles[role], organization: org._id, approvalStatus: 'approved'
        });
      }
      const [nurse, care, doctor] = await Promise.all(['nurse', 'caretaker', 'doctor'].map(staff));
      const patient = await fixtures.createPatient({
        fullname: 'Patient ' + label, organization: org, caretaker: care,
        assignedNurses: [nurse], assignedDoctor: doctor
      });
      const task = await Task.create({
        title: 'Task ' + label, description: 'Existing task', dueDate: new Date('2027-01-01'),
        patient: patient._id, assignee: nurse._id, setBy: owner._id
      });
      const staffOnly = await Task.create({
        title: 'Staff only ' + label, description: 'Existing staff task',
        dueDate: new Date('2027-01-01'), assignee: nurse._id, setBy: owner._id
      });
      return { org, admin: owner, nurse, caretaker: care, doctor, patient, task, staffOnly };
    }

    a = await makeOrg('a');
    b = await makeOrg('b');
    outsider = await fixtures.createUser({
      fullname: 'Unscoped Admin', email: 'b2-outsider@test.local',
      role: roles.admin, approvalStatus: 'approved'
    });

    app = express();
    app.use(express.json());
    app.use(standard, require('../routes/taskRoutes'));
    app.use('/api/v1/admin', require('../routes/admin'));
    app.use('/api/v1/caretaker', require('../routes/caretakerRoutes'));
  });

  after(async function () {
    try {
      if (ownsConnection) await mongoose.disconnect();
      if (mongo) await mongo.stop();
    } finally {
      for (const key of Object.keys(env)) {
        if (env[key] === undefined) delete process.env[key];
        else process.env[key] = env[key];
      }
    }
  });

  const payload = (org, extra = {}) => ({
    title: 'New task', description: 'B2 integration task', dueDate: '2027-01-01',
    patientId: id(org.patient), assigneeId: id(org.nurse), ...extra
  });

  function request(method, route, user, body, query) {
    const req = chai.request(app)[method](route).set('Authorization', authHeader(user));
    if (query) req.query(query);
    if (body !== undefined) req.send(body);
    return req;
  }

  async function snapshot() {
    return JSON.stringify(await Task.collection.find({}).sort({ _id: 1 }).toArray());
  }

  async function rejected(method, route, user, body, status, query) {
    const before = await snapshot();
    const result = await request(method, route, user, body, query);
    expect(result.status, JSON.stringify(result.body)).to.equal(status);
    expect(await snapshot(), 'Rejected write must leave every task unchanged').to.equal(before);
  }

  for (const [name, route] of [['standard', standard], ['admin', admin]]) {
    it(name + ': creates, reassigns, updates and deletes an authorised patient task', async () => {
      const created = await request('post', route, a.admin, payload(a, {
        relatedStaffIds: [id(a.doctor)]
      }));
      expect(created.status, JSON.stringify(created.body)).to.equal(201);
      const taskId = created.body.task._id;
      const stored = await Task.findById(taskId).lean();
      expect(id(stored.patient)).to.equal(id(a.patient));
      expect(id(stored.assignee)).to.equal(id(a.nurse));
      const changed = await request('put', route + '/' + taskId, a.admin, {
        assigneeId: id(a.caretaker), relatedStaffIds: [id(a.doctor)], status: 'completed'
      });
      expect(changed.status, JSON.stringify(changed.body)).to.equal(200);
      expect(changed.body.task.assignee).to.equal(id(a.caretaker));
      expect(changed.body.task.status).to.equal('completed');
      const deleted = await request('delete', route + '/' + taskId, a.admin);
      expect(deleted.status, JSON.stringify(deleted.body)).to.equal(200);
      expect(await Task.findById(taskId)).to.equal(null);
    });

    it(name + ': creates and deletes an authorised patient-free task', async () => {
      const created = await request('post', route, a.admin, payload(a, {
        patientId: null, relatedStaffIds: [id(a.doctor)]
      }));
      expect(created.status, JSON.stringify(created.body)).to.equal(201);
      expect(created.body.task.patient).to.equal(null);
      const deleted = await request('delete', route + '/' + created.body.task._id, a.admin);
      expect(deleted.status, JSON.stringify(deleted.body)).to.equal(200);
    });

    it(name + ': rejects foreign patient, assignee and related staff on creation', async () => {
      await rejected('post', route, a.admin, payload(a, { patientId: id(b.patient) }), 403);
      await rejected('post', route, a.admin, payload(a, { assigneeId: id(b.nurse) }), 403);
      await rejected('post', route, a.admin, payload(a, { relatedStaffIds: [id(b.doctor)] }), 403);
      await rejected('post', route, a.admin, payload(a, { patientId: null, assigneeId: id(b.nurse) }), 403);
    });

    it(name + ': rejects update and deletion of foreign patient and patient-free tasks', async () => {
      for (const task of [b.task, b.staffOnly]) {
        await rejected('put', route + '/' + id(task), a.admin, { status: 'completed' }, 404);
        await rejected('delete', route + '/' + id(task), a.admin, undefined, 404);
      }
    });

    it(name + ': rejects foreign reassignment or changing a valid task to a foreign patient', async () => {
      const path = route + '/' + id(a.task);
      await rejected('put', path, a.admin, { patientId: id(b.patient) }, 403);
      await rejected('put', path, a.admin, { assigneeId: id(b.nurse) }, 403);
      await rejected('put', path, a.admin, { relatedStaffIds: [id(b.doctor)] }, 403);
      await rejected('put', path, a.admin, {
        patientId: id(b.patient), assigneeId: id(b.nurse)
      }, 403);
      await rejected('put', route + '/' + id(a.staffOnly), a.admin, { assigneeId: id(b.nurse) }, 403);
    });

    it(name + ': rejects invalid IDs, unscoped callers and unauthorised orgId', async () => {
      await rejected('post', route, a.admin, payload(a, { assigneeId: { $ne: null } }), 400);
      await rejected('put', route + '/bad-id', a.admin, { status: 'completed' }, 400);
      await rejected('post', route, outsider, payload(a), 403);
      await rejected('post', route, a.admin, payload(b), 403, { orgId: id(b.org) });
    });
  }

  it('admin: validates legacy nurseId and caretakerId assignment aliases', async () => {
    await rejected('post', admin, a.admin, payload(a, {
      assigneeId: undefined, nurseId: id(b.nurse)
    }), 403);
    await rejected('put', admin + '/' + id(a.task), a.admin, { caretakerId: id(b.caretaker) }, 403);
    await rejected('put', admin + '/' + id(a.task), a.admin, {
      assigneeId: id(a.nurse), nurseId: id(b.nurse)
    }, 403);
  });

  it('standard: preserves nurse self-assignment and doctor team-assignment restrictions', async () => {
    const self = await request('post', standard, a.nurse, payload(a));
    expect(self.status, JSON.stringify(self.body)).to.equal(201);
    await rejected('post', standard, a.nurse, payload(a, { assigneeId: id(a.caretaker) }), 403);
    await rejected('put', standard + '/' + id(a.staffOnly), a.doctor, { status: 'completed' }, 403);
    await rejected('delete', standard + '/' + id(a.staffOnly), a.doctor, undefined, 403);

    const allowed = await request('post', standard, a.doctor, payload(a));
    expect(allowed.status, JSON.stringify(allowed.body)).to.equal(201);
    await rejected('post', standard, a.doctor, payload(a, { assigneeId: id(a.admin) }), 403);
    await Task.deleteMany({ _id: { $in: [self.body.task._id, allowed.body.task._id] } });
  });

  it('caretaker: permits own assigned patient and same-organisation nurse', async () => {
    const result = await request('post', caretaker, a.caretaker, {
      description: 'Caretaker B2 task', patientId: id(a.patient),
      dueDate: '2027-01-01', nurseId: id(a.nurse)
    });
    expect(result.status, JSON.stringify(result.body)).to.equal(201);
    const stored = await Task.findById(result.body.task._id).select('+caretaker +nurse_id').lean();
    expect(id(stored.caretaker)).to.equal(id(a.caretaker));
    expect(id(stored.assignee)).to.equal(id(a.nurse));
    await Task.deleteOne({ _id: stored._id });
  });

  it('caretaker: rejects foreign nurse and foreign patient even with a stale patient assignment', async () => {
    const body = { description: 'Rejected task', patientId: id(a.patient), dueDate: '2027-01-01' };
    await rejected('post', caretaker, a.caretaker, { ...body, nurseId: id(b.nurse) }, 403);
    await rejected('post', caretaker, a.caretaker, { ...body, patientId: id(b.patient) }, 403);

    // Simulate an inconsistent historical care assignment. Organisation scope
    // must still deny access even though the old caretaker check would pass.
    await Patient.updateOne({ _id: b.patient._id }, { caretaker: a.caretaker._id });
    try {
      await rejected('post', caretaker, a.caretaker, { ...body, patientId: id(b.patient) }, 403);
    } finally {
      await Patient.updateOne({ _id: b.patient._id }, { caretaker: b.caretaker._id });
    }
  });

  it('rejects reassignment across organisations even for an admin authorised in both', async () => {
    await Organization.updateOne({ _id: b.org._id }, { $addToSet: { staff: a.admin._id } });
    try {
      await rejected('put', standard + '/' + id(a.task), a.admin, {
        patientId: id(b.patient), assigneeId: id(b.nurse)
      }, 403);
      await rejected('put', admin + '/' + id(a.task), a.admin, {
        patientId: id(b.patient), assigneeId: id(b.nurse)
      }, 403);
    } finally {
      await Organization.updateOne({ _id: b.org._id }, { $pull: { staff: a.admin._id } });
    }
  });

  it('rejects writes against inconsistent historical tasks', async () => {
    const inconsistent = await Task.create({
      title: 'Inconsistent task', description: 'Foreign primary assignee',
      dueDate: new Date('2027-01-01'), patient: a.patient._id, assignee: b.nurse._id
    });
    try {
      for (const route of [standard, admin]) {
        await rejected('put', route + '/' + id(inconsistent), a.admin, { assigneeId: id(a.nurse) }, 404);
        await rejected('delete', route + '/' + id(inconsistent), a.admin, undefined, 404);
      }
    } finally {
      await Task.deleteOne({ _id: inconsistent._id });
    }
  });
});
