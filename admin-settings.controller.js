"use strict";

const db = require("../config/database");

function createError(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function parseSettings(value) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
        return value;
    }

    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                return parsed;
            }
        } catch (_) {
            // Invalid stored JSON is handled as an empty settings object.
        }
    }

    return {};
}

function validateText(value, field, maximum, required = false) {
    if (typeof value !== "string") {
        throw createError(`${field} must be text.`);
    }

    const text = value.trim();

    if (required && !text) {
        throw createError(`${field} is required.`);
    }

    if (text.length > maximum) {
        throw createError(`${field} cannot exceed ${maximum} characters.`);
    }

    return text;
}

function validateEmail(value, field) {
    const email = validateText(value, field, 254);

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw createError(`${field} must be a valid email address.`);
    }

    return email;
}

function validateUrl(value, field) {
    const url = validateText(value, field, 500);

    if (!url) return "";

    let parsed;

    try {
        parsed = new URL(url);
    } catch (_) {
        throw createError(`${field} must be a valid URL.`);
    }

    if (!["http:", "https:"].includes(parsed.protocol)) {
        throw createError(`${field} must use HTTP or HTTPS.`);
    }

    return url;
}

function validateSection(section, body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw createError("A valid settings object is required.");
    }

    const result = {};

    const allowed = {
        business: [
            "businessName", "legalName", "email", "phone",
            "websiteUrl", "country", "address", "gstin",
            "defaultCurrency"
        ],
        website: [
            "title", "tagline", "metaDescription", "supportEmail",
            "whatsapp", "instagramUrl", "facebookUrl"
        ],
        notifications: [
            "orders", "payments", "customers", "quotations", "security"
        ],
        system: [
            "maintenanceEnabled", "maintenanceMessage"
        ]
    };

    if (!allowed[section]) {
        throw createError(
            "This settings section is not supported by the current backend.",
            501
        );
    }

    for (const key of Object.keys(body)) {
        if (!allowed[section].includes(key)) {
            throw createError(`Unsupported setting: ${key}.`);
        }
    }

    if (section === "business") {
        if ("businessName" in body) result.businessName = validateText(body.businessName, "Business name", 150);
        if ("legalName" in body) result.legalName = validateText(body.legalName, "Legal name", 150);
        if ("email" in body) result.email = validateEmail(body.email, "Business email");
        if ("phone" in body) result.phone = validateText(body.phone, "Business phone", 30);
        if ("websiteUrl" in body) result.websiteUrl = validateUrl(body.websiteUrl, "Website URL");
        if ("country" in body) result.country = validateText(body.country, "Country", 100);
        if ("address" in body) result.address = validateText(body.address, "Business address", 1000);

        if ("gstin" in body) {
            const gstin = validateText(body.gstin, "GSTIN", 15).toUpperCase();

            if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
                throw createError("Please enter a valid GSTIN.");
            }

            result.gstin = gstin;
        }

        if ("defaultCurrency" in body) {
            if (body.defaultCurrency !== "INR") {
                throw createError("The currently supported business currency is INR.");
            }

            result.defaultCurrency = "INR";
        }
    }

    if (section === "website") {
        if ("title" in body) result.title = validateText(body.title, "Website title", 150, true);
        if ("tagline" in body) result.tagline = validateText(body.tagline, "Website tagline", 250);
        if ("metaDescription" in body) result.metaDescription = validateText(body.metaDescription, "Meta description", 320);
        if ("supportEmail" in body) result.supportEmail = validateEmail(body.supportEmail, "Support email");
        if ("whatsapp" in body) result.whatsapp = validateText(body.whatsapp, "WhatsApp contact", 40);
        if ("instagramUrl" in body) result.instagramUrl = validateUrl(body.instagramUrl, "Instagram URL");
        if ("facebookUrl" in body) result.facebookUrl = validateUrl(body.facebookUrl, "Facebook URL");
    }

    if (section === "notifications") {
        for (const key of allowed.notifications) {
            if (key in body) {
                if (typeof body[key] !== "boolean") {
                    throw createError(`${key} must be true or false.`);
                }

                result[key] = body[key];
            }
        }
    }

    if (section === "system") {
        if ("maintenanceEnabled" in body) {
            if (typeof body.maintenanceEnabled !== "boolean") {
                throw createError("Maintenance mode must be true or false.");
            }

            result.maintenanceEnabled = body.maintenanceEnabled;
        }

        if ("maintenanceMessage" in body) {
            result.maintenanceMessage = validateText(
                body.maintenanceMessage,
                "Maintenance message",
                1000,
                true
            );
        }
    }

    if (Object.keys(result).length === 0) {
        throw createError("No supported settings were supplied.");
    }

    return result;
}

