import { createDeck, dealCards, shuffleDeck } from '../gameLogic/deck.js';
import { sortCardsForHand } from '../gameLogic/cardOrder.js';
import { claimIsTruth, nextActivePlayer, validateClaim } from '../gameLogic/rules.js';
import { BLUFF_WINDOW_MS, BluffTimerRegistry, TURN_WINDOW_MS } from '../timers/bluffTimers.js';
import { createPlayerId, createRoomCode, sanitizeUsername } from '../utils/sanitize.js';

const RECONNECT_GRACE_MS = 45_000;
const ROOM_TTL_MS = 60 * 60 * 1000;
const DEALING_ANIMATION_MS = 5000;

export class RoomManager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map();
    this.bluffTimers = new BluffTimerRegistry();
    this.turnTimers = new BluffTimerRegistry();
    setInterval(() => this.pruneRooms(), 60_000).unref();
  }

  createRoom({ socket, username }) {
    let roomId = createRoomCode();
    while (this.rooms.has(roomId)) roomId = createRoomCode();

    const player = this.createPlayer({ socket, username, isHost: true });
    const room = {
      roomId,
      players: [player],
      deck: [],
      centerPile: [],
      discardCount: 0,
      currentTurn: null,
      currentClaim: null,
      lastBluffResult: null,
      gameStarted: false,
      challengeOpen: false,
      dealingUntil: null,
      rankCounter: 1,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    this.rooms.set(roomId, room);
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.playerId = player.id;

    socket.emit('room_created', { roomId, playerId: player.id, room: this.privateState(room, player.id) });
    this.emitRoom(room);
  }

  joinRoom({ socket, roomId, username, playerId }) {
    const room = this.rooms.get(String(roomId || '').toUpperCase());
    if (!room) throw new Error('Room not found');
    if (room.gameStarted && !playerId) throw new Error('Game already started');

    let player = playerId ? room.players.find((candidate) => candidate.id === playerId) : null;
    if (player) {
      player.connected = true;
      player.socketId = socket.id;
      player.username = sanitizeUsername(username || player.username);
      clearTimeout(player.disconnectTimer);
    } else {
      player = this.createPlayer({ socket, username, isHost: !room.players.length });
      room.players.push(player);
    }

    socket.join(room.roomId);
    socket.data.roomId = room.roomId;
    socket.data.playerId = player.id;
    room.updatedAt = Date.now();

    socket.emit('room_updated', this.privateState(room, player.id));
    this.emitRoom(room);
  }

  reconnect({ socket, roomId, playerId }) {
    if (!roomId || !playerId) return false;
    const room = this.rooms.get(String(roomId).toUpperCase());
    const player = room?.players.find((candidate) => candidate.id === playerId);
    if (!room || !player) return false;

    player.connected = true;
    player.socketId = socket.id;
    clearTimeout(player.disconnectTimer);
    socket.join(room.roomId);
    socket.data.roomId = room.roomId;
    socket.data.playerId = player.id;
    socket.emit('room_updated', this.privateState(room, player.id));
    this.emitRoom(room);
    return true;
  }

  setReady({ socket, ready }) {
    const { room, player } = this.getSocketContext(socket);
    player.ready = Boolean(ready);
    room.updatedAt = Date.now();
    this.emitRoom(room);
  }

  startGame({ socket }) {
    const { room, player } = this.getSocketContext(socket);
    if (!player.isHost) throw new Error('Only the host can start');
    const connectedPlayers = room.players.filter((candidate) => candidate.connected);
    if (connectedPlayers.length < 4) throw new Error('Minimum 4 connected players required');
    if (room.gameStarted) throw new Error('Game already started');
    this.bluffTimers.clear(room.roomId);
    this.turnTimers.clear(room.roomId);

    room.players = connectedPlayers.map((candidate, index) => ({
      ...candidate,
      cards: [],
      rank: null,
      ready: true,
      isHost: index === 0 ? room.players[index]?.isHost || candidate.isHost : candidate.isHost
    }));

    room.deck = shuffleDeck(createDeck());
    const hands = dealCards(room.deck, room.players.length);
    room.players.forEach((candidate, index) => {
      candidate.cards = hands[index];
    });

    room.centerPile = [];
    room.discardCount = 0;
    room.currentClaim = null;
    room.lastBluffResult = null;
    room.challengeOpen = false;
    room.rankCounter = 1;
    room.currentTurn = Math.floor(Math.random() * room.players.length);
    room.gameStarted = true;
    room.dealingUntil = Date.now() + DEALING_ANIMATION_MS;
    room.updatedAt = Date.now();

    this.io.to(room.roomId).emit('game_started', this.publicState(room));
    this.emitPrivateStates(room, 'cards_distributed');
    setTimeout(() => this.startTurn(room), DEALING_ANIMATION_MS);
  }

  playCards({ socket, cardIds, claim }) {
    const { room, player, playerIndex } = this.getSocketContext(socket);
    if (!room.gameStarted) throw new Error('Game has not started');
    if (room.dealingUntil && Date.now() < room.dealingUntil) throw new Error('Cards are still being dealt');
    if (room.challengeOpen) throw new Error('Wait for the bluff window to resolve');
    if (room.currentTurn !== playerIndex) throw new Error('It is not your turn');
    if (player.rank) throw new Error('Ranked players cannot play');
    if (!Array.isArray(cardIds) || cardIds.length < 1) throw new Error('Select at least one card');
    if (new Set(cardIds).size !== cardIds.length) throw new Error('Duplicate card selection');

    const selected = [];
    for (const id of cardIds) {
      const card = player.cards.find((candidate) => candidate.id === id);
      if (!card) throw new Error('Invalid card selection');
      selected.push(card);
    }

    const normalizedClaim = { rank: claim?.rank, quantity: Number(claim?.quantity) };
    const claimError = validateClaim(normalizedClaim, selected.length);
    if (claimError) throw new Error(claimError);

    this.turnTimers.clear(room.roomId);
    player.cards = player.cards.filter((card) => !cardIds.includes(card.id));
    room.centerPile.push({
      playerId: player.id,
      cards: selected,
      claim: normalizedClaim,
      playedAt: Date.now()
    });
    room.currentClaim = {
      playerId: player.id,
      username: player.username,
      rank: normalizedClaim.rank,
      quantity: normalizedClaim.quantity,
      cardBacks: selected.length
    };
    room.challengeOpen = true;
    room.lastBluffResult = null;
    room.updatedAt = Date.now();

    this.emitRoom(room);
    this.emitPrivateStates(room);

    const deadline = this.bluffTimers.start(
      room.roomId,
      BLUFF_WINDOW_MS,
      ({ remainingMs }) => this.io.to(room.roomId).emit('timer_update', { remainingMs, deadline: this.bluffTimers.getDeadline(room.roomId), mode: 'bluff' }),
      () => this.resolveNoBluff(room.roomId)
    );

    this.io.to(room.roomId).emit('turn_started', { currentTurnPlayerId: player.id, deadline });
  }

  callBluff({ socket }) {
    const { room, player } = this.getSocketContext(socket);
    if (!room.gameStarted || !room.challengeOpen || !room.currentClaim) throw new Error('No bluff window is open');
    if (room.currentClaim.playerId === player.id) throw new Error('You cannot call bluff on yourself');
    if (player.rank) throw new Error('Ranked players cannot call bluff');

    this.bluffTimers.clear(room.roomId);
    this.io.to(room.roomId).emit('bluff_called', { callerId: player.id, callerName: player.username });
    this.resolveBluff(room, player);
  }

  disconnect(socket) {
    const room = this.rooms.get(socket.data.roomId);
    if (!room) return;
    const player = room.players.find((candidate) => candidate.id === socket.data.playerId);
    if (!player) return;

    player.connected = false;
    player.socketId = null;
    player.disconnectTimer = setTimeout(() => {
      const currentRoom = this.rooms.get(room.roomId);
      const currentPlayer = currentRoom?.players.find((candidate) => candidate.id === player.id);
      if (!currentRoom || !currentPlayer || currentPlayer.connected) return;
      this.reassignHost(currentRoom);
      currentRoom.updatedAt = Date.now();
      this.emitRoom(currentRoom);
    }, RECONNECT_GRACE_MS);

    this.reassignHost(room);
    room.updatedAt = Date.now();
    this.emitRoom(room);
  }

  resolveNoBluff(roomId) {
    const room = this.rooms.get(roomId);
    if (!room || !room.challengeOpen) return;

    const actor = room.players.find((player) => player.id === room.currentClaim.playerId);
    const discarded = room.centerPile.reduce((total, play) => total + play.cards.length, 0);
    room.discardCount += discarded;
    room.centerPile = [];
    room.challengeOpen = false;
    room.currentClaim = null;
    room.lastBluffResult = {
      type: 'no_bluff',
      message: `${actor?.username || 'Player'} survived the table`,
      discarded
    };
    this.awardZeroCardRanks(room);
    this.continueWithSamePlayer(room, actor?.id);
    this.emitResultAndNext(room);
  }

  resolveBluff(room, caller) {
    const lastPlay = room.centerPile.at(-1);
    const actor = room.players.find((player) => player.id === room.currentClaim.playerId);
    const truth = claimIsTruth(lastPlay.cards, lastPlay.claim);
    const pileCards = room.centerPile.flatMap((play) => play.cards);

    if (truth) {
      caller.cards.push(...pileCards);
      room.lastBluffResult = {
        type: 'truth',
        callerId: caller.id,
        targetId: actor.id,
        message: `${actor.username} told the truth. ${caller.username} takes ${pileCards.length} cards.`,
        revealedCards: lastPlay.cards
      };
      this.awardZeroCardRanks(room);
      this.continueWithSamePlayer(room, actor.id);
    } else {
      actor.cards.push(...pileCards);
      room.lastBluffResult = {
        type: 'lie',
        callerId: caller.id,
        targetId: actor.id,
        message: `${caller.username} caught ${actor.username}. ${actor.username} takes ${pileCards.length} cards.`,
        revealedCards: lastPlay.cards
      };
      room.currentTurn = room.players.findIndex((player) => player.id === caller.id);
    }

    room.centerPile = [];
    room.challengeOpen = false;
    room.dealingUntil = null;
    room.currentClaim = null;
    room.updatedAt = Date.now();
    this.emitResultAndNext(room);
  }

  continueWithSamePlayer(room, playerId) {
    const index = room.players.findIndex((player) => player.id === playerId && !player.rank);
    room.currentTurn = index >= 0 ? index : nextActivePlayer(room.players, room.currentTurn);
  }

  awardZeroCardRanks(room) {
    for (const player of room.players) {
      if (!player.rank && player.cards.length === 0) {
        player.rank = room.rankCounter;
        room.rankCounter += 1;
        this.io.to(room.roomId).emit('player_won', { playerId: player.id, username: player.username, rank: player.rank });
      }
    }
  }

  emitResultAndNext(room) {
    this.io.to(room.roomId).emit('bluff_result', this.safeResult(room.lastBluffResult));
    this.emitRoom(room);
    this.emitPrivateStates(room);

    const activePlayers = room.players.filter((player) => !player.rank);
    if (activePlayers.length <= 1) {
      if (activePlayers[0]) {
        activePlayers[0].rank = room.rankCounter;
        this.io.to(room.roomId).emit('player_won', { playerId: activePlayers[0].id, username: activePlayers[0].username, rank: activePlayers[0].rank });
      }
      this.io.to(room.roomId).emit('game_over', this.publicState(room));
      room.gameStarted = false;
      this.bluffTimers.clear(room.roomId);
      this.turnTimers.clear(room.roomId);
      this.emitRoom(room);
      return;
    }

    setTimeout(() => this.startTurn(room), 900);
  }

  startTurn(room) {
    if (!room.gameStarted) return;
    if (room.dealingUntil && Date.now() < room.dealingUntil) {
      setTimeout(() => this.startTurn(room), room.dealingUntil - Date.now());
      return;
    }
    room.dealingUntil = null;
    if (room.currentTurn == null || room.players[room.currentTurn]?.rank) {
      room.currentTurn = nextActivePlayer(room.players, room.currentTurn ?? -1);
    }
    const current = room.players[room.currentTurn];
    if (!current) return;

    const deadline = this.turnTimers.start(
      room.roomId,
      TURN_WINDOW_MS,
      ({ remainingMs }) => this.io.to(room.roomId).emit('turn_timer_update', { remainingMs, deadline: this.turnTimers.getDeadline(room.roomId), mode: 'turn' }),
      () => this.skipTimedOutTurn(room.roomId, current.id)
    );

    this.io.to(room.roomId).emit('turn_started', { currentTurnPlayerId: current.id, deadline });
    this.emitRoom(room);
    this.emitPrivateStates(room);
  }

  skipTimedOutTurn(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room || !room.gameStarted || room.challengeOpen) return;
    const playerIndex = room.players.findIndex((player) => player.id === playerId);
    if (playerIndex < 0 || room.currentTurn !== playerIndex) return;

    const player = room.players[playerIndex];
    room.lastBluffResult = {
      type: 'turn_timeout',
      message: `${player.username} ran out of time. Turn passed.`
    };
    room.currentTurn = nextActivePlayer(room.players, playerIndex);
    room.updatedAt = Date.now();
    this.io.to(room.roomId).emit('turn_skipped', { playerId: player.id, username: player.username });
    this.emitRoom(room);
    this.emitPrivateStates(room);
    setTimeout(() => this.startTurn(room), 450);
  }

  createPlayer({ socket, username, isHost }) {
    return {
      id: createPlayerId(),
      socketId: socket.id,
      username: sanitizeUsername(username),
      avatar: `https://api.dicebear.com/9.x/thumbs/svg?seed=${encodeURIComponent(username || socket.id)}`,
      cards: [],
      connected: true,
      rank: null,
      muted: false,
      ready: false,
      isHost,
      disconnectTimer: null
    };
  }

  getSocketContext(socket) {
    const room = this.rooms.get(socket.data.roomId);
    if (!room) throw new Error('Room not found');
    const playerIndex = room.players.findIndex((candidate) => candidate.id === socket.data.playerId);
    if (playerIndex < 0) throw new Error('Player not found');
    return { room, player: room.players[playerIndex], playerIndex };
  }

  reassignHost(room) {
    if (room.players.some((player) => player.isHost && player.connected)) return;
    room.players.forEach((player) => {
      player.isHost = false;
    });
    const nextHost = room.players.find((player) => player.connected) || room.players.find(Boolean);
    if (nextHost) nextHost.isHost = true;
  }

  emitRoom(room) {
    this.io.to(room.roomId).emit('room_updated', this.publicState(room));
  }

  emitPrivateStates(room, event = 'room_updated') {
    for (const player of room.players) {
      if (player.socketId) {
        this.io.to(player.socketId).emit(event, this.privateState(room, player.id));
      }
    }
  }

  publicState(room) {
    return {
      roomId: room.roomId,
      players: room.players.map((player) => ({
        id: player.id,
        username: player.username,
        avatar: player.avatar,
        connected: player.connected,
        rank: player.rank,
        muted: player.muted,
        ready: player.ready,
        isHost: player.isHost,
        cardCount: player.cards.length
      })),
      centerPileCount: room.centerPile.reduce((total, play) => total + play.cards.length, 0),
      discardCount: room.discardCount,
      currentTurnPlayerId: room.currentTurn == null ? null : room.players[room.currentTurn]?.id,
      currentClaim: room.currentClaim,
      gameStarted: room.gameStarted,
      challengeOpen: room.challengeOpen,
      dealingUntil: room.dealingUntil,
      timerDeadline: this.bluffTimers.getDeadline(room.roomId),
      turnDeadline: this.turnTimers.getDeadline(room.roomId),
      lastBluffResult: this.safeResult(room.lastBluffResult)
    };
  }

  privateState(room, playerId) {
    const state = this.publicState(room);
    const player = room.players.find((candidate) => candidate.id === playerId);
    return { ...state, playerId, hand: sortCardsForHand(player?.cards || []) };
  }

  safeResult(result) {
    if (!result) return null;
    return {
      ...result,
      revealedCards: result.revealedCards || []
    };
  }

  pruneRooms() {
    for (const [roomId, room] of this.rooms) {
      const connected = room.players.some((player) => player.connected);
      if (!connected && Date.now() - room.updatedAt > ROOM_TTL_MS) {
        this.bluffTimers.clear(roomId);
        this.turnTimers.clear(roomId);
        this.rooms.delete(roomId);
      }
    }
  }
}
