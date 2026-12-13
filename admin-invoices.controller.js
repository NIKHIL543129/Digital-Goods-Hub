"use strict";

const db = require("../config/database");
const { getNotificationPreferences } = require("../utils/notification-preferences");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const STORAGE_ROOT = path.resolve(__dirname, "../../storage");
const INVOICE_ROOT = path.resolve(STORAGE_ROOT, "invoices");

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
        throw createError("Invalid invoice or order reference.");
    }
    return id;
}

function safeDate(value) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        throw createError("Invalid invoice due date.");
    }
    return date.toISOString().slice(0, 10);
}

function money(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount < 0) {
        throw createError("Invoice contains an invalid amount.", 409);
    }
    return amount.toFixed(2);
}

function invoiceNumber() {
    const date = new Date();
    const day = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("");
    return `DGH-INV-${day}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function pdfEscape(value) {
    return String(value ?? "")
        .normalize("NFKD")
        .replace(/[^\x20-\x7E]/g, "")
        .replace(/([\\()])/g, "\\$1")
        .slice(0, 110);
}

function buildInvoicePdf(invoice) {
    const lines = [
        "DIGITAL GOODS HUB",
        "TAX INVOICE",
        "",
        `Invoice Number: ${invoice.invoice_number}`,
        `Invoice Date: ${new Date().toISOString().slice(0, 10)}`,
        `Due Date: ${invoice.due_at ? new Date(invoice.due_at).toISOString().slice(0, 10) : "On request"}`,
        "",
        `Customer: ${invoice.customer_name}`,
        `Email: ${invoice.customer_email}`,
        `Order Reference: ${invoice.order_number}`,
        `Project: ${invoice.project_title || "Digital services"}`,
        "",
        "-----------------------------------------------",
        `Subtotal: ${invoice.currency} ${money(invoice.subtotal)}`,
        `Discount: ${invoice.currency} ${money(invoice.discount_amount)}`,
        `Tax: ${invoice.currency} ${money(invoice.tax_amount)}`,
        `Total Due: ${invoice.currency} ${money(invoice.total_amount)}`,
        "-----------------------------------------------",
        "",
        "Please use the invoice number as your payment reference.",
        "This invoice was generated electronically."
    ];

    const commands = [
        "BT",
        "/F1 11 Tf",
        "50 790 Td",
        "15 TL"
    ];

    lines.forEach((line, index) => {
        if (index > 0) commands.push("T*");
        commands.push(`(${pdfEscape(line)}) Tj`);
    });

    commands.push("ET");

    const stream = commands.join("\n");
    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`
    ];

    let pdf = "%PDF-1.4\n";
    const offsets = [0];

    objects.forEach((object, index) => {
        offsets.push(Buffer.byteLength(pdf, "ascii"));
        pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });

    const xrefOffset = Buffer.byteLength(pdf, "ascii");
    pdf += `xref\n0 ${objects.length + 1}\n`;
    pdf += "0000000000 65535 f \n";

    for (let i = 1; i < offsets.length; i++) {
        pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    }

    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
    pdf += `startxref\n${xrefOffset}\n%%EOF\n`;

    return Buffer.from(pdf, "ascii");
}

function safeInvoicePath(storageKey) {
    const target = path.resolve(STORAGE_ROOT, String(storageKey || ""));
    if (!target.startsWith(INVOICE_ROOT + path.sep)) {
        throw createError("Invoice file path is invalid.", 403);
    }
    return target;
}

