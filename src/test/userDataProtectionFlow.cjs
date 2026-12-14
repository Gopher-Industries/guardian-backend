/* eslint-disable no-unused-expressions */
// Task B3: user data protection tests.
//
// Agreed rules for staff lists and search:
// 1. Admins get staff details, but only for their own organisation.
// 2. Non-admins get only name, ID and role, only for their own organisation.
// 3. Email, phone and other sensitive details are admin-only.
// 4. The organisation comes from the caller's account, not the request.
// 5. Users without an organisation get no staff list.
// Password hashes, payroll/bank details and internal fields are never returned.

const chai = require('chai');
const chaiHttp = require('chai-http');

const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');
const { seedRoles, createUser, createOrganization, createPatient, authHeader } = require('./helpers/fixtures.cjs');
const User = require('../models/User');
const Organization = require('../models/Organization');

chai.use(chaiHttp);
const { expect } = chai;

// doctorController caches role ids, which go stale after the test database
// is wiped. Load a fresh copy of the app for each test
// (same approach as doctorControllerFlow.cjs).
function freshApp() {
  ['../controllers/doctorController', '../routes/doctor', './helpers/testApp.cjs'].forEach((m) => {
    delete require.cache[require.resolve(m)];
  });
  return require('./helpers/testApp.cjs')();
}

// Never returned to anyone by a list or search endpoint.
const NEVER_RETURNED = [
  'password_hash',
  'taxFileNumber',
  'superannuationFundName',
  'superMemberNumber',
  'bankAccountName',
  'accountNumber',
  'bsb',
  'dateOfBirth',
  'medicareProviderNumber',
  'failedLoginAttempts',
  'lastPasswordChange',
  'approvedBy',
  'approvedAt',
  'rejectedBy',
  'rejectedAt',
  'rejectionReason',
  'deactivatedBy',
  'deactivatedAt',
  '__v',
];

// Admin-only: never returned to non-admins.
const ADMIN_ONLY = ['email', 'phone', 'organization', 'approvalStatus', 'assignedPatients', 'created_at', 'updated_at'];

// Fake values put on every test user. If any of these strings shows up
// anywhere in a response, the data has leaked.
const FAKE_SECRETS = {
  taxFileNumber: 'TFN-FAKE-111',
  superannuationFundName: 'SUPER-FAKE-222',
  superMemberNumber: 'SUPERNO-FAKE-333',
  bankAccountName: 'BANKNAME-FAKE-444',
  accountNumber: 'ACCT-FAKE-555',
  bsb: 'BSB-FAKE-666',
  medicareProviderNumber: 'MEDICARE-FAKE-777',
};

function expectNoSecrets(res) {
  const raw = JSON.stringify(res.body);
  Object.values(FAKE_SECRETS).forEach((secret) => {
    expect(raw, `secret value "${secret}" leaked`).to.not.include(secret);
  });
}

function expectFieldsHidden(records, fields) {
  expect(records, 'response should contain at least one user').to.be.an('array').that.is.not.empty;
  records.forEach((record) => {
    fields.forEach((field) => {
      expect(record, `field "${field}" should not be returned`).to.not.have.property(field);
    });
  });
}

function idsOf(records, key = '_id') {
  return records.map((r) => String(r[key]));
}

// Where each list endpoint puts its array of users.
const LISTS = {
  nurses: { url: '/api/v1/nurse/all', pick: (b) => b.nurses },
  caretakers: { url: '/api/v1/caretaker', pick: (b) => b.data },
  doctors: { url: '/api/v1/doctors', pick: (b) => b.doctors },
  adminNurses: { url: '/api/v1/admin/nurses', pick: (b) => b },
  adminCaretakers: { url: '/api/v1/admin/caretakers', pick: (b) => b },
  allUsers: { url: '/api/v1/auth', pick: (b) => b },
};

