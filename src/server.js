require('dotenv').config();


const jwt = require('jsonwebtoken');
const express = require('express');
const path = require('path');
const database = require('./config/db');
const { startScheduler } = require('./scheduler');
const multer = require('multer');
const http = require('http');
const socketIO = require('socket.io');
const cors = require('cors');
const securityHeaders = require('./middleware/securityHeaders');
const {
  buildCorsOptions,
  buildSocketCorsOptions,
  buildSocketAllowRequest,
} = require('./config/corsOptions');

const swaggerUi = require('swagger-ui-express');
const { setEmit } = require('../socket');
const { setMessageEmit } = require('../messageSocket');

const app = express();

// Security headers (clickjacking protection etc.) on every response
app.disable('x-powered-by');
app.use(securityHeaders);

// CORS: allowed websites come from CORS_ALLOWED_ORIGINS (see config/corsOptions.js)
const corsOptions = buildCorsOptions();
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Create uploads directory locally only (Vercel filesystem is read-only)
// if (!process.env.VERCEL) {
//   const fs = require('fs');
//   if (!fs.existsSync('uploads')) {
//     fs.mkdirSync('uploads');
//   }
// }

const storage = process.env.VERCEL
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (req, file, cb) => {
        cb(null, 'uploads/');
      },
      filename: (req, file, cb) => {
        const uniqueName = `${Date.now()}-${file.originalname}`;
        cb(null, uniqueName);
      }
    });

exports.upload = multer({ storage });

// Daily operational reports contain private task data. Preserve their URL,
// but do not let the public static handler serve any report file.
app.get('/uploads/daily-reports/:fileName',
  require('./middleware/verifyToken'),
  require('./middleware/verifyRole')(['admin']),
  require('./controllers/dailyOperationalReportController').downloadPdf);
app.use('/uploads', (req, res, next) => {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(req.path).replace(/\\/g, '/');
  } catch (error) {
    return res.sendStatus(400);
  }
  const segments = decodedPath.split('/').map(part => part.replace(/[ .]+$/g, '').toLowerCase());
  if (segments.includes('daily-reports')) return res.sendStatus(404);
  return next();
});
app.use('/uploads', express.static('uploads'));
app.use('/swagger-assets', express.static(path.join(__dirname, 'public')));

const blockScriptRequests = (req, res, next) => {
  const userAgent = req.headers['user-agent'] || '';
  const normalizedUserAgent = userAgent.toLowerCase();

  console.log(`Incoming Request - User-Agent: ${normalizedUserAgent}`);
  console.log('Request Headers:', req.headers);

  const disallowedUserAgents = [
    'curl',
    'wget',
    'python-requests',
    'node-fetch',
    'axios',
    'java-http-client',
    'php',
    'httpie',
  ];

  const requiredBrowserHeaders = {
    'sec-fetch-site': /same-origin|cross-site/,
    'sec-fetch-mode': /navigate|cors/,
    'sec-fetch-dest': /document|iframe/,
    'referer': /http(s)?:\/\//,
    'accept': /text\/html|application\/json|\*\/\*/,
    'cookie': /.*/,
  };

  if (!userAgent || disallowedUserAgents.some(ua => normalizedUserAgent.includes(ua))) {
    console.log('Blocked Request - Disallowed User-Agent Detected');
    return res.status(403).json({
      error: 'Forbidden: CLI or script-based requests are not allowed.'
    });
  }

  for (const [header, pattern] of Object.entries(requiredBrowserHeaders)) {
    const headerValue = req.headers[header];

    if (['sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest'].includes(header) && !headerValue) {
      continue;
    }

    if (header === 'referer' && !headerValue) {
      continue;
    }

    if (!headerValue || !pattern.test(headerValue)) {
      console.log(`Blocked Request - Missing or Invalid Header: ${header}`);
      return res.status(403).json({
        error: `Forbidden: Missing or invalid ${header} header.`
      });
    }
  }

  if (!req.headers['cookie']) {
    console.log('Blocked Request - Missing Cookie Header');
    return res.status(403).json({
      error: 'Forbidden: Missing browser-specific cookie header.'
    });
  }

  next();
};

// app.use(blockScriptRequests);
app.set('trust proxy', 1);

