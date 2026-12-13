"use strict";

const db = require("../config/database");
const { getNotificationPreferences } = require("../utils/notification-preferences");
const crypto = require("crypto");

function createError(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function adminId(req) {
    const id = Number(req.session?.user?.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw createError("Administrator session is invalid.", 401);
    }
    return id;
}

function parseId(value) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw createError("Invalid payment reference.");
    }
    return id;
}

function parsePagination(query) {
    const rawPage = Number.parseInt(query.page, 10);
    const rawLimit = Number.parseInt(query.limit, 10);
    const page = Number.isInteger(rawPage) ? Math.max(1, rawPage) : 1;
    const limit = Number.isInteger(rawLimit)
        ? Math.min(50, Math.max(1, rawLimit))
        : 10;

    return { page, limit, offset: (page - 1) * limit };
}

function csvCell(value) {
    let text = String(value ?? "");
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
}

function buildFilters(query) {
    const conditions = [];
    const params = [];

    const search = String(query.search || "").trim().slice(0, 100);

    if (search) {
        conditions.push(`(
            p.payment_number LIKE ?
            OR p.provider_payment_id LIKE ?
            OR p.provider_order_id LIKE ?
            OR o.order_number LIKE ?
            OR u.full_name LIKE ?
            OR u.email LIKE ?
        )`);

        const term = `%${search}%`;
        params.push(term, term, term, term, term, term);
    }

    const status = String(query.status || "").trim();
    const allowedStatuses = [
        "created", "pending", "authorized", "captured",
        "failed", "refunded", "partially_refunded"
    ];

    if (status) {
        if (!allowedStatuses.includes(status)) {
            throw createError("Invalid payment status filter.");
        }
        conditions.push("p.status = ?");
        params.push(status);
    }

    const method = String(query.method || "").trim();

    if (method) {
        if (!["razorpay", "manual"].includes(method)) {
            throw createError("Invalid payment provider filter.");
        }
        conditions.push("p.provider = ?");
        params.push(method);
    }

    const from = String(query.from || "").trim();
    const to = String(query.to || "").trim();
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;

    if (from) {
        if (!datePattern.test(from)) throw createError("Invalid start date.");
        conditions.push("p.created_at >= ?");
        params.push(`${from} 00:00:00`);
    }

    if (to) {
        if (!datePattern.test(to)) throw createError("Invalid end date.");
        conditions.push("p.created_at < DATE_ADD(?, INTERVAL 1 DAY)");
        params.push(`${to} 00:00:00`);
    }

    if (from && to && from > to) {
        throw createError("The start date cannot be after the end date.");
    }

    return {
        sql: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "",
        params
    };
}

const PAYMENT_SELECT = `
    SELECT
        p.id,
        p.payment_number,
        p.order_id,
        p.user_id,
        p.provider,
        p.provider_order_id,
        p.provider_payment_id,
        p.amount,
        p.currency,
        p.status,
        p.payment_method,
        p.failure_code,
        p.failure_description,
        p.created_at,
        p.updated_at,
        p.captured_at,
        o.order_number,
        o.project_title,
        o.total_amount AS order_total,
        u.full_name AS customer_name,
        u.email AS customer_email,
        COALESCE((
            SELECT SUM(r.amount)
            FROM refunds r
            WHERE r.payment_id = p.id
              AND r.status = 'processed'
        ), 0) AS refunded_amount
    FROM payments p
    INNER JOIN orders o ON o.id = p.order_id
    INNER JOIN users u ON u.id = p.user_id
`;

async function list(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const filters = buildFilters(req.query);

        const [countRows] = await db.execute(
            `SELECT COUNT(*) AS total
             FROM payments p
             INNER JOIN orders o ON o.id = p.order_id
             INNER JOIN users u ON u.id = p.user_id
             ${filters.sql}`,
            filters.params
        );

        const [rows] = await db.execute(
            `${PAYMENT_SELECT}
             ${filters.sql}
             ORDER BY p.created_at DESC, p.id DESC
             LIMIT ? OFFSET ?`,
            [...filters.params, limit, offset]
        );

        const total = Number(countRows[0]?.total || 0);

        res.json({
            success: true,
            payments: rows.map(row => ({
                id: row.id,
                paymentReference: row.payment_number,
                providerPaymentId: row.provider_payment_id,
                providerOrderId: row.provider_order_id,
                orderReference: row.order_number,
                customerName: row.customer_name,
                customerEmail: row.customer_email,
                amount: Number(row.amount),
                currency: row.currency,
                method: row.payment_method || row.provider,
                provider: row.provider,
                status: row.status,
                createdAt: row.created_at,
                paidAt: row.captured_at,
                refundedAmount: Number(row.refunded_amount || 0),
                updatedAt: row.updated_at
            })),
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.max(1, Math.ceil(total / limit))
            }
        });
    } catch (error) {
        next(error);
    }
}

