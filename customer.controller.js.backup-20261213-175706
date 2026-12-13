"use strict";

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const argon2 = require("argon2");
const { z } = require("zod");
const db = require("../config/database");
const { sendOtpEmail } = require("../services/email.service");
const {
  storeMessageFiles,
  removeStoredMessageFiles,
  resolveMessageFilePath,
  safeMessageFilename
} = require("../utils/message-files");
const { getNotificationPreferences, getAdminNotificationPreferences } = require("../utils/notification-preferences");

const idSchema = z.coerce.number().int().positive();
const preferencesDefault = {
  orderUpdates: true,
  projectMessages: true,
  paymentUpdates: true,
  marketingEmails: false,
  email: {
    orderUpdates: true,
    projectMessages: true,
    paymentUpdates: true,
    marketingEmails: false
  },
  inApp: {
    orderUpdates: true,
    projectMessages: true,
    paymentUpdates: true,
    marketingEmails: false
  }
};

function normalizeNotificationPreferences(value) {
  const saved = value && typeof value === "object" ? value : {};
  const email = saved.email && typeof saved.email === "object"
    ? saved.email : {};
  const inApp = saved.inApp && typeof saved.inApp === "object"
    ? saved.inApp : {};

  const categories = [
    "orderUpdates",
    "projectMessages",
    "paymentUpdates",
    "marketingEmails"
  ];

  const normalizedEmail = {};
  const normalizedInApp = {};

  for (const category of categories) {
    normalizedEmail[category] =
      typeof email[category] === "boolean"
        ? email[category]
        : typeof saved[category] === "boolean"
          ? saved[category]
          : preferencesDefault.email[category];

    normalizedInApp[category] =
      typeof inApp[category] === "boolean"
        ? inApp[category]
        : category === "marketingEmails"
          ? false
          : preferencesDefault.inApp[category];
  }

  return {
    ...normalizedEmail,
    email: normalizedEmail,
    inApp: normalizedInApp
  };
}

function customerId(req) { return Number(req.session.user.id); }
function sendError(res, status, message) {
  return res.status(status).json({ success: false, message });
}
function safeDate(value) { return value || null; }

// Verify actual file signatures, not only browser MIME information.
function verifyCustomerFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer)) return false;

  const extension = path.extname(file.originalname).toLowerCase();
  const buffer = file.buffer;

  if (extension === ".jpg" || extension === ".jpeg") {
    return buffer.length >= 3 &&
      buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }

  if (extension === ".png") {
    return buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
      );
  }

  if (extension === ".webp") {
    return buffer.length >= 12 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP";
  }

  if (extension === ".pdf") {
    return buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  }

  if (extension === ".doc") {
    return buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
      );
  }

  if (extension === ".docx") {
    return buffer.length >= 4 &&
      buffer[0] === 0x50 && buffer[1] === 0x4b &&
      buffer.includes(Buffer.from("[Content_Types].xml")) &&
      buffer.includes(Buffer.from("word/document.xml"));
  }

  if (extension === ".zip") {
    return buffer.length >= 4 &&
      buffer[0] === 0x50 && buffer[1] === 0x4b &&
      (
        (buffer[2] === 0x03 && buffer[3] === 0x04) ||
        (buffer[2] === 0x05 && buffer[3] === 0x06) ||
        (buffer[2] === 0x07 && buffer[3] === 0x08)
      );
  }

  return false;
}

function safeCustomerFilename(filename) {
  const normalized = String(filename || "").replace(/\\/g, "/");

  return path.basename(normalized)
    .replace(/[\x00-\x1f\x7f]/g, "")
    .slice(0, 255) || "attachment";
}

function getCustomerFileHash(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

const CUSTOMER_FILE_MIMES = {
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".png": ["image/png"],
  ".webp": ["image/webp"],
  ".pdf": ["application/pdf"],
  ".doc": ["application/msword"],
  ".docx": [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ],
  ".zip": ["application/zip", "application/x-zip-compressed"]
};

function getVerifiedCustomerMime(file) {
  if (!verifyCustomerFile(file)) return null;

  const extension = path.extname(file.originalname).toLowerCase();
  const allowedMimes = CUSTOMER_FILE_MIMES[extension];

  if (!allowedMimes || !allowedMimes.includes(file.mimetype)) return null;

  return extension === ".zip" ? "application/zip" : allowedMimes[0];
}

async function profile(req, res, next) {
  try {
    const [rows] = await db.execute(
      `SELECT id, full_name, email, phone, company_name, country, city, address,
              email_verified_at, created_at
       FROM users WHERE id = ? AND role = 'customer' AND status = 'active' LIMIT 1`,
      [customerId(req)]
    );
    if (!rows.length) return sendError(res, 404, "Customer profile not found.");
    let preferences = preferencesDefault;
    try {
      const [prefs] = await db.execute(
        "SELECT preferences_json FROM customer_preferences WHERE user_id = ? LIMIT 1",
        [customerId(req)]
      );
      if (prefs.length && prefs[0].preferences_json) {
        const parsed = typeof prefs[0].preferences_json === "string"
          ? JSON.parse(prefs[0].preferences_json) : prefs[0].preferences_json;
        preferences = normalizeNotificationPreferences(parsed);
      }
    } catch (error) {
      if (error.code !== "ER_NO_SUCH_TABLE") throw error;
    }
    const u = rows[0];
    res.json({
      profile: {
        id: u.id, fullName: u.full_name, email: u.email, phone: u.phone,
        company: u.company_name, country: u.country, city: u.city, address: u.address,
        emailVerified: Boolean(u.email_verified_at), createdAt: u.created_at
      },
      preferences
    });
  } catch (e) { next(e); }
}

async function updateProfile(req, res, next) {
  const schema = z.object({
    fullName: z.string().trim().min(2).max(100),
    phone: z.string().trim().max(20).optional().default(""),
    company: z.string().trim().max(120).optional().default(""),
    country: z.string().trim().max(80).optional().default(""),
    city: z.string().trim().max(80).optional().default(""),
    address: z.string().trim().max(250).optional().default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "Please check the profile details and try again.");
  try {
    const p = parsed.data;
    await db.execute(
      `UPDATE users SET full_name=?, phone=?, company_name=?, country=?, city=?, address=?
       WHERE id=? AND role='customer'`,
      [p.fullName, p.phone || null, p.company || null, p.country || null,
       p.city || null, p.address || null, customerId(req)]
    );
    return profile(req, res, next);
  } catch (e) {
    if (e.code === "ER_DUP_ENTRY") return sendError(res, 409, "This phone number is already used by another account.");
    next(e);
  }
}

async function deactivateAccount(req, res, next) {
  const parsed = z.object({
    currentPassword: z.string().min(1).max(128)
  }).safeParse(req.body);

  if (!parsed.success) {
    return sendError(res, 400, "Please enter your current password.");
  }

  let connection;
  let transactionStarted = false;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [rows] = await connection.execute(
      `SELECT password_hash, status
       FROM users
       WHERE id = ? AND role = 'customer'
       LIMIT 1
       FOR UPDATE`,
      [customerId(req)]
    );

    if (!rows.length || rows[0].status !== "active") {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 403, "This customer account is not active.");
    }

    const passwordMatches = await argon2.verify(
      rows[0].password_hash,
      parsed.data.currentPassword
    );

    if (!passwordMatches) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 400, "Current password is incorrect.");
    }

    const [updateResult] = await connection.execute(
      `UPDATE users
       SET status = 'suspended'
       WHERE id = ? AND role = 'customer' AND status = 'active'`,
      [customerId(req)]
    );

    if (updateResult.affectedRows !== 1) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 409, "Your account could not be deactivated. Please try again.");
    }

    await connection.execute(
      `DELETE FROM sessions
       WHERE JSON_EXTRACT(data, '$.user.id') = ?`,
      [customerId(req)]
    );

    await connection.commit();
    transactionStarted = false;

    return req.session.destroy((sessionError) => {
      if (sessionError) {
        console.error("Customer deactivation session cleanup warning:", sessionError);
      }

      res.clearCookie("dgh.sid", {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/"
      });

      return res.status(200).json({
        success: true,
        message: "Your account has been deactivated. Your orders and business records remain preserved."
      });
    });

  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        error.rollbackError = rollbackError;
      }
    }

    return next(error);

  } finally {
    if (connection) connection.release();
  }
}
async function updatePassword(req, res, next) {
  const parsed = z.object({
    currentPassword: z.string().min(1).max(128),
    newPassword: z.string().min(10).max(128)
  }).safeParse(req.body);

  if (!parsed.success) {
    return sendError(res, 400, "New password must be at least 10 characters.");
  }

  if (parsed.data.currentPassword === parsed.data.newPassword) {
    return sendError(res, 400, "Your new password must be different from your current password.");
  }

  let connection;
  let transactionStarted = false;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [rows] = await connection.execute(
      "SELECT password_hash FROM users WHERE id=? AND role='customer' LIMIT 1 FOR UPDATE",
      [customerId(req)]
    );

    if (!rows.length || !(await argon2.verify(rows[0].password_hash, parsed.data.currentPassword))) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 400, "Current password is incorrect.");
    }

    const hash = await argon2.hash(parsed.data.newPassword);

    await connection.execute(
      "UPDATE users SET password_hash=?, password_changed_at=NOW() WHERE id=? AND role='customer'",
      [hash, customerId(req)]
    );

    await connection.execute(
      "DELETE FROM sessions WHERE session_id <> ? AND JSON_EXTRACT(data, '$.user.id') = ?",
      [req.sessionID, customerId(req)]
    );

    await connection.commit();
    transactionStarted = false;

    return res.json({
      success: true,
      message: "Password updated successfully."
    });
  } catch (e) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        e.rollbackError = rollbackError;
      }
    }
    return next(e);
  } finally {
    if (connection) connection.release();
  }
}

async function requestEmailChange(req, res, next) {
  const parsed = z.object({
    newEmail: z.string().trim().email().max(254),
    currentPassword: z.string().min(1).max(128)
  }).safeParse(req.body);

  if (!parsed.success) {
    return sendError(res, 400, "Enter a valid new email address and your current password.");
  }

  const userId = customerId(req);
  const email = parsed.data.newEmail.trim().toLowerCase();

  let connection;
  let transactionStarted = false;
  let otp = "";
  let otpId = null;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [users] = await connection.execute(
      "SELECT id, email, password_hash FROM users WHERE id=? AND role='customer' AND status='active' LIMIT 1 FOR UPDATE",
      [userId]
    );

    if (!users.length) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 401, "Your customer account could not be verified.");
    }

    if (!(await argon2.verify(users[0].password_hash, parsed.data.currentPassword))) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 400, "Your current password is incorrect.");
    }

    if (users[0].email.toLowerCase() === email) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 400, "This is already your account email address.");
    }

    const [duplicates] = await connection.execute(
      "SELECT id FROM users WHERE email=? AND id<>? LIMIT 1",
      [email, userId]
    );

    if (duplicates.length) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 409, "This email address is already registered.");
    }

    const [recentOtps] = await connection.execute(
      `SELECT id FROM email_otps
       WHERE user_id=?
         AND purpose='email_change'
         AND created_at > DATE_SUB(NOW(), INTERVAL 60 SECOND)
       LIMIT 1`,
      [userId]
    );

    if (recentOtps.length) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 429, "Please wait 60 seconds before requesting another verification code.");
    }

    otp = crypto.randomInt(100000, 1000000).toString();

    const codeHash = await argon2.hash(otp, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1
    });

    await connection.execute(
      `UPDATE email_otps
       SET consumed_at=NOW()
       WHERE user_id=? AND purpose='email_change' AND consumed_at IS NULL`,
      [userId]
    );

    const [insertResult] = await connection.execute(
      `INSERT INTO email_otps
       (user_id, email, purpose, code_hash, expires_at, attempts, max_attempts)
       VALUES (?, ?, 'email_change', ?, DATE_ADD(NOW(), INTERVAL 10 MINUTE), 0, 5)`,
      [userId, email, codeHash]
    );

    otpId = insertResult.insertId;

    await connection.commit();
    transactionStarted = false;

  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        error.rollbackError = rollbackError;
      }
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }

  try {
    await sendOtpEmail({
      to: email,
      code: otp,
      purpose: "email_change",
      expiresInMinutes: 10
    });

    return res.json({
      success: true,
      message: "A verification code has been sent to your new email address.",
      email
    });

  } catch (error) {
    console.error("Customer email-change OTP delivery failed:", error.code || error.name);

    try {
      await db.execute(
        "UPDATE email_otps SET consumed_at=NOW() WHERE id=? AND user_id=? AND purpose='email_change' AND consumed_at IS NULL",
        [otpId, userId]
      );
    } catch (cleanupError) {
      console.error("Unable to invalidate undelivered email-change OTP.");
    }

    return sendError(res, 503, "We could not send the verification email. Please try again later.");
  }
}

