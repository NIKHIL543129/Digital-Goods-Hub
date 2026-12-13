const express = require("express");
const c = require("../controllers/customer.controller");
const { requireCustomerApi } = require("../middleware/customer-api.middleware");
const { uploadCustomerFiles } = require("../middleware/customer-file-upload.middleware");
const { uploadMessageFiles } = require("../middleware/message-file-upload.middleware");

const router = express.Router();
router.use(requireCustomerApi);

router.get("/summary", c.dashboardSummary);
router.get("/notifications", c.notifications);
router.patch("/notifications/:notificationId/read", c.markNotificationRead);
router.patch("/notifications/read-all", c.markAllNotificationsRead);
router.get("/profile", c.profile);
router.patch("/profile", c.updateProfile);
router.post("/profile/password", c.updatePassword);
router.post("/profile/deactivate", c.deactivateAccount);
router.post("/profile/email-change/request", c.requestEmailChange);
router.post("/profile/email-change/verify", c.verifyEmailChange);
router.patch("/profile/preferences", c.updatePreferences);
router.get("/sessions", c.listSessions);
router.post("/sessions/revoke-others", c.revokeOtherSessions);

router.get("/orders", c.orders);
router.post("/orders", uploadCustomerFiles, c.createOrder);
router.get("/orders/:orderId", c.orderDetails);
router.post("/orders/:orderId/quotation/accept", c.acceptQuotation);
router.get("/projects", c.projects);
router.get("/invoices", c.invoices);
router.get("/invoices/:id/download", c.downloadInvoice);
router.get("/orders/:orderId/upi-instructions", c.upiInstructions);
router.post("/orders/:orderId/upi-payments", c.submitUpiPayment);
router.get("/payments", c.payments);
router.post("/payments/:paymentId/refunds", c.requestRefund);
router.get("/payments/pending", c.pendingPayments);
router.get("/files", c.files);
router.get("/files/:id/download", c.downloadFile);

router.get("/message-files/:id/download", c.downloadMessageFile);
router.get("/conversations", c.conversations);
router.post("/conversations", c.createConversation);
router.get("/conversations/:id/messages", c.messages);
router.post("/conversations/:id/messages", uploadMessageFiles, c.sendMessage);

module.exports = router;


