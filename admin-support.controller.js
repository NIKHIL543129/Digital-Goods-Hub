"use strict";

const db = require("../config/database");
const { getNotificationPreferences } = require("../utils/notification-preferences");
const z = require("zod");
const {
    storeMessageFiles,
    removeStoredMessageFiles,
    resolveMessageFilePath,
    safeMessageFilename
} = require("../utils/message-files");

function errorResponse(res, status, message) {
    return res.status(status).json({ success: false, message });
}

function escapeHtml(value) {
    return String(value || "").replace(/[&<>"']/g, (character) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
}

function positiveInteger(value, fallback, maximum) {
    const number = Number.parseInt(value, 10);
    if (!Number.isSafeInteger(number) || number < 1) return fallback;
    return Math.min(number, maximum);
}

async function listConversations(req, res, next) {
    try {
        const adminId = Number(req.session?.user?.id);
        if (!Number.isSafeInteger(adminId) || adminId <= 0) {
            return errorResponse(res, 403, "A valid admin session is required.");
        }

        const page = positiveInteger(req.query.page, 1, 100000);
        const limit = positiveInteger(req.query.limit, 25, 100);
        const offset = (page - 1) * limit;
        const search = typeof req.query.search === "string"
            ? req.query.search.trim().slice(0, 120)
            : "";
        const unreadOnly = req.query.unread === "1";

        const conditions = [];
        const params = [];

        if (search) {
            conditions.push(`(
                o.order_number LIKE ?
                OR o.project_title LIKE ?
                OR u.full_name LIKE ?
                OR u.email LIKE ?
            )`);
            const term = `%${search}%`;
            params.push(term, term, term, term);
        }

        if (unreadOnly) {
            conditions.push(`EXISTS (
                SELECT 1
                FROM order_messages unread
                INNER JOIN users sender ON sender.id = unread.sender_user_id
                LEFT JOIN order_message_reads mr
                  ON mr.order_id = unread.order_id
                 AND mr.user_id = ?
                WHERE unread.order_id = o.id
                  AND unread.is_internal = 0
                  AND unread.deleted_at IS NULL
                  AND sender.role = 'customer'
                  AND unread.id > COALESCE(mr.last_read_message_id, 0)
            )`);
            params.push(adminId);
        }

        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

        const [countRows] = await db.execute(
            `SELECT COUNT(*) AS total
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             ${where}`,
            params
        );

        const [rows] = await db.execute(
            `SELECT
                o.id AS order_id,
                o.order_number,
                o.project_title,
                o.service_name_snapshot,
                o.status AS order_status,
                o.created_at AS order_created_at,
                u.full_name AS customer_name,
                u.email AS customer_email,
                (
                    SELECT m.message
                    FROM order_messages m
                    WHERE m.order_id = o.id
                      AND m.is_internal = 0
                      AND m.deleted_at IS NULL
                    ORDER BY m.id DESC
                    LIMIT 1
                ) AS last_message,
                (
                    SELECT m.created_at
                    FROM order_messages m
                    WHERE m.order_id = o.id
                      AND m.is_internal = 0
                      AND m.deleted_at IS NULL
                    ORDER BY m.id DESC
                    LIMIT 1
                ) AS last_message_at,
                (
                    SELECT COUNT(*)
                    FROM order_messages incoming
                    INNER JOIN users sender
                      ON sender.id = incoming.sender_user_id
                    LEFT JOIN order_message_reads mr
                      ON mr.order_id = incoming.order_id
                     AND mr.user_id = ?
                    WHERE incoming.order_id = o.id
                      AND incoming.is_internal = 0
                      AND incoming.deleted_at IS NULL
                      AND sender.role = 'customer'
                      AND incoming.id > COALESCE(mr.last_read_message_id, 0)
                ) AS unread_count,
                (
                    SELECT COUNT(*)
                    FROM order_messages all_messages
                    WHERE all_messages.order_id = o.id
                      AND all_messages.deleted_at IS NULL
                ) AS message_count
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             ${where}
             ORDER BY
                COALESCE(last_message_at, o.created_at) DESC,
                o.id DESC
             LIMIT ? OFFSET ?`,
            [adminId, ...params, limit, offset]
        );

        return res.json({
            success: true,
            conversations: rows.map((row) => ({
                orderId: Number(row.order_id),
                orderReference: row.order_number,
                subject: row.project_title,
                service: row.service_name_snapshot,
                orderStatus: row.order_status,
                customerName: row.customer_name,
                customerEmail: row.customer_email,
                lastMessage: row.last_message || "No messages yet",
                updatedAt: row.last_message_at || row.order_created_at,
                unreadCount: Number(row.unread_count || 0),
                messageCount: Number(row.message_count || 0)
            })),
            page,
            limit,
            total: Number(countRows[0]?.total || 0),
            pages: Math.max(1, Math.ceil(Number(countRows[0]?.total || 0) / limit))
        });
    } catch (error) {
        return next(error);
    }
}

async function conversationMessages(req, res, next) {
    const orderId = Number(req.params.orderId);
    const adminId = Number(req.session?.user?.id);

    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
        return errorResponse(res, 404, "Conversation not found.");
    }

    if (!Number.isSafeInteger(adminId) || adminId <= 0) {
        return errorResponse(res, 403, "A valid admin session is required.");
    }

    const rawBeforeId = req.query.beforeId;
    let beforeId = null;

    if (rawBeforeId !== undefined && rawBeforeId !== "") {
        beforeId = Number(rawBeforeId);

        if (!Number.isSafeInteger(beforeId) || beforeId <= 0) {
            return errorResponse(res, 400, "Invalid message cursor.");
        }
    }

    try {
        const [orders] = await db.execute(
            `SELECT
                o.id,
                o.order_number,
                o.project_title,
                o.service_name_snapshot,
                o.status,
                u.full_name AS customer_name,
                u.email AS customer_email
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             WHERE o.id = ?
             LIMIT 1`,
            [orderId]
        );

        if (!orders.length) {
            return errorResponse(res, 404, "Conversation not found.");
        }

        const [rows] = await db.execute(
            `SELECT
                m.id,
                m.message,
                m.sender_user_id,
                m.is_internal,
                m.created_at,
                u.full_name AS sender_name,
                u.role AS sender_role
             FROM order_messages m
             INNER JOIN users u ON u.id = m.sender_user_id
             WHERE m.order_id = ?
               AND m.deleted_at IS NULL
               AND (? IS NULL OR m.id < ?)
             ORDER BY m.id DESC
             LIMIT 51`,
            [orderId, beforeId, beforeId]
        );

        const hasMoreOlder = rows.length > 50;

        if (hasMoreOlder) {
            rows.pop();
        }

        rows.reverse();

        const attachmentMap = new Map();

        if (rows.length) {
            const messageIds = rows.map(row => Number(row.id));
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
                    downloadUrl: `/api/admin/support/message-files/${Number(file.id)}/download`
                });
            }
        }

        // Mark only the latest messages actually returned as read.
        // Messages arriving after this query remain unread.
        if (beforeId === null && rows.length) {
            const lastVisibleMessageId = Number(rows[rows.length - 1].id);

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
                [orderId, adminId, lastVisibleMessageId]
            );
        }

        const order = orders[0];

        return res.json({
            success: true,
            order: {
                id: Number(order.id),
                reference: order.order_number,
                subject: order.project_title,
                service: order.service_name_snapshot,
                status: order.status,
                customerName: order.customer_name,
                customerEmail: order.customer_email
            },
            hasMoreOlder: hasMoreOlder,
            nextBeforeId: rows.length ? Number(rows[0].id) : null,
            messages: rows.map((row) => ({
                id: Number(row.id),
                body: row.message,
                senderId: Number(row.sender_user_id),
                senderName: row.sender_name,
                senderRole: row.sender_role,
                isInternal: Boolean(row.is_internal),
                createdAt: row.created_at,
                attachments: attachmentMap.get(Number(row.id)) || []
            }))
        });
    } catch (error) {
        return next(error);
    }
}
async function sendMessage(req, res, next) {
    const orderId = Number(req.params.orderId);
    const adminId = Number(req.session?.user?.id);

    const parsed = z.object({
        body: z.string().trim().min(1).max(5000),
        isInternal: z.preprocess(
            value => value === "true" ? true : value === "false" ? false : value,
            z.boolean().optional().default(false)
        )
    }).safeParse(req.body);

    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
        return errorResponse(res, 404, "Conversation not found.");
    }

    if (!Number.isSafeInteger(adminId) || adminId <= 0) {
        return errorResponse(res, 403, "A valid admin session is required.");
    }

    if (!parsed.success) {
        return errorResponse(res, 400, "Enter a message under 5,000 characters.");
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
                u.full_name AS customer_name,
                u.email AS customer_email
             FROM orders o
             INNER JOIN users u ON u.id = o.user_id
             WHERE o.id = ?
             LIMIT 1
             FOR UPDATE`,
            [orderId]
        );

        if (!orders.length) {
            await connection.rollback();
            transactionStarted = false;
            return errorResponse(res, 404, "Conversation not found.");
        }

        const order = orders[0];
        const isInternal = parsed.data.isInternal;

        const [insertResult] = await connection.execute(
            `INSERT INTO order_messages
                (order_id, sender_user_id, message, is_internal)
             VALUES (?, ?, ?, ?)`,
            [orderId, adminId, parsed.data.body, isInternal ? 1 : 0]
        );

        const messageId = Number(insertResult.insertId);

        const attachments = await storeMessageFiles(
            connection,
            messageId,
            adminId,
            req.files || [],
            storedPaths
        );

        await connection.execute(
            `INSERT INTO order_message_reads
                (order_id, user_id, last_read_message_id, read_at)
             VALUES (?, ?, ?, CURRENT_TIMESTAMP)
             ON DUPLICATE KEY UPDATE
                last_read_message_id = GREATEST(
                    last_read_message_id,
                    VALUES(last_read_message_id)
                ),
                read_at = CURRENT_TIMESTAMP`,
            [orderId, adminId, messageId]
        );

        if (!isInternal) {
            const notificationPreferences = await getNotificationPreferences(
                connection,
                order.user_id
            );

            if (notificationPreferences.inApp.projectMessages) {
                await connection.execute(
                    `INSERT INTO notifications
                        (user_id, type, title, message, link_url)
                     VALUES (?, ?, ?, ?, ?)`,
                    [
                        order.user_id,
                        "support_reply",
                        "New support reply",
                        `Our team replied to your conversation about ${order.project_title}.`,
                        `/customer/order-details.html?id=${encodeURIComponent(orderId)}`
                    ]
                );
            }

            if (
                notificationPreferences.email.projectMessages &&
                order.customer_email
            ) {
                const subject = `New support reply for order ${order.order_number}`;
                const textBody =
                    `Hello ${order.customer_name},\n\n` +
                    `Our team has replied to your support conversation for ` +
                    `${order.project_title} (${order.order_number}).\n\n` +
                    `${parsed.data.body}\n\n` +
                    `Please sign in to your customer account to continue the conversation.`;

                const htmlBody =
                    `<p>Hello ${escapeHtml(order.customer_name)},</p>` +
                    `<p>Our team has replied to your support conversation for ` +
                    `<strong>${escapeHtml(order.project_title)}</strong> ` +
                    `(${escapeHtml(order.order_number)}).</p>` +
                    `<blockquote>${escapeHtml(parsed.data.body).replace(/\n/g, "<br>")}</blockquote>` +
                    `<p>Please sign in to your customer account to continue the conversation.</p>`;

                await connection.execute(
                    `INSERT INTO email_outbox
                        (event_key, event_type, order_id, recipient_email,
                         subject, text_body, html_body)
                     VALUES (?, ?, ?, ?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE event_key = event_key`,
                    [
                        `support-reply-${messageId}`,
                        "support.message_replied",
                        orderId,
                        order.customer_email,
                        subject,
                        textBody,
                        htmlBody
                    ]
                );
            }
        }

        await connection.execute(
            `INSERT INTO admin_audit_logs
                (actor_user_id, action, entity_type, entity_id,
                 ip_address, user_agent, metadata)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                adminId,
                isInternal ? "admin.support.internal_note" : "admin.support.reply",
                "order_message",
                messageId,
                req.ip || null,
                String(req.get("user-agent") || "").slice(0, 500) || null,
                JSON.stringify({
                    orderId,
                    orderReference: order.order_number,
                    isInternal
                })
            ]
        );

        await connection.commit();
        transactionStarted = false;

        return res.status(201).json({
            success: true,
            message: {
                id: messageId,
                orderId,
                body: parsed.data.body,
                isInternal,
                senderName: req.session.user.fullName || "Admin",
                attachments
            }
        });
    } catch (error) {
        await removeStoredMessageFiles(storedPaths);

        if (connection && transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error("Support message rollback failed:", rollbackError.message);
            }
        }

        return next(error);
    } finally {
        if (connection) connection.release();
    }
}


async function downloadMessageFile(req, res, next) {
    const fileId = Number(req.params.id);
    const adminId = Number(req.session?.user?.id);

    if (!Number.isSafeInteger(adminId) || adminId <= 0) {
        return errorResponse(res, 403, "A valid admin session is required.");
    }

    if (!Number.isSafeInteger(fileId) || fileId <= 0) {
        return errorResponse(res, 404, "Attachment not found.");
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
               AND m.deleted_at IS NULL
             LIMIT 1`,
            [fileId]
        );

        if (!rows.length) {
            return errorResponse(res, 404, "Attachment not found.");
        }

        let absolutePath;

        try {
            absolutePath = resolveMessageFilePath(rows[0].storage_key);
        } catch {
            return errorResponse(res, 404, "Attachment not found.");
        }

        try {
            const fileStat = await require("fs").promises.stat(absolutePath);

            if (!fileStat.isFile()) {
                return errorResponse(res, 404, "Attachment not found.");
            }
        } catch {
            return errorResponse(res, 404, "Attachment not found.");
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
        return next(error);
    }
}
module.exports = {
    listConversations,
    conversationMessages,
    sendMessage,
    downloadMessageFile
};

