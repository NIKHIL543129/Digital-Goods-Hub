"use strict";

const db = require("../config/database");
const { getNotificationPreferences } = require("../utils/notification-preferences");

const QUOTATION_STATUSES = [
    "new", "reviewing", "quoted", "accepted",
    "rejected", "expired", "converted"
];

function createError(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function adminId(req) {
    return Number(req.session?.user?.id);
}

function iso(value) {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
}

function parseId(value) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw createError("Invalid quotation reference.");
    }
    return id;
}

function parseDateRange(value) {
    const range = String(value || "").trim().toLowerCase();
    const allowed = {
        today: 1,
        "7days": 7,
        "7": 7,
        "30days": 30,
        "30": 30,
        "90days": 90,
        "90": 90,
        "365days": 365,
        "365": 365
    };
    return allowed[range] || null;
}

function validateQuote(body) {
    const amount = Number(body.amount);
    const taxAmount = body.taxAmount === "" ||
        body.taxAmount === null ||
        body.taxAmount === undefined
        ? 0
        : Number(body.taxAmount);

    const deliveryEstimate = String(body.deliveryEstimate || "").trim();
    const validUntil = String(body.validUntil || "").trim();
    const scope = String(body.scope || "").trim();
    const exclusions = String(body.exclusions || "").trim();
    const paymentTerms = String(body.paymentTerms || "").trim();
    const internalNotes = String(body.internalNotes || "").trim();
    const customerMessage = String(body.customerMessage || "").trim();
    const status = String(body.status || "").trim().toLowerCase();

    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
        throw createError("Quotation amount must be between 0.01 and 100000000 INR.");
    }

    if (!Number.isFinite(taxAmount) || taxAmount < 0 || taxAmount > 100000000) {
        throw createError("Enter a valid tax amount.");
    }

    if (Math.round((amount + taxAmount) * 100) / 100 > 100000000) {
        throw createError("Quotation total exceeds the permitted amount.");
    }

    if (!deliveryEstimate || deliveryEstimate.length > 120) {
        throw createError("Enter a valid delivery estimate.");
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil) ||
        Number.isNaN(Date.parse(validUntil + "T00:00:00Z"))) {
        throw createError("Enter a valid quotation validity date.");
    }

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    if (new Date(validUntil + "T00:00:00Z") < today) {
        throw createError("Quotation validity date cannot be in the past.");
    }

    if (!scope || scope.length > 5000) {
        throw createError("Scope of work is required and must be under 5000 characters.");
    }

    if (exclusions.length > 3000 ||
        !paymentTerms ||
        paymentTerms.length > 2000 ||
        internalNotes.length > 2000 ||
        customerMessage.length > 500) {
        throw createError("One or more quotation fields exceed their allowed length.");
    }

    if (!["reviewing", "quoted", "rejected"].includes(status)) {
        throw createError("Invalid quotation status.");
    }

    return {
        amount: amount.toFixed(2),
        taxAmount: taxAmount.toFixed(2),
        deliveryEstimate,
        validUntil,
        scope,
        exclusions: exclusions || null,
        paymentTerms,
        internalNotes: internalNotes || null,
        customerMessage: customerMessage || null,
        status
    };
}

