const mongoose = require('mongoose');
const Billing = require('../models/billing');
const Payment = require('../models/payment');
const Admin = require('../models/Admin');
const Patient = require('../models/Patient');

exports.recordPayment = async (req, res) => {
  try {

    // Temporary local testing restriction.
    // TODO: Implement organisation-level authorisation.
    //if (process.env.NODE_ENV !== 'development') {return res.status(403).json({message: 'Access denied'});}

    const { billingId, amount } = req.body || {};
    const userId = req.user?._id;
    if (!mongoose.isObjectIdOrHexString(userId)) {return res.status(401).json({message: 'Invalid authenticated user ID'});}
    if (!mongoose.isObjectIdOrHexString(billingId)) {return res.status(400).json({message: 'Invalid billing ID'});}


    //ToDo: make sure that admin model stores organisation, then test below code for functionality. If it works, uncomment the code below and remove the temporary local testing restriction above.
    //const AdminOrg = await Admin.findOne({ user: userId }).select('organisation').lean();
    //const PatientOrg = await Patient.findOne({ _id: req.body.patientId }).select('organisation').lean();
    //if (!AdminOrg || !PatientOrg || AdminOrg.organisation.toString() !== PatientOrg.organisation.toString()) {
    //  return res.status(403).json({ message: 'User is not authorised with organisation to record payment for this patient' });
    //}


    if (
      typeof amount !== 'number' ||
      !Number.isFinite(amount) ||
      amount < 0.01 ||
      !Number.isSafeInteger(Math.round(amount * 100)) ||
      Math.abs(amount - Math.round(amount * 100) / 100) >= 1e-9
    ) {return res.status(400).json({message: 'Payment amount must be a positive number with at most two decimal places'});}

    const billing = await Billing.findById(billingId);
    if (!billing) {return res.status(404).json({message: 'Billing record not found'});}

    // Prevent payment of an already paid invoice
    if (billing.payment_status === 'paid') {return res.status(409).json({message: 'This invoice has already been paid'});}

    // Validate invoice total
    if (
      !Number.isFinite(billing.total) ||
      billing.total < 0.01 ||
      !Number.isSafeInteger(Math.round(billing.total * 100))
    ) {return res.status(400).json({message: 'Invalid invoice total'});}

    // Convert monetary values to cents for comparison
    const paymentCents = Math.round(amount * 100);
    const totalCents = Math.round(billing.total * 100);

    // Only allow full payments
    if (paymentCents !== totalCents) {return res.status(400).json({message: 'Payment amount must equal the full invoice total'});}

    // Create payment record
    const payment = await Payment.create({
      billing: billing._id,
      patient: billing.patient,
      amount: paymentCents / 100,
      recorded_by: userId
    });

    // Update billing payment status
    billing.payment_status = 'paid';
    billing.payment_pending = false;
    billing.updated_at = new Date();

    await billing.save();

    // Return success response
    return res.status(201).json({
      message: 'Payment recorded successfully',
      payment: {
        _id: payment._id,
        billing: payment.billing,
        patient: payment.patient,
        amount: payment.amount,
        recorded_at: payment.recorded_at,
        recorded_by: payment.recorded_by,
        // organisation: AdminOrg.organisation
      },
      billing: {
        _id: billing._id,
        patient: billing.patient,
        total: billing.total,
        payment_status: billing.payment_status,
        payment_pending: billing.payment_pending,
        updated_at: billing.updated_at
      }
    });

  } catch (error) {
    // Handle duplicate payment records
    if (error.code === 11000 && error.keyPattern?.billing) {
      return res.status(409).json({
        message: 'A payment has already been recorded for this invoice'
      });
    }

    console.error('Error recording payment:', error);

    return res.status(500).json({message: 'Internal server error'});
  }
};


// Retrieve all payments
exports.getAllPayments = async (req, res) => {
  try {
    // Temporary local testing restriction.
    // TODO: Filter payments by authorised organisation.
    if (process.env.NODE_ENV !== 'development') {return res.status(403).json({ message: 'Access denied'});}

    const payments = await Payment.find().select('-__v').sort({ recorded_at: -1 });

    return res.status(200).json(payments);

  } catch (error) {
        console.error('Error retrieving payments:', error);
        return res.status(500).json({message: 'Internal server error'});
    }
};
