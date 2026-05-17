export const CLAIM_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

export function validateClaim(claim, cardCount) {
  if (!claim || !CLAIM_RANKS.includes(claim.rank)) {
    return 'Choose a valid rank claim';
  }

  if (!Number.isInteger(claim.quantity) || claim.quantity < 1 || claim.quantity !== cardCount) {
    return 'Claim quantity must match the number of played cards';
  }

  return null;
}

export function claimIsTruth(cards, claim) {
  return cards.length === claim.quantity && cards.every((card) => card.rank === claim.rank);
}

export function nextActivePlayer(players, startIndex = -1) {
  if (!players.some((player) => !player.rank)) return null;

  for (let offset = 1; offset <= players.length; offset += 1) {
    const index = (startIndex + offset + players.length) % players.length;
    const player = players[index];
    if (!player.rank) return index;
  }

  return null;
}