function getMailStatus() {
    const required = [
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_USER",
        "SMTP_PASS",
        "SMTP_FROM"
    ];

    const configured = required.every(key => Boolean(process.env[key]));
    const sender = String(process.env.SMTP_FROM || "");
    const emailMatch = sender.match(/<([^<>]+)>/);

    return {
        configured,
        senderName: "Digital Goods Hub",
        senderEmail: emailMatch ? emailMatch[1].trim() : sender.trim(),
        replyTo: "",
        credentialsManagedBy: "environment"
    };
}

function getPaymentStatus() {
    return {
        keyId: process.env.RAZORPAY_KEY_ID || "",
        currency: "INR",
        enabled: false,
        configured: false,
        gatewayAvailable: false,
        secretConfigured: Boolean(process.env.RAZORPAY_KEY_SECRET),
        webhookConfigured: Boolean(process.env.RAZORPAY_WEBHOOK_SECRET),
        manualPaymentsEnabled: Boolean(
            process.env.UPI_VPA && process.env.UPI_PAYEE_NAME
        ),
        gatewayMessage: "Razorpay checkout and webhook integration are not implemented."
    };
}

async function writeAudit(connection, req, action, metadata) {
    await connection.execute(
        `INSERT INTO admin_audit_logs
            (actor_user_id, action, entity_type, entity_id,
             ip_address, user_agent, metadata)
         VALUES (?, ?, 'application_settings', '1', ?, ?, ?)`,
        [
            req.session.user.id,
            action,
            req.ip || null,
            String(req.get("user-agent") || "").slice(0, 500) || null,
            JSON.stringify(metadata)
        ]
    );
}

function handleDatabaseError(error, next, res) {
    if (
        error.code === "ER_NO_SUCH_TABLE" ||
        error.code === "ER_BAD_FIELD_ERROR"
    ) {
        return res.status(503).json({
            success: false,
            message: "Application settings database migration 013 has not been applied."
        });
    }

    return next(error);
}

async function getSettings(req, res, next) {
    try {
        const [rows] = await db.execute(
            `SELECT settings_json, updated_by, updated_at
             FROM admin_application_settings
             WHERE id = 1
             LIMIT 1`
        );

        const settings = parseSettings(rows[0]?.settings_json);

        const [versionRows] = await db.execute(
            `SELECT version
             FROM schema_migrations
             WHERE version = '013_admin_application_settings'
             LIMIT 1`
        );

        if (!rows[0]) {
            return res.status(503).json({
                success: false,
                message: "Application settings have not been initialized."
            });
        }

        return res.json({
            success: true,
            settings: {
                ...settings,
                payments: getPaymentStatus(),
                mail: getMailStatus(),
                system: {
                    ...(settings.system || {}),
                    applicationName: "Digital Goods Hub",
                    version: process.env.npm_package_version || "Not specified",
                    environment: process.env.NODE_ENV || "development",
                    databaseStatus: versionRows.length > 0 ? "Configured" : "Migration 013 not recorded",
                    serverTime: new Date().toISOString(),
                    updatedAt: rows[0].updated_at,
                    twoFactorEnabled: false
                }
            },
            migrationApplied: versionRows.length > 0
        });
    } catch (error) {
        return handleDatabaseError(error, next, res);
    }
}

