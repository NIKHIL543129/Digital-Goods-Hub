"use strict";

const express = require("express");

const dashboardController = require("../controllers/admin-dashboard.controller");
const customerController = require("../controllers/admin-customers.controller");
const servicesController = require("../controllers/admin-services.controller");
const packagesController = require("../controllers/admin-packages.controller");
const ordersController = require("../controllers/admin-orders.controller");
const filesController = require("../controllers/admin-files.controller");
const supportController = require("../controllers/admin-support.controller");
const quotationsController = require("../controllers/admin-quotations.controller");
const paymentsController = require("../controllers/admin-payments.controller");
const invoicesController = require("../controllers/admin-invoices.controller");
const settingsController = require("../controllers/admin-settings.controller");
const { uploadAdminFile } = require("../middleware/admin-file-upload.middleware");
const { requireAdminApi } = require("../middleware/admin-api.middleware");
const { uploadServiceImage } = require("../middleware/service-image-upload.middleware");
const { uploadMessageFiles } = require("../middleware/message-file-upload.middleware");

const router = express.Router();

// Every endpoint requires an active, verified administrator session.
router.use(requireAdminApi);

// Administrator application settings and session management.
router.get("/settings", settingsController.getSettings);
router.patch("/settings/:section", settingsController.updateSection);
router.get("/settings/login-history", settingsController.loginHistory);
router.post("/settings/sessions/review", settingsController.reviewSessions);
router.post("/settings/sessions/revoke-others", settingsController.revokeOtherSessions);

// Dashboard APIs.
router.get("/dashboard/summary", dashboardController.summary);
router.get("/dashboard/activity", dashboardController.recentActivity);
router.get("/system/status", dashboardController.systemStatus);

// Customer APIs.
router.get("/customers/summary", customerController.summary);
router.get("/customers/export", customerController.exportCustomers);
router.get("/customers", customerController.list);
router.patch("/customers/:customerId/status", customerController.updateStatus);
router.get("/customers/:customerId", customerController.details);

// Service APIs.
// Static routes must appear before parameterized service routes.
router.get("/services/summary", servicesController.summary);
router.get("/services", servicesController.list);
router.post("/services", servicesController.create);
router.post("/services/upload-image", uploadServiceImage);
router.get("/services/:serviceId", servicesController.details);
router.patch("/services/:serviceId/archive", servicesController.archive);
router.patch("/services/:serviceId", servicesController.update);

// Package APIs.
// Static routes must appear before parameterized package routes.
router.get("/packages/summary", packagesController.summary);
router.get("/packages", packagesController.list);
router.post("/packages", packagesController.create);
router.get("/packages/:packageId", packagesController.details);
router.patch("/packages/:packageId/archive", packagesController.archive);
router.patch("/packages/:packageId", packagesController.update);
// Admin File Management APIs.
router.get("/files/summary", filesController.summary);
router.get("/files", filesController.list);
router.post("/files/upload", uploadAdminFile, filesController.upload);
router.get("/files/:id/download", filesController.downloadUrl);
router.get("/files/:id/content", filesController.download);
router.post("/files/:id/archive", filesController.archive);
router.get("/files/:id", filesController.details);
// Existing dashboard recent-orders endpoint.
router.get("/orders/summary", ordersController.summary);
router.get("/orders/export", ordersController.exportOrders);
router.get("/orders", ordersController.list);
router.patch("/orders/:orderId/status", ordersController.updateStatus);
router.get("/orders/:orderId", ordersController.details);


// Admin quotation management APIs.
// Static summary route must be registered before the quotation ID route.
router.get("/quotations/summary", quotationsController.summary);
router.get("/quotations", quotationsController.list);
router.get("/quotations/:quotationId", quotationsController.details);
router.patch("/quotations/:quotationId", quotationsController.update);
router.post("/quotations/:quotationId/send", quotationsController.send);
// Admin payment management APIs.
// Static routes must appear before the payment ID route.
router.get("/payments/summary", paymentsController.summary);
router.get("/payments/export", paymentsController.exportPayments);
router.post("/payments/refunds/:refundId/confirm", paymentsController.confirmRefund);
router.get("/payments", paymentsController.list);
router.get("/payments/:paymentId", paymentsController.details);
router.post("/payments/:paymentId/manual-review", paymentsController.manualReview);
router.post("/payments/:paymentId/refunds", paymentsController.createRefund);
// Admin invoice management APIs.
router.get("/invoices", invoicesController.list);
router.post("/invoices", invoicesController.createDraft);
router.get("/invoices/:invoiceId/download", invoicesController.download);
router.get("/invoices/:invoiceId", invoicesController.details);
router.post("/invoices/:invoiceId/issue", invoicesController.issue);
router.post("/invoices/:invoiceId/cancel", invoicesController.cancel);
// Admin customer support inbox APIs.
router.get("/support/message-files/:id/download", supportController.downloadMessageFile);
router.get("/support/conversations", supportController.listConversations);
router.get("/support/conversations/:orderId/messages", supportController.conversationMessages);
router.post("/support/conversations/:orderId/messages", uploadMessageFiles, supportController.sendMessage);
module.exports = router;





