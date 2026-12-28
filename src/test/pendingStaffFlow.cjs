process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'gmproject';

const chai = require('chai');
const chaiHttp = require('chai-http');
const mongoose = require('mongoose');
// A replica set, so approvals also work here if they run in a transaction.
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const createTestApp = require('./helpers/testApp.cjs');
const { seedRoles, createUser, createOrganization, authHeader } = require('./helpers/fixtures.cjs');
const User = require('../models/User');

chai.use(chaiHttp);
const { expect } = chai;
const app = createTestApp();

const PENDING_URL = '/api/v1/admin/staff/pending';

describe('pending staff approvals', function () {
  this.timeout(30000);

  let mongo;
  let fx;

  before(async function () {
    this.timeout(120000);
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongo.getUri());
  });

  after(async () => {
    try {
      await mongoose.disconnect();
    } finally {
      if (mongo) await mongo.stop();
    }
  });

  // admin manages Org A (creator), Org B (staff list) and Closed Org (inactive).
  // otherAdmin manages Org C only.
  beforeEach(async () => {
    await mongoose.connection.db.dropDatabase();
    const roles = await seedRoles();
    const make = (name, fields) => createUser({
      fullname: name,
      email: `${name.toLowerCase().replace(/ /g, '-')}@example.test`,
      approvalStatus: 'pending',
      ...fields,
    });

    const admin = await make('Admin A', { role: roles.admin, approvalStatus: 'approved' });
    const otherAdmin = await make('Admin C', { role: roles.admin, approvalStatus: 'approved' });
    const loneAdmin = await make('Lone Admin', { role: roles.admin, approvalStatus: 'approved' });

    const orgA = await createOrganization({ name: 'Org A', admin });
    const orgB = await createOrganization({ name: 'Org B', admin: otherAdmin, members: [admin] });
    const orgC = await createOrganization({ name: 'Org C', admin: otherAdmin });
    const closedOrg = await createOrganization({ name: 'Closed Org', admin });
    await closedOrg.updateOne({ $set: { active: false } });
    await User.updateOne({ _id: admin._id }, { organization: orgA._id });

    fx = {
      admin, otherAdmin, loneAdmin, orgA, orgB, orgC, closedOrg,
      nurse: await make('Nurse A', {
        role: roles.nurse, organization: orgA._id, assignedPatients: [new mongoose.Types.ObjectId()],
      }),
      caretaker: await make('Caretaker B', { role: roles.caretaker, organization: orgB._id }),
      outsideNurse: await make('Nurse C', { role: roles.nurse, organization: orgC._id }),
      closedNurse: await make('Nurse Closed', { role: roles.nurse, organization: closedOrg._id }),
      unlinkedNurse: await make('Nurse Unlinked', { role: roles.nurse }),
      doctor: await make('Doctor A', { role: roles.doctor, organization: orgA._id }),
      approvedNurse: await make('Nurse Approved', {
        role: roles.nurse, organization: orgA._id, approvalStatus: 'approved',
      }),
    };
  });

  const list = (actor, query = {}) => {
    const request = chai.request(app).get(PENDING_URL).query(query);
    return actor ? request.set('Authorization', authHeader(actor)) : request;
  };
  const put = (id, action, actor, body = {}) => {
    const request = chai.request(app).put(`/api/v1/admin/staff/${id}/${action}`);
    return (actor ? request.set('Authorization', authHeader(actor)) : request).send(body);
  };
  const reject = (id, actor, body = { action: 'reject', reason: 'Could not verify employment' }) =>
    put(id, 'status', actor, body);
  const names = (res) => res.body.staff.map((person) => person.fullname).sort();
  const reload = (user) => User.findById(user._id).lean();

  async function expectStillPending(user) {
    const saved = await reload(user);
    expect(saved.approvalStatus).to.equal('pending');
    expect(saved.approvedBy).to.equal(null);
    expect(saved.rejectedBy).to.equal(null);
    expect(saved.rejectionReason).to.equal('');
  }

  describe('GET /admin/staff/pending', () => {
    it('lists pending nurses and caretakers from every active organisation the admin manages', async () => {
      const res = await list(fx.admin);

      expect(res).to.have.status(200);
      expect(names(res)).to.deep.equal(['Caretaker B', 'Nurse A']);
      expect(res.body.pagination).to.deep.equal({ total: 2, page: 1, pages: 1, limit: 100 });
    });

    it('includes the role and organisation names but no other personal details', async () => {
      const res = await list(fx.admin, { orgId: String(fx.orgA._id) });
      const [person] = res.body.staff;

      expect(person.role.name).to.equal('nurse');
      expect(person.organization).to.deep.equal({ _id: String(fx.orgA._id), name: 'Org A' });
      expect(person).to.have.all.keys(
        '_id', 'fullname', 'email', 'role', 'organization', 'approvalStatus', 'created_at', 'updated_at'
      );
    });

    it('can be limited to one of the admin\'s organisations', async () => {
      const res = await list(fx.admin, { orgId: String(fx.orgB._id) });
      expect(res).to.have.status(200);
      expect(names(res)).to.deep.equal(['Caretaker B']);
    });

    it('does not show another or an inactive organisation, even when asked by ID', async () => {
      for (const org of [fx.orgC, fx.closedOrg]) {
        const res = await list(fx.admin, { orgId: String(org._id) });
        expect(res).to.have.status(404);
        expect(res.body).to.not.have.property('staff');
      }
    });

    it('rejects an orgId that is not a plain ID', async () => {
      for (const query of ['orgId=not-an-id', 'orgId[$ne]=x', `orgId=${fx.orgA._id}&orgId=${fx.orgC._id}`]) {
        const res = await chai.request(app)
          .get(`${PENDING_URL}?${query}`)
          .set('Authorization', authHeader(fx.admin));
        expect(res, query).to.have.status(400);
      }
    });

    it('pages the results newest first and keeps the limits sensible', async () => {
      await User.updateOne({ _id: fx.nurse._id }, { created_at: new Date('2026-12-01') });
      await User.updateOne({ _id: fx.caretaker._id }, { created_at: new Date('2026-12-02') });

      const first = await list(fx.admin, { page: 1, limit: 1 });
      const second = await list(fx.admin, { page: 2, limit: 1 });
      expect(names(first)).to.deep.equal(['Caretaker B']);
      expect(names(second)).to.deep.equal(['Nurse A']);
      expect(first.body.pagination).to.deep.equal({ total: 2, page: 1, pages: 2, limit: 1 });

      const odd = await list(fx.admin, { page: -5, limit: 100000 });
      expect(odd).to.have.status(200);
      expect(odd.body.pagination).to.include({ page: 1, limit: 100 });
    });

    it('returns 404 for an admin with no organisation', async () => {
      expect(await list(fx.loneAdmin)).to.have.status(404);
    });

    it('only lets an active admin in', async () => {
      expect(await list(null)).to.have.status(401);
      expect(await list(fx.approvedNurse)).to.have.status(403);

      await User.updateOne({ _id: fx.admin._id }, { approvalStatus: 'deactivated' });
      expect(await list(fx.admin)).to.have.status(403);
    });
  });

  describe('PUT /admin/staff/:userId/approve', () => {
    it('approves a pending person, who then leaves the list', async () => {
      const res = await put(fx.nurse._id, 'approve', fx.admin);
      expect(res).to.have.status(200);

      const saved = await reload(fx.nurse);
      expect(saved.approvalStatus).to.equal('approved');
      expect(String(saved.approvedBy)).to.equal(String(fx.admin._id));
      expect(saved.approvedAt).to.be.an.instanceOf(Date);
      expect(names(await list(fx.admin))).to.deep.equal(['Caretaker B']);
    });

    it('does not approve the same person twice', async () => {
      await put(fx.nurse._id, 'approve', fx.admin);
      expect(await put(fx.nurse._id, 'approve', fx.admin)).to.have.status(400);
    });
  });

  describe('PUT /admin/staff/:userId/status', () => {
    it('rejects a pending person and records who, when and why', async () => {
      const res = await reject(fx.nurse._id, fx.admin, { action: 'reject', reason: '  Not employed here  ' });
      expect(res).to.have.status(200);
      expect(res.body.user.approvalStatus).to.equal('rejected');

      const saved = await reload(fx.nurse);
      expect(saved.approvalStatus).to.equal('rejected');
      expect(String(saved.rejectedBy)).to.equal(String(fx.admin._id));
      expect(saved.rejectedAt).to.be.an.instanceOf(Date);
      expect(saved.rejectionReason).to.equal('Not employed here');
      expect(saved.approvedBy).to.equal(null);
      expect(names(await list(fx.admin))).to.deep.equal(['Caretaker B']);
    });

    it('needs the reject action and a usable reason', async () => {
      const bodies = [
        {},
        { action: 'deactivate', reason: 'x' },
        { action: 'approve', reason: 'x' },
        { action: 'reject' },
        { action: 'reject', reason: '   ' },
        { action: 'reject', reason: { $gt: '' } },
        { action: 'reject', reason: 'x'.repeat(501) },
      ];
      for (const body of bodies) {
        expect(await reject(fx.nurse._id, fx.admin, body), JSON.stringify(body).slice(0, 60)).to.have.status(400);
      }
      await expectStillPending(fx.nurse);
    });

    it('does not reject someone who is already approved', async () => {
      const res = await reject(fx.approvedNurse._id, fx.admin);
      expect(res).to.have.status(400);
      expect((await reload(fx.approvedNurse)).approvalStatus).to.equal('approved');
    });

    it('does not reject a doctor', async () => {
      const res = await reject(fx.doctor._id, fx.admin);
      expect(res).to.have.status(400);
      expect(res.body.error).to.equal('Only nurse or caretaker requests can be rejected');
      await expectStillPending(fx.doctor);
    });

    it('lets only one of two admins decide when they act together', async () => {
      const results = await Promise.all([
        put(fx.caretaker._id, 'approve', fx.admin),
        reject(fx.caretaker._id, fx.otherAdmin),
      ]);
      expect(results.map((res) => res.status).sort()).to.deep.equal([200, 400]);

      const saved = await reload(fx.caretaker);
      const approved = results[0].status === 200;
      expect(saved.approvalStatus).to.equal(approved ? 'approved' : 'rejected');
      expect(Boolean(saved.approvedBy)).to.equal(approved);
      expect(Boolean(saved.rejectedBy)).to.equal(!approved);
    });
  });

  describe('access checks shared by approve and reject', () => {
    const actions = {
      approve: (id, actor) => put(id, 'approve', actor),
      reject: (id, actor) => reject(id, actor),
    };

    for (const [label, act] of Object.entries(actions)) {
      it(`blocks ${label} outside the admin's active organisations`, async () => {
        for (const target of [fx.outsideNurse, fx.closedNurse, fx.unlinkedNurse]) {
          expect(await act(target._id, fx.admin), target.fullname).to.have.status(403);
          await expectStillPending(target);
        }
      });

      it(`blocks ${label} without an admin login`, async () => {
        expect(await act(fx.nurse._id, null)).to.have.status(401);
        expect(await act(fx.nurse._id, fx.approvedNurse)).to.have.status(403);
        await expectStillPending(fx.nurse);
      });

      it(`blocks ${label} on the admin's own account and on bad IDs`, async () => {
        const own = await act(String(fx.admin._id).toUpperCase(), fx.admin);
        expect(own).to.have.status(403);
        expect(own.body.error).to.equal('You cannot approve or reject your own account');
        expect((await reload(fx.admin)).approvalStatus).to.equal('approved');

        expect(await act('not-an-id', fx.admin)).to.have.status(400);
        expect(await act(new mongoose.Types.ObjectId(), fx.admin)).to.have.status(404);
      });
    }
  });
});
