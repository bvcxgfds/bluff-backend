import { RoomManager } from '../rooms/roomManager.js';

export function registerSocketHandlers(io) {
  const rooms = new RoomManager(io);

  io.on('connection', (socket) => {
    const { roomId, playerId } = socket.handshake.auth || {};
    rooms.reconnect({ socket, roomId, playerId });

    const safe = (handler) => (...args) => {
      try {
        handler(...args);
      } catch (error) {
        socket.emit('error_message', { message: error.message || 'Something went wrong' });
      }
    };

    socket.on('create_room', safe((payload = {}) => rooms.createRoom({ socket, username: payload.username })));
    socket.on('join_room', safe((payload = {}) => rooms.joinRoom({
      socket,
      roomId: payload.roomId,
      username: payload.username,
      playerId: payload.playerId
    })));
    socket.on('player_ready', safe((payload = {}) => rooms.setReady({ socket, ready: payload.ready })));
    socket.on('start_game', safe(() => rooms.startGame({ socket })));
    socket.on('play_cards', safe((payload = {}) => rooms.playCards({
      socket,
      cardIds: payload.cardIds,
      claim: payload.claim
    })));
    socket.on('call_bluff', safe(() => rooms.callBluff({ socket })));
    socket.on('disconnect', () => rooms.disconnect(socket));
  });
}