describe('user data protection: staff lists and search (Task B)', function () {
  this.timeout(20000);

  let app;
  let a; // users in Organisation A
  let b; // users in Organisation B
  let freelancer; // caretaker with no organisation

  before(connectTestDb);
  after(disconnectTestDb);

  beforeEach(async () => {
    await clearTestDb();
    app = freshApp();
    const roles = await seedRoles();

    const makeOrgUsers = async (tag) => ({
      admin: await createUser({ fullname: `Admin ${tag}`, email: `admin-${tag}@test.local`, role: roles.admin, approvalStatus: 'approved' }),
      nurse: await createUser({ fullname: `Nurse ${tag}`, email: `nurse-${tag}@test.local`, role: roles.nurse, approvalStatus: 'approved' }),
      caretaker: await createUser({ fullname: `Caretaker ${tag}`, email: `caretaker-${tag}@test.local`, role: roles.caretaker, approvalStatus: 'approved' }),
      doctor: await createUser({ fullname: `Doctor ${tag}`, email: `doctor-${tag}@test.local`, role: roles.doctor, approvalStatus: 'approved' }),
    });

    a = await makeOrgUsers('alpha');
    b = await makeOrgUsers('bravo');
    freelancer = await createUser({ fullname: 'Freelance Caretaker', email: 'freelancer@test.local', role: roles.caretaker });

    a.org = await createOrganization({ name: 'Org Alpha', admin: a.admin, members: [a.nurse, a.caretaker, a.doctor] });
    b.org = await createOrganization({ name: 'Org Bravo', admin: b.admin, members: [b.nurse, b.caretaker, b.doctor] });

    // Give every user sensitive values so a leak would be visible.
    await User.updateMany({}, {
      ...FAKE_SECRETS,
      phone: '0400000000',
      dateOfBirth: new Date('1990-01-01'),
      failedLoginAttempts: 2,
      rejectionReason: 'internal note',
    });
  });

  const get = (url, user) => {
    const req = chai.request(app).get(url);
    return user ? req.set('Authorization', authHeader(user)) : req;
  };

  describe('admins see staff details for their own organisation only', () => {
    Object.entries(LISTS).forEach(([name, { url, pick }]) => {
      it(`${url}: admin gets own-org staff with details, no secrets`, async () => {
        const res = await get(url, a.admin);
        expect(res).to.have.status(200);

        const records = pick(res.body);
        expectFieldsHidden(records, NEVER_RETURNED);
        expectNoSecrets(res);

        // Admins still get details such as email.
        records.forEach((r) => expect(r).to.have.property('email'));

        // Nobody from Organisation B.
        const bIds = [b.admin, b.nurse, b.caretaker, b.doctor].map((u) => String(u._id));
        idsOf(records).forEach((id) => expect(bIds, `${name} returned an Org Bravo user`).to.not.include(id));
      });
    });

    it('/api/v1/admin/staff: admin gets own-org staff, no secrets', async () => {
      const res = await get('/api/v1/admin/staff', a.admin);
      expect(res).to.have.status(200);
      expectFieldsHidden(res.body.staff, NEVER_RETURNED);
      expectNoSecrets(res);
      expect(idsOf(res.body.staff)).to.not.include(String(b.nurse._id));
    });

    it('counts only include the admin\'s own organisation', async () => {
      const nurses = await get('/api/v1/nurse/all', a.admin);
      expect(nurses.body.pagination.total).to.equal(1);

      const caretakers = await get('/api/v1/caretaker', a.admin);
      expect(caretakers.body.total).to.equal(1);

      const doctors = await get('/api/v1/doctors', a.admin);
      expect(doctors.body.pagination.total).to.equal(1);
    });
  });

  describe('non-admins see only name, ID and role for their own organisation', () => {
    const NON_ADMIN_LISTS = ['nurses', 'caretakers', 'doctors'];

    NON_ADMIN_LISTS.forEach((name) => {
      const { url, pick } = LISTS[name];
      it(`${url}: nurse gets own-org names, IDs and roles only`, async () => {
        const res = await get(url, a.nurse);
        expect(res).to.have.status(200);

        const records = pick(res.body);
        expectFieldsHidden(records, [...NEVER_RETURNED, ...ADMIN_ONLY]);
        expectNoSecrets(res);
        records.forEach((r) => {
          expect(r).to.have.property('_id');
          expect(r).to.have.property('fullname');
          expect(r).to.have.property('role');
        });

        const bIds = [b.nurse, b.caretaker, b.doctor].map((u) => String(u._id));
        idsOf(records).forEach((id) => expect(bIds).to.not.include(id));
      });
    });

    it('caretaker can list own-org nurses', async () => {
      const res = await get('/api/v1/nurse/all', a.caretaker);
      expect(res).to.have.status(200);
      expect(idsOf(res.body.nurses)).to.deep.equal([String(a.nurse._id)]);
    });

    it('search-user returns own-org matches with ID and name only', async () => {
      const res = await chai.request(app)
        .get('/api/v1/auth/search-user')
        .query({ search: 'Nurse alpha' })
        .set('Authorization', authHeader(a.caretaker));

      expect(res).to.have.status(200);
      expect(res.body.users).to.deep.equal([{ userId: String(a.nurse._id), fullname: 'Nurse alpha' }]);
    });

    it('search-user does not find a user in another organisation, by name or by ID', async () => {
      const byName = await chai.request(app)
        .get('/api/v1/auth/search-user')
        .query({ search: 'Nurse bravo' })
        .set('Authorization', authHeader(a.caretaker));
      expect(byName).to.have.status(404);

      const byId = await chai.request(app)
        .get('/api/v1/auth/search-user')
        .query({ search: String(b.nurse._id) })
        .set('Authorization', authHeader(a.caretaker));
      expect(byId).to.have.status(404);
    });

    it('non-admins cannot search by email, because email is admin-only', async () => {
      const res = await chai.request(app)
        .get('/api/v1/nurse/all')
        .query({ q: 'nurse-alpha@test.local' })
        .set('Authorization', authHeader(a.caretaker));
      expect(res).to.have.status(200);
      expect(res.body.nurses).to.be.an('array').that.is.empty;
    });

    it('search text is treated as plain text, not a pattern', async () => {
      const res = await chai.request(app)
        .get('/api/v1/nurse/all')
        .query({ q: '.*' })
        .set('Authorization', authHeader(a.admin));
      expect(res).to.have.status(200);
      expect(res.body.nurses).to.be.an('array').that.is.empty;
    });
  });

  describe('admin-only lists', () => {
    ['/api/v1/admin/nurses', '/api/v1/admin/caretakers', '/api/v1/auth', '/api/v1/admin/staff'].forEach((url) => {
      it(`${url}: rejects a non-admin with 403`, async () => {
        const res = await get(url, a.nurse);
        expect(res).to.have.status(403);
      });
    });
  });

  describe('users without an organisation get no staff list', () => {
    ['/api/v1/nurse/all', '/api/v1/caretaker', '/api/v1/doctors'].forEach((url) => {
      it(`${url}: rejects a freelance caretaker with 403`, async () => {
        const res = await get(url, freelancer);
        expect(res).to.have.status(403);
        expectNoSecrets(res);
      });
    });

    it('/api/v1/auth/search-user: rejects a freelance caretaker with 403', async () => {
      const res = await chai.request(app)
        .get('/api/v1/auth/search-user')
        .query({ search: 'Nurse' })
        .set('Authorization', authHeader(freelancer));
      expect(res).to.have.status(403);
    });
  });

  describe('organisation comes from the account, not the request', () => {
    it('ignores an orgId sent by a non-admin and still returns only their own organisation', async () => {
      const res = await chai.request(app)
        .get('/api/v1/nurse/all')
        .query({ orgId: String(b.org._id) })
        .set('Authorization', authHeader(a.caretaker));
      expect(res).to.have.status(200);
      expect(idsOf(res.body.nurses)).to.deep.equal([String(a.nurse._id)]);
    });

    it('/api/v1/admin/staff refuses another organisation\'s orgId', async () => {
      const res = await chai.request(app)
        .get('/api/v1/admin/staff')
        .query({ orgId: String(b.org._id) })
        .set('Authorization', authHeader(a.admin));
      expect(res.status).to.be.oneOf([403, 404]);
      expectNoSecrets(res);
    });
  });

  describe('unauthenticated requests are rejected', () => {
    [...Object.values(LISTS).map((l) => l.url), '/api/v1/auth/search-user', '/api/v1/admin/staff'].forEach((url) => {
      it(`${url}: 401 without a token`, async () => {
        const res = await get(url, null);
        expect(res).to.have.status(401);
      });
    });
  });

  describe('single profile lookups (/nurse/profile, /caretaker/profile)', () => {
    const profile = (url, query, user) => chai.request(app).get(url).query(query).set('Authorization', authHeader(user));

    it('a user can still read their own full profile', async () => {
      const res = await profile('/api/v1/nurse/profile', { email: 'nurse-alpha@test.local' }, a.nurse);
      expect(res).to.have.status(200);
      expect(res.body.email).to.equal('nurse-alpha@test.local');
      expect(res.body).to.not.have.property('password_hash');
    });

    it('a freelance caretaker can still read their own profile', async () => {
      const res = await profile('/api/v1/caretaker/profile', { caretakerId: String(freelancer._id) }, freelancer);
      expect(res).to.have.status(200);
    });

    it('cannot read a nurse in another organisation, by email or by ID', async () => {
      const byEmail = await profile('/api/v1/nurse/profile', { email: 'nurse-bravo@test.local' }, a.caretaker);
      expect(byEmail).to.have.status(404);
      expectNoSecrets(byEmail);

      const byId = await profile('/api/v1/nurse/profile', { nurseId: String(b.nurse._id) }, a.caretaker);
      expect(byId).to.have.status(404);
      expectNoSecrets(byId);
    });

    it('cannot read a caretaker in another organisation', async () => {
      const res = await profile('/api/v1/caretaker/profile', { caretakerId: String(b.caretaker._id) }, a.nurse);
      expect(res).to.have.status(404);
      expectNoSecrets(res);
    });

    it('cannot use a profile endpoint to read a user with a different role', async () => {
      const viaNurse = await profile('/api/v1/nurse/profile', { email: 'admin-alpha@test.local' }, a.caretaker);
      expect(viaNurse).to.have.status(404);
      expectNoSecrets(viaNurse);

      const viaCaretaker = await profile('/api/v1/caretaker/profile', { caretakerId: String(a.admin._id) }, a.nurse);
      expect(viaCaretaker).to.have.status(404);
      expectNoSecrets(viaCaretaker);
    });

    it('a non-admin gets only name, ID and role for a nurse in their organisation', async () => {
      const res = await profile('/api/v1/nurse/profile', { nurseId: String(a.nurse._id) }, a.caretaker);
      expect(res).to.have.status(200);
      expectFieldsHidden([res.body], [...NEVER_RETURNED, ...ADMIN_ONLY]);
      expectNoSecrets(res);
    });

    it('an admin gets staff details but no payroll for a caretaker in their organisation', async () => {
      const res = await profile('/api/v1/caretaker/profile', { caretakerId: String(a.caretaker._id) }, a.admin);
      expect(res).to.have.status(200);
      expect(res.body).to.have.property('email');
      expectFieldsHidden([res.body], NEVER_RETURNED);
      expectNoSecrets(res);
    });

    it('only accepts plain text, so emails and IDs cannot be guessed with search operators', async () => {
      const attempts = [
        ['/api/v1/nurse/profile', 'email[$regex]=^nurse', a.caretaker],
        ['/api/v1/nurse/profile', 'nurseId[$ne]=000000000000000000000000', a.caretaker],
        ['/api/v1/caretaker/profile', 'email[$regex]=^caretaker', a.nurse],
        ['/api/v1/caretaker/profile', 'caretakerId[$ne]=000000000000000000000000', a.nurse],
      ];
      for (const [url, queryString, user] of attempts) {
        const res = await chai.request(app).get(`${url}?${queryString}`).set('Authorization', authHeader(user));
        expect(res, `${url}?${queryString}`).to.have.status(400);
        expectNoSecrets(res);
      }
    });

    it('only accepts valid database IDs for nurseId and caretakerId', async () => {
      const attempts = [
        ['/api/v1/nurse/profile', { nurseId: 'not-an-id' }, a.caretaker],
        ['/api/v1/nurse/profile', { nurseId: 'abcdefghijkl' }, a.caretaker],
        ['/api/v1/caretaker/profile', { caretakerId: 'not-an-id' }, a.nurse],
        ['/api/v1/caretaker/profile', { caretakerId: 'abcdefghijkl' }, a.nurse],
      ];
      for (const [url, query, user] of attempts) {
        const res = await chai.request(app).get(url).query(query).set('Authorization', authHeader(user));
        expect(res, `${url} ${JSON.stringify(query)}`).to.have.status(400);
        expectNoSecrets(res);
      }
    });

    describe('patients inside a profile are limited to the admin\'s organisations', () => {
      // A nurse and a caretaker who work in both organisations, with one
      // patient in each and one patient with no organisation.
      // Each admin should only see the patient in their own organisation.
      let patients;

      beforeEach(async () => {
        await Organization.updateOne({ _id: b.org._id }, { $addToSet: { staff: { $each: [a.nurse._id, a.caretaker._id] } } });
        patients = {
          alpha: await createPatient({ fullname: 'Patient Alpha', caretaker: a.caretaker, assignedNurses: [a.nurse], organization: a.org }),
          bravo: await createPatient({ fullname: 'Patient Bravo', caretaker: a.caretaker, assignedNurses: [a.nurse], organization: b.org }),
          noOrg: await createPatient({ fullname: 'Patient No Org', caretaker: a.caretaker, assignedNurses: [a.nurse] }),
        };
      });

      const patientNames = (record) => (record.assignedPatients || []).map((p) => p.fullname);

      it('an admin sees only their own organisation\'s patients in a nurse profile', async () => {
        const alpha = await profile('/api/v1/nurse/profile', { nurseId: String(a.nurse._id) }, a.admin);
        expect(alpha).to.have.status(200);
        expect(patientNames(alpha.body)).to.deep.equal(['Patient Alpha']);

        const bravo = await profile('/api/v1/nurse/profile', { nurseId: String(a.nurse._id) }, b.admin);
        expect(bravo).to.have.status(200);
        expect(patientNames(bravo.body)).to.deep.equal(['Patient Bravo']);
      });

      it('an admin sees only their own organisation\'s patients in a caretaker profile', async () => {
        const alpha = await profile('/api/v1/caretaker/profile', { caretakerId: String(a.caretaker._id) }, a.admin);
        expect(alpha).to.have.status(200);
        expect(patientNames(alpha.body)).to.deep.equal(['Patient Alpha']);

        const bravo = await profile('/api/v1/caretaker/profile', { email: 'caretaker-alpha@test.local' }, b.admin);
        expect(bravo).to.have.status(200);
        expect(patientNames(bravo.body)).to.deep.equal(['Patient Bravo']);
      });

      it('admin staff lists also show only their own organisation\'s patients', async () => {
        const nurses = await get('/api/v1/nurse/all', a.admin);
        expect(nurses).to.have.status(200);
        const nurse = nurses.body.nurses.find((n) => String(n._id) === String(a.nurse._id));
        expect(patientNames(nurse)).to.deep.equal(['Patient Alpha']);

        const caretakers = await get('/api/v1/caretaker', b.admin);
        expect(caretakers).to.have.status(200);
        const caretaker = caretakers.body.data.find((c) => String(c._id) === String(a.caretaker._id));
        expect(patientNames(caretaker)).to.deep.equal(['Patient Bravo']);
      });

      it('admin lists that return patient IDs only include the admin\'s organisations', async () => {
        const idsOf = (record) => (record.assignedPatients || []).map(String);
        const findUser = (list, user) => list.find((u) => String(u._id) === String(user._id));
        const alphaOnly = [String(patients.alpha._id)];
        const bravoOnly = [String(patients.bravo._id)];

        // A doctor in both organisations with all three patients assigned.
        const doctor = await createUser({ fullname: 'Two Org Doctor', email: 'doctor-both@test.local', roleName: 'doctor', assignedPatients: Object.values(patients).map((p) => p._id) });
        await Organization.updateMany({ _id: { $in: [a.org._id, b.org._id] } }, { $addToSet: { staff: doctor._id } });

        const staff = await get('/api/v1/admin/staff?limit=100', a.admin);
        expect(staff).to.have.status(200);
        expect(idsOf(findUser(staff.body.staff, a.nurse))).to.deep.equal(alphaOnly);

        const users = await get('/api/v1/auth', b.admin);
        expect(users).to.have.status(200);
        expect(idsOf(findUser(users.body, a.nurse))).to.deep.equal(bravoOnly);

        const doctors = await get('/api/v1/doctors', a.admin);
        expect(doctors).to.have.status(200);
        expect(idsOf(findUser(doctors.body.doctors, doctor))).to.deep.equal(alphaOnly);
      });

      it('/admin/staff only returns patient IDs for the selected organisation when an admin manages two', async () => {
        // Alpha's admin also manages a second organisation. The nurse works in
        // both, with one patient in each. Selecting either organisation should
        // only return that organisation's patient IDs, because the roster page
        // uses this list to count each staff member's patients.
        const alphaTwo = await createOrganization({ name: 'Alpha Two Org', admin: a.admin, members: [a.nurse] });
        const alphaTwoPatient = await createPatient({ fullname: 'Patient Alpha Two', caretaker: a.caretaker, assignedNurses: [a.nurse], organization: alphaTwo });
        const nurseIdsIn = (res) => (res.body.staff.find((u) => String(u._id) === String(a.nurse._id)).assignedPatients || []).map(String);

        const first = await get(`/api/v1/admin/staff?orgId=${a.org._id}&limit=100`, a.admin);
        expect(first).to.have.status(200);
        expect(nurseIdsIn(first)).to.deep.equal([String(patients.alpha._id)]);

        const second = await get(`/api/v1/admin/staff?orgId=${alphaTwo._id}&limit=100`, a.admin);
        expect(second).to.have.status(200);
        expect(nurseIdsIn(second)).to.deep.equal([String(alphaTwoPatient._id)]);
      });

      it('nurses and caretakers still see all of their own patients', async () => {
        const nurse = await profile('/api/v1/nurse/profile', { nurseId: String(a.nurse._id) }, a.nurse);
        expect(nurse).to.have.status(200);
        expect(patientNames(nurse.body)).to.have.members(['Patient Alpha', 'Patient Bravo', 'Patient No Org']);

        const caretaker = await profile('/api/v1/caretaker/profile', { caretakerId: String(a.caretaker._id) }, a.caretaker);
        expect(caretaker).to.have.status(200);
        expect(patientNames(caretaker.body)).to.have.members(['Patient Alpha', 'Patient Bravo', 'Patient No Org']);
      });
    });

    it('a freelance caretaker cannot read anyone else', async () => {
      const res = await profile('/api/v1/nurse/profile', { nurseId: String(a.nurse._id) }, freelancer);
      expect(res).to.have.status(404);
      expectNoSecrets(res);
    });
  });

  describe('organisation membership rules (shared with patient access)', () => {
    it('a pending nurse added to staff by an admin is not treated as a member yet', async () => {
      const pending = await createUser({ fullname: 'Pending Nurse', email: 'pending-nurse@test.local', roleName: 'nurse' });
      const added = await chai.request(app)
        .post('/api/v1/admin/staff')
        .send({ userId: String(pending._id) })
        .set('Authorization', authHeader(a.admin));
      expect(added).to.have.status(200);

      const list = await get('/api/v1/doctors', pending);
      expect(list).to.have.status(403);

      const profile = await chai.request(app)
        .get('/api/v1/nurse/profile')
        .query({ nurseId: String(a.nurse._id) })
        .set('Authorization', authHeader(pending));
      expect(profile).to.have.status(404);
      expectNoSecrets(profile);
    });

    it('the same nurse becomes a member once approved', async () => {
      const nurse = await createUser({ fullname: 'Soon Approved Nurse', email: 'soon-approved@test.local', roleName: 'nurse' });
      await Organization.updateOne({ _id: a.org._id }, { $addToSet: { staff: nurse._id } });
      expect((await get('/api/v1/doctors', nurse)).status).to.equal(403);

      await User.updateOne({ _id: nurse._id }, { approvalStatus: 'approved' });
      const res = await get('/api/v1/doctors', nurse);
      expect(res).to.have.status(200);
      expect(idsOf(res.body.doctors)).to.deep.equal([String(a.doctor._id)]);
    });

    it('a disabled organisation gives no access to its staff', async () => {
      await Organization.updateOne({ _id: a.org._id }, { active: false });

      expect((await get('/api/v1/nurse/all', a.nurse)).status).to.equal(403);
      expect((await get('/api/v1/admin/nurses', a.admin)).status).to.equal(403);
    });

    it('a doctor with no organisation gets no staff list', async () => {
      const loneDoctor = await createUser({ fullname: 'Lone Doctor', email: 'lone-doctor@test.local', roleName: 'doctor' });
      const res = await get('/api/v1/nurse/all', loneDoctor);
      expect(res).to.have.status(403);
      expectNoSecrets(res);
    });

    it('a member of two organisations sees staff from both (pending leads\' decision on multiple memberships)', async () => {
      const shared = await createUser({ fullname: 'Shared Doctor', email: 'shared-doctor@test.local', roleName: 'doctor' });
      await Organization.updateMany({ _id: { $in: [a.org._id, b.org._id] } }, { $addToSet: { staff: shared._id } });

      const res = await get('/api/v1/nurse/all', shared);
      expect(res).to.have.status(200);
      expect(idsOf(res.body.nurses)).to.have.members([String(a.nurse._id), String(b.nurse._id)]);
    });

    it('a freelance caretaker linked through patient creation can use their organisation staff directory', async () => {
      const freelance = await createUser({ fullname: 'Linked Caretaker', email: 'linked-create@test.local', roleName: 'caretaker' });
      expect((await get('/api/v1/nurse/all', freelance)).status).to.equal(403);

      const created = await chai.request(app)
        .post('/api/v1/admin/patients')
        .send({ fullname: 'Linked Patient', gender: 'female', dateOfBirth: '1950-01-01', caretakerId: String(freelance._id) })
        .set('Authorization', authHeader(a.admin));
      expect(created).to.have.status(201);

      const res = await get('/api/v1/nurse/all', freelance);
      expect(res).to.have.status(200);
      expect(idsOf(res.body.nurses)).to.deep.equal([String(a.nurse._id)]);
      expectNoSecrets(res);
    });

    it('a freelance caretaker linked through patient reassignment can use their organisation staff directory', async () => {
      const created = await chai.request(app)
        .post('/api/v1/admin/patients')
        .send({ fullname: 'Reassigned Patient', gender: 'male', dateOfBirth: '1948-03-03', caretakerId: String(a.caretaker._id) })
        .set('Authorization', authHeader(a.admin));
      expect(created).to.have.status(201);

      const freelance = await createUser({ fullname: 'Reassigned Caretaker', email: 'linked-reassign@test.local', roleName: 'caretaker' });
      const reassigned = await chai.request(app)
        .put(`/api/v1/admin/patients/${created.body.patient._id}/assign`)
        .send({ caretakerId: String(freelance._id) })
        .set('Authorization', authHeader(a.admin));
      expect(reassigned).to.have.status(200);

      const res = await get('/api/v1/nurse/all', freelance);
      expect(res).to.have.status(200);
      expect(idsOf(res.body.nurses)).to.deep.equal([String(a.nurse._id)]);
    });

    it('a caretaker with a pending join request still gets 403, even with User.organization set', async () => {
      const joining = await createUser({ fullname: 'Joining Caretaker', email: 'joining@test.local', roleName: 'caretaker', organization: a.org._id });

      expect((await get('/api/v1/nurse/all', joining)).status).to.equal(403);

      // Being assigned a patient does not approve a pending join request either.
      const created = await chai.request(app)
        .post('/api/v1/admin/patients')
        .send({ fullname: 'Joining Patient', gender: 'female', dateOfBirth: '1955-05-05', caretakerId: String(joining._id) })
        .set('Authorization', authHeader(a.admin));
      expect(created).to.have.status(201);

      const res = await get('/api/v1/nurse/all', joining);
      expect(res).to.have.status(403);
      expectNoSecrets(res);
    });
  });
});