async function verifyEmailChange(req, res, next) {
  const parsed = z.object({
    newEmail: z.string().trim().email().max(254),
    code: z.string().regex(/^[0-9]{6}$/)
  }).safeParse(req.body);

  if (!parsed.success) {
    return sendError(res, 400, "Enter a valid email address and six-digit verification code.");
  }

  const userId = customerId(req);
  const email = parsed.data.newEmail.trim().toLowerCase();
  const code = parsed.data.code;

  let connection;
  let transactionStarted = false;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [users] = await connection.execute(
      "SELECT id FROM users WHERE id=? AND role='customer' AND status='active' LIMIT 1 FOR UPDATE",
      [userId]
    );

    if (!users.length) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 401, "Your customer account could not be verified.");
    }

    const [otpRows] = await connection.execute(
      `SELECT id, code_hash, attempts, max_attempts
       FROM email_otps
       WHERE user_id=?
         AND email=?
         AND purpose='email_change'
         AND consumed_at IS NULL
         AND expires_at > NOW()
       ORDER BY id DESC
       LIMIT 1
       FOR UPDATE`,
      [userId, email]
    );

    if (!otpRows.length) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 400, "This verification code is invalid or expired. Request a new code.");
    }

    const otpRow = otpRows[0];

    if (otpRow.attempts >= otpRow.max_attempts) {
      await connection.execute(
        "UPDATE email_otps SET consumed_at=NOW() WHERE id=?",
        [otpRow.id]
      );

      await connection.commit();
      transactionStarted = false;

      return sendError(res, 429, "Too many incorrect attempts. Request a new verification code.");
    }

    const validCode = await argon2.verify(otpRow.code_hash, code);

    if (!validCode) {
      const nextAttempts = Number(otpRow.attempts) + 1;

      await connection.execute(
        `UPDATE email_otps
         SET attempts=?, consumed_at=IF(? >= max_attempts, NOW(), consumed_at)
         WHERE id=?`,
        [nextAttempts, nextAttempts, otpRow.id]
      );

      await connection.commit();
      transactionStarted = false;

      return sendError(
        res,
        400,
        nextAttempts >= Number(otpRow.max_attempts)
          ? "Too many incorrect attempts. Request a new verification code."
          : "The verification code is incorrect."
      );
    }

    const [updateResult] = await connection.execute(
      `UPDATE users
       SET email=?, email_verified_at=NOW()
       WHERE id=? AND role='customer' AND status='active'`,
      [email, userId]
    );

    if (!updateResult.affectedRows) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 409, "Your account could not be updated. Please try again.");
    }

    await connection.execute(
      `UPDATE email_otps
       SET consumed_at=NOW()
       WHERE user_id=? AND purpose='email_change' AND consumed_at IS NULL`,
      [userId]
    );

    await connection.commit();
    transactionStarted = false;

    // The database update is already committed. Update the active session
    // and do not report a failed email change if session persistence fails.
    if (req.session && req.session.user) {
      req.session.user.email = email;

      try {
        await new Promise((resolve, reject) => {
          req.session.save(error => error ? reject(error) : resolve());
        });
      } catch (sessionError) {
        console.error("Customer email updated, but session save failed:", sessionError.message);
      }
    }

    return res.json({
      success: true,
      message: "Your email address has been changed and verified successfully.",
      email,
      emailVerified: true
    });

  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        error.rollbackError = rollbackError;
      }
    }

    if (error.code === "ER_DUP_ENTRY") {
      return sendError(res, 409, "This email address is already registered.");
    }

    return next(error);

  } finally {
    if (connection) connection.release();
  }
}
async function updatePreferences(req, res, next) {
  const channelSchema = z.object({
    orderUpdates: z.boolean(),
    projectMessages: z.boolean(),
    paymentUpdates: z.boolean(),
    marketingEmails: z.boolean()
  });

  const parsed = z.object({
    email: channelSchema,
    inApp: channelSchema
  }).safeParse(req.body);

  if (!parsed.success) {
    return sendError(res, 400, "Invalid notification preferences.");
  }

  try {
    const preferences = {
      ...parsed.data.email,
      email: parsed.data.email,
      inApp: {
        ...parsed.data.inApp,
        marketingEmails: false
      }
    };

    await db.execute(
      `INSERT INTO customer_preferences (user_id, preferences_json)
       VALUES (?, ?) ON DUPLICATE KEY UPDATE preferences_json=VALUES(preferences_json)`,
      [customerId(req), JSON.stringify(preferences)]
    );

    return res.json({
      success: true,
      preferences
    });
  } catch (e) {
    return next(e);
  }
}

async function listSessions(req, res, next) {
  try {
    const [rows] = await db.execute(
      "SELECT session_id, expires FROM sessions WHERE expires > ? AND JSON_EXTRACT(data, '$.user.id') = ? ORDER BY expires DESC",
      [Math.floor(Date.now()/1000), customerId(req)]
    );
    res.json({ sessions: rows.map(r => ({
      deviceName: r.session_id === req.sessionID ? "This device" : "Signed-in device",
      location: "Location unavailable",
      lastActive: new Date(r.expires * 1000 - 24*60*60*1000).toISOString(),
      current: r.session_id === req.sessionID
    })) });
  } catch (e) { next(e); }
}

async function revokeOtherSessions(req, res, next) {
  try {
    await db.execute(
      "DELETE FROM sessions WHERE session_id <> ? AND JSON_EXTRACT(data, '$.user.id') = ?",
      [req.sessionID, customerId(req)]
    );
    res.json({ success: true });
  } catch (e) { next(e); }
}

async function orders(req, res, next) {
  try {
    const search = String(req.query.search || "").trim().slice(0,100);
    const status = String(req.query.status || "").trim().slice(0,40);
    const days = Number(req.query.dateRange || 0);
    const where = ["o.user_id = ?"];
    const params = [customerId(req)];
    if (search) { where.push("(o.order_number LIKE ? OR o.project_title LIKE ? OR o.service_name_snapshot LIKE ? OR o.package_name_snapshot LIKE ?)"); params.push(`%${search}%`,`%${search}%`,`%${search}%`,`%${search}%`); }
    const statusMap = { pending: ["pending_payment","pending_review"], confirmed:["confirmed"], "in-progress":["in_progress"], review:["pending_review"], completed:["completed"], cancelled:["cancelled"] };
    if (statusMap[status]) { where.push(`o.status IN (${statusMap[status].map(()=>"?").join(",")})`); params.push(...statusMap[status]); }
    if (Number.isInteger(days) && days > 0 && days <= 3650) { where.push("o.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)"); params.push(days); }
    const [rows] = await db.execute(
      `SELECT o.id, o.order_number, o.project_title, o.service_name_snapshot, o.package_name_snapshot, o.status,
              o.payment_status, o.total_amount, o.currency, o.created_at, o.deadline
       FROM orders o WHERE ${where.join(" AND ")} ORDER BY o.created_at DESC LIMIT 200`, params
    );
    res.json({ orders: rows.map(o => ({
      id:o.id, reference:o.order_number, title:o.project_title, service:o.service_name_snapshot,
      packageName:o.package_name_snapshot || null,
      status:o.status, paymentStatus:o.payment_status, amount:o.total_amount, currency:o.currency,
      createdAt:o.created_at, deadline:o.deadline
    })) });
  } catch (e) { next(e); }
}

