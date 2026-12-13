# Digital Goods Hub

Digital Goods Hub is a digital-services marketplace built with a Node.js and Express backend, MySQL database, and public, customer, and administrator interfaces.

## Project structure

- `public/`: public website pages and assets
- `public/customer/`: customer account pages
- `public/admin/`: administrator pages
- `src/`: backend controllers, routes, middleware, configuration, and services
- `database/migrations/`: ordered MySQL schema migrations
- `scripts/`: background workers and utility scripts
- `storage/`: private file storage
- `tests/`: test resources

## Requirements

- Node.js and npm
- MySQL 8.0 or later
- A database and database user with the permissions needed by the application and its migrations

The SQL migrations use the MySQL 8 `utf8mb4_0900_ai_ci` collation.

## Initial setup

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env`.
3. Enter your own database, session, SMTP, and UPI configuration in `.env`.
4. Create the application database and database user.
5. Back up the database before applying migrations.
6. Review the SQL files in `database/migrations/` and apply unapplied migrations in numerical order. Do not blindly rerun migrations that contain unguarded table or column changes.
7. Start the application with `npm run dev` during development.

The project does not currently provide an automated migration command. Database migrations must be reviewed and applied deliberately.

## Email worker

The email outbox worker runs separately from the web server:

`npm run worker:email`

Configure valid SMTP credentials before starting it. Email delivery has not been confirmed until tested with an approved test recipient.

## Configuration and security

- Keep `.env` private. Never commit real credentials.
- Generate a strong `SESSION_SECRET` with at least 64 characters.
- Keep SMTP credentials and payment-related secrets on the server.
- UPI payment references are submitted for manual administrator verification. This is not an automatic bank or payment-provider confirmation.
- Razorpay checkout and webhook integration are not implemented.
- Keep customer uploads and other private files outside the public web directory.
- Administrator and customer pages require server-side authentication and authorization.

## Current implementation status

The application includes public website pages, customer and administrator areas, order management, quotations, file handling, payment records, manual UPI review, support messaging, notification preferences, maintenance mode, and an email outbox worker.

Implementation review and static source checks have been performed. Full end-to-end testing, production deployment verification, and database migration execution remain separate steps. Do not treat the project as production-verified until those steps have been completed.