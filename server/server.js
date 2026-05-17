import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'http';
import { Server } from 'socket.io';
import { registerSocketHandlers } from './socket/index.js';
import { createLiveKitToken } from './livekit/tokenService.js';

const app = express();
const port = Number(process.env.PORT || 4000);
const clientOrigin = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const configuredOrigins = (process.env.CLIENT_ORIGINS || clientOrigin)
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowedOrigins = new Set([
  ...configuredOrigins,
  'http://localhost:5173',
  'http://127.0.0.1:5173'
]);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }

    callback(new Error(`Origin ${origin} is not allowed by CORS`));
  },
  credentials: true
}));
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'bluff-royale-server' });
});

app.get('/api/livekit/token', async (req, res) => {
  try {
    const { roomId, playerId, username } = req.query;
    if (!roomId || !playerId || !username) {
      return res.status(400).json({ error: 'roomId, playerId and username are required' });
    }

    const token = await createLiveKitToken({
      roomName: `bluff-${String(roomId).toUpperCase()}`,
      identity: String(playerId),
      name: String(username)
    });

    res.json({ token, url: process.env.LIVEKIT_URL || '' });
  } catch (error) {
    console.error('LiveKit token error', error);
    res.status(500).json({ error: 'Unable to create voice token' });
  }
});

const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error(`Origin ${origin} is not allowed by Socket.IO CORS`));
    },
    credentials: true
  },
  pingInterval: 10000,
  pingTimeout: 15000
});

registerSocketHandlers(io);

httpServer.listen(port, () => {
  console.log(`Bluff Royale server listening on ${port}`);
});