async function summary(req, res, next) {
    try {
        const [rows] = await db.execute(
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
                ), 0) AS total_collected,
                COALESCE(SUM(
                    CASE WHEN p.status IN ('created','pending','authorized')
                    THEN 1 ELSE 0 END
                ), 0) AS pending_count,
                COALESCE(SUM(
                    CASE WHEN p.status IN (
                        'captured','partially_refunded','refunded'
                    ) THEN 1 ELSE 0 END
                ), 0) AS transaction_count
             FROM payments p`
        );

        const [refundRows] = await db.execute(
            `SELECT COALESCE(SUM(amount), 0) AS refunded_amount
             FROM refunds
             WHERE status = 'processed'`
        );

        res.json({
            success: true,
            currency: "INR",
            totalCollected: Number(rows[0]?.total_collected || 0),
            pendingCount: Number(rows[0]?.pending_count || 0),
            refundedAmount: Number(refundRows[0]?.refunded_amount || 0),
            transactionCount: Number(rows[0]?.transaction_count || 0)
        });
    } catch (error) {
        next(error);
    }
}

async function details(req, res, next) {
    try {
        const id = parseId(req.params.paymentId);

        const [rows] = await db.execute(
            `${PAYMENT_SELECT} WHERE p.id = ? LIMIT 1`,
            [id]
        );

        if (!rows.length) throw createError("Payment not found.", 404);

        const row = rows[0];

        const [refunds] = await db.execute(
            `SELECT id, refund_number, amount, currency, reason,
                    status, requested_by, provider_refund_id, created_at, processed_at
             FROM refunds
             WHERE payment_id = ?
             ORDER BY created_at DESC, id DESC`,
            [id]
        );

        const [reviews] = await db.execute(
            `SELECT r.id, r.decision, r.note, r.previous_status,
                    r.new_status, r.created_at,
                    u.full_name AS admin_name
             FROM payment_admin_reviews r
             INNER JOIN users u ON u.id = r.admin_user_id
             WHERE r.payment_id = ?
             ORDER BY r.created_at DESC, r.id DESC`,
            [id]
        );

        res.json({
            success: true,
            payment: {
                id: row.id,
                paymentReference: row.payment_number,
                providerPaymentId: row.provider_payment_id,
                providerOrderId: row.provider_order_id,
                orderReference: row.order_number,
                customerName: row.customer_name,
                customerEmail: row.customer_email,
                amount: Number(row.amount),
                currency: row.currency,
                method: row.payment_method || row.provider,
                provider: row.provider,
                status: row.status,
                createdAt: row.created_at,
                paidAt: row.captured_at,
                refundedAmount: Number(row.refunded_amount || 0),
                updatedAt: row.updated_at,
                failureCode: row.failure_code,
                failureDescription: row.failure_description,
                orderTotal: Number(row.order_total),
                refunds: refunds.map(item => ({
                    id: item.id,
                    refundNumber: item.refund_number,
                    amount: Number(item.amount),
                    currency: item.currency,
                    reason: item.reason,
                    status: item.status,
                    requestedAt: item.created_at,
                providerRefundId: item.provider_refund_id,
                    processedAt: item.processed_at
                })),
                reviews: reviews.map(item => ({
                    decision: item.decision,
                    note: item.note,
                    previousStatus: item.previous_status,
                    newStatus: item.new_status,
                    adminName: item.admin_name,
                    createdAt: item.created_at
                }))
            }
        });
    } catch (error) {
        next(error);
    }
}

async function manualReview(req, res, next) {
    let connection;

    try {
        const paymentId = parseId(req.params.paymentId);
        const decision = String(req.body?.decision || "").trim().toLowerCase();
        const note = String(req.body?.note || "").trim();

        if (!["verified", "rejected"].includes(decision)) {
            throw createError("Choose a valid manual payment review decision.");
        }

        if (!note || note.length > 1000) {
            throw createError("A review note is required (maximum 1000 characters).");
        }

        connection = await db.getConnection();
        await connection.beginTransaction();

        const [paymentRows] = await connection.execute(
            `SELECT id, order_id, user_id, provider, provider_payment_id, amount, currency, status
             FROM payments
             WHERE id = ?
             FOR UPDATE`,
            [paymentId]
        );

        const payment = paymentRows[0];

        if (!payment) throw createError("Payment not found.", 404);

        if (payment.provider !== "manual") {
            throw createError("Only manual/offline payments can be reviewed here.", 409);
        }

        if (!["created", "pending"].includes(payment.status)) {
            throw createError("This payment has already been reviewed or cannot be reviewed.", 409);
        }

        // Lock the order before calculating its outstanding balance.
        const [orderRows] = await connection.execute(
            `SELECT id, user_id, order_number, project_title, total_amount, payment_status, status
             FROM orders
             WHERE id = ? AND user_id = ?
             FOR UPDATE`,
            [payment.order_id, payment.user_id]
        );

        const order = orderRows[0];

        if (!order) throw createError("Related order not found.", 404);

        if (["cancelled", "refunded"].includes(order.status)) {
            throw createError("Payments cannot be verified for this order status.", 409);
        }

        let newStatus = decision === "verified" ? "captured" : "failed";

        if (newStatus === "captured") {
            const [paidRows] = await connection.execute(
                `SELECT COALESCE(SUM(
                    GREATEST(
                        p.amount - COALESCE((
                            SELECT SUM(r.amount)
                            FROM refunds r
                            WHERE r.payment_id = p.id
                              AND r.status = 'processed'
                        ), 0),
                        0
                    )
                ), 0) AS paid_amount
                 FROM payments p
                 WHERE p.order_id = ?
                   AND p.user_id = ?
                   AND p.status IN ('captured','partially_refunded','refunded')
                   AND p.id <> ?`,
                [payment.order_id, payment.user_id, paymentId]
            );

            const paidAlready = Number(paidRows[0]?.paid_amount || 0);
            const due = Number(order.total_amount) - paidAlready;
            const amount = Number(payment.amount);

            if (!Number.isFinite(amount) || amount <= 0 || amount > due + 0.000001) {
                throw createError(
                    "This payment exceeds the remaining order balance and cannot be verified.",
                    409
                );
            }
        }

        await connection.execute(
            `UPDATE payments
             SET status = ?,
                 failure_description =
                    CASE WHEN ? = 'failed' THEN ? ELSE NULL END,
                 failed_at =
                    CASE WHEN ? = 'failed' THEN CURRENT_TIMESTAMP ELSE NULL END,
                 captured_at =
                    CASE WHEN ? = 'captured' THEN CURRENT_TIMESTAMP ELSE captured_at END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [newStatus, newStatus, note, newStatus, newStatus, paymentId]
        );

        await connection.execute(
            `INSERT INTO payment_admin_reviews
             (payment_id, admin_user_id, decision, note, previous_status, new_status)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [paymentId, adminId(req), decision, note, payment.status, newStatus]
        );

        if (newStatus === "captured") {
            const [totals] = await connection.execute(
                `SELECT
                    COALESCE(SUM(
                        CASE
                            WHEN p.status IN ('captured','partially_refunded','refunded')
                            THEN p.amount
                            ELSE 0
                        END
                    ), 0) AS gross_paid,
                    COALESCE(SUM((
                        SELECT COALESCE(SUM(r.amount), 0)
                        FROM refunds r
                        WHERE r.payment_id = p.id
                          AND r.status = 'processed'
                    )), 0) AS refunded_amount,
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
                    ), 0) AS net_paid
                 FROM payments p
                 WHERE p.order_id = ?
                   AND p.user_id = ?`,
                [payment.order_id, payment.user_id]
            );

            const grossPaid = Number(totals[0]?.gross_paid || 0);
            const refundedAmount = Number(totals[0]?.refunded_amount || 0);
            const paid = Number(totals[0]?.net_paid || 0);
            const total = Number(order.total_amount);

            let paymentStatus = "pending";

            if (grossPaid > 0 && refundedAmount >= grossPaid - 0.000001) {
                paymentStatus = "refunded";
            } else if (refundedAmount > 0) {
                paymentStatus = "partially_refunded";
            } else if (paid >= total - 0.000001) {
                paymentStatus = "paid";
            } else if (paid > 0) {
                paymentStatus = "partially_paid";
            }

            await connection.execute(
                `UPDATE orders
                 SET payment_status = ?, updated_at = CURRENT_TIMESTAMP
                 WHERE id = ? AND user_id = ?`,
                [paymentStatus, payment.order_id, payment.user_id]
            );
        }

        // Queue customer notification for the manual payment decision.
        const [customerRows] = await connection.execute(
            `SELECT email AS customer_email, full_name AS customer_name
             FROM users
             WHERE id = ?
             LIMIT 1`,
            [payment.user_id]
        );

        const customer = customerRows[0];

        if (customer) {
            const notificationPreferences = await getNotificationPreferences(
                connection,
                payment.user_id
            );

            const escapeNotificationHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
                "&": "&amp;",
                "<": "&lt;",
                ">": "&gt;",
                '"': "&quot;",
                "'": "&#39;"
            })[character]);

            const amountText =
                Number(payment.amount).toFixed(2) + " " +
                String(payment.currency || "INR");

            const verified = newStatus === "captured";
            const subject = verified
                ? `UPI payment verified for order ${order.order_number}`
                : `UPI payment could not be verified for order ${order.order_number}`;

            const outcomeText = verified
                ? "Your submitted UPI payment reference has been verified by our administrator."
                : "Your submitted UPI payment reference was rejected by our administrator. The amount remains unpaid in your order.";

            const utrText = String(payment.provider_payment_id || "Not available");

            const textBody = [
                `Hello ${customer.full_name || "Customer"},`,
                "",
                outcomeText,
                `Order reference: ${order.order_number}`,
                `Project: ${order.project_title || "Digital service"}`,
                `Payment amount: ${amountText}`,
                `UPI transaction reference: ${utrText}`,
                `Review note: ${note}`,
                "",
                "This message records the administrator's review. Digital Goods Hub does not initiate or transfer money through this manual verification process.",
                "Please sign in to your customer account for payment details."
            ].join("\n");

            const htmlBody = `
                <p>Hello ${escapeNotificationHtml(customer.full_name || "Customer")},</p>
                <p>${escapeNotificationHtml(outcomeText)}</p>
                <ul>
                    <li><strong>Order reference:</strong> ${escapeNotificationHtml(order.order_number)}</li>
                    <li><strong>Project:</strong> ${escapeNotificationHtml(order.project_title || "Digital service")}</li>
                    <li><strong>Payment amount:</strong> ${escapeNotificationHtml(amountText)}</li>
                    <li><strong>UPI transaction reference:</strong> ${escapeNotificationHtml(utrText)}</li>
                </ul>
                <p><strong>Administrator's note:</strong> ${escapeNotificationHtml(note)}</p>
                <p>This notification records the administrator's review. No money is transferred by this verification process.</p>
                <p>Please sign in to your customer account for payment details.</p>
            `;

            const eventKey = `manual-payment-review:${paymentId}:${newStatus}`;
            const eventType = verified
                ? "payment.manual_verified_customer"
                : "payment.manual_rejected_customer";

            if (notificationPreferences.email.paymentUpdates &&
                customer.customer_email) {
                await connection.execute(
                    `INSERT INTO email_outbox
                        (event_key, event_type, order_id, recipient_email,
                         subject, text_body, html_body)
                     VALUES (?, ?, ?, ?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE event_key = event_key`,
                    [
                        eventKey,
                        eventType,
                        order.id,
                        customer.customer_email,
                        subject,
                        textBody,
                        htmlBody
                    ]
                );
            }

            if (notificationPreferences.inApp.paymentUpdates) {
                await connection.execute(
                    `INSERT INTO notifications
                        (user_id, type, title, message, link_url)
                     VALUES (?, ?, ?, ?, ?)`,
                    [
                        payment.user_id,
                        verified ? "payment_verified" : "payment_rejected",
                        verified ? "UPI payment verified" : "UPI payment rejected",
                        `${outcomeText} Order: ${order.order_number}. Amount: ${amountText}. UTR: ${utrText}. Administrator's note: ${note}`,
                        "/customer/payments.html"
                    ]
                );
            }
        }

        await connection.commit();

        res.json({
            success: true,
            message: decision === "verified"
                ? "Manual payment verified and recorded."
                : "Manual payment rejected and recorded.",
            paymentId,
            status: newStatus
        });
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (_) {}
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
}