async function orderDetails(req, res, next) {
  const id = idSchema.safeParse(req.params.orderId);
  if (!id.success) return sendError(res,404,"Order not found.");
  try {
    const [rows] = await db.execute(
      `SELECT o.*, r.project_type, r.business_name, r.preferred_timeline, r.detailed_requirements
       FROM orders o LEFT JOIN order_requirements r ON r.order_id=o.id
       WHERE o.id=? AND o.user_id=? LIMIT 1`, [id.data, customerId(req)]
    );
    if (!rows.length) return sendError(res,404,"Order not found.");
    const o=rows[0];

    let quotation = null;

    if (o.quotation_id) {
      const [quotationRows] = await db.execute(
        `SELECT
           id,
           quotation_number,
           status,
           quoted_amount,
           tax_amount,
           currency,
           delivery_estimate,
           valid_until,
           scope_of_work,
           exclusions,
           payment_terms,
           customer_message,
           sent_at,
           accepted_at,
           CASE
             WHEN status = 'quoted'
              AND sent_at IS NOT NULL
              AND valid_until >= CURDATE()
             THEN 1
             ELSE 0
           END AS can_accept
         FROM quotations
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
        [o.quotation_id, customerId(req)]
      );

      if (quotationRows.length) {
        const q = quotationRows[0];
        const quotedAmount = Number(q.quoted_amount || 0);
        const taxAmount = Number(q.tax_amount || 0);

        quotation = {
          id: q.id,
          reference: q.quotation_number,
          status: q.status,
          quotedAmount,
          taxAmount,
          discountAmount: Number(o.discount_amount || 0),
          totalAmount: Number(
            Math.max(0, quotedAmount + taxAmount - Number(o.discount_amount || 0)).toFixed(2)
          ),
          currency: q.currency || "INR",
          deliveryEstimate: q.delivery_estimate,
          validUntil: q.valid_until,
          scope: q.scope_of_work,
          exclusions: q.exclusions,
          paymentTerms: q.payment_terms,
          customerMessage: q.customer_message,
          sentAt: q.sent_at,
          acceptedAt: q.accepted_at,
          canAccept: Number(q.can_accept) === 1
        };
      }
    }

    const storedRequirements = String(o.detailed_requirements || "").trim();
    const mainDescription = String(o.description || "").trim();

    let projectDescription = storedRequirements;
    const duplicateSuffix = "\n\n" + mainDescription;

    if (mainDescription && projectDescription.endsWith(duplicateSuffix)) {
      projectDescription = projectDescription
        .slice(0, -duplicateSuffix.length)
        .trim();
    }

    if (projectDescription === mainDescription) {
      projectDescription = "";
    }
    const [[history],[milestones],[files],[payments]] = await Promise.all([
      db.execute("SELECT new_status,note,created_at FROM order_status_history WHERE order_id=? ORDER BY created_at ASC",[o.id]),
      db.execute("SELECT title,description,status,due_date,completed_at,created_at FROM order_milestones WHERE order_id=? ORDER BY display_order ASC",[o.id]),
      db.execute("SELECT id,original_filename,mime_type,file_size,file_category FROM customer_files WHERE order_id=? AND visibility='customer_and_admin' AND status='active' ORDER BY created_at DESC",[o.id]),
      db.execute("SELECT COALESCE(SUM(CASE WHEN status='captured' THEN amount ELSE 0 END),0) AS paid, COUNT(CASE WHEN status='captured' THEN 1 END) AS captured_count FROM payments WHERE order_id=? AND user_id=?",[o.id,customerId(req)])
    ]);
    const timeline = history.length ? history.map(h=>({title:h.new_status,description:h.note,createdAt:h.created_at})) :
      milestones.map(m=>({title:m.title,description:m.description,createdAt:m.completed_at||m.created_at}));
    const paid=Number(payments[0]?.paid||0);
    const capturedPaymentCount=Number(payments[0]?.captured_count||0);

    if (quotation) {
      const quotedAmount=Number(quotation.quotedAmount);
      const taxAmount=Number(quotation.taxAmount||0);
      const discountAmount=Number(quotation.discountAmount||0);
      const finalAmount=quotedAmount+taxAmount-discountAmount;

      quotation.canAccept = Boolean(
        quotation.canAccept &&
        !["cancelled","refunded","completed"].includes(String(o.status)) &&
        capturedPaymentCount === 0 &&
        Number.isFinite(quotedAmount) &&
        Number.isFinite(taxAmount) &&
        Number.isFinite(discountAmount) &&
        quotedAmount > 0 &&
        taxAmount >= 0 &&
        discountAmount >= 0 &&
        Number.isFinite(finalAmount) &&
        finalAmount > 0
      );
    }

    res.json({order:{
      id:o.id,reference:o.order_number,title:o.project_title,description:o.description,
      status:o.status,paymentStatus:o.payment_status,service:o.service_name_snapshot,
      packageName:o.package_name_snapshot || null,createdAt:o.created_at,
      project:{title:o.project_title,type:o.project_type,businessName:o.business_name,timeline:o.preferred_timeline,description:projectDescription || "Not available",deliverables:""},
      timeline,files:files.map(f=>({name:f.original_filename,type:f.mime_type,downloadUrl:`/api/customer/files/${f.id}/download`})),
      payment:{agreedAmount:Number(o.total_amount),amountPaid:paid,amountDue:Math.max(0,Number(o.total_amount)-paid)},
      quotation
    }});
  } catch(e){next(e);}
}

async function acceptQuotation(req, res, next) {
  const parsedId = idSchema.safeParse(req.params.orderId);

  if (!parsedId.success) {
    return sendError(res, 404, "Order not found.");
  }

  const userId = customerId(req);
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();

    const [rows] = await connection.execute(
      `SELECT
         o.id AS order_id,
         o.order_number,
         o.project_title,
         o.status AS order_status,
         o.payment_status,
         o.discount_amount,
         o.total_amount AS old_total,
         q.id AS quotation_id,
         q.quotation_number,
         q.status AS quotation_status,
         q.quoted_amount,
         q.tax_amount,
         q.currency,
         q.valid_until,
         q.sent_at,
         u.full_name AS customer_name,
         u.email AS customer_email
       FROM orders o
       INNER JOIN quotations q ON q.id = o.quotation_id
       INNER JOIN users u ON u.id = o.user_id
       WHERE o.id = ? AND o.user_id = ?
       LIMIT 1
       FOR UPDATE`,
      [parsedId.data, userId]
    );

    if (!rows.length) {
      await connection.rollback();
      return sendError(res, 404, "Quotation not found for this order.");
    }

    const item = rows[0];
    const notificationPreferences = await getNotificationPreferences(connection, userId);

    if (item.quotation_status === "accepted") {
      await connection.rollback();

      return res.status(200).json({
        success: true,
        alreadyAccepted: true,
        message: "This quotation has already been accepted."
      });
    }

    if (item.quotation_status !== "quoted" || !item.sent_at) {
      await connection.rollback();
      return sendError(res, 409, "This quotation is not available for acceptance.");
    }

    if (!item.valid_until) {
      await connection.rollback();
      return sendError(res, 409, "This quotation does not have a valid expiry date.");
    }

    const [expiryRows] = await connection.execute(
      "SELECT CASE WHEN ? >= CURDATE() THEN 1 ELSE 0 END AS is_valid",
      [item.valid_until]
    );

    if (Number(expiryRows[0]?.is_valid) !== 1) {
      await connection.rollback();
      return sendError(res, 409, "This quotation has expired. Please contact support.");
    }

    if (["cancelled", "refunded", "completed"].includes(item.order_status)) {
      await connection.rollback();
      return sendError(res, 409, "This order cannot accept a quotation in its current status.");
    }

    const [capturedPayments] = await connection.execute(
      `SELECT COUNT(*) AS total
       FROM payments
       WHERE order_id = ?
         AND user_id = ?
         AND status = 'captured'`,
      [item.order_id, userId]
    );

    if (Number(capturedPayments[0]?.total || 0) > 0) {
      await connection.rollback();
      return sendError(
        res,
        409,
        "This order already has a captured payment. Please contact support before accepting the quotation."
      );
    }

    const quotedAmount = Number(item.quoted_amount);
    const taxAmount = Number(item.tax_amount || 0);
    const discountAmount = Number(item.discount_amount || 0);

    if (
      !Number.isFinite(quotedAmount) ||
      !Number.isFinite(taxAmount) ||
      !Number.isFinite(discountAmount) ||
      quotedAmount <= 0 ||
      taxAmount < 0 ||
      discountAmount < 0
    ) {
      await connection.rollback();
      return sendError(res, 409, "The quotation amount is invalid. Please contact support.");
    }

    const totalAmount = Number(
      Math.max(0, quotedAmount + taxAmount - discountAmount).toFixed(2)
    );

    if (totalAmount <= 0) {
      await connection.rollback();
      return sendError(res, 409, "The final quotation amount is invalid.");
    }

    await connection.execute(
      `UPDATE quotations
       SET status = 'accepted',
           accepted_at = NOW()
       WHERE id = ?
         AND status = 'quoted'`,
      [item.quotation_id]
    );

    await connection.execute(
      `UPDATE orders
       SET subtotal = ?,
           tax_amount = ?,
           total_amount = ?,
           currency = ?,
           status = 'pending_payment'
       WHERE id = ? AND user_id = ?`,
      [
        quotedAmount,
        taxAmount,
        totalAmount,
        item.currency || "INR",
        item.order_id,
        userId
      ]
    );

    if (item.order_status !== "pending_payment") {
      await connection.execute(
        `INSERT INTO order_status_history
         (order_id, changed_by, old_status, new_status, note)
         VALUES (?, ?, ?, 'pending_payment', ?)`,
        [
          item.order_id,
          userId,
          item.order_status,
          `Customer accepted quotation ${item.quotation_number}. Order moved to pending payment.`
        ]
      );
    }

    if (notificationPreferences.inApp.orderUpdates) {
      await connection.execute(
        `INSERT INTO notifications
         (user_id, type, title, message, link_url)
         VALUES (?, ?, ?, ?, ?)`,
        [
          userId,
          "quotation_accepted",
          "Quotation accepted",
          `You accepted quotation ${item.quotation_number}. The agreed total is ${item.currency || "INR"} ${totalAmount.toFixed(2)}.`,
          `/customer/order-details.html?id=${item.order_id}`
        ]
      );
    }

    const adminNotificationPreferences = await getAdminNotificationPreferences(connection);
    const [admins] = await connection.execute(
      `SELECT id, full_name, email
       FROM users
       WHERE role = 'admin' AND status = 'active'`
    );

    const escapeHtml = (value) =>
      String(value || "").replace(/[&<>"']/g, (character) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[character]);

    // Queue the customer confirmation only when order-update emails are enabled.
    if (notificationPreferences.email.orderUpdates && item.customer_email) {
      const customerSubject = `Quotation ${item.quotation_number} accepted`;

      const customerText = [
        `Hello ${item.customer_name || "Customer"},`,
        "",
        `Your quotation ${item.quotation_number} has been accepted successfully.`,
        `Order reference: ${item.order_number}`,
        `Project: ${item.project_title || "Digital service"}`,
        `Agreed amount: ${item.currency || "INR"} ${totalAmount.toFixed(2)}`,
        "",
        "Your order is now pending payment.",
        "No payment has been recorded by this action.",
        "",
        "Please sign in to your Digital Goods Hub account to continue."
      ].join("\\n");

      const customerHtml = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#243047;line-height:1.6">
          <h2 style="color:#286bd1">Quotation accepted</h2>
          <p>Hello ${escapeHtml(item.customer_name || "Customer")},</p>
          <p>Your quotation has been accepted successfully.</p>
          <p>
            <strong>Quotation:</strong> ${escapeHtml(item.quotation_number)}<br>
            <strong>Order reference:</strong> ${escapeHtml(item.order_number)}<br>
            <strong>Project:</strong> ${escapeHtml(item.project_title || "Digital service")}<br>
            <strong>Agreed amount:</strong> ${escapeHtml(item.currency || "INR")} ${totalAmount.toFixed(2)}
          </p>
          <p>Your order is now pending payment.</p>
          <p>No payment has been recorded by this action.</p>
          <p>Please sign in to your Digital Goods Hub account to continue.</p>
          <p>Regards,<br><strong>Digital Goods Hub Team</strong></p>
        </div>
      `;

      await connection.execute(
        `INSERT INTO email_outbox
         (event_key, event_type, order_id, recipient_email,
          subject, text_body, html_body)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE event_key = event_key`,
        [
          `quotation-accepted:${item.quotation_id}:customer`,
          "quotation.accepted_customer",
          item.order_id,
          item.customer_email,
          customerSubject,
          customerText,
          customerHtml
        ]
      );
    }

    for (const admin of admins) {
      if (!adminNotificationPreferences.quotations) continue;
      await connection.execute(
        `INSERT INTO notifications
         (user_id, type, title, message, link_url)
         VALUES (?, ?, ?, ?, ?)`,
        [
          admin.id,
          "quotation_accepted",
          "Customer accepted quotation",
          `${item.quotation_number} for order ${item.order_number} has been accepted.`,
          "/admin/admin-orders.html"
        ]
      );

      const subject = `Quotation accepted: ${item.quotation_number}`;

      const textBody = [
        `Hello ${admin.full_name},`,
        "",
        `The customer has accepted quotation ${item.quotation_number}.`,
        `Order: ${item.order_number}`,
        `Project: ${item.project_title}`,
        `Agreed amount: ${item.currency || "INR"} ${totalAmount.toFixed(2)}`,
        "",
        "The order is now pending payment.",
        "No payment has been recorded by this action."
      ].join("\n");

      const htmlBody = `
        <p>Hello ${escapeHtml(admin.full_name)},</p>
        <p>The customer has accepted quotation
        <strong>${escapeHtml(item.quotation_number)}</strong>.</p>
        <p>
          <strong>Order:</strong> ${escapeHtml(item.order_number)}<br>
          <strong>Project:</strong> ${escapeHtml(item.project_title)}<br>
          <strong>Agreed amount:</strong>
          ${escapeHtml(item.currency || "INR")} ${totalAmount.toFixed(2)}
        </p>
        <p>The order is now pending payment.</p>
        <p>No payment has been recorded by this action.</p>
      `;

      await connection.execute(
        `INSERT INTO email_outbox
         (event_key, event_type, order_id, recipient_email,
          subject, text_body, html_body)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE event_key = event_key`,
        [
          `quotation-accepted:${item.quotation_id}:admin:${admin.id}`,
          "quotation.accepted_admin",
          item.order_id,
          admin.email,
          subject,
          textBody,
          htmlBody
        ]
      );
    }

    await connection.commit();

    return res.status(200).json({
      success: true,
      message: "Quotation accepted successfully. Your order is now pending payment.",
      order: {
        id: item.order_id,
        status: "pending_payment",
        paymentStatus: item.payment_status,
        agreedAmount: totalAmount,
        currency: item.currency || "INR"
      }
    });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
}

async function projects(req,res,next){
  try{
    const [rows]=await db.execute(
      `SELECT id,order_number,project_title,service_name_snapshot,status,description,updated_at
       FROM orders WHERE user_id=? AND status IN ('confirmed','in_progress','on_hold','completed')
       ORDER BY updated_at DESC`,[customerId(req)]);
    res.json({projects:rows.map(o=>({id:o.id,title:o.project_title,category:o.service_name_snapshot,status:o.status,description:o.description,updatedAt:o.updated_at,orderReference:o.order_number}))});
  }catch(e){next(e);}
}

async function invoices(req,res,next){
  try{
    const [rows]=await db.execute(
      `SELECT i.id,i.invoice_number,i.order_id,i.subtotal,i.discount_amount,i.tax_amount,i.total_amount,i.currency,i.status,i.issued_at,i.due_at,i.invoice_file_key,o.order_number,o.project_title
       FROM invoices i JOIN orders o ON o.id=i.order_id
       WHERE i.user_id=? AND o.user_id=? AND i.status <> 'cancelled'
       ORDER BY i.created_at DESC`,[customerId(req),customerId(req)]);
    res.json({invoices:rows.map(i=>({
      id:i.id,invoiceNumber:i.invoice_number,orderReference:i.order_number,
      description:i.project_title,amount:Number(i.total_amount),currency:i.currency,status:i.status,
      issuedAt:i.issued_at,dueAt:i.due_at,downloadUrl:i.invoice_file_key?`/api/customer/invoices/${i.id}/download`:null
    }))});
  }catch(e){next(e);}
}

async function upiInstructions(req, res, next) {
  try {
    const parsedId = idSchema.safeParse(req.params.orderId);
    if (!parsedId.success) {
      return sendError(res, 400, "Invalid order reference.");
    }

    const vpa = String(process.env.UPI_VPA || "").trim();
    const payeeName = String(process.env.UPI_PAYEE_NAME || "").trim();

    if (!/^[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}$/.test(vpa) || !payeeName) {
      return sendError(res, 503, "UPI payment is not configured. Please contact support.");
    }

    const userId = customerId(req);

    const [orders] = await db.execute(
      `SELECT id, order_number, total_amount, currency, status
       FROM orders
       WHERE id = ? AND user_id = ?
       LIMIT 1`,
      [parsedId.data, userId]
    );

    if (!orders.length) {
      return sendError(res, 404, "Order not found.");
    }

    const order = orders[0];

    if (order.currency !== "INR" ||
        !["pending_payment", "in_progress"].includes(order.status)) {
      return sendError(res, 409, "This order is not eligible for UPI payment.");
    }

    const [totals] = await db.execute(
      `SELECT
         COALESCE(SUM(
           CASE
             WHEN p.status IN ('captured','partially_refunded','refunded')
             THEN GREATEST(
               p.amount - COALESCE((
                 SELECT SUM(r.amount)
                 FROM refunds r
                 WHERE r.payment_id = p.id
                   AND r.status = 'processed'
               ), 0),
               0
             )
             ELSE 0
           END
         ), 0) AS paid_amount,
         COALESCE(SUM(
           CASE
             WHEN p.provider = 'manual' AND p.status IN ('created','pending')
             THEN p.amount
             ELSE 0
           END
         ), 0) AS pending_amount
       FROM payments p
       WHERE p.order_id = ? AND p.user_id = ?`,
      [order.id, userId]
    );

    const totalCents = Math.round(Number(order.total_amount) * 100);
    const paidCents = Math.round(Number(totals[0].paid_amount || 0) * 100);
    const pendingCents = Math.round(Number(totals[0].pending_amount || 0) * 100);

    const dueCents = Math.max(0, totalCents - paidCents);
    const payableCents = Math.max(0, dueCents - pendingCents);

    const upiUri = payableCents > 0
      ? "upi://pay?" + new URLSearchParams({
          pa: vpa,
          pn: payeeName,
          am: (payableCents / 100).toFixed(2),
          cu: "INR",
          tn: "Order " + order.order_number
        }).toString()
      : null;

    return res.json({
      success: true,
      payment: {
        orderId: order.id,
        orderReference: order.order_number,
        currency: "INR",
        totalAmount: totalCents / 100,
        amountPaid: paidCents / 100,
        amountPendingVerification: pendingCents / 100,
        amountDue: dueCents / 100,
        payableNow: payableCents / 100,
        upiId: vpa,
        payeeName,
        upiUri,
        verification: "manual"
      }
    });
  } catch (error) {
    next(error);
  }
}

async function submitUpiPayment(req, res, next) {
  let connection;

  try {
    const parsedId = idSchema.safeParse(req.params.orderId);
    if (!parsedId.success) {
      return sendError(res, 400, "Invalid order reference.");
    }

    const utr = String(req.body?.utr || "").trim().toUpperCase();
    const amountText = String(req.body?.amount ?? "").trim();

    if (!/^[A-Z0-9]{8,35}$/.test(utr)) {
      return sendError(res, 400, "Enter a valid UPI transaction reference.");
    }

    if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(amountText)) {
      return sendError(res, 400, "Enter a valid amount with up to two decimal places.");
    }

    const amountCents = Math.round(Number(amountText) * 100);

    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      return sendError(res, 400, "Payment amount must be greater than zero.");
    }

    connection = await db.getConnection();
    await connection.beginTransaction();

    const userId = customerId(req);

    const [orders] = await connection.execute(
      `SELECT id, order_number, total_amount, currency, status
       FROM orders
       WHERE id = ? AND user_id = ?
       FOR UPDATE`,
      [parsedId.data, userId]
    );

    if (!orders.length) {
      await connection.rollback();
      return sendError(res, 404, "Order not found.");
    }

    const order = orders[0];

    if (order.currency !== "INR" ||
        !["pending_payment", "in_progress"].includes(order.status)) {
      await connection.rollback();
      return sendError(res, 409, "This order is not eligible for UPI payment.");
    }

    const [duplicates] = await connection.execute(
      `SELECT id
       FROM payments
       WHERE provider = 'manual'
         AND provider_payment_id = ?
       LIMIT 1`,
      [utr]
    );

    if (duplicates.length) {
      await connection.rollback();
      return sendError(res, 409, "This UPI transaction reference has already been submitted.");
    }

    const [totals] = await connection.execute(
      `SELECT
         COALESCE(SUM(
           CASE
             WHEN p.status IN ('captured','partially_refunded','refunded')
             THEN GREATEST(
               p.amount - COALESCE((
                 SELECT SUM(r.amount)
                 FROM refunds r
                 WHERE r.payment_id = p.id
                   AND r.status = 'processed'
               ), 0),
               0
             )
             ELSE 0
           END
         ), 0) AS paid_amount,
         COALESCE(SUM(
           CASE
             WHEN p.provider = 'manual' AND p.status IN ('created','pending')
             THEN p.amount
             ELSE 0
           END
         ), 0) AS pending_amount
       FROM payments p
       WHERE p.order_id = ? AND p.user_id = ?`,
      [order.id, userId]
    );

    const totalCents = Math.round(Number(order.total_amount) * 100);
    const paidCents = Math.round(Number(totals[0].paid_amount || 0) * 100);
    const pendingCents = Math.round(Number(totals[0].pending_amount || 0) * 100);

    const availableCents = Math.max(
      0,
      totalCents - paidCents - pendingCents
    );

    if (amountCents > availableCents) {
      await connection.rollback();
      return sendError(
        res,
        409,
        "Amount exceeds the remaining payable balance of Rs. " +
          (availableCents / 100).toFixed(2) + "."
      );
    }

    const paymentNumber =
      "DGH-UPI-" +
      new Date().toISOString().slice(0, 10).replace(/-/g, "") +
      "-" +
      crypto.randomBytes(4).toString("hex").toUpperCase();

    const [result] = await connection.execute(
      `INSERT INTO payments (
         payment_number,
         order_id,
         user_id,
         provider,
         provider_payment_id,
         amount,
         currency,
         status,
         payment_method
       )
       VALUES (?, ?, ?, 'manual', ?, ?, 'INR', 'pending', 'upi')`,
      [
        paymentNumber,
        order.id,
        userId,
        utr,
        (amountCents / 100).toFixed(2)
      ]
    );

    await connection.commit();

    return res.status(201).json({
      success: true,
      message: "UPI payment submitted. Confirmation is pending administrator verification.",
      payment: {
        id: result.insertId,
        paymentReference: paymentNumber,
        orderReference: order.order_number,
        utr,
        amount: amountCents / 100,
        currency: "INR",
        status: "pending"
      }
    });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (_) {}
    }

    if (error.code === "ER_DUP_ENTRY") {
      return sendError(res, 409, "This UPI transaction reference has already been submitted.");
    }

    return next(error);
  } finally {
    if (connection) connection.release();
  }
}
async function payments(req, res, next) {
  try {
    const userId = customerId(req);

    const [rows] = await db.execute(
      `SELECT
         p.id,
         p.payment_number,
         p.amount,
         p.currency,
         p.status,
         p.payment_method,
         p.provider,
         p.created_at,
         (
           SELECT i.invoice_number
           FROM invoices i
           WHERE i.order_id = p.order_id
             AND i.user_id = p.user_id
           LIMIT 1
         ) AS invoice_number,
         o.order_number
       FROM payments p
       INNER JOIN orders o
         ON o.id = p.order_id
        AND o.user_id = p.user_id
       WHERE p.user_id = ?
       ORDER BY p.created_at DESC, p.id DESC`,
      [userId]
    );

    const [refundRows] = await db.execute(
      `SELECT
         r.id,
         r.refund_number,
         r.amount,
         r.currency,
         r.reason,
         r.status,
         r.provider_refund_id,
         r.created_at,
         r.processed_at,
         p.payment_number,
         o.order_number,
         (
           SELECT i.invoice_number
           FROM invoices i
           WHERE i.order_id = r.order_id
             AND i.user_id = r.user_id
           LIMIT 1
         ) AS invoice_number
       FROM refunds r
       INNER JOIN payments p
         ON p.id = r.payment_id
        AND p.user_id = r.user_id
       INNER JOIN orders o
         ON o.id = r.order_id
        AND o.user_id = r.user_id
       WHERE r.user_id = ?
       ORDER BY r.created_at DESC, r.id DESC`,
      [userId]
    );

    res.json({
      transactions: rows.map((payment) => ({
        id: payment.id,
        transactionId: payment.payment_number,
        invoiceNumber: payment.invoice_number || null,
        orderReference: payment.order_number,
        createdAt: payment.created_at,
        method: payment.payment_method || payment.provider,
        status:
          payment.status === "captured"
            ? "paid"
            : ["created", "pending", "authorized"].includes(payment.status)
              ? "pending"
              : payment.status,
        amount: Number(payment.amount),
        currency: payment.currency
      })),
      refunds: refundRows.map((refund) => ({
        id: refund.id,
        refundNumber: refund.refund_number,
        paymentReference: refund.payment_number,
        invoiceNumber: refund.invoice_number || null,
        orderReference: refund.order_number,
        amount: Number(refund.amount),
        currency: refund.currency,
        reason: refund.reason || null,
        status: refund.status,
        providerRefundId: refund.provider_refund_id || null,
        createdAt: refund.created_at,
        processedAt: refund.processed_at
      }))
    });
  } catch (error) {
    next(error);
  }
}

