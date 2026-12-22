process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'gmproject';

const chai = require('chai');
const chaiHttp = require('chai-http');
const mongoose = require('mongoose');

const createTestApp = require('./helpers/testApp.cjs');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { seedRoles, createUser, createOrganization, authHeader } = require('./helpers/fixtures.cjs');
const User = require('../models/User');

chai.use(chaiHttp);
const { expect } = chai;
const app = createTestApp();

// Scope, role and cross-organisation cases are covered in roleApprovalFlow.cjs.
// This file covers self-approval and accounts that are no longer active.
// A fixed ID with letters in it, so the self-approval tests can write the
// same ID in upper or mixed case.
const PENDING_ADMIN_ID = '64b7f0a1c2d3e4f5a6b7c8d9';

describe('user approval: self-approval and inactive accounts', function () {
  this.timeout(15000);
  let mongo;

  before(async () => {
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongo.getUri());
  });

  beforeEach(async () => {
    await mongoose.connection.db.dropDatabase();
  });

  after(async () => {
    try {
      await mongoose.disconnect();
    } finally {
      if (mongo) await mongo.stop();
    }
  });

  async function setup() {
    const roles = await seedRoles();

    const admin = await createUser({
      fullname: 'Admin A', email: 'admin-a@test.local', role: roles.admin, approvalStatus: 'approved',
    });
    // A pending admin who created their own organisation, so they pass the
    // role check and the organisation scope check for their own account.
    const pendingAdmin = await User.create({
      _id: new mongoose.Types.ObjectId(PENDING_ADMIN_ID),
      fullname: 'Pending Admin',
      email: 'pending-admin@test.local',
      password_hash: 'Password123!',
      role: roles.admin,
      approvalStatus: 'pending',
    });
    const org = await createOrganization({ name: 'Org A', admin, members: [pendingAdmin] });
    const ownOrg = await createOrganization({ name: 'Own Org', admin: pendingAdmin });
    await User.updateOne({ _id: admin._id }, { organization: org._id });
    await User.updateOne({ _id: pendingAdmin._id }, { organization: ownOrg._id });

    const pendingNurse = await createUser({
      fullname: 'Pending Nurse', email: 'pending-nurse@test.local', role: roles.nurse,
      organization: org._id, approvalStatus: 'pending',
    });

    return { roles, admin, pendingAdmin, org, ownOrg, pendingNurse };
  }

  // MongoDB reads an ID the same way whatever its letter case, so each of
  // these points at the pending admin's own account and must be blocked.
  const ownIdForms = [
    ['as stored', PENDING_ADMIN_ID],
    ['in upper case', PENDING_ADMIN_ID.toUpperCase()],
    ['in mixed case', '64B7f0A1c2D3e4F5a6B7c8D9'],
  ];

  for (const [label, ownId] of ownIdForms) {
    it(`does not let a pending admin approve their own account (ID written ${label})`, async () => {
      const { pendingAdmin } = await setup();

      const res = await chai.request(app)
        .patch(`/api/v1/auth/approve/${ownId}`)
        .set('Authorization', authHeader(pendingAdmin));

      expect(res).to.have.status(403);
      expect(res.body.error).to.equal('You cannot approve or reject your own account');

      const saved = await User.findById(pendingAdmin._id).lean();
      expect(saved.approvalStatus).to.equal('pending');
      expect(saved.approvedBy).to.equal(null);
      expect(saved.approvedAt).to.equal(null);
    });
  }

  it('still lets another admin of the organisation approve that admin', async () => {
    const { admin, pendingAdmin, org } = await setup();
    await User.updateOne({ _id: pendingAdmin._id }, { organization: org._id });

    const res = await chai.request(app)
      .patch(`/api/v1/auth/approve/${pendingAdmin._id}`)
      .set('Authorization', authHeader(admin));

    expect(res).to.have.status(200);
    const saved = await User.findById(pendingAdmin._id).lean();
    expect(saved.approvalStatus).to.equal('approved');
    expect(String(saved.approvedBy)).to.equal(String(admin._id));
  });

  for (const status of ['deactivated', 'rejected']) {
    it(`blocks a ${status} admin who still holds a token`, async () => {
      const { admin, pendingNurse } = await setup();
      await User.updateOne({ _id: admin._id }, { approvalStatus: status });

      const res = await chai.request(app)
        .patch(`/api/v1/auth/approve/${pendingNurse._id}`)
        .set('Authorization', authHeader(admin));

      expect(res).to.have.status(403);
      const saved = await User.findById(pendingNurse._id).lean();
      expect(saved.approvalStatus).to.equal('pending');
    });
  }
});
