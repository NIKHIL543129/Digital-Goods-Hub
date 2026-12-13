const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);

const db = require('./database');

const sessionSecret = process.env.SESSION_SECRET;

if (!sessionSecret || sessionSecret.length < 64) {
    throw new Error('SESSION_SECRET is missing or too short. Check your .env file.');
}

const sessionStore = new MySQLStore(
    {
        clearExpired: true,
        checkExpirationInterval: 15 * 60 * 1000,
        expiration: 24 * 60 * 60 * 1000,
        createDatabaseTable: false,

        schema: {
            tableName: 'sessions',
            columnNames: {
                session_id: 'session_id',
                expires: 'expires',
                data: 'data'
            }
        }
    },
    db
);

const sessionMiddleware = session({
    name: 'dgh.sid',
    secret: sessionSecret,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: false,
    cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 24 * 60 * 60 * 1000,
        path: '/'
    }
});

module.exports = {
    sessionMiddleware,
    sessionStore
};