async function requestRefund(req, res, next) {
  let connection;

  const userId = customerId(req);
  const paymentId = Number(req.params.paymentId);
  const amount = Number(req.body?.amount);
  const reason = String(req.body?.reason || "").trim();

  if (!Number.isSafeInteger(paymentId) || paymentId <= 0) {
    return sendError(res, 400, "Invalid payment reference.");
  }

  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001
  ) {
    return sendError(
      res,
      400,
      "Enter a valid refund amount with up to two decimal places."
    );
  }

  if (!reason || reason.length > 500) {
    return sendError(
      res,
      400,
      "A refund reason is required (maximum 500 characters)."
    );
  }

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [paymentRows] = await connection.execute(
      `SELECT id, order_id, amount, currency, status
       FROM payments
       WHERE id = ? AND user_id = ?
       FOR UPDATE`,
      [paymentId, userId]
    );

    const payment = paymentRows[0];

    if (!payment) {
      await connection.rollback();
      return sendError(res, 404, "Payment not found.");
    }

    if (!["captured", "partially_refunded"].includes(payment.status)) {
      await connection.rollback();
      return sendError(
        res,
        409,
        "A refund can only be requested for a successful payment with a remaining refundable balance."
      );
    }

    const [reservedRows] = await connection.execute(
      `SELECT COALESCE(SUM(amount), 0) AS reserved
       FROM refunds
       WHERE payment_id = ?
         AND status IN ('requested', 'pending', 'processed')`,
      [paymentId]
    );

    const paymentCents = Math.round(Number(payment.amount) * 100);
    const reservedCents = Math.round(
      Number(reservedRows[0]?.reserved || 0) * 100
    );
    const requestedCents = Math.round(amount * 100);
    const refundableCents = paymentCents - reservedCents;

    if (requestedCents > refundableCents) {
      await connection.rollback();
      return sendError(
        res,
        409,
        `The requested amount exceeds the remaining refundable balance of ${(Math.max(0, refundableCents) / 100).toFixed(2)} ${payment.currency}.`
      );
    }

    const refundNumber =
      "RFD-" +
      Date.now() +
      "-" +
      crypto.randomBytes(4).toString("hex").toUpperCase();

    await connection.execute(
      `INSERT INTO refunds (
         refund_number,
         payment_id,
         order_id,
         user_id,
         amount,
         currency,
         reason,
         status,
         requested_by
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?)`,
      [
        refundNumber,
        payment.id,
        payment.order_id,
        userId,
        amount.toFixed(2),
        payment.currency,
        reason,
        userId
      ]
    );

    const [customerRows] = await connection.execute(
      `SELECT
         u.full_name AS customer_name,
         u.email AS customer_email,
         o.order_number,
         o.project_title
       FROM orders o
       INNER JOIN users u ON u.id = o.user_id
       WHERE o.id = ? AND o.user_id = ?
       LIMIT 1`,
      [payment.order_id, userId]
    );

    const customer = customerRows[0];

    if (!customer || !customer.customer_email) {
      await connection.rollback();
      return sendError(
        res,
        409,
        "Your refund request could not be saved because your account email address is unavailable."
      );
    }

    const notificationPreferences = await getNotificationPreferences(connection, userId);

    const escapeRefundEmailHtml = (value) =>
      String(value ?? "").replace(/[&<>"']/g, (character) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[character]);

    const amountText = `${amount.toFixed(2)} ${payment.currency}`;
    const subject = `Refund request received: ${refundNumber}`;

    const textBody = [
      `Hello ${customer.customer_name || "Customer"},`,
      "",
      "We have received your refund request. It is waiting for admin review.",
      `Refund reference: ${refundNumber}`,
      `Order reference: ${customer.order_number}`,
      `Project: ${customer.project_title || "Digital service"}`,
      `Amount: ${amountText}`,
      `Reason: ${reason}`,
      "Current status: Requested",
      "",
      "You can sign in to your customer account to view the refund status.",
      "Please do not treat this confirmation as proof that money has been transferred."
    ].join("\n");

    const htmlBody = `
      <p>Hello ${escapeRefundEmailHtml(customer.customer_name || "Customer")},</p>
      <p>We have received your refund request. It is waiting for admin review.</p>
      <ul>
        <li><strong>Refund reference:</strong> ${escapeRefundEmailHtml(refundNumber)}</li>
        <li><strong>Order reference:</strong> ${escapeRefundEmailHtml(customer.order_number)}</li>
        <li><strong>Project:</strong> ${escapeRefundEmailHtml(customer.project_title || "Digital service")}</li>
        <li><strong>Amount:</strong> ${escapeRefundEmailHtml(amountText)}</li>
        <li><strong>Reason:</strong> ${escapeRefundEmailHtml(reason)}</li>
        <li><strong>Current status:</strong> Requested</li>
      </ul>
      <p>You can sign in to your customer account to view the refund status.</p>
      <p>This confirmation does not mean that money has been transferred.</p>
    `;

    if (notificationPreferences.email.paymentUpdates) {
      await connection.execute(
        `INSERT INTO email_outbox
           (event_key, event_type, order_id, recipient_email,
            subject, text_body, html_body)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE event_key = event_key`,
        [
          `refund-requested:${refundNumber}:customer`,
          "payment.refund_requested_customer",
          payment.order_id,
          customer.customer_email,
          subject,
          textBody,
          htmlBody
        ]
      );
    }
    const adminNotificationPreferences = await getAdminNotificationPreferences(connection);
    const [activeAdmins] = await connection.execute(
      `SELECT id, full_name, email
       FROM users
       WHERE role = 'admin' AND status = 'active'`
    );

    for (const admin of activeAdmins) {
      if (!adminNotificationPreferences.payments) continue;
      await connection.execute(
        `INSERT INTO notifications
           (user_id, type, title, message, link_url)
         VALUES (?, ?, ?, ?, ?)`,
        [
          admin.id,
          "refund_requested",
          "New refund request",
          `${customer.customer_name || "A customer"} requested a refund of ${amountText} for order ${customer.order_number} (reference ${refundNumber}).`,
          "/admin/admin-payments.html"
        ]
      );

      if (!admin.email) continue;

      const adminSubject = `Refund request requires review: ${refundNumber}`;

      const adminText = [
        `Hello ${admin.full_name || "Admin"},`,
        "",
        "A customer has submitted a new refund request.",
        "",
        `Refund reference: ${refundNumber}`,
        `Order reference: ${customer.order_number}`,
        `Project: ${customer.project_title || "Digital service"}`,
        `Customer: ${customer.customer_name || "Customer"}`,
        `Customer email: ${customer.customer_email}`,
        `Amount: ${amountText}`,
        `Reason: ${reason}`,
        "Refund status: requested",
        "",
        "Please sign in to the administrator panel to review this request.",
        "No refund transfer has been initiated by this notification.",
        "",
        "Digital Goods Hub Automated Notifications"
      ].join("\n");

      const adminHtml = `
        <div style="margin:0;padding:32px 12px;background:#f3f6fb;font-family:Arial,sans-serif;color:#172033;">
          <div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e5eaf2;border-radius:16px;overflow:hidden;">
            <div style="padding:28px 32px;background:#142b52;color:#ffffff;">
              <div style="font-size:13px;letter-spacing:2px;font-weight:bold;color:#b9d2ff;">DIGITAL GOODS HUB</div>
              <h1 style="margin:18px 0 8px;font-size:25px;">New refund request</h1>
              <p style="margin:0;color:#d8e5fa;font-size:14px;">A customer refund request needs your review.</p>
            </div>
            <div style="padding:30px 32px;">
              <p>Hello <strong>${escapeRefundEmailHtml(admin.full_name || "Admin")}</strong>,</p>
              <div style="padding:18px;background:#f5f8fd;border:1px solid #e4ebf5;border-radius:12px;">
                <p style="font-size:14px;line-height:1.9;">
                  <strong>Refund reference:</strong> ${escapeRefundEmailHtml(refundNumber)}<br>
                  <strong>Order reference:</strong> ${escapeRefundEmailHtml(customer.order_number)}<br>
                  <strong>Project:</strong> ${escapeRefundEmailHtml(customer.project_title || "Digital service")}<br>
                  <strong>Customer:</strong> ${escapeRefundEmailHtml(customer.customer_name || "Customer")}<br>
                  <strong>Customer email:</strong> ${escapeRefundEmailHtml(customer.customer_email)}<br>
                  <strong>Amount:</strong> ${escapeRefundEmailHtml(amountText)}<br>
                  <strong>Reason:</strong> ${escapeRefundEmailHtml(reason)}
                </p>
              </div>
              <p style="margin-top:22px;font-size:13px;color:#526078;">Refund status: <strong>Requested</strong></p>
              <p style="font-size:14px;">Please sign in to the administrator panel to review this request.</p>
              <p style="font-size:13px;color:#65728a;">No refund transfer has been initiated by this notification.</p>
            </div>
            <div style="padding:18px 32px;background:#f7f9fc;border-top:1px solid #e8edf4;font-size:11px;color:#8792a5;">Automated administrator notification. Please do not reply to this email.</div>
          </div>
        </div>
      `;

      await connection.execute(
        `INSERT INTO email_outbox
           (event_key, event_type, order_id, recipient_email,
            subject, text_body, html_body)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE event_key = event_key`,
        [
          `refund-requested-admin:${refundNumber}:${admin.id}`,
          "payment.refund_requested_admin",
          payment.order_id,
          admin.email,
          adminSubject,
          adminText,
          adminHtml
        ]
      );
    }
    await connection.commit();

    return res.status(201).json({
      success: true,
      message: "Your refund request has been submitted for admin review.",
      refundNumber,
      status: "requested"
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (_) {}
    }

    return next(error);
  } finally {
    if (connection) connection.release();
  }
}
async function pendingPayments(req, res, next) {
  try {
    const userId = customerId(req);

    const [rows] = await db.execute(
      `SELECT
         i.id,
         i.invoice_number,
         i.total_amount,
         i.currency,
         i.status,
         o.order_number,
         o.project_title,
         COALESCE(
           (
             SELECT SUM(
               CASE
                 WHEN p.status IN ('captured','partially_refunded','refunded')
                 THEN GREATEST(
                   p.amount - COALESCE((
                     SELECT SUM(r.amount)
                     FROM refunds r
                     WHERE r.payment_id = p.id
                       AND r.status = 'processed'
                   ), 0),
                   0
                 )
                 ELSE 0
               END
             )
             FROM payments p
             WHERE p.order_id = o.id
               AND p.user_id = i.user_id
           ),
           0
         ) AS paid
       FROM invoices i
       INNER JOIN orders o
         ON o.id = i.order_id
        AND o.user_id = i.user_id
       WHERE i.user_id = ?
         AND i.status = 'issued'
       ORDER BY i.created_at DESC, i.id DESC`,
      [userId]
    );

    const invoicesDue = rows
      .map((invoice) => {
        const totalAmount = Number(invoice.total_amount);
        const amountPaid = Number(invoice.paid || 0);

        return {
          id: invoice.id,
          title: invoice.project_title,
          invoiceNumber: invoice.invoice_number,
          orderReference: invoice.order_number,
          totalAmount,
          amountPaid,
          amountDue: Math.max(0, totalAmount - amountPaid),
          currency: invoice.currency
        };
      })
      .filter((invoice) => invoice.amountDue > 0);

    res.json({ invoices: invoicesDue });
  } catch (error) {
    next(error);
  }
}
async function files(req,res,next){
  try{
    const [rows]=await db.execute(
      `SELECT f.id,f.original_filename,f.mime_type,f.file_size,f.file_category,f.created_at,o.order_number,o.project_title
       FROM customer_files f JOIN orders o ON o.id=f.order_id
       WHERE o.user_id=? AND f.visibility='customer_and_admin' AND f.status='active'
       ORDER BY f.created_at DESC`,[customerId(req)]);
    res.json({files:rows.map(f=>({id:f.id,fileName:f.original_filename,mimeType:f.mime_type,sizeBytes:Number(f.file_size),extension:path.extname(f.original_filename).slice(1).toUpperCase(),createdAt:f.created_at,orderReference:f.order_number,projectName:f.project_title,downloadAvailable:true,downloadUrl:`/api/customer/files/${f.id}/download`})),customer:{name:req.session.user.fullName}});
  }catch(e){next(e);}
}

async function downloadFile(req,res,next){
  const id=idSchema.safeParse(req.params.id);
  if(!id.success)return sendError(res,404,"File not found.");
  try{
    const [rows]=await db.execute(
      `SELECT f.storage_key,f.original_filename,f.mime_type
       FROM customer_files f JOIN orders o ON o.id=f.order_id
       WHERE f.id=? AND o.user_id=? AND f.visibility='customer_and_admin' AND f.status='active' LIMIT 1`,
      [id.data,customerId(req)]);
    if(!rows.length)return sendError(res,404,"File not found.");
    const storageRoot=path.resolve(__dirname,"../../storage");
    const target=path.resolve(storageRoot,rows[0].storage_key);
    if(!target.startsWith(storageRoot+path.sep))return sendError(res,404,"File not found.");
    if(!fs.existsSync(target)||!fs.statSync(target).isFile())return sendError(res,404,"File is not currently available.");
    res.setHeader("Content-Type",rows[0].mime_type||"application/octet-stream");
    res.setHeader("Content-Disposition",`attachment; filename*=UTF-8''${encodeURIComponent(path.basename(rows[0].original_filename))}`);
    res.setHeader("X-Content-Type-Options","nosniff");
    fs.createReadStream(target).pipe(res);
  }catch(e){next(e);}
}

async function downloadInvoice(req,res,next){
  const id=idSchema.safeParse(req.params.id);
  if(!id.success)return sendError(res,404,"Invoice not found.");
  try{
    const [rows]=await db.execute(
      `SELECT i.invoice_file_key FROM invoices i JOIN orders o ON o.id=i.order_id
       WHERE i.id=? AND i.user_id=? AND o.user_id=? AND i.status='issued' LIMIT 1`,
      [id.data,customerId(req),customerId(req)]);
    if(!rows.length||!rows[0].invoice_file_key)return sendError(res,404,"Invoice file not available.");
    const storageRoot=path.resolve(__dirname,"../../storage");
    const target=path.resolve(storageRoot,rows[0].invoice_file_key);
    if(!target.startsWith(storageRoot+path.sep)||!fs.existsSync(target)||!fs.statSync(target).isFile())return sendError(res,404,"Invoice file not available.");
    res.download(target,`invoice-${id.data}.pdf`);
  }catch(e){next(e);}
}

async function conversations(req, res, next) {
  try {
    const userId = customerId(req);

    const [rows] = await db.execute(
      `SELECT
         o.id,
         o.order_number,
         o.project_title,
         (
           SELECT MAX(m.created_at)
           FROM order_messages m
           WHERE m.order_id = o.id
             AND m.is_internal = 0
             AND m.deleted_at IS NULL
         ) AS last_message,
         (
           SELECT m2.message
           FROM order_messages m2
           WHERE m2.order_id = o.id
             AND m2.is_internal = 0
             AND m2.deleted_at IS NULL
           ORDER BY m2.id DESC
           LIMIT 1
         ) AS last_body,
         (
           SELECT COUNT(*)
           FROM order_messages incoming
           LEFT JOIN order_message_reads mr
             ON mr.order_id = incoming.order_id
            AND mr.user_id = ?
           WHERE incoming.order_id = o.id
             AND incoming.sender_user_id <> ?
             AND incoming.is_internal = 0
             AND incoming.deleted_at IS NULL
             AND incoming.id > COALESCE(mr.last_read_message_id, 0)
         ) AS unread_count
       FROM orders o
       WHERE o.user_id = ?
       ORDER BY COALESCE(
         (
           SELECT MAX(m3.created_at)
           FROM order_messages m3
           WHERE m3.order_id = o.id
             AND m3.is_internal = 0
             AND m3.deleted_at IS NULL
         ),
         o.created_at
       ) DESC`,
      [userId, userId, userId]
    );

    const [orderRows] = await db.execute(
      `SELECT id, order_number
       FROM orders
       WHERE user_id = ?
       ORDER BY created_at DESC`,
      [userId]
    );

    res.json({
      conversations: rows.map((order) => ({
        id: order.id,
        subject: order.project_title,
        lastMessage: order.last_body || "No messages yet",
        orderReference: order.order_number,
        unreadCount: Number(order.unread_count || 0),
        updatedAt: order.last_message || null
      })),
      customer: {
        name: req.session.user.fullName
      },
      orders: orderRows.map((order) => ({
        id: order.id,
        orderReference: order.order_number
      }))
    });
  } catch (error) {
    next(error);
  }
}
async function messages(req, res, next) {
  const id = idSchema.safeParse(req.params.id);

  if (!id.success) {
    return sendError(res, 404, "Conversation not found.");
  }

  const beforeIdValue = req.query.beforeId;
  let beforeId = null;

  if (beforeIdValue !== undefined) {
    const beforeIdText = String(beforeIdValue);

    if (!/^[1-9]\d*$/.test(beforeIdText)) {
      return sendError(res, 400, "Invalid message pagination cursor.");
    }

    beforeId = Number(beforeIdText);

    if (!Number.isSafeInteger(beforeId) || beforeId <= 0) {
      return sendError(res, 400, "Invalid message pagination cursor.");
    }
  }

  try {
    const userId = customerId(req);

    const [owned] = await db.execute(
      "SELECT id FROM orders WHERE id = ? AND user_id = ? LIMIT 1",
      [id.data, userId]
    );

    if (!owned.length) {
      return sendError(res, 404, "Conversation not found.");
    }

    const query = `
      SELECT
        m.id,
        m.message,
        m.sender_user_id,
        m.created_at,
        u.full_name
      FROM order_messages m
      INNER JOIN users u ON u.id = m.sender_user_id
      WHERE m.order_id = ?
        AND m.is_internal = 0
        AND m.deleted_at IS NULL
        ${beforeId !== null ? "AND m.id < ?" : ""}
      ORDER BY m.id DESC
      LIMIT 51
    `;

    const queryParams = beforeId !== null
      ? [id.data, beforeId]
      : [id.data];

    const [rows] = await db.execute(query, queryParams);

    const hasMoreOlder = rows.length > 50;

    if (hasMoreOlder) {
      rows.pop();
    }

    rows.reverse();

    const attachmentMap = new Map();

    if (rows.length) {
      const messageIds = rows.map(message => Number(message.id));
      const placeholders = messageIds.map(() => "?").join(",");

      const [attachmentRows] = await db.execute(
        `SELECT id, message_id, original_filename, mime_type, file_size
         FROM order_message_files
         WHERE message_id IN (${placeholders})
         ORDER BY id ASC`,
        messageIds
      );

      for (const file of attachmentRows) {
        const messageId = Number(file.message_id);

        if (!attachmentMap.has(messageId)) {
          attachmentMap.set(messageId, []);
        }

        attachmentMap.get(messageId).push({
          id: Number(file.id),
          originalFilename: file.original_filename,
          mimeType: file.mime_type,
          fileSize: Number(file.file_size),
          downloadUrl: `/api/customer/message-files/${Number(file.id)}/download`
        });
      }
    }

    // Only the latest page advances the customer's read pointer.
    if (beforeId === null && rows.length) {
      const latestVisibleMessageId = Number(rows[rows.length - 1].id);

      await db.execute(
        `INSERT INTO order_message_reads
           (order_id, user_id, last_read_message_id, read_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE
           last_read_message_id = GREATEST(
             last_read_message_id,
             VALUES(last_read_message_id)
           ),
           read_at = CURRENT_TIMESTAMP`,
        [id.data, userId, latestVisibleMessageId]
      );
    }

    const messages = rows.map((message) => ({
      id: message.id,
      body: message.message,
      senderType:
        Number(message.sender_user_id) === userId
          ? "customer"
          : "support",
      senderName:
        Number(message.sender_user_id) === userId
          ? "You"
          : message.full_name,
      createdAt: message.created_at,
      attachments: attachmentMap.get(Number(message.id)) || []
    }));

    res.json({
      messages,
      hasMoreOlder,
      nextBeforeId: hasMoreOlder && messages.length
        ? messages[0].id
        : null
    });
  } catch (error) {
    next(error);
  }
}


async function downloadMessageFile(req, res, next) {
  const id = idSchema.safeParse(req.params.id);

  if (!id.success) {
    return sendError(res, 404, "Attachment not found.");
  }

  try {
    const [rows] = await db.execute(
      `SELECT
          f.storage_key,
          f.original_filename,
          f.mime_type
       FROM order_message_files f
       INNER JOIN order_messages m ON m.id = f.message_id
       INNER JOIN orders o ON o.id = m.order_id
       WHERE f.id = ?
         AND o.user_id = ?
         AND m.is_internal = 0
         AND m.deleted_at IS NULL
       LIMIT 1`,
      [id.data, customerId(req)]
    );

    if (!rows.length) {
      return sendError(res, 404, "Attachment not found.");
    }

    let absolutePath;

    try {
      absolutePath = resolveMessageFilePath(rows[0].storage_key);
    } catch {
      return sendError(res, 404, "Attachment not found.");
    }

    try {
      const fileStat = await fs.promises.stat(absolutePath);
      if (!fileStat.isFile()) {
        return sendError(res, 404, "Attachment not found.");
      }
    } catch {
      return sendError(res, 404, "Attachment not found.");
    }

    res.setHeader("Content-Type", rows[0].mime_type);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");

    return res.download(
      absolutePath,
      safeMessageFilename(rows[0].original_filename),
      error => {
        if (error && !res.headersSent) {
          next(error);
        }
      }
    );
  } catch (error) {
    next(error);
  }
}
async function notifyAdminsAboutCustomerMessage(connection, order, messageId, messageBody) {
  const adminNotificationPreferences = await getAdminNotificationPreferences(connection);
  const [admins] = await connection.execute(
    `SELECT id, full_name, email
     FROM users
     WHERE role = 'admin' AND status = 'active'`
  );

  const escapeHtml = (value) => String(value || "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);

  const preview = String(messageBody || "").slice(0, 500);
  const link = `/admin/admin-support.html?order=${encodeURIComponent(order.id)}`;

  for (const admin of admins) {
    if (!adminNotificationPreferences.customers) continue;
    await connection.execute(
      `INSERT INTO notifications
         (user_id, type, title, message, link_url)
       VALUES (?, ?, ?, ?, ?)`,
      [
        admin.id,
        "support_new_message",
        "New customer support message",
        `${order.customer_name} sent a message about order ${order.order_number}.`,
        link
      ]
    );

    if (!admin.email) continue;

    const subject = `New customer message for order ${order.order_number}`;
    const textBody =
      `Hello ${admin.full_name || "Admin"},\n\n` +
      `${order.customer_name} sent a new support message.\n` +
      `Order: ${order.order_number}\n` +
      `Project: ${order.project_title}\n\n` +
      `${preview}\n\n` +
      `Open the admin support inbox to reply.`;

    const htmlBody =
      `<p>Hello ${escapeHtml(admin.full_name || "Admin")},</p>` +
      `<p><strong>${escapeHtml(order.customer_name)}</strong> sent a new support message.</p>` +
      `<p>Order: ${escapeHtml(order.order_number)}<br>` +
      `Project: ${escapeHtml(order.project_title)}</p>` +
      `<blockquote>${escapeHtml(preview).replace(/\n/g, "<br>")}</blockquote>` +
      `<p>Open the admin support inbox to reply.</p>`;

    await connection.execute(
      `INSERT INTO email_outbox
         (event_key, event_type, order_id, recipient_email,
          subject, text_body, html_body)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE event_key = event_key`,
      [
        `support-customer-${messageId}-admin-${admin.id}`,
        "support.message_received",
        order.id,
        admin.email,
        subject,
        textBody,
        htmlBody
      ]
    );
  }
}

async function createConversation(req, res, next) {
  const parsed = z.object({
    subject: z.string().trim().min(2).max(180).optional(),
    message: z.string().trim().min(1).max(5000),
    orderId: idSchema.nullable().optional()
  }).safeParse(req.body);

  if (!parsed.success) {
    return sendError(res, 400, "Select an order and enter a message.");
  }

  if (!parsed.data.orderId) {
    return sendError(res, 400, "Please select an existing order to start a conversation.");
  }

  let connection;
  let transactionStarted = false;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [orders] = await connection.execute(
      `SELECT
         o.id,
         o.order_number,
         o.project_title,
         o.user_id,
         u.full_name AS customer_name
       FROM orders o
       INNER JOIN users u ON u.id = o.user_id
       WHERE o.id = ? AND o.user_id = ?
       LIMIT 1
       FOR UPDATE`,
      [parsed.data.orderId, customerId(req)]
    );

    if (!orders.length) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 404, "Order not found.");
    }

    const order = orders[0];

    const [result] = await connection.execute(
      `INSERT INTO order_messages
         (order_id, sender_user_id, message, is_internal)
       VALUES (?, ?, ?, 0)`,
      [order.id, customerId(req), parsed.data.message]
    );

    const messageId = Number(result.insertId);

    await notifyAdminsAboutCustomerMessage(
      connection,
      order,
      messageId,
      parsed.data.message
    );

    await connection.commit();
    transactionStarted = false;

    return res.status(201).json({
      success: true,
      conversation: {
        id: order.id,
        messageId
      }
    });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Customer conversation rollback failed:", rollbackError.message);
      }
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
}

