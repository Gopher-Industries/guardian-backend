/**
 * Guardian Email Service — SentEmail.js
 *
 * MongoDB model for the persisted "Sent" inbox. Every email the tool produces
 * (sent, dry-run, blocked or failed) is stored here so it can be browsed in any
 * environment and survives restarts, unlike the in-memory outbox.
 *
 * Author: Graeme Thomas
 * Date:   2026-08-08
 */

const mongoose = require('mongoose');

const AttachmentSchema = new mongoose.Schema(
  {
    filename: String,
    contentType: String
  },
  { _id: false }
);

const SentEmailSchema = new mongoose.Schema(
  {
    // The outbox entry id, so memory and DB records line up.
    ref: { type: String, required: true, unique: true, index: true },
    // Indexed once, below, so retention can make it a TTL index.
    sentAt: { type: Date, default: Date.now },

    template: { type: String, index: true },
    status: { type: String, index: true }, // sent | dry-run | blocked | failed
    provider: String,
    requestedProvider: String,

    to: { type: [String], index: true },
    cc: [String],
    bcc: [String],
    blockedRecipients: [String],

    from: String,
    replyTo: String,
    subject: String,

    html: String,
    text: String,
    htmlLength: Number,
    textLength: Number,

    headers: { type: mongoose.Schema.Types.Mixed },
    attachments: [AttachmentSchema],

    messageId: String,
    durationMs: Number,
    error: String
  },
  { collection: 'sent_emails' }
);

SentEmailSchema.index({ sentAt: -1 });
SentEmailSchema.index({ subject: 'text' });

// One ascending sentAt index (named sentAt_1).
// Set EMAIL_INBOX_RETENTION_DAYS to a positive number to make it a TTL index,
// so MongoDB deletes records older than that many days. 0, unset or an invalid
// value keeps a normal index and keeps records forever.
// An existing database keeps its old index until it is updated by hand:
// see "Retention and the sentAt index" in docs/SENT_INBOX.md.
const retentionDays = Number(process.env.EMAIL_INBOX_RETENTION_DAYS || 0);
if (retentionDays > 0) {
  SentEmailSchema.index({ sentAt: 1 }, { expireAfterSeconds: Math.round(retentionDays * 24 * 60 * 60) });
} else {
  SentEmailSchema.index({ sentAt: 1 });
}

// Guard against OverwriteModelError when the module is required more than once.
const SentEmail = mongoose.models.SentEmail || mongoose.model('SentEmail', SentEmailSchema);

// If the existing sentAt index does not match the setting above, MongoDB
// refuses to change it. Say so clearly instead of failing silently.
SentEmail.on('index', (err) => {
  if (err && /sentAt/.test(err.message)) {
    // eslint-disable-next-line no-console
    console.warn(
      '[sent-inbox] The sentAt index on sent_emails does not match EMAIL_INBOX_RETENTION_DAYS. ' +
        'Update it as described in docs/SENT_INBOX.md ("Retention and the sentAt index"). ' +
        `MongoDB said: ${err.message}`
    );
  }
});

module.exports = SentEmail;
