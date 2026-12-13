"use strict";
const db = require("../config/database");

async function requireCustomerApi(req, res, next) {
  const sessionUser = req.session?.user;
  if (!sessionUser?.id || sessionUser.role !== "customer") {
    return res.status(401).json({ success:false, message:"Please sign in to continue." });
  }
  try {
    const [rows] = await db.execute(
      "SELECT id, full_name, email, role, status, email_verified_at FROM users WHERE id=? LIMIT 1",
      [sessionUser.id]
    );
    const user = rows[0];
    if (!user || user.role !== "customer" || user.status !== "active" || !user.email_verified_at) {
      return req.session.destroy(() => {
        res.clearCookie("dgh.sid", { httpOnly:true, sameSite:"lax", secure:process.env.NODE_ENV==="production", path:"/" });
        res.status(401).json({ success:false, message:"Your session is no longer valid. Please sign in again." });
      });
    }
    req.session.user = { id:user.id, fullName:user.full_name, email:user.email, role:user.role };
    next();
  } catch (error) { next(error); }
}

module.exports = { requireCustomerApi };