const rateLimit = require('express-rate-limit');

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,

  skip: (req) => req.originalUrl.startsWith('/api/v1/messages'),

  message: {
    error: 'Too many requests from this IP, please try again after 15 minutes.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

app.use(limiter);

const { buildSwaggerSpec } = require('./config/swagger');
const swaggerSpec = buildSwaggerSpec();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

const userRoutes = require('./routes/user');
const caretakerRoutes = require('./routes/caretakerRoutes');
const nurseRoutes = require('./routes/nurseRoutes');
const patientRoutes = require('./routes/patientRoutes');
const healthRecordRoutes = require('./routes/healthRecordRoutes');
const wifiCSIRoutes = require('./routes/wifiCSI');
const activityRecognitionRoutes = require('./routes/activityRecognition');
const alertsRoutes = require('./routes/alerts');
const notificationRoutes = require('./routes/notifications');
const patientLogRoutes = require('./routes/patientLogRoutes');
const doctorRoutes = require('./routes/doctor');
const adminRoutes = require('./routes/admin');
const adminPatientRoutes = require('./routes/adminPatientRoutes');
const adminStaffRoutes = require('./routes/adminStaffRoutes');
const orgRoutes = require('./routes/orgRoutes');
const prescriptionRoutes = require('./routes/prescriptionRoutes');
const taskRoutes = require('./routes/taskRoutes');
const carePlanRoutes = require('./routes/carePlanRoutes');
const resourceRoutes = require('./routes/resourceRoutes');
const medicalRecordRoutes = require('./routes/medicalRecordRoutes');
const vitalRoutes = require('./routes/vitalRoutes');
const meds2Routes = require('./routes/meds2Routes');
const managementPlanRoutes = require('./routes/managementPlanRoutes');
const billingRoutes = require('./routes/billingRoutes');
const appointmentReminderRoutes = require('./routes/appointmentReminderRoutes');
const referralRoutes = require('./routes/referralRoutes');
const rosterRoutes = require('./routes/rosterRoutes');
const clinicRoutes = require('./routes/clinicRoutes');
const roomRoutes = require('./routes/roomRoutes');
const doctorLetterRoutes = require('./routes/doctorLetterRoutes');
const locationRoutes = require('./routes/location');
const correspondenceRoutes = require('./routes/correspondence');
const emailRoutes = require('./routes/emailRoutes');

const messageRoutes = require('./routes/messageRoutes');
const blobStoreRoutes = require('./routes/blobStoreRoutes'); 
const { startShiftReminderScheduler } = require('./services/shiftReminderScheduler');

app.use('/api/v1/auth', userRoutes);
app.use('/api/v1/caretaker', caretakerRoutes);
app.use('/api/v1/nurse', nurseRoutes);
app.use('/api/v1/patient', healthRecordRoutes);
app.use('/api/v1/patients', patientRoutes);
app.use('/api/v1/wifi-csi', wifiCSIRoutes);
app.use('/api/v1/activity-recognition', activityRecognitionRoutes);
app.use('/api/v1/alerts', alertsRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/patient-logs', patientLogRoutes);
app.use('/api/v1/doctors', doctorRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/prescriptions', prescriptionRoutes);
app.use('/api/v1/admin', adminStaffRoutes);
app.use('/api/v1/admin', adminPatientRoutes);
app.use('/api/v1/orgs', orgRoutes);
app.use('/api/v1/tasks', taskRoutes);
app.use('/api/v1/care-plans', carePlanRoutes);
app.use('/api/v1/resources', resourceRoutes);
app.use('/api/v1/medical-records', medicalRecordRoutes);
app.use('/api/v1/vitals', vitalRoutes);


 
app.use('/api/v1/add-medication', meds2Routes);
app.use('/api/v1/management-plans', managementPlanRoutes);
app.use('/api/v1/billing', billingRoutes);
app.use('/api/v1/appointment-reminders', appointmentReminderRoutes);
app.use('/api/v1/referral', referralRoutes);
app.use('/api/v1/rosters', rosterRoutes);
app.use('/api/v1/clinics', clinicRoutes);
app.use('/api/v1/rooms', roomRoutes);
app.use('/api/v1/doctor-letters', doctorLetterRoutes);
app.use('/api/v1/locations', locationRoutes);
app.use('/api/v1/correspondence', correspondenceRoutes);
app.use('/api/v1/email', emailRoutes);



app.use('/api/v1/messages', messageRoutes);
app.use('/api/v1/blob_store', blobStoreRoutes);

app.use(
  '/swaggerDocs',
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, {
    explorer: true,
    customCssUrl:
      'https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/4.18.1/swagger-ui.min.css',
    customJs: [
      'https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/4.18.1/swagger-ui-bundle.min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/4.18.1/swagger-ui-standalone-preset.min.js',
      '/swagger-assets/swaggerEmailForm.js'
    ]
  })
);

app.get('/redoc', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>Guardian Monitor APIs</title>
        <script src="https://cdn.jsdelivr.net/npm/redoc@latest/bundles/redoc.standalone.js"></script>
      </head>
      <body>
        <redoc spec-url="/openapi.json"></redoc>
        <script>
          Redoc.init('/openapi.json', {}, document.querySelector('redoc'));
        </script>
      </body>
    </html>
  `);
});

app.get('/openapi.json', (req, res) => {
  // Serve the live, generated spec so Redoc and any downloaded/imported copy
  // always match the running API.
  res.json(swaggerSpec);
});

app.get('/', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <meta http-equiv="X-UA-Compatible" content="ie=edge">
      <title>Guardian API Documentation</title>
      <style>
        body {
          font-family: Arial, sans-serif;
          display: flex;
          justify-content: center;
          align-items: center;
          height: 100vh;
          background-color: #f4f4f4;
        }
        .container {
          text-align: center;
        }
        h1 {
          color: #333;
        }
        .button-container {
          margin-top: 20px;
        }
        .button {
          background-color: #4CAF50;
          border: none;
          color: white;
          padding: 15px 32px;
          text-align: center;
          text-decoration: none;
          display: inline-block;
          font-size: 16px;
          margin: 10px;
          cursor: pointer;
          border-radius: 8px;
          transition: background-color 0.3s ease;
        }
        .button:hover {
          background-color: #45a049;
        }
      </style>
    </head>
    <body>
      <div class="container">
        <h1>Welcome to Guardian API. Read Our docs</h1>
        <div class="button-container">
          <a href="/swaggerDocs" class="button">Swagger UI Docs</a>
          <a href="/redoc" class="button">Redoc Docs</a>
        </div>
      </div>
    </body>
    </html>
  `);
});

