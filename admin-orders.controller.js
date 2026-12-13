"use strict";

const db = require("../config/database");
const { getNotificationPreferences } = require("../utils/notification-preferences");

const ORDER_STATUSES = [
    "pending_payment",
    "pending_review",
    "confirmed",
    "in_progress",
    "on_hold",
    "completed",
    "cancelled",
    "refunded"
];

const PAYMENT_STATUSES = [
    "pending",
    "partially_paid",
    "paid",
    "failed",
    "refunded",
    "partially_refunded"
];

function createError(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function toIsoString(value) {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parsePagination(query) {
    const requestedPage = Number.parseInt(query.page, 10);
    const requestedLimit = Number.parseInt(query.limit, 10);

    const page = Number.isInteger(requestedPage)
        ? Math.max(1, Math.min(requestedPage, 1000000))
        : 1;

    const limit = Number.isInteger(requestedLimit)
        ? Math.max(1, Math.min(requestedLimit, 100))
        : 10;

    return {
        page,
        limit,
        offset: (page - 1) * limit
    };
}

function normalizeOrderStatus(value) {
    const status = String(value || "").trim().toLowerCase();

    const aliases = {
        pending: "pending_payment",
        review: "pending_review"
    };

    return aliases[status] || status;
}

function normalizePaymentStatus(value) {
    const status = String(value || "").trim().toLowerCase();

    const aliases = {
        unpaid: "pending"
    };

    return aliases[status] || status;
}

function buildFilters(query) {
    const conditions = [];
    const params = [];

    const search = typeof query.search === "string"
        ? query.search.trim().slice(0, 100)
        : "";

    if (search) {
        const searchValue = `%${search}%`;
        conditions.push(`(
            o.order_number LIKE ?
            OR o.project_title LIKE ?
            OR o.service_name_snapshot LIKE ?
        OR o.package_name_snapshot LIKE ?
        OR u.full_name LIKE ?
            OR u.email LIKE ?
        )`);
        params.push(
                searchValue,
                searchValue,
                searchValue,
                searchValue,
                searchValue,
                searchValue
            );
    }

    const status = typeof query.status === "string"
        ? normalizeOrderStatus(query.status)
        : "";

    if (status) {
        if (!ORDER_STATUSES.includes(status)) {
            throw createError("Invalid order status filter.");
        }
        conditions.push("o.status = ?");
        params.push(status);
    }

    const paymentStatus = typeof query.paymentStatus === "string"
        ? normalizePaymentStatus(query.paymentStatus)
        : "";

    if (paymentStatus) {
        if (!PAYMENT_STATUSES.includes(paymentStatus)) {
            throw createError("Invalid payment status filter.");
        }
        conditions.push("o.payment_status = ?");
        params.push(paymentStatus);
    }

    return {
        where: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "",
        params
    };
}

function csvCell(value) {
    let text = value === null || value === undefined ? "" : String(value);

    // Prevent spreadsheet formula injection.
    if (/^[\s]*[=+\-@]/.test(text)) {
        text = "'" + text;
    }

    return `"${text.replace(/"/g, '""')}"`;
}

function createCsv(rows) {
    const headers = [
        "Order Reference",
        "Customer Name",
        "Customer Email",
        "Service",
        "Package",
        "Project Title",
        "Amount",
        "Currency",
        "Order Status",
        "Payment Status",
        "Created At",
        "Deadline"
    ];

    const lines = rows.map(row => [
        row.order_number,
        row.customer_name,
        row.customer_email,
        row.service_name_snapshot,
        row.package_name_snapshot,
        row.project_title,
        row.total_amount,
        row.currency,
        row.status,
        row.payment_status,
        toIsoString(row.created_at),
        row.deadline
    ].map(csvCell).join(","));

    return "\uFEFF" + [
        headers.map(csvCell).join(","),
        ...lines
    ].join("\r\n");
}

function mapOrder(row) {
    return {
        id: String(row.order_number),
        customerName: row.customer_name,
        customerEmail: row.customer_email,
        serviceName: row.service_name_snapshot,
        packageName: row.package_name_snapshot || null,
        projectTitle: row.project_title,
        amount: Number(row.total_amount || 0),
        currency: row.currency || "INR",
        status: row.status,
        paymentStatus: row.payment_status,
        createdAt: toIsoString(row.created_at),
        preferredDate: row.deadline || null
    };
}

async function list(req, res, next) {
    try {
        const pagination = parsePagination(req.query);
        const filters = buildFilters(req.query);

        const [countRows] = await db.execute(
            `SELECT COUNT(*) AS total
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             ${filters.where}`,
            filters.params
        );

        const total = Number(countRows[0]?.total || 0);

        const [rows] = await db.execute(
            `SELECT
                o.order_number,
                o.service_name_snapshot,
                o.package_name_snapshot,
                o.project_title,
                o.total_amount,
                o.currency,
                o.status,
                o.payment_status,
                o.deadline,
                o.created_at,
                u.full_name AS customer_name,
                u.email AS customer_email
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             ${filters.where}
             ORDER BY o.created_at DESC, o.id DESC
             LIMIT ? OFFSET ?`,
            [...filters.params, pagination.limit, pagination.offset]
        );

        return res.status(200).json({
            success: true,
            orders: rows.map(mapOrder),
            page: pagination.page,
            limit: pagination.limit,
            total,
            pages: Math.max(1, Math.ceil(total / pagination.limit))
        });
    } catch (error) {
        if (error.status) {
            return res.status(error.status).json({
                success: false,
                message: error.message
            });
        }
        return next(error);
    }
}

async function summary(req, res, next) {
    try {
        const [rows] = await db.execute(
            `SELECT
                COUNT(*) AS totalOrders,
                SUM(CASE
                    WHEN status IN ('pending_payment', 'pending_review')
                    THEN 1 ELSE 0
                END) AS pendingOrders,
                SUM(CASE
                    WHEN status = 'in_progress'
                    THEN 1 ELSE 0
                END) AS inProgressOrders,
                SUM(CASE
                    WHEN status = 'completed'
                    THEN 1 ELSE 0
                END) AS completedOrders
             FROM orders`
        );

        const data = rows[0] || {};

        return res.status(200).json({
            success: true,
            totalOrders: Number(data.totalOrders || 0),
            pendingOrders: Number(data.pendingOrders || 0),
            inProgressOrders: Number(data.inProgressOrders || 0),
            completedOrders: Number(data.completedOrders || 0)
        });
    } catch (error) {
        return next(error);
    }
}

async function details(req, res, next) {
    const orderReference = String(req.params.orderId || "").trim();

    if (!/^[A-Za-z0-9-]{1,40}$/.test(orderReference)) {
        return res.status(404).json({
            success: false,
            message: "Order not found."
        });
    }

    try {
        const [rows] = await db.execute(
            `SELECT
                o.*,
                u.full_name AS customer_name,
                u.email AS customer_email,
                u.phone AS account_phone,
                r.project_type,
                r.business_name,
                r.customer_name AS requirement_customer_name,
                r.customer_email AS requirement_customer_email,
                r.customer_phone AS requirement_customer_phone,
                r.country,
                r.budget_range,
                r.preferred_timeline,
                r.detailed_requirements
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             LEFT JOIN order_requirements r ON r.order_id = o.id
             WHERE o.order_number = ?
             LIMIT 1`,
            [orderReference]
        );

        if (!rows.length) {
            return res.status(404).json({
                success: false,
                message: "Order not found."
            });
        }

        const order = rows[0];

        const [[files], [history], [payments]] = await Promise.all([
            db.execute(
                `SELECT
                    id,
                    original_filename,
                    mime_type,
                    file_size,
                    file_category,
                    created_at
                 FROM customer_files
                 WHERE order_id = ?
                   AND visibility = 'customer_and_admin'
                   AND status = 'active'
                 ORDER BY created_at DESC`,
                [order.id]
            ),
            db.execute(
                `SELECT
                    old_status,
                    new_status,
                    note,
                    created_at
                 FROM order_status_history
                 WHERE order_id = ?
                 ORDER BY created_at ASC, id ASC`,
                [order.id]
            ),
            db.execute(
                `SELECT
                    status,
                    amount,
                    currency,
                    payment_method,
                    created_at
                 FROM payments
                 WHERE order_id = ?
                 ORDER BY created_at DESC`,
                [order.id]
            )
        ]);

        return res.status(200).json({
            success: true,
            order: {
                ...mapOrder({
                    ...order,
                    customer_name: order.customer_name,
                    customer_email: order.customer_email
                }),
                internalId: String(order.id),
                description: order.description,
                projectType: order.project_type,
                businessName: order.business_name,
                customerPhone: order.requirement_customer_phone || order.account_phone,
                country: order.country,
                budget: order.budget_range,
                preferredTimeline: order.preferred_timeline,
                detailedRequirements: order.detailed_requirements,
                subtotal: Number(order.subtotal || 0),
                discountAmount: Number(order.discount_amount || 0),
                taxAmount: Number(order.tax_amount || 0),
                startedAt: toIsoString(order.started_at),
                completedAt: toIsoString(order.completed_at),
                attachments: files.map(file => ({
                    id: String(file.id),
                    name: file.original_filename,
                    mimeType: file.mime_type,
                    sizeBytes: Number(file.file_size),
                    category: file.file_category,
                    createdAt: toIsoString(file.created_at),
                    downloadUrl: `/api/admin/files/${file.id}/download`
                })),
                history: history.map(item => ({
                    oldStatus: item.old_status,
                    status: item.new_status,
                    note: item.note,
                    createdAt: toIsoString(item.created_at)
                })),
                payments: payments.map(payment => ({
                    status: payment.status,
                    amount: Number(payment.amount || 0),
                    currency: payment.currency,
                    method: payment.payment_method,
                    createdAt: toIsoString(payment.created_at)
                }))
            }
        });
    } catch (error) {
        return next(error);
    }
}

async function exportOrders(req, res, next) {
    try {
        const filters = buildFilters(req.query);

        const [rows] = await db.execute(
            `SELECT
                o.order_number,
                u.full_name AS customer_name,
                u.email AS customer_email,
                o.service_name_snapshot,
                o.package_name_snapshot,
                o.project_title,
                o.total_amount,
                o.currency,
                o.status,
                o.payment_status,
                o.created_at,
                o.deadline
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             ${filters.where}
             ORDER BY o.created_at DESC, o.id DESC`,
            filters.params
        );

        const csv = createCsv(rows);

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
            "Content-Disposition",
            'attachment; filename="digital-goods-hub-orders.csv"'
        );
        res.setHeader("Cache-Control", "no-store");

        return res.status(200).send(csv);
    } catch (error) {
        if (error.status) {
            return res.status(error.status).json({
                success: false,
                message: error.message
            });
        }
        return next(error);
    }
}


async function updateStatus(req, res, next) {
    let connection;
    let transactionStarted = false;

    const transitions = {
        pending_payment: ["pending_review", "cancelled"],
        pending_review: ["confirmed", "cancelled"],
        confirmed: ["in_progress", "on_hold", "cancelled"],
        in_progress: ["on_hold", "completed", "cancelled"],
        on_hold: ["in_progress", "cancelled"],
        completed: [],
        cancelled: [],
        refunded: []
    };

    try {
        const orderNumber = typeof req.params.orderId === "string"
            ? req.params.orderId.trim()
            : "";

        const newStatus = typeof req.body?.status === "string"
            ? req.body.status.trim().toLowerCase()
            : "";

        const note = req.body?.note === undefined || req.body?.note === null
            ? null
            : typeof req.body.note === "string"
                ? req.body.note.trim()
                : null;

        const adminId = Number(req.session?.user?.id);

        if (!/^[A-Za-z0-9-]{1,40}$/.test(orderNumber)) {
            return res.status(400).json({
                success: false,
                message: "Invalid order reference."
            });
        }

        if (!Object.prototype.hasOwnProperty.call(transitions, newStatus) ||
            newStatus === "refunded") {
            return res.status(400).json({
                success: false,
                message: "Invalid order status."
            });
        }

        if (req.body?.note !== undefined &&
            req.body?.note !== null &&
            typeof req.body.note !== "string") {
            return res.status(400).json({
                success: false,
                message: "Invalid status update note."
            });
        }

        if (note && note.length > 1000) {
            return res.status(400).json({
                success: false,
                message: "Status update note cannot exceed 1000 characters."
            });
        }

        if (!Number.isSafeInteger(adminId) || adminId <= 0) {
            return res.status(403).json({
                success: false,
                message: "A valid admin session is required."
            });
        }

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [rows] = await connection.execute(
            `SELECT
                o.id,
                o.user_id,
                o.order_number,
                o.status,
                u.email AS customer_email,
                u.full_name AS customer_name,
                o.service_name_snapshot,
                o.project_title
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             WHERE o.order_number = ?
             LIMIT 1
             FOR UPDATE`,
            [orderNumber]
        );

        if (!rows.length) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(404).json({
                success: false,
                message: "Order not found."
            });
        }

        const order = rows[0];
        const notificationPreferences = await getNotificationPreferences(
            connection,
            order.user_id
        );
        const previousStatus = order.status;

        if (previousStatus === newStatus) {
            await connection.commit();
            transactionStarted = false;

            return res.status(200).json({
                success: true,
                message: "Order already has this status.",
                order: {
                    orderNumber: order.order_number,
                    status: previousStatus
                }
            });
        }

        if (!transitions[previousStatus] ||
            !transitions[previousStatus].includes(newStatus)) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(409).json({
                success: false,
                message: `Transition from ${previousStatus} to ${newStatus} is not allowed.`
            });
        }

        await connection.execute(
            `UPDATE orders
             SET status = ?,
                 started_at = CASE
                     WHEN ? = 'in_progress' THEN COALESCE(started_at, NOW())
                     ELSE started_at
                 END,
                 completed_at = CASE
                     WHEN ? = 'completed' THEN NOW()
                     ELSE completed_at
                 END
             WHERE id = ?`,
            [newStatus, newStatus, newStatus, order.id]
        );

        const [historyResult] = await connection.execute(
            `INSERT INTO order_status_history
                (order_id, changed_by, old_status, new_status, note)
             VALUES (?, ?, ?, ?, ?)`,
            [order.id, adminId, previousStatus, newStatus, note]
        );

        // Queue a customer notification inside the same transaction.
        // The worker will send it only after this transaction commits.
        const customerEmail = String(order.customer_email || "").trim();

        if (notificationPreferences.email.orderUpdates && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
            const statusLabel = newStatus.replace(/_/g, " ");
            const customerName = String(order.customer_name || "Customer");
            const serviceName = String(order.service_name_snapshot || "Digital service");
            const projectTitle = String(order.project_title || "Your project");

            const escapeHtml = (value) => String(value).replace(/[&<>"']/g, character => ({
                "&": "&amp;",
                "<": "&lt;",
                ">": "&gt;",
                '"': "&quot;",
                "'": "&#39;"
            })[character]);

            const subject = `Order ${order.order_number}: status updated`;
            const textBody = [
                `Hello ${customerName},`,
                "",
                `The status of your Digital Goods Hub order ${order.order_number} has been updated.`,
                "",
                `Service: ${serviceName}`,
                `Project: ${projectTitle}`,
                `New status: ${statusLabel}`,
                "",
                "You can sign in to your account to view your order details.",
                "",
                "Digital Goods Hub"
            ].join("\n");

            const htmlBody = `
                <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#172033">
                    <h2 style="color:#2563eb">Digital Goods Hub</h2>
                    <p>Hello ${escapeHtml(customerName)},</p>
                    <p>The status of your order has been updated.</p>
                    <div style="padding:16px;background:#f1f5f9;border-radius:8px">
                        <p><strong>Order:</strong> ${escapeHtml(order.order_number)}</p>
                        <p><strong>Service:</strong> ${escapeHtml(serviceName)}</p>
                        <p><strong>Project:</strong> ${escapeHtml(projectTitle)}</p>
                        <p><strong>New status:</strong> ${escapeHtml(statusLabel)}</p>
                    </div>
                    <p>You can sign in to your account to view your order details.</p>
                    <p>Digital Goods Hub</p>
                </div>
            `;

            await connection.execute(
                `INSERT INTO email_outbox
                    (
                        event_key,
                        event_type,
                        order_id,
                        recipient_email,
                        subject,
                        text_body,
                        html_body
                    )
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [
                    `order-status:${historyResult.insertId}`,
                    "order.status_updated",
                    order.id,
                    customerEmail,
                    subject,
                    textBody,
                    htmlBody
                ]
            );
        }

        if (notificationPreferences.inApp.orderUpdates) {
            const statusLabelForNotification = newStatus.replace(/_/g, " ");

            await connection.execute(
                `INSERT INTO notifications
                    (user_id, type, title, message, link_url)
                 VALUES (?, ?, ?, ?, ?)`,
                [
                    order.user_id,
                    "order_status",
                    "Order status updated",
                    `Your order ${order.order_number} is now ${statusLabelForNotification}.`,
                    `/customer/order-details.html?id=${encodeURIComponent(order.id)}`
                ]
            );
        }

        const metadata = JSON.stringify({
            orderNumber: order.order_number,
            previousStatus,
            newStatus,
            note
        });

        await connection.execute(
            `INSERT INTO admin_audit_logs
                (
                    actor_user_id,
                    action,
                    entity_type,
                    entity_id,
                    ip_address,
                    user_agent,
                    metadata
                )
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                adminId,
                "admin.order.status_updated",
                "order",
                order.order_number,
                req.ip || null,
                String(req.get("user-agent") || "").slice(0, 500) || null,
                metadata
            ]
        );

        await connection.commit();
        transactionStarted = false;

        return res.status(200).json({
            success: true,
            message: "Order status updated successfully.",
            order: {
                orderNumber: order.order_number,
                previousStatus,
                status: newStatus
            }
        });
    } catch (error) {
        if (connection && transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error("Order status rollback failed:", rollbackError.message);
            }
        }

        if (error.status) {
            return res.status(error.status).json({
                success: false,
                message: error.message
            });
        }

        return next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
}
module.exports = {
    list,
    summary,
    details,
    exportOrders,
    updateStatus
};

