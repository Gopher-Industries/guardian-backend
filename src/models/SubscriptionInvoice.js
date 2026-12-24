const mongoose = require('mongoose');

const SubscriptionInvoiceSchema = new mongoose.Schema({
  subscription: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Subscription',
    required: true
  },
  organization: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true
  },
  invoiceNumber: { type: String, required: true, trim: true },
  description: { type: String, trim: true, default: '' },
  amountCents: {
    type: Number,
    required: true,
    set(value) {
      return value == null || typeof value === 'number' ? value : NaN;
    },
    validate: {
      validator(value) {
        return Number.isSafeInteger(value) && value >= 0;
      },
      message: 'amountCents must be a non-negative safe integer'
    }
  },
  currency: { type: String, required: true, trim: true, uppercase: true, default: 'AUD' },
  issueDate: { type: Date, required: true },
  dueDate: {
    type: Date,
    required: true,
    validate: {
      validator(value) {
        return value >= this.issueDate;
      },
      message: 'dueDate must be on or after issueDate'
    }
  },
  status: {
    type: String,
    enum: ['draft', 'pending', 'paid', 'overdue', 'cancelled'],
    required: true,
    default: 'draft'
  },
  paidDate: {
    type: Date,
    required() {
      return this.status === 'paid';
    },
    validate: {
      validator(value) {
        return value == null || (this.status === 'paid' && value >= this.issueDate);
      },
      message: 'paidDate is only allowed for paid invoices and must be on or after issueDate'
    }
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

SubscriptionInvoiceSchema.index({ organization: 1, invoiceNumber: 1 }, { unique: true });
SubscriptionInvoiceSchema.index({ organization: 1, issueDate: -1 });
SubscriptionInvoiceSchema.index({ organization: 1, status: 1, dueDate: 1 });

module.exports = mongoose.model('SubscriptionInvoice', SubscriptionInvoiceSchema);
