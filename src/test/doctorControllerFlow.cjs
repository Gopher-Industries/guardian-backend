process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'gmproject';

const chai = require('chai');
const chaiHttp = require('chai-http');
const mongoose = require('mongoose');

const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');
const { seedRoles, createUser, createPatient, createOrganization, authHeader } = require('./helpers/fixtures.cjs');
const User = require('../models/User');

chai.use(chaiHttp);
const { expect } = chai;

function resetDoctorRouteCache() {
  [
    '../controllers/doctorController',
    '../routes/doctor',
    '../routes/patientRoutes',
    './helpers/testApp.cjs',
  ].forEach((modulePath) => {
    try {
      delete require.cache[require.resolve(modulePath)];
    } catch (_error) {
      // Ignore optional cache misses in test runs.
    }
  });
}

function freshApp() {
  resetDoctorRouteCache();
  const createTestApp = require('./helpers/testApp.cjs');
  return createTestApp();
}

function freshDoctorController() {
  resetDoctorRouteCache();
  return require('../controllers/doctorController');
}

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('doctor controller flow', function () {
  this.timeout(15000);

  before(connectTestDb);
  beforeEach(clearTestDb);
  after(disconnectTestDb);

  it('covers doctor listing search and pagination branches', async () => {
    const roles = await seedRoles();
    const admin = await createUser({ fullname: 'Doctor List Admin', email: 'doctor-list-admin@example.com', role: roles.admin });
    const alpha = await createUser({ fullname: 'Alpha Doctor', email: 'alpha-doctor@example.com', role: roles.doctor });
    const beta = await createUser({ fullname: 'Beta Doctor', email: 'beta-doctor@example.com', role: roles.doctor });
    await createOrganization({ name: 'Doctor List Org', admin, members: [alpha, beta] });

    const app = freshApp();
    const searched = await chai
      .request(app)
      .get('/api/v1/doctors?search=Alpha&page=1&limit=1')
      .set('Authorization', authHeader(admin));

    expect(searched).to.have.status(200);
    expect(searched.body.doctors).to.be.an('array').with.length(1);
    expect(searched.body.doctors[0].email).to.equal('alpha-doctor@example.com');
    expect(searched.body.pagination.page).to.equal(1);
  });

  it('covers doctor patient list invalid, missing doctor, forbidden and success branches', async () => {
    const roles = await seedRoles();
    const admin = await createUser({ fullname: 'Doctor Patient Admin', email: 'doctor-patient-admin@example.com', role: roles.admin });
    const caretaker = await createUser({ fullname: 'Doctor Patient Caretaker', email: 'doctor-patient-caretaker@example.com', role: roles.caretaker });
    const doctor = await createUser({ fullname: 'Assigned Patient Doctor', email: 'assigned-patient-doctor@example.com', role: roles.doctor });
    const otherDoctor = await createUser({ fullname: 'Other Patient Doctor', email: 'other-patient-doctor@example.com', role: roles.doctor });

    const app = freshApp();
    const invalid = await chai
      .request(app)
      .get('/api/v1/doctors/not-a-valid-id/patients')
      .set('Authorization', authHeader(admin));
    expect(invalid).to.have.status(400);

    const missing = await chai
      .request(app)
      .get(`/api/v1/doctors/${new mongoose.Types.ObjectId()}/patients`)
      .set('Authorization', authHeader(admin));
    expect(missing).to.have.status(404);

    const forbidden = await chai
      .request(app)
      .get(`/api/v1/doctors/${otherDoctor._id}/patients`)
      .set('Authorization', authHeader(doctor));
    expect(forbidden).to.have.status(403);

    const patient = await createPatient({ fullname: 'Doctor Visible Patient', caretaker, assignedDoctor: doctor });
    await patient.constructor.updateOne({ _id: patient._id }, { $set: { doctor: doctor._id, assignedDoctor: doctor._id } });
    await User.updateOne({ _id: doctor._id }, { $addToSet: { assignedPatients: patient._id } });

    const success = await chai
      .request(app)
      .get(`/api/v1/doctors/${doctor._id}/patients?page=1&limit=5`)
      .set('Authorization', authHeader(admin));
    expect(success).to.have.status(200);
    expect(success.body.doctor.fullname).to.equal('Assigned Patient Doctor');
    expect(success.body.pagination.page).to.equal(1);
  });

  // This checks that the doctor can access their own organisation's patient despite pending approval,
  // patients belonging to another organisation are excluded, and independent patients are excluded
  it('limits doctor patient lists to active organisation memberships', async () => {
    const roles = await seedRoles();

    const orgA = await createOrganization({ name: 'Doctor List Org A' });
    const orgB = await createOrganization({ name: 'Doctor List Org B' });

    const doctor = await createUser({
      fullname: 'Pending Org Doctor',
      email: 'pending-org-doctor@example.com',
      role: roles.doctor,
      organization: orgA._id,
      approvalStatus: 'pending',
    });

    await orgA.constructor.updateOne(
      { _id: orgA._id },
      { $addToSet: { staff: doctor._id } }
    );

    const patientA = await createPatient({
      fullname: 'Org A Patient',
      caretaker: await createUser({
        fullname: 'Org A Caretaker',
        email: 'org-a-caretaker@example.com',
        role: roles.caretaker,
      }),
      assignedDoctor: doctor,
      organization: orgA._id,
    });

    await createPatient({
      fullname: 'Org B Patient',
      caretaker: await createUser({
        fullname: 'Org B Caretaker',
        email: 'org-b-caretaker@example.com',
        role: roles.caretaker,
      }),
      assignedDoctor: doctor,
      organization: orgB._id,
    });

    await createPatient({
      fullname: 'Independent Patient',
      caretaker: await createUser({
        fullname: 'Independent Caretaker',
        email: 'independent-caretaker@example.com',
        role: roles.caretaker,
      }),
      assignedDoctor: doctor,
    });

    const app = freshApp();
    const response = await chai
      .request(app)
      .get(`/api/v1/doctors/${doctor._id}/patients?page=1&limit=10`)
      .set('Authorization', authHeader(doctor));

    expect(response).to.have.status(200);
    expect(response.body.patients).to.have.length(1);
    expect(response.body.patients[0]._id).to.equal(patientA._id.toString());
    expect(response.body.pagination.total).to.equal(1);
  });

  it('limits a caretaker to patients they are responsible for in the doctor patient list', async () => {
    const roles = await seedRoles();

    const orgA = await createOrganization({ name: 'Caretaker Doctor List Org' });

    const caretaker = await createUser({
      fullname: 'Authorised Caretaker',
      email: 'authorised-caretaker@example.com',
      role: roles.caretaker,
      organization: orgA._id,
      approvalStatus: 'approved',
    });

    const doctor = await createUser({
      fullname: 'Shared Organisation Doctor',
      email: 'shared-organisation-doctor@example.com',
      role: roles.doctor,
      organization: orgA._id,
    });

    await orgA.constructor.updateOne(
      { _id: orgA._id },
      { $addToSet: { staff: { $each: [caretaker._id, doctor._id] } } }
    );

    const authorisedPatient = await createPatient({
      fullname: 'Caretaker Authorised Patient',
      caretaker,
      assignedDoctor: doctor,
      organization: orgA._id,
    });

    await createPatient({
      fullname: 'Other Caretaker Patient',
      caretaker: await createUser({
        fullname: 'Different Caretaker',
        email: 'different-caretaker@example.com',
        role: roles.caretaker,
        organization: orgA._id,
        approvalStatus: 'approved',
      }),
      assignedDoctor: doctor,
      organization: orgA._id,
    });

    const app = freshApp();
    const response = await chai
      .request(app)
      .get(`/api/v1/doctors/${doctor._id}/patients?page=1&limit=10`)
      .set('Authorization', authHeader(caretaker));

    expect(response).to.have.status(200);
    expect(response.body.patients).to.have.length(1);
    expect(response.body.patients[0]._id).to.equal(authorisedPatient._id.toString());
    expect(response.body.pagination.total).to.equal(1);
  });

  it('denies cross-organisation doctor assignment and unassignment without changing records', async () => {
    const roles = await seedRoles();

    const orgA = await createOrganization({ name: 'Assignment Org A' });
    const orgB = await createOrganization({ name: 'Assignment Org B' });

    const caretakerA = await createUser({
      fullname: 'Assignment Org A Caretaker',
      email: 'assignment-org-a-caretaker@example.com',
      role: roles.caretaker,
      organization: orgA._id,
      approvalStatus: 'approved',
    });

    const caretakerB = await createUser({
      fullname: 'Assignment Org B Caretaker',
      email: 'assignment-org-b-caretaker@example.com',
      role: roles.caretaker,
      organization: orgB._id,
      approvalStatus: 'approved',
    });

    const doctorA = await createUser({
      fullname: 'Assignment Org A Doctor',
      email: 'assignment-org-a-doctor@example.com',
      role: roles.doctor,
      organization: orgA._id,
    });

    await orgA.constructor.updateOne(
      { _id: orgA._id },
      { $addToSet: { staff: { $each: [caretakerA._id, doctorA._id] } } }
    );

    await orgB.constructor.updateOne(
      { _id: orgB._id },
      { $addToSet: { staff: caretakerB._id } }
    );

    const patient = await createPatient({
      fullname: 'Protected Assignment Patient',
      caretaker: caretakerA,
      assignedDoctor: doctorA,
      organization: orgA._id,
    });

    const app = freshApp();

    // Cross-organisation assignment must be denied.
    const assignment = await chai
      .request(app)
      .post(`/api/v1/patients/${patient._id}/assign-doctor`)
      .set('Authorization', authHeader(caretakerB))
      .send({ doctorId: doctorA._id });

    expect(assignment).to.have.status(403);

    // Cross-organisation unassignment must also be denied.
    const unassignment = await chai
      .request(app)
      .post(`/api/v1/patients/${patient._id}/assign-doctor`)
      .set('Authorization', authHeader(caretakerB))
      .send({ doctorId: null });

    expect(unassignment).to.have.status(403);

    // Confirm neither request changed the patient or either doctor's assignments.
    const unchangedPatient = await patient.constructor.findById(patient._id).lean();
    const unchangedDoctor = await User.findById(doctorA._id).lean();
    const otherDoctor = await createUser({
      fullname: 'Unchanged Other Doctor',
      email: 'unchanged-other-doctor@example.com',
      role: roles.doctor,
    });

    const unchangedOtherDoctor = await User.findById(otherDoctor._id).lean();

    expect(String(unchangedPatient.assignedDoctor)).to.equal(String(doctorA._id));
    expect(unchangedDoctor.assignedPatients.map(String)).to.include(String(patient._id));
    expect(unchangedOtherDoctor.assignedPatients.map(String)).not.to.include(String(patient._id));
  });

  it('enforces organisation admin and independent caretaker permissions for doctor assignments', async () => {
    const roles = await seedRoles();

    const adminA = await createUser({
      fullname: 'Assignment Admin A',
      email: 'assignment-admin-a@example.com',
      role: roles.admin,
      approvalStatus: 'approved',
    });

    const adminB = await createUser({
      fullname: 'Assignment Admin B',
      email: 'assignment-admin-b@example.com',
      role: roles.admin,
      approvalStatus: 'approved',
    });

    const orgA = await createOrganization({
      name: 'Assignment Permission Org A',
      admin: adminA,
    });

    const orgB = await createOrganization({
      name: 'Assignment Permission Org B',
      admin: adminB,
    });

    const caretakerA = await createUser({
      fullname: 'Assignment Caretaker A',
      email: 'assignment-caretaker-a@example.com',
      role: roles.caretaker,
      organization: orgA._id,
      approvalStatus: 'approved',
    });

    const otherCaretaker = await createUser({
      fullname: 'Assignment Other Caretaker',
      email: 'assignment-other-caretaker@example.com',
      role: roles.caretaker,
      approvalStatus: 'approved',
    });

    const orgDoctorA = await createUser({
      fullname: 'Assignment Org Doctor A',
      email: 'assignment-org-doctor-a@example.com',
      role: roles.doctor,
      organization: orgA._id,
    });

    const orgDoctorB = await createUser({
      fullname: 'Assignment Org Doctor B',
      email: 'assignment-org-doctor-b@example.com',
      role: roles.doctor,
      organization: orgB._id,
    });

    const independentDoctor = await createUser({
      fullname: 'Assignment Independent Doctor',
      email: 'assignment-independent-doctor@example.com',
      role: roles.doctor,
    });

    await orgA.constructor.updateOne(
      { _id: orgA._id },
      { $addToSet: { staff: { $each: [caretakerA._id, orgDoctorA._id] } } }
    );

    await orgB.constructor.updateOne(
      { _id: orgB._id },
      { $addToSet: { staff: orgDoctorB._id } }
    );

    const orgPatientA = await createPatient({
      fullname: 'Assignment Org A Patient',
      caretaker: caretakerA,
      assignedDoctor: orgDoctorA,
      organization: orgA._id,
    });

    const orgPatientB = await createPatient({
      fullname: 'Assignment Org B Patient',
      caretaker: otherCaretaker,
      assignedDoctor: orgDoctorB,
      organization: orgB._id,
    });

    const independentPatient = await createPatient({
      fullname: 'Assignment Independent Patient',
      caretaker: caretakerA,
      assignedDoctor: independentDoctor,
    });

    const otherIndependentPatient = await createPatient({
      fullname: 'Other Independent Patient',
      caretaker: otherCaretaker,
      assignedDoctor: independentDoctor,
    });

    const Role = require('../models/Role');
    const doctorRole = await Role.findOne({ name: 'doctor' }).lean();
    const storedDoctor = await User.findById(orgDoctorA._id).lean();

    const app = freshApp();

    // Admin A can assign and unassign doctors for patients in Org A.
    let response = await chai
      .request(app)
      .post(`/api/v1/patients/${orgPatientA._id}/assign-doctor`)
      .set('Authorization', authHeader(adminA))
      .send({ doctorId: orgDoctorA._id });

    expect(response).to.have.status(200);

    response = await chai
      .request(app)
      .post(`/api/v1/patients/${orgPatientA._id}/assign-doctor`)
      .set('Authorization', authHeader(adminA))
      .send({ doctorId: null });

    expect(response).to.have.status(200);

    // Admin A cannot assign or unassign doctors for Org B patients.
    for (const doctorId of [orgDoctorB._id, null]) {
      response = await chai
        .request(app)
        .post(`/api/v1/patients/${orgPatientB._id}/assign-doctor`)
        .set('Authorization', authHeader(adminA))
        .send({ doctorId });

      expect(response).to.have.status(403);
    }

    // Admin B cannot manage Org A patients either.
    response = await chai
      .request(app)
      .post(`/api/v1/patients/${orgPatientA._id}/assign-doctor`)
      .set('Authorization', authHeader(adminB))
      .send({ doctorId: null });

    expect(response).to.have.status(403);

    // Caretaker A can assign and unassign for their independent patient.
    response = await chai
      .request(app)
      .post(`/api/v1/patients/${independentPatient._id}/assign-doctor`)
      .set('Authorization', authHeader(caretakerA))
      .send({ doctorId: independentDoctor._id });

    expect(response).to.have.status(200);

    response = await chai
      .request(app)
      .post(`/api/v1/patients/${independentPatient._id}/assign-doctor`)
      .set('Authorization', authHeader(caretakerA))
      .send({ doctorId: null });

    expect(response).to.have.status(200);

    // Caretaker A cannot manage another caretaker's independent patient.
    for (const doctorId of [independentDoctor._id, null]) {
      response = await chai
        .request(app)
        .post(`/api/v1/patients/${otherIndependentPatient._id}/assign-doctor`)
        .set('Authorization', authHeader(caretakerA))
        .send({ doctorId });

      expect(response).to.have.status(403);
    }

    // Caretaker A cannot manage an organisation-owned patient,
    // even though they are that patient's caretaker.
    for (const doctorId of [orgDoctorA._id, null]) {
      response = await chai
        .request(app)
        .post(`/api/v1/patients/${orgPatientA._id}/assign-doctor`)
        .set('Authorization', authHeader(caretakerA))
        .send({ doctorId });

      expect(response).to.have.status(403);
    }

    // Verify denied requests did not alter the affected patient or doctor records.
    const unchangedOrgPatientA = await orgPatientA.constructor.findById(orgPatientA._id).lean();
    const unchangedOrgPatientB = await orgPatientB.constructor.findById(orgPatientB._id).lean();
    const unchangedIndependentPatient = await independentPatient.constructor.findById(independentPatient._id).lean();
    const unchangedOtherIndependentPatient = await otherIndependentPatient.constructor.findById(otherIndependentPatient._id).lean();

    expect(unchangedOrgPatientA.assignedDoctor).to.equal(null);
    expect(String(unchangedOrgPatientB.assignedDoctor)).to.equal(String(orgDoctorB._id));
    expect(unchangedIndependentPatient.assignedDoctor).to.equal(null);
    expect(String(unchangedOtherIndependentPatient.assignedDoctor)).to.equal(String(independentDoctor._id));

    const unchangedOrgDoctorA = await User.findById(orgDoctorA._id).lean();
    const unchangedOrgDoctorB = await User.findById(orgDoctorB._id).lean();
    const unchangedIndependentDoctor = await User.findById(independentDoctor._id).lean();

    expect(unchangedOrgDoctorA.assignedPatients.map(String)).not.to.include(String(orgPatientA._id));
    expect(unchangedOrgDoctorB.assignedPatients.map(String)).to.include(String(orgPatientB._id));
    expect(unchangedIndependentDoctor.assignedPatients.map(String)).to.include(String(otherIndependentPatient._id));
    expect(unchangedIndependentDoctor.assignedPatients.map(String)).not.to.include(String(independentPatient._id));
  });

  it('covers direct assign doctor validation, missing doctor, assign and unassign branches', async () => {
    const roles = await seedRoles();
    const caretaker = await createUser({ fullname: 'Assign Doctor Caretaker', email: 'assign-doctor-caretaker@example.com', role: roles.caretaker });
    const doctor = await createUser({ fullname: 'Assignable Doctor', email: 'assignable-doctor@example.com', role: roles.doctor });
    const nurse = await createUser({ fullname: 'Not Assignable Nurse', email: 'not-assignable-nurse@example.com', role: roles.nurse });
    const patient = await createPatient({ fullname: 'Doctor Assign Patient', caretaker });
    // Create organisation A patient and doctors belonging to organisations A and B
    const orgA = await createOrganization({ name: 'Doctor Org A' });
    const orgB = await createOrganization({ name: 'Doctor Org B' });

    const orgDoctorA = await createUser({
      fullname: 'Org A Doctor',
      email: 'org-a-doctor@example.com',
      role: roles.doctor,
      organization: orgA._id,
    });

    const orgDoctorB = await createUser({
      fullname: 'Org B Doctor',
      email: 'org-b-doctor@example.com',
      role: roles.doctor,
      organization: orgB._id,
    });

    await orgA.constructor.updateOne(
      { _id: orgA._id },
      { $addToSet: { staff: orgDoctorA._id } }
    );

    await orgB.constructor.updateOne(
      { _id: orgB._id },
      { $addToSet: { staff: orgDoctorB._id } }
    );

    const orgPatient = await createPatient({
      fullname: 'Org A Patient',
      caretaker,
      organization: orgA._id,
    });

    const doctorController = freshDoctorController();

    let res = mockRes();
    await doctorController.assignDoctorToPatient({ params: { patientId: new mongoose.Types.ObjectId() }, body: { doctorId: doctor._id } }, res);
    expect(res.statusCode).to.equal(404);

    res = mockRes();
    await doctorController.assignDoctorToPatient({ params: { patientId: patient._id }, body: { doctorId: 'bad-id' } }, res);
    expect(res.statusCode).to.equal(400);

    res = mockRes();
    await doctorController.assignDoctorToPatient({ params: { patientId: patient._id }, body: { doctorId: nurse._id } }, res);
    expect(res.statusCode).to.equal(404);

    res = mockRes();
    await doctorController.assignDoctorToPatient({ params: { patientId: patient._id }, body: { doctorId: doctor._id } }, res);
    expect(res.statusCode).to.equal(200);
    expect(res.body.message).to.equal('Doctor assigned');

    res = mockRes();
    await doctorController.assignDoctorToPatient({ params: { patientId: patient._id }, body: { doctorId: null } }, res);
    expect(res.statusCode).to.equal(200);
    expect(res.body.message).to.equal('Doctor unassigned');

    // Doctor from the same organisation can be assigned.
    res = mockRes();
    await doctorController.assignDoctorToPatient(
      { params: { patientId: orgPatient._id }, body: { doctorId: orgDoctorA._id } },
      res
    );
    expect(res.statusCode).to.equal(200);

    // Doctor from another organisation must be rejected.
    res = mockRes();
    await doctorController.assignDoctorToPatient(
      { params: { patientId: orgPatient._id }, body: { doctorId: orgDoctorB._id } },
      res
    );
    expect(res.statusCode).to.equal(400);

    // Patient assignment must remain unchanged after rejection.
    const unchangedPatient = await patient.constructor.findById(orgPatient._id);
    expect(unchangedPatient.assignedDoctor.toString()).to.equal(orgDoctorA._id.toString());
  });
});