const server = http.createServer(app);

const io = socketIO(server, {
  cors: buildSocketCorsOptions(),
  // Also check the Origin on WebSocket handshakes (see config/corsOptions.js)
  allowRequest: buildSocketAllowRequest()
});

const connectedUsers = Object.create(null);
const messagingUsers = Object.create(null);

io.on('connection', socket => {

  // Existing socket registration stays unchanged
  socket.on('register', userId => {
    if (!userId) return;

    connectedUsers[String(userId)] =
      socket.id;
  });

  // Messaging registration uses JWT
  socket.on('registerMessaging', token => {
    if (!token) return;

    try {
      const rawToken =
        String(token).startsWith('Bearer ')
          ? String(token).slice(7)
          : String(token);

      const verified = jwt.verify(
        rawToken,
        process.env.JWT_SECRET,
        {
          algorithms: ['HS256']
        }
      );

      if (!verified || !verified._id) {
        return;
      }

      const userId =
        String(verified._id);

      messagingUsers[userId] =
        socket.id;

      socket.messagingUserId =
        userId;

    } catch (error) {
      socket.emit(
        'messagingAuthError',
        {
          message:
            'Invalid or expired token.'
        }
      );
    }
  });


  socket.on('disconnect', () => {

    // Existing socket cleanup
    for (
      const [uid, sid]
      of Object.entries(connectedUsers)
    ) {
      if (sid === socket.id) {
        delete connectedUsers[uid];
        break;
      }
    }

    // Messaging cleanup
    if (
      socket.messagingUserId &&
      messagingUsers[
        socket.messagingUserId
      ] === socket.id
    ) {
      delete messagingUsers[
        socket.messagingUserId
      ];
    }
  });
});

function emitToUser(
  userId,
  event,
  payload
) {
  const sid =
    connectedUsers[
      String(userId)
    ];

  if (sid) {
    io.to(sid).emit(
      event,
      payload
    );
  }
}

function emitMessageToUser(
  userId,
  event,
  payload
) {
  const sid =
    messagingUsers[
      String(userId)
    ];

  if (sid) {
    io.to(sid).emit(
      event,
      payload
    );
  }
}

setEmit(emitToUser);
setMessageEmit(emitMessageToUser);

const PORT = process.env.PORT || 3000;

if (process.env.NODE_ENV !== 'test') {
  startScheduler();

  server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    startShiftReminderScheduler();
  });
}

app.emitToUser = emitToUser;
app.server = server;

module.exports = app;