async function sendMessage(req, res, next) {
  const id = idSchema.safeParse(req.params.id);
  const parsed = z.object({
    body: z.string().trim().min(1).max(5000)
  }).safeParse(req.body);

  if (!id.success) {
    return sendError(res, 404, "Conversation not found.");
  }

  if (!parsed.success) {
    return sendError(res, 400, "Message cannot be empty and must be under 5,000 characters.");
  }

  let connection;
  let transactionStarted = false;
  const storedPaths = [];

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [orders] = await connection.execute(
      `SELECT
         o.id,
         o.order_number,
         o.project_title,
         o.user_id,
         u.full_name AS customer_name
       FROM orders o
       INNER JOIN users u ON u.id = o.user_id
       WHERE o.id = ? AND o.user_id = ?
       LIMIT 1
       FOR UPDATE`,
      [id.data, customerId(req)]
    );

    if (!orders.length) {
      await connection.rollback();
      transactionStarted = false;
      return sendError(res, 404, "Conversation not found.");
    }

    const order = orders[0];

    const [result] = await connection.execute(
      `INSERT INTO order_messages
         (order_id, sender_user_id, message, is_internal)
       VALUES (?, ?, ?, 0)`,
      [order.id, customerId(req), parsed.data.body]
    );

    const messageId = Number(result.insertId);

    const attachments = await storeMessageFiles(
      connection,
      messageId,
      customerId(req),
      req.files || [],
      storedPaths
    );

    await notifyAdminsAboutCustomerMessage(
      connection,
      order,
      messageId,
      parsed.data.body
    );

    await connection.commit();
    transactionStarted = false;

    return res.status(201).json({
      success: true,
      messageId,
      attachments
    });
  } catch (error) {
    await removeStoredMessageFiles(storedPaths);

    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Customer message rollback failed:", rollbackError.message);
      }
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
}