async function updateSection(req, res, next) {
    const section = String(req.params.section || "").toLowerCase();

    let updates;

    try {
        updates = validateSection(section, req.body);
    } catch (error) {
        return res.status(error.status || 400).json({
            success: false,
            message: error.message
        });
    }

    const connection = await db.getConnection();

    try {
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT settings_json
             FROM admin_application_settings
             WHERE id = 1
             LIMIT 1
             FOR UPDATE`
        );

        if (!rows[0]) {
            throw createError(
                "Application settings are not initialized. Apply migration 013 first.",
                503
            );
        }

        const settings = parseSettings(rows[0].settings_json);
        const currentSection = settings[section] &&
            typeof settings[section] === "object"
            ? settings[section]
            : {};

        settings[section] = {
            ...currentSection,
            ...updates
        };

        await connection.execute(
            `UPDATE admin_application_settings
             SET settings_json = ?, updated_by = ?
             WHERE id = 1`,
            [
                JSON.stringify(settings),
                req.session.user.id
            ]
        );

        await writeAudit(
            connection,
            req,
            `admin.settings.${section}_updated`,
            { section, changedFields: Object.keys(updates) }
        );

        await connection.commit();

        if (section === "system") {
            invalidateMaintenanceCache();
        }

        return res.json({
            success: true,
            message: "Settings saved successfully.",
            section
        });
    } catch (error) {
        await connection.rollback();

        if (error.status) {
            return res.status(error.status).json({
                success: false,
                message: error.message
            });
        }

        return handleDatabaseError(error, next, res);
    } finally {
        connection.release();
    }
}

async function loginHistory(req, res, next) {
    try {
        const requestedPage = Number.parseInt(req.query.page, 10);
        const requestedLimit = Number.parseInt(req.query.limit, 10);

        const page = Number.isInteger(requestedPage) && requestedPage > 0
            ? Math.min(requestedPage, 1000000)
            : 1;

        const limit = Number.isInteger(requestedLimit) && requestedLimit > 0
            ? Math.min(requestedLimit, 100)
            : 20;

        const offset = (page - 1) * limit;

        const [countRows] = await db.execute(
            `SELECT COUNT(*) AS total
             FROM admin_audit_logs
             WHERE action = 'admin.login'`
        );

        const total = Number(countRows[0]?.total || 0);
        const totalPages = Math.ceil(total / limit);

        const [rows] = await db.execute(
            `SELECT
                logs.id,
                logs.ip_address,
                logs.user_agent,
                logs.created_at,
                users.full_name AS admin_name,
                users.email AS admin_email
             FROM admin_audit_logs AS logs
             LEFT JOIN users ON users.id = logs.actor_user_id
             WHERE logs.action = 'admin.login'
             ORDER BY logs.created_at DESC, logs.id DESC
             LIMIT ? OFFSET ?`,
            [limit, offset]
        );

        return res.status(200).json({
            success: true,
            items: rows.map(row => ({
                id: String(row.id),
                adminName: row.admin_name || "Administrator account unavailable",
                adminEmail: row.admin_email || "",
                ipAddress: row.ip_address || "",
                userAgent: row.user_agent || "",
                createdAt: row.created_at
            })),
            pagination: {
                page,
                limit,
                total,
                totalPages
            }
        });
    } catch (error) {
        return next(error);
    }
}
async function reviewSessions(req, res, next) {
    try {
        const [rows] = await db.execute(
            `SELECT COUNT(*) AS active_sessions
             FROM sessions
             WHERE expires > UNIX_TIMESTAMP()
               AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.user.id')) = ?
               AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.user.role')) = 'admin'`,
            [String(req.session.user.id)]
        );

        return res.json({
            success: true,
            activeSessions: Number(rows[0]?.active_sessions || 0),
            currentSessionIncluded: true
        });
    } catch (error) {
        return next(error);
    }
}

async function revokeOtherSessions(req, res, next) {
    const connection = await db.getConnection();

    try {
        await connection.beginTransaction();

        const [result] = await connection.execute(
            `DELETE FROM sessions
             WHERE session_id <> ?
               AND expires > UNIX_TIMESTAMP()
               AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.user.id')) = ?
               AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.user.role')) = 'admin'`,
            [
                req.sessionID,
                String(req.session.user.id)
            ]
        );

        await writeAudit(
            connection,
            req,
            "admin.sessions.other_sessions_revoked",
            { revokedCount: Number(result.affectedRows || 0) }
        );

        await connection.commit();

        return res.json({
            success: true,
            revokedCount: Number(result.affectedRows || 0),
            message: "Other administrator sessions have been revoked."
        });
    } catch (error) {
        await connection.rollback();
        return next(error);
    } finally {
        connection.release();
    }
}

module.exports = {
    getSettings,
    updateSection,
    loginHistory,
    reviewSessions,
    revokeOtherSessions
};