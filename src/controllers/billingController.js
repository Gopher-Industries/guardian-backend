const Billing = require('../models/billing');
const Location = require('../models/Location');
const MedicalRecord = require('../models/MedicalRecord');
const Patient = require('../models/Patient');
const User = require('../models/User');
const { findAdminOrg } = require('../services/orgService');

const writableFields = [
  'service_rendered', 'description', 'payee_name', 'payer_name',
  'workcover_membership_no', 'workcover_reimbursement_rate', 'amount_owed',
  'payment_status', 'medicare_rebate', 'invoice_date', 'invoice_no', 'service_date',
  'bill_to', 'billing_schedule', 'medicare_item_no', 'amount', 'gst',
  'notes_from_provider', 'notes', 'not_normal_aftercare', 'restriction_codes',
  'payment_pending'
];

const isId = value => typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
const notFound = res => res.status(404).json({ message: 'Billing record not found' });

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

function handle(action) {
  return async (req, res) => {
    try {
      return await action(req, res);
    } catch (error) {
      if (error.status) return res.status(error.status).json({ message: error.message });
      if (error.name === 'ValidationError' || error.name === 'CastError') {
        return res.status(400).json({ message: 'Invalid billing data' });
      }
      return res.status(500).json({ message: 'Billing request failed' });
    }
  };
}

exports.requireBillingOrganization = async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const { orgId } = req.query;
  if (orgId !== undefined && !isId(orgId)) {
    return res.status(400).json({ message: 'Invalid organisation identifier' });
  }
  try {
    const user = await User.findById(req.user._id).select('approvalStatus').lean();
    if (user?.approvalStatus !== 'approved') {
      return res.status(403).json({ message: 'Billing access denied' });
    }
    const org = await findAdminOrg(req.user._id, orgId);
    if (org.active === false) {
      return res.status(403).json({ message: 'Billing access denied' });
    }
    req.billingOrg = org;
    return next();
  } catch (error) {
    if (error.status === 404) return res.status(403).json({ message: 'Billing access denied' });
    return res.status(500).json({ message: 'Could not verify billing access' });
  }
};

function ownedPatientFilter(req) {
  return { organization: req.billingOrg._id };
}

async function scopedRecord(req) {
  if (!isId(req.params.id)) throw fail(400, 'Invalid billing identifier');
  const patientIds = await Patient.distinct('_id', ownedPatientFilter(req));
  return { _id: req.params.id, patient: { $in: patientIds } };
}

async function billingFields(req, existing) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw fail(400, 'Invalid billing data');
  }

  const updates = Object.fromEntries(writableFields
    .filter(field => Object.hasOwn(body, field))
    .map(field => [field, body[field]]));

  for (const [alias, field] of [
    ['patientId', 'patient'], ['locationId', 'location'],
    ['providerId', 'provider'], ['medicalRecordId', 'medical_record']
  ]) {
    for (const key of [alias, field]) {
      if (Object.hasOwn(body, key) && !isId(body[key])) {
        throw fail(400, 'Invalid billing reference');
      }
    }
    if (Object.hasOwn(body, alias) && Object.hasOwn(body, field) &&
        body[alias].toLowerCase() !== body[field].toLowerCase()) {
      throw fail(400, 'Conflicting billing references');
    }
    const value = body[alias] ?? body[field];
    if (value !== undefined) updates[field] = value;
  }

  const patient = updates.patient ?? existing?.patient;
  if (!patient || !await Patient.exists({ _id: patient, ...ownedPatientFilter(req) })) {
    throw fail(404, 'Billing patient not found');
  }

  const org = req.billingOrg;
  if (updates.provider) {
    const providerInOrg = Array.from(org.staff || []).some(id => String(id) === updates.provider.toLowerCase()) ||
      String(org.createdBy) === updates.provider.toLowerCase();
    const provider = await User.exists({
      _id: updates.provider,
      approvalStatus: { $nin: ['deactivated', 'rejected'] },
      ...(providerInOrg ? {} : { organization: org._id })
    });
    if (!provider) throw fail(404, 'Billing provider not found');
  }

  // Locations are shared in the current model and have no organisation field.
  if (updates.location && !await Location.exists({ _id: updates.location })) {
    throw fail(404, 'Billing location not found');
  }

  const medicalRecord = updates.medical_record ?? existing?.medical_record;
  if (medicalRecord && (updates.medical_record || updates.patient)) {
    const record = await MedicalRecord.findOne({
      _id: medicalRecord,
      patient,
      organization: org._id
    }).select('totalConsultationTime').lean();
    if (!record) throw fail(404, 'Billing medical record not found');
    updates.visit_duration = record.totalConsultationTime;
  }

  return updates;
}

exports.createBilling = handle(async (req, res) => {
  const fields = await billingFields(req);
  const billing = await Billing.create({ ...fields, payment_status: fields.payment_status ?? 'sent' });
  res.status(201).json(billing);
});

exports.getBillingById = handle(async (req, res) => {
  const billing = await Billing.findOne(await scopedRecord(req));
  if (!billing) return notFound(res);
  res.status(200).json(billing);
});

exports.getAllBillings = handle(async (req, res) => {
  const { view } = req.query;
  if (view !== undefined && view !== 'summary') throw fail(400, 'Invalid billing view');
  const patients = await Patient.find(ownedPatientFilter(req)).select(view ? 'fullname' : '_id').lean();
  const query = Billing.find({ patient: { $in: patients.map(patient => patient._id) } });

  if (!view) return res.status(200).json(await query);

  const names = new Map(patients.map(patient => [String(patient._id), patient.fullname]));
  const records = await query.select('patient service_rendered service_date invoice_no invoice_date total amount_owed gst payment_status')
    .sort({ invoice_date: -1, _id: -1 }).lean();
  const rows = records.map(record => ({
    id: String(record._id),
    patientId: String(record.patient),
    patientName: names.get(String(record.patient)),
    service: record.service_rendered,
    serviceDate: record.service_date ?? null,
    invoiceNumber: record.invoice_no ?? null,
    invoiceDate: record.invoice_date ?? null,
    total: record.total ?? ((record.amount_owed || 0) + (record.gst || 0)),
    status: record.payment_status
  }));
  return res.status(200).json(rows);
});

exports.updateBilling = handle(async (req, res) => {
  const filter = await scopedRecord(req);
  const existing = await Billing.findOne(filter).select('patient medical_record').lean();
  if (!existing) return notFound(res);

  const updates = await billingFields(req, existing);
  const billing = await Billing.findOneAndUpdate(
    { _id: filter._id, patient: existing.patient, medical_record: existing.medical_record ?? null },
    { ...updates, updated_at: Date.now() },
    { new: true, runValidators: true }
  );
  if (!billing) return notFound(res);
  res.status(200).json(billing);
});

exports.deleteBilling = handle(async (req, res) => {
  const billing = await Billing.findOneAndDelete(await scopedRecord(req));
  if (!billing) return notFound(res);
  res.status(200).json({ message: 'Billing record deleted successfully' });
});
