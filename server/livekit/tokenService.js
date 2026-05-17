import { AccessToken } from 'livekit-server-sdk';

export async function createLiveKitToken({ roomName, identity, name }) {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;

  if (!apiKey || !apiSecret || !process.env.LIVEKIT_URL) {
    throw new Error('LiveKit environment variables are not configured');
  }

  const token = new AccessToken(apiKey, apiSecret, {
    identity,
    name,
    ttl: '2h'
  });

  token.addGrant({
    room: roomName,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: false
  });

  return token.toJwt();
}
