// Load Supabase config first so backend/.env is read before process.env.PORT is evaluated.
const { isSupabaseConfigured, getMissingEnvVars } = require('./config/supabase');
const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/authRoutes');
const studentRoutes = require('./routes/studentRoutes');
const chatRoutes = require('./routes/chatRoutes');
const ragRoutes = require('./routes/ragRoutes');
const academicsRoutes = require('./routes/academicsRoutes');
const opsRoutes = require('./routes/opsRoutes');
const { isGroqConfigured } = require('./ai/groqClient');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1';

// Explicit CORS allowlist limits browser access to known local frontend origins.
// Requests without an Origin header (Postman, curl, Vite dev proxy) are allowed.
const ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

// Middleware executes in registration order before matching route handlers run.
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || ALLOWED_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      // Return false instead of an Error so unlisted origins are rejected cleanly without a 500.
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    // Allow Authorization so browsers can send the Bearer JWT on CORS requests.
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

// Parses JSON request bodies into req.body and caps payload size to protect memory.
app.use(express.json({ limit: '100kb' }));

// Safe request logger: logs method, captured path, and status code only (never req.body or headers).
app.use((req, res, next) => {
  const requestPath = req.path;
  res.on('finish', () => {
    console.log(`${req.method} ${requestPath} -> ${res.statusCode}`);
  });
  next();
});

// Health check route (200 OK plain text)
app.get('/', (req, res) => {
  res.status(200).type('text').send('Student Backend is Running!');
});

// Mount auth routes (GET /auth/me), modular student REST routes, SIS APIs, and AI/RAG routes
app.use('/auth', authRoutes);
app.use('/students', studentRoutes);
app.use('/api/students', studentRoutes);
app.use('/chat', chatRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/rag', ragRoutes);
app.use('/api', academicsRoutes);
app.use('/api', opsRoutes);

// 404 handler runs when no route matched; error handler catches forwarded/thrown errors.
app.use(notFoundHandler);
app.use(errorHandler);

const server = app.listen(PORT, HOST, () => {
  console.log(`Student Backend is running at http://localhost:${PORT} (${HOST})`);

  if (!isSupabaseConfigured()) {
    console.warn(
      `Warning: Supabase is not configured. Missing/invalid env vars in backend/.env: ${getMissingEnvVars().join(', ')}`
    );
  }

  if (!isGroqConfigured()) {
    console.warn(
      'Warning: Groq AI assistant is not configured. Missing env var in backend/.env: GROQ_API_KEY'
    );
  }
});

// Fail explicitly if the port is already in use rather than silently switching ports.
server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the conflicting process or set PORT.`);
  } else {
    console.error(`Failed to start server: ${error.message}`);
  }
  process.exit(1);
});
