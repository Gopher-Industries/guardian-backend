process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'gmproject';

const chai = require('chai');
const chaiHttp = require('chai-http');

const createTestApp = require('./helpers/testApp.cjs');
const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');
const { seedRoles, createUser, createOrganization, authHeader } = require('./helpers/fixtures.cjs');
const User = require('../models/User');

chai.use(chaiHttp);
const { expect } = chai;
const app = createTestApp();

// Scope, role and cross-organisation cases are covered in roleApprovalFlow.cjs.
// This file covers self-approval and accounts that are no longer active.
describe('user approval: self-approval and inactive accounts', function () {
  this.timeout(15000);

  before(connectTestDb);
  beforeEach(clearTestDb);
  after(disconnectTestDb);

  async function setup() {
    const roles = await seedRoles();

    const admin = await createUser({
      fullname: 'Admin A', email: 'admin-a@test.local', role: roles.admin, approvalStatus: 'approved',
    });
    // A pending admin who created their own organisation, so they pass the
    // role check and the organisation scope check for their own account.
    const pendingAdmin = await createUser({
      fullname: 'Pending Admin', email: 'pending-admin@test.local', role: roles.admin, approvalStatus: 'pending',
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

  it('does not let a pending admin approve their own account', async () => {
    const { pendingAdmin } = await setup();

    const res = await chai.request(app)
      .patch(`/api/v1/auth/approve/${pendingAdmin._id}`)
      .set('Authorization', authHeader(pendingAdmin));

    expect(res).to.have.status(403);
    expect(res.body.error).to.equal('You cannot approve your own account');

    const saved = await User.findById(pendingAdmin._id).lean();
    expect(saved.approvalStatus).to.equal('pending');
    expect(saved.approvedBy).to.equal(null);
    expect(saved.approvedAt).to.equal(null);
  });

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
