const express = require('express');
const { authenticate, requireBillingAdmin, listOrganizations, authorize } = require('../middleware/authorizeSubscription');
const controller = require('../controllers/subscriptionController');

const router = express.Router();

/**
 * @openapi
 * tags:
 *   - {name: "Subscriptions", description: "Read-only organisation subscription billing"}
 * components:
 *   parameters:
 *     SubscriptionOrg: {"in":"query","name":"orgId","schema":{"type":"string","pattern":"^[a-fA-F0-9]{24}$"},"description":"Active organisation ID. Required when the approved administrator belongs to multiple active organisations."}
 *     SubscriptionPage: {"in":"query","name":"page","schema":{"type":"integer","minimum":1,"maximum":1000,"default":1},"description":"One-based page."}
 *     SubscriptionLimit: {"in":"query","name":"limit","schema":{"type":"integer","minimum":1,"maximum":100,"default":20},"description":"Maximum records per page."}
 *   responses:
 *     SubscriptionBadRequest: {"description":"Invalid token, identifier, pagination or filter, or an organisation selection is required.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiError"}}}}
 *     SubscriptionUnauthorized: {"description":"Missing, malformed, expired or unsuitable authentication credentials.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiError"}}}}
 *     SubscriptionForbidden: {"description":"The current account or requested organisation is outside the authorised scope.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiError"}}}}
 *     SubscriptionNotFound: {"description":"No visible record matches the identifier.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiError"}}}}
 *     SubscriptionServerError: {"description":"Unable to authorise or retrieve billing data.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiError"}}}}
 *   schemas:
 *     SubscriptionApiError:
 *       type: object
 *       additionalProperties: false
 *       required: ["message"]
 *       properties:
 *         message: {"type":"string"}
 *     SubscriptionApiPagination:
 *       type: object
 *       additionalProperties: false
 *       required: ["page","limit","total"]
 *       properties:
 *         page: {"type":"integer","minimum":1,"maximum":1000}
 *         limit: {"type":"integer","minimum":1,"maximum":100}
 *         total: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *     SubscriptionApiSubscription:
 *       type: object
 *       additionalProperties: false
 *       required: ["id","planName","billingCycle","amountCents","currency","status","startDate","endDate","autoRenew"]
 *       properties:
 *         id: {"type":"string","pattern":"^[a-fA-F0-9]{24}$"}
 *         planName: {"type":"string"}
 *         billingCycle: {"type":"string","enum":["monthly","yearly"]}
 *         amountCents: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         currency: {"type":"string"}
 *         status: {"type":"string","enum":["active","pending","cancelled","expired"]}
 *         startDate: {"type":"string","format":"date-time"}
 *         endDate: {"type":"string","format":"date-time"}
 *         autoRenew: {"type":"boolean"}
 *     SubscriptionApiInvoice:
 *       type: object
 *       additionalProperties: false
 *       required: ["id","subscriptionId","invoiceNumber","description","amountCents","currency","issueDate","dueDate","status","paidDate"]
 *       properties:
 *         id: {"type":"string","pattern":"^[a-fA-F0-9]{24}$"}
 *         subscriptionId: {"type":"string","pattern":"^[a-fA-F0-9]{24}$"}
 *         invoiceNumber: {"type":"string"}
 *         description: {"type":"string"}
 *         amountCents: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         currency: {"type":"string"}
 *         issueDate: {"type":"string","format":"date-time"}
 *         dueDate: {"type":"string","format":"date-time"}
 *         status: {"type":"string","enum":["draft","pending","paid","overdue","cancelled"]}
 *         paidDate: {"type":"string","format":"date-time","nullable":true}
 *     SubscriptionApiPayment:
 *       type: object
 *       additionalProperties: false
 *       required: ["id","invoiceId","invoiceNumber","description","amountCents","currency","paymentDate","paymentMethod","status"]
 *       properties:
 *         id: {"type":"string","pattern":"^[a-fA-F0-9]{24}$"}
 *         invoiceId: {"type":"string","pattern":"^[a-fA-F0-9]{24}$"}
 *         invoiceNumber: {"type":"string"}
 *         description: {"type":"string"}
 *         amountCents: {"type":"integer","minimum":1,"maximum":9007199254740991}
 *         currency: {"type":"string"}
 *         paymentDate: {"type":"string","format":"date-time"}
 *         paymentMethod: {"type":"string"}
 *         status: {"type":"string","enum":["pending","completed","failed","refunded"]}
 *     SubscriptionApiCurrencyTotals:
 *       type: object
 *       additionalProperties: false
 *       required: ["currency","totalInvoices","paidInvoices","pendingInvoices","paidRevenueCents","pendingBalanceCents","overdueBalanceCents","outstandingBalanceCents"]
 *       properties:
 *         currency: {"type":"string"}
 *         totalInvoices: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         paidInvoices: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         pendingInvoices: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         paidRevenueCents: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         pendingBalanceCents: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         overdueBalanceCents: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         outstandingBalanceCents: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *     SubscriptionApiStats:
 *       type: object
 *       additionalProperties: false
 *       required: ["totalInvoices","paidInvoices","pendingInvoices","byCurrency"]
 *       properties:
 *         totalInvoices: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         paidInvoices: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         pendingInvoices: {"type":"integer","minimum":0,"maximum":9007199254740991}
 *         byCurrency: {"type":"array","items":{"$ref":"#/components/schemas/SubscriptionApiCurrencyTotals"}}
 *     SubscriptionApiSubscriptionList:
 *       type: object
 *       additionalProperties: false
 *       required: ["data","pagination"]
 *       properties:
 *         data: {"type":"array","items":{"$ref":"#/components/schemas/SubscriptionApiSubscription"}}
 *         pagination: {"$ref":"#/components/schemas/SubscriptionApiPagination"}
 *     SubscriptionApiInvoiceList:
 *       type: object
 *       additionalProperties: false
 *       required: ["data","pagination"]
 *       properties:
 *         data: {"type":"array","items":{"$ref":"#/components/schemas/SubscriptionApiInvoice"}}
 *         pagination: {"$ref":"#/components/schemas/SubscriptionApiPagination"}
 *     SubscriptionApiPaymentList:
 *       type: object
 *       additionalProperties: false
 *       required: ["data","pagination"]
 *       properties:
 *         data: {"type":"array","items":{"$ref":"#/components/schemas/SubscriptionApiPayment"}}
 *         pagination: {"$ref":"#/components/schemas/SubscriptionApiPagination"}
 * /api/v1/subscriptions:
 *   get:
 *     summary: List subscriptions
 *     tags: [Subscriptions]
 *     security: [{bearerAuth: []}]
 *     description: >-
 *       Requires a current approved administrator with access to the selected active organisation.
 *       Results are sorted newest first. Filters are optional, case-sensitive and accept one value each.
 *     parameters:
 *       - {"$ref":"#/components/parameters/SubscriptionOrg"}
 *       - {"$ref":"#/components/parameters/SubscriptionPage"}
 *       - {"$ref":"#/components/parameters/SubscriptionLimit"}
 *       - {"in":"query","name":"status","schema":{"type":"string","enum":["active","pending","cancelled","expired"]},"description":"Subscription status."}
 *       - {"in":"query","name":"billingCycle","schema":{"type":"string","enum":["monthly","yearly"]},"description":"Billing cycle."}
 *     responses:
 *       '200': {"description":"Successful response.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiSubscriptionList"}}}}
 *       '400': {"$ref":"#/components/responses/SubscriptionBadRequest"}
 *       '401': {"$ref":"#/components/responses/SubscriptionUnauthorized"}
 *       '403': {"$ref":"#/components/responses/SubscriptionForbidden"}
 *       '500': {"$ref":"#/components/responses/SubscriptionServerError"}
 *       '429': {"description":"Server rate limit exceeded.","content":{"application/json":{"schema":{"type":"object","required":["error"],"properties":{"error":{"type":"string"}}}}}}
 * /api/v1/subscriptions/invoices:
 *   get:
 *     summary: List invoices
 *     tags: [Subscriptions]
 *     security: [{bearerAuth: []}]
 *     description: >-
 *       Requires a current approved administrator with access to the selected active organisation.
 *       Results are sorted newest first. Filters are optional, case-sensitive and accept one value each.
 *     parameters:
 *       - {"$ref":"#/components/parameters/SubscriptionOrg"}
 *       - {"$ref":"#/components/parameters/SubscriptionPage"}
 *       - {"$ref":"#/components/parameters/SubscriptionLimit"}
 *       - {"in":"query","name":"status","schema":{"type":"string","enum":["draft","pending","paid","overdue","cancelled"]},"description":"Invoice status."}
 *       - {"in":"query","name":"subscriptionId","schema":{"type":"string","pattern":"^[a-fA-F0-9]{24}$"},"description":"Subscription ID."}
 *     responses:
 *       '200': {"description":"Successful response.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiInvoiceList"}}}}
 *       '400': {"$ref":"#/components/responses/SubscriptionBadRequest"}
 *       '401': {"$ref":"#/components/responses/SubscriptionUnauthorized"}
 *       '403': {"$ref":"#/components/responses/SubscriptionForbidden"}
 *       '500': {"$ref":"#/components/responses/SubscriptionServerError"}
 *       '429': {"description":"Server rate limit exceeded.","content":{"application/json":{"schema":{"type":"object","required":["error"],"properties":{"error":{"type":"string"}}}}}}
 * /api/v1/subscriptions/invoices/{id}:
 *   get:
 *     summary: Retrieve invoice details
 *     tags: [Subscriptions]
 *     security: [{bearerAuth: []}]
 *     description: >-
 *       Requires a current approved administrator with access to the selected active organisation.
 *     parameters:
 *       - {"$ref":"#/components/parameters/SubscriptionOrg"}
 *       - {"in":"path","name":"id","required":true,"schema":{"type":"string","pattern":"^[a-fA-F0-9]{24}$"}}
 *     responses:
 *       '200': {"description":"Successful response.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiInvoice"}}}}
 *       '400': {"$ref":"#/components/responses/SubscriptionBadRequest"}
 *       '401': {"$ref":"#/components/responses/SubscriptionUnauthorized"}
 *       '403': {"$ref":"#/components/responses/SubscriptionForbidden"}
 *       '404': {"$ref":"#/components/responses/SubscriptionNotFound"}
 *       '500': {"$ref":"#/components/responses/SubscriptionServerError"}
 *       '429': {"description":"Server rate limit exceeded.","content":{"application/json":{"schema":{"type":"object","required":["error"],"properties":{"error":{"type":"string"}}}}}}
 * /api/v1/subscriptions/payments:
 *   get:
 *     summary: List payment history
 *     tags: [Subscriptions]
 *     security: [{bearerAuth: []}]
 *     description: >-
 *       Requires a current approved administrator with access to the selected active organisation.
 *       Results are sorted newest first. Filters are optional, case-sensitive and accept one value each.
 *       Payment dates come from payment records. Transaction references are omitted.
 *     parameters:
 *       - {"$ref":"#/components/parameters/SubscriptionOrg"}
 *       - {"$ref":"#/components/parameters/SubscriptionPage"}
 *       - {"$ref":"#/components/parameters/SubscriptionLimit"}
 *       - {"in":"query","name":"status","schema":{"type":"string","enum":["pending","completed","failed","refunded"]},"description":"Payment state."}
 *       - {"in":"query","name":"invoiceId","schema":{"type":"string","pattern":"^[a-fA-F0-9]{24}$"},"description":"Invoice ID."}
 *     responses:
 *       '200': {"description":"Successful response.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiPaymentList"}}}}
 *       '400': {"$ref":"#/components/responses/SubscriptionBadRequest"}
 *       '401': {"$ref":"#/components/responses/SubscriptionUnauthorized"}
 *       '403': {"$ref":"#/components/responses/SubscriptionForbidden"}
 *       '500': {"$ref":"#/components/responses/SubscriptionServerError"}
 *       '429': {"description":"Server rate limit exceeded.","content":{"application/json":{"schema":{"type":"object","required":["error"],"properties":{"error":{"type":"string"}}}}}}
 * /api/v1/subscriptions/stats:
 *   get:
 *     summary: Get billing statistics
 *     tags: [Subscriptions]
 *     security: [{bearerAuth: []}]
 *     description: >-
 *       Requires a current approved administrator with access to the selected active organisation.
 *       Amounts are integer cents grouped by currency. Paid revenue is the gross face value of paid invoices.
 *       Outstanding balances are pending and overdue invoice amounts less matching completed payments, floored at zero per invoice.
 *     parameters:
 *       - {"$ref":"#/components/parameters/SubscriptionOrg"}
 *     responses:
 *       '200': {"description":"Successful response.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiStats"}}}}
 *       '400': {"$ref":"#/components/responses/SubscriptionBadRequest"}
 *       '401': {"$ref":"#/components/responses/SubscriptionUnauthorized"}
 *       '403': {"$ref":"#/components/responses/SubscriptionForbidden"}
 *       '500': {"$ref":"#/components/responses/SubscriptionServerError"}
 *       '429': {"description":"Server rate limit exceeded.","content":{"application/json":{"schema":{"type":"object","required":["error"],"properties":{"error":{"type":"string"}}}}}}
 * /api/v1/subscriptions/{id}:
 *   get:
 *     summary: Retrieve subscription details
 *     tags: [Subscriptions]
 *     security: [{bearerAuth: []}]
 *     description: >-
 *       Requires a current approved administrator with access to the selected active organisation.
 *     parameters:
 *       - {"$ref":"#/components/parameters/SubscriptionOrg"}
 *       - {"in":"path","name":"id","required":true,"schema":{"type":"string","pattern":"^[a-fA-F0-9]{24}$"}}
 *     responses:
 *       '200': {"description":"Successful response.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionApiSubscription"}}}}
 *       '400': {"$ref":"#/components/responses/SubscriptionBadRequest"}
 *       '401': {"$ref":"#/components/responses/SubscriptionUnauthorized"}
 *       '403': {"$ref":"#/components/responses/SubscriptionForbidden"}
 *       '404': {"$ref":"#/components/responses/SubscriptionNotFound"}
 *       '500': {"$ref":"#/components/responses/SubscriptionServerError"}
 *       '429': {"description":"Server rate limit exceeded.","content":{"application/json":{"schema":{"type":"object","required":["error"],"properties":{"error":{"type":"string"}}}}}}
 */
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.use(authenticate, requireBillingAdmin);
/**
 * @openapi
 * components:
 *   schemas:
 *     SubscriptionOrganizationList:
 *       type: object
 *       required: [data]
 *       properties:
 *         data:
 *           type: array
 *           items:
 *             type: object
 *             required: [id, name]
 *             properties:
 *               id: {type: string, pattern: '^[a-fA-F0-9]{24}$'}
 *               name: {type: string}
 * /api/v1/subscriptions/organizations:
 *   get:
 *     summary: List active organisations available for subscription billing
 *     tags: [Subscriptions]
 *     security: [{bearerAuth: []}]
 *     parameters: []
 *     responses:
 *       '200': {"description":"Active billing organisations for the current administrator.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/SubscriptionOrganizationList"}}}}
 *       '400': {"$ref":"#/components/responses/SubscriptionBadRequest"}
 *       '401': {"$ref":"#/components/responses/SubscriptionUnauthorized"}
 *       '403': {"$ref":"#/components/responses/SubscriptionForbidden"}
 *       '500': {"$ref":"#/components/responses/SubscriptionServerError"}
 *       '429': {"description":"Server rate limit exceeded."}
 */
router.get('/organizations', listOrganizations);
router.use(authorize);

router.get('/', controller.listSubscriptions);
router.get('/invoices', controller.listInvoices);
router.get('/invoices/:id', controller.getInvoice);
router.get('/payments', controller.listPayments);
router.get('/stats', controller.stats);
router.get('/:id', controller.getSubscription);

router.use((error, req, res, next) => {
  if (error instanceof URIError) {
    return res.status(400).json({ message: 'Invalid record identifier' });
  }
  if (res.headersSent) return next(error);
  return res.status(500).json({ message: 'Unable to retrieve subscription billing data' });
});

module.exports = router;