async function dashboardSummary(req,res,next){
  try{
    const uid=customerId(req);
    const [[orderCount],[projectCount],[paymentCount],[invoiceCount],[recentOrders],[recentProjects],[messageCount],[fileCount]] = await Promise.all([
      db.execute("SELECT COUNT(*) total FROM orders WHERE user_id=?",[uid]),
      db.execute("SELECT COUNT(*) total FROM orders WHERE user_id=? AND status IN ('confirmed','in_progress','on_hold','completed')",[uid]),
      db.execute("SELECT COALESCE(SUM(amount),0) total FROM payments WHERE user_id=? AND status='captured'",[uid]),
      db.execute("SELECT COUNT(*) total FROM invoices WHERE user_id=? AND status='issued'",[uid]),
      db.execute("SELECT id,order_number,project_title,status,created_at FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 3",[uid]),
      db.execute("SELECT id,project_title,status,updated_at FROM orders WHERE user_id=? AND status IN ('confirmed','in_progress','on_hold','completed') ORDER BY updated_at DESC LIMIT 3",[uid]),
      db.execute("SELECT COUNT(*) total FROM order_messages m JOIN orders o ON o.id=m.order_id WHERE o.user_id=? AND m.is_internal=0 AND m.deleted_at IS NULL",[uid]),
      db.execute("SELECT COUNT(*) total FROM customer_files f JOIN orders o ON o.id=f.order_id WHERE o.user_id=? AND f.visibility='customer_and_admin' AND f.status='active'",[uid])
    ]);
    res.json({
      counts:{orders:Number(orderCount[0].total),projects:Number(projectCount[0].total),payments:Number(paymentCount[0].total),invoices:Number(invoiceCount[0].total),messages:Number(messageCount[0].total),files:Number(fileCount[0].total)},
      recentOrders:recentOrders.map(o=>({id:o.id,reference:o.order_number,title:o.project_title,status:o.status,createdAt:o.created_at})),
      recentProjects:recentProjects.map(o=>({id:o.id,title:o.project_title,status:o.status,updatedAt:o.updated_at}))
    });
  }catch(e){next(e);}
}