async function writeAudit(connection, req, action, quotation) {
    await connection.execute(
        `INSERT INTO admin_audit_logs
            (actor_user_id, action, entity_type, entity_id,
             ip_address, user_agent, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
            adminId(req),
            action,
            "quotation",
            String(quotation.id),
            req.ip || null,
            String(req.get("user-agent") || "").slice(0, 500) || null,
            JSON.stringify({
                quotationNumber: quotation.quotation_number,
                status: quotation.status
            })
        ]
    );
}

async function list(req, res, next) {
    try {
        const page = Math.max(1, Math.min(
            Number.parseInt(req.query.page, 10) || 1, 1000000
        ));
        const limit = Math.max(1, Math.min(
            Number.parseInt(req.query.limit, 10) || 10, 100
        ));
        const offset = (page - 1) * limit;

        const conditions = [];
        const params = [];

        const search = String(req.query.search || "").trim().slice(0, 100);
        if (search) {
            conditions.push(`(
                q.quotation_number LIKE ?
                OR q.customer_name LIKE ?
                OR q.customer_email LIKE ?
                OR q.project_title LIKE ?
                OR q.service_requested LIKE ?
            )`);
            const term = `%${search}%`;
            params.push(term, term, term, term, term);
        }

        const status = String(req.query.status || "").trim().toLowerCase();
        if (status) {
            if (!QUOTATION_STATUSES.includes(status)) {
                throw createError("Invalid quotation status filter.");
            }
            conditions.push("q.status = ?");
            params.push(status);
        }

        const days = parseDateRange(req.query.dateRange);
        if (days) {
            conditions.push("q.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)");
            params.push(days);
        }

        const where = conditions.length
            ? "WHERE " + conditions.join(" AND ")
            : "";

        const [[countRows], [rows]] = await Promise.all([
            db.execute(
                `SELECT COUNT(*) AS total
                 FROM quotations q ${where}`,
                params
            ),
            db.execute(
                `SELECT q.id, q.quotation_number, q.customer_name,
                        q.customer_email, q.project_title,
                        q.service_requested, q.budget_range,
                        q.currency, q.status, q.created_at
                 FROM quotations q
                 ${where}
                 ORDER BY q.created_at DESC, q.id DESC
                 LIMIT ? OFFSET ?`,
                [...params, limit, offset]
            )
        ]);

        const total = Number(countRows[0]?.total || 0);

        return res.json({
            success: true,
            items: rows.map(row => ({
                id: String(row.id),
                reference: row.quotation_number,
                projectTitle: row.project_title,
                customer: {
                    name: row.customer_name,
                    email: row.customer_email
                },
                serviceName: row.service_requested || "Not specified",
                budget: row.budget_range,
                currency: row.currency || "INR",
                submittedAt: iso(row.created_at),
                status: row.status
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
                COUNT(*) AS total,
                SUM(status IN ('new', 'reviewing')) AS pending,
                SUM(status = 'quoted') AS sent,
                SUM(status = 'accepted') AS accepted
             FROM quotations`
        );

        const row = rows[0] || {};
        return res.json({
            success: true,
            total: Number(row.total || 0),
            pending: Number(row.pending || 0),
            sent: Number(row.sent || 0),
            accepted: Number(row.accepted || 0)
        });
    } catch (error) {
        next(error);
    }
}

async function details(req, res, next) {
    try {
        const id = parseId(req.params.quotationId);

        const [rows] = await db.execute(
            `SELECT q.*,
                    o.id AS linked_order_id
             FROM quotations q
             LEFT JOIN orders o ON o.quotation_id = q.id
             WHERE q.id = ?
             LIMIT 1`,
            [id]
        );

        if (!rows.length) {
            return res.status(404).json({
                success: false,
                message: "Quotation not found."
            });
        }

        const q = rows[0];
        let attachments = [];

        if (q.linked_order_id) {
            const [files] = await db.execute(
                `SELECT id, original_filename
                 FROM customer_files
                 WHERE order_id = ?
                   AND visibility = 'customer_and_admin'
                   AND status = 'active'
                 ORDER BY created_at DESC`,
                [q.linked_order_id]
            );

            attachments = files.map(file => ({
                name: file.original_filename,
                downloadUrl: `/api/admin/files/${file.id}/download`
            }));
        }

        return res.json({
            success: true,
            id: String(q.id),
            reference: q.quotation_number,
            customer: {
                name: q.customer_name,
                email: q.customer_email,
                phone: q.customer_phone
            },
            projectTitle: q.project_title,
            serviceName: q.service_requested || "Not specified",
            projectType: q.project_type,
            budget: q.budget_range,
            currency: q.currency || "INR",
            timeline: q.preferred_timeline,
            submittedAt: iso(q.created_at),
            description: q.description,
            attachments,
            status: q.status,
            customerMessage: q.customer_message || "",
            sentAt: q.sent_at ? iso(q.sent_at) : null,
            quotation: {
                amount: q.quoted_amount === null ? null : Number(q.quoted_amount),
                taxAmount: Number(q.tax_amount || 0),
                deliveryEstimate: q.delivery_estimate || "",
                validUntil: q.valid_until ? String(q.valid_until).slice(0, 10) : "",
                scope: q.scope_of_work || "",
                exclusions: q.exclusions || "",
                paymentTerms: q.payment_terms || "",
                internalNotes: q.admin_notes || ""
            }
        });
    } catch (error) {
        next(error);
    }
}

