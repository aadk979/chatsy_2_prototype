const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const multer = require('multer');

const app = express();
const httpServer = createServer(app);

app.use(cors());
app.use(express.json());

// Use memory storage - don't save to disk
const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 } // 5MB limit
});

// Generate WAV file buffer
function generateWav(frequency, duration, sampleRate = 44100) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const numSamples = sampleRate * duration;
  const dataSize = numSamples * blockAlign;
  const bufferSize = 44 + dataSize;
  
  const buffer = Buffer.alloc(bufferSize);
  
  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(bufferSize - 8, 4);
  buffer.write('WAVE', 8);
  
  // fmt chunk
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * blockAlign, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  
  // data chunk
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  
  // Generate sine wave
  const amplitude = 0.3;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const value = Math.sin(2 * Math.PI * frequency * t) * amplitude;
    const sample = Math.floor(value * 32767);
    buffer.writeInt16LE(sample, 44 + i * bytesPerSample);
  }
  
  return buffer;
}

// Generate ringtone (multiple tones)
function generateRingtone(sampleRate = 44100) {
  const pattern = [
    { freq: 800, duration: 0.3 },
    { freq: 0, duration: 0.1 },
    { freq: 800, duration: 0.3 },
    { freq: 0, duration: 0.5 }
  ];
  
  const totalDuration = pattern.reduce((sum, p) => sum + p.duration, 0);
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const totalSamples = Math.floor(sampleRate * totalDuration);
  const dataSize = totalSamples * blockAlign;
  const bufferSize = 44 + dataSize;
  
  const buffer = Buffer.alloc(bufferSize);
  
  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(bufferSize - 8, 4);
  buffer.write('WAVE', 8);
  
  // fmt chunk
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * blockAlign, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  
  // data chunk
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  
  // Generate pattern
  let offset = 0;
  const amplitude = 0.3;
  
  pattern.forEach(({ freq, duration }) => {
    const samples = Math.floor(sampleRate * duration);
    for (let i = 0; i < samples; i++) {
      const t = i / sampleRate;
      const value = freq > 0 ? Math.sin(2 * Math.PI * freq * t) * amplitude : 0;
      const sample = Math.floor(value * 32767);
      buffer.writeInt16LE(sample, 44 + offset * bytesPerSample);
      offset++;
    }
  });
  
  return buffer;
}

// Serve generated sounds
app.get('/sounds/message.wav', (req, res) => {
  const wav = generateWav(800, 0.1); // 800Hz, 100ms beep
  res.set('Content-Type', 'audio/wav');
  res.set('Content-Length', wav.length);
  res.send(wav);
});

app.get('/sounds/call.wav', (req, res) => {
  const wav = generateRingtone();
  res.set('Content-Type', 'audio/wav');
  res.set('Content-Length', wav.length);
  res.send(wav);
});

// Upload image to memory and return as base64
app.post('/upload', upload.single('image'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }
  
  // Convert to base64 data URI
  const base64 = req.file.buffer.toString('base64');
  const dataUri = `data:${req.file.mimetype};base64,${base64}`;
  
  res.json({ url: dataUri });
});

const io = new Server(httpServer, {
  cors: { origin: '*' },
  maxHttpBufferSize: 10e6 // 10MB for socket messages
});

// Store users, rooms, and connections
const users = new Map();
const rooms = new Map();
const socketToUser = new Map();
const userSockets = new Map();
const blockedUsers = new Map();
const callInitiators = new Map(); // Track who initiated calls

