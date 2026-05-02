const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const axios = require('axios');
const fs = require('fs').promises;
const { Expo } = require('expo-server-sdk');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || '/data/tennis-data.json';
const expo = new Expo();

app.use(cors());
app.use(express.json());

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
  next();
});

// In-memory storage for court availability and logs
let courtData = {
  isAvailable: false,
  lastChecked: null,
  nextFridayCheck: null,
  courtDetails: null
};

let logs = [];
let subscribers = [];

// Initialize data file
async function initializeData() {
  try {
    const data = await fs.readFile(DB_PATH, 'utf8');
    const parsed = JSON.parse(data);
    courtData = parsed.courtData || courtData;
    logs = parsed.logs || [];
    subscribers = parsed.subscribers || [];
    console.log('Data loaded from file');
  } catch (error) {
    console.log('No existing data file, starting fresh');
    await saveData();
  }
}

// Save data to file
async function saveData() {
  try {
    await fs.writeFile(DB_PATH, JSON.stringify({ courtData, logs, subscribers }, null, 2));
  } catch (error) {
    console.error('Error saving data:', error);
  }
}

// Add log entry
function addLog(type, message) {
  const logEntry = {
    id: Date.now(),
    timestamp: new Date().toISOString(),
    type,
    message
  };
  logs.unshift(logEntry);
  // Keep only last 100 logs
  if (logs.length > 100) {
    logs = logs.slice(0, 100);
  }
  saveData();
  console.log(`[${type.toUpperCase()}] ${message}`);
}

// Mock function to check SF Recreation tennis courts
async function checkTennisCourts() {
  try {
    addLog('info', 'Checking Joe DiMaggio tennis courts availability...');
    
    // Simulate API call to SF Recreation system
    // In production, this would call the actual SF Parks & Rec API
    const mockAvailability = Math.random() > 0.7; // 30% chance of availability
    
    const now = new Date();
    const day = now.getDay();
    const hour = now.getHours();
    
    // Check if it's Friday (5) and after 5 PM (17)
    const isFridayEvening = day === 5 && hour >= 17;
    
    if (isFridayEvening) {
      courtData.isAvailable = mockAvailability;
      courtData.lastChecked = now.toISOString();
      
      if (mockAvailability) {
        courtData.courtDetails = {
          courtNumber: Math.floor(Math.random() * 4) + 1,
          availableTime: '6:00 PM - 8:00 PM',
          surface: 'Hard Court'
        };
        
        addLog('success', `Court ${courtData.courtDetails.courtNumber} available at Joe DiMaggio! Time: ${courtData.courtDetails.availableTime}`);
        await sendNotifications();
      } else {
        addLog('info', 'No courts available at Joe DiMaggio currently');
      }
    } else {
      addLog('info', `Not Friday evening yet. Current time: ${now.toLocaleString()}`);
    }
    
    // Calculate next Friday 5 PM
    const nextFriday = new Date();
    const daysUntilFriday = (5 - now.getDay() + 7) % 7 || 7;
    nextFriday.setDate(now.getDate() + daysUntilFriday);
    nextFriday.setHours(17, 0, 0, 0);
    courtData.nextFridayCheck = nextFriday.toISOString();
    
    await saveData();
  } catch (error) {
    addLog('error', `Error checking courts: ${error.message}`);
  }
}

// Send push notifications
async function sendNotifications() {
  if (subscribers.length === 0) {
    addLog('info', 'No subscribers to notify');
    return;
  }
  
  const messages = [];
  
  for (const subscriber of subscribers) {
    if (!Expo.isExpoPushToken(subscriber.pushToken)) {
      addLog('error', `Invalid push token: ${subscriber.pushToken}`);
      continue;
    }
    
    messages.push({
      to: subscriber.pushToken,
      sound: 'default',
      title: '🎾 Tennis Court Available!',
      body: `Court ${courtData.courtDetails.courtNumber} is available at Joe DiMaggio (${courtData.courtDetails.availableTime})`,
      data: { courtData }
    });
  }
  
  try {
    const chunks = expo.chunkPushNotifications(messages);
    const tickets = [];
    
    for (const chunk of chunks) {
      const ticketChunk = await expo.sendPushNotificationsAsync(chunk);
      tickets.push(...ticketChunk);
    }
    
    addLog('success', `Sent ${messages.length} push notifications`);
  } catch (error) {
    addLog('error', `Error sending notifications: ${error.message}`);
  }
}

// Health check
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'SF Tennis Courts Monitor',
    court: 'Joe DiMaggio',
    uptime: process.uptime(),
    lastChecked: courtData.lastChecked
  });
});

// Get current court status
app.get('/api/status', (req, res) => {
  res.json({
    success: true,
    data: {
      ...courtData,
      subscriberCount: subscribers.length,
      isMonitoring: true
    }
  });
});

// Get logs
app.get('/api/logs', (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  res.json({
    success: true,
    data: logs.slice(0, limit)
  });
});

// Subscribe for notifications
app.post('/api/subscribe', (req, res) => {
  const { pushToken, userId } = req.body;
  
  if (!pushToken) {
    return res.status(400).json({
      success: false,
      message: 'Push token is required'
    });
  }
  
  // Remove existing subscription for this user
  subscribers = subscribers.filter(sub => sub.userId !== userId);
  
  // Add new subscription
  subscribers.push({
    userId: userId || `user_${Date.now()}`,
    pushToken,
    subscribedAt: new Date().toISOString()
  });
  
  saveData();
  addLog('info', `New subscriber added. Total subscribers: ${subscribers.length}`);
  
  res.json({
    success: true,
    message: 'Successfully subscribed for notifications',
    subscriberCount: subscribers.length
  });
});

// Unsubscribe from notifications
app.post('/api/unsubscribe', (req, res) => {
  const { userId, pushToken } = req.body;
  
  const initialCount = subscribers.length;
  subscribers = subscribers.filter(sub => 
    sub.userId !== userId && sub.pushToken !== pushToken
  );
  
  if (subscribers.length < initialCount) {
    saveData();
    addLog('info', `Subscriber removed. Total subscribers: ${subscribers.length}`);
    res.json({
      success: true,
      message: 'Successfully unsubscribed'
    });
  } else {
    res.status(404).json({
      success: false,
      message: 'Subscription not found'
    });
  }
});

// Manual check endpoint
app.post('/api/check-now', async (req, res) => {
  addLog('info', 'Manual court check requested');
  await checkTennisCourts();
  
  res.json({
    success: true,
    message: 'Court check completed',
    data: courtData
  });
});

// Schedule court checking every 15 minutes on Fridays after 5 PM
cron.schedule('*/15 17-23 * * 5', checkTennisCourts);

// Also run a daily check to update next Friday info
cron.schedule('0 9 * * *', () => {
  addLog('info', 'Daily status update');
  checkTennisCourts();
});

// Initialize and start server
async function startServer() {
  await initializeData();
  
  app.listen(PORT, () => {
    console.log(`🎾 SF Tennis Monitor server running on port ${PORT}`);
    addLog('info', 'Server started successfully');
    
    // Run initial check
    setTimeout(() => {
      checkTennisCourts();
    }, 2000);
  });
}

startServer().catch(console.error);