async function markAllNotificationsRead(req, res, next) {
  try {
    const uid = customerId(req);

    const [result] = await db.execute(
      `UPDATE notifications
       SET read_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND read_at IS NULL`,
      [uid]
    );

    return res.json({
      success: true,
      markedCount: Number(result.affectedRows) || 0
    });
  } catch (error) {
    return next(error);
  }
}
async function markNotificationRead(req, res, next) {
  try {
    const uid = customerId(req);
    const notificationId = Number(req.params.notificationId);

    if (!Number.isSafeInteger(notificationId) || notificationId <= 0) {
      return sendError(res, 400, "Invalid notification reference.");
    }

    const [result] = await db.execute(
      `UPDATE notifications
       SET read_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_id = ? AND read_at IS NULL`,
      [notificationId, uid]
    );

    if (result.affectedRows === 0) {
      const [rows] = await db.execute(
        `SELECT id
         FROM notifications
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
        [notificationId, uid]
      );

      if (!rows.length) {
        return sendError(res, 404, "Notification not found.");
      }
    }

    return res.json({
      success: true,
      notificationId,
      isRead: true
    });
  } catch (error) {
    return next(error);
  }
}
async function notifications(req, res, next) {
  try {
    const uid = customerId(req);

    const [rows] = await db.execute(
      `SELECT id, type, title, message, link_url, read_at, created_at
       FROM notifications
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 100`,
      [uid]
    );

    const [unreadRows] = await db.execute(
      `SELECT COUNT(*) AS total
       FROM notifications
       WHERE user_id = ? AND read_at IS NULL`,
      [uid]
    );

    res.json({
      success: true,
      notifications: rows.map(n => ({
        id: n.id,
        type: n.type,
        title: n.title,
        message: n.message,
        link: n.link_url,
        isRead: n.read_at !== null,
        readAt: n.read_at,
        createdAt: n.created_at
      })),
      unreadCount: Number(unreadRows[0].total)
    });
  } catch (error) {
    next(error);
  }
}

async function createOrder(req, res, next) {
  const schema = z.object({
    packageId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    service: z.string().trim().min(2).max(150),
    serviceType: z.string().trim().max(150).optional().default(""),
    projectTitle: z.string().trim().min(3).max(120),
    description: z.string().trim().min(20).max(5000),
    projectType: z.string().trim().max(120).optional().default(""),
    businessName: z.string().trim().max(120).optional().default(""),
    budget: z.string().trim().max(100).optional().default(""),
    timeline: z.string().trim().max(100).optional().default(""),
    deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    phone: z.string().trim().max(20).optional().default(""),
    country: z.string().trim().max(80).optional().default("")
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, 400, "Please check your project details and try again.");
  }

  const p = parsed.data;
  const uploadedFiles = Array.isArray(req.files) ? req.files : [];

  if (uploadedFiles.length > 5) {
    return sendError(res, 400, "You can upload a maximum of 5 files.");
  }

  for (const file of uploadedFiles) {
    if (!getVerifiedCustomerMime(file)) {
      return sendError(
        res,
        400,
        "The file " + safeCustomerFilename(file.originalname) +
        " does not match an allowed file type."
      );
    }
  }

  if (p.deadline) {
    const date = new Date(p.deadline + "T00:00:00Z");
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== p.deadline) {
      return sendError(res, 400, "Please enter a valid completion date.");
    }
    if (p.deadline < new Date().toISOString().slice(0, 10)) {
      return sendError(res, 400, "Preferred completion date cannot be in the past.");
    }
  }

  let connection;
  const storedFilePaths = [];

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [users] = await connection.execute(
      `SELECT id, full_name, email, phone, country
       FROM users
       WHERE id = ? AND role = 'customer' AND status = 'active'
         AND email_verified_at IS NOT NULL
       LIMIT 1 FOR UPDATE`,
      [customerId(req)]
    );

    if (!users.length) {
      await connection.rollback();
      return sendError(res, 401, "Your account could not be verified. Please sign in again.");
    }

    const user = users[0];
    const notificationPreferences = await getNotificationPreferences(connection, user.id);

    let selectedPackage = null;
    let customQuoteRequested = false;
    let orderServiceId = null;
    let orderPackageId = null;
    let serviceNameSnapshot = p.service;
    let packageNameSnapshot = null;
    let orderCurrency = "INR";
    let orderSubtotal = "0.00";
    let orderTotal = "0.00";

    if (p.packageId !== undefined) {
      const [packageRows] = await connection.execute(
        `SELECT
           p.id,
           p.service_id,
           p.name AS package_name,
           p.price,
           p.currency,
           p.allow_custom_quote,
           s.name AS service_name
         FROM service_packages p
         INNER JOIN services s ON s.id = p.service_id
         INNER JOIN service_categories c ON c.id = s.category_id
         WHERE p.id = ?
           AND p.status = 'published'
           AND p.is_active = 1
           AND s.status = 'published'
           AND c.status = 'active'
         LIMIT 1
         FOR UPDATE`,
        [p.packageId]
      );

      if (!packageRows.length) {
        await connection.rollback();
        return sendError(
          res,
          400,
          "The selected package is unavailable. Please choose an available package."
        );
      }

      selectedPackage = packageRows[0];
      customQuoteRequested = Number(selectedPackage.allow_custom_quote) === 1;

      if (selectedPackage.currency !== "INR") {
        await connection.rollback();
        return sendError(
          res,
          400,
          "The selected package cannot currently be ordered online."
        );
      }

      orderServiceId = selectedPackage.service_id;
      orderPackageId = selectedPackage.id;
      serviceNameSnapshot = selectedPackage.service_name;
      packageNameSnapshot = selectedPackage.package_name;
      orderCurrency = selectedPackage.currency;

      if (Number(selectedPackage.allow_custom_quote) !== 1) {
        orderSubtotal = selectedPackage.price;
        orderTotal = selectedPackage.price;
      }
    }

    const orderNumber =
      "DGH-" +
      new Date().toISOString().slice(0, 10).replaceAll("-", "") +
      "-" +
      require("crypto").randomBytes(4).toString("hex").toUpperCase();

    const [orderResult] = await connection.execute(
      `INSERT INTO orders (
        order_number, user_id, service_id, package_id,
        service_name_snapshot, package_name_snapshot,
        project_title, description, currency,
        subtotal, discount_amount, tax_amount, total_amount,
        status, payment_status, deadline
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, 0.00, ?,
                'pending_review', 'pending', ?)`,
      [
        orderNumber,
        user.id,
        orderServiceId,
        orderPackageId,
        serviceNameSnapshot,
        packageNameSnapshot,
        p.projectTitle,
        p.description,
        orderCurrency,
        orderSubtotal,
        orderTotal,
        p.deadline || null
      ]
    );

    const orderId = orderResult.insertId;

    let quotationId = null;
    let quotationNumber = null;

    if (customQuoteRequested) {
      quotationNumber =
        "DGH-Q-" +
        new Date().toISOString().slice(0, 10).replaceAll("-", "") +
        "-" +
        crypto.randomBytes(4).toString("hex").toUpperCase();

      const [quotationResult] = await connection.execute(
        `INSERT INTO quotations (
          quotation_number,
          user_id,
          service_id,
          customer_name,
          customer_email,
          customer_phone,
          project_title,
          service_requested,
          project_type,
          pages_or_quantity,
          description,
          budget_range,
          preferred_timeline,
          contact_method,
          currency,
          status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'email', 'INR', 'new')`,
        [
          quotationNumber,
          user.id,
          orderServiceId,
          user.full_name,
          user.email,
          p.phone || user.phone || null,
          p.projectTitle,
          serviceNameSnapshot,
          p.projectType || null,
          p.serviceType || null,
          p.description,
          p.budget || null,
          p.timeline || null
        ]
      );

      quotationId = quotationResult.insertId;

      await connection.execute(
        `UPDATE orders
         SET quotation_id = ?
         WHERE id = ? AND user_id = ?`,
        [quotationId, orderId, user.id]
      );
    }

    if (uploadedFiles.length > 0) {
      const customerStorageDirectory = path.resolve(
        __dirname,
        "../../storage/uploads/customer"
      );

      await fs.promises.mkdir(customerStorageDirectory, {
        recursive: true
      });

      for (const file of uploadedFiles) {
        const extension = path.extname(file.originalname).toLowerCase();
        const storageName = crypto.randomBytes(24).toString("hex") + extension;
        const storageKey = path.posix.join(
          "uploads",
          "customer",
          storageName
        );

        const absolutePath = path.resolve(
          customerStorageDirectory,
          storageName
        );

        await fs.promises.writeFile(absolutePath, file.buffer, {
          flag: "wx",
          mode: 0o600
        });

        storedFilePaths.push(absolutePath);

        await connection.execute(
          `INSERT INTO customer_files (
            order_id,
            uploader_user_id,
            original_filename,
            storage_key,
            mime_type,
            file_size,
            sha256_hash,
            file_category,
            visibility,
            status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'customer_input', 'customer_and_admin', 'active')`,
          [
            orderId,
            user.id,
            safeCustomerFilename(file.originalname),
            storageKey,
            getVerifiedCustomerMime(file),
            file.size,
            getCustomerFileHash(file.buffer)
          ]
        );
      }
    }

    const detailedRequirements = p.serviceType ? "Specific requirement: " + p.serviceType : "";

    await connection.execute(
      `INSERT INTO order_requirements (
        order_id, project_type, business_name,
        customer_name, customer_email, customer_phone,
        country, budget_range, preferred_timeline, detailed_requirements
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        orderId,
        p.projectType || null,
        p.businessName || null,
        user.full_name,
        user.email,
        p.phone || user.phone || null,
        p.country || user.country || null,
        p.budget || null,
        p.timeline || null,
        detailedRequirements
      ]
    );

    await connection.execute(
      `INSERT INTO order_status_history
        (order_id, changed_by, old_status, new_status, note)
       VALUES (?, ?, NULL, 'pending_review', ?)`,
      [
        orderId,
        user.id,
        "Customer submitted a new service request. Awaiting team review."
      ]
    );

    if (notificationPreferences.inApp.orderUpdates) {
      await connection.execute(
        `INSERT INTO notifications
          (user_id, type, title, message, link_url)
         VALUES (?, 'order_update', ?, ?, ?)`,
        [
          user.id,
          "Order request received",
          "Your request " + orderNumber + " has been submitted and is awaiting review.",
          "/customer/order-details.html?id=" + orderId
        ]
      );
    }

    // Queue transactional emails for the customer and active administrators.
    // These records commit atomically with the new order.
    const escapeEmailHtml = (value) => String(value ?? "").replace(
      /[&<>"']/g,
      (character) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[character]
    );

    const customerSubject = `We received your order ${orderNumber}`;

    const customerText = [
      `Hello ${user.full_name},`,
      "",
      "Thank you for choosing Digital Goods Hub.",
      "Your service request has been received successfully.",
      "",
      `Order number: ${orderNumber}`,
      `Service: ${serviceNameSnapshot}`,
      `Project: ${p.projectTitle}`,
      "Status: Under Review",
      "Payment: Pending",
      "",
      "Our team will review your requirements. We will share the next steps after the review.",
      "",
      "Regards,",
      "Digital Goods Hub Team"
    ].join("\n");

    const customerHtml = `
      <div style="margin:0;padding:32px 12px;background:#f3f6fb;font-family:Arial,sans-serif;color:#172033;">
        <div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e5eaf2;border-radius:16px;overflow:hidden;">
          <div style="padding:30px 32px;background:#142b52;color:#ffffff;">
            <div style="font-size:13px;letter-spacing:2px;font-weight:bold;color:#b9d2ff;">DIGITAL GOODS HUB</div>
            <h1 style="margin:18px 0 8px;font-size:27px;line-height:1.3;">Your order is received!</h1>
            <p style="margin:0;color:#d8e5fa;font-size:14px;">Thank you for trusting our team with your project.</p>
          </div>
          <div style="padding:30px 32px;">
            <p style="font-size:16px;">Hello <strong>${escapeEmailHtml(user.full_name)}</strong>,</p>
            <p style="font-size:14px;line-height:1.8;color:#526078;">We have successfully received your service request. Our team will review your requirements and share the next steps.</p>
            <div style="margin:24px 0;padding:20px;background:#f5f8fd;border:1px solid #e4ebf5;border-radius:12px;">
              <div style="font-size:12px;color:#71809a;">ORDER NUMBER</div>
              <div style="margin:7px 0 18px;font-size:19px;font-weight:bold;color:#173b70;">${escapeEmailHtml(orderNumber)}</div>
              <div style="font-size:13px;color:#71809a;">SERVICE</div>
              <div style="margin:5px 0 14px;font-size:15px;font-weight:bold;">${escapeEmailHtml(serviceNameSnapshot)}</div>
              <div style="font-size:13px;color:#71809a;">PROJECT</div>
              <div style="margin:5px 0 14px;font-size:15px;">${escapeEmailHtml(p.projectTitle)}</div>
              <div style="font-size:13px;color:#71809a;">CURRENT STATUS</div>
              <div style="margin-top:7px;display:inline-block;padding:7px 12px;background:#e8f0ff;color:#2456a6;border-radius:20px;font-size:12px;font-weight:bold;">Under Review</div>
            </div>
            <p style="font-size:13px;line-height:1.8;color:#65728a;">Your payment is currently pending. No payment confirmation is being issued by this email.</p>
            <p style="margin-top:28px;font-size:14px;line-height:1.7;">Regards,<br><strong>Digital Goods Hub Team</strong></p>
          </div>
          <div style="padding:18px 32px;background:#f7f9fc;border-top:1px solid #e8edf4;font-size:11px;color:#8792a5;">This is an automated transactional email about your service request.</div>
        </div>
      </div>
    `;

    if (notificationPreferences.email.orderUpdates) {
      await connection.execute(
        `INSERT INTO email_outbox (
          event_key, event_type, order_id, recipient_email,
          subject, text_body, html_body
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          `order-created:${orderId}:customer`,
          "order.created_customer",
          orderId,
          user.email,
          customerSubject,
          customerText,
          customerHtml
        ]
      );
    }

    const adminNotificationPreferences = await getAdminNotificationPreferences(connection);
    const [activeAdmins] = await connection.execute(
      `SELECT id, full_name, email
       FROM users
       WHERE role = 'admin' AND status = 'active'`
    );

    for (const admin of activeAdmins) {
      if (!adminNotificationPreferences.orders) continue;
      const adminSubject = `New order received: ${orderNumber}`;

      const adminText = [
        `Hello ${admin.full_name},`,
        "",
        "A new customer order has been submitted.",
        "",
        `Order number: ${orderNumber}`,
        `Customer: ${user.full_name}`,
        `Customer email: ${user.email}`,
        `Service: ${serviceNameSnapshot}`,
        `Project: ${p.projectTitle}`,
        `Project type: ${p.projectType || "Not specified"}`,
        `Budget: ${p.budget || "Not specified"}`,
        `Timeline: ${p.timeline || "Not specified"}`,
        "Order status: pending_review",
        "Payment status: pending",
        "",
        "Please review this order in the administrator panel.",
        "",
        "Digital Goods Hub Automated Notifications"
      ].join("\n");

      const adminHtml = `
        <div style="margin:0;padding:32px 12px;background:#f3f6fb;font-family:Arial,sans-serif;color:#172033;">
          <div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e5eaf2;border-radius:16px;overflow:hidden;">
            <div style="padding:28px 32px;background:#142b52;color:#ffffff;">
              <div style="font-size:13px;letter-spacing:2px;font-weight:bold;color:#b9d2ff;">DIGITAL GOODS HUB</div>
              <h1 style="margin:18px 0 8px;font-size:25px;">New customer order</h1>
              <p style="margin:0;color:#d8e5fa;font-size:14px;">A new service request needs your review.</p>
            </div>
            <div style="padding:30px 32px;">
              <p>Hello <strong>${escapeEmailHtml(admin.full_name)}</strong>,</p>
              <div style="padding:18px;background:#f5f8fd;border:1px solid #e4ebf5;border-radius:12px;">
                <div style="font-size:12px;color:#71809a;">ORDER REFERENCE</div>
                <div style="margin:7px 0 18px;font-size:19px;font-weight:bold;color:#173b70;">${escapeEmailHtml(orderNumber)}</div>
                <p style="font-size:14px;line-height:1.9;">
                  <strong>Customer:</strong> ${escapeEmailHtml(user.full_name)}<br>
                  <strong>Email:</strong> ${escapeEmailHtml(user.email)}<br>
                  <strong>Service:</strong> ${escapeEmailHtml(serviceNameSnapshot)}<br>
                  <strong>Project:</strong> ${escapeEmailHtml(p.projectTitle)}<br>
                  <strong>Project type:</strong> ${escapeEmailHtml(p.projectType || "Not specified")}<br>
                  <strong>Budget:</strong> ${escapeEmailHtml(p.budget || "Not specified")}<br>
                  <strong>Timeline:</strong> ${escapeEmailHtml(p.timeline || "Not specified")}
                </p>
              </div>
              <p style="margin-top:22px;font-size:13px;color:#526078;line-height:1.8;">Order status: <strong>Under Review</strong><br>Payment status: <strong>Pending</strong></p>
              <p style="font-size:14px;">Please sign in to the administrator panel to review this order.</p>
            </div>
            <div style="padding:18px 32px;background:#f7f9fc;border-top:1px solid #e8edf4;font-size:11px;color:#8792a5;">Automated administrator notification. Please do not reply to this email.</div>
          </div>
        </div>
      `;

      await connection.execute(
        `INSERT INTO email_outbox (
          event_key, event_type, order_id, recipient_email,
          subject, text_body, html_body
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          `order-created:${orderId}:admin:${admin.id}`,
          "order.created_admin",
          orderId,
          admin.email,
          adminSubject,
          adminText,
          adminHtml
        ]
      );
    }
    await connection.commit();

    return res.status(201).json({
      success: true,
      message: "Your service request has been submitted successfully.",
      attachments: uploadedFiles.length,
      order: {
        id: orderId,
        orderNumber,
        projectTitle: p.projectTitle,
        service: serviceNameSnapshot,
        status: "pending_review",
        paymentStatus: "pending",
        totalAmount: String(orderTotal),
        currency: orderCurrency,
        quotation: quotationId ? {
          id: quotationId,
          reference: quotationNumber,
          status: "new"
        } : null
      }
    });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (_) {}
    }

    if (storedFilePaths.length > 0) {
      await Promise.all(
        storedFilePaths.map(filePath =>
          fs.promises.unlink(filePath).catch(() => {})
        )
      );
    }
    if (error.code === "ER_DUP_ENTRY") {
      return sendError(res, 409, "Please submit again. A duplicate order reference was detected.");
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
}

module.exports = {
  createOrder,notifications,markNotificationRead,markAllNotificationsRead,dashboardSummary,profile,updateProfile,updatePassword,deactivateAccount,requestEmailChange,verifyEmailChange,updatePreferences,listSessions,revokeOtherSessions,orders,orderDetails,acceptQuotation,projects,invoices,upiInstructions,submitUpiPayment,payments,requestRefund,pendingPayments,files,downloadFile,downloadInvoice,conversations,messages,downloadMessageFile,createConversation,sendMessage};