io.on('connection', (socket) => {
  console.log('Socket connected:', socket.id);

  socket.on('register', ({ name, age, gender, userId }) => {
    console.log('User registering:', userId, name);
    
    users.set(userId, { name, age, gender, socketId: socket.id, online: true });
    socketToUser.set(socket.id, userId);
    
    if (!userSockets.has(userId)) {
      userSockets.set(userId, new Set());
    }
    userSockets.get(userId).add(socket.id);
    
    socket.join('global');
    if (!rooms.has('global')) {
      rooms.set('global', { name: 'Global Chat', users: [] });
    }
    
    const roomData = rooms.get('global');
    if (!roomData.users.includes(userId)) {
      roomData.users.push(userId);
    }
    
    // Include userId in each user object
    const usersList = Array.from(users.entries()).map(([id, data]) => ({
      userId: id,
      ...data
    }));
    
    io.emit('users-update', usersList);
    io.to('global').emit('room-users', { room: 'global', users: getRoomUsers('global') });
  });

  socket.on('create-room', ({ roomName, userId }) => {
    if (!rooms.has(roomName)) {
      rooms.set(roomName, { name: roomName, users: [] });
      io.emit('rooms-update', Array.from(rooms.keys()));
    }
  });

  socket.on('join-room', ({ room, userId }) => {
    socket.join(room);
    if (rooms.has(room)) {
      const roomData = rooms.get(room);
      if (!roomData.users.includes(userId)) {
        roomData.users.push(userId);
      }
      io.to(room).emit('room-users', { room, users: getRoomUsers(room) });
      io.to(room).emit('user-joined', { room, user: users.get(userId) });
    }
  });

  socket.on('leave-room', ({ room, userId }) => {
    socket.leave(room);
    if (rooms.has(room) && room !== 'global') {
      const roomData = rooms.get(room);
      roomData.users = roomData.users.filter(u => u !== userId);
      io.to(room).emit('room-users', { room, users: getRoomUsers(room) });
      io.to(room).emit('user-left', { room, userId });
    }
  });

  socket.on('send-message', ({ room, message, userId, image }) => {
    const user = users.get(userId);
    io.to(room).emit('receive-message', {
      room,
      message,
      image,
      user: { name: user.name, userId },
      timestamp: Date.now()
    });
  });

  socket.on('private-message', ({ fromUserId, toUserId, message, image }) => {
    const toUser = users.get(toUserId);
    const fromUser = users.get(fromUserId);
    
    if (toUser && isNotBlocked(fromUserId, toUserId)) {
      if (userSockets.has(toUserId)) {
        userSockets.get(toUserId).forEach(socketId => {
          io.to(socketId).emit('private-message', {
            fromUserId,
            fromName: fromUser.name,
            message,
            image,
            timestamp: Date.now()
          });
        });
      }
    }
  });

  socket.on('block-user', ({ userId, targetUserId }) => {
    if (!blockedUsers.has(userId)) {
      blockedUsers.set(userId, new Set());
    }
    blockedUsers.get(userId).add(targetUserId);
  });

  socket.on('unblock-user', ({ userId, targetUserId }) => {
    if (blockedUsers.has(userId)) {
      blockedUsers.get(userId).delete(targetUserId);
    }
  });

  socket.on('call-accepted', ({ fromUserId, toUserId }) => {
  console.log(`[SERVER] Call accepted from ${fromUserId} to ${toUserId}`);
  
  const fromUser = users.get(fromUserId);
  
  if (userSockets.has(toUserId)) {
    userSockets.get(toUserId).forEach(socketId => {
      io.to(socketId).emit('call-accepted', { 
        fromUserId,
        fromName: fromUser?.name || 'Unknown'
      });
    });
  }
});


  // Unified signal handler for both call initiation and ICE candidates
 socket.on('call_signal', ({ to, type, payload, callType }) => {
  console.log(`[SERVER] Call signal: ${type} from ${socket.id} to ${to}`);
  
  const toUser = users.get(to);
  if (!toUser) {
    console.error('[SERVER] Target user not found:', to);
    return;
  }
  
  const fromUser = users.get(socketToUser.get(socket.id));
  
  if (userSockets.has(to)) {
    userSockets.get(to).forEach(socketId => {
      io.to(socketId).emit('call_signal', {
        from: socketToUser.get(socket.id),
        type,
        payload,
        callType
      });
    });
  }
});


  socket.on('reject-call', ({ fromUserId, toUserId }) => {
    console.log(`[SERVER] Call rejected from ${fromUserId} to ${toUserId}`);
    
    // Clean up call initiator tracking
    callInitiators.delete(`${fromUserId}-${toUserId}`);
    callInitiators.delete(`${toUserId}-${fromUserId}`);
    
    if (userSockets.has(toUserId)) {
      userSockets.get(toUserId).forEach(socketId => {
        io.to(socketId).emit('call-rejected');
      });
    }
  });

  socket.on('end-call', ({ fromUserId, toUserId }) => {
    console.log(`[SERVER] Call ended from ${fromUserId} to ${toUserId}`);
    
    // Clean up call initiator tracking
    callInitiators.delete(`${fromUserId}-${toUserId}`);
    callInitiators.delete(`${toUserId}-${fromUserId}`);
    
    if (userSockets.has(toUserId)) {
      userSockets.get(toUserId).forEach(socketId => {
        io.to(socketId).emit('call-ended');
      });
    }
  });

  socket.on('disconnect', () => {
    const userId = socketToUser.get(socket.id);
    console.log('Socket disconnected:', socket.id, 'User:', userId);
    
    if (userId) {
      if (userSockets.has(userId)) {
        userSockets.get(userId).delete(socket.id);
        
        if (userSockets.get(userId).size === 0) {
          userSockets.delete(userId);
          if (users.has(userId)) {
            users.get(userId).online = false;
            
            // Include userId when broadcasting updates
            const usersList = Array.from(users.entries()).map(([id, data]) => ({
              userId: id,
              ...data
            }));
            io.emit('users-update', usersList);
          }
        }
      }
      
      socketToUser.delete(socket.id);
    }
  });
});

// Include userId in returned user objects
function getRoomUsers(room) {
  if (!rooms.has(room)) return [];
  return rooms.get(room).users
    .map(userId => {
      const user = users.get(userId);
      if (!user) return null;
      return { ...user, userId };
    })
    .filter(user => user !== null);
}

function isNotBlocked(fromUserId, toUserId) {
  return !(blockedUsers.has(toUserId) && blockedUsers.get(toUserId).has(fromUserId));
}

const PORT = 4000;
httpServer.listen(PORT, () => console.log(`Server running on port ${PORT}`));
