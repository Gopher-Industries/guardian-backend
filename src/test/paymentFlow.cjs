process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'gmproject';

const chai = require('chai');
const chaiHttp = require('chai-http');

const createTestApp = require('./helpers/testApp.cjs');
const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');
const { seedRoles, createUser, createPatient, createOrganization, authHeader } = require('./helpers/fixtures.cjs');

chai.use(chaiHttp);
const { expect } = chai;
const app = createTestApp();

describe('Payment processing functions', function () {
  this.timeout(15000);

  before(connectTestDb);
  beforeEach(clearTestDb);
  after(disconnectTestDb);

  it('returns payment confirmation and ids for a valid payment in the authenticated user scope', async () => {
    const roles = await seedRoles();
    // Create an admin user 
    const patientOrgAdmin = await createUser({
      fullname: 'Org Admin',
      email: 'org-admin@example.com',
      role: roles.admin,
      approvalStatus: 'approved',
    });
    
    // Create an organisation for the patient under that admin user
    const patientOrganization = await createOrganization({
      name: 'Organisation 1',
      admin: patientOrgAdmin,
    });

    // Pass the organisation ID to the organisation field of the admin user
    patientOrgAdmin.organization = patientOrganization._id;
    await patientOrgAdmin.save();
    
    //Create a caretaker user for that organisation
    const patientOrgCaretaker = await createUser({
      fullname: 'Org Caretaker',
      email: 'org-caretaker@example.com',
      role: roles.caretaker,
      approvalStatus: 'approved',
      organization: patientOrganization._id,
    });

    // Create a patient for that organisation
    const createdPatient = await createPatient({
      fullname: 'Org Patient',
      gender: 'F',
      dateOfBirth: '1950-03-10',
      caretaker: patientOrgCaretaker._id,
      organization: patientOrganization._id,
    });

    //Create a second organisation
    const otherOrganization = await createOrganization({
      name: 'Organisation 2',
    }); 

    //Create a caretaker user for the second organisation
    const otherOrgCaretaker = await createUser({
      fullname: 'Other OrgCaretaker',
      email: 'other-org-caretaker@example.com',
      role: roles.caretaker,
      approvalStatus: 'approved',
      organization: otherOrganization._id,
    });

    //Create a patient for the second organisation
    const otherPatient = await createPatient({
      fullname: 'Other Patient',
      gender: 'M',
      dateOfBirth: '1980-05-15',
      caretaker: otherOrgCaretaker._id,
      organization: otherOrganization._id,
    });

    //Create billing record for the patient in the first organisation
    const billing = await chai
      .request(app)
      .post('/api/v1/billing')
      .set('Authorization', authHeader(patientOrgAdmin))
      .send({
        patientId: createdPatient._id,
        service_rendered: 'Test service',
        description: 'Test billing record',
        payee_name: 'Test Payee 1',
        payer_name: 'Test Payer 1',
        amount_owed: 100,
        payment_status: 'sent',
      });

    expect(billing).to.have.status(201);

    //Create payment for the billing record under the first organisation
    const payment = await chai
      .request(app)
      .post('/api/v1/payment')
      .set('Authorization', authHeader(patientOrgAdmin))
      .send({
        billingId: billing.body._id,
        amount: 100,
      });

    expect(payment).to.have.status(201);

    //Create a billing record for the patient in the second organisation
    const otherBilling = await chai
      .request(app)
      .post('/api/v1/billing')
      .set('Authorization', authHeader(patientOrgAdmin))
      .send({
        patientId: otherPatient._id,
        service_rendered: 'Test service',
        description: 'Test billing record',
        payee_name: 'Test Payee 2',
        payer_name: 'Test Payer 2',
        amount_owed: 100,
        payment_status: 'sent',
      });

    expect(otherBilling).to.have.status(201);

    //Create payment for the billing record under the second organisation
    const otherPayment = await chai
      .request(app)
      .post('/api/v1/payment')
      .set('Authorization', authHeader(patientOrgAdmin))
      .send({
        billingId: otherBilling.body._id,
        amount: 100,
      });

    expect(otherPayment).to.have.status(404);
  });
});