async function list(req, res, next) {
    try {
        const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
        const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
        const offset = (page - 1) * limit;
        const status = String(req.query.status || "").trim();
        const search = String(req.query.search || "").trim().slice(0, 100);

        const conditions = [];
        const params = [];

        if (status) {
            if (!["draft", "issued", "cancelled"].includes(status)) {
                throw createError("Invalid invoice status filter.");
            }
            conditions.push("i.status = ?");
            params.push(status);
        }

        if (search) {
            conditions.push(`(
                i.invoice_number LIKE ?
                OR o.order_number LIKE ?
                OR u.full_name LIKE ?
                OR u.email LIKE ?
            )`);
            const term = `%${search}%`;
            params.push(term, term, term, term);
        }

        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

        const [countRows] = await db.execute(
            `SELECT COUNT(*) AS total
             FROM invoices i
             INNER JOIN orders o ON o.id = i.order_id
             INNER JOIN users u ON u.id = i.user_id
             ${where}`,
            params
        );

        const [rows] = await db.execute(
            `SELECT i.id, i.invoice_number, i.order_id, i.user_id,
                    i.subtotal, i.discount_amount, i.tax_amount,
                    i.total_amount, i.currency, i.status,
                    i.issued_at, i.due_at, i.created_at,
                    o.order_number, o.project_title,
                    u.full_name AS customer_name, u.email AS customer_email
             FROM invoices i
             INNER JOIN orders o ON o.id = i.order_id
             INNER JOIN users u ON u.id = i.user_id
             ${where}
             ORDER BY i.created_at DESC, i.id DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset]
        );

        const total = Number(countRows[0]?.total || 0);

        res.json({
            success: true,
            invoices: rows.map(row => ({
                id: row.id,
                invoiceNumber: row.invoice_number,
                orderId: row.order_id,
                orderReference: row.order_number,
                projectTitle: row.project_title,
                customerName: row.customer_name,
                customerEmail: row.customer_email,
                subtotal: Number(row.subtotal),
                discountAmount: Number(row.discount_amount),
                taxAmount: Number(row.tax_amount),
                totalAmount: Number(row.total_amount),
                currency: row.currency,
                status: row.status,
                issuedAt: row.issued_at,
                dueAt: row.due_at,
                createdAt: row.created_at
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

async function details(req, res, next) {
    try {
        const id = parseId(req.params.invoiceId);

        const [rows] = await db.execute(
            `SELECT i.*, o.order_number, o.project_title,
                    o.status AS order_status,
                    u.full_name AS customer_name, u.email AS customer_email
             FROM invoices i
             INNER JOIN orders o ON o.id = i.order_id
             INNER JOIN users u ON u.id = i.user_id
             WHERE i.id = ?
             LIMIT 1`,
            [id]
        );

        if (!rows.length) throw createError("Invoice not found.", 404);

        const row = rows[0];

        res.json({
            success: true,
            invoice: {
                id: row.id,
                invoiceNumber: row.invoice_number,
                orderId: row.order_id,
                orderReference: row.order_number,
                projectTitle: row.project_title,
                orderStatus: row.order_status,
                customerName: row.customer_name,
                customerEmail: row.customer_email,
                subtotal: Number(row.subtotal),
                discountAmount: Number(row.discount_amount),
                taxAmount: Number(row.tax_amount),
                totalAmount: Number(row.total_amount),
                currency: row.currency,
                status: row.status,
                issuedAt: row.issued_at,
                dueAt: row.due_at,
                downloadUrl: row.invoice_file_key
                    ? `/api/admin/invoices/${row.id}/download`
                    : null
            }
        });
    } catch (error) {
        next(error);
    }
}

async function createDraft(req, res, next) {
    let connection;

    try {
        adminId(req);
        const orderId = parseId(req.body?.orderId);
        const dueAt = safeDate(req.body?.dueAt);

        connection = await db.getConnection();
        await connection.beginTransaction();

        const [orders] = await connection.execute(
            `SELECT id, user_id, currency, subtotal, discount_amount,
                    tax_amount, total_amount, status, payment_status
             FROM orders
             WHERE id = ?
             FOR UPDATE`,
            [orderId]
        );

        const order = orders[0];
        if (!order) throw createError("Order not found.", 404);

        if (["cancelled", "refunded"].includes(order.status)) {
            throw createError("An invoice cannot be created for a cancelled or refunded order.", 409);
        }

        const [existing] = await connection.execute(
            "SELECT id, invoice_number, status FROM invoices WHERE order_id = ? LIMIT 1",
            [orderId]
        );

        if (existing.length) {
            throw createError(
                `This order already has invoice ${existing[0].invoice_number} (${existing[0].status}).`,
                409
            );
        }

        const number = invoiceNumber();

        const [result] = await connection.execute(
            `INSERT INTO invoices
             (invoice_number, order_id, user_id, subtotal, discount_amount,
              tax_amount, total_amount, currency, status, due_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
            [
                number,
                order.id,
                order.user_id,
                money(order.subtotal),
                money(order.discount_amount),
                money(order.tax_amount),
                money(order.total_amount),
                order.currency || "INR",
                dueAt
            ]
        );

        await connection.commit();

        res.status(201).json({
            success: true,
            message: "Invoice draft created.",
            invoiceId: result.insertId,
            invoiceNumber: number,
            status: "draft"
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

async function issue(req, res, next) {
    let connection;
    let createdFile = null;

    try {
        adminId(req);
        const invoiceId = parseId(req.params.invoiceId);

        connection = await db.getConnection();
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT i.*, o.order_number, o.project_title,
                    u.full_name AS customer_name, u.email AS customer_email
             FROM invoices i
             INNER JOIN orders o ON o.id = i.order_id
             INNER JOIN users u ON u.id = i.user_id
             WHERE i.id = ?
             FOR UPDATE`,
            [invoiceId]
        );

        const invoice = rows[0];
        if (!invoice) throw createError("Invoice not found.", 404);

        const notificationPreferences = await getNotificationPreferences(
            connection,
            invoice.user_id
        );

        if (invoice.status !== "draft") {
            throw createError("Only draft invoices can be issued.", 409);
        }

        const key = `invoices/${invoice.invoice_number}.pdf`;
        const target = safeInvoicePath(key);

        await fs.promises.mkdir(INVOICE_ROOT, { recursive: true });

        const pdf = buildInvoicePdf(invoice);
        await fs.promises.writeFile(target, pdf, { flag: "wx", mode: 0o600 });
        createdFile = target;

        await connection.execute(
            `UPDATE invoices
             SET status = 'issued',
                 invoice_file_key = ?,
                 issued_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status = 'draft'`,
            [key, invoiceId]
        );

        const invoiceAmount = Number(invoice.total_amount || 0).toFixed(2);
        const invoiceCurrency = String(invoice.currency || "INR");
        const invoiceDueDate = invoice.due_at
            ? new Date(invoice.due_at).toLocaleDateString("en-IN")
            : "Not specified";

        const escapeEmailHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[char]);

        const emailSubject = `Invoice ${invoice.invoice_number} has been issued`;

        const emailText = [
            `Hello ${invoice.customer_name || "Customer"},`,
            "",
            "Your invoice has been issued successfully.",
            "",
            `Invoice number: ${invoice.invoice_number}`,
            `Order reference: ${invoice.order_number}`,
            `Project: ${invoice.project_title || "Digital service"}`,
            `Total amount: ${invoiceCurrency} ${invoiceAmount}`,
            `Payment due date: ${invoiceDueDate}`,
            "",
            "Please sign in to your Digital Goods Hub customer account to view and download your invoice.",
            "",
            "Regards,",
            "Digital Goods Hub"
        ].join("\n");

        const emailHtml = `
            <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#243047;line-height:1.6">
                <h2 style="color:#286bd1">Your invoice has been issued</h2>
                <p>Hello ${escapeEmailHtml(invoice.customer_name || "Customer")},</p>
                <p>Your invoice has been issued successfully. You can sign in to your customer account to view and download it.</p>
                <table style="width:100%;border-collapse:collapse;margin:20px 0">
                    <tr><td style="padding:9px;border-bottom:1px solid #ddd">Invoice number</td><td style="padding:9px;border-bottom:1px solid #ddd"><strong>${escapeEmailHtml(invoice.invoice_number)}</strong></td></tr>
                    <tr><td style="padding:9px;border-bottom:1px solid #ddd">Order reference</td><td style="padding:9px;border-bottom:1px solid #ddd">${escapeEmailHtml(invoice.order_number)}</td></tr>
                    <tr><td style="padding:9px;border-bottom:1px solid #ddd">Project</td><td style="padding:9px;border-bottom:1px solid #ddd">${escapeEmailHtml(invoice.project_title || "Digital service")}</td></tr>
                    <tr><td style="padding:9px;border-bottom:1px solid #ddd">Total amount</td><td style="padding:9px;border-bottom:1px solid #ddd"><strong>${escapeEmailHtml(invoiceCurrency)} ${escapeEmailHtml(invoiceAmount)}</strong></td></tr>
                    <tr><td style="padding:9px;border-bottom:1px solid #ddd">Payment due date</td><td style="padding:9px;border-bottom:1px solid #ddd">${escapeEmailHtml(invoiceDueDate)}</td></tr>
                </table>
                <p>Please sign in to your Digital Goods Hub customer account to view and download your invoice.</p>
                <p>Regards,<br><strong>Digital Goods Hub</strong></p>
            </div>
        `;

        if (notificationPreferences.email.paymentUpdates) {
            await connection.execute(
                `INSERT INTO email_outbox
                    (event_key, event_type, order_id, recipient_email,
                     subject, text_body, html_body)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE event_key = event_key`,
                [
                    `invoice-issued:${invoiceId}`,
                    "invoice.issued_customer",
                    invoice.order_id,
                    invoice.customer_email,
                    emailSubject,
                    emailText,
                    emailHtml
                ]
            );
        }
        await connection.commit();
        createdFile = null;

        res.json({
            success: true,
            message: "Invoice issued and PDF generated.",
            invoiceId,
            invoiceNumber: invoice.invoice_number,
            status: "issued",
            downloadUrl: `/api/admin/invoices/${invoiceId}/download`
        });
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (_) {}
        }
        if (createdFile) {
            try { await fs.promises.unlink(createdFile); } catch (_) {}
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
}

async function cancel(req, res, next) {
    let connection;

    try {
        adminId(req);
        const invoiceId = parseId(req.params.invoiceId);
        const note = String(req.body?.reason || "").trim();

        if (!note || note.length > 1000) {
            throw createError("A cancellation reason is required (maximum 1000 characters).");
        }

        connection = await db.getConnection();
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT id, status, order_id
             FROM invoices
             WHERE id = ?
             FOR UPDATE`,
            [invoiceId]
        );

        const invoice = rows[0];
        if (!invoice) throw createError("Invoice not found.", 404);

        if (invoice.status === "cancelled") {
            throw createError("This invoice is already cancelled.", 409);
        }

        if (invoice.status === "issued") {
            const [payments] = await connection.execute(
                `SELECT COUNT(*) AS total
                 FROM payments
                 WHERE order_id = ?
                   AND status IN ('created','pending','authorized','captured','partially_refunded')`,
                [invoice.order_id]
            );

            if (Number(payments[0]?.total || 0) > 0) {
                throw createError(
                    "An issued invoice with payment activity cannot be cancelled here. Resolve the payment first.",
                    409
                );
            }
        }

        await connection.execute(
            "UPDATE invoices SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            [invoiceId]
        );

        await connection.commit();

        res.json({
            success: true,
            message: "Invoice cancelled.",
            invoiceId,
            status: "cancelled",
            reason: note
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

async function download(req, res, next) {
    try {
        const invoiceId = parseId(req.params.invoiceId);

        const [rows] = await db.execute(
            `SELECT invoice_file_key, invoice_number
             FROM invoices
             WHERE id = ? AND status = 'issued'
             LIMIT 1`,
            [invoiceId]
        );

        if (!rows.length || !rows[0].invoice_file_key) {
            throw createError("Issued invoice file not found.", 404);
        }

        const target = safeInvoicePath(rows[0].invoice_file_key);
        const stat = await fs.promises.stat(target).catch(() => null);

        if (!stat?.isFile()) throw createError("Invoice PDF is unavailable.", 404);

        res.setHeader("X-Content-Type-Options", "nosniff");
        res.download(target, `${rows[0].invoice_number}.pdf`);
    } catch (error) {
        next(error);
    }
}

module.exports = {
    list,
    details,
    createDraft,
    issue,
    cancel,
    download
};

