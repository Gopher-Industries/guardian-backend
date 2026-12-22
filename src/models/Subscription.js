const mongoose = require('mongoose');

const SubscriptionSchema = new mongoose.Schema({
  organization: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true
  },
  planName: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100
  },
  billingCycle: {
    type: String,
    required: true,
    enum: ['monthly', 'yearly']
  },
  amountCents: {
    type: Number,
    required: true,
    // Reject coercion of strings and booleans to monetary amounts.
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
  currency: {
    type: String,
    trim: true,
    uppercase: true,
    default: 'AUD'
  },
  status: {
    type: String,
    enum: ['active', 'pending', 'cancelled', 'expired'],
    default: 'pending'
  },
  startDate: {
    type: Date,
    required: true
  },
  endDate: {
    type: Date,
    required: true,
    validate: {
      validator(value) {
        return value > this.startDate;
      },
      message: 'endDate must be strictly after startDate'
    }
  },
  autoRenew: {
    type: Boolean,
    default: false
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

SubscriptionSchema.index({ organization: 1, status: 1 });

module.exports = mongoose.model('Subscription', SubscriptionSchema);
