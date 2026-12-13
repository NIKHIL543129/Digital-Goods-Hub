Digital Goods Hub - GET /api/auth/me patch

Files in this patch:
- src/controllers/login.controller.js
- src/routes/auth.routes.js

What it adds:
- GET /api/auth/me
- Returns HTTP 401 when there is no valid login session.
- Verifies the session user against the database and requires an active account.
- Requires customer email verification.
- Refreshes the session user fields from the database.
- Returns only id, fullName, email and role.
- Uses Cache-Control: no-store.
- Invalid sessions are destroyed and the dgh.sid cookie is cleared.

Apply:
1. Stop the running Node server with Ctrl+C.
2. Back up the two existing files.
3. Extract this ZIP into the project root and allow replacement of those two files.
4. Run: node --check .\src\controllers\login.controller.js
5. Run: node --check .\src\routes\auth.routes.js
6. Start: node .\server.js

Then test GET http://127.0.0.1:3000/api/auth/me:
- Without login: HTTP 401 and authenticated:false
- After customer login: HTTP 200 and authenticated:true with user details

This patch does not create admin login, password reset, or customer/admin business APIs.
No .env, node_modules, database files, or customer data are included.
