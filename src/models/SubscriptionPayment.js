const mongoose = require('mongoose');

const SubscriptionPaymentSchema = new mongoose.Schema({
  invoice: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SubscriptionInvoice',
    required: true
  },
  organization: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true
  },
  amountCents: {
    type: Number,
    required: true,
    set(value) {
      return value == null || typeof value === 'number' ? value : NaN;
    },
    validate: {
      validator(value) {
        return Number.isSafeInteger(value) && value > 0;
      },
      message: 'amountCents must be a positive safe integer'
    }
  },
  currency: { type: String, required: true, trim: true, uppercase: true, default: 'AUD' },
  paymentDate: { type: Date, required: true },
  paymentMethod: { type: String, required: true, trim: true },
  transactionReference: { type: String, required: true, trim: true },
  status: {
    type: String,
    enum: ['pending', 'completed', 'failed', 'refunded'],
    required: true,
    default: 'pending'
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

SubscriptionPaymentSchema.index({ organization: 1, transactionReference: 1 }, { unique: true });
SubscriptionPaymentSchema.index({ organization: 1, paymentDate: -1 });
SubscriptionPaymentSchema.index({ organization: 1, invoice: 1, paymentDate: -1 });

module.exports = mongoose.model('SubscriptionPayment', SubscriptionPaymentSchema);
