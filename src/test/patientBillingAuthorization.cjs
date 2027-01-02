const assert = require('node:assert/strict');
const express = require('express');
const chai = require('chai');
const chaiHttp = require('chai-http');
const jwt = require('jsonwebtoken');
const { Types } = require('mongoose');
const Billing = require('../models/billing');
const MedicalRecord = require('../models/MedicalRecord');
const Location = require('../models/Location');
const Organization = require('../models/Organization');
const User = require('../models/User');
const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');
const { authHeader, createUser, createPatient, seedRoles } = require('./helpers/fixtures.cjs');

chai.use(chaiHttp);
const app = express();
app.use(express.json());
app.use('/api/v1/billing', require('../routes/billingRoutes'));

describe('Patient billing organisation authorisation', function () {
  this.timeout(15000);
  const base = '/api/v1/billing';
  const address = (org, record, view) =>
    base + (record ? '/' + record : '') + '?orgId=' + org._id + (view ? '&view=summary' : '');
  const invoice = patientId => ({
    patientId: String(patientId), service_rendered: 'Synthetic consultation',
    payee_name: 'Synthetic clinic', payer_name: 'Synthetic payer', amount_owed: 10, gst: 1
  });
  let admin, nurse, inactiveAdmin, noMembership, orgA, orgB, inactiveOrg, patientA, patientB;
  let billingA, billingB, foreignProvider, recordB, ownRecord, location;
  const request = (method, url, user, payload) => {
    const req = chai.request(app)[method](url);
    if (user) req.set('Authorization', typeof user === 'string' ? user : authHeader(user));
    return payload ? req.send(payload) : req;
  };

  before(async () => {
    await connectTestDb();
    await clearTestDb();
    const roles = await seedRoles();
    const account = (name, role, approvalStatus = 'approved') =>
      createUser({ fullname: name, email: name + '@guardian.test', role, approvalStatus });
    [admin, nurse, inactiveAdmin, noMembership, foreignProvider] = await Promise.all([
      account('billing-admin', roles.admin), account('billing-nurse', roles.nurse),
      account('billing-deactivated', roles.admin, 'deactivated'),
      account('billing-unaffiliated', roles.admin), account('billing-foreign-doctor', roles.doctor)
    ]);
    const caretaker = await account('billing-caretaker', roles.caretaker);
    const otherAdmin = await account('billing-other-admin', roles.admin);
    [orgA, orgB, inactiveOrg] = await Organization.create([
      { name: 'Synthetic organisation A', createdBy: admin._id },
      { name: 'Synthetic organisation B', createdBy: otherAdmin._id },
      { name: 'Synthetic inactive organisation', createdBy: admin._id, active: false }
    ]);
    await User.updateOne({ _id: foreignProvider._id }, { organization: orgB._id });
    [patientA, patientB] = await Promise.all([
      createPatient({ fullname: 'Synthetic patient A', organization: orgA._id, caretaker: caretaker._id }),
      createPatient({ fullname: 'Synthetic patient B', organization: orgB._id, caretaker: caretaker._id })
    ]);
    [billingA, billingB] = await Billing.create([
      { ...invoice(patientA._id), patient: patientA._id, payment_status: 'paid', notes: 'Synthetic restricted note' },
      { ...invoice(patientB._id), patient: patientB._id, payment_status: 'sent' }
    ]);
    [ownRecord, recordB] = await MedicalRecord.create([
      { patient: patientA._id, doctor: admin._id, organization: orgA._id,
        createdBy: admin._id, location: 'Synthetic location', appointmentDateTime: new Date(), status: 'completed',
        startTime: new Date('2026-12-13T00:00:00Z'), endTime: new Date('2026-12-13T00:15:00Z'),
        startedBy: admin._id, completedBy: admin._id },
      { patient: patientB._id, doctor: foreignProvider._id, organization: orgB._id,
        createdBy: admin._id, location: 'Synthetic location', appointmentDateTime: new Date() }
    ]);
    location = await Location.create({
      nameOfBuilding: 'Synthetic shared location', address: 'Synthetic address',
      openingHours: '09:00-17:00', contactNumber: '0000'
    });
  });
  after(disconnectTestDb);

  it('requires a bearer token on all five operations', async () => {
    for (const [method, path] of [['get', base], ['get', address(orgA, billingA._id)],
      ['post', base], ['put', address(orgA, billingA._id)], ['delete', address(orgA, billingA._id)]]) {
      assert.equal((await request(method, path)).status, 401);
    }
  });

  it('accepts the login token shape for an approved administrator', async () => {
    const login = jwt.sign({ _id: admin.id, email: admin.email }, process.env.JWT_SECRET, { expiresIn: '24h' });
    assert.equal((await request('get', address(orgA), 'Bearer ' + login)).status, 200);
  });

  it('rejects expired tokens and stale admin role claims', async () => {
    const expired = jwt.sign({ _id: admin.id }, process.env.JWT_SECRET, { expiresIn: -1 });
    const stale = jwt.sign({ _id: nurse.id, email: nurse.email, role: 'admin' }, process.env.JWT_SECRET);
    assert.equal((await request('get', base, 'Bearer ' + expired)).status, 401);
    assert.equal((await request('get', base, 'Bearer ' + stale)).status, 403);
  });

  it('denies unaffiliated, deactivated and unauthorised organisation requests', async () => {
    for (const [url, user] of [[base, inactiveAdmin], [base, noMembership],
      [address(orgB), admin], [address(inactiveOrg), admin]]) {
      assert.equal((await request('get', url, user)).status, 403);
    }
  });

  it('denies billing to a pending administrator even with existing membership', async () => {
    await User.updateOne({ _id: admin._id }, { approvalStatus: 'pending' });
    try {
      assert.equal((await request('get', address(orgA, null, true), admin)).status, 403);
    } finally {
      await User.updateOne({ _id: admin._id }, { approvalStatus: 'approved' });
    }
  });

  it('supports a current administrator listed as organisation staff', async () => {
    await Organization.updateOne({ _id: orgA._id }, { $addToSet: { staff: noMembership._id } });
    try {
      assert.equal((await request('get', address(orgA), noMembership)).status, 200);
    } finally {
      await Organization.updateOne({ _id: orgA._id }, { $pull: { staff: noMembership._id } });
    }
  });

  it('limits collection and detail queries to the selected organisation', async () => {
    const listing = await request('get', address(orgA), admin);
    assert.equal(listing.headers['cache-control'], 'no-store');
    assert.equal(listing.status, 200);
    assert.deepEqual(listing.body.map(record => record._id), [billingA.id]);
    assert.equal((await request('get', address(orgA, billingA._id), admin)).status, 200);
    assert.equal((await request('get', address(orgA, billingB._id), admin)).status, 404);
  });

  it('returns only the dashboard summary fields and the scoped patient name', async () => {
    const result = await request('get', address(orgA, null, true), admin);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, [{
      id: billingA.id, patientId: patientA.id, patientName: 'Synthetic patient A',
      service: 'Synthetic consultation', serviceDate: null, invoiceNumber: null,
      invoiceDate: null, total: 11, status: 'paid'
    }]);
  });

  it('rejects invalid identifiers and hides missing records', async () => {
    assert.equal((await request('get', base + '?orgId[bad]=value', admin)).status, 400);
    assert.equal((await request('get', address(orgA, 'bad'), admin)).status, 400);
    assert.equal((await request('get', address(orgA, new Types.ObjectId()), admin)).status, 404);
  });

  it('rejects creating or moving an invoice to a foreign patient', async () => {
    assert.equal((await request('post', address(orgA), admin, invoice(patientB._id))).status, 404);
    assert.equal((await request('put', address(orgA, billingA._id), admin, { patient: patientB.id })).status, 404);
    assert.equal(String((await Billing.findById(billingA._id)).patient), patientA.id);
  });

  it('rejects foreign provider and medical record links', async () => {
    for (const payload of [{ providerId: foreignProvider.id }, { medical_record: recordB.id }]) {
      assert.equal((await request('put', address(orgA, billingA._id), admin, payload)).status, 404);
    }
  });

  it('rejects updating or deleting a foreign invoice', async () => {
    assert.equal((await request('put', address(orgA, billingB._id), admin, { amount_owed: 7 })).status, 404);
    assert.equal((await request('delete', address(orgA, billingB._id), admin)).status, 404);
    assert.equal((await Billing.findById(billingB._id)).total, 11);
  });

  it('preserves authorised create, update and delete with server-calculated totals', async () => {
    const created = await request('post', address(orgA), admin, {
      ...invoice(patientA._id), medicalRecordId: ownRecord.id, locationId: location.id, total: 999
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.total, 11);
    assert.equal(created.body.visit_duration, 15);
    const path = address(orgA, created.body._id);
    const updated = await request('put', path, admin, { amount_owed: 20, total: 999, $set: { patient: patientB.id } });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.total, 21);
    assert.equal(updated.body.patient, patientA.id);
    assert.equal((await request('delete', path, admin)).status, 200);
    assert.equal((await request('get', path, admin)).status, 404);
  });

  for (const [method, operation] of [
    ['get', 'list'], ['get', 'detail'], ['post', 'create'], ['put', 'update'], ['delete', 'delete']
  ]) {
    it(`rejects a password-reset token for billing ${operation}`, async () => {
      const reset = jwt.sign({ _id: admin.id }, process.env.JWT_SECRET, { expiresIn: '15m' });
      const collection = operation === 'list' || operation === 'create';
      const path = address(orgA, collection ? null : billingA._id);
      const payload = method === 'post' ? invoice(patientA._id)
        : method === 'put' ? { amount_owed: 42 } : undefined;
      const before = await Billing.find().sort('_id').lean();
      const response = await request(method, path, 'Bearer ' + reset, payload);
      assert.equal(response.status, 401);
      assert.deepEqual(await Billing.find().sort('_id').lean(), before);
    });
  }
});
