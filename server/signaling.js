// server/signaling.js
// -------------------
// Module 12: WebRTC Peer Connection Layer & Signaling Server
// Handles room negotiation: join-room, offer, answer, and ice-candidate event relays.
// Strictly limited to connection negotiation — no media/audio or data channel payloads are processed.

let Server;
try {
  Server = require('socket.io').Server;
} catch {
  try {
    Server = require('../backend/node_modules/socket.io').Server;
  } catch (e) {
    console.error('Socket.IO module not found. Please install via `npm install socket.io`');
    process.exit(1);
  }
}

function attachSignaling(httpServer) {
  const io = new Server(httpServer, {
    cors: {
      origin: [
        'http://localhost:5500',
        'http://127.0.0.1:5500',
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        '*'
      ],
      methods: ['GET', 'POST', 'OPTIONS'],
      credentials: true
    },
    transports: ['websocket', 'polling']
  });

  io.on('connection', (socket) => {
    console.log(`[Signaling] New connection: ${socket.id}`);

    // Join a specific call room
    socket.on('join-room', (roomId, userId) => {
      const room = String(roomId || 'default-room').trim();
      socket.join(room);

      // Collect existing peers in this room
      const roomSet = io.sockets.adapter.rooms.get(room);
      const existingPeers = [];
      if (roomSet) {
        for (const peerId of roomSet) {
          if (peerId !== socket.id) existingPeers.push(peerId);
        }
      }

      console.log(`[Signaling] Peer ${socket.id} (${userId || 'anon'}) joined room "${room}". Existing peers: ${existingPeers.length}`);

      // Send the list of existing peers to the newly joined peer so they can initiate connection
      socket.emit('room-peers', { roomId: room, peers: existingPeers, yourId: socket.id });

      // Notify existing peers that a new peer has joined the room
      socket.to(room).emit('peer-joined', {
        peerId: socket.id,
        userId: userId || `Peer-${socket.id.slice(0, 4)}`,
        roomId: room
      });
    });

    // Relay Session Description Protocol (SDP) Offer
    socket.on('offer', (payload) => {
      if (!payload || !payload.sdp) return;
      const { targetPeerId, roomId, sdp } = payload;
      console.log(`[Signaling] Relay OFFER from ${socket.id} -> ${targetPeerId || roomId || 'broadcast'}`);
      if (targetPeerId) {
        io.to(targetPeerId).emit('offer', {
          sdp,
          callerId: socket.id,
          roomId: roomId || null
        });
      } else if (roomId) {
        socket.to(roomId).emit('offer', {
          sdp,
          callerId: socket.id,
          roomId
        });
      }
    });

    // Relay Session Description Protocol (SDP) Answer
    socket.on('answer', (payload) => {
      if (!payload || !payload.sdp) return;
      const { targetPeerId, callerId, roomId, sdp } = payload;
      const destId = targetPeerId || callerId;
      console.log(`[Signaling] Relay ANSWER from ${socket.id} -> ${destId || roomId || 'broadcast'}`);
      if (destId) {
        io.to(destId).emit('answer', {
          sdp,
          answererId: socket.id,
          roomId: roomId || null
        });
      } else if (roomId) {
        socket.to(roomId).emit('answer', {
          sdp,
          answererId: socket.id,
          roomId
        });
      }
    });

    // Relay ICE Candidates for NAT traversal
    socket.on('ice-candidate', (payload) => {
      if (!payload || !payload.candidate) return;
      const { targetPeerId, roomId, candidate } = payload;
      if (targetPeerId) {
        io.to(targetPeerId).emit('ice-candidate', {
          candidate,
          senderId: socket.id,
          roomId: roomId || null
        });
      } else if (roomId) {
        socket.to(roomId).emit('ice-candidate', {
          candidate,
          senderId: socket.id,
          roomId
        });
      }
    });

    // Handle peer leaving room explicitly
    socket.on('leave-room', (roomId) => {
      const room = String(roomId || '').trim();
      if (room) {
        socket.leave(room);
        socket.to(room).emit('peer-disconnected', { peerId: socket.id, roomId: room });
        console.log(`[Signaling] Peer ${socket.id} left room "${room}"`);
      }
    });

    // Handle disconnect
    socket.on('disconnect', (reason) => {
      console.log(`[Signaling] Peer disconnected: ${socket.id} (${reason})`);
      // Broadcast to all peers that this socket disconnected so they can clean up RTCPeerConnection
      socket.broadcast.emit('peer-disconnected', { peerId: socket.id, reason });
    });
  });

  console.log('✅ Socket.IO WebRTC Signaling Layer attached');
  return io;
}

module.exports = { attachSignaling };

// Standalone execution if run directly via `node server/signaling.js`
if (require.main === module) {
  const http = require('http');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ service: 'SIGNVOX WebRTC Signaling Server', status: 'OK' }));
  });
  attachSignaling(server);
  const PORT = process.env.PORT || 4000;
  server.listen(PORT, () => {
    console.log(`\n  🚀 Standalone SIGNVOX Signaling Server running on port ${PORT}`);
    console.log(`  🌐 WebSocket endpoint: ws://localhost:${PORT}/socket.io/\n`);
  });
}
