require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const path = require('path');
const { rateLimit } = require('express-rate-limit');

const db = require('./src/config/database');

const {
    sessionMiddleware,
    sessionStore
} = require('./src/config/session');

const {
    generateToken,
    csrfSynchronisedProtection
} = require('./src/config/csrf');

// API routes
const authRoutes = require('./src/routes/auth.routes');
const customerRoutes = require('./src/routes/customer.routes');
const adminRoutes = require('./src/routes/admin.routes');
const publicRoutes = require('./src/routes/public.routes');

const {
    requireCustomerPage,
    requireAdminPage
} = require('./src/middleware/auth.middleware');

const { maintenanceMode } = require('./src/middleware/maintenance-mode.middleware');

const app = express();

const PORT = Number(process.env.PORT || 3000);


// Security headers
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            imgSrc: ["'self'", "data:", "https://images.unsplash.com", "https://www.gstatic.com"]
        }
    }
}));

// Request body parsing
app.use(express.json({ limit: '1mb' }));

app.use(express.urlencoded({
    extended: false,
    limit: '1mb'
}));

// API rate limiting
const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Too many requests. Please try again later.'
    }
});

app.use('/api', apiLimiter);

// MySQL-backed session middleware
app.use(sessionMiddleware);

// Health check
app.get('/api/health', async (req, res) => {
    try {
        await db.query('SELECT 1');

        res.status(200).json({
            success: true,
            message: 'Digital Goods Hub backend is running.',
            database: 'connected',
            session: 'configured',
            csrf: 'configured',
            environment: process.env.NODE_ENV
        });

    } catch (error) {
        console.error('Database health check failed:', error.message);

        res.status(503).json({
            success: false,
            message: 'Database connection unavailable.',
            database: 'disconnected'
        });
    }
});

// Generate and persist CSRF token for frontend.
app.get('/api/auth/csrf', (req, res, next) => {
    const csrfToken = generateToken(req);

    req.session.save((error) => {
        if (error) return next(error);

        res.status(200).json({
            success: true,
            csrfToken
        });
    });
});

// Protect API mutations
app.use('/api', csrfSynchronisedProtection);

// Enforce administrator-configured maintenance mode.
app.use(maintenanceMode);

// Public read-only APIs
app.use('/api/public', publicRoutes);

// Authentication routes
app.use('/api/auth', authRoutes);

// Customer API routes
app.use('/api/customer', customerRoutes);

// Administrator API routes
app.use('/api/admin', adminRoutes);


// Prevent search engines from indexing private account areas.
app.use(['/customer', '/admin'], (req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
});

// Protect private dashboard pages before static file serving
app.use('/customer', requireCustomerPage);
app.use('/admin', requireAdminPage);

// Serve uploaded service images from local storage.
app.use(
    '/uploads/services',
    express.static(
        path.join(__dirname, 'storage', 'uploads', 'services'),
        {
            fallthrough: false,
            index: false,
            dotfiles: 'deny',
            immutable: true,
            maxAge: '7d'
        }
    )
);

// Serve public website
app.use(express.static(path.join(__dirname, 'public')));

// API 404 handler
app.use('/api', (req, res) => {
    res.status(404).json({
        success: false,
        message: 'API endpoint not found.'
    });
});

// General error handler
app.use((error, req, res, next) => {
    if (error.code === 'EBADCSRFTOKEN') {
        return res.status(403).json({
            success: false,
            message: 'Invalid or missing CSRF token.'
        });
    }

    console.error('Server error:', error.message);

    if (res.headersSent) {
        return next(error);
    }

    res.status(500).json({
        success: false,
        message: 'An internal server error occurred.'
    });
});

// Start server
async function startServer() {
    try {
        await sessionStore.onReady();

        await db.query('SELECT 1');

        app.listen(PORT, '127.0.0.1', () => {
            console.log('----------------------------------------');
            console.log('Digital Goods Hub backend started');
            console.log(`Environment: ${process.env.NODE_ENV}`);
            console.log(`Server: http://localhost:${PORT}`);
            console.log(`Health: http://localhost:${PORT}/api/health`);
            console.log('Database: MySQL connected');
            console.log('Session store: MySQL connected');
            console.log('CSRF protection: enabled for API mutations');
            console.log('Authentication routes: registered');
            console.log('Customer API routes: registered');
            console.log('Administrator API routes: registered');
            console.log('----------------------------------------');
        });

    } catch (error) {
        console.error('Server startup failed:', error.message);
        process.exit(1);
    }
}

startServer();


