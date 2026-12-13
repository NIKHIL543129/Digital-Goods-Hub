"use strict";

const fs = require("fs");
const path = require("path");
const db = require("../config/database");

function toIsoString(value) {
    if (!value) return null;

    const date = value instanceof Date ? value : new Date(value);

    if (Number.isNaN(date.getTime())) return null;

    return date.toISOString();
}

function formatActivityDescription(row) {
    const actor = row.actor_name || "Administrator";

    const descriptions = {
        "admin.login": `${actor} signed in to the admin portal`,
        "admin.logout": `${actor} signed out of the admin portal`,
        "admin.order.updated": `${actor} updated an order`,
        "admin.customer.updated": `${actor} updated a customer`,
        "admin.service.created": `${actor} created a service`,
        "admin.service.updated": `${actor} updated a service`,
        "admin.package.created": `${actor} created a service package`,
        "admin.package.updated": `${actor} updated a service package`
    };

    if (descriptions[row.action]) {
        return descriptions[row.action];
    }

    const action = String(row.action || "performed an action")
        .replace(/[._-]+/g, " ");

    const entity = String(row.entity_type || "record")
        .replace(/[._-]+/g, " ");

    return `${actor} ${action} on ${entity}`;
}

async function summary(req, res, next) {
    try {
        const [rows] = await db.execute(
            `SELECT
                (SELECT COUNT(*) FROM orders) AS totalOrders,
                (SELECT COUNT(*) FROM users WHERE role = 'customer') AS totalCustomers,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payments
                    WHERE status = 'captured'
                    AND currency = 'INR'
                ) AS verifiedRevenue,
                (
                    SELECT COUNT(*)
                    FROM orders
                    WHERE status IN ('pending_payment', 'pending_review')
                ) AS pendingOrders`
        );

        const data = rows[0] || {};

        return res.status(200).json({
            success: true,
            totalOrders: Number(data.totalOrders || 0),
            totalCustomers: Number(data.totalCustomers || 0),
            verifiedRevenue: Number(data.verifiedRevenue || 0),
            currency: "INR",
            pendingOrders: Number(data.pendingOrders || 0),
            updatedAt: new Date().toISOString()
        });
    } catch (error) {
        return next(error);
    }
}

async function recentActivity(req, res, next) {
    try {
        const [rows] = await db.execute(
            `SELECT
                logs.id,
                logs.action,
                logs.entity_type,
                logs.entity_id,
                logs.created_at,
                users.full_name AS actor_name
             FROM admin_audit_logs AS logs
             LEFT JOIN users ON users.id = logs.actor_user_id
             ORDER BY logs.created_at DESC, logs.id DESC
             LIMIT 8`
        );

        const activities = rows.map((row) => ({
            id: String(row.id),
            description: formatActivityDescription(row),
            createdAt: toIsoString(row.created_at)
        }));

        return res.status(200).json({
            success: true,
            activities
        });
    } catch (error) {
        return next(error);
    }
}

async function systemStatus(req, res, next) {
    try {
        await db.query("SELECT 1");

        const razorpayConfigured = Boolean(
            process.env.RAZORPAY_KEY_ID &&
            process.env.RAZORPAY_KEY_SECRET &&
            process.env.RAZORPAY_WEBHOOK_SECRET
        );

        const emailConfigured = Boolean(
            process.env.SMTP_HOST &&
            process.env.SMTP_PORT &&
            process.env.SMTP_USER &&
            process.env.SMTP_PASS &&
            process.env.SMTP_FROM
        );

        const storageRoot = path.resolve(__dirname, "../../storage");

        let storageStatus = "unavailable";

        try {
            const storageStats = fs.statSync(storageRoot);

            if (storageStats.isDirectory()) {
                fs.accessSync(storageRoot, fs.constants.R_OK | fs.constants.W_OK);
                storageStatus = "configured";
            }
        } catch {
            storageStatus = "unavailable";
        }

        return res.status(200).json({
            success: true,
            database: "connected",
            razorpay: razorpayConfigured ? "configured" : "not_configured",
            email: emailConfigured ? "configured" : "not_configured",
            storage: storageStatus
        });
    } catch (error) {
        return next(error);
    }
}

async function recentOrders(req, res, next) {
    try {
        const requestedLimit = Number.parseInt(req.query.limit, 10);
        const limit = Number.isInteger(requestedLimit)
            ? Math.min(Math.max(requestedLimit, 1), 20)
            : 6;

        const [rows] = await db.execute(
            `SELECT
                orders.order_number,
                users.full_name AS customer_name,
                orders.service_name_snapshot,
                orders.total_amount,
                orders.currency,
                orders.status,
                orders.created_at
             FROM orders
             INNER JOIN users ON users.id = orders.user_id
             ORDER BY orders.created_at DESC, orders.id DESC
             LIMIT ?`,
            [limit]
        );

        const orders = rows.map((row) => ({
            id: String(row.order_number),
            customerName: row.customer_name,
            serviceName: row.service_name_snapshot,
            amount: Number(row.total_amount || 0),
            currency: row.currency,
            status: row.status,
            createdAt: toIsoString(row.created_at)
        }));

        return res.status(200).json({
            success: true,
            orders
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    summary,
    recentActivity,
    systemStatus,
    recentOrders
};
