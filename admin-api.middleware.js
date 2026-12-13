"use strict";

const db = require("../config/database");

function destroyAdminSession(req, res) {
    return req.session.destroy((error) => {
        if (error) {
            console.error("Admin session destruction failed:", error.message);
        }

        res.clearCookie("dgh.sid", {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
            path: "/"
        });

        return res.status(401).json({
            success: false,
            message: "Your administrator session is no longer valid. Please sign in again."
        });
    });
}

async function requireAdminApi(req, res, next) {
    const sessionUser = req.session?.user;

    if (!sessionUser?.id || sessionUser.role !== "admin") {
        return res.status(401).json({
            success: false,
            message: "Administrator sign-in is required."
        });
    }

    try {
        const [rows] = await db.execute(
            `SELECT id, full_name, email, role, status, email_verified_at
             FROM users
             WHERE id = ?
             LIMIT 1`,
            [sessionUser.id]
        );

        const user = rows[0];

        if (
            !user ||
            user.role !== "admin" ||
            user.status !== "active" ||
            !user.email_verified_at
        ) {
            return destroyAdminSession(req, res);
        }

        req.session.user = {
            id: user.id,
            fullName: user.full_name,
            email: user.email,
            role: "admin"
        };

        return next();
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    requireAdminApi
};