async function createRefund(req, res, next) {
    let connection;

    try {
        const paymentId = parseId(req.params.paymentId);
        const amount = Number(req.body?.amount);
        const reason = String(req.body?.reason || "").trim();

        if (!Number.isFinite(amount) || amount <= 0 ||
            Math.round(amount * 100) !== amount * 100) {
            throw createError("Enter a valid refund amount with up to two decimal places.");
        }

        if (!reason || reason.length > 500) {
            throw createError("A refund reason is required (maximum 500 characters).");
        }

        connection = await db.getConnection();
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT id, order_id, user_id, amount, currency, status, provider FROM payments WHERE id = ? FOR UPDATE`,
            [paymentId]
        );

        const payment = rows[0];

        if (!payment) throw createError("Payment not found.", 404);

        if (!["captured", "partially_refunded"].includes(payment.status)) {
            throw createError("Only captured payments can be refunded.", 409);
        }

        const [refundRows] = await connection.execute(
            `SELECT COALESCE(SUM(amount), 0) AS reserved
             FROM refunds
             WHERE payment_id = ?
               AND status IN ('requested','pending','processed')`,
            [paymentId]
        );

        const alreadyReserved = Number(refundRows[0]?.reserved || 0);
        const refundable = Number(payment.amount) - alreadyReserved;

        if (amount > refundable + 0.000001) {
            throw createError(
                `Refund exceeds the remaining refundable balance of ${refundable.toFixed(2)} ${payment.currency}.`,
                409
            );
        }

        const refundNumber =
            "RFD-" + Date.now() + "-" +
            crypto.randomBytes(4).toString("hex").toUpperCase();

        await connection.execute(
            `INSERT INTO refunds
             (refund_number, payment_id, order_id, user_id, amount,
              currency, reason, status, requested_by)
             SELECT ?, p.id, p.order_id, p.user_id, ?, p.currency, ?,
                    'requested', ?
             FROM payments p
             WHERE p.id = ?`,
            [refundNumber, amount, reason, adminId(req), paymentId]
        );

        const [customerRows] = await connection.execute(
            `SELECT u.id AS customer_id, u.full_name AS customer_name,
                    u.email AS customer_email, o.order_number,
                    o.project_title
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             WHERE o.id = ? AND o.user_id = ?
             LIMIT 1`,
            [payment.order_id, payment.user_id]
        );

        const customer = customerRows[0];

        if (!customer) {
            throw createError("Customer details are unavailable. Refund request was not saved.", 409);
        }

        const notificationPreferences = await getNotificationPreferences(
            connection,
            payment.user_id
        );

        const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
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
            "An administrator has submitted a refund request for your payment.",
            `Refund reference: ${refundNumber}`,
            `Order reference: ${customer.order_number}`,
            `Project: ${customer.project_title || "Digital service"}`,
            `Amount: ${amountText}`,
            `Reason: ${reason}`,
            "Current status: Requested",
            "",
            "The refund is awaiting review and confirmation.",
            "This notification does not mean that money has been transferred."
        ].join("\n");

        const htmlBody = `
            <p>Hello ${escapeHtml(customer.customer_name || "Customer")},</p>
            <p>An administrator has submitted a refund request for your payment.</p>
            <ul>
                <li><strong>Refund reference:</strong> ${escapeHtml(refundNumber)}</li>
                <li><strong>Order reference:</strong> ${escapeHtml(customer.order_number)}</li>
                <li><strong>Project:</strong> ${escapeHtml(customer.project_title || "Digital service")}</li>
                <li><strong>Amount:</strong> ${escapeHtml(amountText)}</li>
                <li><strong>Reason:</strong> ${escapeHtml(reason)}</li>
                <li><strong>Status:</strong> Requested</li>
            </ul>
            <p>The refund is awaiting review and confirmation.</p>
            <p>This notification does not mean that money has been transferred.</p>
        `;

        if (notificationPreferences.email.paymentUpdates && customer.customer_email) {
            

            await connection.execute(
                `INSERT INTO email_outbox
                    (event_key, event_type, order_id, recipient_email,
                     subject, text_body, html_body)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE event_key = event_key`,
                [
                    `admin-refund-requested:${refundNumber}:customer`,
                    "payment.refund_requested_customer",
                    payment.order_id,
                    customer.customer_email,
                    subject,
                    textBody,
                    htmlBody
                ]
            );
        }

        if (notificationPreferences.inApp.paymentUpdates) {
            await connection.execute(
                `INSERT INTO notifications
                    (user_id, type, title, message, link_url)
                 VALUES (?, ?, ?, ?, ?)`,
                [
                    payment.user_id,
                    "refund_requested",
                    "Refund request submitted",
                    `An administrator submitted a refund request of ${amountText} for order ${customer.order_number}. Reference: ${refundNumber}. The request is awaiting confirmation.`,
                    "/customer/payments.html"
                ]
            );
        }

        await connection.execute(
            `INSERT INTO admin_audit_logs
                (actor_user_id, action, entity_type, entity_id,
                 ip_address, user_agent, metadata)
             VALUES (?, 'admin.payment.refund_requested', 'refund', ?, ?, ?, ?)`,
            [
                adminId(req),
                refundNumber,
                req.ip || null,
                String(req.get("user-agent") || "").slice(0, 500) || null,
                JSON.stringify({
                    refundNumber,
                    paymentId,
                    orderNumber: customer.order_number,
                    amount,
                    currency: payment.currency,
                    reason,
                    status: "requested"
                })
            ]
        );

        await connection.commit();

        res.status(201).json({
            success: true,
            message: "Refund request recorded. Completion requires provider or authorized manual confirmation.",
            refundNumber,
            status: "requested"
        });
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (_) {}
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
}

async function confirmRefund(req, res, next) {
    let connection;

    try {
        const refundId = parseId(req.params.refundId);
        const outcome = String(req.body?.outcome || "").trim().toLowerCase();
        const note = String(req.body?.note || "").trim();
        const providerRefundId = String(req.body?.providerRefundId || "").trim();

        if (!["processed", "failed"].includes(outcome)) {
            throw createError("Choose a valid refund outcome.");
        }

        if (!note || note.length > 1000) {
            throw createError("A confirmation note is required (maximum 1000 characters).");
        }

        if (providerRefundId.length > 100) {
            throw createError("Provider refund reference cannot exceed 100 characters.");
        }

        if (outcome === "failed" && providerRefundId) {
            throw createError("A provider refund reference can only be recorded for a processed refund.");
        }

        const actorId = adminId(req);

        connection = await db.getConnection();

        // Read the payment reference first, then lock rows in a consistent order.
        const [referenceRows] = await connection.execute(
            `SELECT payment_id
             FROM refunds
             WHERE id = ?
             LIMIT 1`,
            [refundId]
        );

        if (!referenceRows.length) {
            throw createError("Refund record not found.", 404);
        }

        const paymentId = Number(referenceRows[0].payment_id);

        await connection.beginTransaction();

        const [paymentRows] = await connection.execute(
            `SELECT id, order_id, user_id, amount, currency, status
             FROM payments
             WHERE id = ?
             FOR UPDATE`,
            [paymentId]
        );

        const payment = paymentRows[0];

        if (!payment) {
            throw createError("Related payment was not found.", 404);
        }

        const [orderRows] = await connection.execute(
            `SELECT id, order_number, user_id, total_amount, currency
             FROM orders
             WHERE id = ? AND user_id = ?
             FOR UPDATE`,
            [payment.order_id, payment.user_id]
        );

        const order = orderRows[0];

        if (!order) {
            throw createError("Related customer order was not found.", 404);
        }

        const [refundRows] = await connection.execute(
            `SELECT id, refund_number, payment_id, order_id, user_id,
                    amount, currency, reason, status, provider_refund_id
             FROM refunds
             WHERE id = ? AND payment_id = ?
             FOR UPDATE`,
            [refundId, paymentId]
        );

        const refund = refundRows[0];

        if (!refund) {
            throw createError("Refund record not found.", 404);
        }

        if (
            Number(refund.order_id) !== Number(payment.order_id) ||
            Number(refund.user_id) !== Number(payment.user_id)
        ) {
            throw createError("Refund ownership details do not match the payment.", 409);
        }

        if (!["requested", "pending"].includes(refund.status)) {
            throw createError("This refund already has a final outcome and cannot be changed.", 409);
        }

        if (providerRefundId && refund.provider_refund_id &&
            providerRefundId !== refund.provider_refund_id) {
            throw createError("A different provider refund reference is already recorded.", 409);
        }

        const refundAmount = Number(refund.amount);
        const paymentAmount = Number(payment.amount);

        if (!Number.isFinite(refundAmount) || refundAmount <= 0 ||
            refundAmount > paymentAmount + 0.000001) {
            throw createError("Refund amount is inconsistent with the payment.", 409);
        }

        const previousRefundStatus = refund.status;

        if (outcome === "processed") {
            await connection.execute(
                `UPDATE refunds
                 SET status = 'processed',
                     provider_refund_id = COALESCE(?, provider_refund_id),
                     processed_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [providerRefundId || null, refundId]
            );
        } else {
            await connection.execute(
                `UPDATE refunds
                 SET status = 'failed'
                 WHERE id = ?`,
                [refundId]
            );
        }

        const [paymentRefundRows] = await connection.execute(
            `SELECT COALESCE(SUM(amount), 0) AS refunded_amount
             FROM refunds
             WHERE payment_id = ?
               AND status = 'processed'`,
            [paymentId]
        );

        const paymentRefunded = Number(paymentRefundRows[0]?.refunded_amount || 0);

        let newPaymentStatus = "captured";

        if (paymentRefunded >= paymentAmount - 0.000001) {
            newPaymentStatus = "refunded";
        } else if (paymentRefunded > 0) {
            newPaymentStatus = "partially_refunded";
        }

        await connection.execute(
            `UPDATE payments
             SET status = ?
             WHERE id = ?`,
            [newPaymentStatus, paymentId]
        );

        // Reconcile the order using only captured payments and completed refunds.
        const [balanceRows] = await connection.execute(
            `SELECT
                COALESCE(SUM(p.amount), 0) AS gross_paid,
                COALESCE(SUM(
                    GREATEST(p.amount - COALESCE(r.refunded_amount, 0), 0)
                ), 0) AS net_paid,
                COALESCE(SUM(COALESCE(r.refunded_amount, 0)), 0) AS refunded_amount
             FROM payments p
             LEFT JOIN (
                SELECT payment_id, SUM(amount) AS refunded_amount
                FROM refunds
                WHERE status = 'processed'
                GROUP BY payment_id
             ) r ON r.payment_id = p.id
             WHERE p.order_id = ?
               AND p.status IN ('captured', 'partially_refunded', 'refunded')`,
            [order.id]
        );

        const grossPaid = Number(balanceRows[0]?.gross_paid || 0);
        const netPaid = Number(balanceRows[0]?.net_paid || 0);
        const orderRefunded = Number(balanceRows[0]?.refunded_amount || 0);
        const orderTotal = Number(order.total_amount || 0);

        let newOrderPaymentStatus = "pending";

        if (grossPaid > 0 && orderRefunded >= grossPaid - 0.000001) {
            newOrderPaymentStatus = "refunded";
        } else if (orderRefunded > 0) {
            newOrderPaymentStatus = "partially_refunded";
        } else if (netPaid >= orderTotal - 0.000001 && orderTotal > 0) {
            newOrderPaymentStatus = "paid";
        } else if (netPaid > 0) {
            newOrderPaymentStatus = "partially_paid";
        }

        await connection.execute(
            `UPDATE orders
             SET payment_status = ?
             WHERE id = ?`,
            [newOrderPaymentStatus, order.id]
        );

        const [customerRows] = await connection.execute(
            `SELECT o.order_number, o.project_title,
                    u.email AS customer_email, u.full_name AS customer_name
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             WHERE o.id = ? AND o.user_id = ?
             LIMIT 1`,
            [order.id, payment.user_id]
        );

        const customer = customerRows[0];

        if (!customer || !customer.customer_email) {
            throw createError("Customer email address is unavailable. Refund outcome was not saved.", 409);
        }

        const notificationPreferences = await getNotificationPreferences(
            connection,
            payment.user_id
        );

        const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[character]);

        const amountText = `${refundAmount.toFixed(2)} ${refund.currency || payment.currency || "INR"}`;
        const providerReference = outcome === "processed"
            ? (providerRefundId || refund.provider_refund_id || "Not supplied")
            : "Not applicable";

        const subject = outcome === "processed"
            ? `Refund ${refund.refund_number} processed`
            : `Refund ${refund.refund_number} could not be processed`;

        const outcomeText = outcome === "processed"
            ? "The refund has been confirmed as processed."
            : "The refund request could not be processed and has been marked as failed.";

        const textBody = [
            `Hello ${customer.customer_name || "Customer"},`,
            "",
            outcomeText,
            `Refund reference: ${refund.refund_number}`,
            `Order reference: ${customer.order_number}`,
            `Project: ${customer.project_title || "Digital service"}`,
            `Amount: ${amountText}`,
            `Provider refund reference: ${providerReference}`,
            `Admin update: ${note}`,
            "",
            "Please sign in to your customer account if you need further assistance."
        ].join("\n");

        const htmlBody = `
            <p>Hello ${escapeHtml(customer.customer_name || "Customer")},</p>
            <p>${escapeHtml(outcomeText)}</p>
            <ul>
                <li><strong>Refund reference:</strong> ${escapeHtml(refund.refund_number)}</li>
                <li><strong>Order reference:</strong> ${escapeHtml(customer.order_number)}</li>
                <li><strong>Project:</strong> ${escapeHtml(customer.project_title || "Digital service")}</li>
                <li><strong>Amount:</strong> ${escapeHtml(amountText)}</li>
                <li><strong>Provider refund reference:</strong> ${escapeHtml(providerReference)}</li>
            </ul>
            <p><strong>Update:</strong> ${escapeHtml(note)}</p>
            <p>Please sign in to your customer account if you need further assistance.</p>
        `;

        const eventKey = `refund-outcome:${refundId}:${outcome}`;
        const eventType = outcome === "processed"
            ? "payment.refund_processed_customer"
            : "payment.refund_failed_customer";

        if (notificationPreferences.email.paymentUpdates) {
            await connection.execute(
                `INSERT INTO email_outbox
                    (event_key, event_type, order_id, recipient_email,
                     subject, text_body, html_body)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE event_key = event_key`,
                [
                    eventKey,
                    eventType,
                    order.id,
                    customer.customer_email,
                    subject,
                    textBody,
                    htmlBody
                ]
            );
        }

        if (notificationPreferences.inApp.paymentUpdates) {
            await connection.execute(
                `INSERT INTO notifications
                    (user_id, type, title, message, link_url)
                 VALUES (?, ?, ?, ?, ?)`,
                [
                    payment.user_id,
                    outcome === "processed" ? "refund_processed" : "refund_failed",
                    outcome === "processed"
                        ? "Refund processed"
                        : "Refund request unsuccessful",
                    outcome === "processed"
                        ? `Your refund of ${amountText} for order ${customer.order_number} has been confirmed as processed. Reference: ${refund.refund_number}. Administrator's note: ${note}`
                        : `Your refund request of ${amountText} for order ${customer.order_number} could not be processed. Reference: ${refund.refund_number}. Please contact our support team if you need assistance. Administrator's note: ${note}`,
                    "/customer/payments.html"
                ]
            );
        }
        await connection.execute(
            `INSERT INTO admin_audit_logs
                (actor_user_id, action, entity_type, entity_id,
                 ip_address, user_agent, metadata)
             VALUES (?, ?, 'refund', ?, ?, ?, ?)`,
            [
                actorId,
                outcome === "processed"
                    ? "admin.payment.refund_processed"
                    : "admin.payment.refund_failed",
                refund.refund_number,
                req.ip || null,
                String(req.get("user-agent") || "").slice(0, 500) || null,
                JSON.stringify({
                    refundId,
                    refundNumber: refund.refund_number,
                    paymentId,
                    orderNumber: customer.order_number,
                    outcome,
                    amount: refundAmount,
                    currency: refund.currency || payment.currency,
                    providerRefundId: outcome === "processed"
                        ? (providerRefundId || refund.provider_refund_id || null)
                        : null,
                    note,
                    previousRefundStatus,
                    newRefundStatus: outcome,
                    previousPaymentStatus: payment.status,
                    newPaymentStatus,
                    newOrderPaymentStatus
                })
            ]
        );

        await connection.commit();

        res.json({
            success: true,
            message: outcome === "processed"
                ? "Refund outcome recorded as processed. Customer notification has been queued."
                : "Refund outcome recorded as failed. The reserved refund amount has been released and customer notification has been queued.",
            refund: {
                id: refundId,
                refundNumber: refund.refund_number,
                status: outcome,
                providerRefundId: outcome === "processed"
                    ? (providerRefundId || refund.provider_refund_id || null)
                    : null
            },
            paymentStatus: newPaymentStatus,
            orderPaymentStatus: newOrderPaymentStatus
        });
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (_) {}
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
}
async function exportPayments(req, res, next) {
    try {
        const filters = buildFilters(req.query);

        const [rows] = await db.execute(
            `${PAYMENT_SELECT}
             ${filters.sql}
             ORDER BY p.created_at DESC, p.id DESC
             LIMIT 10000`,
            filters.params
        );

        const header = [
            "Payment number", "Order reference", "Customer", "Email",
            "Provider", "Provider payment ID", "Amount", "Currency",
            "Status", "Payment method", "Created at", "Captured at"
        ];

        const lines = rows.map(row => [
            row.payment_number,
            row.order_number,
            row.customer_name,
            row.customer_email,
            row.provider,
            row.provider_payment_id,
            row.amount,
            row.currency,
            row.status,
            row.payment_method,
            row.created_at,
            row.captured_at
        ].map(csvCell).join(","));

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
            "Content-Disposition",
            'attachment; filename="digital-goods-hub-payments.csv"'
        );

        res.send("\uFEFF" + [header.map(csvCell).join(","), ...lines].join("\r\n"));
    } catch (error) {
        next(error);
    }
}

module.exports = {
    list,
    summary,
    details,
    manualReview,
    createRefund,
    confirmRefund,
    exportPayments
};