async function update(req, res, next) {
    let connection;
    let transactionStarted = false;

    try {
        const id = parseId(req.params.quotationId);
        const quote = validateQuote(req.body || {});

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [rows] = await connection.execute(
            `SELECT id, quotation_number, status, sent_at
             FROM quotations
             WHERE id = ?
             FOR UPDATE`,
            [id]
        );

        if (!rows.length) {
            await connection.rollback();
            transactionStarted = false;
            return res.status(404).json({
                success: false,
                message: "Quotation not found."
            });
        }

        const current = rows[0];

        if (["accepted", "converted", "expired"].includes(current.status)) {
            await connection.rollback();
            transactionStarted = false;
            return res.status(409).json({
                success: false,
                message: "This quotation is no longer editable."
            });
        }

        if (current.sent_at) {
            await connection.rollback();
            transactionStarted = false;
            return res.status(409).json({
                success: false,
                message: "This quotation has already been queued for email and can no longer be edited."
            });
        }

        await connection.execute(
            `UPDATE quotations
             SET quoted_amount = ?,
                 tax_amount = ?,
                 currency = 'INR',
                 delivery_estimate = ?,
                 valid_until = ?,
                 scope_of_work = ?,
                 exclusions = ?,
                 payment_terms = ?,
                 admin_notes = ?,
                 customer_message = ?,
                 status = ?,
                 updated_at = NOW()
             WHERE id = ?`,
            [
                quote.amount,
                quote.taxAmount,
                quote.deliveryEstimate,
                quote.validUntil + " 23:59:59",
                quote.scope,
                quote.exclusions,
                quote.paymentTerms,
                quote.internalNotes,
                quote.customerMessage,
                quote.status,
                id
            ]
        );

        await writeAudit(connection, req, "admin.quotation.updated", {
            ...current,
            status: quote.status
        });

        await connection.commit();
        transactionStarted = false;

        return res.json({
            success: true,
            message: "Quotation saved successfully.",
            status: quote.status
        });
    } catch (error) {
        if (connection && transactionStarted) {
            try { await connection.rollback(); } catch (_) {}
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
}

async function send(req, res, next) {
    let connection;
    let transactionStarted = false;

    try {
        const id = parseId(req.params.quotationId);

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [rows] = await connection.execute(
            `SELECT q.*,
                    o.id AS linked_order_id,
                    o.user_id AS linked_order_user_id
             FROM quotations q
             LEFT JOIN orders o ON o.quotation_id = q.id
             WHERE q.id = ?
             LIMIT 1
             FOR UPDATE`,
            [id]
        );

        if (!rows.length) {
            await connection.rollback();
            transactionStarted = false;
            return res.status(404).json({
                success: false,
                message: "Quotation not found."
            });
        }

        const q = rows[0];

        const notificationPreferences = q.linked_order_user_id
            ? await getNotificationPreferences(connection, q.linked_order_user_id)
            : null;

        const allowCustomerEmail = !notificationPreferences ||
            notificationPreferences.email.orderUpdates;

        if (q.sent_at) {
            await connection.commit();
            transactionStarted = false;
            return res.json({
                success: true,
                sent: true,
                alreadyQueued: true,
                message: "This quotation has already been queued for email delivery."
            });
        }

        if (q.status !== "quoted") {
            throw createError("Save the quotation with status 'quoted' before sending.");
        }

        if (!q.quoted_amount || Number(q.quoted_amount) <= 0 ||
            !q.delivery_estimate || !q.scope_of_work ||
            !q.payment_terms || !q.valid_until) {
            throw createError("Complete all required quotation fields before sending.");
        }

        const recipient = String(q.customer_email || "").trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
            throw createError("The customer email address is invalid.");
        }

        if (new Date(q.valid_until).getTime() < Date.now()) {
            throw createError("This quotation has expired. Update its validity date before sending.");
        }

        const amount = Number(q.quoted_amount);
        const tax = Number(q.tax_amount || 0);
        const total = amount + tax;
        const customer = String(q.customer_name || "Customer");
        const reference = q.quotation_number;
        const subject = `Your Digital Goods Hub quotation ${reference}`;

        const textBody = [
            `Hello ${customer},`,
            "",
            "Your project quotation is ready.",
            "",
            `Quotation reference: ${reference}`,
            `Project: ${q.project_title}`,
            `Service: ${q.service_requested || "Digital services"}`,
            `Quotation amount: INR ${amount.toFixed(2)}`,
            `Tax amount: INR ${tax.toFixed(2)}`,
            `Total: INR ${total.toFixed(2)}`,
            `Estimated delivery: ${q.delivery_estimate}`,
            `Valid until: ${String(q.valid_until).slice(0, 10)}`,
            "",
            "Scope of work:",
            q.scope_of_work,
            "",
            "Exclusions:",
            q.exclusions || "As discussed and agreed in writing.",
            "",
            "Payment terms:",
            q.payment_terms,
            "",
            q.customer_message || "",
            "",
            "Please sign in to your Digital Goods Hub account to review your quotation.",
            "",
            "Digital Goods Hub"
        ].filter(Boolean).join("\n");

        const htmlBody = `
            <div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;padding:24px;color:#172033;line-height:1.6">
                <h2 style="color:#2874F0">Digital Goods Hub</h2>
                <p>Hello ${escapeHtml(customer)},</p>
                <p>Your project quotation is ready for review.</p>
                <div style="padding:18px;background:#f3f6fb;border-radius:10px">
                    <p><strong>Reference:</strong> ${escapeHtml(reference)}</p>
                    <p><strong>Project:</strong> ${escapeHtml(q.project_title)}</p>
                    <p><strong>Service:</strong> ${escapeHtml(q.service_requested || "Digital services")}</p>
                    <p><strong>Quotation amount:</strong> INR ${amount.toFixed(2)}</p>
                    <p><strong>Tax amount:</strong> INR ${tax.toFixed(2)}</p>
                    <p><strong>Total:</strong> INR ${total.toFixed(2)}</p>
                    <p><strong>Estimated delivery:</strong> ${escapeHtml(q.delivery_estimate)}</p>
                    <p><strong>Valid until:</strong> ${escapeHtml(String(q.valid_until).slice(0, 10))}</p>
                </div>
                <h3>Scope of work</h3>
                <p>${escapeHtml(q.scope_of_work).replace(/\n/g, "<br>")}</p>
                <h3>Exclusions</h3>
                <p>${escapeHtml(q.exclusions || "As discussed and agreed in writing.").replace(/\n/g, "<br>")}</p>
                <h3>Payment terms</h3>
                <p>${escapeHtml(q.payment_terms).replace(/\n/g, "<br>")}</p>
                ${q.customer_message ? `<p>${escapeHtml(q.customer_message)}</p>` : ""}
                <p>Please sign in to your account to review your quotation.</p>
                <p>Digital Goods Hub</p>
            </div>
        `;

        if (!allowCustomerEmail) {
            await writeAudit(
                connection,
                req,
                "admin.quotation.email_skipped_customer_preference",
                q
            );

            await connection.commit();
            transactionStarted = false;

            return res.json({
                success: true,
                sent: false,
                queued: false,
                message: "Customer email preference is disabled. The quotation remains unsent."
            });
        }

        await connection.execute(
            `INSERT INTO email_outbox
                (event_key, event_type, order_id, recipient_email,
                 subject, text_body, html_body)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                `quotation-sent:${id}`,
                "quotation.sent",
                q.linked_order_id || null,
                recipient,
                subject,
                textBody,
                htmlBody
            ]
        );

        await connection.execute(
            `UPDATE quotations
             SET sent_at = NOW(), updated_at = NOW()
             WHERE id = ?`,
            [id]
        );

        await writeAudit(connection, req, "admin.quotation.email_queued", q);

        await connection.commit();
        transactionStarted = false;

        return res.json({
            success: true,
            sent: true,
            queued: true,
            message: "Quotation email has been queued for delivery."
        });
    } catch (error) {
        if (connection && transactionStarted) {
            try { await connection.rollback(); } catch (_) {}
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
}

module.exports = {
    list,
    summary,
    details,
    update,
    send
};

